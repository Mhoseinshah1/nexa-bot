import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateOnce, testConfig } from './harness';

describe('R0 business-domain migration', () => {
  const tenantId = randomUUID();
  const customerId = randomUUID();
  const panelId = randomUUID();
  const productId = randomUUID();
  let db: Client;

  beforeAll(async () => {
    const { DATABASE_URL } = testConfig();
    await migrateOnce(DATABASE_URL);
    db = new Client(DATABASE_URL);
    await db.connect();
  }, 120_000);

  afterAll(async () => db?.end());
  beforeEach(async () => {
    await db.query('BEGIN');
    const primary = await db.query<{ id: string }>("SELECT id FROM tenants WHERE kind = 'PRIMARY'");
    const parentTenantId = primary.rows[0]?.id ?? randomUUID();
    if (primary.rows.length === 0) {
      await db.query(
        "INSERT INTO tenants (id, kind, slug, display_name) VALUES ($1, 'PRIMARY', $2, 'R0 test')",
        [parentTenantId, `r0-primary-${parentTenantId}`],
      );
    }
    await db.query(
      `INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name)
       VALUES ($1, 'HOSTED', $2, $3, 'R0 test')`,
      [tenantId, parentTenantId, `r0-hosted-${tenantId}`],
    );
    await db.query(
      'INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 7123456)',
      [customerId, tenantId],
    );
    await db.query(
      `INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
       VALUES ($1, $2, 'R0', 'sanaei', 'https://r0.example.test', 'ACTIVE')`,
      [panelId, tenantId],
    );
    await db.query(
      `INSERT INTO products
          (id, tenant_id, title, status, duration_days, traffic_bytes, panel_id, price_amount, price_currency)
       VALUES ($1, $2, 'R0', 'ACTIVE', 30, 1073741824, $3, 100000, 'IRT')`,
      [productId, tenantId, panelId],
    );
  });
  afterEach(async () => db?.query('ROLLBACK'));

  async function order(purpose: string, businessDomain?: string) {
    return await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, product_id, panel_id,
          line_title, line_duration_days, line_traffic_bytes, line_unit_price_amount,
          subtotal_amount, total_amount, currency, quote${businessDomain === undefined ? '' : ', business_domain'})
       VALUES ($1, $2, $3, $4, $5, $6, 'R0', 30, 1073741824, 100000, 100000, 100000,
          'IRT', '{}'::jsonb${businessDomain === undefined ? '' : ', $7'})
       RETURNING id, business_domain`,
      [
        randomUUID(),
        tenantId,
        customerId,
        purpose,
        productId,
        panelId,
        ...(businessDomain === undefined ? [] : [businessDomain]),
      ],
    );
  }

  async function payment(orderId: string | null, businessDomain?: string) {
    return await db.query(
      `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, amount,
          currency, reference, expires_at, gateway_provider${businessDomain === undefined ? '' : ', business_domain'})
       VALUES ($1, $2, $3, $4, 'MANUAL_TRANSFER', 100000, 'IRT', $1::uuid::text,
          now() + interval '1 hour', 'MANUAL_TRANSFER'${businessDomain === undefined ? '' : ', $5'})
       RETURNING id, business_domain`,
      [
        randomUUID(),
        tenantId,
        customerId,
        orderId,
        ...(businessDomain === undefined ? [] : [businessDomain]),
      ],
    );
  }

  async function refuses(run: () => Promise<unknown>, code: string, constraint: string) {
    await db.query('SAVEPOINT r0_guard');
    try {
      await expect(run()).rejects.toMatchObject({ code, constraint });
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT r0_guard');
      await db.query('RELEASE SAVEPOINT r0_guard');
    }
  }

  it('keeps old VPN writes and wallet top-ups working and refuses digital inserts in R0', async () => {
    // runMigrations validates CHECKs and the domain FK after the DDL transaction.
    const expectedConstraints = [
      'orders_business_domain_check',
      'orders_business_domain_purpose_check',
      'payments_business_domain_check',
      'payments_digital_order_required_check',
      'payments_order_business_domain_fk',
    ];
    const constraints = await db.query(
      `SELECT conname, convalidated FROM pg_catalog.pg_constraint
       WHERE conname = ANY($1::text[]) ORDER BY conname`,
      [expectedConstraints],
    );
    expect(constraints.rows).toEqual(
      expectedConstraints.map((conname) => ({ conname, convalidated: true })),
    );

    const vpn = (await order('NEW_SERVICE')).rows[0];
    expect(vpn.business_domain).toBe('VPN');
    expect((await payment(vpn.id)).rows[0].business_domain).toBe('VPN');
    expect((await payment(null)).rows[0].business_domain).toBe('VPN');

    await refuses(() => order('DIGITAL_PRODUCT', 'DIGITAL'), '23514', 'orders_purpose_check');
    await refuses(
      () => order('NEW_SERVICE', 'DIGITAL'),
      '23514',
      'orders_business_domain_purpose_check',
    );
    await refuses(() => payment(null, 'DIGITAL'), '23514', 'payments_digital_order_required_check');
    await refuses(() => payment(vpn.id, 'DIGITAL'), '23503', 'payments_order_business_domain_fk');
  });

  it('isolates digital payments, wallet top-ups and provisioning after only the purpose gate is opened', async () => {
    // Exercise the dormant domain invariants without adding digital writes to R0.
    // The test transaction restores this existing constraint in afterEach.
    await db.query('ALTER TABLE orders DROP CONSTRAINT orders_purpose_check');
    // The trigger must see its same-tenant order/payment with row-level security in effect.
    await db.query('SET LOCAL ROLE nexa_app');
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    const digital = (await order('DIGITAL_PRODUCT', 'DIGITAL')).rows[0];
    const digitalPayment = (await payment(digital.id, 'DIGITAL')).rows[0];
    await refuses(() => payment(digital.id), '23503', 'payments_order_business_domain_fk');

    await refuses(
      () =>
        db.query("UPDATE payments SET business_domain = 'VPN' WHERE id = $1", [digitalPayment.id]),
      '23514',
      'payments_business_domain_immutable',
    );
    await refuses(
      () =>
        db.query(
          "UPDATE orders SET business_domain = 'VPN', purpose = 'NEW_SERVICE' WHERE id = $1",
          [digital.id],
        ),
      '23514',
      'orders_business_domain_immutable',
    );
    for (const reason of [
      'TOPUP_GATEWAY',
      'TOPUP_RECEIPT',
      'TOPUP_STARS',
      'TOPUP_CRYPTO',
      'RECEIPT_CREDIT',
      'GATEWAY_LATE_CREDIT',
      'CASHBACK_TOPUP',
    ]) {
      await refuses(
        () =>
          db.query(
            `INSERT INTO wallet_entries (id, tenant_id, customer_id, direction, reason, amount,
              currency, reference, payment_id)
           VALUES ($1, $2, $3, 'CREDIT', $4, 100, 'IRT', $1::uuid::text, $5)`,
            [randomUUID(), tenantId, customerId, reason, digitalPayment.id],
          ),
        '23514',
        'wallet_entries_no_digital_topup',
      );
    }
    for (const table of [
      'services',
      'provisioning_operations',
      'order_panel_placements',
      'panel_capacity_reservations',
      'service_commercial_actions',
    ]) {
      await refuses(
        () =>
          db.query(`INSERT INTO ${table} (tenant_id, order_id) VALUES ($1, $2)`, [
            tenantId,
            digital.id,
          ]),
        '23514',
        table === 'services'
          ? 'nexa_business_domain_services_vpn_order_reference'
          : `${table}_vpn_order_reference`,
      );
    }
  });
});
