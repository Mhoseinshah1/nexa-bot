import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { legacyPage } from '../../packages/contracts/test/legacy-digital-orders';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  DIGITAL_PAYMENT_ROUTES,
  SESSION_COOKIE_NAME,
  digitalAdminOrderDetailSchema,
  digitalAdminOrderPageSchema,
  ORDER_ROUTES,
  unifiedOrderListResponseSchema,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  SEED_IDS,
  tenantA,
  testConfig,
} from './harness';

const origin = 'https://admin.example.test';
const paidAt = '2026-12-20T12:00:00.123456Z';
const waitingAt = '2026-12-20T12:00:00.123455Z';
const plan =
  '{"strategy":"INVENTORY","steps":[{"kind":"ALLOCATE_INVENTORY"}],"revealAfter":"COMPLETION"}';
const route = `${API_PREFIX}/virtual-services/orders`;

describe('digital administration order reads', () => {
  let api: ApiApp;
  let db: Client;
  let ownerCookie: string;
  let observerCookie: string;
  let ordersOnlyCookie: string;
  let paid: string;
  let pending: string;
  let foreign: string;
  let vpn: string;

  const inject = (input: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(input as never);
  const get = (url: string, cookie: string = ownerCookie) =>
    inject({ method: 'GET', url, headers: { cookie } });

  async function login(username: string, role: string) {
    const admin = await createAdmin(api.container, tenantA, { username, roleKeys: [role] });
    const response = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin },
      payload: { username, password: admin.password },
    });
    expect(response.statusCode).toBe(201);
    const token = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(response.headers['set-cookie'] ?? ''),
    )?.[1];
    if (token === undefined) throw new Error('Missing fixture cookie');
    return `${SESSION_COOKIE_NAME}=${token}`;
  }

  async function customer(tenantId: string) {
    const id = randomUUID();
    await db.query(
      'INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 66601)',
      [id, tenantId],
    );
    return id;
  }

  async function digitalOrder(tenantId: string, customerId: string, at: string, settled: boolean) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain,
       state, confirmed_at, settled_at, line_title, line_unit_price_amount, subtotal_amount,
       total_amount, currency, quote, created_at)
       VALUES ($1, $2, $3, 'DIGITAL_PRODUCT', 'DIGITAL', $4, $5, $5,
         'Synthetic', 100, 100, 100, 'IRT', '{}', $6)`,
      [id, tenantId, customerId, settled ? 'PAID' : 'AWAITING_PAYMENT', settled ? at : null, at],
    );
    return id;
  }

  async function paidDetail(customerId: string) {
    const category = randomUUID();
    const product = randomUUID();
    const variant = randomUUID();
    const line = randomUUID();
    const payment = randomUUID();
    const tenant = tenantA.tenantId;
    await db.query(
      `INSERT INTO dp_categories (tenant_id, id, title_fa, created_at) VALUES ($1, $2, 'Synthetic', $3)`,
      [tenant, category, paidAt],
    );
    await db.query(
      `INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at) VALUES ($1, $2, $3, 'Synthetic', $4)`,
      [tenant, product, category, paidAt],
    );
    await db.query(
      `INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount, currency, fulfillment_plan, created_at)
      VALUES ($1, $2, $3, 'Synthetic', 100, 'IRT', $4::jsonb, $5)`,
      [tenant, variant, product, plan, paidAt],
    );
    await db.query(
      `INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id,
      variant_revision, product_title, variant_title, quantity, unit_price_amount, currency, policy,
      fulfillment_plan, terms_text_hash, bot_instance_id, sales_channel, created_at, public_identifiers,
      inputs_ciphertext, inputs_key_id, cost_amount, cost_currency)
      VALUES ($1, $2, $3, $4, 1, 'Frozen synthetic title', 'Frozen variant', 1, 100, 'IRT', '{}',
        $5::jsonb, repeat('a',64), $6, 'TELEGRAM_BOT', $7,
        '{"reference":"synthetic-private-reference"}', 'synthetic-form-envelope', 'fixture', 9, 'IRT')`,
      [tenant, line, paid, variant, plan, SEED_IDS.botA1, paidAt],
    );
    await db.query(
      `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, state, amount,
      currency, reference, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain)
      VALUES ($1, $2, $3, $4, 'GATEWAY', 'CONFIRMED', 100, 'IRT', $5, $6, 'TELEGRAM_STARS',
        'GATEWAY_CALLBACK', $6, 'DIGITAL')`,
      [payment, tenant, customerId, paid, payment, paidAt],
    );
    await db.query(
      `INSERT INTO dp_order_fulfillments (tenant_id, order_id, customer_id, order_line_id, payment_id, state, settled_at)
      VALUES ($1, $2, $3, $4, $5, 'REFUND_REQUESTED', $6)`,
      [tenant, paid, customerId, line, payment, paidAt],
    );
    return payment;
  }

  async function vpnOrder(customerId: string) {
    const [order, panel, product] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query(
      `INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
      VALUES ($1, $2, 'Fixture', 'sanaei', 'https://panel.example.test', 'ACTIVE')`,
      [panel, tenantA.tenantId],
    );
    await db.query(
      `INSERT INTO products (id, tenant_id, title, status, duration_days, traffic_bytes, panel_id, price_amount, price_currency)
      VALUES ($1, $2, 'VPN fixture', 'ACTIVE', 30, 1024, $3, 100, 'IRT')`,
      [product, tenantA.tenantId, panel],
    );
    await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, product_id, panel_id, line_title,
      line_duration_days, line_traffic_bytes, line_unit_price_amount, subtotal_amount, total_amount, currency, quote)
      VALUES ($1, $2, $3, 'NEW_SERVICE', $4, $5, 'VPN fixture', 30, 1024, 100, 100, 100, 'IRT', '{}')`,
      [order, tenantA.tenantId, customerId, product, panel],
    );
    return order;
  }

  let sourcePayment: string;
  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: origin });
    await migrateOnce(config.DATABASE_URL);
    db = new Client(config.DATABASE_URL);
    await db.connect();
    api = await createApiApp(config);
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    const ownerCustomer = await customer(tenantA.tenantId);
    paid = await digitalOrder(tenantA.tenantId, ownerCustomer, paidAt, true);
    pending = await digitalOrder(tenantA.tenantId, ownerCustomer, waitingAt, false);
    foreign = await digitalOrder(SEED_IDS.tenantB, await customer(SEED_IDS.tenantB), paidAt, false);
    vpn = await vpnOrder(ownerCustomer);
    sourcePayment = await paidDetail(ownerCustomer);
    ownerCookie = await login('digitalordersowner', 'owner');
    observerCookie = await login('digitalordersobserver', 'observer');
    const role = randomUUID();
    await db.query(
      "INSERT INTO roles (id, tenant_id, key, name, is_system) VALUES ($1, $2, 'digital_orders_only', 'Synthetic digital order reader', false)",
      [role, tenantA.tenantId],
    );
    await db.query(
      "INSERT INTO role_permissions (tenant_id, role_id, permission_key) VALUES ($1, $2, 'digital.orders.view')",
      [tenantA.tenantId, role],
    );
    ordersOnlyCookie = await login('digitalordersonly', 'digital_orders_only');
  }, 240_000);

  afterAll(async () => {
    await api?.close();
    await db?.end();
  });

  it('only reads tenant-local digital orders and keeps the paid refund-required status with sales default-off', async () => {
    const response = await get(`${route}?limit=1`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toMatch(/\bno-store\b/);
    expect(response.headers['cache-control']).toMatch(/\bprivate\b/);
    const first = digitalAdminOrderPageSchema.parse(response.json());
    expect(first.items).toMatchObject([
      { id: paid, state: 'PAID', fulfillment: 'REFUND_REQUESTED' },
    ]);
    expect(first.nextCursor).not.toBeNull();
    const next = await get(`${route}?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect(next.statusCode).toBe(200);
    const final = digitalAdminOrderPageSchema.parse(next.json());
    expect(final.items).toMatchObject([{ id: pending, fulfillment: null }]);
    expect(final.nextCursor).toBeNull();
    expect((await get(`${route}?cursor=invalid`)).statusCode).toBe(400);
    expect((await get(`${route}/invalid`)).statusCode).toBe(400);
    expect((await get(`${route}/${foreign}`)).statusCode).toBe(404);
    expect((await get(`${route}/${vpn}`)).statusCode).toBe(404);
  });

  it('returns the frozen line projection, without customer inputs, costs or payment references', async () => {
    const response = await get(`${route}/${paid}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toMatch(/\bno-store\b/);
    expect(response.headers['cache-control']).toMatch(/\bprivate\b/);
    const detail = digitalAdminOrderDetailSchema.parse(response.json());
    expect(detail.lines).toEqual([
      {
        productTitle: 'Frozen synthetic title',
        variantTitle: 'Frozen variant',
        quantity: 1,
        channel: 'TELEGRAM_BOT',
      },
    ]);
    expect(response.body).not.toContain('synthetic-form-envelope');
    expect(response.body).not.toContain('synthetic-private-reference');
    expect(response.body).not.toContain(sourcePayment);
  });

  it('names a digital order in the unified list, and says what each role is not shown', async () => {
    const unified = `${API_PREFIX}${ORDER_ROUTES.unified}`;
    const digital = async (cookie: string) => {
      const response = await get(unified, cookie);
      expect(response.statusCode).toBe(200);
      const rows = unifiedOrderListResponseSchema.parse(response.json()).orders;
      return {
        body: response.body,
        find: (id: string) => {
          const row = rows.find((one) => one.order.id === id);
          if (row?.businessDomain !== 'DIGITAL') throw new Error('expected a digital row');
          return row.order;
        },
      };
    };

    // Every digital permission: the order-time name, the amount with its currency, the customer.
    // Not the owner: this fixture's VPN row is a bare row the VPN list was never meant to read.
    const role = randomUUID();
    await db.query(
      "INSERT INTO roles (id, tenant_id, key, name, is_system) VALUES ($1, $2, 'digital_desk', 'Synthetic digital desk', false)",
      [role, tenantA.tenantId],
    );
    await db.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_key)
       SELECT $1, $2, unnest(ARRAY['digital.orders.view', 'digital.payments.view', 'users.view'])`,
      [tenantA.tenantId, role],
    );
    const desk = await digital(await login('digitaldesk', 'digital_desk'));
    expect(desk.find(paid)).toMatchObject({
      lineTitle: 'Frozen synthetic title · Frozen variant',
      total: { amountMinor: '100', currency: 'IRT' },
      customer: { telegramUserId: '66601' },
      restricted: [],
    });
    // An order with no recorded line is unnamed, not restricted.
    expect(desk.find(pending)).toMatchObject({ lineTitle: null, restricted: [] });
    expect(desk.body).not.toContain(foreign);

    // Digital orders alone: the name its own page already shows, and neither of the others.
    const narrow = await digital(ordersOnlyCookie);
    expect(narrow.find(paid)).toEqual({
      id: paid,
      code: expect.any(String),
      state: 'PAID',
      createdAt: expect.any(String),
      lineTitle: 'Frozen synthetic title · Frozen variant',
      restricted: ['TOTAL', 'CUSTOMER'],
    });
    expect(narrow.body).not.toContain('66601');
    expect(narrow.body).not.toContain('amountMinor');
  });

  it('keeps strict pre-R11 clients working for full and limited roles, including empty pages', async () => {
    for (const cookie of [ownerCookie, ordersOnlyCookie]) {
      const old = await get(route, cookie);
      expect(old.statusCode).toBe(200);
      const page = legacyPage.parse(old.json());
      expect(page.items.map((row) => row.id)).toEqual([paid, pending]);
      expect(digitalAdminOrderPageSchema.parse(old.json())).toEqual(page);
      const empty = await get(route + '?product=unrecorded-title', cookie);
      expect(legacyPage.parse(empty.json()).items).toEqual([]);
      expect(digitalAdminOrderPageSchema.parse(empty.json()).items).toEqual([]);
    }
  });

  it('names the product, the amount and the customer on the digital list by the same keys', async () => {
    const rows = async (cookie?: string) => {
      const response = await inject({
        method: 'GET',
        url: route,
        headers: { cookie: cookie ?? ownerCookie, 'x-nexa-order-summary': '1' },
      });
      expect(response.statusCode).toBe(200);
      expect(legacyPage.safeParse(response.json()).success).toBe(false);
      return {
        body: response.body,
        of: (id: string) =>
          digitalAdminOrderPageSchema.parse(response.json()).items.find((one) => one.id === id),
      };
    };
    const owner = await rows();
    expect(owner.of(paid)).toMatchObject({
      lineTitle: 'Frozen synthetic title · Frozen variant',
      total: { amountMinor: '100', currency: 'IRT' },
      customer: { telegramUserId: '66601' },
      restricted: [],
    });
    expect(owner.of(pending)).toMatchObject({ lineTitle: null, restricted: [] });
    expect(owner.of(foreign)).toBeUndefined();

    const narrow = await rows(ordersOnlyCookie);
    expect(narrow.of(paid)).toMatchObject({
      lineTitle: 'Frozen synthetic title · Frozen variant',
      restricted: ['TOTAL', 'CUSTOMER'],
    });
    expect(narrow.body).not.toContain('66601');
    expect(narrow.body).not.toContain('amountMinor');
  });

  it('does not grant legacy VPN readers or unauthenticated callers digital order access', async () => {
    expect((await get(route, observerCookie)).statusCode).toBe(403);
    expect((await get(`${route}/${paid}`, observerCookie)).statusCode).toBe(403);
    expect((await get(route, '')).statusCode).toBe(401);
  });

  it('filters within the authenticated tenant by exact code and customer, state, fulfillment, product and UTC days', async () => {
    const ids = async (filters: string) => {
      const response = await get(`${route}?${filters}`);
      expect(response.statusCode).toBe(200);
      return digitalAdminOrderPageSchema.parse(response.json()).items.map((item) => item.id);
    };
    const detail = await get(`${route}/${paid}`);
    const code = digitalAdminOrderDetailSchema.parse(detail.json()).order.code;
    expect(code).not.toBeNull();
    expect(await ids(`code=${code?.toLowerCase()}`)).toEqual([paid]);
    expect(
      await ids(
        'state=PAID&fulfillment=REFUND_REQUESTED&product=Frozen&customerTelegramId=66601&from=2026-12-20&through=2026-12-20',
      ),
    ).toEqual([paid]);
    expect(await ids('fulfillment=UNRECORDED')).toEqual([pending]);
    // The totals follow every filter but the delivery state itself, and are never a page's.
    const totals = async (query: string) =>
      digitalAdminOrderPageSchema.parse((await get(`${route}?${query}`)).json()).totals;
    const all = await totals('limit=1');
    expect(all).toMatchObject({ REFUND_REQUESTED: 1, UNRECORDED: 1, DELIVERED: 0 });
    expect(await totals('fulfillment=UNRECORDED')).toEqual(all);
    expect(await totals('state=PAID')).toMatchObject({ REFUND_REQUESTED: 1, UNRECORDED: 0 });
    expect(await ids('product=%25')).toEqual([]);
    expect(await ids('through=2026-12-19')).toEqual([]);
    expect((await get(`${route}?tenantId=${SEED_IDS.tenantB}`)).statusCode).toBe(400);
    expect((await get(`${route}?from=2026-12-21&through=2026-12-20`)).statusCode).toBe(400);
    expect((await get(`${route}?customerTelegramId=99999999999999999999`)).statusCode).toBe(400);
    expect((await get(`${route}?state=PAID`, ordersOnlyCookie)).statusCode).toBe(200);
    expect((await get(`${route}?customerTelegramId=66601`, ordersOnlyCookie)).statusCode).toBe(403);
  });

  it('backfills pre-existing system owners once without granting other roles', async () => {
    const migration = readFileSync(
      new URL('../../apps/api/drizzle/0436_digital_orders_owner_permissions.sql', import.meta.url),
      'utf8',
    );
    await db.query('BEGIN');
    try {
      const ownerRoles = await db.query(
        `SELECT tenant_id, id AS role_id FROM roles
         WHERE key = 'owner' AND is_system = true ORDER BY tenant_id, role_id`,
      );
      expect(ownerRoles.rows.length).toBeGreaterThan(0);
      await db.query(`DELETE FROM role_permissions WHERE permission_key = 'digital.orders.view'`);
      await db.query(migration);
      await db.query(migration);
      const after = await db.query(
        `SELECT tenant_id, role_id FROM role_permissions
         WHERE permission_key = 'digital.orders.view' ORDER BY tenant_id, role_id`,
      );
      expect(after.rows).toEqual(ownerRoles.rows);
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('uses the digital reconciliation permission for the digital close command', async () => {
    const makeRole = async (label: string, permissions: readonly string[]) => {
      const id = randomUUID();
      await db.query(
        'INSERT INTO roles (id, tenant_id, key, name, is_system) VALUES ($1, $2, $3, $3, false)',
        [id, tenantA.tenantId, label],
      );
      await db.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_key)
         SELECT $1, $2, unnest($3::text[])`,
        [tenantA.tenantId, id, permissions],
      );
      return login(label, label);
    };
    const digital = await makeRole('digitalreconciler', [
      'digital.payments.view',
      'digital.reconcile',
    ]);
    const vpn = await makeRole('vpnreconciler', ['digital.payments.view', 'payments.reconcile']);
    const close = (cookie: string) =>
      inject({
        method: 'POST',
        url: `${API_PREFIX}${DIGITAL_PAYMENT_ROUTES.closeUncertain}`,
        headers: { cookie, origin },
        payload: {
          paymentId: randomUUID(),
          idempotencyKey: randomUUID(),
          note: 'Synthetic review decision',
          confirm: 'NO_CHARGE_FOUND',
        },
      });
    // Both requests refer to nonexistent attempts. Only the digital operator can reach that check.
    expect((await close(digital)).statusCode).toBe(409);
    expect((await close(vpn)).statusCode).toBe(403);
  });
});
