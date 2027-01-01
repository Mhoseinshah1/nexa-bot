import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import {
  BROADCAST_FAILURE_STATES,
  canonicalAudienceDefinition,
  type BotInstanceStatus,
  type BroadcastButton,
  type BroadcastContentKind,
  type BroadcastCounts,
  type BroadcastFailureReason,
  type BroadcastFailureState,
  type BroadcastMediaMimeType,
  type BroadcastPauseReason,
  type BroadcastPinState,
  type BroadcastPurpose,
  type BroadcastRecipientState,
  type BroadcastSource,
  type BroadcastState,
  type TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { BROADCAST_LEASE_MS } from '@nexa/contracts';
import {
  audienceCustomersQuery,
  fingerprintOf,
  withoutPurchaseCriteria,
  type AudienceEvaluation,
} from '../../audience/infrastructure/audience-sql.js';
import type {
  BotDeliveryRow,
  BroadcastContent,
  BroadcastDraftInput,
  BroadcastMediaInput,
  BroadcastMediaSource,
  BroadcastRecord,
  BroadcastPreparationError,
  BroadcastRepository,
  ClaimedRecipient,
  PinOutcome,
  RecipientOutcome,
  RecipientPageRow,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

interface BroadcastRow {
  id: string;
  title: string;
  state: BroadcastState;
  pause_reason: BroadcastPauseReason | null;
  content_kind: BroadcastContentKind;
  body: string;
  buttons: BroadcastButton[];
  purpose: BroadcastPurpose;
  source_chat_id: string | null;
  source_message_id: number | string | null;
  source_verified_at: Date | string | null;
  pin: boolean;
  frozen_audience_id: string | null;
  audience_definition: unknown;
  audience_hash: string;
  preparation_cleanup: boolean;
  preparation_retained: boolean;
  preparation_error: BroadcastPreparationError | null;
  audience_as_of: Date | string | null;
  recipient_count: number | null;
  audience_fingerprint: string | null;
  scheduled_at: Date | string | null;
  version: number;
  created_by_id: string | null;
  created_by_username: string | null;
  launched_by_id: string | null;
  launched_by_username: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  launched_at: Date | string | null;
  started_at: Date | string | null;
  paused_at: Date | string | null;
  completed_at: Date | string | null;
  cancelled_at: Date | string | null;
  media_kind: string | null;
  media_mime_type: string | null;
  media_file_name: string | null;
  media_byte_length: number | null;
  media_available: boolean | null;
}

const date = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));
const maybeDate = (value: Date | string | null): Date | null =>
  value === null ? null : date(value);

function toRecord(row: BroadcastRow): BroadcastRecord {
  return {
    id: row.id,
    title: row.title,
    state: row.state,
    pauseReason: row.pause_reason,
    contentKind: row.content_kind,
    body: row.body,
    buttons: row.buttons,
    purpose: row.purpose,
    source: sourceOf(row.source_chat_id, row.source_message_id),
    sourceVerifiedAt: maybeDate(row.source_verified_at),
    pin: row.pin,
    frozenAudienceId: row.frozen_audience_id,
    audienceDefinition: canonicalAudienceDefinition(row.audience_definition),
    audienceHash: row.audience_hash,
    preparationCleanup: row.preparation_cleanup,
    preparationRetained: row.preparation_retained,
    preparationError: row.preparation_error,
    audienceAsOf: maybeDate(row.audience_as_of),
    recipientCount: row.recipient_count,
    audienceFingerprint: row.audience_fingerprint,
    scheduledAt: maybeDate(row.scheduled_at),
    version: row.version,
    createdBy:
      row.created_by_id === null
        ? null
        : { id: row.created_by_id, username: row.created_by_username ?? '' },
    launchedBy:
      row.launched_by_id === null
        ? null
        : { id: row.launched_by_id, username: row.launched_by_username ?? '' },
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    launchedAt: maybeDate(row.launched_at),
    startedAt: maybeDate(row.started_at),
    pausedAt: maybeDate(row.paused_at),
    completedAt: maybeDate(row.completed_at),
    cancelledAt: maybeDate(row.cancelled_at),
    media:
      row.media_kind === null
        ? null
        : {
            kind: row.media_kind as Exclude<BroadcastContentKind, 'TEXT'>,
            mimeType: row.media_mime_type as BroadcastMediaMimeType,
            fileName: row.media_file_name ?? '',
            byteLength: row.media_byte_length ?? 0,
            available: row.media_available === true,
          },
  };
}

/** A source as the row holds it; `bigint` columns arrive as text from the driver. */
function sourceOf(
  chatId: string | null,
  messageId: number | string | null,
): BroadcastSource | null {
  if (chatId === null || messageId === null) return null;
  return { chatId, messageId: Number(messageId) };
}

const EMPTY_COUNTS: BroadcastCounts = {
  total: 0,
  pending: 0,
  sending: 0,
  sent: 0,
  unconfirmed: 0,
  failed: 0,
  unreachable: 0,
  skipped: 0,
  cancelled: 0,
  pinned: 0,
  pinFailed: 0,
};

/*
 * FIX-13 — why discovery matches the bot as a RANGE (`BETWEEN x AND x`) and orders it FIRST,
 * when it is an equality in meaning. (The claim no longer does: see `claimDueQuery`.)
 *
 * It probes one bot's PENDING rows of one SENDING broadcast, first by customer. Three
 * indexes can hand those rows out in customer order: `broadcast_recipients_due_idx` (tenant,
 * bot, broadcast, customer — PENDING only), `broadcast_recipients_state_idx` (tenant,
 * broadcast, state, customer) and the primary key (tenant, broadcast, customer). Through the
 * primary key the probe walks every row the broadcast has already RESOLVED (sent, failed,
 * skipped …) before it reaches a waiting one, because sends go out in customer order — a
 * walk that grows with the broadcast's progress, on every pass. With an equality on the bot
 * the three paths cost almost the same to the planner, and on a single-bot installation (one
 * distinct bot in the statistics, so the bot predicate looks free) it was measured choosing
 * the primary key. As a range ordered first, only `due_idx` can return rows in the requested
 * order without a sort; the other two would have to sort every candidate row, so the planner
 * cannot prefer them. `BETWEEN x AND x` is `= x` for a non-null id, so the answer is
 * unchanged. The plan test pins it for discovery (reverting to `= bi.id` there reads the
 * resolved rows and fails it).
 */

/**
 * The dispatcher's discovery: which of a tenant's bots have a due recipient in a SENDING
 * broadcast. Exported, with `claimDueQuery`, so the plan test EXPLAINs the query that runs.
 *
 * Driven from the tenant's SENDING broadcasts (FIX-13): for each bot (a handful of rows) and
 * each sending broadcast (a handful more), ONE ordered probe of `broadcast_recipients_due_idx`
 * that stops at the first due row. The previous shape asked the recipients table first and
 * joined the broadcast's state afterwards, so every PENDING row of a PAUSED broadcast was
 * read and discarded every second when the planner chose a hash join — measured 180 ms (and
 * 340–450 ms in the FIX-13 audit) at a few hundred thousand rows, a few ms when it chose a
 * bitmap scan, against well under a millisecond here either way. The `ORDER BY` is for the PLAN, not the answer: it
 * is what makes the range above exclude the other indexes, and an unordered `LIMIT 1` with
 * an equality on the bot was measured as a sequential scan of the whole table (460k rows)
 * for a bot with no due row.
 */
