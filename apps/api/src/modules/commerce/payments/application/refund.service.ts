import {
  AUTOMATIC_REFUND_CHANNEL,
  AUTOMATIC_REFUND_REASON,
  COMMERCE_ERROR_CODES,
  COMPENSATION_PAGE_DEFAULT,
  COMPENSATION_PAGE_MAX,
  ORDER_MACHINE,
  REFUND_METHOD_SUPPORT,
  SERVICE_REFUND_REQUEST_CHANNEL,
  SERVICE_REFUND_REQUEST_REFUND_REASON,
  errors,
  money,
  nextState,
  paymentIdSchema,
  refundIdSchema,
  refundFitsWithin,
  refundMayTransition,
  refundableMinor,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type Money,
  type OperationalEventRecorder,
  type OrderId,
  type OrderPurpose,
  type UserId,
  type PaymentId,
  type PermissionKey,
  type RefundChannel,
  type RefundId,
  type RefundRefusalReason,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type { OrderRepository } from '../../orders/application/ports.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { CashbackService } from '../../pricing/application/cashback.service.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { WalletRepository } from '../../wallet/application/ports.js';
import type { PaymentRecord, PaymentRepository } from './ports.js';
import type {
  CompensationCursor,
  CompensationPage,
  RefundRecord,
  RefundRepository,
} from './refund-ports.js';

/**
 * A path segment turned into an identifier, or a 404.
 *
 * Every id here names a `uuid` column. A cast satisfies the compiler and leaves the
 * string exactly as it arrived, so `/payments/not-a-uuid/refunds` reached PostgreSQL and
 * came back as `invalid input syntax for type uuid` — a 500 describing the database, for
 * a request whose only fault is naming nothing. NOT_FOUND is the truthful answer, and it
 * is the same answer a well-formed id for a row in another tenant already gets, which is
 * what stops this from telling an unauthorized caller which ids exist.
 */
function parseIdentifier<T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  value: string,
  what: 'payment' | 'refund',
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data === undefined) {
    throw what === 'payment'
      ? errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.')
      : errors.notFound(COMMERCE_ERROR_CODES.REFUND_NOT_FOUND, 'Unknown refund.');
  }
  return parsed.data;
}

export const REFUND_VIEW_PERMISSION = 'refunds.view' satisfies PermissionKey;
export const REFUND_ISSUE_PERMISSION = 'refunds.issue' satisfies PermissionKey;
/**
 * Reading the compensation list (D7) is reading PAYMENTS: Payment File 02 §21 lists it
 * beside the payment list, and the rows are what the payments did — not a refund an
 * operator issued, which `refunds.view` is for.
 */
export const COMPENSATION_VIEW_PERMISSION = 'payments.view' satisfies PermissionKey;

export interface RefundServiceDeps {
  readonly repository: RefundRepository;
  /** The payment READ, narrowed: this module reverses payments and must not decide them. */
  readonly payments: Pick<PaymentRepository, 'findById'>;
  /**
   * The ledger, for the one channel that moves money inside this process.
   *
   * `append` and `lockCustomer` only. `append` is idempotent at the database — an
   * `ON CONFLICT (tenant_id, reference) DO NOTHING` that re-reads on conflict — which is
   * what bounds a given refund to ONE credit; the repeated command itself is stopped
   * earlier, by the idempotency store. Nothing here may read a balance to decide
   * anything: a refund is bounded by the PAYMENT, never by what the wallet holds.
   */
  readonly wallet: Pick<WalletRepository, 'append' | 'lockCustomer' | 'findByReference'>;
  /**
   * The cashback lane's one entry into a refund (WP8 P9): when a refund reaches
   * `COMPLETED`, the share of the order's earned cashback it made owed is taken back in
   * the SAME transaction. Narrowed to that one method.
   */
  readonly cashback: Pick<CashbackService, 'reverseForRefund'>;
  /**
   * A referral commission the refunded order earned is taken back in proportion, in the
   * refund's own transaction and AFTER the cashback reversal (`docs/wp9-referral-audit.md`
   * F8, F9): the referee's lock first, then the older referrer's.
   */
  readonly referrals: {
    reverseForRefund(
      scope: TenantContext,
      actor: ActorContext,
      refund: RefundRecord,
      now: Date,
      tx: TransactionScope,
    ): Promise<void>;
  };
  /**
   * The ORDER an order payment settled, and the one edge an operator's refund takes on
   * it (`docs/wp10-payments-audit.md` P3): its read, and `PAID -> REFUNDED`.
   * Narrowed so this module cannot become a second place orders are managed from.
   */
  readonly guide: {
    purposes(
      scope: TenantContext,
      ids: readonly OrderId[],
    ): Promise<ReadonlyMap<OrderId, OrderPurpose | Error>>;
    pending(
      scope: TenantContext,
      orders: ReadonlyMap<OrderId, OrderPurpose>,
    ): Promise<ReadonlySet<OrderId>>;
    refunds(
      scope: TenantContext,
      ids: readonly PaymentId[],
    ): Promise<ReadonlyMap<PaymentId, readonly RefundRecord[] | Error>>;
  };
  readonly orders: Pick<OrderRepository, 'findById' | 'transition'>;
  /**
   * Whether the order's PURCHASE operation — the one of the type `PURCHASED_AS` names
   * for its purpose — is still undecided: planned, in flight, or UNKNOWN. A refund
   * waits for it (P3). A read, bound in the container to the operation repository.
   */
  readonly deliveries: {
    purchaseInProgress(
      scope: TenantContext,
      order: { readonly id: OrderId; readonly purpose: OrderPurpose },
      tx?: unknown,
    ): Promise<boolean>;
  };
  /**
   * R12 F1 item 3: the SUSPEND an operator's FULL refund of a service purchase or renewal plans
   * on that order's service, in the refund's own transaction — the provisioning planner an
   * operator's suspend uses (`ProvisioningService.planStatusWithin`), bound in the container.
   * A verdict, never a throw: a service that is not ACTIVE, or whose panel cannot suspend, is
   * NOT_PLANNED and the refund still completes (the money is owed either way); the order's
   * audit row says which.
   */
  readonly serviceSuspension: {
    suspendForFullRefund(
      scope: TenantContext,
      actor: ActorContext,
      input: {
        readonly orderId: OrderId;
        readonly purpose: OrderPurpose;
        /** The refunded customer: a service that has since changed hands is not suspended. */
        readonly customerId: UserId;
        /** The refund that made the payment whole: the planned operation's idempotency stem. */
        readonly refundId: string;
      },
      now: Date,
      tx: TransactionScope,
    ): Promise<
      | {
          readonly outcome: 'PLANNED';
          readonly serviceId: string;
          readonly operationId: string;
        }
      | {
          readonly outcome: 'NOT_PLANNED';
          readonly serviceId: string | null;
          readonly reason: string;
        }
    >;
  };
  /** `WalletEntryRecorded` for every REFUND credit, and `OrderRefunded` (P3, P4). */
  readonly outbox: OutboxWriter;
  /** `REFUND_COMPLETED`, in the transaction that completes the refund (P3). */
  readonly notifier: CustomerNotifier;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/** What one command was asked to do, so a replay answers with the same refund. */
interface RefundResult {
  readonly refundId: string;
}

/** A payment's refund history and the server's own arithmetic over it. */
export interface RefundLedgerView {
  readonly refunds: readonly RefundRecord[];
  readonly paid: Money;
  readonly consumedMinor: bigint;
  readonly refundableMinor: bigint;
  /** False when the payment cannot be refunded AT ALL, whatever the amount. */
  readonly refundable: boolean;
  /** Roadmap E3: why `refundable` is false — the write path's own refusal — or null. */
  readonly refusalReason: RefundRefusalReason | null;
}

/**
 * Money going back.
 *
 * Three commands — request, complete, fail — and the split is the design rather than a
 * decomposition of it. Requesting decides money SHOULD go back and reserves the amount;
 * completing records that it HAS gone back. Collapsing them would mean a manual refund
 * marking itself done the moment an operator pressed a button, which is the one thing
 * this whole lifecycle exists to prevent.
 *
 * ## What bounds a refund
 *
 * The CONFIRMED payment, and nothing else. Not the wallet balance — a customer who has
 * spent their refund is still owed it — and not anything the browser sent. The
 * refundable amount is `paid - consumed`, computed inside the transaction AFTER the
 * payment row is locked, which is what makes it hold under concurrency.
 *
 * ## The wallet credit lands exactly once
 *
 * Two mechanisms, and it is worth being precise about which does what, because a
 * mutation test showed the plausible account of this to be wrong.
 *
 * A REPLAY never reaches the ledger at all: `replay` answers a repeated idempotency key
 * with the refund already written. What the ledger guarantees is narrower and still
 * necessary — the reference is `${refundId}:refund`, DERIVED, so the ledger's unique
 * `(tenant_id, reference)` makes at most one credit exist for a given refund whatever
 * reaches it. That is what turns "one credit per refund" from a property of this code
 * path into a property of the data, and an integration test appends a second entry with
 * that reference by hand to prove it holds against a writer this class does not control.
 *
 * The original debit is never touched either way: a reversal is a new append-only entry,
 * which is `CLAUDE.md`'s rule and the reason the legacy mutable balance column is the
 * failure it names.
 */
/**
 * What an automatic refund records on an operator's refund it had to abandon.
 *
 * A constant rather than a sentence at the call site, because it is the one note a
 * reader will find on a refund nobody decided to fail, and it has to say who did.
 */
export const SUPERSEDED_BY_AUTOMATIC_REFUND =
  'Superseded by the automatic refund of an order that could not be delivered.';

/**
 * The currency witness (review of PR #247, CX1/F3): a payment whose consuming refunds are in
 * another currency is refused by `request`, so it is not refundable on any read either.
 */
function currencyWitness(
  payment: PaymentRecord,
  rows: readonly RefundRecord[],
): RefundRefusalReason | null {
  return rows.some(
    (refund) => refund.state !== 'FAILED' && refund.amount.currency !== payment.amount.currency,
  )
    ? 'CURRENCY_MISMATCH'
    : null;
}

/**
 * R12 F1 item 3: the purposes whose FULL refund suspends the order's service — a purchase
 * (`NEW_SERVICE`, `CUSTOM_SERVICE`) or a renewal (`RENEW`). A trial is never paid; an add-on's
 * refund takes back only what it added.
 */
const FULL_REFUND_SUSPENDS: ReadonlySet<OrderPurpose> = new Set<OrderPurpose>([
  'NEW_SERVICE',
  'CUSTOM_SERVICE',
  'RENEW',
]);

export class RefundService {
  constructor(private readonly deps: RefundServiceDeps) {}

