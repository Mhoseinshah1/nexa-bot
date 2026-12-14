/**
 * Fixture for the load harness (scripts/load/run.mjs): N tenants, each with its own bot
 * instance (own token, own derived webhook secret), a sellable panel, one product, a
 * payment destination and the payment routes; one owner administrator on the installation
 * tenant; and K extra customers on the installation tenant for the broadcast audience.
 *
 * Run by run.mjs through apps/api/node_modules/.bin/tsx. LOAD-TEST DATABASES ONLY: it
 * refuses a database whose name has no `load` or `test` marker, and it never talks to
 * Telegram. It reuses the repository's own seed (tenants A/B, their bots and payment rows)
 * and the integration harness's fixtures (a sellable panel, a seeded administrator), then
 * adds the extra tenants the same way the seed adds its own.
 *
 *   tsx scripts/load/setup.mts --tenants 50 --audience 50000 --out fixture.json
 *   env: DATABASE_URL, SECRETS_KEK + SECRETS_KEK_ID (the keyring the API process will use),
 *        TELEGRAM_WEBHOOK_SECRET (the installation secret the per-bot secrets derive from)
 */
import { writeFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import {
  money,
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  systemJobActor,
  type BotInstanceId,
  type CorrelationId,
  type ProductCategoryId,
  type ProductId,
  type TenantId,
} from '@nexa/contracts';
import { EMPTY_PRODUCT_DISPLAY } from '@nexa/contracts';
import { loadConfig } from '../../apps/api/src/infrastructure/config/load-config';
import { createContainer } from '../../apps/api/src/container';
import { runMigrations } from '../../apps/api/src/infrastructure/persistence/migrate';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { perBotWebhookSecret } from '../../apps/api/src/modules/platform/tenancy/application/webhook-secret';
import {
  botInstances,
  paymentAccounts,
  productCategories,
  tenants,
} from '../../apps/api/src/infrastructure/persistence/schema';
// The harness is a CommonJS module to Node (no "type" at the root), so its named exports
// arrive under `default` when it is imported from this ES module.
const harnessModule = await import('../../tests/integration/harness');
const { createAdmin, makePanelSellable, resetDatabase } = (
  'createAdmin' in harnessModule
    ? harnessModule
    : (harnessModule as { default: typeof harnessModule }).default
) as typeof harnessModule;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] !== undefined
    ? (process.argv[at + 1] as string)
    : fallback;
}

const config = loadConfig(process.env);
const databaseName = new URL(config.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(^|[_-])(load|test)/i.test(databaseName)) {
  throw new Error(
    `refusing database "${databaseName}": a load-test database name starts a word with "load" or "test"`,
  );
}
const tenantCount = Number(arg('tenants', '50'));
const audience = Number(arg('audience', '50000'));
const supportJobs = Number(arg('support-jobs', '0'));
const equalSupportDemand = arg('equal-support-demand', 'false') === 'true';
const assistOnly = process.env.LOAD_FIXTURE_ASSIST_ONLY === '1';
const out = arg('out', 'fixture.json');
if (!Number.isInteger(tenantCount) || tenantCount < 1) throw new Error('--tenants must be >= 1');
if (!Number.isInteger(audience) || audience < 0) throw new Error('--audience must be >= 0');
if (
  !Number.isInteger(supportJobs) ||
  supportJobs < 0 ||
  supportJobs > 2000 ||
  (supportJobs > 0 && (tenantCount < 2 || supportJobs < tenantCount * 2))
)
  throw new Error(
    'Support load requires at least twice as many jobs as tenants, up to 2,000 total',
  );
if (
  supportJobs > 0 &&
  (new URL(config.DATABASE_URL).hostname !== '127.0.0.1' ||
    new URL(config.REDIS_URL).hostname !== '127.0.0.1' ||
    Reflect.get(globalThis, Symbol.for('nexa.load.support.loopback')) !== true)
)
  throw new Error('Start the support fixture through the guarded local load runner');

const ADMIN_USERNAME = 'load-owner';
const ADMIN_PASSWORD = 'load-test-owner-password';

await runMigrations(config.DATABASE_URL);
const container = createContainer(config, 'worker');
const db = container.database.db;

// Idempotent: a re-run on the same database drops the previous load rows first, so the
// fixture is the same every time. The tables are the load database's own.
await resetDatabase(db);
if (supportJobs > 0) {
  // The commerce fixture reset omits the assistant's installation-local state.
  // A new benchmark must start with empty capacity, budget, and price records.
  await db.execute(sql`TRUNCATE TABLE support_ai_slots, support_ai_budget_reservations,
    support_ai_budget_periods, support_ai_budget_control, support_ai_model_prices`);
}
await seed(db, container.cipher);

const primary = SEED_IDS.tenantA;
const secretMaster = config.TELEGRAM_WEBHOOK_SECRET;
if (secretMaster === '') throw new Error('TELEGRAM_WEBHOOK_SECRET must be set');

