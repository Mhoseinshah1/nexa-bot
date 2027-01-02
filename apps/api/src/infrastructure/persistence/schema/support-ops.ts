/**
 * Database schema — conversational support operations: instructions, aliases, private
 * administrator sessions, reviewed proposals, incident reminders, affected customers and
 * approved follow-up. Every table is tenant-first and isolated by row-level security.
 */
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import {
  INCIDENT_CUSTOMER_SOURCES,
  INCIDENT_CUSTOMER_STATES,
  INCIDENT_FOLLOWUP_EXCLUSIONS,
  INCIDENT_FOLLOWUP_RECIPIENT_STATES,
  INCIDENT_FOLLOWUP_STATES,
  SUPPORT_ADMIN_CHANNELS,
  SUPPORT_ALIAS_STATES,
  SUPPORT_INSTRUCTION_KINDS,
  SUPPORT_INSTRUCTION_LIFETIMES,
  SUPPORT_INSTRUCTION_STATES,
  SUPPORT_INTERPRETATION_STATES,
  SUPPORT_PROPOSAL_STATES,
  SUPPORT_THREAD_CHANNELS,
  type SupportInstructionScope,
  type SupportTarget,
} from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, nullableEnumCheck, timestamptz } from './_shared.js';
import { admins } from './identity.js';
import { customers } from './customers.js';
import { incidents } from './ops.js';
import { tenants } from './tenancy.js';

const isolated = () =>
  pgPolicy(TENANT_POLICY, {
    using: sql.raw(TENANT_POLICY_PREDICATE),
    withCheck: sql.raw(TENANT_POLICY_PREDICATE),
  });
const tenantColumn = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);

/** How support behaves. Never a fact about an outage and never a customer's own history. */
export const supportInstructions = pgTable(
  'support_instructions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    kind: text('kind').notNull(),
    /** What customers read (SAY), the question (ASK_FIRST), or the rule in plain words. */
    body: text('body').notNull(),
    /** Normalised names a hard rule is enforced on, aliases included. */
    terms: text('terms')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    scope: jsonb('scope').$type<SupportInstructionScope>().notNull(),
    scopeLabel: text('scope_label').notNull().default(''),
    lifetime: text('lifetime').notNull(),
    incidentId: uuid('incident_id'),
    expiresAt: timestamptz('expires_at'),
    state: text('state').notNull().default('ACTIVE'),
    replacedById: uuid('replaced_by_id'),
    version: integer('version').notNull().default(1),
    createdByAdminId: uuid('created_by_admin_id').notNull(),
    endedByAdminId: uuid('ended_by_admin_id'),
    createdAt: timestamptz('created_at').notNull(),
    endedAt: timestamptz('ended_at'),
  },
  (table) => [
    isolated(),
    unique('support_instructions_tenant_id_key').on(table.tenantId, table.id),
    index('support_instructions_active_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`state = 'ACTIVE'`),
    index('support_instructions_incident_idx')
      .on(table.tenantId, table.incidentId)
      .where(sql`incident_id IS NOT NULL`),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: 'support_instructions_incident_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.createdByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_instructions_author_fk',
    }),
    check('support_instructions_kind_check', enumCheck('kind', SUPPORT_INSTRUCTION_KINDS)),
    check(
      'support_instructions_lifetime_check',
      enumCheck('lifetime', SUPPORT_INSTRUCTION_LIFETIMES),
    ),
    check('support_instructions_state_check', enumCheck('state', SUPPORT_INSTRUCTION_STATES)),
    check('support_instructions_body_check', sql`length(btrim(body)) BETWEEN 1 AND 400`),
    /** A temporary rule names its end. Only PERMANENT has none, so nothing drifts into it. */
    check(
      'support_instructions_end_check',
      sql`CASE lifetime WHEN 'INCIDENT' THEN incident_id IS NOT NULL
            WHEN 'UNTIL' THEN expires_at IS NOT NULL ELSE expires_at IS NULL END`,
    ),
    check('support_instructions_ended_check', sql`(state = 'ACTIVE') = (ended_at IS NULL)`),
  ],
);

