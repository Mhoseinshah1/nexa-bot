import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  DIGITAL_PAYMENT_METHODS,
  DIGITAL_PAYMENT_ROUTES,
  SESSION_COOKIE_NAME,
  VIRTUAL_SERVICES_FLAG,
  digitalPaymentPageSchema,
  digitalReceiptPageSchema,
  digitalRouteListSchema,
  type ActorContext,
  type DigitalRouteSettings,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  SEED_IDS,
  tenantA,
  tenantB,
  testConfig,
} from './harness';

const origin = 'https://admin.example.test';
const starsSettings: DigitalRouteSettings = {
  enabled: true,
  minAmountMinor: '100',
  maxAmountMinor: '2000',
  boundsCurrency: 'IRT',
  customerFeeBps: 0,
  sortOrder: 7,
  pendingLifetimeMinutes: 40,
  receiptRequired: false,
  activateAfterPayments: 0,
  deactivateAfterPayments: 0,
  activateAfterAccountDays: 0,
};

describe('virtual services payment admin', () => {
  let api: ApiApp;
  let ownerDb: Client;
  let ownerCookie: string;
  let ownerActor: ActorContext;
  let deniedCookie: string;

  const inject = (input: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(input as never);
  const get = (path: string, cookie = ownerCookie) =>
    inject({
      method: 'GET',
      url: `${API_PREFIX}${path}`,
      headers: { cookie },
    });
  const put = (payload: unknown, cookie = ownerCookie) =>
    inject({
      method: 'POST',
      url: `${API_PREFIX}${DIGITAL_PAYMENT_ROUTES.settings}`,
      headers: { cookie, origin },
      payload,
    });

  async function login(username: string, roleKeys: string[], scope = tenantA) {
    api.container.setInstallationTenant(scope.tenantId);
    const admin = await createAdmin(api.container, scope, { username, roleKeys });
    if (username === 'digitalowner') ownerActor = adminActorFor(admin);
    const output = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin },
      payload: { username, password: admin.password },
    });
    expect(output.statusCode).toBe(201);
    const token = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(output.headers['set-cookie'] ?? ''),
    )?.[1];
    if (token === undefined) throw new Error('Missing test session cookie.');
    return `${SESSION_COOKIE_NAME}=${token}`;
  }

  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: origin });
    await migrateOnce(config.DATABASE_URL);
    ownerDb = new Client(config.DATABASE_URL);
    await ownerDb.connect();
    api = await createApiApp(config);
  }, 120_000);

  beforeEach(async () => {
    api.container.setInstallationTenant(null);
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    ownerCookie = await login('digitalowner', ['owner']);
    deniedCookie = await login('vpnobserver', ['observer']);
  });

  afterAll(async () => {
    await api?.close();
    await ownerDb?.end();
  });

  async function policy(cookie = ownerCookie) {
    const output = await get(DIGITAL_PAYMENT_ROUTES.settings, cookie);
    expect(output.statusCode).toBe(200);
    return digitalRouteListSchema.parse(output.json());
  }

  it('defaults off, applies DIGITAL settings in order and preserves VPN settings and the storefront flag', async () => {
    const before = await ownerDb.query(
      'SELECT * FROM payment_gateways ORDER BY tenant_id, provider',
    );
    const initial = await policy();
    expect(initial.routes.every(({ enabled }) => !enabled)).toBe(true);
    expect(initial.salesEnabled).toBe(false);

    const stars = {
      provider: 'TELEGRAM_STARS',
      settings: starsSettings,
      idempotencyKey: randomUUID(),
    };
    expect((await put(stars)).json()).toEqual({ changed: true });
    const { routes, salesEnabled } = await policy();
    expect(routes[0]).toMatchObject({
      provider: 'TELEGRAM_STARS',
      channels: ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'],
      enabled: true,
      needsCorrection: false,
    });
    expect(routes.filter(({ enabled }) => enabled)).toHaveLength(1);
    // Choosing a payment method does not open the shop.
    expect(salesEnabled).toBe(false);
    expect(
      (await ownerDb.query('SELECT * FROM payment_gateways ORDER BY tenant_id, provider')).rows,
    ).toEqual(before.rows);
    expect(VIRTUAL_SERVICES_FLAG.defaultEnabled).toBe(false);
    const stored = await ownerDb.query(
      'SELECT provider, late_payment_policy FROM payment_gateway_domain_settings ORDER BY provider',
    );
    expect(stored.rows).toEqual([
      { provider: 'TELEGRAM_STARS', late_payment_policy: 'NATIVE_REFUND' },
    ]);
  });

  it('refuses to enable what could not take a payment, and shows an old such row as off', async () => {
    const save = (provider: string, settings: object) =>
      put({
        provider,
        settings: { ...starsSettings, ...settings },
        idempotencyKey: randomUUID(),
      });
    for (const provider of DIGITAL_PAYMENT_METHODS.filter(
      (one) => one !== 'TELEGRAM_STARS' && one !== 'WALLET',
    )) {
      const refused = await save(provider, {});
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({
        error: { details: { reason: 'DIGITAL_SETUP_INCOMPLETE', provider } },
      });
    }
    for (const unsupported of [{ customerFeeBps: 25 }, { receiptRequired: true }]) {
      const refused = await save('TELEGRAM_STARS', unsupported);
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({
        error: { details: { reason: 'DIGITAL_SETTINGS_NOT_SUPPORTED' } },
      });
    }
    expect((await policy()).routes.every(({ settings }) => settings === null)).toBe(true);

    // Rows the release before this one accepted.
    expect((await save('TELEGRAM_STARS', {})).json()).toEqual({ changed: true });
    expect((await save('WALLET', { enabled: false })).json()).toEqual({ changed: true });
    await ownerDb.query(
      `UPDATE payment_gateway_domain_settings SET enabled = true, customer_fee_bps = 25`,
    );
    const byProvider = new Map((await policy()).routes.map((route) => [route.provider, route]));
    expect(byProvider.get('WALLET')).toMatchObject({
      enabled: false,
      channels: ['EXTERNAL_WEB'],
    });
    expect(byProvider.get('TELEGRAM_STARS')).toMatchObject({
      enabled: false,
      needsCorrection: true,
    });
    // Either way out is open: switching it off, and enabling it with what works.
    expect((await save('TELEGRAM_STARS', { enabled: false })).statusCode).toBe(200);
    expect((await save('TELEGRAM_STARS', {})).statusCode).toBe(200);
    expect((await policy()).routes.filter(({ enabled }) => enabled)).toMatchObject([
      { provider: 'TELEGRAM_STARS' },
    ]);
  });

  it('separates invalid, forbidden, replayed and unchanged commands and audits actual changes once', async () => {
    const input = {
      provider: 'TELEGRAM_STARS',
      settings: starsSettings,
      idempotencyKey: randomUUID(),
    };
    expect((await get(DIGITAL_PAYMENT_ROUTES.settings, deniedCookie)).statusCode).toBe(403);
    expect((await get(DIGITAL_PAYMENT_ROUTES.payments, deniedCookie)).statusCode).toBe(403);
    expect((await get(DIGITAL_PAYMENT_ROUTES.receipts, deniedCookie)).statusCode).toBe(403);
    expect((await put({ unexpected: 'invalid' }, deniedCookie)).statusCode).toBe(403);
    expect(
      (await put({ ...input, settings: { ...starsSettings, maxAmountMinor: 'unsafe' } }))
        .statusCode,
    ).toBe(400);

    const writes = await Promise.all([put(input), put(input)]);
    for (const output of writes) {
      expect(output.statusCode).toBe(200);
      expect(output.json()).toEqual({ changed: true });
    }
    const equivalent = { ...input, settings: { ...starsSettings, minAmountMinor: '00100' } };
    expect((await put(equivalent)).json()).toEqual({ changed: true });
    expect((await put({ ...equivalent, idempotencyKey: randomUUID() })).json()).toEqual({
      changed: false,
    });
    expect(
      (await put({ ...input, settings: { ...starsSettings, enabled: false } })).statusCode,
    ).toBe(409);
    const audits = await ownerDb.query(
      "SELECT result FROM audit_logs WHERE entity_type = 'PaymentGatewayDomainSettings' ORDER BY result",
    );
    expect(audits.rows).toEqual([{ result: 'DENIED' }, { result: 'SUCCESS' }]);
    const outbox = await ownerDb.query(
      'SELECT event_type, payload FROM outbox_messages WHERE aggregate_id = $1',
      [`${tenantA.tenantId}:digital.payment.settings.TELEGRAM_STARS`],
    );
    expect(outbox.rows).toEqual([
      {
        event_type: 'SettingChanged',
        payload: {
          key: 'digital.payment.settings.TELEGRAM_STARS',
          from: null,
          to: { ...starsSettings, latePaymentPolicy: 'NATIVE_REFUND' },
        },
      },
    ]);
    expect(
      (
        await ownerDb.query(
          "SELECT count(*)::int AS count FROM payments WHERE business_domain = 'DIGITAL'",
        )
      ).rows,
    ).toEqual([{ count: 0 }]);
  });

  it('requires explicit digital grants and does not widen a read-only digital role', async () => {
    await api.container.adminManagement.createRole(tenantA, ownerActor, {
      key: 'digital_read',
      name: 'Digital payment reader',
      permissions: ['digital.payments.view', 'digital.payment_settings.view'],
      reason: 'Isolated digital role fixture',
    });
    const reader = await login('digitalreader', ['digital_read']);
    await policy(reader);
    expect((await get(DIGITAL_PAYMENT_ROUTES.payments, reader)).statusCode).toBe(200);
    expect((await get(DIGITAL_PAYMENT_ROUTES.receipts, reader)).statusCode).toBe(403);
    expect((await get('/payment-gateways', reader)).statusCode).toBe(403);
    expect(
      (
        await put(
          { provider: 'TELEGRAM_STARS', settings: starsSettings, idempotencyKey: randomUUID() },
          reader,
        )
      ).statusCode,
    ).toBe(403);
    // The legacy observer retains VPN read visibility without inheriting these permissions.
    expect((await get('/payment-gateways', deniedCookie)).statusCode).toBe(200);
    expect((await get(DIGITAL_PAYMENT_ROUTES.payments, deniedCookie)).statusCode).toBe(403);
  });

  it('backfills preexisting system owners once without broadening the VPN presets', async () => {
    await api.container.roles.ensureSystemRoles(tenantB);
    await api.container.roles.ensureSystemRoles({
      tenantId: SEED_IDS.tenantBReseller as typeof tenantA.tenantId,
      botInstanceId: null,
    });
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          '../../apps/api/drizzle/0421_r1_digital_payment_permission_grant.sql',
          import.meta.url,
        ),
      ),
      'utf8',
    );
    const readGrants = () =>
      ownerDb.query(
        `SELECT p.tenant_id, r.key, p.permission_key
       FROM role_permissions p JOIN roles r ON r.tenant_id = p.tenant_id AND r.id = p.role_id
       WHERE p.permission_key LIKE 'digital.%'
       ORDER BY p.tenant_id, r.key, p.permission_key`,
      );
    await ownerDb.query('BEGIN');
    try {
      await ownerDb.query(
        `DELETE FROM role_permissions WHERE permission_key IN (
          'digital.payment_settings.view', 'digital.payment_settings.edit',
          'digital.payments.view', 'digital.receipts.view'
        )`,
      );
      const before = (await readGrants()).rows;
      await ownerDb.query(migration);
      const after = (await readGrants()).rows;
      const added = after.filter(
        (row) =>
          !before.some(
            (old) =>
              old.tenant_id === row.tenant_id &&
              old.key === row.key &&
              old.permission_key === row.permission_key,
          ),
      );
      const keys = [
        'digital.payment_settings.edit',
        'digital.payment_settings.view',
        'digital.payments.view',
        'digital.receipts.view',
      ];
      expect(added).toEqual(
        [SEED_IDS.tenantA, SEED_IDS.tenantB, SEED_IDS.tenantBReseller]
          .sort()
          .flatMap((tenantId) =>
            keys.map((permission_key) => ({ tenant_id: tenantId, key: 'owner', permission_key })),
          ),
      );
      await ownerDb.query(migration);
      expect((await readGrants()).rows).toEqual(after);
    } finally {
      await ownerDb.query('ROLLBACK');
    }
  });

  async function financialFixture(tenantId: string, botId: string) {
    const [customer, order, digital, receipt, vpn, vpnReceipt] = Array.from({ length: 6 }, () =>
      randomUUID(),
    );
    await ownerDb.query(
      'INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 66601)',
      [customer, tenantId],
    );
    await ownerDb.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain, line_title,
         line_unit_price_amount, subtotal_amount, total_amount, currency, quote)
       VALUES ($1, $2, $3, 'DIGITAL_PRODUCT', 'DIGITAL', 'Digital fixture', 100, 100, 100, 'IRT', '{}')`,
      [order, tenantId, customer],
    );
    for (const [paymentId, orderId, domain, receiptId] of [
      [digital, order, 'DIGITAL', receipt],
      [vpn, null, 'VPN', vpnReceipt],
    ]) {
      await ownerDb.query(
        `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, amount,
           currency, reference, expires_at, gateway_provider, business_domain)
         VALUES ($1, $2, $3, $4, 'MANUAL_TRANSFER', 100, 'IRT', $1::uuid::text,
           now() + interval '1 hour', 'MANUAL_TRANSFER', $5)`,
        [paymentId, tenantId, customer, orderId, domain],
      );
      await ownerDb.query(
        `INSERT INTO payment_receipts (id, tenant_id, bot_instance_id, customer_id, payment_id,
           kind, file_id, file_unique_id, caption, telegram_message_id)
         VALUES ($1, $2, $3, $4, $5, 'PHOTO', 'private-file-handle', $1::uuid::text, 'private-caption', 17)`,
        [receiptId, tenantId, botId, customer, paymentId],
      );
    }
    return { digital, order, receipt };
  }

  it('projects only digital payment and receipt metadata for the active tenant, with keyset pagination', async () => {
    const a = await financialFixture(tenantA.tenantId, SEED_IDS.botA1);
    const b = await financialFixture(tenantB.tenantId, SEED_IDS.botB1);
    const second = randomUUID();
    await ownerDb.query(
      `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, amount,
           currency, reference, expires_at, gateway_provider, business_domain)
         SELECT $1, tenant_id, customer_id, order_id, method, amount,
           currency, $1::uuid::text, expires_at, gateway_provider, business_domain
         FROM payments WHERE id = $2`,
      [second, a.digital],
    );
    // Newest first by the time it was recorded.
    const [later, earlier] = [second, a.digital];
    const initial = await get(`${DIGITAL_PAYMENT_ROUTES.payments}?limit=1`);
    expect(initial.statusCode).toBe(200);
    const money = digitalPaymentPageSchema.parse(initial.json());
    expect(money.items).toMatchObject([
      { id: later, orderId: a.order, amount: { amountMinor: '100', currency: 'IRT' } },
    ]);
    expect(money.nextCursor).toContain(later);
    const next = await get(
      `${DIGITAL_PAYMENT_ROUTES.payments}?limit=1&cursor=${encodeURIComponent(money.nextCursor ?? '')}`,
    );
    expect(digitalPaymentPageSchema.parse(next.json())).toMatchObject({
      items: [{ id: earlier, orderId: a.order }],
      nextCursor: null,
    });

    const output = await get(DIGITAL_PAYMENT_ROUTES.receipts);
    expect(output.statusCode).toBe(200);
    const receipts = digitalReceiptPageSchema.parse(output.json());
    expect(receipts.items).toEqual([
      {
        id: a.receipt,
        paymentId: a.digital,
        paymentCode: expect.any(String),
        kind: 'PHOTO',
        orderId: a.order,
        orderCode: expect.any(String),
        productTitle: 'Digital fixture',
        orderAmount: { amountMinor: '100', currency: 'IRT' },
        customer: { id: expect.any(String), telegramUserId: '66601', name: null },
        method: 'MANUAL_TRANSFER',
        state: 'PENDING',
        fulfillment: null,
        createdAt: expect.any(String),
      },
    ]);
    // The product, the buyer and the method each find it; another shop's buyer never does.
    for (const [query, found] of [
      ['q=fixture', 2],
      ['q=66601&sort=AMOUNT_DESC', 2],
      ['method=MANUAL_TRANSFER&state=PENDING&late=false', 2],
      ['method=TELEGRAM_STARS', 0],
      ['late=true', 0],
      ['q=%25', 0],
    ] as const) {
      const page = await get(`${DIGITAL_PAYMENT_ROUTES.payments}?${query}`);
      expect(digitalPaymentPageSchema.parse(page.json()).items, query).toHaveLength(found);
    }
    const file = await get(`${DIGITAL_PAYMENT_ROUTES.paymentsExport}?q=fixture`);
    expect(file.statusCode).toBe(200);
    expect(file.body).toContain('Digital fixture');
    expect(file.body).not.toContain(b.digital);
    expect(output.body).not.toContain('private-file-handle');
    expect(output.body).not.toContain('private-caption');
    expect(output.body).not.toContain(b.receipt);

    expect(
      (
        await put({
          provider: 'TELEGRAM_STARS',
          settings: starsSettings,
          idempotencyKey: randomUUID(),
        })
      ).statusCode,
    ).toBe(200);
    const ownerB = await login('digitalownerb', ['owner'], tenantB);
    expect((await policy(ownerB)).routes.every(({ enabled }) => !enabled)).toBe(true);
    const other = await get(DIGITAL_PAYMENT_ROUTES.receipts, ownerB);
    expect(other.statusCode).toBe(200);
    expect(digitalReceiptPageSchema.parse(other.json()).items.map(({ id }) => id)).toEqual([
      b.receipt,
    ]);
  });
});
