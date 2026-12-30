import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { isProviderType } from '@nexa/contracts';
import type {
  ActorContext,
  AdminId,
  CorrelationId,
  ProviderConnectionAdapter,
  ProviderType,
  RoleId,
  TenantContext,
} from '@nexa/contracts';
import { connectionIdentityOf } from '../../apps/api/src/modules/platform/panels/application/panel-eligibility';
import { DrizzlePanelRepository } from '../../apps/api/src/modules/platform/panels/infrastructure/drizzle-panel.repository';
import { providerAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/adapter-registry';
import { Redis } from 'ioredis';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import {
  createContainer,
  type Container,
  type ContainerOptions,
} from '../../apps/api/src/container';
import { loadConfig } from '../../apps/api/src/infrastructure/config/load-config';
import type { AppConfig } from '../../apps/api/src/infrastructure/config/config.schema';
import { runMigrations } from '../../apps/api/src/infrastructure/persistence/migrate';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  createDatabase,
  type Database,
  type DatabaseHandle,
} from '../../apps/api/src/infrastructure/persistence/database';
import type { TenantId, TenantKind } from '@nexa/contracts';

/**
 * The kinds `seed` gives its tenants (PR #411). A role records its tenant's kind where it
 * sets its scope (`resolveInstallationTenant` passes `primary.kind`), and the tenant guard
 * fails closed on a vanished tenant whose kind it never recorded. A case that points the
 * container at a SEEDED tenant without naming a kind gets that tenant's real kind here, the
 * way a booted role would have it; any other id stays UNKNOWN, as in production. Without
 * this, the guard's timer firing inside `resetDatabase` (the tenants are truncated, then
 * re-seeded) saw an UNKNOWN tenant gone and took the exit path on every such tick.
 * `installation-tenant-guard-rls.test.ts` checks this table against the seeded rows.
 */
export const SEEDED_TENANT_KINDS: Readonly<Record<string, TenantKind>> = {
  [SEED_IDS.tenantA]: 'PRIMARY',
  [SEED_IDS.tenantB]: 'RESELLER_BOT',
  [SEED_IDS.tenantBReseller]: 'RESELLER_BOT',
};

/** `Container.setInstallationTenant` that records a seeded tenant's own kind when none is given. */
function withSeededKinds(target: Container): Container['setInstallationTenant'] {
  return (tenantId: TenantId | null, kind?: TenantKind | null) =>
    target.setInstallationTenant(
      tenantId,
      kind === undefined && tenantId !== null ? SEEDED_TENANT_KINDS[tenantId] : kind,
    );
}

/**
 * Integration tests run against a real PostgreSQL and a real Redis.
 *
 * There is no mocked database anywhere in this suite, deliberately: the
 * invariants being tested live IN the database — CHECK constraints, unique
 * partial indexes, append-only triggers, FOR UPDATE SKIP LOCKED semantics — and
 * a mock cannot express any of them.
 *
 * Connection details come from the environment when it supplies them, so the
 * same suite runs against `docker compose up` locally, against natively started
 * services in a cloud session, and against service containers in CI.
 */

export const TEST_KEK = randomBytes(32).toString('base64');

/** The OWNER's URL: migrations, the per-test reset, fixtures and assertions. */
export function testOwnerDatabaseUrl(): string {
  return (
    process.env.TEST_DATABASE_URL ??
    process.env.DATABASE_URL ??
    'postgres://nexa:nexa@127.0.0.1:5432/nexa_test'
  );
}

/**
 * The APPLICATION's URL for the same database, as `nexa_app` (ADR-0037).
 *
 * The suite's containers connect through it, so every statement the application makes
 * in a test is bound by row-level security exactly as in production: a repository read
 * that reached the pool without a bound tenant RAISES here instead of passing on an
 * owner connection the policies never see. `TEST_DATABASE_APP_URL` overrides; the
 * default is the owner's URL with the development credential `scripts/dev-services.sh`
 * and CI create (`nexa_app` / `nexa_app`).
 */
