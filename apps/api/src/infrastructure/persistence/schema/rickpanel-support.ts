/**
 * Database schema — RickPanel in the support workspace. A verified remote ticket is mirrored
 * onto an ordinary NEXA ticket, so the desk, the support AI and knowledge are never forked.
 * No credential, subscription link, connection phrase or token is stored in any column here.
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
  EMERGENCY_GRANT_STATES,
  EMERGENCY_RECHARGE_MODES,
  RICKPANEL_DRAFT_STATES,
  RICKPANEL_IDENTITY_STATES,
  RICKPANEL_REMOTE_STATUSES,
  RICKPANEL_REPLY_STATES,
  SERVICE_DELIVERY_CHOICES,
  type RickpanelAttachment,
} from '@nexa/contracts';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { customers } from './customers.js';
import { panels } from './panels.js';
import { services } from './services.js';
import { tickets } from './support.js';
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

export const rickpanelSupportConfigs = pgTable(
  'rickpanel_support_configs',
  {
    tenantId: tenantColumn(),
    panelId: uuid('panel_id').notNull(),
    syncEnabled: boolean('sync_enabled').notNull().default(false),
    assistEnabled: boolean('assist_enabled').notNull().default(false),
    autoReplyEnabled: boolean('auto_reply_enabled').notNull().default(false),
    wordsEnabled: boolean('words_enabled').notNull().default(false),
    deliveryChoice: text('delivery_choice').notNull().default('LINK'),
    emergencyMode: text('emergency_mode').notNull().default('OFF'),
    /** Messages the remote desk held before this instant are history, never new requests. */
    syncFrom: timestamptz('sync_from'),
    readSideEffectAcknowledgedAt: timestamptz('read_side_effect_acknowledged_at'),
    nextSyncAt: timestamptz('next_sync_at'),
    claimedUntil: timestamptz('claimed_until'),
    lastSyncAt: timestamptz('last_sync_at'),
    failures: integer('failures').notNull().default(0),
    lastError: text('last_error'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'rickpanel_support_configs_pk',
      columns: [table.tenantId, table.panelId],
    }),
    index('rickpanel_support_configs_due_idx')
      .on(table.tenantId, table.nextSyncAt)
      .where(sql`sync_enabled`),
    foreignKey({
      columns: [table.tenantId, table.panelId],
      foreignColumns: [panels.tenantId, panels.id],
      name: 'rickpanel_support_configs_panel_fk',
    }),
    check(
      'rickpanel_support_configs_delivery_check',
      enumCheck('delivery_choice', SERVICE_DELIVERY_CHOICES),
    ),
    check(
      'rickpanel_support_configs_emergency_check',
      enumCheck('emergency_mode', EMERGENCY_RECHARGE_MODES),
    ),
    check(
      'rickpanel_support_configs_sync_check',
      sql`NOT sync_enabled OR (sync_from IS NOT NULL AND read_side_effect_acknowledged_at IS NOT NULL)`,
    ),
  ],
);

export const rickpanelTickets = pgTable(
  'rickpanel_tickets',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    panelId: uuid('panel_id').notNull(),
    remoteId: bigint('remote_id', { mode: 'number' }).notNull(),
    subject: text('subject').notNull(),
    username: text('username'),
    identity: text('identity').notNull(),
    customerId: uuid('customer_id'),
    serviceId: uuid('service_id'),
    /** A manual link records who verified it. Automatic links leave it null. */
    linkedByAdminId: uuid('linked_by_admin_id'),
    ticketId: uuid('ticket_id'),
    status: text('status').notNull(),
    /** NEXA's own unread state. Reading a remote ticket marks the remote copy read. */
    unread: boolean('unread').notNull().default(false),
    lastSender: text('last_sender'),
    remoteUpdatedAt: timestamptz('remote_updated_at').notNull(),
    syncedUpdatedAt: timestamptz('synced_updated_at'),
    /** A person answered or took this over. Kept here because no NEXA ticket may exist yet. */
    personSince: timestamptz('person_since'),
    syncError: text('sync_error'),
    missingSince: timestamptz('missing_since'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    unique('rickpanel_tickets_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('rickpanel_tickets_remote_key').on(table.tenantId, table.panelId, table.remoteId),
    uniqueIndex('rickpanel_tickets_ticket_key')
      .on(table.tenantId, table.ticketId)
      .where(sql`ticket_id IS NOT NULL`),
    index('rickpanel_tickets_inbox_idx').on(table.tenantId, table.remoteUpdatedAt, table.id),
    foreignKey({
      columns: [table.tenantId, table.panelId],
      foreignColumns: [panels.tenantId, panels.id],
      name: 'rickpanel_tickets_panel_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'rickpanel_tickets_customer_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.serviceId],
      foreignColumns: [services.tenantId, services.id],
      name: 'rickpanel_tickets_service_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: 'rickpanel_tickets_ticket_fk',
    }),
    check('rickpanel_tickets_identity_check', enumCheck('identity', RICKPANEL_IDENTITY_STATES)),
    check('rickpanel_tickets_status_check', enumCheck('status', RICKPANEL_REMOTE_STATUSES)),
    /** Only a verified owner may be linked to a NEXA ticket. */
    check(
      'rickpanel_tickets_link_check',
      sql`ticket_id IS NULL OR (customer_id IS NOT NULL AND service_id IS NOT NULL)`,
    ),
  ],
);

