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
  /**
   * Telegram's time of the charge or, when none was recorded, an instant certainly before it.
   * Only ever the start of the history a reconciliation reads, so an earlier one is safe.
   */
  readonly chargeAt: Date;
  readonly amountMinor: bigint;
  readonly currency: typeof TELEGRAM_STARS_CURRENCY;
}

export interface DigitalRefundAttempt {
  readonly refundId: string;
  readonly attemptKey: string;
  readonly n: number;
  readonly state: AttemptState;
  readonly requestSentAt: Date | null;
  readonly createdAt: Date;
  readonly nextActionAt: Date | null;
  readonly inquiryCount: number;
  readonly escalatedAt: Date | null;
  readonly providerAlreadyRefunded: boolean;
  readonly botActive: boolean;
  readonly charge: DigitalRefundCharge;
}

export interface DigitalRefundCommandAdmission {
  readonly expectedAttemptNumber: number;
  claim(tx: TransactionScope): Promise<boolean>;
}

export type DigitalRefundPositiveEvidence = 'EXACT_TRUE' | 'OUTGOING_TRANSACTION';

export interface DigitalRefundAttemptStore {
  /** Return exactly one eligible active attempt, locked for the caller's transaction. */
  lock(
    scope: TenantContext,
    refundId: string,
    tx: TransactionScope,
  ): Promise<DigitalRefundAttempt | null>;
  claim(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    nextInquiryAt: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  markUnknown(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;
  startInquiry(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    nextInquiryAt: Date | null,
    tx: TransactionScope,
  ): Promise<boolean>;
  escalate(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  complete(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    evidence: DigitalRefundPositiveEvidence,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  resolveNotExecuted(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    retryAt: Date | null,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
}

export interface DigitalRefundSendSuccess {
  readonly kind: 'EXACT_TRUE';
  readonly attemptKey: string;
  readonly charge: DigitalRefundCharge;
}

/** Only an authenticated adapter may produce normalized provider evidence. */
export type DigitalRefundObservation =
  | { readonly kind: 'OUTGOING_TRANSACTION'; readonly charge: DigitalRefundCharge }
  | {
      readonly kind: 'PROVEN_NOT_EXECUTED';
      readonly charge: DigitalRefundCharge;
      readonly attemptKey: string;
      readonly retrySafe: boolean;
      readonly retryNotBefore: Date | null;
    };

export interface DigitalRefundAttemptTransport {
  send(
    attempt: DigitalRefundAttempt,
    signal: AbortSignal,
  ): Promise<DigitalRefundSendSuccess | void>;
  read(
    attempt: DigitalRefundAttempt,
    signal: AbortSignal,
  ): Promise<DigitalRefundObservation | null>;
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
  readonly onCompleted: (
    scope: TenantContext,
    actor: ActorContext,
    attempt: DigitalRefundAttempt,
    evidence: DigitalRefundPositiveEvidence,
    at: Date,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly onEscalated: (
    scope: TenantContext,
    actor: ActorContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly onDefinitiveFailure: (
    scope: TenantContext,
    actor: ActorContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    tx: TransactionScope,
  ) => Promise<void>;
}

const TRANSPORT_TIMEOUT_MS = 15_000;
const MINUTE_MS = 60_000;
const FIRST_INQUIRY_MINUTES = 5;
const PERIODIC_INQUIRY_MINUTES = 180;
const ESCALATION_MINUTES = 24 * 60;
const MAX_EXECUTIONS = 3;

type ReconcileResult =
  'COMPLETED' | 'UNVERIFIED' | 'UNAVAILABLE' | 'ESCALATED' | 'RETRY_PLANNED' | 'FAILED';

/** The attempt stamp commits before provider I/O. Durable evidence closes the exact attempt. */
export class DigitalRefundAttemptExecution {
  constructor(private readonly deps: DigitalRefundAttemptDeps) {}

  async dispatch(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
    command?: DigitalRefundCommandAdmission,
  ): Promise<'COMPLETED' | 'HELD' | 'UNAVAILABLE'> {
    assertOutsideTransaction('A digital refund dispatch');
    const attempt = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.authorize(scope, actor, 'digital.refunds.manage', tx))) return null;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      const planned = await this.deps.store.lock(scope, refundId, tx);
      if (
        planned?.state !== 'PLANNED' ||
        !planned.botActive ||
        planned.providerAlreadyRefunded ||
        !Number.isSafeInteger(planned.n) ||
        planned.n < 1 ||
        planned.n > MAX_EXECUTIONS ||
        (command !== undefined && planned.n !== command.expectedAttemptNumber)
      )
        return null;
      const requestSentAt = this.deps.clock.now();
      if (
        (planned.n > 1 && planned.nextActionAt === null) ||
        (planned.nextActionAt !== null && requestSentAt < planned.nextActionAt)
      )
        return null;
      const nextInquiryAt = after(requestSentAt, FIRST_INQUIRY_MINUTES);
      if (command !== undefined && !(await command.claim(tx))) return null;
      if (!(await this.deps.store.claim(scope, planned, requestSentAt, nextInquiryAt, tx)))
        return commandWriteConflict(command);
      return {
        ...planned,
        state: 'IN_FLIGHT' as const,
        requestSentAt,
        nextActionAt: nextInquiryAt,
      };
    });
    if (attempt === null) return 'UNAVAILABLE';

    const sent = await observe((signal) => this.deps.transport.send(attempt, signal));
    if (
      sent?.kind === 'EXACT_TRUE' &&
      sent.attemptKey === attempt.attemptKey &&
      sameCharge(attempt.charge, sent.charge)
    ) {
      if (await this.complete(scope, actor, attempt, sent.kind)) return 'COMPLETED';
    }
    await this.deps.uow.run(scope, (tx) =>
      this.deps.store.markUnknown(scope, attempt, this.deps.clock.now(), tx),
    );
    return 'HELD';
  }

  reconcile(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
    command?: DigitalRefundCommandAdmission,
  ): Promise<ReconcileResult> {
    return this.inquire(scope, actor, refundId, false, command);
  }

  reconcileDue(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
  ): Promise<ReconcileResult> {
    return this.inquire(scope, actor, refundId, true);
  }

  private async inquire(
    scope: TenantContext,
    actor: ActorContext,
    refundId: string,
    scheduled: boolean,
    command?: DigitalRefundCommandAdmission,
  ): Promise<ReconcileResult> {
    assertOutsideTransaction('A digital refund reconciliation');
    const prepared = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.authorize(scope, actor, 'digital.reconcile', tx))) return null;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      const attempt = await this.deps.store.lock(scope, refundId, tx);
      if (
        attempt === null ||
        !canRead(attempt) ||
        (command !== undefined && attempt.n !== command.expectedAttemptNumber)
      )
        return null;
      const now = this.deps.clock.now();
      const started = attempt.requestSentAt ?? attempt.createdAt;
      const last = after(started, ESCALATION_MINUTES);
      if (attempt.escalatedAt === null && now >= last) {
        if (command !== undefined && !(await command.claim(tx))) return null;
        if (!(await this.deps.store.escalate(scope, attempt, now, tx)))
          return commandWriteConflict(command);
        await this.deps.onEscalated(scope, actor, attempt, now, tx);
        return 'ESCALATED' as const;
      }
      if (
        !attempt.botActive ||
        (scheduled && attempt.escalatedAt !== null) ||
        now < after(started, FIRST_INQUIRY_MINUTES) ||
        (attempt.nextActionAt !== null && now < attempt.nextActionAt)
      )
        return null;
      const nextInquiryAt =
        attempt.escalatedAt === null
          ? nextInquiry(started, now, last)
          : after(now, PERIODIC_INQUIRY_MINUTES);
      if (command !== undefined && !(await command.claim(tx))) return null;
      if (!(await this.deps.store.startInquiry(scope, attempt, now, nextInquiryAt, tx)))
        return commandWriteConflict(command);
      return attempt;
    });
    if (prepared === null) return 'UNAVAILABLE';
    if (prepared === 'ESCALATED') return prepared;