export function testAppDatabaseUrl(ownerUrl: string = testOwnerDatabaseUrl()): string {
  const explicit = process.env.TEST_DATABASE_APP_URL;
  if (explicit !== undefined && explicit !== '') return explicit;
  const url = new URL(ownerUrl);
  url.username = 'nexa_app';
  url.password = 'nexa_app';
  return url.toString();
}

export function testConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const ownerUrl = overrides['DATABASE_URL'] ?? testOwnerDatabaseUrl();
  return loadConfig({
    NODE_ENV: 'development',
    LOG_LEVEL: 'error',
    DATABASE_URL: ownerUrl,
    DATABASE_APP_URL: testAppDatabaseUrl(ownerUrl),
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    SECRETS_KEK: TEST_KEK,
    SECRETS_KEK_ID: 'test-1',
    AUTH_MODE: 'password',
    // Real scrypt, weak parameters. The suite hashes on nearly every test; at
    // production cost it would spend minutes doing nothing else. Production is
    // forbidden this value by the config schema, and a unit test hashes at
    // production strength so the real parameters are still exercised.
    PASSWORD_HASH_PROFILE: 'fast',
    // The suite drives the app directly, with no proxy in front of it. Stated
    // explicitly, because an empty trusted list now means something specific.
    DEPLOYMENT_TOPOLOGY: 'direct',
    OUTBOX_RELAY_ENABLED: 'false',
    OUTBOX_RELAY_POLL_INTERVAL_MS: '50',
    // No pacing between the fake panel's requests: the suite drives hundreds of reads, and
    // the pacing itself is pinned by tests/unit/rickpanel-load-protection.test.ts and by one
    // integration case that asks for it. A test that builds a PRODUCTION configuration gets
    // the production floor instead (250): the schema refuses less there, and must.
    RICKPANEL_INVENTORY_REQUEST_INTERVAL_MS: overrides['NODE_ENV'] === 'production' ? '250' : '0',
    // An inventory page the fake panel never answers is cut off after the client's timeout; the
    // production floor (30 s) would cost every attempt of such a read 30 s of real time (150 s a
    // read). A production configuration keeps the floor, which the schema enforces.
    RICKPANEL_INVENTORY_PAGE_TIMEOUT_FLOOR_MS:
      overrides['NODE_ENV'] === 'production' ? '30000' : '1000',
    ...overrides,
  });
}

let migrated = false;

export async function migrateOnce(databaseUrl: string): Promise<void> {
  if (migrated) return;
  await runMigrations(databaseUrl);
  migrated = true;
}

/**
 * Truncates every table between tests.
 *
 * `audit_logs`, `processed_messages`, `template_revisions` and
 * `notification_delivery_attempts` refuse DELETE by trigger, which is the point
 * of them — TRUNCATE bypasses row triggers, so the guard stays in force for
 * application code while tests can still reset.
 */
/**
 * Anti-spam's windows live in Redis (WP20), not in a table, so truncating the database does not
 * clear them — and the cases reuse the same tenants, bots and Telegram users, so one case's
 * interactions would count against the next case's customer. Cleared by `resetDatabase`, which
 * every suite calls, rather than by each suite: a fixture a case must remember to clean is one
 * some case will not.
 */
let antiSpamRedis: Redis | null = null;
export async function resetAntiSpamWindows(): Promise<void> {
  antiSpamRedis ??= new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  antiSpamRedis.on('error', () => undefined);
  if (antiSpamRedis.status === 'wait') await antiSpamRedis.connect();
  // Round 9, C5: the mini app's request budget lives in the same store, under its own prefix.
  for (const pattern of ['nexa:antispam:*', 'nexa:miniapp-rate:*']) {
    let cursor = '0';
    do {
      const [next, keys] = await antiSpamRedis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      if (keys.length > 0) await antiSpamRedis.del(...keys);
      cursor = next;
    } while (cursor !== '0');
  }
}