export const supportTargetAliases = pgTable(
  'support_target_aliases',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    name: text('name').notNull(),
    normalized: text('normalized').notNull(),
    targets: jsonb('targets').$type<readonly SupportTarget[]>().notNull(),
    state: text('state').notNull().default('ACTIVE'),
    version: integer('version').notNull().default(1),
    createdByAdminId: uuid('created_by_admin_id').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    uniqueIndex('support_target_aliases_name_key')
      .on(table.tenantId, table.normalized)
      .where(sql`state = 'ACTIVE'`),
    check('support_target_aliases_state_check', enumCheck('state', SUPPORT_ALIAS_STATES)),
    check('support_target_aliases_name_check', sql`length(btrim(name)) BETWEEN 2 AND 60`),
  ],
);

/** One private session per store, administrator and channel. */
export const supportAdminSessions = pgTable(
  'support_admin_sessions',
  {
    tenantId: tenantColumn(),
    adminId: uuid('admin_id').notNull(),
    channel: text('channel').notNull(),
    /** Telegram's private assistant mode: ordinary messages belong to the assistant. */
    modeActive: boolean('mode_active').notNull().default(false),
    subjects: jsonb('subjects').notNull().default([]),
    startedAt: timestamptz('started_at').notNull(),
    lastActivityAt: timestamptz('last_activity_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'support_admin_sessions_pk',
      columns: [table.tenantId, table.adminId, table.channel],
    }),
    foreignKey({
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_admin_sessions_admin_fk',
    }),
    check('support_admin_sessions_channel_check', enumCheck('channel', SUPPORT_ADMIN_CHANNELS)),
  ],
);

/** Transient private chat text. Purged after 30 days; never shown to another administrator. */
export const supportAdminTurns = pgTable(
  'support_admin_turns',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    adminId: uuid('admin_id').notNull(),
    channel: text('channel').notNull(),
    role: text('role').notNull(),
    body: text('body').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    isolated(),
    index('support_admin_turns_session_idx').on(
      table.tenantId,
      table.adminId,
      table.channel,
      table.createdAt,
      table.id,
    ),
    index('support_admin_turns_retention_idx').on(table.tenantId, table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_admin_turns_admin_fk',
    }),
    check('support_admin_turns_channel_check', enumCheck('channel', SUPPORT_ADMIN_CHANNELS)),
    check('support_admin_turns_role_check', sql`role IN ('ADMIN','ASSISTANT')`),
    check('support_admin_turns_body_check', sql`length(body) BETWEEN 1 AND 6000`),
  ],
);

