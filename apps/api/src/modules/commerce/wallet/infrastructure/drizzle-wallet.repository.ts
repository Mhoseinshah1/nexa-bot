import { and, asc, desc, eq, inArray, or, sql, type SQLWrapper } from 'drizzle-orm';
import { money, type Money } from '@nexa/contracts';
import { balanceInCommitOrder } from './balance-in-commit-order.js';
import type {
  CurrencyCode,
  WalletHistoryImportOrigin,
  LedgerDirection,
  LedgerReason,
  OrderId,
  PaymentId,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customers,
  walletEntries,
  walletHistoryImports,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  WalletAppendResult,
  WalletBalance,
  WalletCursor,
  WalletEntryDraft,
  WalletEntryPage,
  WalletEntryRecord,
  WalletImportedPage,
  WalletImportedRecord,
  WalletRepository,
  WalletTimelineCursor,
  WalletTimelineRow,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** Ledger rows per INSERT: 14 parameters a row, so 4 000 rows stay under PostgreSQL's 65 535. */
const WALLET_INSERT_CHUNK = 4000;
/** Keys per `IN (…)` read. */
const WALLET_READ_CHUNK = 10_000;

/**
 * The wallet ledger, in PostgreSQL.
 *
 * Two things this class does NOT have, and their absence is the design:
 *
 * - **No `update` and no `delete`.** `wallet_entries_no_update` and
 *   `wallet_entries_no_delete` (migration 0033) would reject them anyway, and a method
 *   that always throws is worse than no method: it reads as a capability.
 * - **No balance column to read.** `balanceOf` sums the ledger every time. That is the
 *   whole architecture — `CLAUDE.md`: *"Balance is derived from an append-only ledger.
 *   Never add a balance column."*
 *
 * Every query carries `eq(walletEntries.tenantId, …)`, the reference lookup included,
 * for the reason `drizzle-customer.repository.ts` states: a lookup without the tenant
 * returns another tenant's row and leaves the caller to decide what to do with
 * something it should never have seen. For money that is not a leak, it is a way to
 * spend somebody else's balance.
 */
@ScopeBound()
export class DrizzleWalletRepository implements WalletRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * Appends, or returns the entry already written under this reference.
   *
   * `ON CONFLICT DO NOTHING` and then a re-read, rather than a read-then-insert. The
   * difference is the whole point: a read-then-insert has a window between the two in
   * which a concurrent retry inserts, and the loser of that race either throws a raw
   * integrity error at a customer or — worse, if it catches and retries — writes a
   * second movement. The conflict target is
   * `wallet_entries_tenant_reference_key`, which the schema calls *"the one thing that
   * makes a double debit impossible rather than unlikely."*
   *
   * The re-read is scoped and by reference, so what comes back is this tenant's entry
   * under this reference or nothing — never another tenant's row that happened to
   * collide, which cannot occur anyway because the unique index is per tenant.
   */
  async append(
    scope: TenantContext,
    draft: WalletEntryDraft,
    tx?: unknown,
  ): Promise<WalletAppendResult> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(walletEntries)
      .values({
        id: draft.id,
        tenantId,
        customerId: draft.customerId,
        direction: draft.direction,
        reason: draft.reason,
        amount: draft.amount.amountMinor,
        currency: draft.amount.currency,
        reference: draft.reference,
        orderId: draft.orderId ?? null,
        paymentId: draft.paymentId ?? null,
        actorAdminId: draft.actorAdminId ?? null,
        note: draft.note ?? null,
        noteShownToCustomer: draft.noteShownToCustomer === true,
        reversesEntryId: draft.reversesEntryId ?? null,
        createdAt: draft.now,
      })
      .onConflictDoNothing({ target: [walletEntries.tenantId, walletEntries.reference] })
      .returning();

    const written = rows[0];
    // `inserted: true` ONLY when this call wrote the row. The caller emits the domain
    // event on that, so one movement produces one event however many times it is retried.
    if (written !== undefined) return { entry: toRecord(written), inserted: true };

    const existing = await this.findByReference(scope, draft.reference, tx);
    if (existing === null) {
      /*
       * The insert conflicted and the re-read found nothing.
       *
       * Not reachable through the unique index this targets — a conflict means a row
       * with this `(tenant_id, reference)` exists and the re-read is scoped the same
       * way. It IS reachable if a future migration adds a second unique index and this
       * insert starts conflicting on that one instead, which would silently make an
       * append a no-op. Loud, because the alternative is money that quietly did not
       * move.
       */
      throw new Error(
        `wallet entry ${draft.reference} conflicted on insert but could not be re-read; ` +
          'a constraint other than wallet_entries_tenant_reference_key was violated',
      );
    }
    return { entry: existing, inserted: false };
  }

  /**
   * `append` for many drafts in as few statements as the bind-parameter limit allows: one
   * multi-row INSERT … ON CONFLICT (tenant, reference) DO NOTHING, then ONE re-read of the
   * references that conflicted. The answers are in the drafts' order and mean exactly what
   * `append`'s mean (`inserted: true` only for a row this call wrote). For the one-time
   * import's opening balances, inside the caller's transaction; the drafts' references must
   * be distinct.
   */
  async appendMany(
    scope: TenantContext,
    drafts: readonly WalletEntryDraft[],
    tx: unknown,
  ): Promise<WalletAppendResult[]> {
    const tenantId = requireTenantId(scope);
    if (new Set(drafts.map((d) => d.reference)).size !== drafts.length) {
      throw new Error('appendMany needs distinct references');
    }
    const written = new Map<string, WalletEntryRecord>();
    for (let i = 0; i < drafts.length; i += WALLET_INSERT_CHUNK) {
      const chunk = drafts.slice(i, i + WALLET_INSERT_CHUNK);
      const rows = await this.exec(tx)
        .insert(walletEntries)
        .values(
          chunk.map((draft) => ({
            id: draft.id,
            tenantId,
            customerId: draft.customerId,
            direction: draft.direction,
            reason: draft.reason,
            amount: draft.amount.amountMinor,
            currency: draft.amount.currency,
            reference: draft.reference,
            orderId: draft.orderId ?? null,
            paymentId: draft.paymentId ?? null,
            actorAdminId: draft.actorAdminId ?? null,
            note: draft.note ?? null,
            reversesEntryId: draft.reversesEntryId ?? null,
            createdAt: draft.now,
          })),
        )
        .onConflictDoNothing({ target: [walletEntries.tenantId, walletEntries.reference] })
        .returning();
      for (const row of rows) written.set(row.reference, toRecord(row));
    }
    const conflicted = drafts.filter((d) => !written.has(d.reference)).map((d) => d.reference);
    const existing = await this.findByReferences(scope, conflicted, tx);
    return drafts.map((draft) => {
      const fresh = written.get(draft.reference);
      if (fresh !== undefined) return { entry: fresh, inserted: true };
      const entry = existing.get(draft.reference);
      if (entry === undefined) {
        // As in `append`: a conflict the re-read cannot explain is another constraint.
        throw new Error(
          `wallet entry ${draft.reference} conflicted on insert but could not be re-read; ` +
            'a constraint other than wallet_entries_tenant_reference_key was violated',
        );
      }
      return { entry, inserted: false };
    });
  }

  /** `findByReference` for many references in one read; absent ones are not in the map. */
  async findByReferences(
    scope: TenantContext,
    references: readonly string[],
    tx?: unknown,
  ): Promise<ReadonlyMap<string, WalletEntryRecord>> {
    const tenantId = requireTenantId(scope);
    const out = new Map<string, WalletEntryRecord>();
    for (let i = 0; i < references.length; i += WALLET_READ_CHUNK) {
      const chunk = references.slice(i, i + WALLET_READ_CHUNK);
      const rows = await this.exec(tx)
        .select(columns())
        .from(walletEntries)
        .where(and(eq(walletEntries.tenantId, tenantId), inArray(walletEntries.reference, chunk)));
      for (const row of rows) out.set(row.reference, toRecord(row));
    }
    return out;
  }

  /**
   * `lockCustomer` for many customers: their rows `FOR UPDATE`, taken in id order (so two
   * such lockers cannot deadlock each other), with each found customer's Telegram id. A
   * customer not in the answer does not exist in this tenant and nothing was locked for it.
   */
  async lockCustomers(
    scope: TenantContext,
    customerIds: readonly UserId[],
    tx: unknown,
  ): Promise<ReadonlyMap<string, string | null>> {
    const tenantId = requireTenantId(scope);
    const out = new Map<string, string | null>();
    const sorted = [...new Set(customerIds)].sort();
    for (let i = 0; i < sorted.length; i += WALLET_READ_CHUNK) {
      const chunk = sorted.slice(i, i + WALLET_READ_CHUNK);
      const rows = await this.exec(tx)
        .select({ id: customers.id, telegramUserId: customers.telegramUserId })
        .from(customers)
        .where(and(eq(customers.tenantId, tenantId), inArray(customers.id, chunk)))
        .orderBy(customers.id)
        .for('update');
      for (const row of rows) out.set(row.id, row.telegramUserId);
    }
    return out;
  }

  /**
   * The serialisation point for every movement that has to read before it writes.
   *
   * `SELECT ... FOR UPDATE` on the customer row. The second transaction to ask for it
   * BLOCKS until the first commits, and its balance read then sees the first's entry —
   * which is what makes the sufficiency check a decision rather than an observation of
   * a moment that has passed.
   *
   * It has to be a row that EXISTS: `FOR UPDATE` on a missing row locks nothing and
   * serialises nothing, so this reports whether it found one and the caller refuses when
   * it did not.
   */
  async lockCustomer(scope: TenantContext, customerId: UserId, tx: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
      .for('update');
    return rows.length > 0;
  }

  /**
   * The balance, as a SUM over immutable rows, for ONE currency.
   *
   * The sign is applied in SQL by the same rule `signedMinor` applies in TypeScript,
   * and `wallet-balance.test.ts` asserts the two agree over a matrix — the same
   * two-statements-of-one-rule shape the catalogue predicate uses, and for the same
   * reason: the duplication is only safe while something proves it.
   *
   * `COALESCE(..., 0)` because `SUM` over no rows is NULL, and a customer with no
   * entries has a balance of zero rather than an absence of one.
   *
   * Filtering by currency is not a convenience. Summing across currencies would be an
   * implicit conversion at a rate nobody chose, and no rate exists anywhere in this
   * system — see `WalletBalance`.
   */
  async balanceOf(
    scope: TenantContext,
    customerId: UserId,
    currency: CurrencyCode,
    tx?: unknown,
  ): Promise<WalletBalance> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({
        balance: sql<string>`COALESCE(SUM(CASE WHEN ${walletEntries.direction} = 'CREDIT'
                                               THEN ${walletEntries.amount}
                                               ELSE -${walletEntries.amount} END), 0)`,
        entries: sql<string>`COUNT(*)`,
      })
      .from(walletEntries)
      .where(
        and(
          eq(walletEntries.tenantId, tenantId),
          eq(walletEntries.customerId, customerId),
          eq(walletEntries.currency, currency),
        ),
      );

    const row = rows[0];
    return {
      currency,
      /*
       * `BigInt(string)`, never `Number`.
       *
       * `SUM` over `bigint` returns `numeric`, which `node-postgres` hands back as a
       * STRING — and that is the good case. Routing it through `Number` would silently
       * lose precision past 2^53, which for IRR minor units is a balance an ordinary
       * tenant can reach.
       */
      amountMinor: row === undefined ? 0n : BigInt(row.balance),
      entryCount: row === undefined ? 0 : Number(row.entries),
    };
  }

  /**
   * What ONE payment's credit of one reason put on the wallet, read off the ledger
   * (Payment File 02 §18) — the principal of a top-up (`TOPUP_RECEIPT`, or `TOPUP_GATEWAY`
   * for an external gateway's, WP11A), its gift
   * (`CASHBACK_TOPUP`), or a reviewer's credit of a receipt (`RECEIPT_CREDIT`).
   *
   * A READER for the notification lane, in `refundedForOrder`'s shape and for its reason:
   * the producer passed a kind and a payment id and nothing else (ADR 0030 §1), and the
   * figure is derived from the append-only entries that id names. Each of the three is
   * once-per-payment by a partial unique index, so the sum is that one entry; it is
   * summed anyway, so a figure is never a guess about which row to read.
   *
   * Null when the payment has no such credit: the caller must send nothing rather than a
   * sentence with an empty or zero amount.
   */
  async creditedForPayment(
    scope: TenantContext,
    paymentId: string,
    reasons: readonly Extract<
      LedgerReason,
      | 'TOPUP_RECEIPT'
      | 'TOPUP_GATEWAY'
      | 'CASHBACK_TOPUP'
      | 'RECEIPT_CREDIT'
      | 'GATEWAY_LATE_CREDIT'
    >[],
    tx?: unknown,
  ): Promise<Money | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({
        currency: walletEntries.currency,
        amount: sql<string>`SUM(${walletEntries.amount})::text`,
      })
      .from(walletEntries)
      .where(
        and(
          eq(walletEntries.tenantId, tenantId),
          eq(walletEntries.paymentId, paymentId),
          inArray(walletEntries.reason, [...reasons]),
          eq(walletEntries.direction, 'CREDIT'),
        ),
      )
      .groupBy(walletEntries.currency);
    // One currency per payment: an entry is in its payment's currency. Two would be a
    // ledger this sentence cannot describe, and silence is the honest answer to that.
    const row = rows.length === 1 ? rows[0] : undefined;
    if (row === undefined) return null;
    const amount = BigInt(row.amount);
    return amount > 0n ? money(amount, row.currency as CurrencyCode) : null;
  }

  /**
   * What an order's automatic refund put back, and what the wallet held once it
   * had.
   *
   * Both derived from the append-only ledger and NOTHING stored, which is what
   * lets a message sent a week later state the same two figures it would have
   * stated at the time — and keeps the non-negotiable that a balance is derived
   * and never a column.
   *
   * ## Why not the order total, and why not today's balance
   *
   * The AMOUNT is the sum of the order's own REFUND credits rather than
   * `order.totals.total`, because an operator may already have returned part of
   * a payment by bank transfer; `refundUndeliverable` credits only what is left.
   * The sentence has to name what reached the wallet.
   *
   * The BALANCE is taken as of the last of those credits, not as of now. A
   * customer who has spent money since must not be told the refund produced a
   * balance they never had, and a resend must not disagree with the first copy.
   * "As of" is COMMIT order (`balanceInCommitOrder`), not `(created_at, id)`: the
   * stamp is taken before the customer lock, so a later commit can carry an
   * earlier one.
   *
   * Null when the order has no refund credit: nothing was given back, so there
   * is no sentence to send. The caller treats that as a message it must not send
   * rather than as zero, because «۰ تومان بازگردانده شد» is worse than silence.
   */
  async refundedForOrder(
    scope: TenantContext,
    orderId: string,
    tx?: unknown,
  ): Promise<{ readonly amount: Money; readonly balanceAfter: Money } | null> {
    const tenantId = requireTenantId(scope);
    const credits = await this.exec(tx)
      .select({
        id: walletEntries.id,
        customerId: walletEntries.customerId,
        currency: walletEntries.currency,
        amount: walletEntries.amount,
      })
      .from(walletEntries)
      .where(
        and(
          eq(walletEntries.tenantId, tenantId),
          eq(walletEntries.orderId, orderId),
          eq(walletEntries.reason, 'REFUND'),
          eq(walletEntries.direction, 'CREDIT'),
        ),
      )
      // Only to pick the wallet to describe when an order somehow has credits in two: the
      // balance below is NOT ordered by this (see `balanceInCommitOrder`).
      .orderBy(desc(walletEntries.createdAt), desc(walletEntries.id));

    const head = credits[0];
    if (head === undefined) return null;
    const currency = head.currency as CurrencyCode;
    const same = credits.filter(
      (one) => one.customerId === head.customerId && one.currency === head.currency,
    );
    /*
     * The balance is as of the LAST of the order's credits to COMMIT, so a refund written as
     * two entries reports the balance after both; and it is summed in commit order, never by
     * `created_at` (Round 5A item 3 — the stamp is taken before the customer lock, so a
     * movement that committed after the refund can carry an earlier one). The ids are the
     * ones read above, so the amount and the balance describe the same set.
     */
    const [around] = (
      await this.exec(tx).execute(
        balanceInCommitOrder({
          tenantId,
          customerId: head.customerId,
          currency: head.currency,
          entryIds: same.map((one) => one.id),
        }),
      )
    ).rows as { after?: string }[];
    // `BigInt(string)`, for the reason `balanceOf` above states at length.
    return {
      amount: money(
        same.reduce((sum, one) => sum + BigInt(one.amount), 0n),
        currency,
      ),
      balanceAfter: money(BigInt(around?.after ?? '0'), currency),
    };
  }

  /**
   * R4 A5: one ADMINISTRATIVE adjustment as its customer is told it — the amount, the balance
   * right after it (as of the entry, in COMMIT order, never today's) and its note
   * only when the operator chose to show it. Null for any entry that is not an ADMIN_CREDIT
   * or ADMIN_DEBIT, so a migration's opening balance can never be rendered as one.
   */
  async adminAdjustmentFor(
    scope: TenantContext,
    entryId: string,
    tx?: unknown,
  ): Promise<{
    readonly direction: 'CREDIT' | 'DEBIT';
    readonly amount: Money;
    readonly balanceAfter: Money;
    readonly shownNote: string | null;
  } | null> {
    const tenantId = requireTenantId(scope);
    const [entry] = await this.exec(tx)
      .select({
        customerId: walletEntries.customerId,
        direction: walletEntries.direction,
        amount: walletEntries.amount,
        currency: walletEntries.currency,
        note: walletEntries.note,
        shown: walletEntries.noteShownToCustomer,
      })
      .from(walletEntries)
      .where(
        and(
          eq(walletEntries.tenantId, tenantId),
          eq(walletEntries.id, entryId),
          inArray(walletEntries.reason, ['ADMIN_CREDIT', 'ADMIN_DEBIT']),
        ),
      )
      .limit(1);
    if (entry === undefined) return null;
    const currency = entry.currency as CurrencyCode;
    // The balance right after THIS entry committed, in commit order (Round 5A item 3).
    const [around] = (
      await this.exec(tx).execute(
        balanceInCommitOrder({
          tenantId,
          customerId: entry.customerId,
          currency: entry.currency,
          entryIds: [entryId],
        }),
      )
    ).rows as { after?: string }[];
    const note = entry.note?.trim() ?? '';
    return {
      direction: entry.direction === 'DEBIT' ? 'DEBIT' : 'CREDIT',
      amount: money(entry.amount, currency),
      balanceAfter: money(BigInt(around?.after ?? '0'), currency),
      shownNote: entry.shown && note !== '' ? note : null,
    };
  }

  /**
   * A page of history, newest first, over the immutable `(createdAt, id)` key.
   *
   * DESCENDING, unlike `/products` and `/users`: a ledger is read from the newest
   * movement backwards, which is what an operator answering "what just happened to
   * this customer's money" is doing. The keyset is over immutable columns — an entry
   * cannot be updated, so a cursor into this table can never be invalidated by an
   * edit, which is a property the mutable-`sort_order` keyset migration 0026 retired
   * did not have.
   */
  async list(
    scope: TenantContext,
    customerId: UserId,
    currency: CurrencyCode,
    limit: number,
    cursor: WalletCursor | null,
    tx?: unknown,
    direction?: 'CREDIT' | 'DEBIT',
  ): Promise<WalletEntryPage> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select(columns())
      .from(walletEntries)
      .where(
        and(
          eq(walletEntries.tenantId, tenantId),
          eq(walletEntries.customerId, customerId),
          ...(direction === undefined ? [] : [eq(walletEntries.direction, direction)]),
          // The SAME predicate `balanceOf` applies. Without it this page listed entries
          // in every currency under a balance computed from one of them, so a tenant
          // that changed `sales.currency` showed «موجودی: ۰» above a table of movements.
          eq(walletEntries.currency, currency),
          ...(cursor === null ? [] : [beforeCursor(cursor)]),
        ),
      )
      .orderBy(desc(walletEntries.createdAt), desc(walletEntries.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    // The cursor is read from the ROW, not from the mapped record: `createdAtText` is
    // the rendered microsecond text and a `WalletEntryRecord` deliberately carries only
    // the `Date`. See `columns()`.
    const last = page[page.length - 1];
    return {
      items: page.map(toRecord),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.id }
          : null,
    };
  }

  async listImported(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
    cursor: WalletCursor | null,
    tx?: unknown,
  ): Promise<WalletImportedPage> {
    const at = cursor === null ? null : sql`${cursor.createdAt}::timestamptz`;
    const rows = await this.exec(tx)
      .select({
        row: walletHistoryImports,
        // Microsecond text, for the cursor: see `columns()`.
        occurredAtText: sql<string>`to_char(${walletHistoryImports.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(walletHistoryImports)
      .where(
        and(
          eq(walletHistoryImports.tenantId, requireTenantId(scope)),
          eq(walletHistoryImports.customerId, customerId),
          at === null || cursor === null
            ? undefined
            : or(
                sql`${walletHistoryImports.occurredAt} < ${at}`,
                and(
                  sql`${walletHistoryImports.occurredAt} = ${at}`,
                  sql`${walletHistoryImports.id} < ${cursor.id}`,
                ),
              ),
        ),
      )
      .orderBy(desc(walletHistoryImports.occurredAt), desc(walletHistoryImports.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(({ row }) => toImportedRecord(row)),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.occurredAtText, id: last.row.id }
          : null,
    };
  }

  async listTimeline(
    scope: TenantContext,
    customerId: UserId,
    currency: CurrencyCode,
    limit: number,
    cursor: WalletTimelineCursor | null,
    newest: boolean,
  ) {
    const tenantId = requireTenantId(scope);
    const direction = newest ? desc : asc;
    const cmp = sql.raw(newest ? '<' : '>');
    const seek = (at: SQLWrapper, id: SQLWrapper, lane: 0 | 1) =>
      cursor === null
        ? undefined
        : sql`(${at}, ${id}, ${lane}::int) ${cmp}
          (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid, ${cursor.lane}::int)`;
    // Either indexed stream can contribute at most one page plus the look-ahead row.
    const [ledger, imported] = await Promise.all([
      this.db
        .select(columns())
        .from(walletEntries)
        .where(
          and(
            eq(walletEntries.tenantId, tenantId),
            eq(walletEntries.customerId, customerId),
            eq(walletEntries.currency, currency),
            seek(walletEntries.createdAt, walletEntries.id, 0),
          ),
        )
        .orderBy(direction(walletEntries.createdAt), direction(walletEntries.id))
        .limit(limit + 1),
      this.db
        .select({
          entry: walletHistoryImports,
          at: sql<string>`to_char(${walletHistoryImports.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(walletHistoryImports)
        .where(
          and(
            eq(walletHistoryImports.tenantId, tenantId),
            eq(walletHistoryImports.customerId, customerId),
            seek(walletHistoryImports.occurredAt, walletHistoryImports.id, 1),
          ),
        )
        .orderBy(direction(walletHistoryImports.occurredAt), direction(walletHistoryImports.id))
        .limit(limit + 1),
    ]);
    function compare(a: WalletTimelineRow, b: WalletTimelineRow) {
      const left = `${a.cursor.createdAt}|${a.cursor.id}|${a.cursor.lane}`;
      const right = `${b.cursor.createdAt}|${b.cursor.id}|${b.cursor.lane}`;
      const order = left < right ? -1 : left > right ? 1 : 0;
      return newest ? -order : order;
    }
    const merged = [
      ...ledger.map((entry): WalletTimelineRow => ({
        kind: 'ledger',
        entry: toRecord(entry),
        cursor: { createdAt: entry.createdAtText, id: entry.id, lane: 0 },
      })),
      ...imported.map(({ entry, at }): WalletTimelineRow => ({
        kind: 'imported',
        entry: toImportedRecord(entry),
        cursor: { createdAt: at, id: entry.id, lane: 1 },
      })),
    ].sort(compare);
    const items = merged.slice(0, limit);
    return { items, nextCursor: merged.length > limit ? (items.at(-1)?.cursor ?? null) : null };
  }

  async findByReference(
    scope: TenantContext,
    reference: string,
    tx?: unknown,
  ): Promise<WalletEntryRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select(columns())
      .from(walletEntries)
      .where(and(eq(walletEntries.tenantId, tenantId), eq(walletEntries.reference, reference)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }
}

/** Strictly older than the cursor, in the DESCENDING order the list uses. */
function beforeCursor(cursor: WalletCursor) {
  const at = sql`${cursor.createdAt}::timestamptz`;
  return or(
    sql`${walletEntries.createdAt} < ${at}`,
    and(sql`${walletEntries.createdAt} = ${at}`, sql`${walletEntries.id} < ${cursor.id}`),
  );
}

function toImportedRecord(row: typeof walletHistoryImports.$inferSelect): WalletImportedRecord {
  return {
    id: row.id,
    customerId: row.customerId as UserId,
    source: 'MIRZA',
    origin: row.origin as WalletHistoryImportOrigin,
    sourceRef: row.sourceRef,
    direction: row.direction as LedgerDirection | null,
    amountMinor: row.amountMinor,
    signedAmountMinor: row.signedAmountMinor,
    currency: row.currency as CurrencyCode,
    rawKind: row.rawKind,
    note: row.note,
    occurredAt: row.occurredAt,
  };
}

function columns() {
  return {
    id: walletEntries.id,
    /*
     * PostgreSQL's own microsecond text, rendered by `to_char` rather than read back
     * through the driver.
     *
     * A JavaScript `Date` holds milliseconds and `timestamptz` holds microseconds, so
     * formatting a cursor through `Date` truncates — and two entries a microsecond
     * apart inside one millisecond would then straddle the cursor, showing one twice
     * and hiding the other. The application writes millisecond `Date`s today, so the
     * truncation would be invisible until the first row written by a backfill or by
     * SQL. The same rule `CustomerCursor` records.
     */
    createdAtText: sql<string>`to_char(${walletEntries.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    customerId: walletEntries.customerId,
    direction: walletEntries.direction,
    reason: walletEntries.reason,
    amount: walletEntries.amount,
    currency: walletEntries.currency,
    reference: walletEntries.reference,
    reversesEntryId: walletEntries.reversesEntryId,
    orderId: walletEntries.orderId,
    paymentId: walletEntries.paymentId,
    actorAdminId: walletEntries.actorAdminId,
    note: walletEntries.note,
    createdAt: walletEntries.createdAt,
  };
}

type Row = {
  id: string;
  customerId: string;
  direction: string;
  reason: string;
  amount: bigint;
  currency: string;
  reference: string;
  reversesEntryId: string | null;
  orderId: string | null;
  paymentId: string | null;
  actorAdminId: string | null;
  note: string | null;
  createdAt: Date;
};

function toRecord(row: Row): WalletEntryRecord {
  return {
    id: row.id,
    customerId: row.customerId as UserId,
    direction: row.direction as LedgerDirection,
    reason: row.reason as LedgerReason,
    // Reassembled as ONE value, so nothing downstream can read an amount without its
    // currency. Both columns are NOT NULL, so there is no half-amount to represent.
    amount: money(row.amount, row.currency as CurrencyCode),
    reference: row.reference,
    reversesEntryId: row.reversesEntryId,
    orderId: row.orderId as OrderId | null,
    paymentId: row.paymentId as PaymentId | null,
    actorAdminId: row.actorAdminId,
    note: row.note,
    createdAt: row.createdAt,
  };
}