export async function resetDatabase(db: Database): Promise<void> {
  const truncate = () =>
    db.execute(
      `TRUNCATE TABLE
       audit_logs, operational_events, outbox_messages, processed_messages,
       request_idempotency, aggregate_sequences,
       notification_delivery_attempts, notification_released_claims, notifications,
       template_revisions, template_overrides, setting_values, feature_flag_states,
       admin_login_throttle, admin_sessions, admin_permission_overrides,
       -- Phase 6A D0: the owner security alerts' remembered addresses and read windows.
       admin_known_ips, admin_read_windows,
       -- Phase D2: the second factor, its backup codes and pending sign-ins.
       admin_totp_factors, admin_backup_codes, admin_login_challenges,
       admin_roles, role_permissions, roles, admins,
       panel_health, panel_probe_claims, panel_probe_budgets, panel_credentials,
       panel_capacity_reservations, panel_policies, panels,
       -- Premium UI: the appearance slots, before the tenants and admins they name.
       bot_appearance_slots,
       -- Round P: the command-sync rows, before the bots they name.
       bot_command_syncs, miniapp_appearances, miniapp_catalog_art, miniapp_catalog_images,
       -- Round 9, C5: mini-app sessions, before the bots and customers they name.
       miniapp_download_grants, miniapp_sessions,
       -- Round T: the button builder's draft/published heads and revisions, before the
       -- tenants and admins they name.
       main_menu_layouts, main_menu_revisions,
       -- R10 D2: the owner's custom main-menu buttons, before the bots and tenants they name.
       custom_menu_button_bots, custom_menu_buttons, custom_menu_button_media,
       -- R2 and its retention: the Telegram message state and the per-chat purge horizons,
       -- before the bots, payments and tenants they name.
       telegram_message_horizons, telegram_review_messages, telegram_wizards,
       bot_instances, tenants,
       backup_runs, backup_run_parts, backup_archive_passwords, legacy_compaction_runs, data_compaction_runs,
       recovery_requests,
       -- ADR-0032: the imported decrypt-only keys. Installation-wide, no tenant to cascade from.
       installation_keys,
       -- R11 A3: the latest life of each process role. Installation-wide, no tenant.
       process_runs,
       -- The Phase 4 tables, listed EXPLICITLY rather than left to CASCADE.
       --
       -- The tenants table is in this list and every one of these references it, so
       -- CASCADE does reach them today. Named anyway: what gets truncated is the one
       -- thing that decides whether a suite sees another test's rows, and a table
       -- whose clearing depends on a foreign key somebody may later make nullable is
       -- a table that silently stops being cleared. CLAUDE.md records 122 false
       -- failures from two suites sharing one database; this is the cheap half of
       -- not repeating it.
       --
       -- No backticks in here: this statement is a plain template literal, so a
       -- backtick in a comment ends it and the parse error lands twenty lines away.
       -- WP-A7: ticket messages before their tickets, tickets before the categories,
       -- customers, services, orders and payments they name.
       -- HF-A7: support's staged files, before the messages and tickets they name.
       ticket_reply_files, support_ai_ticket_image_notes,
       ticket_messages, tickets, ticket_categories, ticket_category_seeds,
       -- Package D: the custom service, before the orders, panels and customers it names.
       order_attributions, campaign_touches, campaign_links, funnel_observations,
       purchase_recovery_rules, growth_settings, service_addon_rates,
       traffic_gift_estimates, traffic_gift_costs, order_cost_observations, order_cost_lines, order_cost_snapshots, cost_rules,
       order_custom_service_terms, custom_service_price_rules, custom_service_locations,
       -- WP-A4: the operations log group, its topics and its connection codes.
       ops_log_topics, ops_log_connect_codes, ops_log_groups,
       -- WP-A6: the change requests, then the locations they and the commercial actions name.
       service_location_changes, service_locations,
       -- Customer UX completion. Named before the tables they reference.
       -- PR-2: the reseller requests, their thread and drafts, before the customers, admins,
       -- bots and tiers they name.
       reseller_request_messages, reseller_requests, reseller_request_drafts,
       -- Reseller-phase PR-6: the dedicated-bot requests, their debits and notices.
       reseller_bot_fee_notices, reseller_bot_fee_charges, reseller_bot_requests,
       reseller_request_questions,
       customer_text_captures, referral_signup_gifts, support_faqs, support_faq_seeds,
       -- R10 D5: the /start captcha rows, before the customers they name.
       customer_captchas,
       tenant_media_assets,
       -- WP-A10: client apps, before the tenants they belong to.
       client_apps,
       -- WP-A9: the low-balance alerts, before the ledger entries they name.
       wallet_threshold_alerts,
       wallet_history_imports,
       wallet_entries, discount_redemptions, referrals, trial_grants, trial_resets,
       -- Round N package D: the reseller overrides and monthly notices, before resellers.
       reseller_grant_overrides, reseller_entitlement_overrides, reseller_minimum_notices,
       trial_limit_overrides, resellers,
       -- WP11A, before the payments they reference.
       gateway_invoices, payment_gateway_credentials, payment_gateway_call_budgets,
       -- Mirza PR5: legacy service candidates, before the services, runs, archive, panels
       -- and admins they name.
       legacy_service_candidates,
       -- Mirza PR2: the legacy product review, before the products and admins it names.
       legacy_product_reviews,
       -- Round 10, D1: automatic renewal, before the services, customers and orders it names.
       service_auto_renew_runs, service_auto_renew_preferences,
       provisioning_operations, services, payments, orders, discounts, products,
       -- AFTER products, which reference it. Named for the same reason as the rest:
       -- the tenants table above does CASCADE to it today, and a table whose clearing
       -- depends on a foreign key somebody may later make nullable is a table that
       -- silently stops being cleared.
       --
       -- (No backticks. The warning twenty lines up is there because this is a plain
       -- template literal, and the first version of THIS comment ignored it.)
       product_categories,
       -- Mirza PR4: legacy wallet debts, before the runs and customers they name.
       legacy_wallet_debts,
       -- Migration P4: the import map before the runs it names.
       -- Mirza .nxpkg importer: the history archive, then the imports it names, before the
       -- legacy runs an import names.
       legacy_history_records, legacy_nxpkg_imports,
       legacy_import_map, legacy_import_runs,
       -- Migration P7: the run inputs, before the runs they name.
       legacy_import_run_inputs, legacy_read_set_runs,
       -- Mirza PR3: the invoice archive and its staging, before the runs they name.
       legacy_invoice_archive, legacy_invoice_archive_staging, legacy_invoice_archive_runs,
       -- TB1: Telegram Business connections, before the bots and tenants they name.
       -- TB4: the support AI's runs, keys and configuration.
       -- Model prices are installation-wide and do not cascade from the tenant reset.
       support_ai_budget_reservations, support_ai_model_prices,
       support_knowledge_build_proposals, support_knowledge_builds, support_knowledge_revisions, support_knowledge_articles, support_learning_candidates, support_learning_jobs,
       business_conversation_escalations, support_ai_image_outcomes, support_ai_image_reviews,
       support_ai_jobs, support_ai_ticket_jobs, support_ai_ticket_holds, support_ai_runs, support_ai_provider_credentials, support_ai_configs,
       business_outbound_messages, business_messages, business_conversations,
       telegram_business_connections,
       -- Phase 6A PR-3: the creator panel's register, factor, codes and sessions.
       hosted_bot_activation_links, hosted_bot_activations,
       hosted_bots, hosting_totp_factors, hosting_recovery_codes, hosting_sessions,
       customers
     RESTART IDENTITY CASCADE` as never,
    ); /*
   * A test's last operational event may still be on its way when the next test truncates, and the
   * two take their locks in opposite order. PostgreSQL then ends one of them; the truncation asks
   * again, which is what it documents for a deadlock's victim.
   */
  for (let attempt = 1; ; attempt += 1) {
    try {
      await truncate();
      break;
    } catch (error) {
      const code = (error as { cause?: { code?: unknown } }).cause?.code;
      if (code !== '40P01' || attempt === 5) throw error;
    }
  }

  await resetAntiSpamWindows();
}