/** An interpretation waiting for the assistant process. The text is filtered before it is stored. */
export const supportAdminInterpretations = pgTable(
  'support_admin_interpretations',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    adminId: uuid('admin_id').notNull(),
    channel: text('channel').notNull(),
    body: text('body').notNull(),
    state: text('state').notNull().default('QUEUED'),
    reply: jsonb('reply'),
    /** The Telegram private chat and message to edit once the answer is ready. */
    botInstanceId: uuid('bot_instance_id'),
    chatId: text('chat_id'),
    messageId: bigint('message_id', { mode: 'number' }),
    attempts: integer('attempts').notNull().default(0),
    /** Read only to compare with the fixed rules. It is never answered and never acted on. */
    shadow: boolean('shadow').notNull().default(false),
    costMicros: bigint('cost_micros', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    reservedMicros: bigint('reserved_micros', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    claimedUntil: timestamptz('claimed_until'),
    createdAt: timestamptz('created_at').notNull(),
    finishedAt: timestamptz('finished_at'),
  },
  (table) => [
    isolated(),
    index('support_admin_interpretations_due_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`state IN ('QUEUED','RUNNING')`),
    index('support_admin_interpretations_cost_idx').on(table.tenantId, table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_admin_interpretations_admin_fk',
    }),
    check(
      'support_admin_interpretations_state_check',
      enumCheck('state', SUPPORT_INTERPRETATION_STATES),
    ),
    check(
      'support_admin_interpretations_channel_check',
      enumCheck('channel', SUPPORT_ADMIN_CHANNELS),
    ),
  ],
);

/** What one administrator was shown, and may confirm once within five minutes. */
export const supportProposals = pgTable(
  'support_proposals',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    adminId: uuid('admin_id').notNull(),
    channel: text('channel').notNull(),
    operations: jsonb('operations').notNull(),
    payloadHash: text('payload_hash').notNull(),
    summary: text('summary').notNull(),
    state: text('state').notNull().default('PENDING'),
    result: jsonb('result'),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    decidedAt: timestamptz('decided_at'),
  },
  (table) => [
    isolated(),
    index('support_proposals_pending_idx')
      .on(table.tenantId, table.adminId, table.expiresAt)
      .where(sql`state = 'PENDING'`),
    foreignKey({
      columns: [table.tenantId, table.adminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_proposals_admin_fk',
    }),
    check('support_proposals_state_check', enumCheck('state', SUPPORT_PROPOSAL_STATES)),
    check('support_proposals_channel_check', enumCheck('channel', SUPPORT_ADMIN_CHANNELS)),
  ],
);

/**
 * The next reminder of one open incident. Kept beside the incident and never on it: an older
 * record without a deadline is judged by `incidents.updated_at`, which a reminder must not move.
 */
export const incidentReviewReminders = pgTable(
  'incident_review_reminders',
  {
    tenantId: tenantColumn(),
    incidentId: uuid('incident_id').notNull(),
    /** The deadline these reminders belong to. A new deadline starts again. */
    deadlineAt: timestamptz('deadline_at').notNull(),
    nextAt: timestamptz('next_at').notNull(),
    lastNotifiedFor: timestamptz('last_notified_for'),
    notifiedCount: integer('notified_count').notNull().default(0),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'incident_review_reminders_pk',
      columns: [table.tenantId, table.incidentId],
    }),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: 'incident_review_reminders_incident_fk',
    }),
  ],
);

/** One customer of one incident. Delivery is read from the message it names, never copied. */
export const incidentCustomers = pgTable(
  'incident_customers',
  {
    tenantId: tenantColumn(),
    incidentId: uuid('incident_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    channel: text('channel').notNull(),
    threadId: uuid('thread_id').notNull(),
    source: text('source').notNull(),
    state: text('state').notNull(),
    incidentVersion: integer('incident_version').notNull(),
    /** The Business lane row or the ticket message that carried the notice. */
    outboundId: uuid('outbound_id'),
    ticketMessageId: uuid('ticket_message_id'),
    linkedByAdminId: uuid('linked_by_admin_id'),
    /** The overdue intake for this conversation was queued and its one notice written. */
    intakeAt: timestamptz('intake_at'),
    recoveredAt: timestamptz('recovered_at'),
    /** Legacy marker. New answers are tracked through incidentRecoveryNotices. */
    recoveryToldAt: timestamptz('recovery_told_at'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'incident_customers_pk',
      columns: [table.tenantId, table.incidentId, table.customerId],
    }),
    index('incident_customers_thread_idx').on(table.tenantId, table.channel, table.threadId),
    index('incident_customers_outbound_idx')
      .on(table.tenantId, table.outboundId)
      .where(sql`outbound_id IS NOT NULL`),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: 'incident_customers_incident_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'incident_customers_customer_fk',
    }),
    check('incident_customers_channel_check', enumCheck('channel', SUPPORT_THREAD_CHANNELS)),
    check('incident_customers_source_check', enumCheck('source', INCIDENT_CUSTOMER_SOURCES)),
    check('incident_customers_state_check', enumCheck('state', INCIDENT_CUSTOMER_STATES)),
  ],
);

/**
 * A customer may ask again on a different channel. Each recovery answer has a distinct
 * delivery receipt. Retain the original notice and all prior recovery references.
 */
export const incidentRecoveryNotices = pgTable(
  'incident_recovery_notices',
  {
    tenantId: tenantColumn(),
    incidentId: uuid('incident_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    channel: text('channel').notNull(),
    /** Business outbound id, or ticket message id for both Telegram and RickPanel. */
    messageId: uuid('message_id').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'incident_recovery_notices_pk',
      columns: [table.tenantId, table.incidentId, table.customerId, table.channel, table.messageId],
    }),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: 'incident_recovery_notices_incident_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'incident_recovery_notices_customer_fk',
    }),
    check('incident_recovery_notices_channel_check', enumCheck('channel', SUPPORT_THREAD_CHANNELS)),
  ],
);