    const found = await observe((signal) => this.deps.transport.read(prepared, signal));
    if (found === null || !sameCharge(prepared.charge, found.charge)) return 'UNVERIFIED';
    if (found.kind === 'OUTGOING_TRANSACTION') {
      return (await this.complete(scope, actor, prepared, found.kind))
        ? 'COMPLETED'
        : 'UNAVAILABLE';
    }
    return this.resolveNotExecuted(scope, actor, prepared, found);
  }

  private complete(
    scope: TenantContext,
    actor: ActorContext,
    attempt: DigitalRefundAttempt,
    evidence: DigitalRefundPositiveEvidence,
  ): Promise<boolean> {
    return this.deps.uow.run(scope, async (tx) => {
      const current = await this.deps.store.lock(scope, attempt.refundId, tx);
      if (!sameExecution(attempt, current)) return false;
      const at = this.deps.clock.now();
      if (!(await this.deps.store.complete(scope, current, evidence, at, tx))) return false;
      await this.deps.onCompleted(scope, actor, current, evidence, at, tx);
      return true;
    });
  }

  private resolveNotExecuted(
    scope: TenantContext,
    actor: ActorContext,
    attempt: DigitalRefundAttempt,
    evidence: Extract<DigitalRefundObservation, { kind: 'PROVEN_NOT_EXECUTED' }>,
  ): Promise<'RETRY_PLANNED' | 'FAILED' | 'UNVERIFIED' | 'UNAVAILABLE'> {
    if (
      evidence.attemptKey !== attempt.attemptKey ||
      (evidence.retryNotBefore !== null && !Number.isFinite(evidence.retryNotBefore.getTime()))
    )
      return Promise.resolve('UNVERIFIED');
    return this.deps.uow.run(scope, async (tx) => {
      const current = await this.deps.store.lock(scope, attempt.refundId, tx);
      if (!sameExecution(attempt, current) || current.requestSentAt === null) return 'UNAVAILABLE';
      const at = this.deps.clock.now();
      const minimum = after(current.requestSentAt, current.n === 1 ? 15 : 60);
      const retryAt =
        evidence.retrySafe && current.n < MAX_EXECUTIONS
          ? new Date(Math.max(+at, +minimum, evidence.retryNotBefore?.getTime() ?? 0))
          : null;
      if (!(await this.deps.store.resolveNotExecuted(scope, current, retryAt, at, tx)))
        return 'UNAVAILABLE';
      if (retryAt !== null) return 'RETRY_PLANNED';
      await this.deps.onDefinitiveFailure(scope, actor, current, at, tx);
      return 'FAILED';
    });
  }
}

