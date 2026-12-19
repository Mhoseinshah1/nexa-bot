import { randomUUID } from 'node:crypto';

import type { OrderId, PaymentId, TenantId } from '@nexa/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommercialDomainReader } from '../../apps/api/src/infrastructure/persistence/commercial-domain.reader.js';
import * as schema from '../../apps/api/src/infrastructure/persistence/schema.js';
import { DrizzleOpsLogFacts } from '../../apps/api/src/modules/commerce/ops-log/infrastructure/drizzle-ops-log-facts.js';
import { DrizzleOrderRepository } from '../../apps/api/src/modules/commerce/orders/infrastructure/drizzle-order.repository.js';
import { DrizzlePaymentRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-payment.repository.js';
import { DrizzleReceiptReviewFactsReader } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-receipt-review-facts.reader.js';
import { migrateOnce, testConfig } from './harness';

describe('R0 commercial domain reads', () => {
  let db: Client;
  beforeAll(async () => {
    const { DATABASE_URL } = testConfig();
    await migrateOnce(DATABASE_URL);
    db = new Client(DATABASE_URL);
    await db.connect();
  }, 120_000);
  afterAll(async () => db?.end());

  async function fixture(tenantId: TenantId, domain: 'VPN' | 'DIGITAL') {
    const vpn = domain === 'VPN';
    const [customerId, orderId, paymentId, panelId, productId] = Array.from({ length: 5 }, () =>
      randomUUID(),
    );
    await db.query(
      'INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 7123456) ON CONFLICT DO NOTHING',
      [customerId, tenantId],
    );
    if (vpn) {
      await db.query(
        "INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status) VALUES ($1, $2, $1::uuid::text, 'sanaei', 'https://r0.example.test', 'ACTIVE')",
        [panelId, tenantId],
      );
      await db.query(
        `INSERT INTO products
          (id, tenant_id, title, status, duration_days, traffic_bytes, panel_id, price_amount, price_currency)
          VALUES ($1, $2, $1::uuid::text, 'ACTIVE', 30, 1073741824, $3, 100000, 'IRT')`,
        [productId, tenantId, panelId],
      );
    }
    await db.query(
      `INSERT INTO orders (id, tenant_id, customer_id, purpose, product_id, panel_id,
           line_title, line_duration_days, line_traffic_bytes, line_unit_price_amount,
           subtotal_amount, total_amount, currency, quote, business_domain)
         VALUES ($1, $2, (SELECT id FROM customers WHERE tenant_id = $2), $3, $4, $5, 'R0',
           $6, $7, 100000, 100000, 100000, 'IRT', '{}'::jsonb, $8)`,
      [
        orderId,
        tenantId,
        vpn ? 'NEW_SERVICE' : 'DIGITAL_PRODUCT',
        vpn ? productId : null,
        vpn ? panelId : null,
        vpn ? 30 : null,
        vpn ? 1073741824 : null,
        domain,
      ],
    );
    await db.query(
      `INSERT INTO payments (id, tenant_id, customer_id, order_id, method, amount,
           currency, reference, expires_at, gateway_provider, business_domain)
        VALUES ($1, $2, (SELECT id FROM customers WHERE tenant_id = $2), $3, 'MANUAL_TRANSFER',
           100000, 'IRT', $1::uuid::text, now() + interval '1 hour', 'MANUAL_TRANSFER', $4)`,
      [paymentId, tenantId, orderId, domain],
    );
    return { orderId: orderId as OrderId, paymentId: paymentId as PaymentId };
  }

  it('splits ALL headers by domain and tenant while keeping DIGITAL out of VPN reads and locks', async () => {
    const database = drizzle(db, { schema });
    const tenantId = randomUUID() as TenantId;
    const secondTenantId = randomUUID() as TenantId;
    const scope = { tenantId, botInstanceId: null };
    await db.query('BEGIN');
    try {
      const primaryId = randomUUID();
      await db.query(
        `INSERT INTO tenants (id, kind, slug, display_name)
         VALUES ($1, 'PRIMARY', $2, 'R0 fixture owner')
         ON CONFLICT (kind) WHERE kind = 'PRIMARY' DO NOTHING`,
        [primaryId, `r0-primary-${primaryId}`],
      );
      await db.query(
        `INSERT INTO tenants (id, kind, slug, display_name, parent_tenant_id)
         SELECT fixture.id, 'HOSTED', 'r0-' || fixture.id, 'R0 hosted', owner.id
           FROM (VALUES ($1::uuid), ($2::uuid)) AS fixture(id)
           CROSS JOIN tenants owner
          WHERE owner.kind = 'PRIMARY'`,
        [tenantId, secondTenantId],
      );
      const vpn = await fixture(tenantId, 'VPN');
      const digital = await fixture(tenantId, 'DIGITAL');
      await fixture(secondTenantId, 'DIGITAL');

      const reader = new CommercialDomainReader(database);
      const orders = await reader.listOrders(scope, 'ALL', 5);
      const payments = await reader.listPayments(scope, 'ALL', 5);
      expect(orders.VPN?.items.map(({ id }) => id)).toEqual([vpn.orderId]);
      expect(orders.DIGITAL?.items.map(({ id }) => id)).toEqual([digital.orderId]);
      expect(payments.VPN?.items.map(({ id }) => id)).toEqual([vpn.paymentId]);
      expect(payments.DIGITAL?.items.map(({ id }) => id)).toEqual([digital.paymentId]);

      const oldOrders = new DrizzleOrderRepository(database);
      const oldPayments = new DrizzlePaymentRepository(database);
      expect(await oldOrders.lock(scope, vpn.orderId, database)).toBe(true);
      expect(await oldOrders.lock(scope, digital.orderId, database)).toBe(false);
      expect(await oldOrders.findById(scope, digital.orderId, database)).toBeNull();
      expect(await oldPayments.findByIdForUpdate(scope, vpn.paymentId, database)).not.toBeNull();
      expect(await oldPayments.findByIdForUpdate(scope, digital.paymentId, database)).toBeNull();

      const tx = { scope, tx: database };
      const ops = new DrizzleOpsLogFacts(database);
      expect(await ops.order(scope, vpn.orderId, tx)).toMatchObject({ durationDays: 30 });
      expect(await ops.order(scope, digital.orderId, tx)).toBeNull();

      const receipt = new DrizzleReceiptReviewFactsReader(database);
      expect(await receipt.factsFor(scope, vpn.orderId, tx)).toMatchObject({ durationDays: 30 });
      expect(await receipt.factsFor(scope, digital.orderId, tx)).toMatchObject({
        purpose: null,
        productTitle: null,
      });
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