export const incidentFollowups = pgTable(
  'incident_followups',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    incidentId: uuid('incident_id').notNull(),
    incidentVersion: integer('incident_version').notNull(),
    round: integer('round').notNull(),
    body: text('body').notNull(),
    bodyHash: text('body_hash').notNull(),
    excluded: jsonb('excluded').notNull().default({}),
    recipientCount: integer('recipient_count').notNull(),
    state: text('state').notNull(),
    stopReason: text('stop_reason'),
    createdByAdminId: uuid('created_by_admin_id').notNull(),
    approvedByAdminId: uuid('approved_by_admin_id'),
    approvedSurface: text('approved_surface'),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    approvedAt: timestamptz('approved_at'),
    startBy: timestamptz('start_by'),
    finishedAt: timestamptz('finished_at'),
  },
  (table) => [
    isolated(),
    unique('incident_followups_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('incident_followups_running_key')
      .on(table.tenantId, table.incidentId)
      .where(sql`state = 'RUNNING'`),
    index('incident_followups_incident_idx').on(table.tenantId, table.incidentId, table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: 'incident_followups_incident_fk',
    }),
    check('incident_followups_state_check', enumCheck('state', INCIDENT_FOLLOWUP_STATES)),
    check('incident_followups_body_check', sql`length(body) BETWEEN 1 AND 900`),
    check(
      'incident_followups_approval_check',
      sql`state NOT IN ('RUNNING','COMPLETED') OR (approved_by_admin_id IS NOT NULL AND start_by IS NOT NULL)`,
    ),
  ],
);

/** Frozen at approval. A recipient is only ever removed, never added, swapped or rerouted. */
export const incidentFollowupRecipients = pgTable(
  'incident_followup_recipients',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    followupId: uuid('followup_id').notNull(),
    incidentId: uuid('incident_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    round: integer('round').notNull(),
    channel: text('channel').notNull(),
    threadId: uuid('thread_id').notNull(),
    /** The newest inbound message when the list was approved. */
    newestInboundId: uuid('newest_inbound_id'),
    state: text('state').notNull().default('FROZEN'),
    reason: text('reason'),
    outboundId: uuid('outbound_id'),
    ticketMessageId: uuid('ticket_message_id'),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    uniqueIndex('incident_followup_recipients_once_key').on(
      table.tenantId,
      table.followupId,
      table.customerId,
    ),
    /** One delivery per store, incident, customer and round, whatever preview it came from. */
    uniqueIndex('incident_followup_recipients_round_key')
      .on(table.tenantId, table.incidentId, table.customerId, table.round)
      .where(sql`state IN ('QUEUED','SENT','UNKNOWN')`),
    index('incident_followup_recipients_due_idx')
      .on(table.tenantId, table.followupId, table.id)
      .where(sql`state IN ('FROZEN','QUEUED')`),
    foreignKey({
      columns: [table.tenantId, table.followupId],
      foreignColumns: [incidentFollowups.tenantId, incidentFollowups.id],
      name: 'incident_followup_recipients_batch_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'incident_followup_recipients_customer_fk',
    }),
    check(
      'incident_followup_recipients_state_check',
      enumCheck('state', INCIDENT_FOLLOWUP_RECIPIENT_STATES),
    ),
    check(
      'incident_followup_recipients_reason_check',
      nullableEnumCheck('reason', INCIDENT_FOLLOWUP_EXCLUSIONS),
    ),
    check(
      'incident_followup_recipients_channel_check',
      enumCheck('channel', SUPPORT_THREAD_CHANNELS),
    ),
  ],
);

export const supportContactPreferences = pgTable(
  'support_contact_preferences',
  {
    tenantId: tenantColumn(),
    customerId: uuid('customer_id').notNull(),
    followupOptedOutAt: timestamptz('followup_opted_out_at'),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'support_contact_preferences_pk',
      columns: [table.tenantId, table.customerId],
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'support_contact_preferences_customer_fk',
    }),
  ],
);
