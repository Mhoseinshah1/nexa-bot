import {
  ANTI_SPAM_CUSTOMER_BLOCKED_CODE,
  OPS_ERROR_CLASS_POLICY,
  opsAggregationKey,
  ANTI_SPAM_BLOCK_REASON,
  COMMERCE_ERROR_CODES,
  CUSTOMER_BLOCK_REASON_MAX_LENGTH,
  CUSTOMER_PAGE_DEFAULT,
  CUSTOMER_PAGE_MAX,
  errors,
  profileFactsFrom,
  telegramUserIdSchema,
  userIdSchema,
  type ActorContext,
  type AuditWriter,
  type BotInstanceId,
  type Clock,
  type CustomerArrival,
  type CustomerStatus,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type TenantContext,
  type UnitOfWork,
  type UserId,
} from '@nexa/contracts';
import { totalWithin } from '../../list-total-deadline.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import { runAuthorizedMutation } from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import {
  UNWIRED_LOGGER,
  recordQuietly,
} from '../../../platform/opslog/application/error-events.js';
/*
 * The store's OWN hash, not a second one written here.
 *
 * The first version of this file had a private copy built on
 * `JSON.stringify(payload, Object.keys(payload).sort())`, which is not a key
 * sort — the second argument is a REPLACER ARRAY, and it applies at every
 * depth. `profile` is nested, so its keys were not in the list and the profile
 * serialised as `{}`: every Telegram resolve hashed to the same value whatever
 * the customer was called, so the one thing the hash exists to catch — a key
 * reused with a different payload — could not be caught. The store exports a
 * real recursive stable stringify; there is no reason for a second.
 */
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  CustomerCursor,
  CustomerListing,
  CustomerRecord,
  CustomerRepository,
  CustomerSearch,
} from './ports.js';

/**
 * The permission an inbound Telegram update acts under.
 *
 * `maintenance.run`, the same key `RecordPingService` uses, because this is the same
 * kind of work: system work triggered by a customer. SYSTEM_JOB holds exactly that one
 * key and nothing else, so this is not a bypass — and the check is made for SYSTEM_JOB
 * like every other actor type, because `nexa-conventions` forbids an actor-type
 * exemption.
 */
export const RESOLVE_CUSTOMER_PERMISSION: PermissionKey = 'maintenance.run';

/** Operator-facing reads and writes use the keys that already exist. */
export const CUSTOMER_VIEW_PERMISSION: PermissionKey = 'users.view';
export const CUSTOMER_SEARCH_PERMISSION: PermissionKey = 'users.search';
export const CUSTOMER_BLOCK_PERMISSION: PermissionKey = 'users.block';

/*
 * The page and reason bounds come from the CONTRACT, not from here.
 *
 * `http.ts` declares them because a bound a caller is held to is part of the interface.
 * Two copies would be two numbers to keep in step, and the one that drifts is the one a
 * schema refuses past while a service silently clamps to something else.
 */

/** Where a customer arrives from; see `resolveFromUpdate`'s `intake`. */
export type CustomerIntake = 'TELEGRAM' | 'MINIAPP' | 'INTERNAL';

export interface CustomerServiceDeps {
  /**
   * Phase 6A PR-2: the bot's new-customer rate (`NEW_CUSTOMERS_PER_MINUTE`). Asked inside the
   * resolving transaction only when it is about to CREATE a customer; a refusal throws a
   * retryable error that rolls the creation back (`NewCustomerGate`). Absent: no limit.
   */
  readonly newCustomers?: { admit(tenantId: string): Promise<void> };
  readonly repository: CustomerRepository;
  readonly guard: PermissionGuard;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly idempotency: IdempotencyStore;
  /**
   * The transactional outbox, by its own interface rather than `EventPublisher`.
   *
   * `EventPublisher` declares `publish`; `OutboxWriter.write` is what every existing
   * module calls and what takes the transaction handle. Depending on the shape the
   * codebase actually has beats renaming a method to match a port nothing implements.
   */
  readonly outbox: OutboxWriter;
  /**
   * The referral program's one hook into registration (`docs/wp9-referral-audit.md` F2).
   *
   * Called inside the transaction that resolved the customer, with that transaction's own
   * `created` answer, so a referral commits with its referee or not at all. It refuses
   * rather than throws: a registration never fails because of the link it came through.
   */
  readonly referrals: {
    attributeOnArrival(
      scope: TenantContext,
      actor: ActorContext,
      input: {
        readonly refereeId: UserId;
        readonly created: boolean;
        readonly startPayload: string | null;
        readonly now: Date;
      },
      tx: TransactionScope,
    ): Promise<void>;
  };
  /**
   * R10 D5 (a): the `/start` captcha's one hook into registration, beside the referral's and
   * for the same reason — called inside the transaction that resolved the customer, with that
   * transaction's own `created`, so a captcha row exists only for a customer this very
   * transaction created while `start_captcha` was on, and commits with them or not at all.
   * Optional so a narrow wiring need not supply it; absent, nobody is ever asked.
   */
  readonly captcha?: {
    requireOnArrival(
      scope: TenantContext,
      input: { readonly customerId: string; readonly created: boolean; readonly now: Date },
      tx: TransactionScope,
    ): Promise<void>;
  };
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /**
   * FIX-05: where an anti-spam block's operational event is reported when it could not be
   * written. Optional so a unit test of the status rules need not supply one; the block
   * itself never depends on it.
   */
  readonly logger?: { warn: (context: Record<string, unknown>, message: string) => void };
  /**
   * Spec §9: whether this installation lets a customer stop promotional messages at all
   * (`customer_marketing_opt_out`). Optional so a narrow test wiring need not supply it;
   * absent reads as ON, the behaviour every installation had before the switch existed.
   */
  readonly features?: {
    isEnabled(
      scope: TenantContext,
      key: typeof MARKETING_OPT_OUT_FLAG | typeof REMINDER_OPT_OUT_FLAG,
      tx?: unknown,
    ): Promise<boolean>;
  };
}

