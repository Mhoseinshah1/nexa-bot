import { randomUUID } from 'node:crypto';
import type { TenantContext } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../apps/api/src/infrastructure/persistence/database';
import {
  DrizzleUnitOfWork,
  type TransactionScope,
} from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { UNGATED } from '../../apps/api/src/infrastructure/persistence/write-gate';
import type {
  StockHold,
  StockTarget,
} from '../../apps/api/src/modules/commerce/digital-order-stock/ports';
import { DrizzleDigitalOrderStock } from '../../apps/api/src/modules/commerce/digital-order-stock/stock.repository';
import { migrateOnce, testAppDatabaseUrl, testConfig } from './harness';

const NOW = new Date('2030-01-01T10:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

describe('digital order stock under application-role RLS', () => {
  const repository = new DrizzleDigitalOrderStock();
  let db: Client;
  let application: DatabaseHandle;
  let uow: DrizzleUnitOfWork;

  beforeAll(async () => {
    const { DATABASE_URL } = testConfig();
    await migrateOnce(DATABASE_URL);
    db = new Client(DATABASE_URL);
    await db.connect();
    application = createDatabase(testAppDatabaseUrl(DATABASE_URL), 4);
    uow = new DrizzleUnitOfWork(application.db, UNGATED);
    await db.query(
      `INSERT INTO tenants (id, kind, slug, display_name)
       VALUES (gen_random_uuid(), 'PRIMARY', 'stock-fixture-root', 'Stock fixture root')
       ON CONFLICT (kind) WHERE kind = 'PRIMARY' DO NOTHING`,
    );
  }, 240_000);

  afterAll(async () => {
    await application?.close();
    await db?.end();
  });

  async function fixture() {
    const tenantId = randomUUID() as TenantContext['tenantId'];
    const scope: TenantContext = { tenantId, botInstanceId: null };
    const [category, product, variantId, customer, bot] = Array.from({ length: 5 }, () =>
      randomUUID(),
    ) as [string, string, string, string, string];
    await db.query(
      `INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name)
      SELECT $1, 'HOSTED', id, 'stock-' || $1::uuid, 'Fixture' FROM tenants WHERE kind = 'PRIMARY'`,
      [tenantId],
    );
    await db.query('INSERT INTO customers (id, tenant_id, telegram_user_id) VALUES ($1, $2, 1)', [
      customer,
      tenantId,
    ]);
    await db.query(
      `INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
      VALUES ($1, $2, $1::uuid::text, 'fixture', 'fixture')`,
      [bot, tenantId],
    );
    await db.query(
      "INSERT INTO dp_categories (tenant_id, id, title_fa, created_at) VALUES ($1, $2, 'Fixture', now())",
      [tenantId, category],
    );
    await db.query(
      "INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at) VALUES ($1, $2, $3, 'Fixture', now())",
      [tenantId, product, category],
    );
    await db.query(
      `INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount, currency, fulfillment_plan, created_at)
      VALUES ($1, $2, $3, 'Fixture', 100, 'IRT', '{}', now())`,
      [tenantId, variantId, product],
    );
    return {
      scope,
      async order(quantity: number): Promise<StockTarget> {
        const orderId = randomUUID();
        const lineId = randomUUID();
        await db.query(
          `INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain, state,
           line_title, line_quantity, line_unit_price_amount, subtotal_amount, total_amount, currency, quote)
           VALUES ($1, $2, $3, 'DIGITAL_PRODUCT', 'DIGITAL', 'AWAITING_PAYMENT', 'Fixture', $4, 100, $5, $5, 'IRT', '{}')`,
          [orderId, tenantId, customer, quantity, quantity * 100],
        );
        await db.query(
          `INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id, variant_revision,
          product_title, variant_title, quantity, unit_price_amount, currency, policy, fulfillment_plan,
          terms_text_hash, bot_instance_id, sales_channel, created_at)
          VALUES ($1, $2, $3, $4, 1, 'Fixture', 'Fixture', $5, 100, 'IRT', '{}', '{}',
            repeat('a',64), $6, 'TELEGRAM_BOT', now())`,
          [tenantId, lineId, orderId, variantId, quantity, bot],
        );
        return { orderId, lineId, variantId, quantity };
      },
      async item(expiresAt: Date | null = null) {
        const id = randomUUID();
        await db.query(
          `INSERT INTO dp_inventory_items (tenant_id, id, variant_id, code_ciphertext, code_key_id, expires_at, created_at)
          VALUES ($1, $2, $3, 'synthetic-only', 'fixture', $4, now())`,
          [tenantId, id, variantId, expiresAt],
        );
        return id;
      },
      async state(id: string) {
        return (
          await db.query(
            `SELECT state, reserved_order_line_id AS line, hold_version AS version, reserved_until AS deadline
          FROM dp_inventory_items WHERE tenant_id = $1 AND id = $2`,
            [tenantId, id],
          )
        ).rows[0];
      },
    };
  }

  function orderTx<T>(
    scope: TenantContext,
    input: StockTarget,
    work: (tx: TransactionScope) => Promise<T>,
  ) {
    return uow.run(scope, async (tx) => {
      await tx.tx.execute(
        sql`SELECT id FROM orders WHERE tenant_id = ${scope.tenantId} AND id = ${input.orderId} FOR UPDATE`,
      );
      return work(tx);
    });
  }

  function hold(target: StockTarget, now = NOW, until = at(15)): StockHold {
    return { ...target, now, until, sellableThrough: until };
  }

  it('uses the app role, excludes stock at the expiry cutoff, and leaves no partial reservation', async () => {
    const f = await fixture();
    const target = await f.order(2);
    const sellable = await f.item();
    const expiring = await f.item(at(15));
    const other = await fixture();
    await other.item();
    expect(
      await orderTx(f.scope, target, async (tx) => {
        const result = await repository.reserve(f.scope, hold(target), tx);
        expect((await tx.tx.execute(sql`SELECT current_user AS role`)).rows).toEqual([
          { role: 'nexa_app' },
        ]);
        return result;
      }),
    ).toBe(false);
    expect(
      await orderTx(f.scope, target, (tx) =>
        repository.allocate(
          f.scope,
          {
            ...target,
            now: NOW,
            sellableThrough: at(15),
            allocationIds: [randomUUID(), randomUUID()],
          },
          tx,
        ),
      ),
    ).toBeNull();
    expect(await f.state(sellable)).toMatchObject({ state: 'AVAILABLE', version: 0 });
    expect(await f.state(expiring)).toMatchObject({ state: 'AVAILABLE', version: 0 });
    await expect(
      orderTx(other.scope, target, (tx) => repository.reserve(other.scope, hold(target), tx)),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
  });

  it('allows only one order to reserve the last row while its transaction is open', async () => {
    const f = await fixture();
    const one = await f.order(1);
    const two = await f.order(1);
    const item = await f.item();
    const locked = deferred<boolean>();
    const commit = deferred<void>();
    const first = orderTx(f.scope, one, async (tx) => {
      const result = await repository.reserve(f.scope, hold(one), tx);
      locked.resolve(result);
      await commit.promise;
      return result;
    });
    void first.catch(locked.reject);
    try {
      expect(await locked.promise).toBe(true);
      expect(await orderTx(f.scope, two, (tx) => repository.reserve(f.scope, hold(two), tx))).toBe(
        false,
      );
    } finally {
      commit.resolve(undefined);
      await first;
    }
    expect(await f.state(item)).toMatchObject({ state: 'RESERVED', line: one.lineId, version: 1 });
  });

  it('replaces expiring stock, protects a renewed hold from the expiry sweep, and persists one allocation across replay', async () => {
    const f = await fixture();
    const target = await f.order(1);
    const short = await f.item(at(16));
    const replacement = await f.item();
    expect(
      await orderTx(f.scope, target, (tx) => repository.reserve(f.scope, hold(target), tx)),
    ).toBe(true);
    expect(await f.state(short)).toMatchObject({ state: 'RESERVED', line: target.lineId });
    expect(
      await orderTx(f.scope, target, (tx) =>
        repository.renew(f.scope, hold(target, at(14), at(25)), tx),
      ),
    ).toBe(true);
    expect(await f.state(short)).toMatchObject({ state: 'AVAILABLE', line: null, version: 2 });
    expect(await f.state(replacement)).toMatchObject({ state: 'RESERVED', deadline: at(25) });
    expect(
      await orderTx(f.scope, target, (tx) =>
        repository.release(f.scope, { ...target, expiredAsOf: at(15) }, tx),
      ),
    ).toBe(0);
    const allocate = (id: string, tx: TransactionScope) =>
      repository.allocate(
        f.scope,
        {
          ...target,
          now: at(16),
          sellableThrough: at(16),
          allocationIds: [id],
        },
        tx,
      );
    await expect(
      orderTx(f.scope, target, async (tx) => {
        expect(await allocate(randomUUID(), tx)).toHaveLength(1);
        throw new Error('simulated interruption');
      }),
    ).rejects.toThrow('simulated interruption');
    expect(await f.state(replacement)).toMatchObject({ state: 'RESERVED', line: target.lineId });
    const firstId = randomUUID();
    const concurrent = await Promise.all([
      orderTx(f.scope, target, (tx) => allocate(firstId, tx)),
      orderTx(f.scope, target, (tx) => allocate(randomUUID(), tx)),
    ]);
    expect(concurrent[0]).toHaveLength(1);
    expect(concurrent[1]).toEqual(concurrent[0]);
    expect(await f.state(replacement)).toMatchObject({
      state: 'ALLOCATED',
      line: null,
      version: 2,
    });
    expect(
      (
        await db.query(
          'SELECT item_id FROM dp_allocations WHERE tenant_id = $1 AND order_line_id = $2',
          [f.scope.tenantId, target.lineId],
        )
      ).rows,
    ).toEqual([{ item_id: replacement }]);
  });
  it('keeps the existing deadline when a shorter renewal must replace an active hold', async () => {
    const f = await fixture();
    const target = await f.order(1);
    const original = await f.item(at(16));
    const replacement = await f.item(at(20));
    expect(
      await orderTx(f.scope, target, (tx) => repository.reserve(f.scope, hold(target), tx)),
    ).toBe(true);
    expect(await f.state(original)).toMatchObject({ state: 'RESERVED', deadline: at(15) });

    const short = { ...hold(target, at(1), at(3)), sellableThrough: at(6) };
    expect(await orderTx(f.scope, target, (tx) => repository.renew(f.scope, short, tx))).toBe(true);
    expect(await f.state(original)).toMatchObject({ state: 'AVAILABLE', line: null });
    expect(await f.state(replacement)).toMatchObject({
      state: 'RESERVED',
      line: target.lineId,
      deadline: at(15),
    });
    expect(
      await orderTx(f.scope, target, (tx) =>
        repository.release(f.scope, { ...target, expiredAsOf: at(3) }, tx),
      ),
    ).toBe(0);
  });

  it('keeps multi-batch allocation atomic when a later insert is refused', async () => {
    const f = await fixture();
    const alreadyAllocated = await f.order(1);
    await f.item();
    const persistedId = randomUUID();
    const input = (target: StockTarget, ids: string[]) => ({
      ...target,
      now: NOW,
      sellableThrough: NOW,
      allocationIds: ids,
    });
    expect(
      await orderTx(f.scope, alreadyAllocated, (tx) =>
        repository.allocate(f.scope, input(alreadyAllocated, [persistedId]), tx),
      ),
    ).toEqual([persistedId]);

    const target = await f.order(2001);
    await db.query(
      `INSERT INTO dp_inventory_items (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
       SELECT $1, gen_random_uuid(), $2, 'synthetic-only', 'fixture', now()
         FROM generate_series(1, $3::integer)`,
      [f.scope.tenantId, target.variantId, target.quantity],
    );
    const ids = Array.from({ length: target.quantity }, () => randomUUID());
    await expect(
      orderTx(f.scope, target, (tx) =>
        repository.allocate(f.scope, input(target, [...ids.slice(0, -1), persistedId]), tx),
      ),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(
      (
        await db.query(
          `SELECT count(*)::integer AS total FROM dp_inventory_items
       WHERE tenant_id = $1 AND variant_id = $2 AND state = 'AVAILABLE'`,
          [f.scope.tenantId, target.variantId],
        )
      ).rows,
    ).toEqual([{ total: target.quantity }]);
    expect(
      (
        await db.query(
          'SELECT id FROM dp_allocations WHERE tenant_id = $1 AND order_line_id = $2',
          [f.scope.tenantId, target.lineId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      await orderTx(f.scope, target, (tx) => repository.allocate(f.scope, input(target, ids), tx)),
    ).toEqual(ids);
  });
});
