import { randomUUID } from 'node:crypto';
import {
  DEFAULT_DIGITAL_SUPPORT_POLICY,
  miniAppDigitalOrderSupportSchema,
  type DigitalSupportPolicy,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DigitalFulfillmentService } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/digital-fulfillment.service';
import { DrizzleDigitalFulfillmentRepository } from '../../apps/api/src/modules/commerce/digital-fulfillment/infrastructure/drizzle-digital-fulfillment.repository';
import { DrizzleDigitalInventory } from '../../apps/api/src/modules/commerce/digital-inventory/infrastructure/drizzle-digital-inventory';
import { DrizzleDigitalOrderStock } from '../../apps/api/src/modules/commerce/digital-order-stock/stock.repository';
import { DigitalSupportService } from '../../apps/api/src/modules/control/support/application/digital-support.service';
import { DrizzleDigitalSupportOrderReader } from '../../apps/api/src/modules/control/support/infrastructure/drizzle-digital-support-order.reader';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../apps/api/src/infrastructure/persistence/database';
import { migrateOnce, testAppDatabaseUrl, testOwnerDatabaseUrl } from './harness';

const now = new Date('2026-01-01T10:00:00Z');
const plan =
  '{"strategy":"INVENTORY","steps":[{"kind":"ALLOCATE_INVENTORY"}],"revealAfter":"COMPLETION"}';

