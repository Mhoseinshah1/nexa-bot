import type { Clock, TenantContext, UnitOfWork } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type {
  TonPaysV2CallbackEvidence,
  TonPaysV2CallbackInbox,
} from './tonpays-v2-callback.ports.js';

export const TONPAYS_V2_CALLBACK_SEGMENT = 'tonpays_v2';
const TONPAYS_V2_CALLBACK_PATH = `/payments/webhook/${TONPAYS_V2_CALLBACK_SEGMENT}`;

export function tonPaysV2CallbackPath(tenantId: string, providerAccountId: string): string {
  return `${TONPAYS_V2_CALLBACK_PATH}/${tenantId}/${providerAccountId}`;
}

export const TONPAYS_V2_CALLBACK_ROUTE = tonPaysV2CallbackPath(':tenantId', ':providerAccountId');

export interface TonPaysV2CallbackKeys {
  readonly active: string;
  readonly previous?: { readonly secret: string; readonly validUntil: Date };
}

export type TonPaysV2CallbackHeaders = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

export type AuthenticateTonPaysV2Callback = (
  request: { readonly body: Uint8Array | null; readonly headers: TonPaysV2CallbackHeaders },
  keys: TonPaysV2CallbackKeys,
  now: Date,
) =>
  'UNVERIFIED' | 'MALFORMED' | Omit<TonPaysV2CallbackEvidence, 'providerAccountId' | 'receivedAt'>;

type CallbackMetric = 'accepted' | 'invalid' | 'duplicate';
const inboxMetrics = { STORED: 'accepted', DUPLICATE: 'duplicate', CONFLICT: 'invalid' } as const;

interface TonPaysV2CallbackIngressDeps {
  readonly clock: Clock;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly inbox: TonPaysV2CallbackInbox;
  readonly authenticate: AuthenticateTonPaysV2Callback;
  readonly countCallback?: (scope: TenantContext, outcome: CallbackMetric) => void | Promise<void>;
  /**
   * Resolve the V2 signing keys for the exact tenant/account pair regardless of gateway
   * visibility. Missing or foreign credentials return null.
   */
  readonly readKeys: (
    scope: TenantContext,
    providerAccountId: string,
    tx: TransactionScope,
  ) => Promise<TonPaysV2CallbackKeys | null>;
}

export class TonPaysV2CallbackIngress {
  constructor(private readonly deps: TonPaysV2CallbackIngressDeps) {}

  async receive(
    scope: TenantContext,
    providerAccountId: string,
    request: { readonly body: Uint8Array | null; readonly headers: TonPaysV2CallbackHeaders },
  ): Promise<'UNVERIFIED' | 'MALFORMED' | 'INACTIVE' | 'STORED' | 'DUPLICATE' | 'CONFLICT'> {
    // Both checks and the evidence insert belong to the same scoped transaction. The
    // returned promise only resolves after its commit, so 2xx cannot outrun durability.
    const committed = await this.deps.uow.run(scope, async (tx) => {
      const keys = await this.deps.readKeys(scope, providerAccountId, tx);
      if (keys === null) return { result: 'UNVERIFIED', metric: null } as const;
      const receivedAt = this.deps.clock.now();
      const evidence = this.deps.authenticate(request, keys, receivedAt);
      if (typeof evidence === 'string') {
        return { result: evidence, metric: 'invalid', checkActive: true } as const;
      }
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        return { result: 'INACTIVE', metric: null } as const;
      }
      const result = await this.deps.inbox.record(
        scope,
        { ...evidence, providerAccountId, receivedAt },
        tx,
      );
      return { result, metric: inboxMetrics[result], checkActive: false } as const;
    });
    if (committed.metric !== null) {
      void this.count(scope, committed.metric, committed.checkActive).catch(() => undefined);
    }
    return committed.result;
  }

  /** Best effort, after commit. Metrics cannot delay or change the webhook answer. */
  private async count(
    scope: TenantContext,
    metric: CallbackMetric,
    checkActive: boolean,
  ): Promise<void> {
    if (this.deps.countCallback === undefined) return;
    if (checkActive && !(await this.deps.scopeActivity.scopeIsActive(scope))) return;
    await this.deps.countCallback(scope, metric);
  }
}
