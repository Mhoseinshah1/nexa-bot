import { createHmac, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  DIGITAL_INVENTORY_PATH,
  MINIAPP_API_PREFIX,
  MINIAPP_ROUTES,
  SESSION_COOKIE_NAME,
  VIRTUAL_SERVICES_FLAG,
  miniAppPath,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { DrizzleDigitalInventory } from '../../apps/api/src/modules/commerce/digital-inventory/infrastructure/drizzle-digital-inventory';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  SEED_IDS,
  tenantA,
  testConfig,
} from './harness';

const ORIGIN = 'https://admin.example.test';
const STOCK = `${API_PREFIX}${DIGITAL_INVENTORY_PATH}`;
const SAMPLE = 'SYNTHETIC-only-abc-12345';

function initDataFor(id: number, bot: '1' | '2') {
  const values = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `test-${id}-${randomUUID()}`,
    user: JSON.stringify({ id, first_name: 'Synthetic' }),
  };
  const secret = createHmac('sha256', 'WebAppData')
    .update(`000000:seed-token-acme-${bot}`)
    .digest();
  const hash = createHmac('sha256', secret)
    .update(
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n'),
    )
    .digest('hex');
  return new URLSearchParams({ ...values, hash }).toString();
}

describe('digital inventory against application-role RLS', () => {
  let api: ApiApp;
  let ownerCookie: string;
  let owner: ReturnType<typeof adminActorFor>;
  let variant: string;
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    const config = testConfig();
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);
  afterAll(async () => api?.close());

  async function seedVariant(tenantId: string): Promise<string> {
    const db = api.container.database.db;
    const [category, product, id] = [randomUUID(), randomUUID(), randomUUID()];
    await db.execute(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
      VALUES (${tenantId}, ${category}, 'Synthetic', now())`);
    await db.execute(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
      VALUES (${tenantId}, ${product}, ${category}, 'Synthetic', now())`);
    await db.execute(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount, currency, fulfillment_plan, created_at)
      VALUES (${tenantId}, ${id}, ${product}, 'Synthetic', 100, 'IRT', '{}', now())`);
    return id;
  }

  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(api.container, tenantA, {
        username: 'inventory-owner',
        roleKeys: ['owner'],
      }),
    );
    ownerCookie = await cookieFor('inventory-owner');
    variant = await seedVariant(SEED_IDS.tenantA);
  });

  async function cookieFor(username: string): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username, password: 'a-perfectly-fine-password' },
    });
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie'] ?? ''),
    );
    expect(match, response.body).not.toBeNull();
    return `${SESSION_COOKIE_NAME}=${match?.[1]}`;
  }

  function post(path: string, payload: unknown, cookie = ownerCookie) {
    return inject({
      method: 'POST',
      url: `${STOCK}${path}`,
      headers: { origin: ORIGIN, cookie },
      payload,
    });
  }

  async function preview(codes: string[]) {
    const response = await post('/preview', { variantId: variant, codes, expiresAt: null });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.body).not.toContain(SAMPLE);
    return response.json() as { previewId: string; newCount: number; duplicateCount: number };
  }

  it('commits at most one legacy page per request and resumes from pending rows', async () => {
    const db = api.container.database.db;
    const rows = Array.from({ length: 201 }, (_, i) => {
      const id = randomUUID();
      const sealed = api.container.cipher.encrypt('legacy-' + i, {
        purpose: 'digital_inventory.code',
        tenantId: tenantA.tenantId,
        entityId: id,
      });
      return sql`(${tenantA.tenantId}, ${id}, ${variant}, 'ALLOCATED', ${sealed.ciphertext}, ${sealed.keyId}, now())`;
    });
    await db.execute(sql`INSERT INTO dp_inventory_items
      (tenant_id, id, variant_id, state, code_ciphertext, code_key_id, created_at)
      VALUES ${sql.join(rows, sql`,`)}`);
    const first = await post('/preview', { variantId: variant, codes: [SAMPLE], expiresAt: null });
    expect(first.statusCode, first.body).toBe(409);
    expect(first.body).toContain('INVENTORY_INDEX_PROGRESS');
    expect(first.body).not.toContain(SAMPLE);
    const count = async () =>
      (
        await db.execute(
          sql`SELECT count(code_digest)::int AS indexed FROM dp_inventory_items WHERE variant_id=${variant} AND state='ALLOCATED'`,
        )
      ).rows[0];
    expect(await count()).toMatchObject({ indexed: 200 });
    expect(await preview(['legacy-200', 'legacy-0', SAMPLE])).toMatchObject({
      newCount: 1,
      duplicateCount: 2,
    });
    expect(await count()).toMatchObject({ indexed: 201 });
    // Each adapter method issues one query. Compare a populated and an empty variant.
    const empty = await seedVariant(SEED_IDS.tenantA);
    const pending = vi.spyOn(DrizzleDigitalInventory.prototype, 'unindexed');
    const lookup = vi.spyOn(DrizzleDigitalInventory.prototype, 'existing');
    try {
      for (const variantId of [empty, variant]) {
        const response = await post('/preview', { variantId, codes: [SAMPLE], expiresAt: null });
        expect(response.statusCode, response.body).toBe(201);
        expect(pending).toHaveBeenCalledTimes(2);
        expect(lookup).toHaveBeenCalledTimes(1);
        pending.mockClear();
        lookup.mockClear();
      }
    } finally {
      pending.mockRestore();
      lookup.mockRestore();
    }
  });

  it('indexes legacy sold stock once and looks up duplicates without opening stock again', async () => {
    const db = api.container.database.db;
    const id = randomUUID();
    const sealed = api.container.cipher.encrypt(SAMPLE, {
      purpose: 'digital_inventory.code',
      tenantId: tenantA.tenantId,
      entityId: id,
    });
    await db.execute(sql`INSERT INTO dp_inventory_items
      (tenant_id, id, variant_id, state, code_ciphertext, code_key_id, created_at)
      VALUES (${tenantA.tenantId}, ${id}, ${variant}, 'ALLOCATED', ${sealed.ciphertext}, ${sealed.keyId}, now())`);
    expect(await preview([SAMPLE])).toMatchObject({ newCount: 0, duplicateCount: 1 });
    const check = await db.execute(
      sql`SELECT length(code_digest) AS size FROM dp_inventory_items WHERE id=${id}`,
    );
    expect(check.rows[0]).toMatchObject({ size: 64 });
    await db.execute(
      sql`UPDATE dp_inventory_items SET code_ciphertext='unreadable' WHERE id=${id}`,
    );
    expect(await preview([SAMPLE, 'new-code', 'new-code'])).toMatchObject({
      newCount: 1,
      duplicateCount: 2,
    });
  });

  it('previews counts only, rejects unauthorised or cross-tenant intake, and serializes confirmations', async () => {
    const otherVariant = await seedVariant(SEED_IDS.tenantB);
    await createAdmin(api.container, tenantA, {
      username: 'inventory-technical',
      roleKeys: ['technical'],
    });
    const limitedCookie = await cookieFor('inventory-technical');
    const payload = { variantId: variant, codes: [SAMPLE], expiresAt: null };
    expect((await post('/preview', payload, limitedCookie)).statusCode).toBe(403);
    expect((await post('/preview', {}, limitedCookie)).statusCode).toBe(403);
    expect((await post('/confirm', {}, limitedCookie)).statusCode).toBe(403);
    expect((await post('/preview', { ...payload, variantId: otherVariant })).statusCode).toBe(409);
    expect(
      (await post('/preview', { ...payload, codes: Array<string>(101).fill(SAMPLE) })).statusCode,
    ).toBe(400);
    const list = await inject({ method: 'GET', url: STOCK, headers: { cookie: ownerCookie } });
    expect(list.json()).toMatchObject({ variants: [{ id: variant, availableCount: 0 }] });
    expect(list.body).not.toContain(otherVariant);

    const a = await preview([SAMPLE, SAMPLE]);
    const b = await preview([SAMPLE]);
    expect(a).toMatchObject({ newCount: 1, duplicateCount: 1 });
    expect(
      (await post('/confirm', { previewId: a.previewId, typedCount: 1 }, limitedCookie)).statusCode,
    ).toBe(403);

    expect((await post('/confirm', { previewId: a.previewId, typedCount: 2 })).statusCode).toBe(
      409,
    );
    const results = await Promise.all(
      [a, b].map(({ previewId }) => post('/confirm', { previewId, typedCount: 1 })),
    );
    expect(results.map((result) => result.statusCode).sort()).toEqual([201, 409]);
    const winner = results[0]?.statusCode === 201 ? a : b;
    await api.container.redis.client.del(
      `digital:intake:v1:${SEED_IDS.tenantA}:${winner.previewId}`,
    );
    const replay = await post('/confirm', { previewId: winner.previewId, typedCount: 1 });
    expect(replay.json()).toEqual({ insertedCount: 1 });
    expect(await preview([SAMPLE])).toMatchObject({ newCount: 0, duplicateCount: 1 });
    const db = api.container.database.db;
    const items = await db.execute(
      sql`SELECT id, code_ciphertext, code_key_id, state FROM dp_inventory_items`,
    );
    expect(items.rows).toHaveLength(1);
    expect(items.rows[0]?.['state']).toBe('AVAILABLE');
    expect(JSON.stringify(items.rows)).not.toContain(SAMPLE);
    const independentPreview = await preview([`${SAMPLE}-second`]);
    const previewKey = `digital:intake:v1:${SEED_IDS.tenantA}:${independentPreview.previewId}`;
    const encoded = await api.container.redis.client.get(previewKey);
    if (encoded === null) throw new Error('The synthetic preview is missing.');
    const sealed = JSON.parse(encoded) as { ciphertext: string; keyId: string };
    expect(() =>
      api.container.cipher.decrypt(sealed, {
        tenantId: SEED_IDS.tenantA,
        entityId: independentPreview.previewId,
        purpose: 'digital_inventory.code',
      }),
    ).toThrow();
    expect(encoded).not.toContain(SAMPLE);
    await api.container.redis.client.set(previewKey, '{malformed-cache-json', 'EX', 60, 'XX');
    const invalidPreview = await post('/confirm', {
      previewId: independentPreview.previewId,
      typedCount: 1,
    });
    expect(invalidPreview.statusCode).toBe(409);
    expect(invalidPreview.body).not.toContain('malformed-cache-json');
    const traces = await db.execute(sql`SELECT
      (SELECT jsonb_agg(to_jsonb(a)) FROM audit_logs a WHERE a.action = 'digital.inventory.ingest') AS audit,
      (SELECT jsonb_agg(payload) FROM outbox_messages WHERE event_type = 'DigitalInventoryIngested') AS outbox,
      (SELECT jsonb_agg(to_jsonb(i)) FROM request_idempotency i) AS replay`);
    expect(JSON.stringify(traces.rows)).not.toContain(SAMPLE);
    expect(JSON.stringify(traces.rows)).toContain('DENIED');
    expect(JSON.stringify(traces.rows)).not.toContain(items.rows[0]?.['code_ciphertext']);
  });

  async function signIn(user: number, bot: '1' | '2' = '1'): Promise<string> {
    const response = await inject({
      method: 'POST',
      url: `${MINIAPP_API_PREFIX}${miniAppPath(MINIAPP_ROUTES.session, {
        botInstanceId: bot === '1' ? SEED_IDS.botA1 : SEED_IDS.botA2,
      })}`,
      payload: { initData: initDataFor(user, bot) },
    });
    expect(response.statusCode, response.body).toBe(201);
    return (response.json() as { token: string }).token;
  }

  it('reveals only the paid, delivered order to its owner and counts every disclosure, including retries', async () => {
    const flag = (await api.container.featureFlags.list(tenantA, owner)).find(
      (item) => item.key === 'mini_app',
    );
    if (flag === undefined) throw new Error('Mini App flag is missing.');
    expect(VIRTUAL_SERVICES_FLAG.defaultEnabled).toBe(false);
    expect(
      (await api.container.featureFlags.list(tenantA, owner)).find(
        (item) => item.key === VIRTUAL_SERVICES_FLAG.key,
      ),
    ).toMatchObject({ enabled: false, version: null });
    await api.container.featureFlags.set(tenantA, owner, {
      idempotencyKey: randomUUID(),
      key: 'mini_app',
      enabled: true,
      expectedVersion: flag.version,
      confirmKey: 'mini_app',
      reason: 'Synthetic reveal test',
    });
    const user = 801001;
    const token = await signIn(user);
    const wrongCustomer = await signIn(801002);
    const db = api.container.database.db;
    // The alternate fixture bot is stopped by default. Enable it only in this test
    // database so a real session proves cross-bot order denial.
    await db.execute(sql`UPDATE bot_instances SET status = 'ACTIVE' WHERE id = ${SEED_IDS.botA2}`);
    const wrongBot = await signIn(user, '2');
    const [orderId, lineId, itemId, allocationId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const secret = api.container.cipher.encrypt(SAMPLE, {
      tenantId: SEED_IDS.tenantA,
      entityId: itemId,
      purpose: 'digital_inventory.code',
    });
    await db.execute(sql`INSERT INTO orders (tenant_id, id, customer_id, purpose, business_domain,
      state, line_title, line_unit_price_amount, subtotal_amount, total_amount, currency, quote, settled_at)
      SELECT tenant_id, ${orderId}, id, 'DIGITAL_PRODUCT', 'DIGITAL', 'PAID', 'Synthetic', 100, 100, 100, 'IRT', '{}', now()
      FROM customers WHERE tenant_id = ${SEED_IDS.tenantA} AND telegram_user_id = ${user}`);
    await db.execute(sql`INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id, variant_revision,
      product_title, variant_title, quantity, unit_price_amount, currency, policy, fulfillment_plan,
      terms_text_hash, bot_instance_id, sales_channel, created_at)
      VALUES (${SEED_IDS.tenantA}, ${lineId}, ${orderId}, ${variant}, 1, 'Synthetic', 'Synthetic', 1, 100,
        'IRT', '{}', '{}', repeat('a',64), ${SEED_IDS.botA1}, 'TELEGRAM_MINIAPP', now())`);
    await db.execute(sql`INSERT INTO dp_inventory_items (tenant_id, id, variant_id, state,
      code_ciphertext, code_key_id, expires_at, created_at)
      VALUES (${SEED_IDS.tenantA}, ${itemId}, ${variant}, 'ALLOCATED', ${secret.ciphertext},
       ${secret.keyId}, now() - interval '1 minute', now())`);
    await db.execute(sql`INSERT INTO dp_allocations (tenant_id, id, order_line_id, item_id, variant_id, seq, reason, created_at)
      VALUES (${SEED_IDS.tenantA}, ${allocationId}, ${lineId}, ${itemId}, ${variant}, 1, 'SALE', now())`);
    const key = randomUUID();
    const reveal = (session = token, order = orderId) =>
      inject({
        method: 'POST',
        url: `${MINIAPP_API_PREFIX}/digital-orders/${order}/allocations/${allocationId}/reveal`,
        headers: { authorization: `Bearer ${session}`, 'idempotency-key': key },
      });
    expect((await reveal()).statusCode).toBe(404);
    await db.execute(sql`INSERT INTO dp_inventory_deliveries (tenant_id, allocation_id, delivered_at)
      VALUES (${SEED_IDS.tenantA}, ${allocationId}, now())`);
    for (const response of [
      await reveal(wrongCustomer),
      await reveal(wrongBot),
      await reveal(token, randomUUID()),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(SAMPLE);
    }
    for (let n = 0; n < 10; n += 1) {
      const shown = await reveal();
      expect(shown.statusCode, shown.body).toBe(201);
      expect(shown.headers['cache-control']).toBe('no-store');
      expect(shown.json()).toEqual({ code: SAMPLE });
    }
    expect((await reveal()).statusCode).toBe(429);
    const reveals = await db.execute(sql`SELECT * FROM dp_reveal_audits`);
    expect(reveals.rows).toHaveLength(10);
    expect(JSON.stringify(reveals.rows)).not.toContain(SAMPLE);
    expect(JSON.stringify(reveals.rows)).not.toContain(key);
    const events = await db.execute(sql`
      SELECT payload, aggregate_id FROM outbox_messages WHERE event_type = 'DigitalInventoryRevealed'
    `);
    expect(events.rows).toHaveLength(10);
    expect(new Set(events.rows.map((row) => row['aggregate_id']))).toEqual(
      new Set([`${SEED_IDS.tenantA}:${allocationId}`]),
    );
    expect(
      events.rows.every(
        (row) => JSON.stringify(row['payload']) === JSON.stringify({ allocationId }),
      ),
    ).toBe(true);

    await db.execute(
      sql`UPDATE orders SET state = 'REFUNDED', refunded_at = now() WHERE id = ${orderId}`,
    );
    expect((await reveal()).statusCode).toBe(404);
  });
});
