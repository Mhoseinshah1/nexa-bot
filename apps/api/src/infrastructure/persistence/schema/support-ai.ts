/**
 * Database schema — support AI: configs, provider credentials, runs, jobs, holds.
 *
 * One part of `../schema.ts`, which re-exports every part; import from there.
 */
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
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
  BUSINESS_HANDOFF_REASONS,
  BUSINESS_HANDOFF_KINDS,
  SUPPORT_AI_HANDOFF_QUALITY_LABELS,
  SUPPORT_AI_MODES,
  SUPPORT_AI_FAILURE_CLASSES,
  SUPPORT_AI_OPERATIONS,
  SUPPORT_AI_CACHE_ACCOUNTING,
  SUPPORT_AI_BUDGET_CADENCES,
  SUPPORT_AI_BUDGET_HANDOFF_REASONS,
  SUPPORT_AI_BUDGET_RESERVATION_STATES,
  SUPPORT_AI_USAGE_CHANNELS,
  SUPPORT_AI_USAGE_ROUTES,
  SUPPORT_AI_USAGE_SOURCES,
  SUPPORT_AI_OUTCOMES,
  SUPPORT_AI_PROVIDERS,
  SUPPORT_AI_CONFIDENCES,
  SUPPORT_AI_DECISIONS,
  SUPPORT_AI_JOB_KINDS,
  SUPPORT_AI_JOB_STATES,
  SUPPORT_AI_IMAGE_OUTCOMES,
  SUPPORT_AI_IMAGE_SKIP_REASONS,
  SUPPORT_AI_TICKET_ACTIONS,
  SUPPORT_AI_TOPICS,
  SUPPORT_AI_SAFE_TOPICS,
  SUPPORT_AI_AUTO_MIN_CONFIDENCES,
  SUPPORT_AI_AUTO_OUTCOMES,
  SUPPORT_AI_ACTION_KINDS,
  SUPPORT_AI_TICKET_JOB_STATES,
  SUPPORT_AI_TICKET_HOLD_STATES,
} from '@nexa/contracts';
import { enumCheck, enumSubsetCheck, nullableEnumCheck, timestamptz } from './_shared.js';
import { tenants } from './tenancy.js';
import { admins } from './identity.js';
import { ticketMessages, tickets } from './support.js';
import { businessConversations, businessMessages } from './business-chats.js';

/**
 * TB4 — a tenant's support-AI configuration (ADR-0034 §8). One row per tenant, created on the
 * first save; a tenant with no row is `SUPPORT_AI_DEFAULT_CONFIG` — mode `OFF`. No migration
 * inserts a row, and none ever sets `AUTO_REPLY_SAFE` (program §49).
 *
 * Optimistic per-row versioning (ADR-0021). Every bound the input schema applies is also a
 * CHECK, so a writer that forgets the schema is still refused.
 */
export const supportAiConfigs = pgTable(
  'support_ai_configs',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    mode: text('mode').notNull().default('OFF'),
    primaryProvider: text('primary_provider'),
    primaryModel: text('primary_model'),
    /** Ordered `[{provider, model}]`, at most two, each a different provider. */
    fallbacks: jsonb('fallbacks')
      .notNull()
      .default(sql`'[]'::jsonb`),
    visionEnabled: boolean('vision_enabled').notNull().default(false),
    timeoutMs: integer('timeout_ms').notNull(),
    maxOutputChars: integer('max_output_chars').notNull(),
    /**
     * RETIRED by roadmap A1 (0236): no longer read or written by this release; its value is the
     * old per-epoch limit. Kept (with a default so the new writer may omit it) because a column is
     * dropped only in the release after the one that stopped writing it.
     */
    maxConsecutiveReplies: integer('max_consecutive_replies').notNull().default(4),
    /**
     * Roadmap A1 (0236): automatic replies per session, and per conversation per hour. Added with
     * the contract defaults, so every existing tenant reads 20 and 30.
     */
    sessionReplyBudget: integer('session_reply_budget').notNull().default(20),
    maxAutoRepliesPerHour: integer('max_auto_replies_per_hour').notNull().default(30),
    /**
     * Hotfix (2026-10-06): sent automatic clarifying questions in a row before a handoff.
     * Added by 0218 with the contract default, so an existing tenant keeps a working limit.
     * Roadmap A2 (0236): the column default is 3; stored values are left as they are.
     */
    maxConsecutiveClarifyingQuestions: integer('max_consecutive_clarifying_questions')
      .notNull()
      .default(3),
    cooldownSeconds: integer('cooldown_seconds').notNull(),
    settleDelaySeconds: integer('settle_delay_seconds').notNull().default(6),
    toneInstructions: text('tone_instructions').notNull().default(''),
    /** TB7: the safe topics an automatic reply may answer. EMPTY by default: none. */
    autoTopics: text('auto_topics')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    autoMinConfidence: text('auto_min_confidence').notNull().default('HIGH'),
    updatedByAdminId: uuid('updated_by_admin_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.updatedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_ai_configs_admin_fk',
    }),
    check('support_ai_configs_mode_check', enumCheck('mode', SUPPORT_AI_MODES)),
    check(
      'support_ai_configs_primary_provider_check',
      enumCheck('primary_provider', SUPPORT_AI_PROVIDERS),
    ),
    check(
      'support_ai_configs_primary_shape_check',
      sql`(primary_provider IS NULL) = (primary_model IS NULL)`,
    ),
    // A mode that does AI work names a provider.
    check(
      'support_ai_configs_mode_provider_check',
      sql`mode = 'OFF' OR primary_provider IS NOT NULL`,
    ),
    check(
      'support_ai_configs_fallbacks_check',
      sql`jsonb_typeof(fallbacks) = 'array' AND jsonb_array_length(fallbacks) <= 2`,
    ),
    check('support_ai_configs_timeout_check', sql`timeout_ms BETWEEN 5000 AND 120000`),
    check('support_ai_configs_output_check', sql`max_output_chars BETWEEN 200 AND 4000`),
    check('support_ai_configs_replies_check', sql`max_consecutive_replies BETWEEN 1 AND 20`),
    check('support_ai_configs_session_budget_check', sql`session_reply_budget BETWEEN 5 AND 40`),
    check(
      'support_ai_configs_hourly_limit_check',
      sql`max_auto_replies_per_hour BETWEEN 10 AND 60`,
    ),
    check(
      'support_ai_configs_clarifying_check',
      sql`max_consecutive_clarifying_questions BETWEEN 1 AND 10`,
    ),
    check('support_ai_configs_cooldown_check', sql`cooldown_seconds BETWEEN 0 AND 3600`),
    check('support_ai_configs_settle_check', sql`settle_delay_seconds BETWEEN 3 AND 30`),
    check('support_ai_configs_tone_check', sql`length(tone_instructions) <= 2000`),
    check(
      'support_ai_configs_auto_topics_check',
      sql`cardinality(auto_topics) = 0 OR (${enumSubsetCheck('auto_topics', SUPPORT_AI_SAFE_TOPICS)})`,
    ),
    check(
      'support_ai_configs_auto_confidence_check',
      enumCheck('auto_min_confidence', SUPPORT_AI_AUTO_MIN_CONFIDENCES),
    ),
    check('support_ai_configs_version_check', sql`version >= 1`),
  ],
);

