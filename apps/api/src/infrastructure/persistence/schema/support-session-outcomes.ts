import { SUPPORT_TICKET_OUTCOME_CLASSES } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { TENANT_POLICY, TENANT_POLICY_PREDICATE } from '../row-level-security.js';
import { enumCheck, timestamptz } from './_shared.js';
import { tenants } from './tenancy.js';

/** Rebuildable analytics evidence. No transcript, customer ids or provider payloads. */
export const supportSessionOutcomes = pgTable(
  'support_session_outcomes',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: ['BUSINESS', 'TICKET'] }).notNull(),
    sessionKey: text('session_key').notNull(),
    openedAt: timestamptz('opened_at').notNull(),
    endedAt: timestamptz('ended_at'),
    outcome: text('outcome', { enum: SUPPORT_TICKET_OUTCOME_CLASSES }).notNull(),
    aiInvolved: boolean('ai_involved').notNull(),
    humanInvolved: boolean('human_involved').notNull(),
    recordedCalls: integer('recorded_calls').notNull(),
    pricedCalls: integer('priced_calls').notNull(),
    pricedCostMicros: bigint('priced_cost_micros', { mode: 'bigint' }).notNull(),
    reopenedFrom: text('reopened_from'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.channel, t.sessionKey] }),
    index('support_session_outcomes_opened_idx').on(t.tenantId, t.openedAt),
    check('support_session_outcomes_channel_check', enumCheck('channel', ['BUSINESS', 'TICKET'])),
    check(
      'support_session_outcomes_outcome_check',
      enumCheck('outcome', SUPPORT_TICKET_OUTCOME_CLASSES),
    ),
    check(
      'support_session_outcomes_window_check',
      sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.openedAt}`,
    ),
    check(
      'support_session_outcomes_cost_check',
      sql`${t.pricedCostMicros} >= 0 AND ${t.pricedCalls} >= 0 AND ${t.recordedCalls} >= ${t.pricedCalls}`,
    ),
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
  ],
).enableRLS();

/** One committed nightly pass per tenant; the checkpoint is written with its outcomes. */
export const supportSessionOutcomeWatermarks = pgTable(
  'support_session_outcome_watermarks',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    calendarDay: date('calendar_day').notNull(),
    observedAt: timestamptz('observed_at').notNull(),
    windowStart: timestamptz('window_start').notNull(),
  },
  () => [
    pgPolicy(TENANT_POLICY, {
      using: sql.raw(TENANT_POLICY_PREDICATE),
      withCheck: sql.raw(TENANT_POLICY_PREDICATE),
    }),
  ],
).enableRLS();
