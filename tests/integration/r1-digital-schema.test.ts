import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateOnce, testConfig } from './harness';

describe('R1 digital schema', () => {
  let db: Client;
  beforeAll(async () => {
    const { DATABASE_URL } = testConfig();
    await migrateOnce(DATABASE_URL);
    db = new Client(DATABASE_URL);
    await db.connect();
  }, 120_000);
  afterAll(async () => db?.end());

  async function reject(sql: string, values: unknown[], code: string, constraint?: string) {
    await db.query('SAVEPOINT rejected');
    try {
      await expect(db.query(sql, values)).rejects.toMatchObject(
        constraint === undefined ? { code } : { code, constraint },
      );
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT rejected');
      await db.query('RELEASE SAVEPOINT rejected');
    }
  }

  async function fixture(tenantId: string) {
    const [
      customer,
      panel,
      product,
      vpn,
      digital,
      variant,
      category,
      bot,
      vpnPayment,
      digitalPayment,
    ] = Array.from({ length: 10 }, () => randomUUID());
    await db.query(
      `INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name)
       SELECT $1, 'HOSTED', id, 'fixture-' || $1::uuid, 'Fixture'
       FROM tenants WHERE kind = 'PRIMARY'`,
      [tenantId],
    );
    await db.query('INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 1)', [
      customer,
      tenantId,
    ]);
    await db.query(
      `INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
       VALUES ($1, $2, 'Fixture', 'sanaei', 'https://panel.example.test', 'ACTIVE')`,
      [panel, tenantId],
    );
    await db.query(
      `INSERT INTO products (id, tenant_id, title, status, duration_days, traffic_bytes, panel_id, price_amount, price_currency)
       VALUES ($1, $2, 'VPN fixture', 'ACTIVE', 30, 1024, $3, 100, 'IRT')`,
      [product, tenantId, panel],
    );
    // The R0 VPN write shape still defaults to VPN after R1.
    await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, product_id, panel_id, line_title,
         line_duration_days, line_traffic_bytes, line_unit_price_amount, subtotal_amount, total_amount, currency, quote)
       VALUES ($1, $2, $3, 'NEW_SERVICE', $4, $5, 'VPN fixture', 30, 1024, 100, 100, 100, 'IRT', '{}')`,
      [vpn, tenantId, customer, product, panel],
    );
    await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain, line_title,
         line_unit_price_amount, subtotal_amount, total_amount, currency, quote)
       VALUES ($1, $2, $3, 'DIGITAL_PRODUCT', 'DIGITAL', 'Digital fixture', 100, 100, 100, 'IRT', '{}')`,
      [digital, tenantId, customer],
    );
    for (const [payment, order, domain] of [
      [vpnPayment, vpn, 'VPN'],
      [digitalPayment, digital, 'DIGITAL'],
    ]) {
      await db.query(
        `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, amount,
           currency, reference, expires_at, gateway_provider, business_domain)
         VALUES ($1, $2, $3, $4, 'MANUAL_TRANSFER', 100, 'IRT', $1::uuid::text,
           now() + interval '1 hour', 'MANUAL_TRANSFER', $5)`,
        [payment, tenantId, customer, order, domain],
      );
    }
    await db.query(
      `INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
       VALUES ($1, $2, $1::uuid::text, 'fixture', 'fixture')`,
      [bot, tenantId],
    );
    await db.query(
      `INSERT INTO dp_categories (tenant_id, id, title_fa, created_at) VALUES ($1, $2, 'Test', now())`,
      [tenantId, category],
    );
    await db.query(
      `INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
       VALUES ($1, $2, $3, 'Test', now())`,
      [tenantId, product, category],
    );
    await db.query(
      `INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount, currency, fulfillment_plan, created_at)
       VALUES ($1, $2, $3, 'Test', 100, 'IRT', '{}', now())`,
      [tenantId, variant, product],
    );
    return { tenantId, vpn, digital, panel, variant, bot, customer, vpnPayment, digitalPayment };
  }

  const insertLine = `INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id, variant_revision,
    product_title, variant_title, quantity, unit_price_amount, currency, policy, fulfillment_plan,
    terms_text_hash, bot_instance_id, sales_channel, created_at)
    VALUES ($1, $2, $3, $4, 1, 'Test', 'Test', 1, 100, 'IRT', '{}', '{}',
      repeat('a', 64), $5, 'TELEGRAM_BOT', now())`;

  async function withTenants(
    run: (
      a: Awaited<ReturnType<typeof fixture>>,
      b: Awaited<ReturnType<typeof fixture>>,
    ) => Promise<void>,
  ) {
    await db.query('BEGIN');
    try {
      await db.query(
        `INSERT INTO tenants (id, kind, slug, display_name)
         VALUES (gen_random_uuid(), 'PRIMARY', 'r1-fixture-root', 'Fixture root')
         ON CONFLICT (kind) WHERE kind = 'PRIMARY' DO NOTHING`,
      );
      await run(await fixture(randomUUID()), await fixture(randomUUID()));
    } finally {
      await db.query('ROLLBACK');
    }
  }

  it('keeps VPN snapshots valid and protects tenant and DIGITAL references', () =>
    withTenants(async (a, b) => {
      const line = randomUUID();
      await db.query(insertLine, [a.tenantId, line, a.digital, a.variant, a.bot]);
      await db.query(insertLine, [b.tenantId, randomUUID(), b.digital, b.variant, b.bot]);
      await reject(
        insertLine,
        [a.tenantId, randomUUID(), a.vpn, a.variant, a.bot],
        '23503',
        'dp_order_lines_order_fk',
      );
      await reject(
        insertLine,
        [a.tenantId, randomUUID(), b.digital, a.variant, a.bot],
        '23503',
        'dp_order_lines_order_fk',
      );
      await reject(
        insertLine,
        [a.tenantId, randomUUID(), a.digital, a.variant, b.bot],
        '23503',
        'dp_order_lines_bot_fk',
      );
      await reject(
        'UPDATE orders SET panel_id = NULL WHERE id = $1',
        [a.vpn],
        '23514',
        'orders_domain_line_shape_check',
      );
      await reject(
        'UPDATE orders SET panel_id = $1 WHERE id = $2',
        [a.panel, a.digital],
        '23514',
        'orders_domain_line_shape_check',
      );

      await db.query('SET LOCAL ROLE nexa_app');
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [a.tenantId]);
      expect((await db.query('SELECT id FROM dp_order_lines')).rows).toEqual([{ id: line }]);
      await reject(insertLine, [a.tenantId, randomUUID(), a.digital, a.variant, a.bot], '42501');
      await reject(
        'UPDATE dp_order_lines SET inputs_ciphertext = NULL WHERE id = $1',
        [line],
        '42501',
      );
      await reject('DELETE FROM dp_order_lines WHERE id = $1', [line], '42501');
      await reject(
        `INSERT INTO dp_inventory_items (tenant_id, id, variant_id, code_ciphertext, code_key_id, state, created_at)
         VALUES ($1, $2, $3, 'fixture', 'fixture', 'ALLOCATED', now())`,
        [a.tenantId, randomUUID(), a.variant],
        '42501',
      );
    }));

  it('keeps inventory custody and audit protections after rollback reapplies blanket DML grants', () =>
    withTenants(async (a) => {
      const [line, item, allocation, audit] = Array.from({ length: 4 }, () => randomUUID());
      await db.query(insertLine, [a.tenantId, line, a.digital, a.variant, a.bot]);
      await db.query(
        `INSERT INTO dp_inventory_items
           (tenant_id, id, variant_id, state, code_ciphertext, code_key_id, created_at)
         VALUES ($1, $2, $3, 'ALLOCATED', 'fixture', 'fixture', now())`,
        [a.tenantId, item, a.variant],
      );
      await db.query(
        `INSERT INTO dp_allocations
           (tenant_id, id, order_line_id, item_id, variant_id, seq, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, 1, 'SALE', now())`,
        [a.tenantId, allocation, line, item, a.variant],
      );
      await db.query(
        'INSERT INTO dp_inventory_deliveries (tenant_id, allocation_id, delivered_at) VALUES ($1, $2, now())',
        [a.tenantId, allocation],
      );
      await db.query(
        `INSERT INTO dp_reveal_audits (tenant_id, id, customer_id, allocation_id, request_key, viewed_at)
         VALUES ($1, $2, $3, $4, 'fixture', now())`,
        [a.tenantId, audit, a.customer, allocation],
      );
      // The exact blanket grant present in R0's grant-restore block. Its binary
      // does not know these later inventory tables or their column ACLs.
      await db.query(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexa_app, nexa_system',
      );
      await db.query('SET LOCAL ROLE nexa_app');
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [a.tenantId]);

      await reject(
        `INSERT INTO dp_inventory_items
         (tenant_id, id, variant_id, state, code_ciphertext, code_key_id, created_at)
         VALUES ($1, $2, $3, 'ALLOCATED', 'fixture', 'fixture', now())`,
        [a.tenantId, randomUUID(), a.variant],
        '42501',
      );
      await reject(
        `INSERT INTO dp_inventory_items
         (tenant_id, id, variant_id, hold_version, code_ciphertext, code_key_id, created_at)
         VALUES ($1, $2, $3, 1, 'fixture', 'fixture', now())`,
        [a.tenantId, randomUUID(), a.variant],
        '42501',
      );
      const available = await db.query(
        `INSERT INTO dp_inventory_items
         (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
         VALUES ($1, $2, $3, 'fixture', 'fixture', now()) RETURNING state`,
        [a.tenantId, randomUUID(), a.variant],
      );
      expect(available.rows).toEqual([{ state: 'AVAILABLE' }]);
      await reject(insertLine, [a.tenantId, randomUUID(), a.digital, a.variant, a.bot], '42501');
      await reject(
        'INSERT INTO dp_inventory_deliveries (tenant_id, allocation_id, delivered_at) VALUES ($1, $2, now())',
        [a.tenantId, allocation],
        '42501',
      );
      for (const [statement, id] of [
        ["UPDATE dp_inventory_items SET state = 'REMOVED' WHERE id = $1", item],
        ['UPDATE dp_order_lines SET quantity = 2 WHERE id = $1', line],
        ['UPDATE dp_allocations SET seq = 2 WHERE id = $1', allocation],
        ['DELETE FROM dp_inventory_deliveries WHERE allocation_id = $1', allocation],
        ['DELETE FROM dp_reveal_audits WHERE id = $1', audit],
      ] as const) {
        expect((await db.query(statement, [id])).rowCount).toBe(0);
      }

      // Archive custody still holds: an explicitly scoped system role can lock and update.
      await db.query('SET LOCAL ROLE nexa_system');
      await db.query("SELECT set_config('app.system_reason', 'test-tenant-archive', true)");
      expect(
        (await db.query('SELECT id FROM dp_inventory_items WHERE id = $1 FOR UPDATE', [item]))
          .rowCount,
      ).toBe(1);
      expect(
        (await db.query('UPDATE dp_reveal_audits SET viewed_at = now() WHERE id = $1', [audit]))
          .rowCount,
      ).toBe(1);
    }));

  it('defaults digital payment methods off and refuses another attempt on an unresolved refund', () =>
    withTenants(async (a, b) => {
      const gateway = await db.query(
        `INSERT INTO payment_gateway_domain_settings
           (tenant_id, provider, bounds_currency, pending_lifetime_minutes, late_payment_policy)
         VALUES ($1, 'MANUAL_TRANSFER', 'IRT', 30, 'REVIEW') RETURNING enabled`,
        [a.tenantId],
      );
      expect(gateway.rows).toEqual([{ enabled: false }]);

      const digitalRefund = randomUUID();
      const vpnRefund = randomUUID();
      const wrongOrderRefund = randomUUID();
      const missingOrderRefund = randomUUID();
      const otherTenantOrderRefund = randomUUID();
      const wrongCustomerRefund = randomUUID();
      for (const [refund, payment, order, customer] of [
        [digitalRefund, a.digitalPayment, a.digital, a.customer],
        [vpnRefund, a.vpnPayment, a.vpn, a.customer],
        [wrongOrderRefund, a.digitalPayment, a.vpn, a.customer],
        [missingOrderRefund, a.digitalPayment, null, a.customer],
        [otherTenantOrderRefund, a.digitalPayment, b.digital, a.customer],
        [wrongCustomerRefund, a.digitalPayment, a.digital, b.customer],
      ]) {
        await db.query(
          `INSERT INTO refunds (id, tenant_id, customer_id, payment_id, order_id, channel, amount, currency, reason)
           VALUES ($1, $2, $3, $4, $5, 'EXTERNAL_MANUAL', 50, 'IRT', 'Fixture only')`,
          [refund, a.tenantId, customer, payment, order],
        );
      }
      const newAttempt = `INSERT INTO refund_provider_attempts (tenant_id, refund_id, n, attempt_key)
        VALUES ($1, $2, $3, $2::uuid::text || '-' || $3::integer)`;
      const domainCheck = 'refund_provider_attempts_digital_payment_check';
      await reject(newAttempt, [a.tenantId, digitalRefund, 1], '23514', domainCheck);
      await db.query(
        `UPDATE payments
         SET state = 'CONFIRMED', confirmed_at = now(), evidence_kind = 'OPERATOR_REVIEW'
         WHERE tenant_id = $1 AND id IN ($2, $3)`,
        [a.tenantId, a.digitalPayment, a.vpnPayment],
      );
      for (const refund of [
        vpnRefund,
        wrongOrderRefund,
        missingOrderRefund,
        otherTenantOrderRefund,
        wrongCustomerRefund,
      ]) {
        await reject(newAttempt, [a.tenantId, refund, 1], '23514', domainCheck);
      }
      await reject(newAttempt, [b.tenantId, digitalRefund, 1], '23514', domainCheck);
      await db.query(newAttempt, [a.tenantId, digitalRefund, 1]);
      await db.query(
        `UPDATE refund_provider_attempts SET state = 'UNKNOWN', request_sent_at = now()
         WHERE tenant_id = $1 AND refund_id = $2`,
        [a.tenantId, digitalRefund],
      );
      await reject(
        newAttempt,
        [a.tenantId, digitalRefund, 2],
        '23505',
        'refund_provider_attempts_open_or_succeeded_key',
      );
    }));
});
