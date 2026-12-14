import assert from 'node:assert/strict';
import {
  EMPTY_PRODUCT_DISPLAY,
  money,
  type BotInstanceId,
  type CorrelationId,
  type ProductCategoryId,
  type ProductId,
  type TenantId,
} from '@nexa/contracts';
import { createContainer } from '../../apps/api/src/container';
import { loadConfig } from '../../apps/api/src/infrastructure/config/load-config';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';

// Run the actual payment and fulfillment services against the disposable load fixture.
const config = loadConfig();
assert.equal(process.env.LOAD_PILOT_COMMERCE, '1');
const ownerDb = new URL(config.DATABASE_URL);
assert(config.DATABASE_APP_URL);
const appDb = new URL(config.DATABASE_APP_URL);
assert.equal(ownerDb.protocol, 'postgres:');
assert.equal(appDb.protocol, ownerDb.protocol);
assert.equal(appDb.host, ownerDb.host);
assert.equal(appDb.pathname, ownerDb.pathname);
assert.equal(appDb.username, 'nexa_app');
assert.equal(ownerDb.username, 'nexa');
assert([ownerDb, appDb].every((url) => url.search === '' && url.hash === ''));
assert.equal(ownerDb.hostname, '127.0.0.1');
assert.equal(ownerDb.pathname, '/nexa_test_pilot');
assert.equal(new URL(config.REDIS_URL).hostname, '127.0.0.1');
assert.equal(new URL(config.TELEGRAM_API_BASE_URL).hostname, '127.0.0.1');
assert.equal(Reflect.get(globalThis, Symbol.for('nexa.load.support.loopback')), true);

const harnessModule = await import('../../tests/integration/harness');
const { adminActorFor, createAdmin, validatePanelConnection } = (
  'adminActorFor' in harnessModule
    ? harnessModule
    : (harnessModule as { default: typeof harnessModule }).default
) as typeof harnessModule;
const fakePanelModule = await import('../../tests/support/fake-3xui');
const { CANARY, startFake3xUi } = (
  'startFake3xUi' in fakePanelModule
    ? fakePanelModule
    : (fakePanelModule as { default: typeof fakePanelModule }).default
) as typeof fakePanelModule;
const scope = { tenantId: SEED_IDS.tenantA as TenantId, botInstanceId: null };
const bot = SEED_IDS.botA1 as BotInstanceId;
const actor = {
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:installed-pilot-commerce',
  surface: 'TELEGRAM',
  correlationId: 'installed-pilot-commerce' as CorrelationId,
} as const;
const panel = await startFake3xUi({ host: '127.0.0.2' });
const container = createContainer(config, 'provisioner');
try {
  assert.equal(await container.database.scopeEnforcement(), 'enforcing');
  container.setInstallationTenant(scope.tenantId);
  const owner = adminActorFor(
    await createAdmin(container, scope, { username: 'pilot-commerce-owner', roleKeys: ['owner'] }),
  );
  const created = await container.panels.create(scope, owner, {
    name: 'Installed pilot panel',
    providerType: 'sanaei',
    baseUrl: panel.baseUrl,
    credentials: { username: CANARY.username, password: CANARY.password },
    activation: { subscriptionDomain: 'pilot-subscription.example.test', inboundId: 1 },
    idempotencyKey: 'installed-pilot-panel',
  });
  await withDatabaseScope(scope, () =>
    validatePanelConnection(container, scope, created.view.panel.id),
  );
  const products = new DrizzleProductRepository(container.database.db);
  const product = await withDatabaseScope(scope, () =>
    products.create(scope, {
      id: container.ids.uuid() as ProductId,
      draft: {
        title: 'Installed pilot fulfillment',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 100,
        panelId: created.view.panel.id,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: 2 },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: container.clock.now(),
    }),
  );
  await withDatabaseScope(scope, () =>
    products.setStatus(scope, product.id, 'INACTIVE', 'ACTIVE', container.clock.now()),
  );
  const resolved = await container.customers.resolveFromUpdate(scope, actor, {
    intake: 'INTERNAL',
    idempotencyKey: 'installed-pilot-customer',
    telegramUserId: '910910',
    from: { id: 910910, first_name: 'Pilot' },
    botInstanceId: bot,
  });
  const customerId = resolved.customer.id;
  const draft = await container.orders.createDraft(scope, actor, {
    idempotencyKey: 'installed-pilot-draft',
    customerId,
    productId: product.id,
  });
  const confirmed = await container.orders.confirm(scope, actor, {
    idempotencyKey: 'installed-pilot-confirm',
    customerId,
    orderId: draft.id,
  });
  await container.wallet.adjust(scope, owner, customerId, {
    idempotencyKey: 'installed-pilot-credit',
    direction: 'CREDIT',
    amountMinor: 1_000_000n,
    currency: 'IRT',
    note: 'Disposable synthetic wallet funding',
  });
  const { payment } = await container.payments.settleFromWallet(scope, actor, customerId, {
    idempotencyKey: 'installed-pilot-pay',
    orderId: confirmed.id,
  });
  assert.equal(payment.state, 'CONFIRMED');
  await container.provisionerLoop.tick();
  const services = new DrizzleServiceRepository(container.database.db);
  const service = await withDatabaseScope(scope, () => services.findByOrderId(scope, confirmed.id));
  assert.equal(service?.state, 'ACTIVE');
  assert.equal(service.deliveryState, 'DELIVERED');
  assert.equal(service.deliveryAttempts, 1);
  assert.equal(
    panel.requests.filter(({ path }) => path.includes('panel/api/clients/add')).length,
    1,
  );
} finally {
  await container.shutdown();
  await panel.close();
}
