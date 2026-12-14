import { SUPPORT_AI_IMAGE_REVIEW_CHANNELS, SUPPORT_AI_PROVIDERS } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';

/** Local, short-lived review metadata. No file identifier, pixels, caption, or customer text. */
export const supportAiImageReviews = pgTable(
  'support_ai_image_reviews',
  {
    tenantId: uuid('tenant_id').notNull(),
    channel: text('channel', { enum: SUPPORT_AI_IMAGE_REVIEW_CHANNELS }).notNull(),
    messageId: uuid('message_id').notNull(),
    reviewId: uuid('review_id').notNull(),
    threadId: uuid('thread_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    botInstanceId: uuid('bot_instance_id').notNull(),
    revision: text('revision').notNull(),
    controlEpoch: integer('control_epoch').notNull(),
    attachmentReferenceSha256: text('attachment_reference_sha256').notNull(),
    sha256: text('sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    configVersion: integer('config_version').notNull(),
    consentRevision: text('consent_revision').notNull(),
    provider: text('provider', { enum: SUPPORT_AI_PROVIDERS }).notNull(),
    model: text('model').notNull(),
    adminId: uuid('admin_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    previewedAt: timestamptz('previewed_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    approvedAt: timestamptz('approved_at'),
    spentAt: timestamptz('spent_at'),
    attemptId: uuid('attempt_id'),
    priceId: uuid('price_id'),
    jobId: uuid('job_id'),
    spendCount: integer('spend_count').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.channel, table.messageId] }),
    uniqueIndex('support_ai_image_reviews_challenge_idx').on(table.tenantId, table.reviewId),
    index('support_ai_image_reviews_expiry_idx').on(table.tenantId, table.expiresAt),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    check(
      'support_ai_image_reviews_channel_check',
      enumCheck('channel', SUPPORT_AI_IMAGE_REVIEW_CHANNELS),
    ),
    check('support_ai_image_reviews_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    check(
      'support_ai_image_reviews_bounds_check',
      sql`revision ~ '^[1-9][0-9]{0,18}$' AND control_epoch >= 0 AND config_version > 0
        AND attachment_reference_sha256 ~ '^[a-f0-9]{64}$' AND sha256 ~ '^[a-f0-9]{64}$'
        AND byte_size BETWEEN 1 AND 5242880 AND spend_count BETWEEN 0 AND 2
        AND char_length(consent_revision) BETWEEN 1 AND 80 AND char_length(model) BETWEEN 1 AND 128`,
    ),
    check(
      'support_ai_image_reviews_lifecycle_check',
      sql`expires_at > previewed_at
        AND (approved_at IS NULL OR (approved_at >= previewed_at AND approved_at < expires_at))
        AND (num_nonnulls(spent_at, attempt_id, price_id, job_id) = 0
          OR (num_nonnulls(spent_at, attempt_id, price_id, job_id) = 4
             AND approved_at IS NOT NULL AND spent_at >= approved_at AND spent_at < expires_at
             AND spend_count > 0))`,
    ),
  ],
).enableRLS();
