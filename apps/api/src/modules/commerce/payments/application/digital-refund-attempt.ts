import {
  type DIGITAL_REFUND_ATTEMPT_STATES,
  type TELEGRAM_STARS_CURRENCY,
  type ActorContext,
  type Clock,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { assertOutsideTransaction } from '../../../../infrastructure/transaction-boundary.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';

type AttemptState = (typeof DIGITAL_REFUND_ATTEMPT_STATES)[number];

export interface DigitalRefundCharge {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly telegramUserId: string;
  readonly botInstanceId: string;
  readonly chargeId: string;
  readonly amountMinor: bigint;
  readonly currency: typeof TELEGRAM_STARS_CURRENCY;
}

export interface DigitalRefundAttempt {
  readonly refundId: string;
  readonly attemptKey: string;
  readonly state: AttemptState;
  readonly requestSentAt: Date | null;
  readonly providerAlreadyRefunded: boolean;
  readonly charge: DigitalRefundCharge;
}

export interface DigitalRefundAttemptStore {
  /** Return exactly one eligible attempt, locked for the caller's transaction. */
  lock(
    scope: TenantContext,
    refundId: string,
    tx: TransactionScope,
  ): Promise<DigitalRefundAttempt | null>;
  claim(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  markUnknown(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;
}

/** Only an authenticated adapter may produce this normalized evidence. */
export interface DigitalRefundObservation {
  readonly refunded: boolean;
  readonly charge: DigitalRefundCharge;
}

export interface DigitalRefundAttemptTransport {
  send(attempt: DigitalRefundAttempt, signal: AbortSignal): Promise<void>;
  read(charge: DigitalRefundCharge, signal: AbortSignal): Promise<DigitalRefundObservation | null>;
}

interface DigitalRefundAttemptDeps {
  readonly uow: Pick<UnitOfWork<TransactionScope>, 'run'>;
  readonly store: DigitalRefundAttemptStore;
  readonly transport: DigitalRefundAttemptTransport;
  readonly clock: Clock;
  readonly scopeActivity: ScopeActivityReader;
  readonly authorize: (
    scope: TenantContext,
    actor: ActorContext,
    permission: 'digital.refunds.manage' | 'digital.reconcile',
    tx: TransactionScope,
  ) => Promise<boolean>;
}

const TRANSPORT_TIMEOUT_MS = 15_000;
const STALE_ATTEMPT_MS = 60_000;

/**
 * Unwired execution proof for PR 8. The attempt stamp fences ambiguous sends.
 * Refund finalization and decisions about alternate credit require the approved M-2 policy.
 */
export class DigitalRefundAttemptExecution {
  constructor(private readonly deps: DigitalRefundAttemptDeps) {}

  async dispatch(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
  ): Promise<'HELD' | 'UNAVAILABLE'> {
    assertOutsideTransaction('A digital refund dispatch');
    const attempt = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.authorize(scope, actor, 'digital.refunds.manage', tx))) return null;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      const planned = await this.deps.store.lock(scope, refundId, tx);
      if (planned?.state !== 'PLANNED' || planned.providerAlreadyRefunded) return null;
      const requestSentAt = this.deps.clock.now();
      if (!(await this.deps.store.claim(scope, planned, requestSentAt, tx))) return null;
      return { ...planned, state: 'IN_FLIGHT' as const, requestSentAt };
    });
    if (attempt === null) return 'UNAVAILABLE';

    await observe((signal) => this.deps.transport.send(attempt, signal));
    await this.deps.uow.run(scope, async (tx) => {
      if (await this.deps.scopeActivity.scopeIsActive(scope, tx)) {
        await this.deps.store.markUnknown(scope, attempt, this.deps.clock.now(), tx);
      }
    });
    return 'HELD';
  }

  async reconcile(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
  ): Promise<'MATCHED_REFUND' | 'UNVERIFIED' | 'UNAVAILABLE'> {
    assertOutsideTransaction('A digital refund reconciliation');
    const attempt = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.authorize(scope, actor, 'digital.reconcile', tx))) return null;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      const current = await this.deps.store.lock(scope, refundId, tx);
      if (current?.state === 'UNKNOWN') return current;
      if (current?.state !== 'IN_FLIGHT' || current.requestSentAt === null) return null;
      const now = this.deps.clock.now();
      if (now.getTime() - current.requestSentAt.getTime() < STALE_ATTEMPT_MS) return null;
      await this.deps.store.markUnknown(scope, current, now, tx);
      return current;
    });
    if (attempt === null) return 'UNAVAILABLE';

    const found = await observe((signal) => this.deps.transport.read(attempt.charge, signal));
    if (found?.refunded !== true || !sameCharge(attempt.charge, found.charge)) return 'UNVERIFIED';
    return 'MATCHED_REFUND';
  }
}

function sameCharge(expected: DigitalRefundCharge, actual: DigitalRefundCharge): boolean {
  return (
    actual.tenantId === expected.tenantId &&
    actual.paymentId === expected.paymentId &&
    actual.telegramUserId === expected.telegramUserId &&
    actual.botInstanceId === expected.botInstanceId &&
    actual.chargeId === expected.chargeId &&
    actual.amountMinor === expected.amountMinor &&
    actual.currency === expected.currency
  );
}

async function observe<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const deadline = AbortSignal.timeout(TRANSPORT_TIMEOUT_MS);
  try {
    return await Promise.race([
      new Promise<null>((resolve) =>
        deadline.addEventListener('abort', () => resolve(null), { once: true }),
      ),
      request(deadline),
    ]);
  } catch {
    // At this boundary an exception gives no reliable evidence about money movement.
    return null;
  }
}
