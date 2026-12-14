import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import {
  isSystemContext,
  type IdGenerator,
  type ScopeContext,
  type SupportAiProvider,
  type TenantContext,
} from '@nexa/contracts';
import type {
  DrizzleSupportAiSlotRepository,
  SupportAiSlotClaim,
} from '../infrastructure/drizzle-support-ai-slot.repository.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

const leaseMs = 30_000;
const dispatchLease = new AsyncLocalStorage<{
  readonly signal: AbortSignal;
  readonly token: string;
  readonly lockForWrite: (tx: TransactionScope) => Promise<boolean>;
}>();

export function assistantDispatchEnded(): boolean {
  return dispatchLease.getStore()?.signal.aborted === true;
}

export async function assistantDispatchCanWrite(tx: TransactionScope): Promise<boolean> {
  const lease = dispatchLease.getStore();
  return (
    lease === undefined ||
    (!lease.signal.aborted && (await lease.lockForWrite(tx)) && !lease.signal.aborted)
  );
}

/**
 * Managed claims use the tenant slot generation only after its durable owner is
 * checked. An unmanaged caller keeps ordinary job expiry and cannot age out an
 * earlier worker's claim.
 */
export async function assistantDispatchClaimToken(
  tx: TransactionScope,
): Promise<string | null | false> {
  const lease = dispatchLease.getStore();
  if (lease === undefined) return null;
  return (await assistantDispatchCanWrite(tx)) ? lease.token : false;
}

export type CapacityAttempt<T> =
  { readonly kind: 'COMPLETED'; readonly value: T } | { readonly kind: 'UNAVAILABLE' | 'LOST' };

type CapacityTarget = {
  readonly kind: SupportAiSlotClaim['kind'];
  readonly key: string;
  readonly cap: number;
};

/** All roles share these leases, including manual provider probes and background learning. */
export class SupportAiAttemptCapacity {
  private readonly holder: string;

  constructor(
    private readonly slots: Pick<
      DrizzleSupportAiSlotRepository,
      'acquire' | 'renew' | 'release' | 'lockDispatch'
    >,
    private readonly ids: IdGenerator,
    private readonly sharedInstallationKey: Uint8Array,
    private readonly assistantConcurrency = 1,
  ) {
    this.holder = ids.uuid();
  }

  async run<T>(
    scope: ScopeContext,
    provider: SupportAiProvider,
    credential: string,
    jobId: string | null,
    invoke: (stillHeld: () => Promise<boolean>, signal: AbortSignal) => Promise<T>,
  ): Promise<CapacityAttempt<T>> {
    if (isSystemContext(scope)) return { kind: 'UNAVAILABLE' };
    const providerKey = createHmac('sha256', this.sharedInstallationKey)
      .update('nexa.support_ai.capacity.v1\0')
      .update(provider)
      .update('\0')
      .update(credential)
      .digest('hex');
    return this.withLeases(
      [
        { kind: 'INSTALLATION', key: 'installation', cap: this.assistantConcurrency },
        { kind: 'TENANT', key: scope.tenantId, cap: 1 },
        { kind: 'PROVIDER', key: providerKey, cap: 1 },
      ],
      jobId,
      invoke,
      dispatchLease.getStore()?.signal,
    );
  }

  /** A worker holds one installation slot and one tenant slot for the whole queue pass. */
  async runDispatch(
    scope: TenantContext,
    invoke: (stillHeld: () => Promise<boolean>) => Promise<void>,
    stop?: AbortSignal,
  ): Promise<void> {
    await this.withLeases(
      [
        { kind: 'DISPATCH_INSTALLATION', key: 'installation', cap: this.assistantConcurrency },
        { kind: 'DISPATCH_TENANT', key: scope.tenantId, cap: 1 },
      ],
      null,
      (stillHeld, signal, claims, abort) =>
        dispatchLease.run(
          {
            signal,
            token: claims[0]!.claimToken,
            lockForWrite: async (tx) => {
              try {
                const held = await this.slots.lockDispatch(scope, claims, tx);
                if (!held) abort();
                return held;
              } catch (error) {
                abort();
                throw error;
              }
            },
          },
          () => invoke(stillHeld),
        ),
      stop,
    );
  }

  private async withLeases<T>(
    targets: readonly CapacityTarget[],
    jobId: string | null,
    invoke: (
      stillHeld: () => Promise<boolean>,
      signal: AbortSignal,
      claims: readonly SupportAiSlotClaim[],
      abort: () => void,
    ) => Promise<T>,
    parent?: AbortSignal,
  ): Promise<CapacityAttempt<T>> {
    if (parent?.aborted === true) return { kind: 'LOST' };
    const claims: SupportAiSlotClaim[] = [];
    const owner = {
      holder: this.holder,
      jobId: jobId ?? this.ids.uuid(),
      claimToken: this.ids.uuid(),
    };
    let heartbeat: NodeJS.Timeout | undefined;
    let renewing: Promise<void> | null = null;
    const controller = new AbortController();
    const signal =
      parent === undefined ? controller.signal : AbortSignal.any([controller.signal, parent]);
    const lost = () => signal.aborted;
    const renew = async () => {
      try {
        const current = await Promise.all(claims.map((claim) => this.slots.renew(claim, leaseMs)));
        if (current.some((held) => !held)) controller.abort();
      } catch {
        controller.abort();
      }
    };
    try {
      for (const target of targets) {
        const { cap, ...slot } = target;
        const claim = await this.slots.acquire(slot, owner, cap, leaseMs);
        if (claim === null) return { kind: 'UNAVAILABLE' };
        claims.push(claim);
      }
      await renew();
      if (lost()) return { kind: 'LOST' };
      heartbeat = setInterval(() => {
        if (lost() || renewing !== null) return;
        renewing = renew().finally(() => {
          renewing = null;
        });
      }, leaseMs / 3);
      heartbeat.unref();
      const value = await invoke(
        async () => {
          if (!lost()) await renew();
          return !lost();
        },
        signal,
        claims,
        () => controller.abort(),
      );
      clearInterval(heartbeat);
      await renewing;
      if (!lost()) await renew();
      return lost() ? { kind: 'LOST' } : { kind: 'COMPLETED', value };
    } finally {
      clearInterval(heartbeat);
      await renewing;
      // A stale release only names this exact token and cannot clear a successor's lease.
      await Promise.allSettled([...claims].reverse().map((claim) => this.slots.release(claim)));
    }
  }
}
