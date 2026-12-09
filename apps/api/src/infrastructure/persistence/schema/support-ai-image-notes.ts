import { SUPPORT_AI_PROVIDERS } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { businessMessages } from './business-chats.js';

/** Ephemeral screened descriptions, bound to a locally stored photo version. */
export const supportAiImageNotes = pgTable(
  'support_ai_image_notes',
  {
    tenantId: uuid('tenant_id').notNull(),
    messageId: uuid('message_id').notNull(),
    contentVersion: integer('content_version').notNull(),
    /** Unknown on historical notes. Reuse requires an exact observed epoch. */
    controlEpoch: integer('control_epoch'),
    note: text('note').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.messageId] }),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [businessMessages.tenantId, businessMessages.id],
    }).onDelete('cascade'),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    check('support_ai_image_notes_version_check', sql`content_version >= 1`),
    check('support_ai_image_notes_epoch_check', sql`control_epoch IS NULL OR control_epoch >= 0`),
    check('support_ai_image_notes_text_check', sql`char_length(note) BETWEEN 1 AND 300`),
    check('support_ai_image_notes_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    check('support_ai_image_notes_model_check', sql`char_length(model) BETWEEN 1 AND 64`),
  ],
).enableRLS();

/** Ingress provenance and bounded transfer count. Never copied by portable tenant archives. */
export const supportAiImageAttempts = pgTable(
  'support_ai_image_attempts',
  {
    tenantId: uuid('tenant_id').notNull(),
    messageId: uuid('message_id').notNull(),
    controlEpoch: integer('control_epoch').notNull(),
    attempts: integer('attempts').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.messageId] }),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [businessMessages.tenantId, businessMessages.id],
    }).onDelete('cascade'),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    check('support_ai_image_attempts_epoch_check', sql`control_epoch >= 0`),
    check('support_ai_image_attempts_count_check', sql`attempts BETWEEN 0 AND 2`),
  ],
).enableRLS();