export const rickpanelTicketMessages = pgTable(
  'rickpanel_ticket_messages',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    rickpanelTicketId: uuid('rickpanel_ticket_id').notNull(),
    /** Null while a local reply has not been confirmed by the panel. */
    remoteId: bigint('remote_id', { mode: 'number' }),
    sender: text('sender').notNull(),
    body: text('body').notNull(),
    attachments: jsonb('attachments').$type<readonly RickpanelAttachment[]>().notNull().default([]),
    ticketMessageId: uuid('ticket_message_id'),
    /** Delivery of a reply NEXA wrote. Null for a message read from the panel. */
    state: text('state'),
    createdByAdminId: uuid('created_by_admin_id'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at'),
    claimedUntil: timestamptz('claimed_until'),
    failureCode: text('failure_code'),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    uniqueIndex('rickpanel_ticket_messages_remote_key')
      .on(table.tenantId, table.rickpanelTicketId, table.remoteId)
      .where(sql`remote_id IS NOT NULL`),
    uniqueIndex('rickpanel_ticket_messages_idempotency_key')
      .on(table.tenantId, table.idempotencyKey)
      .where(sql`idempotency_key IS NOT NULL`),
    index('rickpanel_ticket_messages_notice_idx')
      .on(table.tenantId, table.ticketMessageId)
      .where(sql`ticket_message_id IS NOT NULL`),
    index('rickpanel_ticket_messages_thread_idx').on(
      table.tenantId,
      table.rickpanelTicketId,
      table.createdAt,
      table.id,
    ),
    index('rickpanel_ticket_messages_due_idx')
      .on(table.tenantId, table.nextAttemptAt)
      .where(sql`state IN ('PENDING','SENDING')`),
    foreignKey({
      columns: [table.tenantId, table.rickpanelTicketId],
      foreignColumns: [rickpanelTickets.tenantId, rickpanelTickets.id],
      name: 'rickpanel_ticket_messages_ticket_fk',
    }),
    check(
      'rickpanel_ticket_messages_sender_check',
      sql`sender IN ('CUSTOMER','STAFF','ASSISTANT')`,
    ),
    check(
      'rickpanel_ticket_messages_state_check',
      sql`state IS NULL OR ${enumCheck('state', RICKPANEL_REPLY_STATES)}`,
    ),
    check('rickpanel_ticket_messages_body_check', sql`length(body) <= 4000`),
  ],
);

/**
 * One entitlement, spent at most once across every channel. The key names the service and the
 * period the panel's own counters describe, so a renewal the panel confirms opens a new one.
 */
export const emergencyGrants = pgTable(
  'emergency_grants',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantColumn(),
    serviceId: uuid('service_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    panelId: uuid('panel_id').notNull(),
    entitlementKey: text('entitlement_key').notNull(),
    state: text('state').notNull(),
    resultCode: text('result_code'),
    actorKind: text('actor_kind').notNull(),
    actorAdminId: uuid('actor_admin_id'),
    channel: text('channel').notNull(),
    threadId: uuid('thread_id'),
    requestedAt: timestamptz('requested_at').notNull(),
    settledAt: timestamptz('settled_at'),
    /** When the customer was told. A confirmed grant nobody heard of is said on the next turn. */
    toldAt: timestamptz('told_at'),
  },
  (table) => [
    isolated(),
    uniqueIndex('emergency_grants_entitlement_key').on(
      table.tenantId,
      table.serviceId,
      table.entitlementKey,
    ),
    foreignKey({
      columns: [table.tenantId, table.serviceId],
      foreignColumns: [services.tenantId, services.id],
      name: 'emergency_grants_service_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'emergency_grants_customer_fk',
    }),
    check('emergency_grants_state_check', enumCheck('state', EMERGENCY_GRANT_STATES)),
    check('emergency_grants_actor_check', sql`actor_kind IN ('ADMIN','SYSTEM')`),
  ],
);

/** One open AI draft per remote ticket. A person reads, edits and sends it; nothing else does. */
export const rickpanelTicketDrafts = pgTable(
  'rickpanel_ticket_drafts',
  {
    tenantId: tenantColumn(),
    rickpanelTicketId: uuid('rickpanel_ticket_id').notNull(),
    state: text('state').notNull(),
    body: text('body'),
    /** The newest message the draft answers. A later one makes the draft out of date. */
    sourceMessageId: uuid('source_message_id').notNull(),
    requestedByAdminId: uuid('requested_by_admin_id').notNull(),
    failureCode: text('failure_code'),
    claimedUntil: timestamptz('claimed_until'),
    requestedAt: timestamptz('requested_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    isolated(),
    primaryKey({
      name: 'rickpanel_ticket_drafts_pk',
      columns: [table.tenantId, table.rickpanelTicketId],
    }),
    index('rickpanel_ticket_drafts_due_idx')
      .on(table.tenantId, table.requestedAt)
      .where(sql`state = 'QUEUED'`),
    foreignKey({
      columns: [table.tenantId, table.rickpanelTicketId],
      foreignColumns: [rickpanelTickets.tenantId, rickpanelTickets.id],
      name: 'rickpanel_ticket_drafts_ticket_fk',
    }),
    check('rickpanel_ticket_drafts_state_check', enumCheck('state', RICKPANEL_DRAFT_STATES)),
  ],
);
