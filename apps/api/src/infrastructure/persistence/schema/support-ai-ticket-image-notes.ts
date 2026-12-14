import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { timestamptz } from './_shared.js';
import { ticketMessages } from './support.js';

/** Short-lived screened text from a reviewed native Ticket photo. */
export const supportAiTicketImageNotes = pgTable(
  'support_ai_ticket_image_notes',
  {
    tenantId: uuid('tenant_id').notNull(),
    messageId: uuid('message_id').notNull(),
    revision: text('revision').notNull(),
    controlEpoch: integer('control_epoch').notNull(),
    attachmentReferenceSha256: text('attachment_reference_sha256').notNull(),
    note: text('note').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.messageId] }),
    foreignKey({
      name: 'support_ai_ticket_image_notes_message_fk',
      columns: [table.tenantId, table.messageId],
      foreignColumns: [ticketMessages.tenantId, ticketMessages.id],
    }).onDelete('cascade'),
    index('support_ai_ticket_image_notes_expiry_idx').on(table.tenantId, table.createdAt),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    check('support_ai_ticket_image_notes_revision_check', sql`revision ~ '^[1-9][0-9]{0,18}$'`),
    check('support_ai_ticket_image_notes_epoch_check', sql`control_epoch >= 0`),
    check(
      'support_ai_ticket_image_notes_digest_check',
      sql`attachment_reference_sha256 ~ '^[a-f0-9]{64}$'`,
    ),
    check('support_ai_ticket_image_notes_text_check', sql`char_length(note) BETWEEN 1 AND 300`),
  ],
).enableRLS();