  /**
   * The compensation list (Payment File 02 §21, D7): every automatic refund of an order
   * that could not be delivered, credited to the wallet. Keyset-paged, read-only, under
   * `payments.view`.
   */
  async compensations(
    scope: TenantContext,
    actor: ActorContext,
    query: { readonly limit?: number; readonly cursor?: CompensationCursor },
  ): Promise<CompensationPage> {
    await this.deps.guard.check(scope, actor, COMPENSATION_VIEW_PERMISSION);
    const limit = Math.min(
      Math.max(query.limit ?? COMPENSATION_PAGE_DEFAULT, 1),
      COMPENSATION_PAGE_MAX,
    );
    return this.deps.repository.listCompensations(scope, limit, query.cursor ?? null);
  }

  /**
   * Why an operator refund of this payment would be refused, or null — the SAME decision
   * `ledgerFor` renders and `request` refuses with (`refusalFor`, then the currency witness over
   * the consuming refunds). For the payment situation guide (review of PR #248, CX4), which
   * passes it through rather than keeping a second copy. A read: the caller has already charged
   * the permission for the payment it holds, and the write path decides again under its lock.
   */
  async refusalOf(
    scope: TenantContext,
    payment: PaymentRecord,
  ): Promise<RefundRefusalReason | null> {
    const refusal = await this.refusalFor(scope, payment);
    if (refusal !== null) return refusal;
    return currencyWitness(payment, await this.deps.repository.listForPayment(scope, payment.id));
  }

  /** Page-only projection. Retain the same precedence as refusalOf. No write
   * or locked read can take these advisory answers as its input. */
  async refusalsForGuide(scope: TenantContext, payments: readonly PaymentRecord[]) {
    const decisions = new Map<PaymentId, RefundRefusalReason | null | Error>();
    const candidates = new Map<PaymentId, OrderId>();
    for (const payment of payments) {
      const fixed = this.refundabilityOf(payment);
      if (fixed !== null || payment.orderId === null) decisions.set(payment.id, fixed);
      else candidates.set(payment.id, payment.orderId);
    }
    if (!candidates.size) return decisions;
    try {
      const purposes = await this.deps.guide.purposes(scope, [...new Set(candidates.values())]);
      const orders = new Map<OrderId, OrderPurpose>();
      for (const [id, purpose] of purposes)
        if (!(purpose instanceof Error)) orders.set(id, purpose);
      const pending = await this.deps.guide.pending(scope, orders);
      for (const [id, orderId] of candidates) {
        const purpose = purposes.get(orderId);
        if (purpose instanceof Error) decisions.set(id, purpose);
        else if (pending.has(orderId)) decisions.set(id, 'DELIVERY_IN_PROGRESS');
      }
      const remaining = payments.filter((payment) => !decisions.has(payment.id));
      const refunds = await this.deps.guide.refunds(
        scope,
        remaining.map((payment) => payment.id),
      );
      for (const payment of remaining) {
        const rows = refunds.get(payment.id) ?? [];
        decisions.set(payment.id, rows instanceof Error ? rows : currencyWitness(payment, rows));
      }
    } catch (error) {
      // A failed batch must never make an undecidable payment refundable.
      for (const id of candidates.keys()) {
        if (!decisions.has(id))
          decisions.set(id, error instanceof Error ? error : new Error('Unavailable refund facts'));
      }
    }
    return decisions;
  }

