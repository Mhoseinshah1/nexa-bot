import { customerListOrder } from '@nexa/contracts';
import { and, asc, desc, eq, getTableColumns, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type {
  CustomerStatus,
  ListSearchTerm,
  ListTotal,
  RecordSource,
  UserId,
} from '@nexa/contracts';
import type { BotInstanceId, ScopeContext, TenantContext } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customerTagAssignments,
  customers,
} from '../../../../infrastructure/persistence/schema.js';
import { lowerPrefix } from '../../../../infrastructure/persistence/list-search.js';
import { listTotal } from '../../../../infrastructure/persistence/list-total.js';
import type {
  CustomerCursor,
  CustomerPage,
  CustomerRecord,
  CustomerRepository,
  CustomerResolution,
  CustomerSearch,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { purchaseFilterPredicate } from '../../reporting/infrastructure/purchase-filter.js';

/**
 * Customers, in PostgreSQL.
 *
 * Every query has `eq(customers.tenantId, …)` in its WHERE clause, including the
 * primary-key lookups. That is not redundant: a primary-key lookup without the tenant
 * returns another tenant's row, and the caller then decides what to do with something
 * it should never have seen. Filtering in the query means the row never leaves the
 * database, so there is no later check to forget — the same reasoning
 * `drizzle-panel.repository.ts` states.
 */
@ScopeBound()
export class DrizzleCustomerRepository implements CustomerRepository {
  constructor(
    private readonly db: Database,
    private readonly options: {
      /**
       * OI-1 (`CUSTOMER_FIRST_BOT_FILL_ON_CONTACT`): fill a NULL `first_bot_instance_id`
       * on contact. Default false = the upsert is exactly as it was.
       */
      readonly fillFirstBotOnContact?: boolean;
    } = {},
  ) {}

  /**
   * The open transaction's executor, or the pool.
   *
   * `.tx`, not the handle itself. A `TransactionScope` WRAPS the drizzle
   * transaction — it carries the correlation id and the scope alongside it — so
   * casting it straight to an executor produced an object with no `.select`, and
   * every call made inside a transaction threw `this.exec(...).select is not a
   * function`. It was invisible outside a transaction, because the `?? this.db`
   * branch is the one the reads take; the failing calls were the block, the
   * unblock and the Telegram resolve, which is to say every write.
   *
   * The same three-line helper four other repositories have, spelled the same
   * way for the same reason.
   */
  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * Find-or-create in ONE statement.
   *
   * `ON CONFLICT (tenant_id, telegram_user_id) DO UPDATE` is what makes two concurrent
   * first `/start` commands safe with no lock and no retry: both insert, one conflicts,
   * and the conflicting one takes the update branch and returns the winner's row.
   *
   * `xmax = 0` is how the statement reports which branch ran. It is a system column
   * Postgres sets on a row an UPDATE touched, so zero means "this row came from the
   * INSERT". The alternative — comparing the returned id to the one offered — would be
   * wrong for a second call from the same process that happened to pass the same id.
   *
   * `status` is deliberately absent from the DO UPDATE list. A metadata refresh is not
   * a review of an operator's block, and a path that quietly unblocked on `/start`
   * would be a block that any customer could lift.
   */
  async resolve(
    scope: TenantContext,
    input: {
      readonly id: UserId;
      readonly telegramUserId: string;
      readonly profile: {
        readonly username: string | null;
        readonly firstName: string | null;
        readonly lastName: string | null;
        readonly languageCode: string | null;
      };
      readonly botInstanceId: BotInstanceId;
      readonly now: Date;
    },
    tx?: unknown,
  ): Promise<CustomerResolution> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(customers)
      .values({
        id: input.id,
        tenantId,
        telegramUserId: input.telegramUserId,
        username: input.profile.username,
        firstName: input.profile.firstName,
        lastName: input.profile.lastName,
        languageCode: input.profile.languageCode,
        status: 'ACTIVE',
        firstBotInstanceId: input.botInstanceId,
        firstSeenAt: input.now,
        lastSeenAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [customers.tenantId, customers.telegramUserId],
        set: {
          username: input.profile.username,
          firstName: input.profile.firstName,
          lastName: input.profile.lastName,
          languageCode: input.profile.languageCode,
          /*
           * The GREATER of the two, so activity never moves backwards.
           *
           * Each turn captures `Clock.now()` before opening its transaction, so two
           * concurrent updates from one customer can commit out of order: the one
           * holding the earlier timestamp reaches this upsert last and, assigning
           * unconditionally, overwrote `last_seen_at` with the older value. An operator
           * reading that column is answering "when did I last hear from them", and a
           * column that goes backwards is the "reads as activity and is not" case
           * `bot-runtime.ts` names as the reason this is written on every contact.
           *
           * `excluded` is the row this statement proposed; `customers.last_seen_at` is
           * what is already stored. `updatedAt` is deliberately NOT guarded the same
           * way — it records when the row was last written, which is now, whichever
           * statement wins.
           */
          lastSeenAt: sql`greatest(${customers.lastSeenAt}, excluded.last_seen_at)`,
          updatedAt: input.now,
          /*
           * OI-1: fill the bot link ONCE. `COALESCE(stored, proposed)` keeps an existing
           * link (the column means the FIRST bot) and fills a NULL one (an imported
           * customer) in the same statement, so two concurrent first contacts cannot
           * disagree: the row lock serialises them and the second sees the first's value.
           * Absent unless the operator turned it on.
           */
          ...(this.options.fillFirstBotOnContact === true
            ? {
                firstBotInstanceId: sql`coalesce(${customers.firstBotInstanceId}, excluded.first_bot_instance_id)`,
              }
            : {}),
        },
      })
      .returning({
        ...getTableColumns(customers),
        /** Zero when this row came from the INSERT. See the docblock. */
        insertedByThisStatement: sql<boolean>`(xmax = 0)`,
      });

    const first = rows[0];
    if (first === undefined) {
      // Unreachable: an upsert with a DO UPDATE branch always returns a row. Stated
      // rather than non-null-asserted, because a silent `undefined` here would surface
      // as a missing customer on the one path that must not have one.
      throw new Error('the customer upsert returned no row');
    }
    return { customer: toRecord(first), created: first.insertedByThisStatement === true };
  }

  async findById(scope: ScopeContext, id: UserId, tx?: unknown): Promise<CustomerRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * One page, by keyset.
   *
   * `limit + 1` rows are read and the extra one is discarded, which is how the page
   * knows whether there is a next one without a second COUNT.
   *
   * The row comparison follows the selected order, with the same direction for
   * the timestamp and ID. Cursor timestamps retain PostgreSQL microseconds.
   * The timestamp is rendered with `to_char` for the
   * same reason, and explicitly rather than by `::text`, because `::text` follows the
   * session's `DateStyle` and this has to be the same string on every connection.
   */
  async list(
    scope: TenantContext,
    search: CustomerSearch,
    limit: number,
    cursor: CustomerCursor | null,
    tx?: unknown,
  ): Promise<CustomerPage> {
    const rows = await this.listStatement(scope, search, limit, cursor, tx);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toRecord),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.id as UserId }
          : null,
    };
  }

  /**
   * The page statement, exposed so a PLAN regression can explain it.
   *
   * Public for the same reason `DrizzlePanelRepository.pageKeysQuery` is: the plan test
   * has to explain the statement this code issues, and a retyped equivalent in a test
   * proves a plan for a query nobody runs. `panel-monitor-scale.test.ts` records that
   * failure in full — a green plan assertion against a simplified `SELECT` while
   * production also joined two child tables.
   *
   * Returns the drizzle builder rather than rows, so `customers-plan.test.ts` can call
   * `.toSQL()` on the very thing `list` awaits.
   */
  listStatement(
    scope: TenantContext,
    search: CustomerSearch,
    limit: number,
    cursor: CustomerCursor | null,
    tx?: unknown,
  ) {
    const tenantId = requireTenantId(scope);
    const conditions = this.searchConditions(tenantId, search);
    const mode = customerListOrder(search.status, search.sort);
    const timestamp =
      mode === 'blocked'
        ? customers.blockedAt
        : mode === 'activity'
          ? customers.lastSeenAt
          : customers.createdAt;
    if (mode === 'blocked') conditions.push(isNotNull(customers.blockedAt));
    const oldest = mode === 'oldest';
    const order = oldest ? asc : desc;
    if (cursor !== null) {
      conditions.push(
        sql`(${timestamp}, ${customers.id}) ${oldest ? sql`>` : sql`<`} (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    return this.exec(tx)
      .select({
        ...getTableColumns(customers),
        /** The cursor's own half of the key, in the one spelling the cursor carries. */
        createdAtText: sql<string>`to_char(${timestamp} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(customers)
      .where(and(...conditions))
      .orderBy(order(timestamp), order(customers.id))
      .limit(limit + 1);
  }

  /**
   * The count chip's total for the same filters the list applies, without its cursor
   * (PR-10). Exact when available within the count budget.
   */
  total(scope: TenantContext, search: CustomerSearch): Promise<ListTotal | null> {
    return listTotal(
      this.db,
      scope,
      customers,
      and(...this.searchConditions(requireTenantId(scope), search))!,
    );
  }

  /** The list's filters, tenant first — shared by the page statement and the total. */
  private searchConditions(tenantId: string, search: CustomerSearch): SQL[] {
    const conditions: SQL[] = [eq(customers.tenantId, tenantId)];

    if (search.telegramUserId !== undefined) {
      // Exact. A prefix match here would be a way to enumerate Telegram ids.
      conditions.push(eq(customers.telegramUserId, search.telegramUserId));
    }
    if (search.usernamePrefix !== undefined && search.usernamePrefix !== '') {
      /*
       * A PREFIX match, against `customers_tenant_username_idx`.
       *
       * The index is `(tenant_id, lower(username) text_pattern_ops)`, and the operator
       * class is what makes this line indexable at all: a default-collation btree
       * cannot serve `LIKE 'x%'`, so before migration 0036 the planner ignored the
       * index entirely and filtered a `customers_tenant_created_idx` walk — 12 289 rows
       * discarded to return 26, measured on 20 000 customers in one tenant. This
       * comment previously asserted the index was used, which was a promise the plan
       * did not keep; `customers-plan.test.ts` now reads the plan so neither half can
       * drift from the other again.
       *
       * `like` with a BOUND parameter, and the pattern built from an escaped needle: a
       * username containing `%` or `_` would otherwise match more than it spelled.
       */
      const needle = search.usernamePrefix.toLowerCase().replace(/[\\%_]/g, '\\$&');
      conditions.push(sql`lower(${customers.username}) like ${`${needle}%`}`);
    }
    if (search.username !== undefined) {
      // Exact, on the same `lower(username)` expression the index is built over.
      conditions.push(sql`lower(${customers.username}) = ${search.username.toLowerCase()}`);
    }
    if (search.status !== undefined) {
      conditions.push(eq(customers.status, search.status));
    }
    if (search.source !== undefined) conditions.push(eq(customers.source, search.source));
    if (search.text !== undefined) conditions.push(customerTextCondition(search.text));
    if (search.tagId !== undefined) conditions.push(customerTagCondition(tenantId, search.tagId));
    if (search.purchaseFilter !== undefined)
      conditions.push(purchaseFilterPredicate(sql`${customers}`, search.purchaseFilter));
    return conditions;
  }

  /**
   * A conditional UPDATE naming the state it expects to find.
   *
   * `WHERE status = from` is the whole mechanism. Two operators pressing Block at once,
   * or one pressing it twice, produce one row change and one `false` — and the `false`
   * is a successful no-op, not an error, because the end state the caller asked for is
   * the end state that holds.
   */
  async setStatus(
    scope: TenantContext,
    id: UserId,
    from: CustomerStatus,
    to: CustomerStatus,
    reason: string | null,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({
        status: to,
        // The CHECK constraint requires the time and the status to agree, so they are
        // set together rather than in two statements that could be separated later.
        blockedAt: to === 'BLOCKED' ? now : null,
        blockedReason: to === 'BLOCKED' ? reason : null,
        // Every caller of this block writes under the copy that says the customer sees the
        // reason; a row blocked before that copy existed keeps FALSE (pre-release V2).
        blockedReasonShown: to === 'BLOCKED' && reason !== null,
        updatedAt: now,
      })
      .where(
        and(eq(customers.tenantId, tenantId), eq(customers.id, id), eq(customers.status, from)),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setMarketingOptOut(
    scope: TenantContext,
    id: UserId,
    optedOut: boolean,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({ marketingOptOutAt: optedOut ? now : null, updatedAt: now })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          optedOut
            ? sql`${customers.marketingOptOutAt} IS NULL`
            : sql`${customers.marketingOptOutAt} IS NOT NULL`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setRemindersOptOut(
    scope: TenantContext,
    id: UserId,
    optedOut: boolean,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({ remindersOptOutAt: optedOut ? now : null, updatedAt: now })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          optedOut
            ? sql`${customers.remindersOptOutAt} IS NULL`
            : sql`${customers.remindersOptOutAt} IS NOT NULL`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setChannelMembershipExemption(
    scope: TenantContext,
    id: UserId,
    exempt: boolean,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({ channelMembershipExemptAt: exempt ? now : null, updatedAt: now })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          exempt
            ? sql`${customers.channelMembershipExemptAt} IS NULL`
            : sql`${customers.channelMembershipExemptAt} IS NOT NULL`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setPhoneVerificationExemption(
    scope: TenantContext,
    id: UserId,
    exempt: boolean,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({ phoneVerificationExemptAt: exempt ? now : null, updatedAt: now })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          exempt
            ? sql`${customers.phoneVerificationExemptAt} IS NULL`
            : sql`${customers.phoneVerificationExemptAt} IS NOT NULL`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setPhoneResume(
    scope: TenantContext,
    id: UserId,
    resume: string,
    now: Date,
    tx?: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    // UI state, not a fact about the customer: `updated_at` is the row's, and is not touched.
    await this.exec(tx)
      .update(customers)
      .set({ phoneResume: resume, phoneResumeAt: now })
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, id)));
  }

  async takePhoneResume(
    scope: TenantContext,
    id: UserId,
    _now: Date,
    tx?: unknown,
  ): Promise<{ readonly resume: string; readonly at: Date } | null> {
    const tenantId = requireTenantId(scope);
    /*
     * Read and cleared in ONE statement: the row's previous values come back through a
     * self-join on the same row, taken under the UPDATE's own row lock, so two contacts
     * racing resume the action once.
     */
    const result = await this.exec(tx).execute(sql`
      UPDATE customers AS c
         SET phone_resume = NULL, phone_resume_at = NULL
        FROM customers AS before
       WHERE c.tenant_id = ${tenantId} AND c.id = ${id}
         AND before.tenant_id = c.tenant_id AND before.id = c.id
         AND c.phone_resume IS NOT NULL
      RETURNING before.phone_resume AS resume, before.phone_resume_at AS at`);
    const row = result.rows[0] as { resume: string; at: Date | string } | undefined;
    if (row === undefined) return null;
    return { resume: row.resume, at: row.at instanceof Date ? row.at : new Date(row.at) };
  }

  async setVerifiedPhone(
    scope: TenantContext,
    id: UserId,
    phoneNumber: string | null,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({
        phoneNumber,
        phoneVerifiedAt: phoneNumber === null ? null : now,
        // NEXA v099: a verification (or a revoke) ends a not-accepted number.
        phoneNotAcceptedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          /*
           * Conditional on a CHANGE: the same number again keeps its first verification. The
           * same number stored as NOT accepted (NEXA v099) is a change: verifying it is what
           * an operator's «تأیید شماره» or a later share under ALL is for.
           */
          phoneNumber === null
            ? sql`${customers.phoneNumber} IS NOT NULL`
            : sql`(${customers.phoneNumber} IS DISTINCT FROM ${phoneNumber} OR ${customers.phoneVerifiedAt} IS NULL)`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  async setNotAcceptedPhone(
    scope: TenantContext,
    id: UserId,
    phoneNumber: string,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customers)
      .set({ phoneNumber, phoneNotAcceptedAt: now, updatedAt: now })
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, id),
          // Never over a verified number: a verification is not revoked by a later share.
          sql`${customers.phoneVerifiedAt} IS NULL`,
          // The same number again keeps its first time.
          sql`${customers.phoneNumber} IS DISTINCT FROM ${phoneNumber}`,
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }
}

function toRecord(row: typeof customers.$inferSelect): CustomerRecord {
  return {
    id: row.id as UserId,
    telegramUserId: row.telegramUserId,
    username: row.username,
    firstName: row.firstName,
    lastName: row.lastName,
    languageCode: row.languageCode,
    status: row.status as CustomerStatus,
    source: row.source as RecordSource,
    firstBotInstanceId: row.firstBotInstanceId as BotInstanceId | null,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    blockedAt: row.blockedAt,
    blockedReason: row.blockedReason,
    blockedReasonShown: row.blockedReasonShown,
    marketingOptOutAt: row.marketingOptOutAt,
    remindersOptOutAt: row.remindersOptOutAt,
    channelMembershipExemptAt: row.channelMembershipExemptAt,
    phoneVerificationExemptAt: row.phoneVerificationExemptAt,
    phoneNumber: row.phoneNumber,
    phoneVerifiedAt: row.phoneVerifiedAt,
    phoneNotAcceptedAt: row.phoneNotAcceptedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The display name, as ONE expression: first name, a space, last name.
 *
 * Spelled exactly as `customers_tenant_full_name_idx` is built (see `online-indexes.ts`),
 * because an expression index serves only the expression it was built over. `concat_ws`
 * would read better and cannot be indexed at all — it is STABLE, not IMMUTABLE — so the
 * `coalesce(...) || ' ' || coalesce(...)` spelling is the load-bearing one. The literals
 * are written into the SQL text rather than bound, for the same reason: a bound `' '` is a
 * parameter, and a parameter is not the indexed expression.
 */
const fullName = sql`coalesce(${customers.firstName}, '') || ' ' || coalesce(${customers.lastName}, '')`;

/**
 * Program §8: the tag filter, an EXISTS over `customer_tag_assignments`.
 *
 * Correlated on `(tenant_id, customer_id)` and naming the tag, which is exactly the primary
 * key's prefix order, so each candidate row is one index probe; the planner may instead drive
 * from `customer_tag_assignments_tag_idx` `(tenant_id, tag_id, customer_id)` as a semi-join.
 * Both are index-backed and tenant-led — `customers-plan.test.ts` reads the plan. The tenant
 * is named on the assignment too, so a tag id from another tenant matches nothing.
 */
function customerTagCondition(tenantId: string, tagId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM ${customerTagAssignments} WHERE ${customerTagAssignments.tenantId} = ${tenantId} AND ${customerTagAssignments.customerId} = ${customers.id} AND ${customerTagAssignments.tagId} = ${tagId}::uuid)`;
}

/**
 * The customer list's one search box (spec §10).
 *
 * Every arm is an Index Cond: `customers_tenant_telegram_key` for a Telegram id, the
 * primary key for a uuid, and three `text_pattern_ops` btrees for a prefix — the username
 * (`customers_tenant_username_idx`), the display name (`customers_tenant_full_name_idx`)
 * and the last name (`customers_tenant_last_name_idx`), so "Rezaei" finds "Ali Rezaei"
 * as well as "Ali" does. A prefix and never an infix: `pg_trgm` is not installed, and an
 * infix over the tenant's whole customer table is the scan this list must not make
 * (`docs/web-admin-search.md`).
 */
function customerTextCondition(term: ListSearchTerm): SQL {
  switch (term.kind) {
    case 'TELEGRAM_ID':
      // Exact. A prefix here would be a way to enumerate Telegram ids.
      return eq(customers.telegramUserId, term.value);
    case 'UUID':
      return eq(customers.id, term.value);
    case 'USERNAME':
      return lowerPrefix(sql`${customers.username}`, term.value);
    case 'TEXT':
      return or(
        lowerPrefix(sql`${customers.username}`, term.folded),
        lowerPrefix(fullName, term.folded),
        lowerPrefix(sql`${customers.lastName}`, term.folded),
      ) as SQL;
  }
}
