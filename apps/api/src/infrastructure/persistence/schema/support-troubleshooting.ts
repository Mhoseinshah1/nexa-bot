import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  SupportTroubleshootingEvidence,
  SupportTroubleshootingFailedStepSource,
} from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { timestamptz } from './_shared.js';
import { businessConversations } from './business-chats.js';
import { customers } from './customers.js';
import { tickets } from './support.js';

/** Local support evidence. No transcript, provider capability, raw customer input or media. */
export const supportTroubleshootingEpisodes = pgTable(
  'support_troubleshooting_episodes',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    conversationId: uuid('conversation_id'),
    ticketId: uuid('ticket_id'),
    controlEpoch: integer('control_epoch').notNull(),
    version: integer('version').notNull().default(1),
    // Ownership can change without waiting for this episode to close. Every selection and use
    // reads the current tenant/customer service binding; an old reference never grants access.
    selectedServiceId: uuid('selected_service_id'),
    evidence: jsonb('evidence').$type<SupportTroubleshootingEvidence>().notNull().default({}),
    failedStepSource: jsonb('failed_step_source').$type<SupportTroubleshootingFailedStepSource>(),
    offeredServiceIds: uuid('offered_service_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    selectionHash: text('selection_hash'),
    selectionExpiresAt: timestamptz('selection_expires_at'),
    openedAt: timestamptz('opened_at').notNull(),
    lastActivityAt: timestamptz('last_activity_at').notNull(),
    closedAt: timestamptz('closed_at'),
  },
  (table) => [
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
    uniqueIndex('support_troubleshooting_episodes_business_open_idx')
      .on(table.tenantId, table.conversationId, table.controlEpoch)
      .where(sql`conversation_id IS NOT NULL AND closed_at IS NULL`),
    uniqueIndex('support_troubleshooting_episodes_ticket_open_idx')
      .on(table.tenantId, table.ticketId, table.controlEpoch)
      .where(sql`ticket_id IS NOT NULL AND closed_at IS NULL`),
    index('support_troubleshooting_episodes_retention_idx').on(
      table.tenantId,
      table.lastActivityAt,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.conversationId],
      foreignColumns: [businessConversations.tenantId, businessConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
    }).onDelete('cascade'),
    check(
      'support_troubleshooting_episodes_scope_check',
      sql`num_nonnulls(conversation_id, ticket_id) = 1 AND control_epoch >= 0 AND version >= 1`,
    ),
    check(
      'support_troubleshooting_episodes_evidence_check',
      sql`jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 8192`,
    ),
    check(
      'support_troubleshooting_episodes_selection_check',
      sql`(selection_hash IS NULL AND selection_expires_at IS NULL AND cardinality(offered_service_ids) = 0)
        OR (selection_hash IS NOT NULL AND selection_hash ~ '^[a-f0-9]{64}$'
          AND selection_expires_at IS NOT NULL AND cardinality(offered_service_ids) BETWEEN 1 AND 5
          AND array_position(offered_service_ids, NULL) IS NULL AND closed_at IS NULL)`,
    ),
    check(
      'support_troubleshooting_episodes_clock_check',
      sql`last_activity_at >= opened_at AND (closed_at IS NULL OR closed_at >= opened_at)`,
    ),
  ],
).enableRLS();