  /** A payment's refunds, with what is left to refund. Charges `refunds.view`. */
  async ledgerFor(
    scope: TenantContext,
    actor: ActorContext,
    paymentId: PaymentId,
  ): Promise<RefundLedgerView> {
    await this.deps.guard.check(scope, actor, REFUND_VIEW_PERMISSION);
    const payment = await this.requirePayment(scope, paymentId);
    const rows = await this.deps.repository.listForPayment(scope, paymentId);

    /*
     * Summed HERE from the rows just read rather than by a second query, so the list and
     * the total on the screen beneath it cannot disagree. The transactional read that
     * BOUNDS a refund is `consumptionFor`, under a lock; this one renders.
     */
    const consumedMinor = rows
      .filter((refund) => refund.state !== 'FAILED')
      .reduce((total, refund) => total + refund.amount.amountMinor, 0n);
    /*
     * ONE decision for the flag and the reason, the same one the write path refuses with —
     * the refusal, then the currency witness `request` checks after it over the CONSUMING
     * refunds (review of PR #247, CX1/F3): a payment whose refunds are in another currency is
     * refused there, so it is not "refundable" here.
     */
    const refusal = (await this.refusalFor(scope, payment)) ?? currencyWitness(payment, rows);

    return {
      refunds: rows,
      paid: payment.amount,
      consumedMinor,
      refundableMinor: refundableMinor(payment.amount.amountMinor, consumedMinor),
      refundable: refusal === null,
      refusalReason: refusal,
    };
  }

  /**
   * Records that money should go back, and moves it if the channel can.
   *
   * The whole of the bound is in here, in this order, and the order is the correctness:
   *
   * 1. authorize, before the replay lookup — a replay returns a ROW, and an unauthorized
   *    caller who guessed a key would be handed financial evidence;
   * 2. LOCK the payment, so the sum below is a decision rather than an observation;
   * 3. sum what is already consumed, inside that lock;
   * 4. `refundFitsWithin`, which is the one arithmetic rule;
   * 5. write the refund, and for the wallet channel the ledger entry in the SAME
   *    transaction — so there is no window in which a refund exists and the money has
   *    not moved, nor one in which the money moved and no refund records it.
   */
  async request(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly paymentId: string;
      readonly amountMinor: bigint;
      readonly reason: string;
    },
  ): Promise<RefundRecord> {
    /*
     * PARSED here, not cast.
     *
     * `payments.id` is a `uuid` column. A cast satisfies TypeScript and nothing else, so
     * a malformed `/payments/:paymentId/refunds` segment reached PostgreSQL and came back
     * as `invalid input syntax for type uuid` — a 500 for an identifier that simply does
     * not name anything, which is a 404. The wire schema now parses it too; this is the
     * copy that protects a caller which is not the HTTP surface.
     */
    const paymentId = parseIdentifier(paymentIdSchema, input.paymentId, 'payment');
    const denial = { action: 'refund.request', entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, REFUND_ISSUE_PERMISSION, denial);

    const requestHash = hashRequest({
      paymentId,
      // A decimal string: `bigint` has no JSON form, and two requests differing only in
      // amount must not hash identically — the second would be answered with the first.
      amountMinor: input.amountMinor.toString(),
      reason: input.reason,
    });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    const refundId = this.deps.ids.uuid() as RefundId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      REFUND_ISSUE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        /*
         * The lock BEFORE the sum, which is the whole of the concurrency story.
         *
         * Two requests for the full amount of one payment both read the same consumed
         * total without it, both pass `refundFitsWithin`, and the payment refunds twice.
         * The PAYMENT row is the lock because the bound is per payment — two refunds of
         * different payments never wait for each other.
         */
        const locked = await this.deps.repository.lockPayment(scope, paymentId, tx);
        if (!locked) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        const payment = await this.requirePayment(scope, paymentId, tx);
        const unrefundable = await this.refusalFor(scope, payment, tx);
        if (unrefundable !== null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
            'This payment cannot be refunded.',
            { reason: unrefundable },
          );
        }