/**
 * TB4 — one tenant's key for one AI provider (ADR-0023 to the letter, ADR-0034 §8).
 *
 * The key travels ONE way: written encrypted (`support_ai_provider.api_key`, AAD bound to this
 * row's id), read in plaintext only by the adapter's call, and projected to every surface as
 * `set_at` alone — no ciphertext, no masked stand-in. The three key columns are all null or
 * all present.
 *
 * The circuit breaker's state lives HERE (TB0 review F4), never in `operational_events`, which
 * only reports it.
 */
export const supportAiProviderCredentials = pgTable(
  'support_ai_provider_credentials',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    provider: text('provider').notNull(),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    apiKeyKeyId: text('api_key_key_id').notNull(),
    apiKeySetAt: timestamptz('api_key_set_at').notNull(),
    /** `ZAI` only: which host the key belongs to. A closed choice, never a URL. */
    region: text('region'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    trippedUntil: timestamptz('tripped_until'),
    /**
     * Set when the provider last REJECTED this key (`AUTH_FAILED`), cleared by its next answer.
     * The transition null → set raises `credential_rejected`; set → null closes it — so the
     * alert is raised once and closed once, never re-recorded on every call.
     */
    rejectedAt: timestamptz('rejected_at'),
    lastTestOutcome: text('last_test_outcome'),
    /** Why the last capability test was not OK: its first failing check's class. */
    lastTestFailureClass: text('last_test_failure_class'),
    lastTestedAt: timestamptz('last_tested_at'),
    /** Phase 4 PR-5: the model that capability test ran on (readiness compares it to the primary's). */
    lastTestedModel: text('last_tested_model'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('support_ai_provider_credentials_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('support_ai_provider_credentials_provider_key').on(table.tenantId, table.provider),
    check(
      'support_ai_provider_credentials_provider_check',
      enumCheck('provider', SUPPORT_AI_PROVIDERS),
    ),
    check(
      'support_ai_provider_credentials_region_check',
      sql`region IS NULL OR (provider = 'ZAI' AND region IN ('INTERNATIONAL', 'CHINA'))`,
    ),
    check(
      'support_ai_provider_credentials_test_outcome_check',
      enumCheck('last_test_outcome', SUPPORT_AI_OUTCOMES),
    ),
    check(
      'support_ai_provider_credentials_test_failure_class_check',
      nullableEnumCheck('last_test_failure_class', SUPPORT_AI_FAILURE_CLASSES),
    ),
    // A passed test has no failure class (`lastTestOutcome` OK means every check passed).
    check(
      'support_ai_provider_credentials_test_failure_shape_check',
      sql`last_test_outcome IS DISTINCT FROM 'OK' OR last_test_failure_class IS NULL`,
    ),
    check('support_ai_provider_credentials_failures_check', sql`consecutive_failures >= 0`),
  ],
);

/** System-only assistant capacity. No transcript, customer identifier or provider secret is stored. */
export const supportAiSlots = pgTable(
  'support_ai_slots',
  {
    scopeKind: text('scope_kind').notNull(),
    scopeKey: text('scope_key').notNull(),
    slot: integer('slot').notNull(),
    holder: uuid('holder'),
    jobId: uuid('job_id'),
    claimToken: uuid('claim_token'),
    leaseUntil: timestamptz('lease_until'),
    lastDispatchAt: timestamptz('last_dispatch_at'),
  },
  (table) => [
    pgPolicy('support_ai_slots_system_path', {
      using: sql`(SELECT nexa_rls_system_path())`,
      withCheck: sql`(SELECT nexa_rls_system_path())`,
    }),
    primaryKey({ columns: [table.scopeKind, table.scopeKey, table.slot] }),
    check(
      'support_ai_slots_scope_check',
      sql`
      (scope_kind IN ('INSTALLATION', 'DISPATCH_INSTALLATION') AND scope_key = 'installation')
      OR (scope_kind IN ('TENANT', 'DISPATCH_TENANT') AND scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
      OR (scope_kind = 'PROVIDER' AND scope_key ~ '^[0-9a-f]{64}$')
    `,
    ),
    check('support_ai_slots_slot_check', sql`slot BETWEEN 1 AND 32`),
    check(
      'support_ai_slots_lease_shape_check',
      sql`num_nonnulls(holder, job_id, claim_token, lease_until) IN (0, 4)`,
    ),
  ],
).enableRLS();

/** Installation-local USD micro estimates and caps; these are never customer wallet balances. */
export const supportAiBudgetPeriods = pgTable(
  'support_ai_budget_periods',
  {
    scopeKey: text('scope_key').notNull(),
    cadence: text('cadence', { enum: SUPPORT_AI_BUDGET_CADENCES }).notNull(),
    periodStart: date('period_start').notNull(),
    capMicros: bigint('cap_micros', { mode: 'bigint' }),
    spentMicros: numeric('spent_micros', { precision: 30, scale: 0 }).notNull().default('0'),
    reservedMicros: numeric('reserved_micros', { precision: 30, scale: 0 }).notNull().default('0'),
  },
  (table) => [
    primaryKey({ columns: [table.scopeKey, table.cadence, table.periodStart] }),
    pgPolicy('support_ai_budget_periods_system_path', {
      using: sql`(SELECT nexa_rls_system_path())`,
      withCheck: sql`(SELECT nexa_rls_system_path())`,
    }),
    check(
      'support_ai_budget_periods_scope_check',
      sql`scope_key = 'installation'
        OR scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        OR (cadence = 'DAY' AND scope_key ~ '^technical:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')`,
    ),
    check(
      'support_ai_budget_periods_cadence_check',
      sql`${enumCheck('cadence', SUPPORT_AI_BUDGET_CADENCES)} AND (cadence = 'DAY' OR extract(day from period_start) = 1)`,
    ),
    check(
      'support_ai_budget_periods_amounts_check',
      sql`spent_micros >= 0 AND reserved_micros >= 0 AND (cap_micros IS NULL OR cap_micros >= 0)`,
    ),
  ],
).enableRLS();

/** Stops new admissions across period and tenant boundaries pending owner reconciliation. */
export const supportAiBudgetControl = pgTable(
  'support_ai_budget_control',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    haltedAt: timestamptz('halted_at'),
    haltedByAttempt: uuid('halted_by_attempt'),
  },
  () => [
    pgPolicy('support_ai_budget_control_system_path', {
      using: sql`(SELECT nexa_rls_system_path())`,
      withCheck: sql`(SELECT nexa_rls_system_path())`,
    }),
    check(
      'support_ai_budget_control_shape_check',
      sql`singleton AND num_nonnulls(halted_at, halted_by_attempt) IN (0, 2)`,
    ),
  ],
).enableRLS();

/** One admission per provider attempt. Old workers never create or read these rows. */
export const supportAiBudgetReservations = pgTable(
  'support_ai_budget_reservations',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    priceId: uuid('price_id')
      .notNull()
      .references(() => supportAiModelPrices.id),
    installationLocalDay: date('installation_local_day').notNull(),
    tenantLocalDay: date('tenant_local_day').notNull(),
    technical: boolean('technical'),
    reservedMicros: bigint('reserved_micros', { mode: 'bigint' }).notNull(),
    chargedMicros: bigint('charged_micros', { mode: 'bigint' }),
    state: text('state', { enum: SUPPORT_AI_BUDGET_RESERVATION_STATES })
      .notNull()
      .default('RESERVED'),
    expiresAt: timestamptz('expires_at').notNull(),
    completedAt: timestamptz('completed_at'),
  },
  (table) => [
    index('support_ai_budget_reservations_tenant_idx').on(table.tenantId, table.id),
    index('support_ai_budget_reservations_expiry_idx')
      .on(table.expiresAt, table.id)
      .where(sql`state = 'RESERVED'`),
    pgPolicy('support_ai_budget_reservations_system_path', {
      using: sql`(SELECT nexa_rls_system_path())`,
      withCheck: sql`(SELECT nexa_rls_system_path())`,
    }),
    check(
      'support_ai_budget_reservations_amounts_check',
      sql`reserved_micros >= 0 AND charged_micros >= 0`,
    ),
    check(
      'support_ai_budget_reservations_state_check',
      sql`(state = 'RESERVED' AND charged_micros IS NULL AND completed_at IS NULL)
        OR (completed_at IS NOT NULL AND charged_micros IS NOT NULL AND (
          state = 'SETTLED' OR (state = 'UNCERTAIN' AND charged_micros = reserved_micros)
          OR (state = 'RELEASED' AND charged_micros = 0)
        ))`,
    ),
  ],
).enableRLS();