/** Spec §9: the switch that lets a customer stop MARKETING broadcasts themselves. */
export const MARKETING_OPT_OUT_FLAG = 'customer_marketing_opt_out' as const;

/**
 * Round 11, B6: the switch that lets a customer turn their own service expiry / volume
 * reminders off. OFF by default — the opposite default of the promotional one, because this is
 * a new feature, not the behaviour before it existed.
 */
export const REMINDER_OPT_OUT_FLAG = 'customer_reminder_opt_out' as const;

/** Round 11, B6: the refusal `setRemindersOptOut` answers while the switch is off. */
export const REMINDER_OPT_OUT_DISABLED_REASON = 'REMINDER_OPT_OUT_DISABLED';

/**
 * Spec §9: the refusal `setMarketingOptOut` answers while the switch is off. A conflict, not
 * a denial — nobody lacks a permission; the installation does not offer the choice now.
 */
export const MARKETING_OPT_OUT_DISABLED_REASON = 'MARKETING_OPT_OUT_DISABLED';

/**
 * Customers.
 *
 * Two kinds of caller, and they are deliberately separated:
 *
 * - `resolveFromUpdate` runs on the webhook path, acts as SYSTEM_JOB, and is the only
 *   method that creates a customer. It is total in the sense that matters there: a
 *   profile field of an unexpected shape becomes null rather than an exception, because
 *   the alternative is an update Telegram redelivers for ever.
 * - `block`, `unblock`, `get` and `list` are operator commands under the `users.*`
 *   permissions, and they never create anything.
 *
 * A block is NOT reset by arrival. `resolveFromUpdate` refreshes metadata and
 * `last_seen_at` and never touches `status`; the repository's DO UPDATE list proves it
 * by omission, and `blocked survives /start` is a named test. The legacy system's
 * "re-adding an admin returns success and writes nothing" is this defect's mirror
 * image, and both come from a write path that silently decides a state it was not
 * asked about.
 */
/**
 * Where a status change was asked from, when a surface can say (WP10 follow-up §4, WP10G).
 *
 * The receipt message's Block User names the payment it was taken from and the capture that
 * read its reason, so the audit row answers "blocked from WHICH receipt". The Telegram customers
 * section names the capture that read its reason. Ids only. The Web sends none: its surface,
 * recorded from the actor, is the context.
 */
/**
 * What authorises anti-spam's block (WP20). The webhook acts as `SYSTEM_JOB`, which holds
 * `maintenance.run` and nothing else; see `CustomerService.blockForSpam`.
 */
export const ANTI_SPAM_BLOCK_PERMISSION: PermissionKey = 'maintenance.run';

export type CustomerStatusContext =
  | {
      /**
       * Anti-spam blocked the customer (WP20, brief §3.5): more than
       * `ANTI_SPAM_MAX_INTERACTIONS` interactions in `ANTI_SPAM_WINDOW_MS`.
       */
      readonly source: 'ANTI_SPAM';
      readonly interactions: number;
    }
  | {
      readonly source: 'RECEIPT_REVIEW';
      readonly paymentId: string;
      readonly captureId: string;
    }
  | {
      readonly source: 'CUSTOMERS_SECTION';
      readonly captureId: string;
    };

/**
 * A block's reason as it is stored (WP10G, closing OQ-WP10F-03): trimmed, and between one and
 * `CUSTOMER_BLOCK_REASON_MAX_LENGTH` code points — PostgreSQL's `length`, not UTF-16 units, so a
 * confirmed 500 emoji is 500 and not 250. Null for anything else.
 *
 * Refused, never cut, by every caller: a reason truncated is a different reason from the one the
 * operator confirmed, and it is the sentence the customer is shown.
 */
export function normaliseBlockReason(text: string | null | undefined): string | null {
  const trimmed = text?.trim() ?? '';
  if (trimmed === '') return null;
  if (Array.from(trimmed).length > CUSTOMER_BLOCK_REASON_MAX_LENGTH) return null;
  return trimmed;
}

export class CustomerService {
  constructor(private readonly deps: CustomerServiceDeps) {}

