import { createHash } from 'node:crypto';
import {
  OWNER_ROLE_KEY,
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  type TenantContext,
} from '@nexa/contracts';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  supportAiImageAttempts,
  supportAiImageReviews as reviews,
} from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  sameReviewedImagePolicy,
  sameReviewedImageSource,
  type ReviewedImageDispatch,
  type ReviewedImageDispatchStore,
  type ReviewedImageLookup,
  type ReviewedImagePreview,
  type ReviewedImageReference,
  type StoredReviewedImage,
} from '../application/reviewed-support-media.js';
import { isAdmittedReviewAttempt } from '../application/support-ai-budget-attempt.service.js';
import { autoMoneyGuard } from '../domain/auto-reply-guards.js';
import { screenProviderText } from '../domain/provider-egress.js';

const privateCaption =
  /(?:\b(?:payment receipt|bank statement|receipt|api[ -]?key|access token|username|password|credential|config(?:uration)?|subscription link|qr)\b|(?:رسید|گردش حساب|شماره کارت|کلمه عبور|رمز عبور|نام کاربری|توکن|کانفیگ|لینک اشتراک|لینک اتصال|کلید دسترسی|کیو[‌\s-]*آر))/iu;

type Row = typeof reviews.$inferSelect;

interface SourceRow {
  readonly caption: string | null;
  readonly customer_id: string;
  readonly bot_instance_id: string;
  readonly revision: string;
  readonly control_epoch: number;
  readonly file_id: string;
  readonly file_unique_id: string;
  readonly file_size: string | null;
}

function stored({ provider, model, ...row }: Row): StoredReviewedImage {
  return { ...row, step: { provider, model } };
}

@ScopeBound()
export class DrizzleSupportImageReviewRepository implements ReviewedImageDispatchStore {
  constructor(private readonly db: Database) {}