/**
 * The seeded category belonging to the tenant a fixture is building for.
 *
 * A product's category must be its OWN tenant's — `products_tenant_category_fk` is a
 * composite key precisely so that it cannot be somebody else's — and the three
 * cross-tenant cases in `orders.test.ts` and `catalog.test.ts` are the ones that
 * noticed: they build a tenant B product, and a fixture hard-coding tenant A's category
 * made them fail on the foreign key rather than on the rule they exist to test.
 *
 * So the fixture asks which tenant it is in, exactly as production would.
 */
export function seededCategoryFor(scope: { readonly tenantId: unknown }): string {
  return scope.tenantId === SEED_IDS.tenantB ? SEED_IDS.categoryB : SEED_IDS.categoryA;
}

export interface TestContext {
  readonly container: Container;
  /** The application pool the container's wiring uses, as nexa_app (ADR-0037). */
  readonly applicationDatabase: DatabaseHandle;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestContext(
  overrides: Partial<NodeJS.ProcessEnv> = {},
  containerOptions: ContainerOptions = {},
): Promise<TestContext> {
  const config = testConfig(overrides);
  await migrateOnce(config.DATABASE_URL);

  const application = createContainer(config, 'worker', containerOptions);
  /*
   * Two handles on one database (ADR-0037). The container's own wiring — every
   * repository, the unit of work — holds the APPLICATION pool, as nexa_app, so the code
   * under test runs under row-level security. `container.database`, which the cases use
   * to build fixtures and to read back what happened across tenants, is the OWNER's
   * handle: a fixture is not application code, and an assertion that another tenant's
   * row is untouched has to be able to see it.
   */
  const owner = createDatabase(config.DATABASE_URL, 4);
  const container = withOwnerDatabase(application, owner);

  return {
    container,
    applicationDatabase: application.database,
    async reset() {
      // In-memory container state has to be reset too, not just the tables.
      // `installationTenantId` is set by `resolveInstallationTenant` at a process
      // boot and by `pointAtInstallation` in the backup CLI, and it outlived
      // `reset()` — so one case that resolved it left the next case's container
      // already pointed at a tenant, and a case asserting the unresolved STARTING
      // state failed depending on file order. Reset here rather than in the cases,
      // because a fixture a case has to remember to clean is one some case will not.
      // Loopback fixtures run a private mock server for the primary tenant.
      container.setInstallationTenant(config.PANEL_HTTP_ALLOW_LOOPBACK ? tenantA.tenantId : null);
      await resetDatabase(container.database.db);
      await seed(container.database.db, container.cipher);
    },
    async close() {
      try {
        await application.shutdown();
      } finally {
        await owner.close();
      }
    },
  };
}

/**
 * The container as a test sees it: `database` is the OWNER's handle, everything else is
 * the container's own (ADR-0037). The wiring inside keeps the application pool, as
 * nexa_app, so the code under test is bound by row-level security; the case's fixtures
 * and its cross-tenant assertions are not application code and read as the owner.
 */
function withOwnerDatabase(application: Container, owner: DatabaseHandle): Container {
  return new Proxy(application, {
    get(target, property, receiver) {
      if (property === 'database') return owner;
      if (property === 'setInstallationTenant') return withSeededKinds(target);
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

/**
 * `createContainer` for a test that builds a process root itself: the container as
 * `main*.ts` builds it, as nexa_app, with the case's `container.database` on the owner
 * (`withOwnerDatabase`), closed by `shutdown`.
 */
export function createTestContainer(
  config: AppConfig,
  role: Parameters<typeof createContainer>[1],
  options?: ContainerOptions,
): Container {
  const application = createContainer(config, role, options);
  const owner = createDatabase(config.DATABASE_URL, 4);
  const shutdown = application.shutdown.bind(application);
  return new Proxy(application, {
    get(target, property, receiver) {
      if (property === 'database') return owner;
      if (property === 'setInstallationTenant') return withSeededKinds(target);
      if (property === 'shutdown') {
        return async (...args: Parameters<typeof shutdown>) => {
          try {
            return await shutdown(...args);
          } finally {
            await owner.close();
          }
        };
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

/**
 * `createApiApp` for a test: the production application, as nexa_app, with the case's
 * `container.database` on the owner (`withOwnerDatabase`).
 */
export async function createApiApp(
  config?: AppConfig,
  options?: ContainerOptions,
): Promise<ApiApp> {
  const resolved = config ?? testConfig();
  // Imported when a case asks for the HTTP app, never at module load: the bootstrap pulls
  // in the Nest module and its parameter decorators, and the rehearsal's panels helper —
  // run by tsx outside the API's compiler settings — imports this file for its fixtures.
  const { createApiApp: createProductionApiApp } = await import('../../apps/api/src/bootstrap');
  const api = await createProductionApiApp(resolved, options);
  const owner = createDatabase(resolved.DATABASE_URL, 4);
  return {
    app: api.app,
    routes: api.routes,
    container: withOwnerDatabase(api.container, owner),
    async close() {
      try {
        await api.close();
      } finally {
        await owner.close();
      }
    },
  };
}

export { SEED_IDS };

export const tenantA = { tenantId: SEED_IDS.tenantA as never, botInstanceId: null };
export const tenantB = { tenantId: SEED_IDS.tenantB as never, botInstanceId: null };

// ---------------------------------------------------------------------------
// Identity fixtures
// ---------------------------------------------------------------------------

/**
 * Creates an administrator directly, bypassing the management service.
 *
 * Deliberate: a test that needs "an operator exists" should not have to first
 * authenticate an owner and call an endpoint, and the tests that DO exercise
 * the service must not have their subject created by it. Passwords go through
 * the real hasher, so nothing here stores a credential in a way production
 * would not.
 */
export interface SeededAdmin {
  readonly id: AdminId;
  readonly username: string;
  readonly password: string;
}

export async function createAdmin(
  container: Container,
  scope: TenantContext,
  options: {
    username: string;
    password?: string;
    roleKeys?: readonly string[];
    status?: 'ACTIVE' | 'DISABLED';
    displayName?: string;
    telegramUserId?: string | null;
  },
): Promise<SeededAdmin> {
  const password = options.password ?? 'a-perfectly-fine-password';
  const now = container.clock.now();
  const id = container.ids.uuid() as AdminId;

  await container.roles.ensureSystemRoles(scope);
  await container.admins.create(scope, {
    id,
    username: options.username,
    displayName: options.displayName ?? options.username,
    passwordHash: await container.hasher.hash(password),
    telegramUserId: options.telegramUserId ?? null,
    now,
  });

  const roleKeys = options.roleKeys ?? [];
  if (roleKeys.length > 0) {
    const { found, missing } = await container.roles.idsForKeys(scope, roleKeys);
    if (missing.length > 0) throw new Error(`Unknown seed role(s): ${missing.join(', ')}`);
    await container.roles.setAdminRoles(
      scope,
      id,
      roleKeys.map((key) => found.get(key) as RoleId),
      null,
    );
  }

  if (options.status === 'DISABLED') {
    await container.admins.setStatus(scope, id, 'DISABLED', now);
  }

  return { id, username: options.username, password };
}

/** The actor an authenticated administrator acts as in service-level tests. */
export function adminActorFor(admin: SeededAdmin): ActorContext {
  return {
    type: 'WEB_ADMIN',
    id: admin.id,
    label: admin.username,
    surface: 'WEB',
    correlationId: 'test-correlation' as CorrelationId,
  };
}

/**
 * A real provider adapter with some of its behaviour replaced.
 *
 * `Object.assign` onto the REAL instance, never `{ ...providerAdapter(type) }`,
 * and the difference is not stylistic. The adapters are classes, so `supports`,
 * and any other method declared on the class rather than assigned in its
 * constructor, lives on the PROTOTYPE — and object spread copies own enumerable
 * properties only. A spread therefore produced a stand-in that had silently lost
 * every prototype method, and passed for as long as nothing called one.
 *
 * It stopped passing the moment `attemptProbe` asked `supports('HEALTH_CHECK')`:
 * seventy-one monitor cases failed at once, on a production change that was
 * correct. That is the good version of this bug. The bad version is a test that
 * keeps passing while the production path it claims to cover has gone — which is
 * what a spread would do for any future method a test does not happen to
 * exercise.
 *
 * Assigning over a method shadows it with an own property, so an override still
 * wins; everything not named here is the real adapter's own behaviour.
 */
export function adapterWith(
  type: ProviderType,
  overrides: Partial<ProviderConnectionAdapter>,
): ProviderConnectionAdapter {
  return Object.assign(providerAdapter(type), overrides);
}

/**
 * Records a successful connection test against the panel's CURRENT identity,
 * without a socket.
 *
 * `setStatus` refuses `DISABLED -> ACTIVE` unless a recent probe vouches for
 * what the panel is now, which is the Phase 6B rule and the thing most of these
 * suites are not about. A test whose subject is the schedule, the health
 * projection or the operations log should not have to stand up a fake panel to
 * get past it.
 *
 * The identity comes from `connectionIdentityOf` — the PRODUCTION function the
 * prober uses — rather than a string assembled here. A hand-written digest would
 * be a second opinion about what a validation covers, and would go on passing
 * after the real one changed.
 *
 * It writes a HEALTHY row, which is also what a real successful probe writes.
 * Suites that are about the gate itself do not use this: they drive the real
 * probe, or they assert the refusal.
 */
export async function validatePanelConnection(
  container: Container,
  scope: TenantContext,
  panelId: string,
): Promise<void> {
  const repository = new DrizzlePanelRepository(container.database.db);
  const view = await repository.find(scope, panelId);
  if (view === null) throw new Error(`no panel ${panelId} to validate`);
  const identity = connectionIdentityOf({
    providerType: view.panel.providerType,
    baseUrl: view.panel.baseUrl,
    activation: view.panel.activation,
    usernameSetAt: view.credentials.usernameSetAt,
    passwordSetAt: view.credentials.passwordSetAt,
    apiTokenSetAt: view.credentials.apiTokenSetAt,
  });
  await container.uow.run(scope, (tx) =>
    repository.recordHealth(
      scope,
      panelId,
      {
        state: 'HEALTHY',
        checkedAt: container.clock.now(),
        latencyMs: 3,
        failure: null,
        statusCode: 200,
        providerVersion: null,
        announcedCapabilities: [],
        lastHealthyAt: container.clock.now(),
      },
      identity,
      tx,
    ),
  );
}

/**
 * The activation each provider needs before a panel of that type may be sold.
 *
 * Built from `PANEL_ACTIVATION_SCHEMAS`'s own shapes rather than hand-written
 * JSON, so a provider whose required configuration changes breaks this map
 * instead of silently producing fixtures that the sale evaluator will refuse.
 * `rickpanel` gets `{}` because it genuinely needs nothing — see
 * `docs/rickpanel-adapter-audit.md`.
 */
const SELLABLE_ACTIVATION: Readonly<Record<ProviderType, unknown>> = {
  marzban: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS_TCP'] } },
  rickpanel: {},
  sanaei: { subscriptionDomain: 'sub.example.test', inboundId: 1 },
  // R10 C2: a bridge needs nothing configured; the timeout is optional.
  custom: {},
};

/**
 * A fixture panel that could actually deliver what it is sold for.
 *
 * ## Why this exists
 *
 * Most suites create a panel with a raw `INSERT INTO panels`, because their
 * subject is an order, a payment or a reminder rather than a panel. Until this
 * hotfix that was harmless: `decideEligibility` asked about status, health and
 * capacity, and a bare row passed all three.
 *
 * It no longer does, and that is the fix. A row with no credentials, no
 * activation and no probe is a panel that cannot create an account — which is
 * exactly the shape of the production panel behind order `01a0c54b`, and the
 * catalogue must now refuse it. A fixture describing such a panel and expecting
 * a sale to succeed is a fixture describing the bug.
 *
 * So this makes the fixture TRUE rather than making the rule lenient: it sets
 * the credential timestamps the provider's shape requires, writes an activation
 * that parses against that provider's own schema, and records a successful
 * connection test bound to the identity all of that produces.
 *
 * It writes CIPHERTEXT placeholders and not real secrets. Nothing here dials a
 * panel: `decideEligibility` reads only the three set-at timestamps, which is
 * the whole point of the repository projection never selecting a ciphertext.
 * A suite that actually connects builds its panel through `PanelService`.
 */
export async function makePanelSellable(
  container: Container,
  scope: TenantContext,
  panelId: string,
): Promise<void> {
  const db = container.database.db;
  const rows = await db.execute<{ provider_type: string }>(
    sql`SELECT provider_type FROM panels WHERE id = ${panelId} AND tenant_id = ${scope.tenantId}`,
  );
  const providerType = rows.rows[0]?.provider_type;
  if (providerType === undefined) throw new Error(`no panel ${panelId} to make sellable`);
  if (!isProviderType(providerType)) {
    throw new Error(`panel ${panelId} names a provider this release does not know`);
  }

  await db.execute(sql`
    UPDATE panels SET activation = ${JSON.stringify(SELLABLE_ACTIVATION[providerType])}::jsonb
    WHERE id = ${panelId} AND tenant_id = ${scope.tenantId}`);

  /*
   * Both timestamps, whatever the provider's shape asks for. Setting only the
   * two `USERNAME_PASSWORD` needs would leave a `TOKEN_OR_USERNAME_PASSWORD`
   * provider satisfied by accident rather than on purpose, and the next provider
   * added would inherit the accident.
   */
  await db.execute(sql`
    INSERT INTO panel_credentials (
      panel_id, tenant_id,
      username_ciphertext, username_key_id, username_set_at,
      password_ciphertext, password_key_id, password_set_at,
      api_token_ciphertext, api_token_key_id, api_token_set_at)
    VALUES (
      ${panelId}, ${scope.tenantId},
      'fixture-not-a-real-ciphertext', 'fixture', now(),
      'fixture-not-a-real-ciphertext', 'fixture', now(),
      'fixture-not-a-real-ciphertext', 'fixture', now())
    ON CONFLICT (panel_id) DO UPDATE SET
      username_set_at = now(), password_set_at = now(), api_token_set_at = now()`);

  // LAST, and it has to be: the identity a probe validates covers the activation
  // and the three timestamps, so a validation recorded before them would be
  // stale the moment they were written — which is the rule this hotfix adds.
  await validatePanelConnection(container, scope, panelId);
}

/**
 * The administrator's own password, added where the route asks for it again (W16). A suite about
 * something else posts through this; `step-up-http.test.ts` is about the question itself.
 */
export function withStepUp(path: string, payload: unknown, password: string): unknown {
  return /\/(credential|webhook-secret|verify-key|endpoint|wallet\/adjust)$/u.test(path)
    ? { ...(payload as Record<string, unknown>), stepUp: { password } }
    : payload;
}