  /**
   * Resolve the customer behind an inbound update, creating them on first contact.
   *
   * The seven steps, in order, exactly as `nexa-conventions` fixes them. Two details
   * are specific to this path and both are load-bearing:
   *
   * `idempotencyKey` is the caller's — `telegram:<botInstanceId>:update:<updateId>` —
   * so a redelivered update is a replay and returns the first result rather than
   * bumping `last_seen_at` a second time. It is namespaced `TELEGRAM`, which is what
   * stops a Web Admin key consuming it.
   *
   * The upsert is ONE statement, so two concurrent first contacts do not race a
   * read-then-write. The loser takes the DO UPDATE branch and reports
   * `created: false`, which is the honest answer and not an error.
   */
  async resolveFromUpdate(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly telegramUserId: string;
      /** Telegram's raw `from`. Normalised here; never stored as given. */
      readonly from: unknown;
      readonly botInstanceId: BotInstanceId;
      /**
       * The payload of a `/start`, when this update is one and carries one. Read only by
       * the referral program, and only when this call CREATES the customer (WP9 F2).
       */
      readonly startPayload?: string | null;
      /**
       * Phase 6A PR-2 (security review of #410): where this customer arrives from. The two
       * public intakes, a Telegram update (`TELEGRAM`) and a Mini App launch (`MINIAPP`),
       * are held to the bot's `NEW_CUSTOMERS_PER_MINUTE`; only an explicitly trusted internal
       * caller (`INTERNAL`: an import, an operator tool, a test fixture) is not. Required, so
       * a new intake cannot forget to say which it is.
       */
      readonly intake: CustomerIntake;
    },
  ): Promise<{ readonly customer: CustomerRecord; readonly arrival: CustomerArrival }> {
    // 4. Validate at the boundary. A `from` of the wrong shape yields nulls; a
    //    telegram id of the wrong shape is refused, because it is IDENTITY and a
    //    normalised guess at an identity is a wrong row.
    const telegramUserId = telegramUserIdSchema.parse(input.telegramUserId);
    const profile = profileFactsFrom(input.from);
    const startPayload = input.startPayload ?? null;
    /*
     * The payload is deliberately NOT part of the hash. The key is Telegram's update id,
     * and an update's text cannot change under it, so the payload adds no protection — and
     * including it made every `/start <payload>` update a previous release remembered hash
     * differently here. Redelivered across an upgrade, that update was refused as a payload
     * mismatch on every retry instead of replaying the customer it had already created.
     */
    const requestHash = hashRequest({ telegramUserId, profile, bot: input.botInstanceId });

    /*
     * 3. Authorize BEFORE the replay lookup, not only inside the transaction.
     *
     * `runAuthorizedMutation` re-checks the permission inside the committing
     * transaction, which is the rule — but a replay never reaches it, and a replay
     * returns the customer. An unauthorized caller replaying somebody else's key
     * would have been answered with a row. The check is made twice on the first
     * call and exactly once on a replay, which is the shape every other command
     * here has.
     */
    await this.deps.guard.check(scope, actor, RESOLVE_CUSTOMER_PERMISSION);

    // 5. Idempotency: a replay returns the first result.
    const replay = await this.deps.idempotency.find<{
      customerId: string;
      arrival: CustomerArrival;
    }>(scope, 'TELEGRAM', input.idempotencyKey, requestHash);
    if (replay !== null) {
      const existing = await this.deps.repository.findById(
        scope,
        replay.result.customerId as UserId,
      );
      if (existing !== null) {
        /*
         * The arrival is RECOMPUTED for a blocked customer, never replayed.
         *
         * The stored arrival is a fact about the first processing; `status` is a fact
         * about now. An operator can block somebody between the two, and Telegram can
         * redeliver an update whose response was lost — which is the whole reason this
         * replay branch exists. Returning the stored `FIRST_SEEN` or `RETURNING`
         * alongside a row that is now BLOCKED made `replyFor` greet a blocked customer,
         * because it decides from the arrival alone.
         *
         * So the one rule that outranks everything is re-derived here rather than
         * trusted from the record. `FIRST_SEEN` and `RETURNING` are still replayed
         * verbatim: the difference between them is a fact about the first processing and
         * does not change afterwards.
         *
         * Found by review. M6 mutated `replyFor`'s BLOCKED branch and was killed by two
         * tests — both on the NON-replay path, so neither could see this.
         */
        const arrival: CustomerArrival =
          existing.status === 'BLOCKED' ? 'BLOCKED' : replay.result.arrival;
        return { customer: existing, arrival };
      }
      // The idempotency row survived its customer, which a restore can produce. Fall
      // through and resolve again rather than fail: the command is idempotent by
      // construction, so redoing it is safe and reporting a missing customer is not.
    }

    const now = this.deps.clock.now();
    const newId = this.deps.ids.uuid() as UserId;

    const outcome = await runAuthorizedMutation(
      {
        uow: this.deps.uow,
        guard: this.deps.guard,
        audit: this.deps.audit,
        opsLog: this.deps.opsLog,
        sessions: this.deps.sessions,
        clock: this.deps.clock,
      },
      scope,
      actor,
      RESOLVE_CUSTOMER_PERMISSION,
      { action: 'customer.resolve', entityType: 'Customer', entityId: null },
      async (tx) => {
        // Every write path reads scope activity INSIDE its transaction. A surface
        // checked the bot and the tenant on arrival; a stop can commit in between, and
        // `CLAUDE.md` records panels as the one module that skipped this.
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }

        const { customer, created } = await this.deps.repository.resolve(
          scope,
          {
            id: newId,
            telegramUserId,
            profile,
            botInstanceId: input.botInstanceId,
            now,
          },
          tx,
        );

        /*
         * BLOCKED outranks both other arrivals.
         *
         * A blocked customer who sends `/start` is not "returning": the surface must
         * not greet them, and deciding that here rather than in the surface means every
         * surface added later inherits it. The row's metadata was still refreshed,
         * which is deliberate — an operator looking at a blocked account wants to know
         * the name it is using now.
         */
        const arrival: CustomerArrival =
          customer.status === 'BLOCKED' ? 'BLOCKED' : created ? 'FIRST_SEEN' : 'RETURNING';

        // Over the bot's new-customer rate this throws, and the throw takes the creation
        // back with it: nothing is written, and Telegram delivers the update again.
        if (created && input.intake !== 'INTERNAL' && this.deps.newCustomers !== undefined) {
          await this.deps.newCustomers.admit(scope.tenantId);
        }

        if (created) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'customer.registered',
              entityType: 'Customer',
              entityId: customer.id,
              before: null,
              // The Telegram id is identity and belongs in the audit row. The name and
              // username are NOT: they are third-party text, they change, and an audit
              // row is one of the durable places `redaction.ts` exists to keep clean.
              after: { telegramUserId: customer.telegramUserId },
              result: 'SUCCESS',
            },
            tx,
          );
          // The TransactionScope, not the tenant scope: the writer takes the open
          // transaction so the event row commits with the customer row. A domain event
          // written outside the business transaction is an event that can exist for a
          // change that rolled back.
          await this.deps.outbox.write(tx, actor, {
            eventType: 'CustomerRegistered',
            aggregateType: 'Customer',
            aggregateId: customer.id,
            payload: {
              telegramUserId: customer.telegramUserId,
              botInstanceId: input.botInstanceId,
            },
          });
        }

        // After the customer and its registration event, in the same transaction: the
        // referral names a customer row that must already exist.
        await this.deps.referrals.attributeOnArrival(
          scope,
          actor,
          { refereeId: customer.id, created, startPayload, now },
          tx,
        );
        // R10 D5 (a): the captcha row, only for a customer THIS transaction created.
        await this.deps.captcha?.requireOnArrival(
          scope,
          { customerId: customer.id, created, now },
          tx,
        );

        await rememberOnce(
          this.deps.idempotency,
          scope,
          'TELEGRAM',
          input.idempotencyKey,
          requestHash,
          { customerId: customer.id, arrival },
          tx,
        );

        return { customer, arrival };
      },
    );

    return outcome;
  }

  /** One customer, for an operator. Never creates. */
  async get(scope: TenantContext, actor: ActorContext, id: string): Promise<CustomerRecord> {
    await this.deps.guard.check(scope, actor, CUSTOMER_VIEW_PERMISSION);
    const found = await this.deps.repository.findById(scope, this.customerId(id));
    if (found === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }
    return found;
  }

  /**
   * A page of customers.
   *
   * Searching requires `users.search` ON TOP of `users.view`, because a list is a view
   * of a tenant's own customers while a search by Telegram id is a lookup of a specific
   * person — a different question, which the permission catalogue already separates.
   */
  async list(
    scope: TenantContext,
    actor: ActorContext,
    query: {
      readonly search?: CustomerSearch;
      readonly limit?: number;
      readonly cursor?: CustomerCursor | null;
      /** The count chip's total; opt-in, and ignored with a cursor (see `OrderListQuery`). */
      readonly withTotal?: boolean;
    },
  ): Promise<CustomerListing> {
    await this.deps.guard.check(scope, actor, CUSTOMER_VIEW_PERMISSION);
    const search = query.search ?? {};
    if (search.purchaseFilter !== undefined) {
      await this.deps.guard.check(scope, actor, 'orders.view');
      await this.deps.guard.check(scope, actor, 'digital.orders.view');
    }
    const searching =
      search.telegramUserId !== undefined ||
      search.username !== undefined ||
      search.text !== undefined ||
      (search.usernamePrefix !== undefined && search.usernamePrefix !== '');
    if (searching) {
      await this.deps.guard.check(scope, actor, CUSTOMER_SEARCH_PERMISSION);
    }
    const limit = Math.min(Math.max(query.limit ?? CUSTOMER_PAGE_DEFAULT, 1), CUSTOMER_PAGE_MAX);
    // The count chip's total runs beside the page, never before it, and never fails it.
    const wantTotal = query.withTotal === true && (query.cursor ?? null) === null;
    const [page, total] = await Promise.all([
      this.deps.repository.list(scope, search, limit, query.cursor ?? null),
      wantTotal ? totalWithin(() => this.deps.repository.total(scope, search)) : null,
    ]);
    return { ...page, total };
  }

  /**
   * A customer id, or a refusal that is not a 500.
   *
   * `customers.id` is a `uuid` column, so a path segment that is not one reaches
   * PostgreSQL as `invalid input syntax for type uuid` — an unhandled error, logged as
   * an internal failure, answered as 500. That is exactly the defect `panels.id` had and
   * `panelId` was added for, and `userIdSchema` is the contract's own answer: a UUIDv7,
   * LOWER-CASED. The lower-casing is the load-bearing half. Postgres compares `uuid`
   * values case-insensitively, so `…89AB` and `…89ab` are one row while JavaScript `===`
   * says they are two — which is how the admin self-modification guard was once defeated
   * by re-casing an id in the path.
   *
   * Validated HERE rather than in the controller so a Telegram admin surface added later
   * inherits the rule instead of rediscovering it.
   *
   * Stricter than the cursor, deliberately: `keyset-cursor.ts` accepts any uuid version
   * because the id it carries only ever feeds a `>` comparison, while this one RESOLVES A
   * PERSON and a customer of this installation is always a v7 because `ids.uuid()` makes
   * them.
   */
  private customerId(candidate: string): UserId {
    const parsed = userIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a valid customer identifier.',
      );
    }
    return parsed.data;
  }

  /** Block. Idempotent, audited, and enforced by the server. */
  async block(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly reason: string | null;
      readonly context?: CustomerStatusContext;
    },
  ): Promise<CustomerRecord> {
    return (await this.blockWithOutcome(scope, actor, input)).customer;
  }

  /**
   * Block, and say whether THIS command changed the customer (WP10 follow-up §4).
   *
   * The same path as `block`, not a second one: the receipt message's Block User asks it so
   * it can answer "already blocked" truthfully — the conditional UPDATE is what knows, and a
   * status read beforehand would misreport a replay of its own block as somebody else's.
   * `context` names the receipt the block was taken from; it is carried in the audit row and
   * the request hash, and the `CustomerBlocked` event is unchanged.
   */
  async blockWithOutcome(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly reason: string | null;
      readonly context?: CustomerStatusContext;
    },
  ): Promise<{ readonly customer: CustomerRecord; readonly changed: boolean }> {
    const { customer, changed } = await this.setStatus(scope, actor, {
      idempotencyKey: input.idempotencyKey,
      customerId: input.customerId,
      to: 'BLOCKED',
      reason: input.reason,
      ...(input.context === undefined ? {} : { context: input.context }),
    });
    // `replayed` is internal to anti-spam's reporting; a replay answers exactly as the
    // first call did.
    return { customer, changed };
  }

  /**
   * Block a customer anti-spam caught flooding the bot (WP20, brief §3.5).
   *
   * The same `setStatus` as every other block, so the audit row, the `CustomerBlocked`
   * event, the activity check and the idempotency record cannot drift apart. What
   * differs is the reason (the owner's constant, `ANTI_SPAM_BLOCK_REASON`) and the
   * permission: the webhook acts as `SYSTEM_JOB`, which holds `maintenance.run` and never
   * `users.block`, and widening the job's grant would hand every background job the power
   * to block anybody. So this entry point, and only this one, is authorised by
   * `maintenance.run`, with a reason the caller cannot choose.
   *
   * The UPDATE is conditional on `ACTIVE`, so an administrator's block that won a race
   * keeps its own reason, and concurrent anti-spam blocks change the row once.
   */
  async blockForSpam(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly interactions: number;
    },
  ): Promise<{ readonly customer: CustomerRecord; readonly changed: boolean }> {
    const outcome = await this.setStatus(scope, actor, {
      idempotencyKey: input.idempotencyKey,
      customerId: input.customerId,
      to: 'BLOCKED',
      reason: ANTI_SPAM_BLOCK_REASON,
      context: { source: 'ANTI_SPAM', interactions: input.interactions },
      permission: ANTI_SPAM_BLOCK_PERMISSION,
    });
    /*
     * FIX-05: an actionable abuse fact for the operations log group (SECURITY). Only when
     * THIS call's transaction blocked the customer — a replay (which repeats the first
     * call's `changed: true` without doing anything), a concurrent block or an
     * administrator's earlier one changed nothing now and reports nothing — and after the block committed, so
     * the block never waits on, or fails because of, the log. One row per customer per
     * window: a flood that re-triggers it is one message with a counter.
     */
    if (outcome.changed && !outcome.replayed) {
      await recordQuietly(
        this.deps.opsLog,
        scope,
        {
          code: ANTI_SPAM_CUSTOMER_BLOCKED_CODE,
          severity: OPS_ERROR_CLASS_POLICY.SECURITY.storedSeverity,
          message: 'Anti-spam blocked a customer for flooding the bot.',
          dedupeKey: opsAggregationKey(
            `${ANTI_SPAM_CUSTOMER_BLOCKED_CODE}:${input.customerId}`,
            this.deps.clock.now(),
          ),
          context: {
            customerId: input.customerId,
            telegramUserId: outcome.customer.telegramUserId,
            reason: 'ANTI_SPAM',
            attempt: input.interactions,
          },
        },
        this.deps.logger ?? UNWIRED_LOGGER,
      );
    }
    return { customer: outcome.customer, changed: outcome.changed };
  }

  /** Unblock. The same machinery, so neither direction can forget a step. */
  async unblock(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly reason: string | null;
    },
  ): Promise<CustomerRecord> {
    return (
      await this.setStatus(scope, actor, {
        idempotencyKey: input.idempotencyKey,
        customerId: input.customerId,
        to: 'ACTIVE',
        reason: input.reason,
      })
    ).customer;
  }

  /**
   * Round N close (§D): the customer's own promotional opt-out, from their Telegram turn.
   *
   * Authorised by `maintenance.run`, as every customer-initiated write on the webhook path
   * is (`resolveFromUpdate`, the ticket desk): the surface acts as SYSTEM_JOB and the
   * customer named is the one the update resolved, never one the request chose. The
   * preference governs MARKETING broadcasts only — a payment, service or ticket notice is a
   * fact about their own account and still arrives — and ADR-0030's lane never reads it.
   * Idempotent under the update's key; a replay answers the first result. The change is a
   * conditional UPDATE, audited, and a `CustomerMarketingOptOutChanged` event.
   */
  /**
   * Spec §9: whether a customer may change their promotional preference right now. A
   * courtesy for the surface (draw the button or not, answer /stop with the refusal); the
   * write below decides again inside its own transaction.
   */
  async marketingOptOutAllowed(scope: TenantContext, tx?: unknown): Promise<boolean> {
    if (this.deps.features === undefined) return true;
    return this.deps.features.isEnabled(scope, MARKETING_OPT_OUT_FLAG, tx);
  }

  /**
   * Round 11, B6: whether a customer may change their reminder preference right now. A
   * courtesy for the surface (draw the button or not); the write decides again inside its own
   * transaction. Absent `features` reads as OFF — the flag's default — so a narrow test wiring
   * never offers the choice by accident.
   */
  async remindersOptOutAllowed(scope: TenantContext, tx?: unknown): Promise<boolean> {
    if (this.deps.features === undefined) return false;
    return this.deps.features.isEnabled(scope, REMINDER_OPT_OUT_FLAG, tx);
  }

  /**
   * Round 11, B6: the customer's OWN switch for the service expiry and volume reminders, from
   * their Telegram turn or their mini-app session.
   *
   * Authorised like `setMarketingOptOut` (`maintenance.run`, the surface acting as SYSTEM_JOB):
   * the customer named is the one the update or session resolved, never one a request chose,
   * so a customer can change only their own setting. Governs the service reminder sweep and
   * nothing else — a payment, delivery, wallet, security, ticket or administrator message is a
   * fact about their account and still arrives. Idempotent under the caller's key (a replay
   * answers the first result) and a conditional UPDATE (a second tap changes nothing and says
   * so). Refused, inside its transaction, while the feature flag is off.
   */
  async setRemindersOptOut(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly optedOut: boolean;
    },
  ): Promise<{ readonly customer: CustomerRecord; readonly changed: boolean }> {
    const customerId = this.customerId(input.customerId);
    const requestHash = hashRequest({ customerId, remindersOptOut: input.optedOut });
    await this.deps.guard.check(scope, actor, RESOLVE_CUSTOMER_PERMISSION);
    const namespace = actor.surface;
    const replay = await this.deps.idempotency.find<{ customerId: string; changed: boolean }>(
      scope,
      namespace,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      const replayed = await this.deps.repository.findById(
        scope,
        replay.result.customerId as UserId,
      );
      if (replayed !== null) return { customer: replayed, changed: replay.result.changed };
    }
    const now = this.deps.clock.now();
    const action = input.optedOut ? 'customer.reminders_opt_out' : 'customer.reminders_opt_in';
    return runAuthorizedMutation(
      {
        uow: this.deps.uow,
        guard: this.deps.guard,
        audit: this.deps.audit,
        opsLog: this.deps.opsLog,
        sessions: this.deps.sessions,
        clock: this.deps.clock,
      },
      scope,
      actor,
      RESOLVE_CUSTOMER_PERMISSION,
      { action, entityType: 'Customer', entityId: customerId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        /*
         * Authoritative, inside the transaction: while the installation does not offer the
         * choice, a stale button or an old mini-app screen changes NOTHING, and the stored
         * preference is kept exactly as it is.
         */
        if (!(await this.remindersOptOutAllowed(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation does not let customers change their reminder preference.',
            { reason: REMINDER_OPT_OUT_DISABLED_REASON },
          );
        }
        const before = await this.deps.repository.findById(scope, customerId, tx);
        if (before === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        const changed = await this.deps.repository.setRemindersOptOut(
          scope,
          customerId,
          input.optedOut,
          now,
          tx,
        );
        const after = await this.deps.repository.findById(scope, customerId, tx);
        if (after === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'Customer',
            entityId: customerId,
            before: { remindersOptOutAt: before.remindersOptOutAt?.toISOString() ?? null },
            after: {
              remindersOptOutAt: after.remindersOptOutAt?.toISOString() ?? null,
              changed,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        if (changed) {
          await this.deps.outbox.write(tx, actor, {
            eventType: 'CustomerReminderOptOutChanged',
            aggregateType: 'Customer',
            aggregateId: customerId,
            payload: { optedOut: input.optedOut },
          });
        }
        await rememberOnce(
          this.deps.idempotency,
          scope,
          namespace,
          input.idempotencyKey,
          requestHash,
          { customerId, changed },
          tx,
        );
        return { customer: after, changed };
      },
    );
  }

  async setMarketingOptOut(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly optedOut: boolean;
    },
  ): Promise<{ readonly customer: CustomerRecord; readonly changed: boolean }> {
    const customerId = this.customerId(input.customerId);
    const requestHash = hashRequest({ customerId, marketingOptOut: input.optedOut });
    await this.deps.guard.check(scope, actor, RESOLVE_CUSTOMER_PERMISSION);
    const namespace = actor.surface;
    const replay = await this.deps.idempotency.find<{ customerId: string; changed: boolean }>(
      scope,
      namespace,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      const replayed = await this.deps.repository.findById(
        scope,
        replay.result.customerId as UserId,
      );
      if (replayed !== null) return { customer: replayed, changed: replay.result.changed };
    }
    const now = this.deps.clock.now();
    const action = input.optedOut ? 'customer.marketing_opt_out' : 'customer.marketing_opt_in';
    return runAuthorizedMutation(
      {
        uow: this.deps.uow,
        guard: this.deps.guard,
        audit: this.deps.audit,
        opsLog: this.deps.opsLog,
        sessions: this.deps.sessions,
        clock: this.deps.clock,
      },
      scope,
      actor,
      RESOLVE_CUSTOMER_PERMISSION,
      { action, entityType: 'Customer', entityId: customerId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        /*
         * Spec §9, authoritative: while the installation does not let customers stop
         * promotions, /stop and every old opt-out or opt-in button change NOTHING — the
         * stored preference is kept exactly as it is (it becomes effective again when the
         * switch is turned back on). Decided here, inside the write's transaction, so a
         * stale callback cannot slip past a surface that checked before the switch moved.
         */
        if (!(await this.marketingOptOutAllowed(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation does not let customers change their promotional preference.',
            { reason: MARKETING_OPT_OUT_DISABLED_REASON },
          );
        }
        const before = await this.deps.repository.findById(scope, customerId, tx);
        if (before === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        const changed = await this.deps.repository.setMarketingOptOut(
          scope,
          customerId,
          input.optedOut,
          now,
          tx,
        );
        const after = await this.deps.repository.findById(scope, customerId, tx);
        if (after === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'Customer',
            entityId: customerId,
            before: { marketingOptOutAt: before.marketingOptOutAt?.toISOString() ?? null },
            after: {
              marketingOptOutAt: after.marketingOptOutAt?.toISOString() ?? null,
              changed,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        if (changed) {
          await this.deps.outbox.write(tx, actor, {
            eventType: 'CustomerMarketingOptOutChanged',
            aggregateType: 'Customer',
            aggregateId: customerId,
            payload: { optedOut: input.optedOut },
          });
        }
        await rememberOnce(
          this.deps.idempotency,
          scope,
          namespace,
          input.idempotencyKey,
          requestHash,
          { customerId, changed },
          tx,
        );
        return { customer: after, changed };
      },
    );
  }

  /**
   * Both directions, in one place.
   *
   * Two near-identical methods is how one of them eventually loses its audit row or its
   * activity check. The only asymmetry is the reason, which is stored on a block and
   * cleared on an unblock — a stale reason on an active customer would read as current.
   */
  private async setStatus(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly customerId: string;
      readonly to: CustomerStatus;
      readonly reason: string | null;
      readonly context?: CustomerStatusContext;
      /** `users.block` unless the caller is anti-spam. See `blockForSpam`. */
      readonly permission?: PermissionKey;
    },
  ): Promise<{
    readonly customer: CustomerRecord;
    readonly changed: boolean;
    /**
     * True when this call was answered from the idempotency store: `changed` is then what
     * the FIRST call did, and nothing happened now (Codex P2 on #251 — a replayed anti-spam
     * block was reported a second time).
     */
    readonly replayed: boolean;
  }> {
    const permission = input.permission ?? CUSTOMER_BLOCK_PERMISSION;
    // Before the hash, so a re-cased id cannot produce a second idempotency record for
    // the same command against the same row.
    const customerId = this.customerId(input.customerId);
    const reason = normaliseBlockReason(input.reason);
    // The context joins the hash only when there is one, so every key written before it
    // existed still replays as itself.
    const requestHash = hashRequest(
      input.context === undefined
        ? { customerId, to: input.to, reason }
        : { customerId, to: input.to, reason, context: input.context },
    );

    /*
     * Authorize the replay under the COMMAND's permission, not under `users.view`.
     *
     * This called `this.get`, which checks `users.view` — so an actor holding
     * `users.block` and not `users.view` could block a customer on the first call
     * and was denied on the replay of the same key. A replay must be the same
     * decision as the call it replays, or a retry after a timeout reports a
     * permission failure for a write that already happened.
     */
    await this.deps.guard.check(scope, actor, permission);

    /*
     * The key is remembered under the surface the ACTOR came from — the same `actor.surface`
     * the audit row records as `source_surface` — never a fixed `WEB` (OQ-WP10F-04). A Telegram
     * administrator's block and a Web operator's block are two commands from two surfaces, and
     * a record that called both `WEB` misstated where one came from and let a key from one
     * answer for the other.
     */
    const namespace = actor.surface;
    const replay = await this.deps.idempotency.find<{ customerId: string; changed?: boolean }>(
      scope,
      namespace,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      const replayed = await this.deps.repository.findById(
        scope,
        replay.result.customerId as UserId,
      );
      // `changed` is what the FIRST call did; a record from before it was remembered did
      // change something, or it would not have been the call it replays.
      if (replayed !== null) {
        return { customer: replayed, changed: replay.result.changed ?? true, replayed: true };
      }
      // The idempotency row outlived its customer, which a restore can produce.
      // Falling through redoes a command that is idempotent by construction; the
      // conditional UPDATE below finds no row and the caller gets a 404, which is
      // the truth rather than a stale success.
    }

    /*
     * The one rule every surface shares (WP10G, closing OQ-WP10F-03): a customer cannot be
     * blocked silently. The reason is mandatory, trimmed, non-empty and bounded — the receipt's
     * Block User already asked for one, the Web Admin and the Telegram customers section now do
     * too, and a caller that skips its own check is refused HERE. Refused before anything is
     * WRITTEN, so nothing is remembered and the same key can carry the corrected request. An
     * unblock keeps an optional reason: it is the audit's justification, and the stored one is
     * cleared below.
     *
     * Checked AFTER the replay lookup, which only reads: a reasonless block that an earlier
     * release accepted and whose answer was lost replays as itself instead of being refused
     * for a rule it predates (Codex review of PR #74).
     */
    if (input.to === 'BLOCKED' && reason === null) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.CUSTOMER_BLOCK_REASON_REQUIRED,
        `A block needs a reason: non-empty, at most ${String(CUSTOMER_BLOCK_REASON_MAX_LENGTH)} characters. It is shown to the customer.`,
      );
    }
    if (input.to === 'ACTIVE' && reason === null && (input.reason?.trim() ?? '') !== '') {
      // Over-long, not empty: an unblock's note is optional, but one this long is refused like
      // any other over-long field rather than silently cut.
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        `The reason is longer than ${String(CUSTOMER_BLOCK_REASON_MAX_LENGTH)} characters.`,
      );
    }
    const now = this.deps.clock.now();
    const from: CustomerStatus = input.to === 'BLOCKED' ? 'ACTIVE' : 'BLOCKED';

    return runAuthorizedMutation(
      {
        uow: this.deps.uow,
        guard: this.deps.guard,
        audit: this.deps.audit,
        opsLog: this.deps.opsLog,
        sessions: this.deps.sessions,
        clock: this.deps.clock,
      },
      scope,
      actor,
      permission,
      {
        action: input.to === 'BLOCKED' ? 'customer.block' : 'customer.unblock',
        entityType: 'Customer',
        entityId: customerId,
      },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }

        const before = await this.deps.repository.findById(scope, customerId, tx);
        if (before === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }

        const changed = await this.deps.repository.setStatus(
          scope,
          customerId,
          from,
          input.to,
          reason,
          now,
          tx,
        );

        /*
         * A no-op is still an authorized, audited, idempotency-consuming outcome.
         *
         * `nexa-conventions` forbids reporting success for a write that changed
         * nothing, and this does not: the audit row records `changed: false`, so the log
         * distinguishes "blocked them" from "they were already blocked". What it does
         * NOT do is throw, because the end state the operator asked for holds — and a
         * double-clicked Block that failed the second time would teach an operator that
         * the button is unreliable.
         */
        const after = await this.deps.repository.findById(scope, customerId, tx);
        if (after === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: input.to === 'BLOCKED' ? 'customer.block' : 'customer.unblock',
            entityType: 'Customer',
            entityId: after.id,
            before: { status: before.status, blockedReason: before.blockedReason },
            after: {
              status: after.status,
              changed,
              blockedReason: after.blockedReason,
              // Where the command came from, when a surface said: the receipt it was taken
              // from (WP10 follow-up §4). Ids only — the payment is linked, not copied.
              ...(input.context === undefined ? {} : { context: input.context }),
            },
            result: 'SUCCESS',
            ...(reason === null ? {} : { reason }),
          },
          tx,
        );

        if (changed) {
          await this.deps.outbox.write(tx, actor, {
            eventType: input.to === 'BLOCKED' ? 'CustomerBlocked' : 'CustomerUnblocked',
            aggregateType: 'Customer',
            aggregateId: after.id,
            payload: { reason },
          });
        }

        await rememberOnce(
          this.deps.idempotency,
          scope,
          namespace,
          input.idempotencyKey,
          requestHash,
          { customerId: after.id, changed },
          tx,
        );

        return { customer: after, changed, replayed: false };
      },
    );
  }
}