describe('paid digital fulfillment', () => {
  let owner: DatabaseHandle;
  let app: DatabaseHandle;
  let primary: string;
  const service = new DigitalFulfillmentService(
    new DrizzleDigitalFulfillmentRepository(),
    new DrizzleDigitalOrderStock(),
    { uuid: randomUUID, callbackRef: randomUUID },
  );

  beforeAll(async () => {
    const ownerUrl = testOwnerDatabaseUrl();
    await migrateOnce(ownerUrl);
    owner = createDatabase(ownerUrl, 2);
    app = createDatabase(testAppDatabaseUrl(ownerUrl), 3);
    expect(await app.scopeEnforcement()).toBe('enforcing');
    const proposedPrimary = randomUUID();
    await owner.db.execute(sql`
      INSERT INTO tenants (id, kind, slug, display_name)
      VALUES (${proposedPrimary}, 'PRIMARY', 'digital-fulfillment-root', 'Synthetic')
      ON CONFLICT (kind) WHERE kind = 'PRIMARY' DO NOTHING`);
    const result = await owner.db.execute(sql`SELECT id FROM tenants WHERE kind = 'PRIMARY'`);
    primary = (result.rows[0] as { id: string }).id;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
  });

  async function seed(quantity: number, stock: number, fulfillmentPlan = plan) {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const orderId = randomUUID();
    const paymentId = randomUUID();
    const bot = randomUUID();
    const variant = randomUUID();
    const category = randomUUID();
    const product = randomUUID();
    const line = randomUUID();
    const firstItem = randomUUID();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name)
        VALUES (${tenantId}, 'HOSTED', ${primary}, ${'fixture-' + tenantId}, 'Synthetic')`);
      await tx.execute(sql`INSERT INTO customers (id, tenant_id, telegram_user_id)
        VALUES (${customerId}, ${tenantId}, 1)`);
      await tx.execute(sql`INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
        VALUES (${bot}, ${tenantId}, ${bot}, 'fixture', 'fixture')`);
      await tx.execute(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
        VALUES (${tenantId}, ${category}, 'Synthetic', ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
        VALUES (${tenantId}, ${product}, ${category}, 'Synthetic', ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa,
        price_amount, currency, fulfillment_plan, created_at)
        VALUES (${tenantId}, ${variant}, ${product}, 'Synthetic', 100, 'IRT', ${fulfillmentPlan}::jsonb, ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain,
        state, confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
        subtotal_amount, total_amount, currency, quote)
        VALUES (${orderId}, ${tenantId}, ${customerId}, 'DIGITAL_PRODUCT', 'DIGITAL',
          'PAID', ${now.toISOString()}, ${now.toISOString()}, 'Synthetic', 100, ${quantity},
          ${BigInt(quantity) * 100n}, ${BigInt(quantity) * 100n}, 'IRT', '{}')`);
      await tx.execute(sql`INSERT INTO payments (id, tenant_id, customer_id, order_id, method,
        state, amount, currency, reference, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain)
        VALUES (${paymentId}, ${tenantId}, ${customerId}, ${orderId}, 'GATEWAY', 'CONFIRMED',
          ${BigInt(quantity) * 100n}, 'IRT', ${paymentId}, ${now.toISOString()}, 'TELEGRAM_STARS', 'GATEWAY_CALLBACK',
          ${now.toISOString()}, 'DIGITAL')`);
      await tx.execute(sql`INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id,
        variant_revision, product_title, variant_title, quantity, unit_price_amount, currency,
        policy, fulfillment_plan, terms_text_hash, bot_instance_id, sales_channel, created_at)
        VALUES (${tenantId}, ${line}, ${orderId}, ${variant}, 1, 'Synthetic', 'Synthetic', ${quantity},
          100, 'IRT', '{}', ${fulfillmentPlan}::jsonb, repeat('a',64), ${bot}, 'TELEGRAM_BOT', ${now.toISOString()})`);
      for (let index = 0; index < stock; index += 1) {
        const item = index === 0 ? firstItem : randomUUID();
        await tx.execute(sql`INSERT INTO dp_inventory_items (tenant_id, id, variant_id, state,
          reserved_order_line_id, reserved_until, code_ciphertext, code_key_id, created_at)
          VALUES (${tenantId}, ${item}, ${variant}, 'RESERVED', ${line},
            ${now.toISOString()}::timestamptz + interval '15 minutes', 'fixture', 'fixture', ${now.toISOString()})`);
      }
    });
    const scope = {
      tenantId: tenantId as TenantContext['tenantId'],
      botInstanceId: bot as TenantContext['botInstanceId'],
    };
    return { scope, orderId, paymentId, customerId, firstItem, lineId: line };
  }

  type Fixture = Awaited<ReturnType<typeof seed>>;

  it('projects only owned digital support facts, using the database app role and a human route', async () => {
    const fixture = await seed(1, 1);
    const outsider = await seed(1, 0);
    const result = await owner.db.execute<{ code: string }>(sql`
      SELECT code FROM orders WHERE tenant_id = ${fixture.scope.tenantId} AND id = ${fixture.orderId}`);
    const code = result.rows[0]?.code;
    if (code === undefined) throw new Error('Synthetic order code is missing.');

    await settle(fixture);
    await owner.db.execute(sql`
      INSERT INTO refunds (id, tenant_id, customer_id, payment_id, order_id, channel, amount, currency, reason)
      VALUES (${randomUUID()}, ${fixture.scope.tenantId}, ${fixture.customerId},
        ${fixture.paymentId}, ${fixture.orderId}, 'PROVIDER', 50, 'IRT', 'Synthetic reason')`);
    let supportReads = 0;
    let policy: DigitalSupportPolicy = DEFAULT_DIGITAL_SUPPORT_POLICY;
    const support = new DigitalSupportService(
      new DrizzleDigitalSupportOrderReader(app.db),
      async () => {
        supportReads += 1;
        return ['@digital_support'];
      },
      async () => policy,
    );
    const customer = fixture.customerId as UserId;
    const response = await support.forOrder(fixture.scope, customer, ` #${code.toLowerCase()} `);
    expect(miniAppDigitalOrderSupportSchema.parse(response)).toEqual({
      businessDomain: 'DIGITAL',
      mode: 'HUMAN_HANDOFF_ONLY',
      orderCode: code,
      order: {
        productTitle: 'Synthetic',
        variantTitle: 'Synthetic',
        region: null,
        quantity: 1,
        orderState: 'PAID',
        paymentStates: ['CONFIRMED'],
        fulfillmentState: 'DELIVERED',
        refundStates: ['REQUESTED'],
      },
      supportUrl: 'https://t.me/digital_support',
    });
    expect(await support.forOrder(fixture.scope, outsider.customerId as UserId, code)).toBeNull();
    expect(await support.forOrder(outsider.scope, customer, code)).toBeNull();
    expect(
      await support.forOrder(
        { ...fixture.scope, botInstanceId: outsider.scope.botInstanceId },
        customer,
        code,
      ),
    ).toBeNull();
    expect(await support.forOrder(fixture.scope, customer, 'not a code')).toBeNull();
    policy = {
      mode: 'DISABLED',
      topics: { ...policy.topics, orderTracking: true, paymentQuestions: true },
    };
    const disabled = miniAppDigitalOrderSupportSchema.parse(
      await support.forOrder(fixture.scope, customer, code),
    );
    expect(disabled).toEqual({ ...response, mode: 'DISABLED', supportUrl: null });
    expect(
      miniAppDigitalOrderSupportSchema.safeParse({
        ...disabled,
        supportUrl: 'https://t.me/digital_support',
      }).success,
    ).toBe(false);
    expect(supportReads).toBe(1);
  });

  async function settle(
    fixture: Fixture,
    options: { rollback?: boolean; requireRefund?: boolean } = {},
  ) {
    const { scope } = fixture;
    return withDatabaseScope(scope, () =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM payments
          WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.paymentId} FOR UPDATE`);
        await tx.execute(sql`SELECT id FROM orders
          WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.orderId} FOR UPDATE`);
        const outcome = await service.settle(
          scope,
          { ...fixture, now, sellableThrough: now, requireRefund: options.requireRefund === true },
          { tx, scope },
        );
        if (options.rollback) throw new Error('test interruption');
        return outcome;
      }),
    );
  }

  async function revealItem(
    fixture: Fixture,
    allocationId: string,
    customerId = fixture.customerId,
  ) {
    const { scope } = fixture;
    return withDatabaseScope(scope, () =>
      app.db.transaction(async (tx) => {
        const item = await new DrizzleDigitalInventory().findDelivered(
          {
            tenantId: scope.tenantId,
            customerId,
            botInstanceId: String(scope.botInstanceId),
            orderId: fixture.orderId,
            allocationId,
            now,
          },
          { tx, scope },
        );
        return item?.id;
      }),
    );
  }

  async function counts(fixture: Fixture) {
    const { scope } = fixture;
    const result = await owner.db.execute(sql`SELECT
      (SELECT count(*)::int FROM dp_allocations WHERE tenant_id = ${scope.tenantId}) AS allocations,
      (SELECT count(*)::int FROM dp_inventory_deliveries WHERE tenant_id = ${scope.tenantId}) AS deliveries,
      (SELECT state FROM dp_order_fulfillments WHERE tenant_id = ${scope.tenantId}) AS fulfillment,
      (SELECT state FROM orders WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.orderId}) AS order_state,
      (SELECT count(*)::int FROM wallet_entries WHERE tenant_id = ${scope.tenantId}) AS wallet`);
    return result.rows[0];
  }

  it('allocates the full quantity once on concurrent settlement and grants separate delivery entitlements', async () => {
    const fixture = await seed(2, 2);
    expect(await Promise.all([settle(fixture), settle(fixture)])).toEqual([
      'DELIVERED',
      'DELIVERED',
    ]);
    const allocations = await owner.db.execute<{ id: string }>(sql`SELECT id FROM dp_allocations
      WHERE tenant_id = ${fixture.scope.tenantId} AND item_id = ${fixture.firstItem}`);
    const allocationId = allocations.rows[0]?.id;
    expect(allocationId).toBeDefined();
    await expect(revealItem(fixture, String(allocationId))).resolves.toBe(fixture.firstItem);
    await expect(revealItem(fixture, String(allocationId))).resolves.toBe(fixture.firstItem);
    await expect(revealItem(fixture, String(allocationId), randomUUID())).resolves.toBeUndefined();
    expect(await counts(fixture)).toEqual({
      allocations: 2,
      deliveries: 2,
      fulfillment: 'DELIVERED',
      order_state: 'PAID',
      wallet: 0,
    });
  });

  it('rolls back allocation, fulfillment and delivery together, then retries safely', async () => {
    const fixture = await seed(1, 1);
    await expect(settle(fixture, { rollback: true })).rejects.toThrow('test interruption');
    expect(await counts(fixture)).toMatchObject({
      allocations: 0,
      deliveries: 0,
      fulfillment: null,
    });
    await expect(settle(fixture)).resolves.toBe('DELIVERED');
    expect(await counts(fixture)).toMatchObject({ allocations: 1, deliveries: 1 });
  });

  it('requires the scoped system path even for a tenant writing its own fulfillment fact', async () => {
    const fixture = await seed(1, 0);
    await expect(
      withDatabaseScope(fixture.scope, () =>
        app.withClient((client) =>
          client.query(
            `INSERT INTO dp_order_fulfillments (tenant_id, order_id, customer_id,
               order_line_id, payment_id, state, settled_at)
             VALUES ($1, $2, $3, $4, $5, 'REFUND_REQUESTED', $6)`,
            [
              fixture.scope.tenantId,
              fixture.orderId,
              fixture.customerId,
              fixture.lineId,
              fixture.paymentId,
              now,
            ],
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await counts(fixture)).toMatchObject({ fulfillment: null });
  });

  it('refuses to complete another tenant’s paid order from a tenant-bound transaction', async () => {
    const customer = await seed(1, 0);
    const other = await seed(1, 0);
    const repository = new DrizzleDigitalFulfillmentRepository();
    await expect(
      withDatabaseScope(other.scope, () =>
        app.db.transaction((tx) =>
          repository.complete(
            customer.scope,
            { ...customer, outcome: 'REFUND_REQUESTED', allocationIds: [], now },
            { tx, scope: other.scope },
          ),
        ),
      ),
    ).rejects.toThrow('Digital fulfillment transaction scope mismatch.');
    expect(await counts(customer)).toMatchObject({ fulfillment: null, deliveries: 0 });
  });

  it('rejects a confirmed payment for another digital order of the same tenant and customer', async () => {
    const fixture = await seed(1, 0);
    const otherOrderId = randomUUID();
    const otherPaymentId = randomUUID();
    const { tenantId } = fixture.scope;
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain,
        state, confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
        subtotal_amount, total_amount, currency, quote)
        SELECT ${otherOrderId}, tenant_id, customer_id, purpose, business_domain, state,
          confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
          subtotal_amount, total_amount, currency, quote FROM orders
        WHERE tenant_id = ${tenantId} AND id = ${fixture.orderId}`);
      await tx.execute(sql`INSERT INTO payments (id, tenant_id, customer_id, order_id, method, state,
        amount, currency, reference, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain)
        SELECT ${otherPaymentId}, tenant_id, customer_id, ${otherOrderId}, method, state, amount,
          currency, ${otherPaymentId}, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain
        FROM payments WHERE tenant_id = ${tenantId} AND id = ${fixture.paymentId}`);
    });
    await expect(
      owner.withClient((client) =>
        client.query(
          `INSERT INTO dp_order_fulfillments (tenant_id, order_id, customer_id,
             order_line_id, payment_id, state, settled_at)
           VALUES ($1, $2, $3, $4, $5, 'REFUND_REQUESTED', $6)`,
          [tenantId, fixture.orderId, fixture.customerId, fixture.lineId, otherPaymentId, now],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'Digital fulfillment must reference its own payment and order line',
    });
    expect(await counts(fixture)).toMatchObject({ fulfillment: null });
  });

  it('records an authoritative late charge as refund-requested even with sellable stock', async () => {
    const fixture = await seed(1, 1);
    await expect(settle(fixture, { requireRefund: true })).resolves.toBe('REFUND_REQUESTED');
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    expect(await counts(fixture)).toMatchObject({
      allocations: 0,
      deliveries: 0,
      fulfillment: 'REFUND_REQUESTED',
      order_state: 'PAID',
      wallet: 0,
    });
  });

  it('keeps an already-paid unsupported plan as an obligation without exposing inventory', async () => {
    const manual = JSON.stringify({
      strategy: 'MANUAL',
      steps: [{ kind: 'MANUAL_ACTION', instructionsFa: 'آزمایشی' }],
      revealAfter: 'COMPLETION',
    });
    const fixture = await seed(1, 1, manual);
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    expect(await counts(fixture)).toMatchObject({
      allocations: 0,
      deliveries: 0,
      fulfillment: 'REFUND_REQUESTED',
      order_state: 'PAID',
    });
  });

  it('keeps a paid refund obligation without partial allocations or wallet credit', async () => {
    const fixture = await seed(2, 1);
    const peer = await seed(1, 1);
    await expect(settle({ ...fixture, customerId: peer.customerId })).rejects.toThrow(
      'requires the confirmed payment and its paid order',
    );
    await expect(settle({ ...fixture, scope: peer.scope })).rejects.toThrow(
      'requires the confirmed payment and its paid order',
    );
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    expect(await counts(fixture)).toEqual({
      allocations: 0,
      deliveries: 0,
      fulfillment: 'REFUND_REQUESTED',
      order_state: 'PAID',
      wallet: 0,
    });
    expect(await counts(peer)).toMatchObject({ allocations: 0, deliveries: 0, fulfillment: null });
  });
});