  async purge(scope: TenantContext, now: Date, tx: TransactionScope): Promise<number> {
    // Keep spent counters until every source from that review window has aged out.
    const cutoff = new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000);
    const deleted = await tx.tx
      .delete(reviews)
      .where(and(eq(reviews.tenantId, scope.tenantId), lt(reviews.expiresAt, cutoff)))
      .returning({ id: reviews.reviewId });
    return deleted.length;
  }

  async source(
    scope: TenantContext,
    lookup: ReviewedImageLookup,
    now: Date,
    tx?: TransactionScope,
  ): Promise<ReviewedImageReference | null> {
    const cutoff = new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000);
    const bot =
      scope.botInstanceId === null
        ? sql``
        : sql`AND c.bot_instance_id = ${scope.botInstanceId}::uuid`;
    const lock = tx === undefined ? sql`` : sql`FOR SHARE OF c, m`;
    const identity = sql`c.tenant_id = ${scope.tenantId}::uuid
      AND c.id = ${lookup.threadId}::uuid AND m.id = ${lookup.messageId}::uuid ${bot}`;
    const query =
      lookup.channel === 'BUSINESS'
        ? sql`SELECT c.customer_id, c.bot_instance_id, m.text AS caption, m.content_version::text AS revision,
                c.control_epoch, m.photo_file_id AS file_id, m.photo_file_unique_id AS file_unique_id,
                m.photo_file_size::text AS file_size
              FROM business_conversations c JOIN business_messages m
                ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id
              JOIN support_ai_image_attempts a ON a.tenant_id = m.tenant_id AND a.message_id = m.id
                AND a.control_epoch = c.control_epoch
              JOIN tenants t ON t.id = c.tenant_id
              WHERE ${identity} AND c.state = 'AI_ACTIVE' AND c.customer_id IS NOT NULL
                AND m.kind = 'PHOTO' AND m.origin = 'INBOUND' AND m.deleted_at IS NULL
                AND m.text_purged_at IS NULL AND a.attempts < 2 AND m.sent_at > ${cutoff.toISOString()}::timestamptz
                AND (t.kind <> 'HOSTED' OR t.updated_at < m.sent_at)
              ${lock}`
        : sql`SELECT c.customer_id, c.bot_instance_id, m.body AS caption, m.seq::text AS revision,
                COALESCE(h.epoch, 0) AS control_epoch, m.attachment_file_id AS file_id,
                m.attachment_file_unique_id AS file_unique_id, m.attachment_file_size::text AS file_size
              FROM tickets c JOIN ticket_messages m
                ON m.tenant_id = c.tenant_id AND m.ticket_id = c.id
              LEFT JOIN support_ai_ticket_holds h ON h.tenant_id = c.tenant_id AND h.ticket_id = c.id
              JOIN tenants t ON t.id = c.tenant_id
              WHERE ${identity} AND c.origin = 'BOT' AND c.source = 'NEXA' AND c.status <> 'CLOSED'
                AND c.customer_id IS NOT NULL AND c.assigned_admin_id IS NULL
                AND COALESCE(h.state, 'AI_ACTIVE') = 'AI_ACTIVE'
                AND m.source = 'NEXA' AND m.sender_type = 'CUSTOMER' AND m.attachment_kind = 'PHOTO'
                AND m.attachment_bot_instance_id = c.bot_instance_id
                AND m.created_at > ${cutoff.toISOString()}::timestamptz
                AND (t.kind <> 'HOSTED' OR t.updated_at < m.created_at)
              ${lock}`;
    const [row] = (await (tx?.tx ?? this.db).execute(query)).rows as unknown as SourceRow[];
    if (!row?.file_id || !row.file_unique_id) return null;
    if (
      row.caption !== null &&
      (!autoMoneyGuard([row.caption]).pass ||
        privateCaption.test(row.caption.normalize('NFKC')) ||
        screenProviderText(row.caption).detected)
    )
      return null;
    return {
      source: {
        channel: lookup.channel,
        threadId: lookup.threadId,
        messageId: lookup.messageId,
        customerId: row.customer_id,
        botInstanceId: row.bot_instance_id,
        revision: row.revision,
        controlEpoch: row.control_epoch,
        attachmentReferenceSha256: createHash('sha256')
          .update(JSON.stringify([row.file_id, row.file_unique_id, row.file_size]))
          .digest('hex'),
      },
      fileId: row.file_id,
      fileSize: row.file_size === null ? null : BigInt(row.file_size),
    };
  }

  async reviewFor(
    scope: TenantContext,
    lookup: ReviewedImageLookup,
    tx?: TransactionScope,
  ): Promise<StoredReviewedImage | null> {
    const query = (tx?.tx ?? this.db)
      .select()
      .from(reviews)
      .where(
        and(
          eq(reviews.tenantId, scope.tenantId),
          eq(reviews.channel, lookup.channel),
          eq(reviews.threadId, lookup.threadId),
          eq(reviews.messageId, lookup.messageId),
        ),
      );
    const [row] = tx === undefined ? await query : await query.for('update');
    return row === undefined ? null : stored(row);
  }

  async byChallenge(
    scope: TenantContext,
    id: string,
    tx?: TransactionScope,
    lock = true,
  ): Promise<StoredReviewedImage | null> {
    const query = (tx?.tx ?? this.db)
      .select()
      .from(reviews)
      .where(and(eq(reviews.tenantId, scope.tenantId), eq(reviews.reviewId, id)));
    const [row] = tx === undefined || !lock ? await query : await query.for('update');
    return row === undefined ? null : stored(row);
  }

  async preview(
    scope: TenantContext,
    row: ReviewedImagePreview,
    tx: TransactionScope,
  ): Promise<boolean> {
    const current = await this.reviewFor(scope, row, tx);
    const sameEpisode = current !== null && sameReviewedImageSource(current, row);
    if (
      sameEpisode &&
      (current.spendCount >= 2 ||
        (current.approvedAt !== null &&
          current.spentAt === null &&
          current.sha256 === row.sha256 &&
          sameReviewedImagePolicy(current, row) &&
          current.expiresAt > row.previewedAt))
    )
      return false;
    const { step, ...preview } = row;
    const values = {
      ...preview,
      provider: step.provider,
      model: step.model,
      tenantId: scope.tenantId,
      spendCount: sameEpisode ? current.spendCount : 0,
      approvedAt: null,
      spentAt: null,
      attemptId: null,
      priceId: null,
      jobId: null,
    };
    const result =
      current === null
        ? await tx.tx
            .insert(reviews)
            .values(values)
            .onConflictDoNothing()
            .returning({ id: reviews.reviewId })
        : await tx.tx
            .update(reviews)
            .set(values)
            .where(
              and(eq(reviews.tenantId, scope.tenantId), eq(reviews.reviewId, current.reviewId)),
            )
            .returning({ id: reviews.reviewId });
    return result.length === 1;
  }

  async approve(
    scope: TenantContext,
    id: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await tx.tx
      .update(reviews)
      .set({ approvedAt: now })
      .where(
        and(
          eq(reviews.tenantId, scope.tenantId),
          eq(reviews.reviewId, id),
          isNull(reviews.approvedAt),
          gt(reviews.expiresAt, now),
        ),
      )
      .returning({ id: reviews.reviewId });
    return rows.length === 1;
  }

  async consumeReviewedImages(
    scope: TenantContext,
    dispatch: ReviewedImageDispatch,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (!isAdmittedReviewAttempt(dispatch.attempt) || dispatch.attempt.tenantId !== scope.tenantId)
      return false;
    const selected = [];
    const sources = [...dispatch.sources].sort((a, b) => a.messageId.localeCompare(b.messageId));
    const first = sources[0];
    if (first === undefined) return false;
    const jobIdentity = sql`tenant_id = ${scope.tenantId}::uuid AND id = ${dispatch.jobId}::uuid
      AND state = 'QUEUED' AND claimed_until > ${now.toISOString()}::timestamptz`;
    const job = await tx.tx.execute(
      first.channel === 'BUSINESS'
        ? sql`SELECT id FROM support_ai_jobs WHERE ${jobIdentity} AND kind = 'AUTO_DECISION'
                AND conversation_id = ${first.threadId}::uuid AND control_epoch = ${first.controlEpoch}`
        : sql`SELECT id FROM support_ai_ticket_jobs WHERE ${jobIdentity}
                AND ticket_id = ${first.threadId}::uuid AND epoch = ${first.controlEpoch}`,
    );
    if (job.rows.length !== 1) return false;
    for (const source of sources) {
      const current = await this.source(scope, source, now, tx);
      if (current === null || !sameReviewedImageSource(current.source, source)) return false;
      const row = await this.reviewFor(scope, source, tx);
      if (
        row === null ||
        !sameReviewedImageSource(row, source) ||
        !sameReviewedImagePolicy(row, dispatch) ||
        row.approvedAt === null ||
        row.spentAt !== null ||
        row.expiresAt <= now ||
        row.spendCount >= 2 ||
        row.sha256 !== source.sha256 ||
        row.byteSize !== source.byteSize
      )
        return false;
      const { rows } = await tx.tx.execute(sql`
          SELECT a.id FROM admins a
          JOIN admin_roles ar ON ar.tenant_id = a.tenant_id AND ar.admin_id = a.id
          JOIN roles r ON r.tenant_id = ar.tenant_id AND r.id = ar.role_id
          JOIN admin_sessions s ON s.tenant_id = a.tenant_id AND s.admin_id = a.id
          WHERE a.tenant_id = ${scope.tenantId}::uuid AND a.id = ${row.adminId}::uuid
            AND a.status = 'ACTIVE' AND a.kind <> 'HOST' AND r.key = ${OWNER_ROLE_KEY} AND r.is_system
            AND s.id = ${row.sessionId}::uuid AND s.revoked_at IS NULL
            AND s.impersonated_by_admin_id IS NULL AND s.impersonation_hosting_session_id IS NULL
            AND s.expires_at > ${now.toISOString()}::timestamptz
          FOR SHARE OF a, ar, r, s
      `);
      if (rows.length !== 1) return false;
      selected.push(row.reviewId);
    }
    if (selected.length === 0 || new Set(selected).size !== selected.length) return false;
    if (sources[0]?.channel === 'BUSINESS') {
      const attempts = await tx.tx
        .update(supportAiImageAttempts)
        .set({ attempts: sql`${supportAiImageAttempts.attempts} + 1` })
        .where(
          and(
            eq(supportAiImageAttempts.tenantId, scope.tenantId),
            eq(supportAiImageAttempts.controlEpoch, sources[0].controlEpoch),
            inArray(
              supportAiImageAttempts.messageId,
              sources.map(({ messageId }) => messageId),
            ),
            lt(supportAiImageAttempts.attempts, 2),
          ),
        )
        .returning({ id: supportAiImageAttempts.messageId });
      if (attempts.length !== selected.length)
        throw new Error('Review attachment quota changed while locked.');
    }
    const spent = await tx.tx
      .update(reviews)
      .set({
        spentAt: now,
        spendCount: sql`${reviews.spendCount} + 1`,
        attemptId: dispatch.attempt.attemptId,
        priceId: dispatch.attempt.priceId,
        jobId: dispatch.jobId,
      })
      .where(
        and(
          eq(reviews.tenantId, scope.tenantId),
          isNull(reviews.spentAt),
          sql`${reviews.reviewId} IN (${sql.join(
            selected.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        ),
      )
      .returning({ id: reviews.reviewId });
    if (spent.length !== selected.length) throw new Error('Review dispatch changed while locked.');
    return true;
  }
}