export function dueBotsQuery(tenantId: string, now: Date): SQL {
  const at = sql`${now.toISOString()}::timestamptz`;
  return sql`SELECT bi.id FROM bot_instances bi
       WHERE bi.tenant_id = ${tenantId}::uuid
         AND EXISTS (
           SELECT 1 FROM broadcasts b
            CROSS JOIN LATERAL (
              SELECT 1 FROM broadcast_recipients r
               WHERE r.tenant_id = b.tenant_id
                 AND r.bot_instance_id BETWEEN bi.id AND bi.id
                 AND r.broadcast_id = b.id AND r.state = 'PENDING'
                 AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= ${at})
                 AND (r.lease_until IS NULL OR r.lease_until <= ${at})
               ORDER BY r.bot_instance_id, r.customer_id
               LIMIT 1) due
            WHERE b.tenant_id = bi.tenant_id AND b.state = 'SENDING')`;
}

/**
 * The claim's statement: up to `take` of one bot's due recipients leased, run by
 * `claimForBot` under the bot's pacing lock.
 *
 * Driven from the tenant's SENDING broadcasts (FIX-13), never from the bot's recipients: each
 * sending broadcast offers its first `take` due rows of this bot, by customer, and the sort
 * keeps the first `take` of those. The first k of a union of per-broadcast first-k lists IS
 * the first k overall, so the order — and with it the fairness between one bot's broadcasts —
 * is exactly the old `ORDER BY broadcast_id, customer_id`; what changed is that a PAUSED
 * broadcast sorting ahead is no longer walked row by row (measured 540 ms at 250k rows, now
 * under a millisecond).
 *
 * Two steps, so that only the rows the claim KEEPS are locked. `candidates` chooses without
 * locking: a per-broadcast `FOR UPDATE` inside the lateral would lock up to `take` rows of
 * EVERY sending broadcast before the global `LIMIT` dropped all but `take` of them — 20,000
 * row locks for 1,000 sending broadcasts, each blocking a cancel or a stamp until commit.
 * `due` then locks just those (at most `take`) rows, `SKIP LOCKED`, and re-checks under the
 * lock everything that made them due — PENDING, due, unleased, the bot, the tenant, a
 * SENDING broadcast — because a candidate read from the snapshot may have been stamped,
 * leased or resolved since. A row lost to that re-check is simply not claimed this pass
 * (the claim may come back short, never wrong); at-most-once rests on the lock and the
 * re-check here, and on the stamp's own conditions after it.
 *
 * The plan, measured with 1,000 sending broadcasts (550k recipient rows, 250k of them PENDING
 * in paused broadcasts sorting first): 550–830 ms and 20,000 row locks per claim before,
 * 1.5–2.3 ms and 20 locks now. Three choices make it:
 * - The sort is by `b.id`, the broadcast's own column, so the broadcasts come presorted from
 *   their primary key and an incremental sort stops after the first broadcasts that fill
 *   `take` — not one probe per sending broadcast and a sort of all of their offers.
 * - Within a broadcast the order is `customer_id` alone, under an EQUALITY on the bot, so
 *   `broadcast_recipients_state_idx` (tenant, broadcast, state, customer) and `due_idx` both
 *   hand rows out in that order without a sort and the `LIMIT` stops the probe; the planner
 *   picks between them by the bot's statistics (state_idx for a bot owning the rows, due_idx
 *   for one that owns few). Ordering by the bot as a range, as discovery does, made the
 *   planner sort every PENDING row of each probed broadcast.
 * - The primary key would also return customer order, but tests `state` only as a filter and
 *   would walk the broadcast's resolved rows first; the plan test puts thousands of resolved
 *   rows ahead of the waiting ones and bounds the rows read, so that choice fails it.
 */
export function claimDueQuery(input: {
  readonly tenantId: string;
  readonly botInstanceId: string;
  readonly now: Date;
  readonly leaseUntil: Date;
  readonly take: number;
}): SQL {
  const { tenantId, take } = input;
  const at = sql`${input.now.toISOString()}::timestamptz`;
  const bot = sql`${input.botInstanceId}::uuid`;
  return sql`
  WITH candidates AS MATERIALIZED (
      SELECT b.id AS broadcast_id, d.customer_id
        FROM broadcasts b
       CROSS JOIN LATERAL (
         SELECT r2.customer_id
           FROM broadcast_recipients r2
          WHERE r2.tenant_id = ${tenantId}::uuid AND r2.bot_instance_id = ${bot}
            AND r2.broadcast_id = b.id AND r2.state = 'PENDING'
            AND (r2.next_attempt_at IS NULL OR r2.next_attempt_at <= ${at})
            AND (r2.lease_until IS NULL OR r2.lease_until <= ${at})
          ORDER BY r2.customer_id
          LIMIT ${take}
       ) d
       WHERE b.tenant_id = ${tenantId}::uuid AND b.state = 'SENDING'
       ORDER BY b.id, d.customer_id
       LIMIT ${take}
  ), due AS (
      SELECT r3.tenant_id, r3.broadcast_id, r3.customer_id
        FROM candidates c
        JOIN broadcast_recipients r3
          ON r3.tenant_id = ${tenantId}::uuid AND r3.broadcast_id = c.broadcast_id
         AND r3.customer_id = c.customer_id
       WHERE r3.bot_instance_id = ${bot} AND r3.state = 'PENDING'
         AND (r3.next_attempt_at IS NULL OR r3.next_attempt_at <= ${at})
         AND (r3.lease_until IS NULL OR r3.lease_until <= ${at})
         AND EXISTS (SELECT 1 FROM broadcasts b3
                      WHERE b3.tenant_id = r3.tenant_id AND b3.id = r3.broadcast_id
                        AND b3.state = 'SENDING')
         FOR UPDATE OF r3 SKIP LOCKED
  )
  UPDATE broadcast_recipients r
     SET lease_until = ${input.leaseUntil.toISOString()}::timestamptz, updated_at = ${at}
    FROM due
   WHERE r.tenant_id = due.tenant_id AND r.broadcast_id = due.broadcast_id
     AND r.customer_id = due.customer_id
     RETURNING r.broadcast_id, r.customer_id, r.bot_instance_id, r.chat_id, r.attempts`;
}

/**
 * The broadcast tables (round N). Every query carries the tenant; every state change is a
 * conditional UPDATE naming its `from` states; nothing here talks to Telegram.
 */