/** Installation-wide, append-only estimate rates. Values are USD micros. */
export const supportAiModelPrices = pgTable(
  'support_ai_model_prices',
  {
    id: uuid('id').primaryKey(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    effectiveFrom: timestamptz('effective_from').notNull(),
    inputMicrosPerMillion: bigint('input_micros_per_million', { mode: 'bigint' }).notNull(),
    outputMicrosPerMillion: bigint('output_micros_per_million', { mode: 'bigint' }).notNull(),
    cachedInputMicrosPerMillion: bigint('cached_input_micros_per_million', { mode: 'bigint' }),
    cacheWriteMicrosPerMillion: bigint('cache_write_micros_per_million', { mode: 'bigint' }),
    cacheWriteFiveMinuteMicrosPerMillion: bigint('cache_write_5m_micros_per_million', {
      mode: 'bigint',
    }),
    cacheWriteOneHourMicrosPerMillion: bigint('cache_write_1h_micros_per_million', {
      mode: 'bigint',
    }),
    imageInputTokens: integer('image_input_tokens'),
    audioMicrosPerMinute: bigint('audio_micros_per_minute', { mode: 'bigint' }),
    longPromptThreshold: integer('long_prompt_threshold'),
    longInputMicrosPerMillion: bigint('long_input_micros_per_million', { mode: 'bigint' }),
    longOutputMicrosPerMillion: bigint('long_output_micros_per_million', { mode: 'bigint' }),
    longCachedInputMicrosPerMillion: bigint('long_cached_input_micros_per_million', {
      mode: 'bigint',
    }),
    longCacheWriteMicrosPerMillion: bigint('long_cache_write_micros_per_million', {
      mode: 'bigint',
    }),
    longCacheWriteFiveMinuteMicrosPerMillion: bigint('long_cache_write_5m_micros_per_million', {
      mode: 'bigint',
    }),
    longCacheWriteOneHourMicrosPerMillion: bigint('long_cache_write_1h_micros_per_million', {
      mode: 'bigint',
    }),
  },
  (table) => [
    pgPolicy('support_ai_model_prices_read', { for: 'select', using: sql`true` }),
    pgPolicy('support_ai_model_prices_append', {
      for: 'insert',
      withCheck: sql`(SELECT nexa_rls_system_path())
        AND (SELECT current_setting('app.system_reason', true)) = 'append reviewed support AI price version'`,
    }),
    uniqueIndex('support_ai_model_prices_effective_idx').on(
      table.provider,
      table.model,
      table.effectiveFrom.desc(),
    ),
    check('support_ai_model_prices_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    check('support_ai_model_prices_model_check', sql`length(model) BETWEEN 1 AND 128`),
    check(
      'support_ai_model_prices_long_input_check',
      sql`
      (long_prompt_threshold IS NULL AND num_nonnulls(long_input_micros_per_million,
        long_output_micros_per_million, long_cached_input_micros_per_million,
        long_cache_write_micros_per_million, long_cache_write_5m_micros_per_million,
        long_cache_write_1h_micros_per_million) = 0)
      OR (long_prompt_threshold IS NOT NULL AND long_prompt_threshold > 0
        AND long_input_micros_per_million IS NOT NULL AND long_output_micros_per_million IS NOT NULL)
    `,
    ),
    check(
      'support_ai_model_prices_nonnegative_check',
      sql`
      LEAST(input_micros_per_million, output_micros_per_million, cached_input_micros_per_million,
        cache_write_micros_per_million, cache_write_5m_micros_per_million,
        cache_write_1h_micros_per_million, image_input_tokens, audio_micros_per_minute,
        long_input_micros_per_million, long_output_micros_per_million,
        long_cached_input_micros_per_million, long_cache_write_micros_per_million,
        long_cache_write_5m_micros_per_million, long_cache_write_1h_micros_per_million) >= 0
    `,
    ),
  ],
).enableRLS();

/**
 * TB4 — one provider call (ADR-0034 §9). Telemetry only: provider, model, position in the
 * fallback chain, latency, tokens, outcome. NEVER a prompt and never a response — those are a
 * customer's conversation, and keeping them would be PII at rest with no owner.
 */
export const supportAiRuns = pgTable(
  'support_ai_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    conversationId: uuid('conversation_id'),
    operation: text('operation').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    attemptIndex: integer('attempt_index').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    cacheWriteTokens: integer('cache_write_tokens'),
    cacheWriteFiveMinuteTokens: integer('cache_write_five_minute_tokens'),
    cacheWriteOneHourTokens: integer('cache_write_one_hour_tokens'),
    reasoningOutputTokens: integer('reasoning_output_tokens'),
    cacheAccounting: text('cache_accounting'),
    imageCount: integer('image_count'),
    audioMs: integer('audio_ms'),
    usageSource: text('usage_source'),
    unbilledModelLookup: boolean('unbilled_model_lookup'),
    channel: text('channel'),
    route: text('route'),
    technicalRoute: boolean('technical_route'),
    estimatedCostMicros: bigint('est_cost_micros', { mode: 'bigint' }),
    // Historical estimate provenance travels with tenant archives, while rates stay installation-wide.
    priceId: uuid('price_id'),
    outcome: text('outcome').notNull(),
    failureCode: text('failure_code'),
    /**
     * The AI job this call was made for (Assist draft or automatic decision); null for a
     * connection test, a summary or a learning extraction. How a job's failure is explained.
     */
    jobId: uuid('job_id'),
    /** Exact native Ticket job, absent for historical unlinked calls. */
    ticketJobId: uuid('ticket_job_id'),
    /** IDs and revisions offered in this actual provider call. No content or customer fields. */
    knowledgeOffered: jsonb('knowledge_offered'),
    providerStartedAt: timestamptz('provider_started_at'),
    /**
     * Why the call failed (`SUPPORT_AI_FAILURE_CLASSES`), and its safe particulars: the HTTP
     * status, the provider's own error code, type and param as short tokens, and — for a
     * decision that failed NEXA's schema — the zod issue's path and code. Never a value, the
     * provider's message, the prompt or the response.
     */
    failureClass: text('failure_class'),
    httpStatus: integer('http_status'),
    providerErrorCode: text('provider_error_code'),
    providerErrorType: text('provider_error_type'),
    providerErrorParam: text('provider_error_param'),
    schemaIssuePath: text('schema_issue_path'),
    schemaIssueCode: text('schema_issue_code'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    /** The usage summary: a tenant's runs in a window. */
    index('support_ai_runs_tenant_created_idx').on(table.tenantId, table.createdAt),
    /** A job's calls, for its failure diagnosis. */
    index('support_ai_runs_job_idx')
      .on(table.tenantId, table.jobId)
      .where(sql`job_id IS NOT NULL`),
    foreignKey({
      columns: [table.tenantId, table.jobId],
      foreignColumns: [supportAiJobs.tenantId, supportAiJobs.id],
      name: 'support_ai_runs_job_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.ticketJobId],
      foreignColumns: [supportAiTicketJobs.tenantId, supportAiTicketJobs.id],
      name: 'support_ai_runs_ticket_job_fk',
    }),
    check(
      'support_ai_runs_ticket_job_shape',
      sql`ticket_job_id IS NULL OR (
        job_id IS NULL AND conversation_id IS NULL AND operation = 'AUTO_DECISION'
        AND channel IS NOT DISTINCT FROM 'TICKET'
      )`,
    ),
    check(
      'support_ai_runs_failure_class_check',
      nullableEnumCheck('failure_class', SUPPORT_AI_FAILURE_CLASSES),
    ),
    // A class is a failure's: an OK call carries none.
    check('support_ai_runs_failure_shape_check', sql`outcome <> 'OK' OR failure_class IS NULL`),
    check(
      'support_ai_runs_http_status_check',
      sql`http_status IS NULL OR http_status BETWEEN 100 AND 599`,
    ),
    check(
      'support_ai_runs_provider_error_check',
      sql`(provider_error_code IS NULL OR length(provider_error_code) <= 64)
          AND (provider_error_type IS NULL OR length(provider_error_type) <= 64)
          AND (provider_error_param IS NULL OR length(provider_error_param) <= 64)
          AND (schema_issue_path IS NULL OR length(schema_issue_path) <= 128)
          AND (schema_issue_code IS NULL OR length(schema_issue_code) <= 64)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.conversationId],
      foreignColumns: [businessConversations.tenantId, businessConversations.id],
      name: 'support_ai_runs_conversation_fk',
    }),
    check(
      'support_ai_runs_cache_accounting_check',
      nullableEnumCheck('cache_accounting', SUPPORT_AI_CACHE_ACCOUNTING),
    ),
    check(
      'support_ai_runs_usage_source_check',
      nullableEnumCheck('usage_source', SUPPORT_AI_USAGE_SOURCES),
    ),
    check('support_ai_runs_channel_check', nullableEnumCheck('channel', SUPPORT_AI_USAGE_CHANNELS)),
    check('support_ai_runs_route_check', nullableEnumCheck('route', SUPPORT_AI_USAGE_ROUTES)),
    check(
      'support_ai_runs_usage_detail_nonnegative_check',
      sql`
      (cached_input_tokens IS NULL OR cached_input_tokens >= 0)
      AND (cache_write_tokens IS NULL OR cache_write_tokens >= 0)
      AND (cache_write_five_minute_tokens IS NULL OR cache_write_five_minute_tokens >= 0)
      AND (cache_write_one_hour_tokens IS NULL OR cache_write_one_hour_tokens >= 0)
      AND (reasoning_output_tokens IS NULL OR reasoning_output_tokens >= 0)
      AND (image_count IS NULL OR image_count >= 0)
      AND (audio_ms IS NULL OR audio_ms >= 0)
    `,
    ),
    check(
      'support_ai_runs_cost_shape_check',
      sql`est_cost_micros IS NULL OR (price_id IS NOT NULL AND est_cost_micros >= 0)`,
    ),
    check(
      'support_ai_runs_unbilled_lookup_check',
      sql`unbilled_model_lookup IS NOT TRUE OR (
        operation = 'CONNECTION_TEST'
        AND channel IS NOT DISTINCT FROM 'PROBE'
        AND usage_source IS NULL
        AND input_tokens IS NULL AND output_tokens IS NULL
        AND cached_input_tokens IS NULL AND cache_write_tokens IS NULL
        AND cache_write_five_minute_tokens IS NULL AND cache_write_one_hour_tokens IS NULL
        AND reasoning_output_tokens IS NULL AND cache_accounting IS NULL
        AND COALESCE(image_count, 0) = 0 AND audio_ms IS NULL
        AND price_id IS NULL AND est_cost_micros IS NULL
      )`,
    ),
    check('support_ai_runs_operation_check', enumCheck('operation', SUPPORT_AI_OPERATIONS)),
    check('support_ai_runs_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    check('support_ai_runs_outcome_check', enumCheck('outcome', SUPPORT_AI_OUTCOMES)),
    check('support_ai_runs_attempt_check', sql`attempt_index BETWEEN 0 AND 2`),
    check('support_ai_runs_latency_check', sql`latency_ms >= 0`),
    check('support_ai_runs_model_check', sql`length(model) BETWEEN 1 AND 128`),
  ],
);

/**
 * TB5 — a support-AI job and its result (ADR-0034 §7). In TB5 every job is an operator's
 * request for an Assist draft; TB7 adds the automatic kind.
 *
 * The `assistant` process role claims QUEUED rows (`claimed_until` lease, `attempts`), calls the
 * provider chain OUTSIDE any transaction, and records the validated decision here. A draft is a
 * SUGGESTION: nothing on this row is ever sent except by an operator's explicit send, through
 * the ordinary outbound lane as an `ASSIST` row (a human signal).
 *
 * The AI text (summary, suggested reply) is a customer's conversation restated: bounded, and
 * purged with the transcript's retention (`SUPPORT_AI_DRAFT_RETENTION_DAYS`).
 */
export const supportAiJobs = pgTable(
  'support_ai_jobs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    kind: text('kind').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    requestedByAdminId: uuid('requested_by_admin_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    /**
     * What the key was used for (TB5 review, finding 5): a replay under the same key with a
     * different conversation is refused, never answered with the other conversation's job.
     * Nullable only because 0201 created rows without it; every insert writes it.
     */
    requestHash: text('request_hash'),
    state: text('state').notNull().default('QUEUED'),
    attempts: integer('attempts').notNull().default(0),
    claimedUntil: timestamptz('claimed_until'),
    /** Exact tenant dispatch generation; null for an unleased job or an older worker. */
    dispatchClaimToken: uuid('dispatch_claim_token'),
    readyAt: timestamptz('ready_at'),
    failureCode: text('failure_code'),
    decision: text('decision'),
    topic: text('topic'),
    confidence: text('confidence'),
    ticketAction: text('ticket_action'),
    summary: text('summary'),
    intent: text('intent'),
    suggestedReply: text('suggested_reply'),
    factRefs: text('fact_refs')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    factLabels: text('fact_labels')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** D3: the knowledge entries the draft cited, resolved to their titles. */
    knowledgeLabels: text('knowledge_labels')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    provider: text('provider'),
    model: text('model'),
    sentOutboundId: uuid('sent_outbound_id'),
    knowledgeVersions: jsonb('knowledge_versions'),
    incidentSnapshot: jsonb('incident_snapshot'),
    /** Exact scoped versions named by an accepted decision, never model-supplied IDs. */
    knowledgeCited: jsonb('knowledge_cited'),
    /** Exact message versions needed by the last outbound authorization. */
    imageSourceVersions: jsonb('image_source_versions'),
    /** Local, short-lived proof of the offered payment rows. It carries no codes or amounts. */
    paymentChoice: jsonb('payment_choice'),
    /** Optional versioned local proof for the final finance check before sending. */
    paymentDispatchProof: jsonb('payment_dispatch_proof'),
    reviewDueKnowledge: boolean('review_due_knowledge'),
    /** TB6: images the answering model was given, and images in the transcript it did not see. */
    imagesSeen: integer('images_seen').notNull().default(0),
    imagesUnseen: integer('images_unseen').notNull().default(0),
    /**
     * TB6: the customer's latest message is an image nothing could process, so the draft is a
     * HANDOFF produced WITHOUT a model (fail closed). Why the image was not processed.
     */
    unseenImageHandoff: text('unseen_image_handoff'),
    textPurgedAt: timestamptz('text_purged_at'),
    /** TB7 (AUTO_DECISION): the inbound message that triggered it, and its content version. */
    triggerTelegramMessageId: bigint('trigger_telegram_message_id', { mode: 'number' }),
    triggerContentVersion: integer('trigger_content_version'),
    /** TB7: the conversation's epoch when the job was enqueued — the lane row carries it. */
    controlEpoch: integer('control_epoch'),
    /** TB7: not claimed before this instant (the settle delay). Null: due at once (ASSIST). */
    dueAt: timestamptz('due_at'),
    /** First successful claim; null for jobs already claimed before timing was recorded. */
    firstClaimedAt: timestamptz('first_claimed_at'),
    /** TB7: what became of an automatic job (`SUPPORT_AI_AUTO_OUTCOMES`). */
    outcome: text('outcome'),
    handoffReason: text('handoff_reason'),
    budgetHandoffReason: text('budget_handoff_reason'),
    /**
     * Why the AI did not produce a usable result (`SUPPORT_AI_FAILURE_CLASSES`): a FAILED draft,
     * or an automatic job handed off as `AI_OUTPUT_INVALID` / `AI_UNAVAILABLE`. The handoff
     * reason stays coarse for the conversation's state; this is the operator's diagnosis, and
     * the deciding call's particulars are its `support_ai_runs` row (`job_id`).
     */
    failureClass: text('failure_class'),
    /**
     * D2 telemetry: how many knowledge entries the request that produced this job's result
     * carried to the provider, and how many the tenant had to choose from. Null when no
     * provider was asked (a guard, a drop, a job from before this column).
     */
    knowledgeSent: integer('knowledge_sent'),
    knowledgeAvailable: integer('knowledge_available'),
    /**
     * Phase 4 PR-3: the tool this automatic job used or asked for (`SUPPORT_AI_ACTION_KINDS`,
     * never `NONE`; `PAYMENT_STATUS` for a check-before-handoff), null for none — what the
     * per-epoch tool-call limit counts.
     */
    toolAction: text('tool_action'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('support_ai_jobs_tenant_id_key').on(table.tenantId, table.id),
    /** TB7: never two pending automatic jobs for one conversation (coalescing's backstop). */
    uniqueIndex('support_ai_jobs_auto_pending_key')
      .on(table.tenantId, table.conversationId)
      .where(sql`kind = 'AUTO_DECISION' AND state = 'QUEUED'`),
    uniqueIndex('support_ai_jobs_idempotency_key').on(table.tenantId, table.idempotencyKey),
    /** The claim: queued jobs, oldest first. */
    index('support_ai_jobs_due_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`state = 'QUEUED'`),
    index('support_ai_jobs_conversation_idx').on(
      table.tenantId,
      table.conversationId,
      table.createdAt,
    ),
    /** TB10 analytics: a tenant's jobs in a window (AUTO outcomes, Assist drafts). */
    index('support_ai_jobs_created_idx').on(table.tenantId, table.createdAt),
    /**
     * Roadmap A3 (review of PR #246, n4): `epochStartedAt` — an epoch's automatic jobs, exactly,
     * rather than every job the conversation ever had.
     */
    index('support_ai_jobs_auto_epoch_idx')
      .on(table.tenantId, table.conversationId, table.controlEpoch)
      .where(sql`kind = 'AUTO_DECISION'`),
    foreignKey({
      columns: [table.tenantId, table.conversationId],
      foreignColumns: [businessConversations.tenantId, businessConversations.id],
      name: 'support_ai_jobs_conversation_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.requestedByAdminId],
      foreignColumns: [admins.tenantId, admins.id],
      name: 'support_ai_jobs_admin_fk',
    }),
    check('support_ai_jobs_kind_check', enumCheck('kind', SUPPORT_AI_JOB_KINDS)),
    check('support_ai_jobs_state_check', enumCheck('state', SUPPORT_AI_JOB_STATES)),
    check('support_ai_jobs_decision_check', enumCheck('decision', SUPPORT_AI_DECISIONS)),
    check('support_ai_jobs_topic_check', enumCheck('topic', SUPPORT_AI_TOPICS)),
    check('support_ai_jobs_confidence_check', enumCheck('confidence', SUPPORT_AI_CONFIDENCES)),
    check(
      'support_ai_jobs_ticket_action_check',
      enumCheck('ticket_action', SUPPORT_AI_TICKET_ACTIONS),
    ),
    check('support_ai_jobs_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    // A ready or sent draft carries a decision; a queued one carries nothing yet.
    check(
      'support_ai_jobs_result_shape_check',
      sql`(state IN ('READY', 'SENT')) <= (decision IS NOT NULL OR text_purged_at IS NOT NULL)`,
    ),
    check('support_ai_jobs_sent_check', sql`(state = 'SENT') = (sent_outbound_id IS NOT NULL)`),
    check(
      'support_ai_jobs_reply_check',
      sql`suggested_reply IS NULL OR length(suggested_reply) <= 4000`,
    ),
    check('support_ai_jobs_summary_check', sql`summary IS NULL OR length(summary) <= 600`),
    check('support_ai_jobs_attempts_check', sql`attempts >= 0`),
    check('support_ai_jobs_images_check', sql`images_seen >= 0 AND images_unseen >= 0`),
    check(
      'support_ai_jobs_unseen_image_handoff_check',
      enumCheck('unseen_image_handoff', SUPPORT_AI_IMAGE_SKIP_REASONS),
    ),
    // The fail-closed draft is a HANDOFF that no model wrote and that saw no image: no provider,
    // no model, no summary, and an empty reply — or none at all once retention purged the text
    // (PR #201 review, N4). `IS NOT DISTINCT FROM`, because a CHECK passes on NULL: `= ''`
    // would let a NULL reply (or a NULL decision) through.
    check(
      'support_ai_jobs_unseen_image_handoff_shape_check',
      sql`unseen_image_handoff IS NULL OR (decision IS NOT DISTINCT FROM 'HANDOFF' AND provider IS NULL AND model IS NULL AND summary IS NULL AND images_seen = 0 AND (suggested_reply IS NOT DISTINCT FROM '' OR (suggested_reply IS NULL AND text_purged_at IS NOT NULL)))`,
    ),
    check('support_ai_jobs_outcome_check', nullableEnumCheck('outcome', SUPPORT_AI_AUTO_OUTCOMES)),
    check(
      'support_ai_jobs_tool_action_check',
      sql`tool_action IS NULL OR (tool_action <> 'NONE' AND ${enumCheck('tool_action', SUPPORT_AI_ACTION_KINDS)})`,
    ),
    check(
      'support_ai_jobs_failure_class_check',
      nullableEnumCheck('failure_class', SUPPORT_AI_FAILURE_CLASSES),
    ),
    check(
      'support_ai_jobs_knowledge_check',
      sql`(knowledge_sent IS NULL) = (knowledge_available IS NULL) AND (knowledge_sent IS NULL OR knowledge_sent BETWEEN 0 AND knowledge_available)`,
    ),
    check(
      'support_ai_jobs_handoff_reason_check',
      nullableEnumCheck('handoff_reason', BUSINESS_HANDOFF_REASONS),
    ),
    check(
      'support_ai_jobs_budget_handoff_reason_check',
      nullableEnumCheck('budget_handoff_reason', SUPPORT_AI_BUDGET_HANDOFF_REASONS),
    ),
    // An automatic job names its trigger, its epoch and when it is due, and no person.
    check(
      'support_ai_jobs_auto_shape_check',
      sql`(kind = 'AUTO_DECISION') = (trigger_telegram_message_id IS NOT NULL)
          AND (kind = 'AUTO_DECISION') = (control_epoch IS NOT NULL)
          AND (kind = 'AUTO_DECISION') = (due_at IS NOT NULL)
          AND (kind = 'AUTO_DECISION') = (trigger_content_version IS NOT NULL)
          AND (kind <> 'AUTO_DECISION' OR requested_by_admin_id IS NULL)
          AND (kind = 'AUTO_DECISION' OR outcome IS NULL)`,
    ),
  ],
);

/**
 * Phase 4 PR-4 — the support AI's jobs for TICKETS. Its own table, never `support_ai_jobs`: a
 * ticket job has no Business conversation, no connection and no outbound lane, so it cannot
 * name, claim or send into one (isolation by construction — the Business job table's foreign
 * key is to `business_conversations`, this one's to `tickets`).
 *
 * One QUEUED job per ticket at a time (a second customer message while one waits is covered by
 * it: the producer answers the ticket's latest customer message, `trigger_message_id` is only
 * the first). `epoch` is the ticket hold's epoch when the job was enqueued; a person speaking
 * or a handoff moves the hold, and a job of an older epoch is dropped. The reply, when there is
 * one, is a `ticket_messages` row of sender `AI` named by `reply_message_id`.
 */
export const supportAiTicketJobs = pgTable(
  'support_ai_ticket_jobs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    ticketId: uuid('ticket_id').notNull(),
    /** The customer message that caused the job (`ticket_messages.id`). */
    triggerMessageId: uuid('trigger_message_id').notNull(),
    epoch: integer('epoch').notNull().default(0),
    /** `ticket-ai:<ticket id>:<trigger message id>`: a redelivered update enqueues once. */
    idempotencyKey: text('idempotency_key').notNull(),
    state: text('state').notNull().default('QUEUED'),
    attempts: integer('attempts').notNull().default(0),
    claimedUntil: timestamptz('claimed_until'),
    /** Exact tenant dispatch generation; null for an unleased job or an older worker. */
    dispatchClaimToken: uuid('dispatch_claim_token'),
    /** Not claimed before this instant (the settle delay). */
    dueAt: timestamptz('due_at').notNull(),
    /** First successful claim; null for jobs already claimed before timing was recorded. */
    firstClaimedAt: timestamptz('first_claimed_at'),
    /** The transaction that recorded the decision, independent of Telegram acceptance. */
    decidedAt: timestamptz('decided_at'),
    /** What became of it (`SUPPORT_AI_AUTO_OUTCOMES`, the Business jobs' closed set). */
    outcome: text('outcome'),
    decision: text('decision'),
    topic: text('topic'),
    confidence: text('confidence'),
    handoffReason: text('handoff_reason'),
    qualityLabel: text('quality_label'),
    failureClass: text('failure_class'),
    budgetHandoffReason: text('budget_handoff_reason'),
    /** The tool this job used or asked for (never `NONE`) — what the tool-call limit counts. */
    toolAction: text('tool_action'),
    provider: text('provider'),
    model: text('model'),
    /** The AI's message in the ticket (`ticket_messages.id`), when one was written. */
    replyMessageId: uuid('reply_message_id'),
    knowledgeVersions: jsonb('knowledge_versions'),
    incidentSnapshot: jsonb('incident_snapshot'),
    /** Exact scoped versions named by an accepted decision, never model-supplied IDs. */
    knowledgeCited: jsonb('knowledge_cited'),
    /** Local, short-lived proof of the offered payment rows. It carries no codes or amounts. */
    paymentChoice: jsonb('payment_choice'),
    /** Optional versioned local proof for the final finance check before sending. */
    paymentDispatchProof: jsonb('payment_dispatch_proof'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('support_ai_ticket_jobs_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('support_ai_ticket_jobs_idempotency_key').on(table.tenantId, table.idempotencyKey),
    /** Coalescing's backstop: never two pending jobs for one ticket. */
    uniqueIndex('support_ai_ticket_jobs_pending_key')
      .on(table.tenantId, table.ticketId)
      .where(sql`state = 'QUEUED'`),
    index('support_ai_ticket_jobs_due_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`state = 'QUEUED'`),
    index('support_ai_ticket_jobs_ticket_idx').on(table.tenantId, table.ticketId, table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: 'support_ai_ticket_jobs_ticket_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.triggerMessageId],
      foreignColumns: [ticketMessages.tenantId, ticketMessages.id],
      name: 'support_ai_ticket_jobs_trigger_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.replyMessageId],
      foreignColumns: [ticketMessages.tenantId, ticketMessages.id],
      name: 'support_ai_ticket_jobs_reply_fk',
    }),
    check('support_ai_ticket_jobs_state_check', enumCheck('state', SUPPORT_AI_TICKET_JOB_STATES)),
    check(
      'support_ai_ticket_jobs_outcome_check',
      nullableEnumCheck('outcome', SUPPORT_AI_AUTO_OUTCOMES),
    ),
    check('support_ai_ticket_jobs_decision_check', enumCheck('decision', SUPPORT_AI_DECISIONS)),
    check('support_ai_ticket_jobs_topic_check', enumCheck('topic', SUPPORT_AI_TOPICS)),
    check(
      'support_ai_ticket_jobs_confidence_check',
      enumCheck('confidence', SUPPORT_AI_CONFIDENCES),
    ),
    check('support_ai_ticket_jobs_provider_check', enumCheck('provider', SUPPORT_AI_PROVIDERS)),
    check(
      'support_ai_ticket_jobs_quality_label_check',
      sql`quality_label IS NULL OR (state = 'DONE' AND handoff_reason IS NOT NULL AND ${enumCheck('quality_label', SUPPORT_AI_HANDOFF_QUALITY_LABELS)})`,
    ),
    check(
      'support_ai_ticket_jobs_handoff_reason_check',
      nullableEnumCheck('handoff_reason', BUSINESS_HANDOFF_REASONS),
    ),
    check(
      'support_ai_ticket_jobs_failure_class_check',
      nullableEnumCheck('failure_class', SUPPORT_AI_FAILURE_CLASSES),
    ),
    check(
      'support_ai_ticket_jobs_budget_handoff_reason_check',
      nullableEnumCheck('budget_handoff_reason', SUPPORT_AI_BUDGET_HANDOFF_REASONS),
    ),
    check(
      'support_ai_ticket_jobs_tool_action_check',
      sql`tool_action IS NULL OR (tool_action <> 'NONE' AND ${enumCheck('tool_action', SUPPORT_AI_ACTION_KINDS)})`,
    ),
    check('support_ai_ticket_jobs_attempts_check', sql`attempts >= 0 AND epoch >= 0`),
    /** Done iff it has an outcome; a sent reply names its message. */
    check(
      'support_ai_ticket_jobs_done_check',
      sql`(state = 'DONE') = (outcome IS NOT NULL) AND (reply_message_id IS NULL OR state = 'DONE')`,
    ),
    check('support_ai_ticket_jobs_key_check', sql`length(idempotency_key) BETWEEN 1 AND 300`),
  ],
);

/**
 * Phase 4 PR-4 — who holds a ticket's AI answers. No row: the AI answers (epoch 0). A row is
 * written when a person replies in the ticket (`HUMAN_ACTIVE`, SOFT) or the AI hands it off
 * (`HANDOFF_REQUIRED`, HARD or SOFT by `businessHandoffKindOf`), and again when the AI takes the
 * ticket back (`AI_ACTIVE`, epoch + 1: the earlier epoch's jobs no longer count and are
 * dropped). `last_human_at` is the last administrator reply; `held_at` when the hold began.
 * The resume rule is the Business chats' own (`autoResumeTrigger`).
 */
export const supportAiTicketHolds = pgTable(
  'support_ai_ticket_holds',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    ticketId: uuid('ticket_id').notNull(),
    state: text('state').notNull(),
    epoch: integer('epoch').notNull().default(0),
    handoffKind: text('handoff_kind'),
    handoffReason: text('handoff_reason'),
    heldAt: timestamptz('held_at').notNull(),
    lastHumanAt: timestamptz('last_human_at'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.ticketId], name: 'support_ai_ticket_holds_pkey' }),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: 'support_ai_ticket_holds_ticket_fk',
    }),
    check('support_ai_ticket_holds_state_check', enumCheck('state', SUPPORT_AI_TICKET_HOLD_STATES)),
    check(
      'support_ai_ticket_holds_kind_check',
      nullableEnumCheck('handoff_kind', BUSINESS_HANDOFF_KINDS),
    ),
    check(
      'support_ai_ticket_holds_reason_check',
      nullableEnumCheck('handoff_reason', BUSINESS_HANDOFF_REASONS),
    ),
    check('support_ai_ticket_holds_epoch_check', sql`epoch >= 0`),
    /** A hold that ended has no kind; one that is held always has one. */
    check(
      'support_ai_ticket_holds_shape_check',
      sql`(state = 'AI_ACTIVE') = (handoff_kind IS NULL)`,
    ),
  ],
);

/**
 * TB6 — what happened to each image a draft's request considered (program §28): PROCESSED
 * (given to the model that answered) or SKIPPED, and why. Operational telemetry only: no
 * byte, no file id and no URL of the image is here — the message row is the reference.
 */
export const supportAiImageOutcomes = pgTable(
  'support_ai_image_outcomes',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    jobId: uuid('job_id').notNull(),
    messageId: uuid('message_id').notNull(),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    /** The SNIFFED type, when the bytes were read; never Telegram's declared one. */
    mediaType: text('media_type'),
    byteSize: integer('byte_size'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('support_ai_image_outcomes_job_idx').on(table.tenantId, table.jobId),
    index('support_ai_image_outcomes_created_idx').on(table.tenantId, table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.jobId],
      foreignColumns: [supportAiJobs.tenantId, supportAiJobs.id],
      name: 'support_ai_image_outcomes_job_fk',
    }),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [businessMessages.tenantId, businessMessages.id],
      name: 'support_ai_image_outcomes_message_fk',
    }),
    check(
      'support_ai_image_outcomes_outcome_check',
      enumCheck('outcome', SUPPORT_AI_IMAGE_OUTCOMES),
    ),
    check(
      'support_ai_image_outcomes_reason_check',
      enumCheck('reason', SUPPORT_AI_IMAGE_SKIP_REASONS),
    ),
    // A processed image has no skip reason; a skipped one always says why.
    check('support_ai_image_outcomes_shape_check', sql`(outcome = 'PROCESSED') = (reason IS NULL)`),
    check(
      'support_ai_image_outcomes_media_type_check',
      sql`media_type IS NULL OR media_type IN ('image/jpeg', 'image/png', 'image/webp')`,
    ),
    check('support_ai_image_outcomes_size_check', sql`byte_size IS NULL OR byte_size >= 0`),
  ],
);