function commandWriteConflict(command: DigitalRefundCommandAdmission | undefined): null {
  if (command !== undefined)
    throw new Error('Locked digital refund changed after command admission.');
  return null;
}

function after(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE_MS);
}

function nextInquiry(started: Date, now: Date, last: Date): Date {
  const early = [15, 60]
    .map((minutes) => after(started, minutes))
    .find((candidate) => candidate > now);
  return new Date(Math.min(+(early ?? after(now, PERIODIC_INQUIRY_MINUTES)), +last));
}

function canRead(attempt: DigitalRefundAttempt): boolean {
  return attempt.requestSentAt === null
    ? attempt.state === 'PLANNED' && attempt.providerAlreadyRefunded
    : attempt.state === 'UNKNOWN' || attempt.state === 'IN_FLIGHT';
}

function sameExecution(
  expected: DigitalRefundAttempt,
  actual: DigitalRefundAttempt | null,
): actual is DigitalRefundAttempt {
  return (
    actual !== null &&
    canRead(actual) &&
    actual.attemptKey === expected.attemptKey &&
    actual.n === expected.n &&
    actual.requestSentAt?.getTime() === expected.requestSentAt?.getTime() &&
    sameCharge(expected.charge, actual.charge)
  );
}

function sameCharge(expected: DigitalRefundCharge, actual: DigitalRefundCharge): boolean {
  return (
    actual.tenantId === expected.tenantId &&
    actual.paymentId === expected.paymentId &&
    actual.telegramUserId === expected.telegramUserId &&
    actual.botInstanceId === expected.botInstanceId &&
    actual.chargeId === expected.chargeId &&
    actual.chargeAt.getTime() === expected.chargeAt.getTime() &&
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