interface FixtureTenant {
  index: number;
  tenantId: string;
  botInstanceId: string;
  botToken: string;
  webhookSecret: string;
  productId: string;
  support?: { connectionId: string; firstCustomerId: number; jobs: number };
}
const fixtureTenants: FixtureTenant[] = [];

const encryptedToken = (token: string, tenantId: string, botId: string) => {
  const sealed = container.cipher.encrypt(token, {
    purpose: 'bot_instance.token',
    tenantId,
    entityId: botId,
  });
  return { tokenCiphertext: sealed.ciphertext, tokenKeyId: sealed.keyId };
};

async function product(tenantId: string, categoryId: string, panelId: string): Promise<string> {
  const repository = new DrizzleProductRepository(db);
  const scope = { tenantId: tenantId as never, botInstanceId: null };
  const now = container.clock.now();
  const created = await repository.create(scope, {
    id: container.ids.uuid() as ProductId,
    draft: {
      title: 'Load plan',
      description: null,
      audience: 'EVERYONE',
      sortOrder: 10,
      panelId: panelId as never,
      categoryId: categoryId as ProductCategoryId,
      specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: 2 },
      price: money(250_000n, 'IRT'),
      display: EMPTY_PRODUCT_DISPLAY,
    },
    now,
  });
  await repository.setStatus(scope, created.id, 'INACTIVE', 'ACTIVE', now);
  return created.id;
}

async function panel(tenantId: string, label: string): Promise<string> {
  const id = container.ids.uuid();
  await db.execute(sql`
    INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
    VALUES (${id}, ${tenantId}, ${label}, 'sanaei', 'https://panel.example.test', 'ACTIVE')`);
  await makePanelSellable(container, { tenantId: tenantId as never, botInstanceId: null }, id);
  return id;
}

async function prepareSupport(tenant: FixtureTenant): Promise<void> {
  const { index, tenantId, botInstanceId, botToken } = tenant;
  const hotJobs = equalSupportDemand ? 0 : Math.floor(supportJobs / 2);
  const distributedJobs = supportJobs - hotJobs;
  const distributedTenants = equalSupportDemand ? tenantCount : tenantCount - 1;
  const distributedIndex = equalSupportDemand ? index : index - 1;
  const jobs =
    !equalSupportDemand && index === 0
      ? hotJobs
      : Math.floor(distributedJobs / distributedTenants) +
        Number(distributedIndex < distributedJobs % distributedTenants);
  const connectionId = `nexa-load-business-${index}`;
  const ownerTelegramUserId = String(4_000_000 + index);
  const firstCustomerId = 3_000_000 + index * 10_000;
  const longStall =
    process.env['LOAD_SUPPORT_STALL'] === '1' || process.env['LOAD_SUPPORT_STALL_CONTROL'] === '1';
  const timeoutMs = index === 1 && longStall ? 120_000 : 15_000;
  const now = container.clock.now();
  const scope = { tenantId: tenantId as TenantId, botInstanceId: botInstanceId as BotInstanceId };

  await db.execute(sql`UPDATE bot_instances SET telegram_bot_id = ${botToken.split(':')[0]}
    WHERE tenant_id = ${tenantId} AND id = ${botInstanceId}`);
  await db.execute(sql`INSERT INTO support_ai_configs
    (tenant_id, mode, primary_provider, primary_model, timeout_ms, max_output_chars, cooldown_seconds, settle_delay_seconds, auto_topics)
    VALUES (${tenantId}, ${assistOnly ? 'ASSIST_ONLY' : 'AUTO_REPLY_SAFE'}, 'OPENAI',
      'gpt-4.1-2025-04-14', ${timeoutMs}, 1000, 0, 3,
      ${assistOnly ? sql`ARRAY[]::text[]` : sql`ARRAY['GREETING']`})`);
  const budget = SUPPORT_AI_BUDGET_SETTING_KEYS;
  await db.execute(sql`INSERT INTO setting_values (id, tenant_id, setting_key, value)
    VALUES (gen_random_uuid(), ${tenantId}, ${budget.required}, 'true'::jsonb),
      (gen_random_uuid(), ${tenantId}, ${budget.day}, '1000000000'::jsonb),
      (gen_random_uuid(), ${tenantId}, ${budget.month}, '1000000000'::jsonb)
    ON CONFLICT (tenant_id, setting_key) DO UPDATE SET value = EXCLUDED.value`);
  const credentialId = container.ids.uuid();
  const key = container.cipher.encrypt(`nexa-synthetic-capacity-${index}`, {
    purpose: 'support_ai_provider.api_key',
    tenantId,
    entityId: credentialId,
  });
  await db.execute(sql`INSERT INTO support_ai_provider_credentials
    (id, tenant_id, provider, api_key_ciphertext, api_key_key_id, api_key_set_at)
    VALUES (${credentialId}, ${tenantId}, 'OPENAI', ${key.ciphertext}, ${key.keyId}, ${now})`);
  await container.businessConnections.applyReport(
    scope,
    systemJobActor('load-support', `load-support-${index}` as CorrelationId),
    {
      idempotencyKey: `load-support-${index}`,
      botInstanceId,
      report: {
        connectionId,
        ownerTelegramUserId,
        ownerUserChatId: ownerTelegramUserId,
        isEnabled: true,
        rights: ['can_reply'],
        connectedAt: now,
      },
    },
  );
  await db.execute(sql`INSERT INTO customers (id, tenant_id, telegram_user_id, status, first_bot_instance_id)
    SELECT gen_random_uuid(), ${tenantId}, (${firstCustomerId}::int + i)::text, 'ACTIVE', ${botInstanceId}
    FROM generate_series(0, ${jobs - 1}) AS i`);
  tenant.support = { connectionId, firstCustomerId, jobs };
}