@ScopeBound()
export class DrizzleBroadcastRepository implements BroadcastRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  private async rows<T>(query: SQL, tx?: unknown): Promise<T[]> {
    const result = await this.exec(tx).execute<T & Record<string, unknown>>(query);
    return result.rows as T[];
  }

  // Even a terminal or draft broadcast can own retained media, stranded
  // sends or pins. Only an empty tenant can skip the entire pass.
  async hasBroadcasts(scope: TenantContext): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    return (
      (
        await this.rows<{ id: string }>(
          sql`SELECT id FROM broadcasts WHERE tenant_id=${tenantId}::uuid LIMIT 1`,
        )
      ).length > 0
    );
  }

  private selectBroadcast(where: SQL, suffix: SQL = sql``): SQL {
    return sql`SELECT b.id, b.title, b.state, b.pause_reason, b.content_kind, b.body, b.buttons,
                      b.purpose, b.source_chat_id, b.source_message_id::text AS source_message_id,
                      b.source_verified_at, b.pin, b.frozen_audience_id,
                      b.audience_definition, b.audience_hash, b.audience_as_of, b.recipient_count, b.preparation_error,
                      b.preparation_cleanup,
                      (b.state = 'PREPARATION_FAILED' AND (
                        EXISTS (SELECT 1 FROM broadcast_preparation_chunks c
                          WHERE c.tenant_id = b.tenant_id AND c.broadcast_id = b.id)
                        OR EXISTS (SELECT 1 FROM broadcast_recipients r
                          WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id)
                      )) AS preparation_retained,
                      b.audience_fingerprint, b.scheduled_at, b.version,
                      b.created_by_admin_id AS created_by_id, ca.username AS created_by_username,
                      b.launched_by_admin_id AS launched_by_id, la.username AS launched_by_username,
                      b.created_at, b.updated_at, b.launched_at, b.started_at, b.paused_at,
                      b.completed_at, b.cancelled_at,
                      m.kind AS media_kind, m.mime_type AS media_mime_type,
                      m.file_name AS media_file_name, m.byte_length AS media_byte_length,
                      (m.content IS NOT NULL) AS media_available
                 FROM broadcasts b
                 LEFT JOIN admins ca ON ca.id = b.created_by_admin_id
                 LEFT JOIN admins la ON la.id = b.launched_by_admin_id
                 LEFT JOIN broadcast_media m ON m.tenant_id = b.tenant_id AND m.broadcast_id = b.id
                WHERE ${where} ${suffix}`;
  }

  async create(scope: TenantContext, draft: BroadcastDraftInput, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`
      INSERT INTO broadcasts (id, tenant_id, title, state, content_kind, body, buttons, purpose,
                              source_chat_id, source_message_id, pin, frozen_audience_id,
                              audience_definition, audience_hash, version, created_by_admin_id,
                              created_at, updated_at)
      VALUES (${draft.id}::uuid, ${tenantId}::uuid, ${draft.title}, 'DRAFT', ${draft.contentKind},
              ${draft.body}, ${JSON.stringify(draft.buttons)}::jsonb, ${draft.purpose},
              ${draft.source?.chatId ?? null}, ${draft.source?.messageId ?? null}::bigint,
              ${draft.pin}, ${draft.frozenAudienceId}::uuid,
              ${draft.audienceJson}::jsonb,
              ${draft.audienceHash}, 1, ${draft.createdByAdminId}::uuid,
              ${draft.now.toISOString()}::timestamptz, ${draft.now.toISOString()}::timestamptz)`);
  }

  async find(scope: TenantContext, id: string, tx?: unknown): Promise<BroadcastRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<BroadcastRow>(
      this.selectBroadcast(sql`b.tenant_id = ${tenantId}::uuid AND b.id = ${id}::uuid`),
      tx,
    );
    return row === undefined ? null : toRecord(row);
  }

  async lock(scope: TenantContext, id: string, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(
      sql`SELECT 1 FROM broadcasts WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`,
    );
    return this.find(scope, id, tx);
  }

  async updateDraft(
    scope: TenantContext,
    id: string,
    expectedVersion: number,
    input: Omit<BroadcastDraftInput, 'id' | 'createdByAdminId' | 'frozenAudienceId'>,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const chatId = input.source?.chatId ?? null;
    const messageId = input.source?.messageId ?? null;
    const rows = await this.rows<{ id: string }>(
      sql`UPDATE broadcasts
             SET title = ${input.title}, content_kind = ${input.contentKind}, body = ${input.body},
                 buttons = ${JSON.stringify(input.buttons)}::jsonb,
                 purpose = ${input.purpose}, pin = ${input.pin},
                 -- A verification is bound to the message it reached AND the way it was sent:
                 -- a changed source, or a COPY turned FORWARD, is unverified.
                 source_verified_at = CASE
                   WHEN source_chat_id IS NOT DISTINCT FROM ${chatId}
                    AND source_message_id IS NOT DISTINCT FROM ${messageId}::bigint
                    AND content_kind = ${input.contentKind}
                   THEN source_verified_at ELSE NULL END,
                 source_chat_id = ${chatId}, source_message_id = ${messageId}::bigint,
                 audience_definition = ${input.audienceJson}::jsonb,
                 audience_hash = ${input.audienceHash}, version = version + 1,
                 updated_at = ${input.now.toISOString()}::timestamptz
           WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
             AND state = 'DRAFT' AND version = ${expectedVersion}
       RETURNING id`,
      tx,
    );
    return rows.length === 1;
  }

  async markSourceVerified(
    scope: TenantContext,
    id: string,
    tested: {
      readonly version: number;
      readonly contentKind: BroadcastContentKind;
      readonly source: BroadcastSource;
    },
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    // The draft as it was tested, or nothing: `updateDraft` bumps `version` on every edit.
    const rows = await this.rows<{ id: string }>(
      sql`UPDATE broadcasts SET source_verified_at = ${now.toISOString()}::timestamptz
           WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND state = 'DRAFT'
             AND version = ${tested.version} AND content_kind = ${tested.contentKind}
             AND source_chat_id = ${tested.source.chatId}
             AND source_message_id = ${tested.source.messageId}::bigint
       RETURNING id`,
      tx,
    );
    return rows.length === 1;
  }

  async dropMismatchedMedia(scope: TenantContext, id: string, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`
      DELETE FROM broadcast_media m
       USING broadcasts b
       WHERE m.tenant_id = ${tenantId}::uuid AND m.broadcast_id = ${id}::uuid
         AND b.tenant_id = m.tenant_id AND b.id = m.broadcast_id
         AND b.content_kind <> m.kind`);
  }

  async lockStaging(scope: TenantContext, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('broadcast_media:' || ${tenantId}))`,
    );
  }

  async stagedBytes(scope: TenantContext, excluding: string, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<{ total: string | null }>(
      sql`SELECT coalesce(sum(byte_length), 0)::text AS total FROM broadcast_media
           WHERE tenant_id = ${tenantId}::uuid AND content IS NOT NULL
             AND broadcast_id <> ${excluding}::uuid`,
      tx,
    );
    return Number(row?.total ?? 0);
  }

  async putMedia(
    scope: TenantContext,
    id: string,
    media: BroadcastMediaInput,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = media.now.toISOString();
    // A replaced file invalidates every handle Telegram gave for the previous one.
    await this.exec(tx).execute(sql`
      DELETE FROM broadcast_media_handles
       WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid`);
    await this.exec(tx).execute(sql`
      INSERT INTO broadcast_media (tenant_id, broadcast_id, kind, mime_type, file_name, byte_length,
                                   sha256, content, purged_at, created_at)
      VALUES (${tenantId}::uuid, ${id}::uuid, ${media.kind}, ${media.mimeType}, ${media.fileName},
              ${media.bytes.length}, ${media.sha256}, ${Buffer.from(media.bytes)}, NULL,
              ${at}::timestamptz)
      ON CONFLICT (tenant_id, broadcast_id) DO UPDATE
        SET kind = excluded.kind, mime_type = excluded.mime_type, file_name = excluded.file_name,
            byte_length = excluded.byte_length, sha256 = excluded.sha256,
            content = excluded.content, purged_at = NULL, created_at = excluded.created_at`);
  }

  async removeMedia(scope: TenantContext, id: string, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`
      DELETE FROM broadcast_media_handles
       WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid`);
    const rows = await this.rows<{ broadcast_id: string }>(
      sql`DELETE FROM broadcast_media WHERE tenant_id = ${tenantId}::uuid
            AND broadcast_id = ${id}::uuid RETURNING broadcast_id`,
      tx,
    );
    return rows.length > 0;
  }

  async bumpVersion(scope: TenantContext, id: string, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`
      UPDATE broadcasts SET version = version + 1, updated_at = ${now.toISOString()}::timestamptz
       WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`);
  }

  async mediaSource(
    scope: TenantContext,
    id: string,
    botInstanceId: string,
    tx?: unknown,
  ): Promise<BroadcastMediaSource | null> {
    const tenantId = requireTenantId(scope);
    const [handle] = await this.rows<{ telegram_file_id: string }>(
      sql`SELECT telegram_file_id FROM broadcast_media_handles
           WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid
             AND bot_instance_id = ${botInstanceId}::uuid`,
      tx,
    );
    if (handle !== undefined) return { kind: 'FILE_ID', fileId: handle.telegram_file_id };
    const [media] = await this.rows<{
      content: Buffer | null;
      file_name: string;
      mime_type: BroadcastMediaMimeType;
    }>(
      sql`SELECT content, file_name, mime_type FROM broadcast_media
           WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid`,
      tx,
    );
    if (media === undefined || media.content === null) return null;
    return {
      kind: 'BYTES',
      bytes: new Uint8Array(media.content),
      fileName: media.file_name,
      mimeType: media.mime_type,
    };
  }

  async rememberHandle(
    scope: TenantContext,
    id: string,
    botInstanceId: string,
    fileId: string,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`
      INSERT INTO broadcast_media_handles (tenant_id, broadcast_id, bot_instance_id, telegram_file_id)
      VALUES (${tenantId}::uuid, ${id}::uuid, ${botInstanceId}::uuid, ${fileId})
      ON CONFLICT DO NOTHING`);
  }

  async captureAudience(
    scope: TenantContext,
    evaluation: AudienceEvaluation,
    frozenAudienceId: string | null,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const members =
      frozenAudienceId === null
        ? audienceCustomersQuery(evaluation)
        : sql`SELECT customer_id, bot_instance_id, chat_id FROM frozen_audience_members
             WHERE tenant_id = ${tenantId}::uuid AND frozen_audience_id = ${frozenAudienceId}::uuid
               AND service_id IS NULL`;
    const rows = await this.rows<{ destinations: string; count: number; ids: string }>(
      sql`WITH numbered AS (
            SELECT customer_id, bot_instance_id, chat_id,
                   (row_number() OVER (ORDER BY customer_id) - 1) / 1000 AS ordinal
              FROM (${members}) members
          )
          SELECT json_agg(json_build_object(
                   'customer_id', customer_id, 'bot_instance_id', bot_instance_id, 'chat_id', chat_id
                 ))::text AS destinations, count(*)::int AS count,
                 string_agg(customer_id::text, ',' ORDER BY customer_id) AS ids
            FROM numbered GROUP BY ordinal ORDER BY ordinal`,
      tx,
    );
    // Same fingerprint as fingerprintOf, streamed across ordered chunks.
    const fingerprint = createHash('md5');
    let count = 0;
    for (const row of rows) {
      if (count > 0) fingerprint.update(',');
      fingerprint.update(row.ids);
      count += row.count;
    }
    return {
      count,
      fingerprint: fingerprint.digest('hex'),
      chunks: rows.map((row) => row.destinations),
    };
  }

  async materialiseChunk(
    scope: TenantContext,
    id: string,
    destinations: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const at = now.toISOString();
    const [result] = await this.rows<{ complete: boolean }>(
      sql`WITH destinations AS (
            SELECT * FROM jsonb_to_recordset(${destinations}::jsonb)
              AS a(customer_id uuid, bot_instance_id uuid, chat_id text)
          ), eligible AS (
            SELECT a.*
              FROM destinations a
              JOIN customers c ON c.tenant_id = ${tenantId}::uuid AND c.id = a.customer_id
              LEFT JOIN bot_instances b ON b.tenant_id = ${tenantId}::uuid AND b.id = a.bot_instance_id
             WHERE (a.bot_instance_id IS NULL OR b.id IS NOT NULL)
               AND NOT EXISTS (
                 SELECT 1 FROM broadcast_recipients r WHERE r.tenant_id = ${tenantId}::uuid
                   AND r.broadcast_id = ${id}::uuid AND r.customer_id = a.customer_id
               )
          ), written AS (
            INSERT INTO broadcast_recipients (tenant_id, broadcast_id, customer_id, bot_instance_id,
                                              chat_id, state, resolved_at, error_code, created_at, updated_at)
            SELECT ${tenantId}::uuid, ${id}::uuid, a.customer_id, a.bot_instance_id, a.chat_id,
                   CASE WHEN a.bot_instance_id IS NULL THEN 'UNREACHABLE' ELSE 'PENDING' END,
                   CASE WHEN a.bot_instance_id IS NULL THEN ${at}::timestamptz END,
                   CASE WHEN a.bot_instance_id IS NULL THEN 'broadcast.no_bot_recorded' END,
                   ${at}::timestamptz, ${at}::timestamptz
              FROM eligible a
             WHERE (SELECT count(DISTINCT customer_id) FROM eligible) = (SELECT count(*) FROM destinations)
            RETURNING 1
          )
          SELECT (SELECT count(*) FROM written) = (SELECT count(*) FROM destinations) AS complete`,
      tx,
    );
    return result?.complete === true;
  }

  async stageAudience(
    scope: TenantContext,
    id: string,
    chunks: readonly string[],
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx).execute(sql`
      INSERT INTO broadcast_preparation_chunks (tenant_id, broadcast_id, ordinal, destinations)
      SELECT ${requireTenantId(scope)}::uuid, ${id}::uuid, ordinal::int, destinations::jsonb
        FROM unnest(${sql.param([...chunks])}::text[]) WITH ORDINALITY AS c(destinations, ordinal)
    `);
  }

  async prepareNextBatch(
    scope: TenantContext,
    now: Date,
    tx: TransactionScope,
  ): ReturnType<BroadcastRepository['prepareNextBatch']> {
    const tenantId = requireTenantId(scope);
    const at = now.toISOString();
    const [job] = await this.rows<{
      id: string;
      cleaning: boolean;
      scheduled_at: Date | null;
      recipient_count: number;
      audience_fingerprint: string;
    }>(
      sql`SELECT id, preparation_cleanup AS cleaning, scheduled_at, recipient_count, audience_fingerprint
            FROM broadcasts
           WHERE tenant_id = ${tenantId}::uuid AND (state = 'PREPARING' OR preparation_cleanup)
           ORDER BY updated_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      tx,
    );
    if (job === undefined) return null;
    const match = sql`tenant_id = ${tenantId}::uuid AND broadcast_id = ${job.id}::uuid`;
    const broadcast = sql`tenant_id = ${tenantId}::uuid AND id = ${job.id}::uuid`;
    if (job.cleaning) {
      // No recipient in these broadcasts was exposed to the dispatcher.
      // One chunk holds at most 1,000 destinations. Drain staged chunks first,
      // then materialised recipients, under the same row lock as preparation.
      const chunks = await this.rows<{ ordinal: number }>(
        sql`DELETE FROM broadcast_preparation_chunks WHERE ${match} AND ordinal = (
              SELECT ordinal FROM broadcast_preparation_chunks WHERE ${match} ORDER BY ordinal LIMIT 1
            ) RETURNING ordinal`,
        tx,
      );
      if (chunks.length > 0) {
        await this.exec(tx).execute(sql`UPDATE broadcasts SET updated_at = ${at}::timestamptz
          WHERE ${broadcast}`);
        return { id: job.id };
      }

      const removed = await this.rows<{ customer_id: string }>(
        sql`DELETE FROM broadcast_recipients WHERE ${match} AND customer_id IN (
              SELECT customer_id FROM broadcast_recipients WHERE ${match}
               ORDER BY customer_id LIMIT 1000
            ) RETURNING customer_id`,
        tx,
      );
      const cleaning = removed.length === 1000;
      await this.exec(tx).execute(sql`UPDATE broadcasts
        SET preparation_cleanup = ${cleaning}, updated_at = ${at}::timestamptz,
            version = version + ${cleaning ? 0 : 1}
        WHERE ${broadcast}`);
      return { id: job.id };
    }

    const [chunk] = await this.rows<{ ordinal: number; destinations: string }>(
      sql`SELECT ordinal, destinations::text FROM broadcast_preparation_chunks
           WHERE ${match} ORDER BY ordinal LIMIT 1`,
      tx,
    );
    let error: BroadcastPreparationError | undefined;
    if (chunk !== undefined) {
      if (await this.materialiseChunk(scope, job.id, chunk.destinations, now, tx)) {
        await this.exec(tx).execute(sql`DELETE FROM broadcast_preparation_chunks
          WHERE ${match} AND ordinal = ${chunk.ordinal}`);
        await this.exec(tx).execute(sql`UPDATE broadcasts SET updated_at = ${at}::timestamptz
          WHERE ${broadcast}`);
        return { id: job.id };
      }
      error = 'recipient_unavailable';
    } else {
      const [actual] = await this.rows<{ count: number; fingerprint: string }>(
        sql`SELECT count(*)::int AS count, ${fingerprintOf(sql`customer_id`)} AS fingerprint
              FROM broadcast_recipients WHERE ${match}`,
        tx,
      );
      if (
        actual?.count !== job.recipient_count ||
        actual.fingerprint !== job.audience_fingerprint
      ) {
        error = 'snapshot_mismatch';
      }
    }

    const to =
      error !== undefined
        ? 'PREPARATION_FAILED'
        : job.scheduled_at !== null
          ? 'SCHEDULED'
          : 'SENDING';
    // A missing destination leaves its entire chunk intact. A mismatched final snapshot
    // has no reliable continuation and can only be replaced by a newly confirmed audience.
    if (error === 'snapshot_mismatch') await this.cancelPreparation(scope, job.id, tx);
    await this.exec(tx).execute(sql`UPDATE broadcasts
      SET state = ${to}, preparation_error = ${error ?? null}, updated_at = ${at}::timestamptz,
          version = version + ${error === undefined ? 0 : 1},
          started_at = CASE WHEN ${to} = 'SENDING' THEN ${at}::timestamptz END
      WHERE ${broadcast}`);
    return { id: job.id, to, ...(error === undefined ? {} : { error }) } as const;
  }

  async cancelPreparation(scope: TenantContext, id: string, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(sql`UPDATE broadcasts SET preparation_cleanup = true
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        AND state IN ('PREPARING', 'PREPARATION_FAILED', 'CANCELLED')`);
  }

  async markLaunched(
    scope: TenantContext,
    id: string,
    input: {
      readonly to: 'SENDING' | 'SCHEDULED' | 'PREPARING';
      readonly scheduledAt: Date | null;
      readonly asOf: Date;
      readonly count: number;
      readonly fingerprint: string;
      readonly launchedByAdminId: string | null;
      readonly now: Date;
    },
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = input.now.toISOString();
    const rows = await this.rows<{ id: string }>(
      sql`UPDATE broadcasts
             SET state = ${input.to}, preparation_error = NULL, preparation_cleanup = false,
                 scheduled_at = ${input.scheduledAt?.toISOString() ?? null}::timestamptz,
                 audience_as_of = ${input.asOf.toISOString()}::timestamptz,
                 recipient_count = ${input.count}, audience_fingerprint = ${input.fingerprint},
                 launched_by_admin_id = ${input.launchedByAdminId}::uuid,
                 launched_at = ${at}::timestamptz,
                 started_at = CASE WHEN ${input.to} = 'SENDING' THEN ${at}::timestamptz END,
                 updated_at = ${at}::timestamptz
           WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND state IN ('DRAFT', 'PREPARATION_FAILED')
             AND NOT preparation_cleanup
       RETURNING id`,
      tx,
    );
    return rows.length === 1;
  }

  async transition(
    scope: TenantContext,
    id: string,
    from: readonly BroadcastState[],
    to: BroadcastState,
    input: { readonly now: Date; readonly pauseReason?: BroadcastPauseReason },
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = sql`${input.now.toISOString()}::timestamptz`;
    const rows = await this.rows<{ id: string }>(
      sql`UPDATE broadcasts
             SET state = ${to},
                 preparation_error = CASE WHEN ${to} = 'PREPARING' THEN NULL ELSE preparation_error END,
                 pause_reason = ${to === 'PAUSED' ? (input.pauseReason ?? 'OPERATOR') : null},
                 paused_at = CASE WHEN ${to} = 'PAUSED' THEN ${at} ELSE paused_at END,
                 started_at = CASE WHEN ${to} = 'SENDING' THEN coalesce(started_at, ${at})
                                   ELSE started_at END,
                 completed_at = CASE WHEN ${to} = 'COMPLETED' THEN ${at} END,
                 cancelled_at = CASE WHEN ${to} = 'CANCELLED' THEN ${at} END,
                 updated_at = ${at}
           WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
             AND state = ANY(${sql.param([...from])}::text[])
             AND (${to} <> 'PREPARING' OR (
               NOT preparation_cleanup AND preparation_error = 'recipient_unavailable'
               AND EXISTS (SELECT 1 FROM broadcast_preparation_chunks c
                 WHERE c.tenant_id = broadcasts.tenant_id AND c.broadcast_id = broadcasts.id)
             ))
       RETURNING id`,
      tx,
    );
    return rows.length === 1;
  }

  async cancelPending(scope: TenantContext, id: string, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET state = 'CANCELLED', resolved_at = ${now.toISOString()}::timestamptz,
                 lease_until = NULL, updated_at = ${now.toISOString()}::timestamptz
           WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid AND state = 'PENDING'
       RETURNING customer_id`,
      tx,
    );
    return rows.length;
  }

  async requeueFailed(scope: TenantContext, id: string, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET state = 'PENDING', resolved_at = NULL, attempts = 0, next_attempt_at = NULL,
                 lease_until = NULL, send_started_at = NULL, error_code = NULL,
                 sent_message_id = NULL, pin_state = NULL, pin_error_code = NULL,
                 pin_started_at = NULL,
                 updated_at = ${now.toISOString()}::timestamptz
           WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid AND state = 'FAILED'
       RETURNING customer_id`,
      tx,
    );
    return rows.length;
  }

  async counts(scope: TenantContext, ids: readonly string[], hidePurchaseAudiences = false) {
    const tenantId = requireTenantId(scope);
    const result = new Map<string, BroadcastCounts>();
    if (ids.length === 0) return result;
    const rows = await this.rows<{
      broadcast_id: string;
      state: string;
      n: number;
      pinned: number;
      pin_failed: number;
    }>(
      sql`SELECT broadcast_id, state, count(*)::int AS n,
                 count(*) FILTER (WHERE pin_state = 'PINNED')::int AS pinned,
                 count(*) FILTER (WHERE pin_state IN ('FAILED', 'UNCONFIRMED'))::int AS pin_failed
            FROM broadcast_recipients
           WHERE tenant_id = ${tenantId}::uuid
             AND broadcast_id = ANY(${sql.param([...ids])}::uuid[])
             ${
               hidePurchaseAudiences
                 ? sql`AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.tenant_id = ${tenantId}::uuid
                     AND b.id = broadcast_recipients.broadcast_id AND ${withoutPurchaseCriteria(sql`b.audience_definition`)})`
                 : sql``
             }
           GROUP BY broadcast_id, state`,
    );
    for (const id of ids) result.set(id, { ...EMPTY_COUNTS });
    for (const row of rows) {
      const current = result.get(row.broadcast_id) ?? { ...EMPTY_COUNTS };
      const key = row.state.toLowerCase() as keyof BroadcastCounts;
      result.set(row.broadcast_id, {
        ...current,
        [key]: row.n,
        total: current.total + row.n,
        pinned: current.pinned + row.pinned,
        pinFailed: current.pinFailed + row.pin_failed,
      });
    }
    return result;
  }

  draftEmojiPage(
    scope: TenantContext,
    after: string | null,
    limit: number,
    hidePurchaseAudiences = false,
  ) {
    return this.rows<
      Pick<BroadcastRecord, 'id' | 'title' | 'contentKind' | 'body' | 'buttons'>
    >(sql`
      SELECT id, title, content_kind AS "contentKind", body, buttons
      FROM broadcasts
      WHERE tenant_id = ${requireTenantId(scope)} AND state = 'DRAFT'
        AND id > ${after ?? '00000000-0000-0000-0000-000000000000'}::uuid
        ${hidePurchaseAudiences ? sql`AND ${withoutPurchaseCriteria(sql`audience_definition`)}` : sql``}
      ORDER BY id LIMIT ${limit}
    `);
  }

  async list(
    scope: TenantContext,
    limit: number,
    cursor: { readonly createdAt: Date; readonly id: string } | null,
    hidePurchaseAudiences = false,
  ) {
    const tenantId = requireTenantId(scope);
    const after =
      cursor === null
        ? sql`true`
        : sql`(b.created_at, b.id) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
    const rows = await this.rows<BroadcastRow>(
      this.selectBroadcast(
        sql`b.tenant_id = ${tenantId}::uuid AND ${after}
          ${hidePurchaseAudiences ? sql`AND ${withoutPurchaseCriteria(sql`b.audience_definition`)}` : sql``}`,
        sql`ORDER BY b.created_at DESC, b.id DESC LIMIT ${limit}`,
      ),
    );
    return rows.map(toRecord);
  }

  async recipients(
    scope: TenantContext,
    id: string,
    input: {
      readonly state: BroadcastRecipientState | null;
      readonly limit: number;
      readonly after: string | null;
    },
  ): Promise<readonly RecipientPageRow[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{
      customer_id: string;
      first_name: string | null;
      username: string | null;
      state: BroadcastRecipientState;
      attempts: number;
      error_code: string | null;
      resolved_at: Date | string | null;
      pin_state: BroadcastPinState | null;
      pin_error_code: string | null;
      next_attempt_at: Date | string | null;
    }>(
      sql`SELECT r.customer_id, c.first_name, c.username, r.state, r.attempts, r.error_code,
                 r.resolved_at, r.pin_state, r.pin_error_code,
                 CASE WHEN r.state = 'PENDING' THEN r.next_attempt_at END AS next_attempt_at
            FROM broadcast_recipients r
            JOIN customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
           WHERE r.tenant_id = ${tenantId}::uuid AND r.broadcast_id = ${id}::uuid
             AND ${input.state === null ? sql`true` : sql`r.state = ${input.state}`}
             AND ${input.after === null ? sql`true` : sql`r.customer_id > ${input.after}::uuid`}
           ORDER BY r.customer_id
           LIMIT ${input.limit}`,
    );
    return rows.map((row) => ({
      customerId: row.customer_id,
      firstName: row.first_name,
      username: row.username,
      state: row.state,
      attempts: row.attempts,
      errorCode: row.error_code,
      resolvedAt: maybeDate(row.resolved_at),
      pinState: row.pin_state,
      pinErrorCode: row.pin_error_code,
      nextAttemptAt: maybeDate(row.next_attempt_at),
    }));
  }

  async botDelivery(
    scope: TenantContext,
    id: string,
    now: Date,
  ): Promise<readonly BotDeliveryRow[]> {
    const tenantId = requireTenantId(scope);
    /*
     * Roadmap C2. Grouped by the bot FROZEN on each recipient row — the one the dispatcher
     * claims and sends through — never the customer's current bot. The bot's own row and its
     * pacing row are LEFT joined: a recipient with no bot recorded has neither, and a bot
     * that never claimed has no pacing row. The hold is reported only while in force.
     */
    const rows = await this.rows<{
      bot_instance_id: string | null;
      username: string | null;
      status: BotInstanceStatus | null;
      state: string;
      n: number;
      pinned: number;
      pin_failed: number;
      waiting_retry: number;
      hold_until: Date | string | null;
    }>(
      sql`SELECT r.bot_instance_id, bi.username, bi.status, r.state, count(*)::int AS n,
                 count(*) FILTER (WHERE r.pin_state = 'PINNED')::int AS pinned,
                 count(*) FILTER (WHERE r.pin_state IN ('FAILED', 'UNCONFIRMED'))::int AS pin_failed,
                 count(*) FILTER (WHERE r.state = 'PENDING' AND r.error_code IS NOT NULL)::int
                   AS waiting_retry,
                 CASE WHEN p.hold_until > ${now.toISOString()}::timestamptz THEN p.hold_until END
                   AS hold_until
            FROM broadcast_recipients r
            LEFT JOIN bot_instances bi
                   ON bi.tenant_id = r.tenant_id AND bi.id = r.bot_instance_id
            LEFT JOIN broadcast_bot_pacing p
                   ON p.tenant_id = r.tenant_id AND p.bot_instance_id = r.bot_instance_id
           WHERE r.tenant_id = ${tenantId}::uuid AND r.broadcast_id = ${id}::uuid
           GROUP BY r.bot_instance_id, bi.username, bi.status, r.state, p.hold_until
           ORDER BY bi.username NULLS LAST, r.bot_instance_id NULLS LAST`,
    );
    const bots = new Map<string, BotDeliveryRow & { counts: BroadcastCounts }>();
    for (const row of rows) {
      const keyOf = row.bot_instance_id ?? '';
      const current = bots.get(keyOf) ?? {
        botInstanceId: row.bot_instance_id,
        botUsername: row.username,
        botStatus: row.status,
        counts: { ...EMPTY_COUNTS },
        waitingRetry: 0,
        heldUntil: maybeDate(row.hold_until),
      };
      const state = row.state.toLowerCase() as keyof BroadcastCounts;
      bots.set(keyOf, {
        ...current,
        counts: {
          ...current.counts,
          [state]: current.counts[state] + row.n,
          total: current.counts.total + row.n,
          pinned: current.counts.pinned + row.pinned,
          pinFailed: current.counts.pinFailed + row.pin_failed,
        },
        waitingRetry: current.waitingRetry + row.waiting_retry,
      });
    }
    return [...bots.values()];
  }

  async failureReasons(
    scope: TenantContext,
    id: string,
  ): Promise<readonly BroadcastFailureReason[]> {
    const tenantId = requireTenantId(scope);
    // Served by `broadcast_recipients_state_idx` (tenant, broadcast, state, …); the code list
    // is short — a transport's codes — so the grouped result is small whatever the audience.
    const rows = await this.rows<{
      state: BroadcastFailureState;
      error_code: string | null;
      n: number;
    }>(
      sql`SELECT state, error_code, count(*)::int AS n
            FROM broadcast_recipients
           WHERE tenant_id = ${tenantId}::uuid AND broadcast_id = ${id}::uuid
             AND state = ANY(${sql.param([...BROADCAST_FAILURE_STATES])}::text[])
           GROUP BY state, error_code
           ORDER BY n DESC, state, error_code NULLS LAST`,
    );
    return rows.map((row) => ({ state: row.state, errorCode: row.error_code, count: row.n }));
  }

  async testTargetFor(scope: TenantContext, adminId: string) {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<{
      customer_id: string;
      chat_id: string;
      bot_instance_id: string;
    }>(
      sql`SELECT c.id AS customer_id, c.telegram_user_id AS chat_id,
                 c.first_bot_instance_id AS bot_instance_id
            FROM admins a
            JOIN customers c ON c.tenant_id = a.tenant_id AND c.telegram_user_id = a.telegram_user_id
           WHERE a.tenant_id = ${tenantId}::uuid AND a.id = ${adminId}::uuid
             AND a.telegram_user_id IS NOT NULL AND c.first_bot_instance_id IS NOT NULL`,
    );
    return row === undefined
      ? null
      : { customerId: row.customer_id, chatId: row.chat_id, botInstanceId: row.bot_instance_id };
  }

  // --- the dispatcher's half ----------------------------------------------------------

  async startDue(scope: TenantContext, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const rows = await this.rows<{ id: string }>(
      sql`UPDATE broadcasts SET state = 'SENDING', started_at = coalesce(started_at, ${at}),
                                updated_at = ${at}
           WHERE tenant_id = ${tenantId}::uuid AND state = 'SCHEDULED' AND scheduled_at <= ${at}
       RETURNING id`,
      tx,
    );
    return rows.map((row) => row.id);
  }

  async reapStranded(scope: TenantContext, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    /*
     * At most once: a stamped send whose answer was never recorded MAY have been delivered,
     * so it is resolved UNCONFIRMED and never put back on the queue.
     */
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET state = 'UNCONFIRMED', resolved_at = ${at}, lease_until = NULL,
                 error_code = 'broadcast.send_interrupted', updated_at = ${at}
           WHERE tenant_id = ${tenantId}::uuid AND state = 'SENDING' AND lease_until <= ${at}
       RETURNING customer_id`,
      tx,
    );
    return rows.length;
  }

  async reapStrandedPins(scope: TenantContext, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    // The same lease as a send: a pin stamped and never answered may have pinned.
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET pin_state = 'UNCONFIRMED', pin_error_code = 'broadcast.pin_interrupted',
                 updated_at = ${at}
           WHERE tenant_id = ${tenantId}::uuid AND pin_state = 'PENDING'
             AND pin_started_at <= ${new Date(now.getTime() - BROADCAST_LEASE_MS).toISOString()}::timestamptz
       RETURNING customer_id`,
      tx,
    );
    return rows.length;
  }

  async botsWithWork(scope: TenantContext, now: Date) {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{ id: string }>(dueBotsQuery(tenantId, now));
    return rows.map((row) => row.id);
  }

  async claimForBot(
    scope: TenantContext,
    botInstanceId: string,
    input: {
      readonly now: Date;
      readonly leaseUntil: Date;
      readonly max: number;
      readonly perSecond: number;
    },
    scopeTx: TransactionScope,
  ): Promise<readonly ClaimedRecipient[]> {
    const tenantId = requireTenantId(scope);
    const at = sql`${input.now.toISOString()}::timestamptz`;
    const tx = scopeTx.tx;
    {
      /*
       * The pacing row FIRST, under its lock: every worker replica that wants this bot's
       * budget queues here, so two replicas share one budget rather than each spending it.
       */
      await tx.execute(sql`
        INSERT INTO broadcast_bot_pacing (tenant_id, bot_instance_id, window_started_at,
                                          sent_in_window, updated_at)
        VALUES (${tenantId}::uuid, ${botInstanceId}::uuid, ${at}, 0, ${at})
        ON CONFLICT DO NOTHING`);
      const pacing = await tx.execute<{
        window_started_at: Date | string;
        sent_in_window: number;
        hold_until: Date | string | null;
      }>(sql`
        SELECT window_started_at, sent_in_window, hold_until FROM broadcast_bot_pacing
         WHERE tenant_id = ${tenantId}::uuid AND bot_instance_id = ${botInstanceId}::uuid
         FOR UPDATE`);
      const row = pacing.rows[0];
      if (row === undefined) return [];
      if (row.hold_until !== null && date(row.hold_until).getTime() > input.now.getTime()) {
        return [];
      }
      const fresh = date(row.window_started_at).getTime() <= input.now.getTime() - 1000;
      const used = fresh ? 0 : row.sent_in_window;
      const take = Math.min(input.max, input.perSecond - used);
      if (take <= 0) return [];
      const claimed = await tx.execute<{
        broadcast_id: string;
        customer_id: string;
        bot_instance_id: string;
        chat_id: string;
        attempts: number;
      }>(
        claimDueQuery({
          tenantId,
          botInstanceId,
          now: input.now,
          leaseUntil: input.leaseUntil,
          take,
        }),
      );
      await tx.execute(sql`
        UPDATE broadcast_bot_pacing
           SET window_started_at = CASE WHEN ${fresh} THEN ${at} ELSE window_started_at END,
               sent_in_window = ${used + claimed.rows.length}, updated_at = ${at}
         WHERE tenant_id = ${tenantId}::uuid AND bot_instance_id = ${botInstanceId}::uuid`);
      return claimed.rows.map((recipient) => ({
        broadcastId: recipient.broadcast_id,
        customerId: recipient.customer_id,
        botInstanceId: recipient.bot_instance_id,
        chatId: recipient.chat_id,
        attempts: recipient.attempts,
        leaseUntil: input.leaseUntil,
      }));
    }
  }

  async content(scope: TenantContext, id: string): Promise<BroadcastContent | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<{
      id: string;
      state: BroadcastState;
      content_kind: BroadcastContentKind;
      body: string;
      buttons: BroadcastButton[];
      purpose: BroadcastPurpose;
      source_chat_id: string | null;
      source_message_id: string | null;
      pin: boolean;
      customer_status: string | null;
    }>(
      sql`SELECT id, state, content_kind, body, buttons, purpose, source_chat_id,
                 source_message_id::text AS source_message_id, pin,
                 audience_definition ->> 'customerStatus' AS customer_status
            FROM broadcasts WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`,
    );
    if (row === undefined) return null;
    return {
      id: row.id,
      state: row.state,
      contentKind: row.content_kind,
      body: row.body,
      buttons: row.buttons,
      purpose: row.purpose,
      source: sourceOf(row.source_chat_id, row.source_message_id),
      pin: row.pin,
      requiresActiveCustomer: row.customer_status === 'ACTIVE',
    };
  }

  async customerStatus(scope: TenantContext, customerId: string) {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<{ status: string }>(
      sql`SELECT status FROM customers WHERE tenant_id = ${tenantId}::uuid AND id = ${customerId}::uuid`,
    );
    return row?.status ?? null;
  }

  private recipientKey(tenantId: string, recipient: ClaimedRecipient): SQL {
    return sql`tenant_id = ${tenantId}::uuid AND broadcast_id = ${recipient.broadcastId}::uuid
               AND customer_id = ${recipient.customerId}::uuid`;
  }

  async skip(
    scope: TenantContext,
    recipient: ClaimedRecipient,
    errorCode: string,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET state = 'SKIPPED', resolved_at = ${at}, lease_until = NULL,
                 error_code = ${errorCode}, updated_at = ${at}
           WHERE ${this.recipientKey(tenantId, recipient)} AND state = 'PENDING'
       RETURNING customer_id`,
      tx,
    );
    return rows.length === 1;
  }

  async release(
    scope: TenantContext,
    recipient: ClaimedRecipient,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET lease_until = NULL, updated_at = ${now.toISOString()}::timestamptz
           WHERE ${this.recipientKey(tenantId, recipient)} AND state = 'PENDING'
             AND lease_until = ${recipient.leaseUntil.toISOString()}::timestamptz
       RETURNING customer_id`,
      tx,
    );
    return rows.length === 1;
  }

  async stamp(
    scope: TenantContext,
    recipient: ClaimedRecipient,
    input: { readonly now: Date; readonly leaseUntil: Date; readonly marketing: boolean },
    tx: TransactionScope,
  ): Promise<'STAMPED' | 'SKIPPED' | 'HELD' | 'MOVED'> {
    const tenantId = requireTenantId(scope);
    const at = sql`${input.now.toISOString()}::timestamptz`;
    // A hold may arrive from another worker after this pass claimed the recipient.
    // Serialize the send stamp with holdBot while the recipient is still unstamped.
    const [pacing] = await this.rows<{ held: boolean | null }>(
      sql`SELECT hold_until > ${at} AS held FROM broadcast_bot_pacing
           WHERE tenant_id = ${tenantId}::uuid AND bot_instance_id = ${recipient.botInstanceId}::uuid
           FOR SHARE`,
      tx,
    );
    if (pacing?.held === true) {
      return (await this.release(scope, recipient, input.now, tx)) ? 'HELD' : 'MOVED';
    }
    const mine = sql`r.tenant_id = ${tenantId}::uuid AND r.broadcast_id = ${recipient.broadcastId}::uuid
                     AND r.customer_id = ${recipient.customerId}::uuid AND r.state = 'PENDING'
                     AND r.lease_until = ${recipient.leaseUntil.toISOString()}::timestamptz`;
    /*
     * Round N close (§D): a MARKETING send decides the opt-out HERE, in the transaction that
     * stamps, and under the customer's row lock (`FOR SHARE`): an opt-out in flight commits
     * first and is seen, or waits for this stamp and lands after a send that was already
     * decided. Read before the stamp and outside it, the same fact could commit between the
     * two, and the customer would be told something they had just asked not to be told.
     */
    if (input.marketing) {
      const [customer] = await this.rows<{ opted_out: boolean }>(
        sql`SELECT (marketing_opt_out_at IS NOT NULL) AS opted_out FROM customers
             WHERE tenant_id = ${tenantId}::uuid AND id = ${recipient.customerId}::uuid
             FOR SHARE`,
        tx,
      );
      if (customer?.opted_out === true) {
        const skipped = await this.rows<{ customer_id: string }>(
          sql`UPDATE broadcast_recipients r
                 SET state = 'SKIPPED', resolved_at = ${at}, lease_until = NULL,
                     error_code = 'broadcast.marketing_opted_out', updated_at = ${at}
               WHERE ${mine}
           RETURNING r.customer_id`,
          tx,
        );
        return skipped.length === 1 ? 'SKIPPED' : 'MOVED';
      }
    }
    /*
     * Only the lease THIS pass took, only while still PENDING, and only while the broadcast
     * is SENDING — so a pause or a cancel that committed after the claim stops the send
     * here, and a second worker that took the row after a lapsed lease cannot also send it.
     */
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients r
             SET state = 'SENDING', send_started_at = ${at},
                 lease_until = ${input.leaseUntil.toISOString()}::timestamptz, updated_at = ${at}
           WHERE ${mine}
             AND EXISTS (SELECT 1 FROM broadcasts b
                          WHERE b.tenant_id = r.tenant_id AND b.id = r.broadcast_id
                            AND b.state = 'SENDING')
       RETURNING r.customer_id`,
      tx,
    );
    return rows.length === 1 ? 'STAMPED' : 'MOVED';
  }

  async record(
    scope: TenantContext,
    recipient: ClaimedRecipient,
    stampedAt: Date,
    outcome: RecipientOutcome,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const mine = sql`${this.recipientKey(tenantId, recipient)} AND state = 'SENDING'
                     AND send_started_at = ${stampedAt.toISOString()}::timestamptz`;
    let update: SQL;
    switch (outcome.to) {
      case 'SENT': {
        /*
         * The pin is STAMPED here, in the write that records the send, so the pin request
         * that follows sits between two commits exactly as the send does: PENDING before
         * it, its outcome after it, and the reaper for what dies in between.
         */
        const pin =
          outcome.pinRequested && outcome.messageId !== null
            ? sql`pin_state = 'PENDING', pin_started_at = ${at}`
            : sql`pin_state = NULL, pin_started_at = NULL`;
        update = sql`state = 'SENT', resolved_at = ${at}, lease_until = NULL, error_code = NULL,
                     attempts = attempts + 1,
                     sent_message_id = ${outcome.messageId}::bigint, ${pin}`;
        break;
      }
      case 'UNCONFIRMED':
      case 'UNREACHABLE':
      case 'FAILED':
        update = sql`state = ${outcome.to}, resolved_at = ${at}, lease_until = NULL,
                     error_code = ${outcome.errorCode}, attempts = attempts + 1`;
        break;
      case 'RETRY':
        // A definite refusal that may pass: an attempt spent, back on the queue.
        update = sql`state = 'PENDING', send_started_at = NULL, lease_until = NULL,
                     error_code = ${outcome.errorCode}, attempts = attempts + 1,
                     next_attempt_at = ${outcome.nextAttemptAt.toISOString()}::timestamptz`;
        break;
      case 'DEFER':
        // Telegram declined (429): nothing was sent and no attempt is spent.
        update = sql`state = 'PENDING', send_started_at = NULL, lease_until = NULL,
                     error_code = ${outcome.errorCode},
                     next_attempt_at = ${outcome.nextAttemptAt.toISOString()}::timestamptz`;
        break;
    }
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients SET ${update}, updated_at = ${at}
           WHERE ${mine} RETURNING customer_id`,
      tx,
    );
    return rows.length === 1;
  }

  async recordPin(
    scope: TenantContext,
    recipient: ClaimedRecipient,
    stampedAt: Date,
    outcome: PinOutcome,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const rows = await this.rows<{ customer_id: string }>(
      sql`UPDATE broadcast_recipients
             SET pin_state = ${outcome.to},
                 pin_error_code = ${outcome.to === 'PINNED' ? null : outcome.errorCode},
                 updated_at = ${at}
           WHERE ${this.recipientKey(tenantId, recipient)} AND state = 'SENT'
             AND pin_state = 'PENDING'
             AND pin_started_at = ${stampedAt.toISOString()}::timestamptz
       RETURNING customer_id`,
      tx,
    );
    return rows.length === 1;
  }

  async holdBot(
    scope: TenantContext,
    botInstanceId: string,
    until: Date,
    now: Date,
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const at = now.toISOString();
    await this.exec(tx).execute(sql`
      INSERT INTO broadcast_bot_pacing (tenant_id, bot_instance_id, window_started_at,
                                        sent_in_window, hold_until, updated_at)
      SELECT ${tenantId}::uuid, b.id, ${at}::timestamptz, 0,
             ${until.toISOString()}::timestamptz, ${at}::timestamptz
        FROM bot_instances b WHERE b.tenant_id = ${tenantId}::uuid AND b.id = ${botInstanceId}::uuid
      ON CONFLICT (tenant_id, bot_instance_id) DO UPDATE
        SET hold_until = GREATEST(broadcast_bot_pacing.hold_until, EXCLUDED.hold_until),
            updated_at = GREATEST(broadcast_bot_pacing.updated_at, EXCLUDED.updated_at)`);
  }

  async completeFinished(scope: TenantContext, now: Date, tx: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const at = sql`${now.toISOString()}::timestamptz`;
    const rows = await this.rows<{ id: string; recipient_count: number | null }>(
      sql`UPDATE broadcasts b SET state = 'COMPLETED', completed_at = ${at}, updated_at = ${at}
           WHERE b.tenant_id = ${tenantId}::uuid AND b.state = 'SENDING'
             AND NOT EXISTS (SELECT 1 FROM broadcast_recipients r
                              WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id
                                AND r.state IN ('PENDING', 'SENDING'))
       RETURNING b.id, b.recipient_count`,
      tx,
    );
    return rows.map((row) => ({ id: row.id, count: row.recipient_count }));
  }

  async purgeMedia(
    scope: TenantContext,
    input: { readonly terminalBefore: Date; readonly draftBefore: Date; readonly now: Date },
    tx: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows<{ broadcast_id: string }>(
      sql`UPDATE broadcast_media m
             SET content = NULL, purged_at = ${input.now.toISOString()}::timestamptz
            FROM broadcasts b
           WHERE m.tenant_id = ${tenantId}::uuid AND m.content IS NOT NULL
             AND b.tenant_id = m.tenant_id AND b.id = m.broadcast_id
             AND ((b.state = 'COMPLETED'
                   AND b.completed_at < ${input.terminalBefore.toISOString()}::timestamptz)
               OR (b.state = 'CANCELLED'
                   AND b.cancelled_at < ${input.terminalBefore.toISOString()}::timestamptz)
               OR (b.state = 'DRAFT'
                   AND b.updated_at < ${input.draftBefore.toISOString()}::timestamptz))
       RETURNING m.broadcast_id`,
      tx,
    );
    return rows.length;
  }
}