        const consumption = await this.deps.repository.consumptionFor(scope, paymentId, tx);
        /*
         * A currency witness, asserted rather than assumed.
         *
         * Every refund of this payment is in the payment's own currency by construction,
         * so a disagreement here means a row nothing in this code could have written —
         * and summing across denominations would be the implicit conversion at a rate
         * nobody chose that `FBR-010` and the money model both refuse. Fail closed.
         */
        if (consumption.currency !== null && consumption.currency !== payment.amount.currency) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
            'This payment has refunds in another currency.',
            { reason: 'CURRENCY_MISMATCH' satisfies RefundRefusalReason },
          );
        }

        if (
          !refundFitsWithin({
            paidMinor: payment.amount.amountMinor,
            consumedMinor: consumption.consumedMinor,
            requestedMinor: input.amountMinor,
          })
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_EXCEEDS_REFUNDABLE,
            'That is more than this payment has left to refund.',
            {
              refundableMinor: refundableMinor(
                payment.amount.amountMinor,
                consumption.consumedMinor,
              ).toString(),
              currency: payment.amount.currency,
            },
          );
        }

        const channel = REFUND_METHOD_SUPPORT[payment.method].channel;
        const amount = money(input.amountMinor, payment.amount.currency);
        const immediate = channel === 'WALLET_CREDIT';

        const created = await this.deps.repository.create(
          scope,
          {
            id: refundId,
            paymentId,
            customerId: payment.customerId,
            orderId: payment.orderId,
            /*
             * The wallet channel is born COMPLETED because the ledger entry commits in
             * this same transaction — the ledger IS the wallet, so there is no later
             * moment at which the money arrives. The manual channel is born
             * AWAITING_EXTERNAL, and a person is what moves it on.
             */
            state: immediate ? 'COMPLETED' : 'AWAITING_EXTERNAL',
            channel,
            amount,
            reason: input.reason,
            requestedByAdminId: this.adminIdOf(actor),
            completedByAdminId: immediate ? this.adminIdOf(actor) : null,
            completedAt: immediate ? now : null,
            now,
          },
          tx,
        );

        if (immediate) {
          await this.creditWallet(scope, created, actor, now, tx);
          // After the credit, so the balance the reversal reads already holds it: on a
          // wallet refund the credit is always at least the reversal (P9).
          await this.deps.cashback.reverseForRefund(scope, actor, created, now, tx);
          await this.deps.referrals.reverseForRefund(scope, actor, created, now, tx);
          // Born COMPLETED, so its consequences are this transaction's (P3).
          await this.completed(scope, actor, created, payment, now, tx);
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'refund.request',
            entityType: 'Refund',
            entityId: created.id,
            before: null,
            after: auditView(created),
            result: 'SUCCESS',
          },
          tx,
        );
        await this.remember(scope, input.idempotencyKey, requestHash, created.id, tx);
        return created;
      },
    );
  }

  /**
   * Records that the external transfer actually happened.
   *
   * The manual channel's second step, and the reason `AWAITING_EXTERNAL` exists. Only an
   * operator with `refunds.issue` may say this, because saying it is the only evidence
   * the money left: this installation has no bank API, and inventing one would be the
   * silent-success defect with money attached.
   *
   * A refund already COMPLETED is answered WITH the refund rather than refused — that is
   * the end state the caller asked for, which is the rule `PAYMENT_STATE_INVALID` states
   * about a confirmation. A FAILED one is refused, because reviving it would release an
   * amount that is already accounted for.
   */
  async complete(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly refundId: string;
      readonly note: string;
      readonly externalReference: string | null;
    },
  ): Promise<RefundRecord> {
    // Parsed rather than cast, for the reason `request` states about `paymentId`.
    const refundId = parseIdentifier(refundIdSchema, input.refundId, 'refund');
    const denial = { action: 'refund.complete', entityType: 'Refund', entityId: refundId };
    await this.authorize(scope, actor, REFUND_ISSUE_PERMISSION, denial);

    const requestHash = hashRequest({
      refundId,
      note: input.note,
      externalReference: input.externalReference,
    });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      REFUND_ISSUE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        /*
         * The payment, then the refund row: the order `request` takes them in.
         *
         * The PAYMENT lock is new with P3 and it is not decoration. Whether this
         * completion finishes the payment is a SUM over its refunds, and two operators
         * completing the last two parts of one payment at once would each read the other
         * as still AWAITING_EXTERNAL, each conclude the payment was not yet whole, and
         * leave a fully refunded order PAID. Under the payment's lock the second sees the
         * first's COMPLETED row and moves the order. The refund's payment is read unlocked
         * to find it; `refunds.payment_id` is frozen (0073), so that read cannot be stale.
         */
        const unlocked = await this.deps.repository.findById(scope, refundId, tx);
        if (unlocked === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.REFUND_NOT_FOUND, 'Unknown refund.');
        }
        if (!(await this.deps.repository.lockPayment(scope, unlocked.paymentId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        const before = await this.requireRefundForUpdate(scope, refundId, tx);
        await this.refuseWorkflowRefund(scope, before, tx);

        // Already there. Answered with the refund, and NO audit row — an audit entry for
        // a change that did not happen is the legacy activity feed.
        if (before.state === 'COMPLETED') {
          await this.remember(scope, input.idempotencyKey, requestHash, refundId, tx);
          return before;
        }
        if (!refundMayTransition(before.state, 'COMPLETED')) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
            'This refund can no longer be completed.',
            { state: before.state },
          );
        }

        const after = await this.deps.repository.transition(
          scope,
          refundId,
          {
            from: before.state,
            to: 'COMPLETED',
            completedByAdminId: this.adminIdOf(actor),
            completedAt: now,
            externalReference: input.externalReference,
            completionNote: input.note,
          },
          now,
          tx,
        );
        if (after === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
            'Another operator changed this refund while the request was in flight.',
            { reason: 'STATE_RACE' },
          );
        }

        // The money has now actually gone back, so the cashback it bought goes back too.
        await this.deps.cashback.reverseForRefund(scope, actor, after, now, tx);
        await this.deps.referrals.reverseForRefund(scope, actor, after, now, tx);
        await this.completed(
          scope,
          actor,
          after,
          await this.requirePayment(scope, after.paymentId, tx),
          now,
          tx,
        );

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'refund.complete',
            entityType: 'Refund',
            entityId: refundId,
            before: auditView(before),
            after: auditView(after),
            result: 'SUCCESS',
          },
          tx,
        );
        await this.remember(scope, input.idempotencyKey, requestHash, refundId, tx);
        return after;
      },
    );
  }

  /**
   * Abandons a refund, RELEASING its amount back to the refundable balance.
   *
   * The honest alternative to deleting a row. A refund that should not have happened
   * stays visible and terminal, and the payment becomes refundable again by the sum
   * rather than by the evidence disappearing — which is the over-refund achieved by
   * destroying the record, and why 0073 forbids DELETE outright.
   *
   * A COMPLETED refund cannot be failed: the money is gone, and saying otherwise would
   * free an amount that has already left. The database refuses it too.
   */
  async fail(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly refundId: string;
      readonly note: string;
    },
  ): Promise<RefundRecord> {
    // Parsed rather than cast, for the reason `request` states about `paymentId`.
    const refundId = parseIdentifier(refundIdSchema, input.refundId, 'refund');
    const denial = { action: 'refund.fail', entityType: 'Refund', entityId: refundId };
    await this.authorize(scope, actor, REFUND_ISSUE_PERMISSION, denial);

    const requestHash = hashRequest({ refundId, note: input.note, intent: 'FAIL' });
    const replayed = await this.replay(scope, input.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      REFUND_ISSUE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const before = await this.requireRefundForUpdate(scope, refundId, tx);
        await this.refuseWorkflowRefund(scope, before, tx);

        if (before.state === 'FAILED') {
          await this.remember(scope, input.idempotencyKey, requestHash, refundId, tx);
          return before;
        }
        if (!refundMayTransition(before.state, 'FAILED')) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
            'A completed refund cannot be abandoned. The money has already gone back.',
            { state: before.state },
          );
        }

        const after = await this.deps.repository.transition(
          scope,
          refundId,
          { from: before.state, to: 'FAILED', completionNote: input.note },
          now,
          tx,
        );
        if (after === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
            'Another operator changed this refund while the request was in flight.',
            { reason: 'STATE_RACE' },
          );
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'refund.fail',
            entityType: 'Refund',
            entityId: refundId,
            before: auditView(before),
            after: auditView(after),
            result: 'SUCCESS',
          },
          tx,
        );
        await this.announce(actor, after, tx, { outcome: 'FAILED', cause: 'OPERATOR_FAILED' });
        await this.remember(scope, input.idempotencyKey, requestHash, refundId, tx);
        return after;
      },
    );
  }

  // --- WP19: the customer service refund request ------------------------------

  /**
   * RESERVES an approved amount of a service's source payment, inside the approving
   * transaction (`docs/wp19-service-refund-request-audit.md` T1, T3).
   *
   * A `REQUESTED` refund on the wallet channel: nothing is credited yet, but the row is in
   * `REFUND_CONSUMING_STATES`, so the existing bound — the payment's lock, then the sum —
   * decides this and any concurrent partial refund together. No second counter exists.
   *
   * The channel is the wallet whatever the payment arrived by: the owner's product rule
   * (`SERVICE_REFUND_REQUEST_CHANNEL`), which is why `REFUND_METHOD_SUPPORT` is not asked
   * here and still refuses an operator's own refund of a gateway payment. The bound is
   * `payments.amount`, which since WP18 is the principal alone, so a customer fee can
   * never be inside it.
   *
   * No permission is charged here: the caller holds `refunds.issue` and
   * `services.terminate` and has charged both before its transaction opened.
   */
  async reserveForServiceRefund(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly paymentId: PaymentId;
      readonly amountMinor: bigint;
    },
    tx: TransactionScope,
  ): Promise<RefundRecord> {
    if (!(await this.deps.repository.lockPayment(scope, input.paymentId, tx))) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    const payment = await this.requirePayment(scope, input.paymentId, tx);
    if (payment.state !== 'CONFIRMED' || payment.orderId === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
        'This payment cannot be refunded.',
        {
          reason: (payment.state !== 'CONFIRMED'
            ? 'PAYMENT_NOT_SETTLED'
            : 'TOPUP_CREDITED_TO_WALLET') satisfies RefundRefusalReason,
        },
      );
    }
    const order = await this.deps.orders.findById(scope, payment.orderId, tx);
    if (order !== null && (await this.deps.deliveries.purchaseInProgress(scope, order, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
        'This payment cannot be refunded while its purchase is undecided.',
        { reason: 'DELIVERY_IN_PROGRESS' satisfies RefundRefusalReason },
      );
    }
    const consumption = await this.deps.repository.consumptionFor(scope, payment.id, tx);
    if (consumption.currency !== null && consumption.currency !== payment.amount.currency) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
        'This payment has refunds in another currency.',
        { reason: 'CURRENCY_MISMATCH' satisfies RefundRefusalReason },
      );
    }
    if (
      !refundFitsWithin({
        paidMinor: payment.amount.amountMinor,
        consumedMinor: consumption.consumedMinor,
        requestedMinor: input.amountMinor,
      })
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_EXCEEDS_REFUNDABLE,
        'That is more than this payment has left to refund.',
        {
          refundableMinor: refundableMinor(
            payment.amount.amountMinor,
            consumption.consumedMinor,
          ).toString(),
          currency: payment.amount.currency,
        },
      );
    }

    const now = this.deps.clock.now();
    const created = await this.deps.repository.create(
      scope,
      {
        id: this.deps.ids.uuid() as RefundId,
        paymentId: payment.id,
        customerId: payment.customerId,
        orderId: payment.orderId,
        state: 'REQUESTED',
        channel: SERVICE_REFUND_REQUEST_CHANNEL,
        amount: money(input.amountMinor, payment.amount.currency),
        reason: SERVICE_REFUND_REQUEST_REFUND_REASON,
        requestedByAdminId: this.adminIdOf(actor),
        completedByAdminId: null,
        completedAt: null,
        now,
      },
      tx,
    );
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'refund.request',
        entityType: 'Refund',
        entityId: created.id,
        before: null,
        after: auditView(created),
        result: 'SUCCESS',
      },
      tx,
    );
    return created;
  }

  /**
   * Credits a reservation, exactly once, after the provider account was deleted.
   *
   * Called by the request sweep in the transaction that completes the request. The
   * payment's lock first, then the refund's, the order every refund writer takes them in.
   * A refund that is already COMPLETED is answered with itself and nothing is written: the
   * conditional transition below is what makes a replay a no-op, and the wallet's own
   * unique `<refundId>:refund` reference is the backstop under it.
   *
   * Only when its credit is there. A COMPLETED reservation with no `<refundId>:refund`
   * entry was closed by something other than this method — the release before WP19, whose
   * operator `complete` knows nothing of reservations and accepts one with no credit. That
   * is refused rather than answered: answering it would tell the customer their money was
   * returned when it was not, and crediting it now would be a guess about what the
   * operator who closed it did. The request stays EXECUTING, in front of an operator.
   *
   * `completed_by_admin_id` is the administrator who APPROVED: their final confirmation
   * authorised exactly this credit, contingent on the deletion that has now happened. It
   * is not a fabricated actor — it is the only person who decided anything here.
   */
  async settleServiceRefund(
    scope: TenantContext,
    actor: ActorContext,
    refundId: RefundId,
    tx: TransactionScope,
  ): Promise<RefundRecord> {
    const unlocked = await this.deps.repository.findById(scope, refundId, tx);
    if (unlocked === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.REFUND_NOT_FOUND, 'Unknown refund.');
    }
    if (!(await this.deps.repository.lockPayment(scope, unlocked.paymentId, tx))) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    const before = await this.requireRefundForUpdate(scope, refundId, tx);
    if (before.state === 'COMPLETED') {
      if ((await this.deps.wallet.findByReference(scope, `${refundId}:refund`, tx)) !== null) {
        return before;
      }
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This reservation was closed without its credit.',
        { reason: 'COMPLETED_WITHOUT_CREDIT' },
      );
    }
    if (before.state !== 'REQUESTED' || before.reason !== SERVICE_REFUND_REQUEST_REFUND_REASON) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This refund is not a reserved service refund.',
        { state: before.state },
      );
    }
    const now = this.deps.clock.now();
    const after = await this.deps.repository.transition(
      scope,
      refundId,
      {
        from: 'REQUESTED',
        to: 'COMPLETED',
        completedByAdminId: before.requestedByAdminId,
        completedAt: now,
      },
      now,
      tx,
    );
    if (after === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This refund changed while it was being settled.',
        { reason: 'STATE_RACE' },
      );
    }
    await this.creditWallet(scope, after, actor, now, tx, before.requestedByAdminId);
    // After the credit, so the balance the reversal reads already holds it (P9).
    await this.deps.cashback.reverseForRefund(scope, actor, after, now, tx);
    await this.deps.referrals.reverseForRefund(scope, actor, after, now, tx);
    await this.completed(
      scope,
      actor,
      after,
      await this.requirePayment(scope, after.paymentId, tx),
      now,
      tx,
      { notifyCustomer: false, serviceRemoved: true },
    );
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'refund.complete',
        entityType: 'Refund',
        entityId: refundId,
        before: auditView(before),
        after: auditView(after),
        result: 'SUCCESS',
      },
      tx,
    );
    return after;
  }

  /**
   * RELEASES a reservation whose deletion definitively failed: `REQUESTED -> FAILED`,
   * nothing credited, the amount back in the payment's refundable balance. A refund
   * already FAILED is answered with itself.
   *
   * It writes no `RefundFailed`. The caller's `ServiceRefundRequestResolved` FAILED, in
   * this transaction, is what the financial log says; and `RefundFailed.cause` stays the
   * two values the previous release reads strictly, so nothing written here can stall its
   * consumer after a rollback (Codex review of #83, round 4).
   */
  async releaseServiceRefund(
    scope: TenantContext,
    actor: ActorContext,
    refundId: RefundId,
    tx: TransactionScope,
  ): Promise<RefundRecord> {
    const before = await this.requireRefundForUpdate(scope, refundId, tx);
    if (before.state === 'FAILED') return before;
    if (before.state !== 'REQUESTED' || before.reason !== SERVICE_REFUND_REQUEST_REFUND_REASON) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This refund is not a reserved service refund.',
        { state: before.state },
      );
    }
    const now = this.deps.clock.now();
    const after = await this.deps.repository.transition(
      scope,
      refundId,
      { from: 'REQUESTED', to: 'FAILED', completionNote: 'DELETION_FAILED' },
      now,
      tx,
    );
    if (after === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This refund changed while it was being released.',
        { reason: 'STATE_RACE' },
      );
    }
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'refund.fail',
        entityType: 'Refund',
        entityId: refundId,
        before: auditView(before),
        after: auditView(after),
        result: 'SUCCESS',
      },
      tx,
    );
    return after;
  }

  // -------------------------------------------------------------------------

  /**
   * One append-only ledger entry, whose reference is derived from the refund.
   *
   * `${refundId}:refund` — derived, never supplied, so the ledger's unique
   * `(tenant_id, reference)` admits at most one credit for this refund. Not because a
   * replay arrives here — it does not, `replay` answers that first — but because the
   * one-to-one between a refund and its credit becomes a constraint rather than an
   * intention, and holds against any writer. The top-up path derives
   * `${paymentId}:topup` for the same reason.
   *
   * `lockCustomer` first, matching every other write to this ledger. A credit cannot
   * overdraw so it does not strictly need the serialisation, but taking the lock in one
   * order everywhere is what keeps two movements of one wallet from deadlocking.
   */
  /**
   * WP19: a service refund request's reservation belongs to its workflow. Completing it by
   * hand would mark money returned with no ledger entry (the wallet channel credits only in
   * `settleServiceRefund`), and failing it by hand would strand the request whose deletion
   * is already under way — so an operator's complete and fail both refuse it. Known by its
   * LINK from a request, never by its reason: the reason is free text an operator can type.
   */
  private async refuseWorkflowRefund(
    scope: TenantContext,
    refund: RefundRecord,
    tx: TransactionScope,
  ): Promise<void> {
    if (await this.deps.repository.isServiceRefundReservation(scope, refund.id, tx)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_STATE_INVALID,
        'This refund belongs to a customer refund request and is settled by it.',
        { state: refund.state, reason: 'SERVICE_REFUND_REQUEST' },
      );
    }
  }

  private async creditWallet(
    scope: TenantContext,
    refund: RefundRecord,
    actor: ActorContext,
    now: Date,
    tx: TransactionScope,
    /*
     * Whose decision the credit carries out. The acting admin by default; the sweep that
     * settles a service refund request acts as the system but carries out the approving
     * administrator's decision, and the ledger names them (Codex review of #83, round 6).
     */
    actorAdminId: string | null = this.adminIdOf(actor),
  ): Promise<void> {
    const present = await this.deps.wallet.lockCustomer(scope, refund.customerId, tx);
    if (!present) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }
    const { entry, inserted } = await this.deps.wallet.append(
      scope,
      {
        id: this.deps.ids.uuid(),
        customerId: refund.customerId,
        direction: 'CREDIT',
        reason: 'REFUND',
        amount: refund.amount,
        reference: `${refund.id}:refund`,
        orderId: refund.orderId,
        paymentId: refund.paymentId,
        actorAdminId,
        note: refund.reason,
        now,
      },
      tx,
    );
    /*
     * The ledger write announces itself (P4, D4), on BOTH lanes that reach here — an
     * operator's wallet refund and the automatic one — because it is one credit path.
     * Only when this transaction wrote the entry: a re-read is not a second movement.
     */
    if (inserted) {
      await this.deps.outbox.write(tx, actor, {
        eventType: 'WalletEntryRecorded',
        aggregateType: 'Wallet',
        aggregateId: entry.customerId,
        payload: {
          customerId: entry.customerId,
          entryId: entry.id,
          direction: entry.direction,
          reason: entry.reason,
          amountMinor: entry.amount.amountMinor.toString(),
          currency: entry.amount.currency,
        },
      });
    }
  }

  /**
   * What an OPERATOR's refund reaching `COMPLETED` does, in that transaction (P3).
   *
   * Two things, and deliberately nothing to the service — suspending or terminating it
   * is the operator's own explicit action, and the Web Admin says the service is still
   * active rather than acting on it silently.
   *
   * 1. The customer is told, once per completed refund: `REFUND_COMPLETED`, subject the
   *    refund row. A partial refund is a fact too, and a refund still AWAITING an
   *    external transfer is not one yet, which is why this runs only on completion.
   * 2. When the payment's COMPLETED refunds now come to its full amount, the order moves
   *    `PAID -> REFUNDED`, as a conditional UPDATE naming its `from`, and `OrderRefunded`
   *    is written beside it. A partial refund leaves the order PAID. Summed from the
   *    rows under the payment's lock, which every caller holds.
   *
   * NOT called by `refundUndeliverable`: that lane has already moved the order to
   * REFUNDED before it asks for the money, and tells the customer
   * `ORDER_REFUNDED_TO_WALLET` about the order itself — a second transition and a
   * second sentence would each be the same fact told twice.
   *
   * The order is NOT locked ahead of this, deliberately. Its UPDATE takes the row's
   * `FOR NO KEY UPDATE` lock, which a ledger insert naming the order (its foreign key's
   * `FOR KEY SHARE`) does not wait on — and the cashback and referral earners insert
   * exactly such an entry while holding the customer's lock this transaction is about
   * to take. A `FOR UPDATE` on the order first closed that cycle and PostgreSQL aborted
   * a completion with `40P01` (the mid-credit races in `cashback.test.ts` and
   * `referrals.test.ts`). Nothing else can move this order meanwhile: P3 refuses a
   * refund while its purchase operation is undecided, so the automatic refund — the
   * only other writer of `PAID -> REFUNDED` — has nothing left to discover.
   */
  /**
   * A refund reached a terminal state: the financial log hears of it (WP18), through the
   * outbox, in the transaction that moved it — so it is told exactly the transitions that
   * committed, and a log that cannot be delivered costs the refund nothing. Ids, the
   * channel code and the amount only; never the operator's note.
   */
  private async announce(
    actor: ActorContext,
    refund: RefundRecord,
    tx: TransactionScope,
    result:
      | { readonly outcome: 'COMPLETED' }
      | {
          readonly outcome: 'FAILED';
          readonly cause: 'OPERATOR_FAILED' | 'SUPERSEDED';
        },
  ): Promise<void> {
    const common = {
      refundId: refund.id,
      customerId: refund.customerId,
      paymentId: refund.paymentId,
      orderId: refund.orderId,
      channel: refund.channel,
      amountMinor: refund.amount.amountMinor.toString(),
      currency: refund.amount.currency,
    };
    if (result.outcome === 'COMPLETED') {
      await this.deps.outbox.write(tx, actor, {
        eventType: 'RefundCompleted',
        aggregateType: 'Payment',
        aggregateId: refund.paymentId,
        payload: common,
      });
      return;
    }
    await this.deps.outbox.write(tx, actor, {
      eventType: 'RefundFailed',
      aggregateType: 'Payment',
      aggregateId: refund.paymentId,
      payload: { ...common, cause: result.cause },
    });
  }

  private async completed(
    scope: TenantContext,
    actor: ActorContext,
    refund: RefundRecord,
    payment: PaymentRecord,
    now: Date,
    tx: TransactionScope,
    /**
     * WP19: a service refund request tells the customer `SERVICE_REFUND_REQUEST_APPROVED`
     * — the amount AND that the service was removed — in the same transaction, so the
     * generic `REFUND_COMPLETED` would be the same money told twice.
     */
    options: {
      readonly notifyCustomer: boolean;
      /**
       * WP19: the refund settles a request whose deletion already SUCCEEDED, so the order's
       * audit must not say the service was left alone (Codex review of #83, round 5).
       */
      readonly serviceRemoved?: boolean;
    } = { notifyCustomer: true },
  ): Promise<void> {
    if (options.notifyCustomer) {
      await this.deps.notifier.notify(
        scope,
        refund.customerId,
        'REFUND_COMPLETED',
        refund.id,
        now,
        tx,
      );
    }
    await this.announce(actor, refund, tx, { outcome: 'COMPLETED' });

    if (payment.orderId === null) return;
    const refunded = (await this.deps.repository.listForPayment(scope, payment.id, tx))
      .filter((row) => row.state === 'COMPLETED')
      .reduce((total, row) => total + row.amount.amountMinor, 0n);
    if (refunded < payment.amount.amountMinor) return;

    const to = nextState(ORDER_MACHINE, 'PAID', 'REFUND');
    /* istanbul ignore next -- the edge is frozen; this is the assertion that says so. */
    if (to === null) throw new Error('ORDER_MACHINE no longer allows REFUND from PAID.');
    const moved = await this.deps.orders.transition(
      scope,
      payment.orderId,
      'PAID',
      to,
      { refundedAt: now },
      now,
      tx,
    );
    // Not PAID any more — already REFUNDED by the other lane. One transition, one event.
    if (!moved) return;

    /*
     * R12 F1 item 3: a FULL refund of a service purchase or renewal no longer leaves that
     * service live on the panel. Its SUSPEND is planned in THIS transaction — reversible (an
     * operator may resume it), never a deletion — through the operator's own suspend planner.
     * Not for a service refund request, whose deletion already SUCCEEDED; not for an add-on
     * (traffic, time, users, a location change), whose refund takes back what it added and
     * leaves the service the customer already paid for. Before this the audit said only
     * `serviceLeftUntouched`, and the customer kept the service and the money.
     */
    let serviceSuspension: Record<string, unknown> | null = null;
    if (options.serviceRemoved !== true) {
      const order = await this.deps.orders.findById(scope, payment.orderId, tx);
      if (order !== null && FULL_REFUND_SUSPENDS.has(order.purpose)) {
        const planned = await this.deps.serviceSuspension.suspendForFullRefund(
          scope,
          actor,
          {
            orderId: order.id,
            purpose: order.purpose,
            customerId: refund.customerId,
            refundId: refund.id,
          },
          now,
          tx,
        );
        serviceSuspension =
          planned.outcome === 'PLANNED'
            ? {
                planned: true,
                serviceId: planned.serviceId,
                operationId: planned.operationId,
              }
            : { planned: false, serviceId: planned.serviceId, reason: planned.reason };
      }
    }

    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'order.refund',
        entityType: 'Order',
        entityId: payment.orderId,
        before: { state: 'PAID' },
        after: {
          state: to,
          paymentId: payment.id,
          refundedMinor: refunded.toString(),
          currency: payment.amount.currency,
          // What was done to the service: removed (a service refund request, settled only after
          // its deletion succeeded), its SUSPEND planned (R12 F1), or nothing — said with why.
          ...(options.serviceRemoved === true
            ? { serviceRemovedByRequest: true }
            : serviceSuspension !== null && serviceSuspension['planned'] === true
              ? { serviceSuspension }
              : {
                  serviceLeftUntouched: true,
                  ...(serviceSuspension === null ? {} : { serviceSuspension }),
                }),
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await this.deps.outbox.write(tx, actor, {
      eventType: 'OrderRefunded',
      aggregateType: 'Order',
      aggregateId: payment.orderId,
      payload: {
        customerId: payment.customerId,
        amountMinor: refunded.toString(),
        currency: payment.amount.currency,
        // An operator's words stay on the refund row; the event carries no free text.
        reason: null,
      },
    });
  }

  /**
   * The whole of a payment's remaining balance, back on the wallet, unattended.
   *
   * The money half of the product's second terminal outcome. `ORDER_MACHINE` has no
   * state for a paid order nobody delivered, so when a settlement or a provisioner
   * discovers it cannot deliver, the money goes back in the SAME transaction that
   * records that. This is the one implementation of that credit: the settlement lane
   * and the provisioner lane both call it, and neither writes a ledger entry of its
   * own. A second credit path would be a second answer to "how much did we give
   * back", and the whole point of a ledger is that there is one.
   *
   * ## What makes it exactly once
   *
   * The payment row is locked and the consumption summed AFTER the lock — the same
   * two steps, in the same order, that bound an operator's refund. A replay finds
   * `refundableMinor` at zero and returns `null` without writing anything, so a
   * settlement replayed after the refund committed credits nothing a second time.
   * The wallet's own `ON CONFLICT (tenant_id, reference) DO NOTHING` on
   * `<refundId>:refund` is the backstop underneath that, and neither is the other's
   * excuse: the lock is what stops two concurrent callers, the reference is what
   * stops one caller's retry.
   *
   * ## What it deliberately does NOT do
   *
   * It does not touch the order, release a capacity slot or tell the customer —
   * `UndeliverableOrderRefunder` does those, and calls this for the money. It does
   * not check a permission either: it runs inside a caller that has already
   * authorized, and a background lane that had to hold `refunds.issue` would be a
   * background lane an operator could accidentally revoke the refund of.
   *
   * ## Why it ignores `REFUND_METHOD_SUPPORT`
   *
   * `AUTOMATIC_REFUND_CHANNEL` states the reason in the contract: a bank transfer
   * cannot be reversed from inside a transaction and a gateway reversal has no
   * adapter, so the wallet is the only channel that can honour this promise with
   * nobody present. `GATEWAY` is `supported: false` there and refundable here, and
   * that is not an inconsistency — the table answers what an OPERATOR'S refund of a
   * method does, and an operator picking a wallet credit for a card payment is the
   * thing it exists to refuse.
   */
  async refundUndeliverable(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly payment: PaymentRecord;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<RefundRecord | null> {
    const payment = input.payment;
    if (!(await this.deps.repository.lockPayment(scope, payment.id, tx))) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }

    /*
     * AN OPERATOR'S UNFINISHED REFUND IS SUPERSEDED, NOT SUBTRACTED.
     *
     * `REFUND_CONSUMING_STATES` counts `REQUESTED` and `AWAITING_EXTERNAL` against the
     * refundable balance, and for the OPERATOR path that is exactly right: it stops two
     * operators each refunding the same payment in full. Here it was wrong. An external
     * refund that has not happened yet reserved its amount, this method credited only
     * the remainder, and the caller then made the order terminal — so when the operator
     * later marked that transfer `FAILED`, its amount became refundable again with no
     * path left to return it. The customer was permanently short, and nothing in the
     * system said so. Found by Codex.
     *
     * So the unfinished ones are FAILED here, in this transaction, freeing their
     * amounts before the sum below. `REFUND_TRANSITIONS` allows both edges, and the
     * transition is conditional on the state just read, so a concurrent completion
     * wins and its amount stays consumed.
     *
     * The cost is stated rather than hidden: an operator who has ALREADY sent the bank
     * transfer this refund describes, but not yet recorded it, will find the refund
     * abandoned and the whole amount returned to the wallet instead. That is
     * recoverable — they record what they sent — where a customer silently short of
     * their own money is not, and it is the direction this product's money rules
     * choose everywhere else.
     */
    for (const open of await this.deps.repository.listForPayment(scope, payment.id, tx)) {
      if (open.state !== 'REQUESTED' && open.state !== 'AWAITING_EXTERNAL') continue;
      const superseded = await this.deps.repository.transition(
        scope,
        open.id,
        {
          from: open.state,
          to: 'FAILED',
          completionNote: SUPERSEDED_BY_AUTOMATIC_REFUND,
        },
        input.now,
        tx,
      );
      // A concurrent completion won the row; that refund is not failed and says nothing.
      if (superseded !== null) {
        await this.announce(actor, superseded, tx, { outcome: 'FAILED', cause: 'SUPERSEDED' });
      }
    }

    const consumption = await this.deps.repository.consumptionFor(scope, payment.id, tx);
    if (consumption.currency !== null && consumption.currency !== payment.amount.currency) {
      /*
       * The same fail-closed the operator path takes, and for the same reason:
       * summing across denominations is the implicit conversion at a rate nobody
       * chose that `FBR-010` refuses. Throwing rolls the settlement back, which is
       * right — a transaction that cannot work out what it owes must not commit a
       * state change claiming it paid it.
       */
      throw errors.conflict(
        COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
        'This payment has refunds in another currency.',
        { reason: 'CURRENCY_MISMATCH' },
      );
    }

    const outstanding = refundableMinor(payment.amount.amountMinor, consumption.consumedMinor);
    if (outstanding <= 0n) return null;

    const created = await this.deps.repository.create(
      scope,
      {
        id: this.deps.ids.uuid() as RefundId,
        paymentId: payment.id,
        customerId: payment.customerId,
        orderId: payment.orderId,
        // Born COMPLETED because the ledger entry commits in this same transaction.
        // The ledger IS the wallet, so there is no later moment at which it arrives.
        state: 'COMPLETED',
        channel: AUTOMATIC_REFUND_CHANNEL,
        amount: money(outstanding, payment.amount.currency),
        reason: AUTOMATIC_REFUND_REASON,
        /*
         * Null on both, whoever the actor is, and that is the record being truthful.
         * Nobody decided this refund: an operator confirming a transfer set a
         * settlement in motion, and the settlement discovered it could not deliver.
         * Naming them as the requester would put their id on a decision they did not
         * take, which is what `refunds.requested_by_admin_id` exists to say.
         */
        requestedByAdminId: null,
        completedByAdminId: null,
        completedAt: input.now,
        now: input.now,
      },
      tx,
    );

    await this.creditWallet(scope, created, actor, input.now, tx);
    await this.announce(actor, created, tx, { outcome: 'COMPLETED' });

    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'refund.automatic',
        entityType: 'Refund',
        entityId: created.id,
        before: null,
        after: auditView(created),
        result: 'SUCCESS',
      },
      tx,
    );

    return created;
  }

  /**
   * Why this payment cannot be refunded at all, or null when it can.
   *
   * Three facts, and none of them is something a different amount would fix — which is
   * what separates them from `REFUND_EXCEEDS_REFUNDABLE`. Returned as a reason string
   * for the detail rather than thrown, so both the read path (which renders
   * `refundable: false`) and the write path (which refuses) use one decision.
   */
  private async refusalFor(
    scope: TenantContext,
    payment: PaymentRecord,
    tx?: TransactionScope,
  ): Promise<RefundRefusalReason | null> {
    const fixed = this.refundabilityOf(payment);
    if (fixed !== null || payment.orderId === null) return fixed;
    /*
     * DELIVERY_IN_PROGRESS (P3): the order's purchase operation is not terminal. Planned
     * or in flight, it may yet create the account; UNKNOWN, it may already have. Money
     * given back for an account the customer may be holding is the ambiguity the money
     * rules forbid — the rule that UNKNOWN is never refunded, applied to an operator.
     * A create that FAILED is answered by the automatic refund, not here.
     *
     * Asked of the ORDER, and after the three facts above, which are the more
     * fundamental refusals. Transient, unlike them: it clears when the operation ends.
     */
    const order = await this.deps.orders.findById(scope, payment.orderId, tx);
    if (order === null) return null;
    if (await this.deps.deliveries.purchaseInProgress(scope, order, tx)) {
      return 'DELIVERY_IN_PROGRESS';
    }
    return null;
  }

  private refundabilityOf(payment: PaymentRecord): RefundRefusalReason | null {
    if (payment.state !== 'CONFIRMED') return 'PAYMENT_NOT_SETTLED';
    /*
     * A wallet TOP-UP is not refundable through this service, and the reason is where its
     * money already went. Confirming a top-up appended a `TOPUP_RECEIPT` credit to the
     * customer's wallet. The channel below is derived from the payment METHOD alone, so a
     * top-up paid by bank transfer resolved to `EXTERNAL_MANUAL` — and an operator could
     * return the money through the bank while the customer kept, and could still spend,
     * the credit. One transfer, paid back twice.
     *
     * Reversing the credit instead is not a mechanical fix: the customer may have spent
     * it, and whether a wallet may go negative is `UNK-UM-005`, still open. So a top-up is
     * refused here — where the read path renders `refundable: false` for the same reason
     * — and `OQ-5H-04` records the decision that would make one refundable.
     */
    if (!REFUND_METHOD_SUPPORT[payment.method].supported) return 'CHANNEL_UNSUPPORTED';
    // After the channel: a method with no reversal channel at all is the more fundamental
    // refusal, and it is the one an operator can do nothing about.
    if (payment.orderId === null) return 'TOPUP_CREDITED_TO_WALLET';
    return null;
  }

  private async requirePayment(
    scope: TenantContext,
    id: PaymentId,
    tx?: unknown,
  ): Promise<PaymentRecord> {
    const payment = await this.deps.payments.findById(scope, id, tx);
    if (payment === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    return payment;
  }

  private async requireRefundForUpdate(
    scope: TenantContext,
    id: RefundId,
    tx: TransactionScope,
  ): Promise<RefundRecord> {
    const refund = await this.deps.repository.findByIdForUpdate(scope, id, tx);
    if (refund === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.REFUND_NOT_FOUND, 'Unknown refund.');
    }
    return refund;
  }

  /** The administrator behind this actor, or null for one that is not an administrator. */
  private adminIdOf(actor: ActorContext): string | null {
    return actor.type === 'WEB_ADMIN' || actor.type === 'TELEGRAM_ADMIN' ? actor.id : null;
  }

  private async replay(
    scope: TenantContext,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<RefundRecord | null> {
    const found = await this.deps.idempotency.find<RefundResult>(
      scope,
      'WEB',
      idempotencyKey,
      requestHash,
    );
    if (found === null) return null;
    return this.deps.repository.findById(scope, found.result.refundId as RefundId);
  }

  private async remember(
    scope: TenantContext,
    idempotencyKey: string,
    requestHash: string,
    refundId: RefundId,
    tx: TransactionScope,
  ): Promise<void> {
    await rememberOnce(
      this.deps.idempotency,
      scope,
      'WEB',
      idempotencyKey,
      requestHash,
      { refundId } satisfies RefundResult,
      tx,
    );
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }

  /** `recordMutationDenial`, not a bare check — see `ProductService.authorize`. */
  private async authorize(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: { action: string; entityType: string; entityId: string | null },
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(this.mutationDeps(), scope, actor, permission, denial, error);
      throw error;
    }
  }

  private async assertScopeActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation has stopped accepting work.',
      );
    }
  }
}

/**
 * Every field a before/after pair needs to answer what changed.
 *
 * The amount is a STRING because an audit payload is JSON and a `bigint` does not
 * survive it. The channel is here even though it never changes: an audit row is read on
 * its own, and one that omitted it would leave a reader unable to tell a wallet reversal
 * from a bank transfer somebody had to make by hand.
 */
function auditView(refund: RefundRecord): Record<string, unknown> {
  return {
    paymentId: refund.paymentId,
    customerId: refund.customerId,
    state: refund.state,
    channel: refund.channel,
    amountMinor: refund.amount.amountMinor.toString(),
    currency: refund.amount.currency,
    reason: refund.reason,
    requestedByAdminId: refund.requestedByAdminId,
    completedByAdminId: refund.completedByAdminId,
    externalReference: refund.externalReference,
    completionNote: refund.completionNote,
  };
}

/** The channel a payment method refunds through, for a surface that needs to say so. */
export function refundChannelFor(method: PaymentRecord['method']): RefundChannel {
  return REFUND_METHOD_SUPPORT[method].channel;
}
