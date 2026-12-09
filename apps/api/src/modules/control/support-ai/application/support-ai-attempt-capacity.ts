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

const leaseMs = 30_000;
const dispatchSignal = new AsyncLocalStorage<AbortSignal>();

export function assistantDispatchEnded(): boolean {
  return dispatchSignal.getStore()?.aborted === true;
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
    private readonly slots: Pick<DrizzleSupportAiSlotRepository, 'acquire' | 'renew' | 'release'>,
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
      dispatchSignal.getStore(),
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
      (stillHeld, signal) => dispatchSignal.run(signal, () => invoke(stillHeld)),
      stop,
    );
  }

  private async withLeases<T>(
    targets: readonly CapacityTarget[],
    jobId: string | null,
    invoke: (stillHeld: () => Promise<boolean>, signal: AbortSignal) => Promise<T>,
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
      const current = await Promise.all(claims.map((claim) => this.slots.renew(claim, leaseMs)));
      if (current.some((held) => !held)) controller.abort();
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
        renewing = renew()
          .catch(() => {
            controller.abort();
          })
          .finally(() => {
            renewing = null;
          });
      }, leaseMs / 3);
      heartbeat.unref();
      const value = await invoke(async () => {
        if (!lost()) await renew();
        return !lost();
      }, signal);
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
