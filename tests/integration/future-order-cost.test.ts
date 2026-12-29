import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  FUTURE_COST_RULES_SETTING,
  money,
  systemJobActor,
  type BotInstanceId,
  type CorrelationId,
  type FutureCostRules,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { CostCaptureService } from '../../apps/api/src/modules/commerce/costs/application/cost-capture.service';
import { DrizzleCostRepository } from '../../apps/api/src/modules/commerce/costs/infrastructure/drizzle-cost.repository';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
}, 240_000);
beforeEach(async () => ctx.reset());
afterAll(async () => ctx?.close());

it('requires more than settings.edit to enable estimates and audits the denial', async () => {
  const { container: c } = ctx;
  const db = c.database.db;
  const role = c.ids.uuid();
  const editor = await createAdmin(c, tenantA, { username: 'cost-settings-editor' });
  await db.execute(sql`INSERT INTO roles (id,tenant_id,key,name,is_system)
    VALUES (${role},${tenantA.tenantId},'future_cost_editor','future_cost_editor',false)`);
  await db.execute(sql`INSERT INTO role_permissions (tenant_id,role_id,permission_key)
    VALUES (${tenantA.tenantId},${role},'settings.edit')`);
  await db.execute(sql`INSERT INTO admin_roles (tenant_id,admin_id,role_id)
    VALUES (${tenantA.tenantId},${editor.id},${role})`);
  await expect(
    c.settingsService.set(tenantA, adminActorFor(editor), {
      key: FUTURE_COST_RULES_SETTING,
      value: { sales: true, time: true, trial: true, gift: true, rateToman: 3000 },
      expectedVersion: null,
      idempotencyKey: 'future-cost-denied',
    }),
  ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
  const audit =
    await db.execute(sql`SELECT result FROM audit_logs WHERE tenant_id=${tenantA.tenantId}
    AND action='settings.set' AND entity_id=${FUTURE_COST_RULES_SETTING} AND result='DENIED'`);
  expect(audit.rows).toHaveLength(1);
});

it('captures only the new native order, preserving prior imports and the first estimate', async () => {
  const { container: c } = ctx;
  const owner = adminActorFor(
    await createAdmin(c, tenantA, { username: 'future-cost-owner', roleKeys: ['owner'] }),
  );
  const value = { sales: true, time: true, trial: true, gift: true, rateToman: 3000 };
  await expect(
    c.settingsService.set(tenantA, owner, {
      key: FUTURE_COST_RULES_SETTING,
      expectedVersion: null,
      idempotencyKey: 'future-cost-settings',
      value,
    }),
  ).resolves.toMatchObject({ changed: true });
  const bot = SEED_IDS.botA1 as BotInstanceId;
  const { customer } = await c.customers.resolveFromUpdate(
    tenantA,
    systemJobActor('telegram-update:costs', 'future-cost' as CorrelationId),
    {
      intake: 'INTERNAL',
      idempotencyKey: 'future-cost-customer',
      telegramUserId: '970002',
      from: { id: 970002, first_name: 'تست' },
      botInstanceId: bot,
    },
  );
  const panel = c.ids.uuid() as PanelId;
  const db = c.database.db;
  await db.execute(sql`INSERT INTO panels (id,tenant_id,name,provider_type,base_url,status)
    VALUES (${panel},${tenantA.tenantId},'Cost panel','sanaei','https://panel.example.test','ACTIVE')`);
  const product = await new DrizzleProductRepository(db).create(tenantA, {
    id: c.ids.uuid() as ProductId,
    draft: {
      title: 'محصول',
      description: 'تست',
      audience: 'EVERYONE',
      sortOrder: 1,
      panelId: panel,
      categoryId: SEED_IDS.categoryA as ProductCategoryId,
      specification: { durationDays: 30, trafficBytes: 5368709120n, deviceLimit: 2 },
      price: money(10000n, 'IRT'),
      display: EMPTY_PRODUCT_DISPLAY,
    },
    now: c.clock.now(),
  });
  const put = async (purpose: string, source = 'NEXA', origin = 'STANDARD') => {
    const id = c.ids.uuid();
    const price = purpose === 'TRIAL' ? 0 : 10000;
    await db.execute(sql`INSERT INTO orders (id,tenant_id,customer_id,state,purpose,product_id,panel_id,line_title,
        line_duration_days,line_traffic_bytes,line_quantity,line_unit_price_amount,subtotal_amount,
        discount_amount,total_amount,currency,quote,confirmed_at,settled_at,created_at,origin,source,source_ref)
      VALUES (${id},${tenantA.tenantId},${customer.id},'PAID',${purpose},${purpose === 'TRIAL' ? null : product.id},${panel},'Order',
        30,${purpose === 'ADD_TIME' ? 0 : 536870912},1,${price},${price},0,${price},'IRT','{}'::jsonb,
        now(),now(),now(),${origin},${source},${source === 'NEXA' ? null : id})`);
    return id;
  };
  const imported = await put('NEW_SERVICE', 'MIRZA');
  const historic = await put('NEW_SERVICE', 'MIRZA', 'LEGACY_HISTORY');
  const renewal = await put('RENEW');
  const trial = await put('TRIAL');
  const time = await put('ADD_TIME');
  const error = vi.fn();
  const repo = new DrizzleCostRepository(db);
  const capture = new CostCaptureService({
    repository: repo,
    logger: { error },
    uow: c.uow,
    fx: { quoteFor: vi.fn() },
    futureRules: (scope, tx) =>
      c.settingsResolver.valueOf<FutureCostRules>(scope, FUTURE_COST_RULES_SETTING, tx),
  });
  const now = c.clock.now();
  await c.uow.run(tenantA, async (tx) => {
    for (const id of [imported, historic, renewal, time, trial, renewal])
      await capture.orderSettled(tenantA, id, now, tx);
    expect(await repo.nativeGiftOrder(tenantA, imported, tx)).toBe(false);
    expect(await repo.nativeGiftOrder(tenantA, renewal, tx)).toBe(true);
    await capture.trialDelivered(tenantA, trial, now, tx);
  });
  expect(error).not.toHaveBeenCalled();
  expect(await repo.snapshot(tenantB, renewal)).toBeNull();
  for (const id of [imported, historic]) expect(await repo.snapshot(tenantA, id)).toBeNull();
  for (const id of [renewal, trial, time]) {
    const saved = await repo.snapshot(tenantA, id);
    expect(saved?.status).toBe('RECORDED');
    expect(saved?.lines).toHaveLength(1);
    expect(saved?.lines[0]).toMatchObject({
      source: 'TRAFFIC_SETTING',
      basis: id === time ? 'PER_ORDER' : 'PER_GB',
      converted: id === time ? 0n : 1500n,
    });
  }
}, 120_000);