for (let index = 0; index < tenantCount; index += 1) {
  let tenantId: string;
  let botId: string;
  let categoryId: string;
  const token = `${String(700000 + index)}:load-token-${String(index).padStart(4, '0')}`;
  if (index === 0) {
    // The installation tenant: the seed's primary and its ACTIVE bot.
    tenantId = primary;
    botId = SEED_IDS.botA1;
    categoryId = SEED_IDS.categoryA;
    await db.execute(
      sql`UPDATE bot_instances SET token_ciphertext = ${encryptedToken(token, tenantId, botId).tokenCiphertext},
            token_key_id = ${encryptedToken(token, tenantId, botId).tokenKeyId} WHERE id = ${botId}`,
    );
  } else {
    tenantId = container.ids.uuid();
    botId = container.ids.uuid();
    categoryId = container.ids.uuid();
    const slug = `load-${String(index).padStart(3, '0')}`;
    await db.insert(tenants).values({
      id: tenantId,
      kind: 'RESELLER_BOT',
      parentTenantId: primary,
      slug,
      displayName: `Load tenant ${String(index)}`,
      status: 'ACTIVE',
      locale: 'fa',
      displayTimezone: 'Asia/Tehran',
      calendar: 'jalali',
      currency: 'IRT',
    });
    await db.insert(botInstances).values({
      id: botId,
      tenantId,
      username: `${slug.replace('-', '_')}_bot`,
      status: 'ACTIVE',
      ...encryptedToken(token, tenantId, botId),
    });
    await db
      .insert(productCategories)
      .values({ id: categoryId, tenantId, name: 'عمومی', sortOrder: 0 });
    await db.insert(paymentAccounts).values({
      id: container.ids.uuid(),
      tenantId,
      label: 'Load card',
      bankName: 'بانک ملی ایران',
      holderName: 'Load Store',
      cardNumber: '6037991234567893',
      iban: null,
      enabled: true,
      isDefault: true,
      sortOrder: 0,
    });
    // The routes exactly as the seed gives tenant A: copied from its rows.
    await db.execute(sql`
      INSERT INTO payment_gateways (tenant_id, provider, status, bounds_currency)
      SELECT ${tenantId}, provider, status, bounds_currency FROM payment_gateways WHERE tenant_id = ${primary}`);
  }
  const panelId = await panel(tenantId, `Load panel ${String(index)}`);
  fixtureTenants.push({
    index,
    tenantId,
    botInstanceId: botId,
    botToken: token,
    webhookSecret: perBotWebhookSecret(secretMaster, botId),
    productId: await product(tenantId, categoryId, panelId),
  });
}
if (supportJobs > 0) {
  await db.execute(sql`INSERT INTO support_ai_model_prices
    (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
    VALUES (gen_random_uuid(), 'OPENAI', 'gpt-4.1-2025-04-14', now() - interval '1 day', 1000000, 2000000)`);
  for (const tenant of fixtureTenants) await prepareSupport(tenant);
}

// One owner on the installation tenant: the broadcast is launched through the admin API.
await createAdmin(
  container,
  { tenantId: primary as never, botInstanceId: null },
  {
    username: ADMIN_USERNAME,
    password: ADMIN_PASSWORD,
    roleKeys: ['owner'],
  },
);

// The broadcast audience: `audience` ACTIVE customers on the installation tenant's bot.
// Telegram ids 10_000_000+ never collide with the virtual customers (900_000_000+).
if (audience > 0) {
  await db.execute(sql`
    INSERT INTO customers (id, tenant_id, telegram_user_id, status, first_bot_instance_id,
                           first_seen_at, first_name, created_at)
    SELECT ('01900000-0000-7000-8000-' || lpad(to_hex(g), 12, '0'))::uuid, ${primary}, (10000000 + g)::text, 'ACTIVE', ${SEED_IDS.botA1},
           now() - interval '30 days', 'aud' || g::text, now() - interval '30 days'
    FROM generate_series(1, ${audience}) AS g`);
}
await db.execute(sql`ANALYZE`);

writeFileSync(
  out,
  JSON.stringify(
    {
      database: databaseName,
      createdAt: new Date().toISOString(),
      installationTenantId: primary,
      admin: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      audience,
      tenants: fixtureTenants,
    },
    null,
    2,
  ),
);
process.stderr.write(
  `fixture: ${String(tenantCount)} tenants, ${String(audience)} audience customers -> ${out}\n`,
);
await container.shutdown();
process.exit(0);
