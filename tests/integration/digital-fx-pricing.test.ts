import { randomUUID } from 'node:crypto';
import { tenantA } from './harness';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  DIGITAL_SHOP_ROUTES,
  miniAppPath,
  digitalShopProductSchema,
  FX_QUOTE_SIDE,
  type FxQuote,
  type DigitalVariant,
} from '@nexa/contracts';
import { DigitalWorld } from '../support/digital-world';

describe('digital price confirmation', () => {
  let world: DigitalWorld;
  const pricing = {
    amount: '10.125',
    conversion: { source: 'CENTRAL', asset: 'USDT', allowStale: false },
    markupBps: '1000',
    fixedMinor: '100',
    feesMinor: '10',
    minimumMinor: '0',
    roundToMinor: '100',
  } as const;
  const quote: FxQuote = {
    baseAsset: 'USDT',
    quoteCurrency: 'IRT',
    source: 'WALLEX',
    sourceAt: null,
    side: FX_QUOTE_SIDE,
    rate: { mantissa: 1000n, scale: 0 },
    quoteId: 'first',
    ageSeconds: 0,
    state: 'FRESH',
    fetchedAt: new Date(),
    policyVersion: 3,
  };

  beforeAll(async () => {
    world = await DigitalWorld.start();
    await world.ctx.reset();
    await world.open();
  }, 120000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await world?.close();
  });
  it('requires the current central quote and freezes the exact accepted rule before web payment', async () => {
    const sample = await world.variant('fx', { strategy: 'MANUAL' });
    const fixed = await world.variant('fixed', { price: 5000 });
    const token = await world.session(92345618);
    const get = (productId: string) =>
      world.call('GET', miniAppPath(DIGITAL_SHOP_ROUTES.product, { productId }), token);
    const show = async (productId = sample.productId) =>
      digitalShopProductSchema.parse((await get(productId)).body).variants[0]!;
    const catalog = world.ctx.container.digitalCatalog;
    const product = (await catalog.page(tenantA, world.owner, 'products', {})).items.find(
      (row) => row.id === sample.productId,
    );
    if (!product || !('categoryId' in product)) throw new Error('Expected product.');
    const { id, createdAt: _createdAt, ...draft } = product;
    const productPricing = { price: { amountMinor: '0', currency: 'IRT' }, pricing };
    await catalog.mutate(tenantA, world.owner, {
      action: 'UPDATE_PRODUCT',
      id,
      idempotencyKey: randomUUID(),
      draft: { ...draft, productPricing },
    });
    await world.rows(
      sql`update dp_variants set price_amount=0, policy=policy || ${JSON.stringify({ pricing, followProduct: true })}::jsonb where id=${sample.variantId}`,
    );
    const fx = vi.spyOn(world.api.container.fx, 'quoteFor');
    fx.mockResolvedValue({ kind: 'UNAVAILABLE', stale: null, reason: 'NEVER_FETCHED' });
    expect((await get(sample.productId)).status).toBe(404);
    expect((await show(fixed.productId)).price).toMatchObject({ money: { amountMinor: '5000' } });
    fx.mockResolvedValue({ kind: 'QUOTE', quote: { ...quote, state: 'STALE_ALLOWED' } });
    expect((await get(sample.productId)).status).toBe(404);
    fx.mockResolvedValue({ kind: 'QUOTE', quote });
    const first = await show();
    expect(first.price).toMatchObject({ money: { amountMinor: '11300' } });
    expect(JSON.stringify(first)).not.toContain('markupBps');
    fx.mockResolvedValue({
      kind: 'QUOTE',
      quote: { ...quote, quoteId: 'second', rate: { mantissa: 2000n, scale: 0 } },
    });
    const stale = await world.call('POST', DIGITAL_SHOP_ROUTES.confirm, token, {
      variantId: first.id,
      expectedRevision: first.revision,
      quantity: 1,
      expectedForm: null,
      termsTextHash: first.termsTextHash,
      inputs: {},
    });
    expect(stale.status).toBe(409);
    const orderId = await world.order(token, sample);
    fx.mockResolvedValue({ kind: 'UNAVAILABLE', stale: null, reason: 'DISABLED' });
    await catalog.mutate(tenantA, world.owner, {
      action: 'SET_VARIANT_STATUS',
      id: sample.variantId,
      expectedStatus: 'PUBLISHED',
      expectedRevision: first.revision,
      status: 'UNPUBLISHED',
      idempotencyKey: randomUUID(),
    });
    await catalog.mutate(tenantA, world.owner, {
      action: 'UPDATE_PRODUCT',
      id,
      expectedProductPricing: productPricing,
      idempotencyKey: randomUUID(),
      draft: {
        ...draft,
        productPricing: { price: { amountMinor: '7654', currency: 'IRT' }, pricing: null },
      },
    });
    expect((await show(fixed.productId)).price).toMatchObject({ money: { amountMinor: '5000' } });
    expect(
      await world.rows(
        sql`select unit_price_amount::text as amount,fx_snapshot from dp_order_lines where order_id=${orderId}`,
      ),
    ).toMatchObject([
      {
        amount: '22400',
        fx_snapshot: {
          digital: {
            rule: pricing,
            rate: { rate: '2000', quoteId: 'second', source: 'WALLEX' },
            unitPrice: { amountMinor: '22400' },
          },
        },
      },
    ]);
  }, 60000);

  it('locks the selected tier and quantity at confirmation, including competing orders', async () => {
    const token = await world.session(92345619);
    const other = await world.session(92345620);
    const baseline = await world.variant('regular', { strategy: 'MANUAL' });
    const previous = await world.order(token, baseline);
    const customer = String(
      (await world.rows(sql`SELECT customer_id FROM orders WHERE id=${previous}`))[0]?.[
        'customer_id'
      ],
    );
    const sample = await world.variant('restricted', { strategy: 'MANUAL', price: 10000 });
    const tierId = randomUUID();
    const resellerId = randomUUID();
    await world.rows(sql`INSERT INTO reseller_tiers (id,tenant_id,name,pricing_mode,credit_limit_currency)
     VALUES (${tierId},${tenantA.tenantId},'Pricing tier','LIST_PRICE','IRT')`);
    await world.rows(sql`INSERT INTO resellers (id,tenant_id,customer_id,tier_id,status,credit_limit_amount)
     VALUES (${resellerId},${tenantA.tenantId},${customer},${tierId},'ACTIVE',NULL)`);
    const policy = {
      resellerOnly: true,
      resellerOffers: [
        {
          tierId,
          amountMinor: '0',
          fixedStars: null,
          discountBps: '1000',
          minQuantity: 2,
          compareRetail: true,
        },
      ],
    };
    await world.rows(
      sql`UPDATE dp_variants SET policy=policy || ${JSON.stringify(policy)}::jsonb,purchase_limits='{"perCustomer":2}'::jsonb where id=${sample.variantId}`,
    );
    const path = miniAppPath(DIGITAL_SHOP_ROUTES.product, { productId: sample.productId });
    expect((await world.call('GET', path, other)).status).toBe(404);
    const shown = digitalShopProductSchema.parse(
      (await world.call('GET', path + '?compare=1', token)).body,
    ).variants[0]!;
    expect(shown).toMatchObject({
      minQuantity: 2,
      price: { money: { amountMinor: '9000' } },
      retailComparison: { amountMinor: '10000' },
    });
    const confirm = (quantity: number, auth = token) =>
      world.call('POST', DIGITAL_SHOP_ROUTES.confirm, auth, {
        variantId: shown.id,
        expectedRevision: shown.revision,
        quantity,
        expectedForm: null,
        termsTextHash: shown.termsTextHash,
        inputs: {},
      });
    expect((await confirm(2, other)).status).toBe(409);
    expect((await confirm(1)).status).toBe(409);
    const concurrent = await Promise.all([confirm(2), confirm(2)]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([201, 409]);
    await world.rows(sql`UPDATE resellers SET status='SUSPENDED' WHERE id=${resellerId}`);
    expect((await world.call('GET', path, token)).status).toBe(404);
    expect(
      await world.rows(
        sql`SELECT reseller_tier_id,unit_price_amount::text AS amount FROM dp_order_lines WHERE variant_id=${sample.variantId}`,
      ),
    ).toEqual([{ reseller_tier_id: tierId, amount: '9000' }]);

    const catalog = world.ctx.container.digitalCatalog;
    const editable = await catalog.mutate(tenantA, world.owner, {
      action: 'SET_VARIANT_STATUS',
      id: sample.variantId,
      expectedRevision: 1,
      expectedStatus: 'PUBLISHED',
      status: 'UNPUBLISHED',
      idempotencyKey: randomUUID(),
    });
    if (!('revision' in editable)) throw new Error('Expected variant.');
    const {
      id,
      revision,
      createdAt: _createdAt,
      status: _status,
      publishable: _publishable,
      ...draft
    } = editable;
    const update = {
      action: 'UPDATE_VARIANT',
      id,
      expectedRevision: revision,
      idempotencyKey: randomUUID(),
      draft: {
        ...draft,
        policy: {
          termsFa: draft.policy.termsFa,
          warrantyDays: null,
          resellerOffers: [{ tierId, amountMinor: '500', fixedStars: null }],
        },
      },
    };
    await expect(catalog.mutate(tenantA, world.owner, update)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    expect(
      await catalog.mutate(tenantA, world.owner, {
        ...update,
        idempotencyKey: randomUUID(),
        pricingVersion: 1,
      }),
    ).toMatchObject({
      policy: { resellerOnly: true, resellerOffers: [{ tierId, amountMinor: '500' }] },
    });
  }, 60000);

  const strategies = ['MANUAL', 'INVENTORY', 'INVENTORY_THEN_MANUAL'] as const;
  it.each(strategies)(
    'checks independent tier FX and serializes suspension for %s',
    async (strategy) => {
      const token = await world.session(92345630 + strategies.indexOf(strategy));
      const other = await world.session(92345640 + strategies.indexOf(strategy));
      const prior = await world.order(
        token,
        await world.variant('baseline', { strategy: 'MANUAL' }),
      );
      const customer = String(
        (await world.rows(sql`SELECT customer_id FROM orders WHERE id=${prior}`))[0]?.[
          'customer_id'
        ],
      );
      const tierId = randomUUID();
      const resellerId = randomUUID();
      await world.rows(sql`INSERT INTO reseller_tiers (id,tenant_id,name,pricing_mode,credit_limit_currency)
      VALUES (${tierId},${tenantA.tenantId},${strategy},'LIST_PRICE','IRT')`);
      await world.rows(sql`INSERT INTO resellers (id,tenant_id,customer_id,tier_id,status,credit_limit_amount)
      VALUES (${resellerId},${tenantA.tenantId},${customer},${tierId},'ACTIVE',NULL)`);
      const sample = await world.variant(strategy, {
        strategy: strategy === 'MANUAL' ? 'MANUAL' : 'INVENTORY',
      });
      const catalog = world.ctx.container.digitalCatalog;
      const transition = (expectedStatus: string, status: string, expectedRevision: number) =>
        catalog.mutate(tenantA, world.owner, {
          action: 'SET_VARIANT_STATUS',
          id: sample.variantId,
          expectedStatus,
          status,
          expectedRevision,
          idempotencyKey: randomUUID(),
        });
      const editable = await transition('PUBLISHED', 'UNPUBLISHED', 1);
      if (!('revision' in editable)) throw new Error('Expected variant.');
      const {
        id,
        revision: _revision,
        createdAt: _createdAt,
        status: _status,
        publishable: _publishable,
        ...draft
      } = editable;
      const offer = { tierId, amountMinor: '0', fixedStars: '250' };
      const revise = (
        expectedRevision: number,
        resellerOffers: DigitalVariant['policy']['resellerOffers'],
      ) =>
        catalog.mutate(tenantA, world.owner, {
          action: 'UPDATE_VARIANT',
          id,
          expectedRevision,
          idempotencyKey: randomUUID(),
          pricingVersion: 1,
          draft: {
            ...draft,
            price: { amountMinor: '0', currency: 'IRT' },
            policy: { ...draft.policy, resellerOnly: true, resellerOffers },
            fulfillmentPlan:
              strategy === 'INVENTORY_THEN_MANUAL'
                ? {
                    strategy,
                    revealAfter: 'COMPLETION',
                    steps: [
                      { kind: 'ALLOCATE_INVENTORY' },
                      { kind: 'MANUAL_ACTION', instructionsFa: 'تحویل' },
                    ],
                  }
                : draft.fulfillmentPlan,
          },
        });
      expect(await revise(1, [{ ...offer, discountBps: '500' }])).toMatchObject({
        publishable: false,
      });
      await expect(transition('UNPUBLISHED', 'PUBLISHED', 2)).rejects.toMatchObject({
        kind: 'CONFLICT',
      });
      expect(await revise(2, [{ ...offer, amountMinor: '900' }])).toMatchObject({
        publishable: true,
      });
      await transition('UNPUBLISHED', 'PUBLISHED', 3);
      const path = miniAppPath(DIGITAL_SHOP_ROUTES.product, { productId: sample.productId });
      const shown = async () =>
        digitalShopProductSchema.parse((await world.call('GET', path, token)).body).variants[0]!;
      expect((await world.call('GET', path, other)).status).toBe(404);
      expect((await shown()).price).toMatchObject({ money: { amountMinor: '900' } });
      await transition('PUBLISHED', 'UNPUBLISHED', 3);
      expect(await revise(3, [{ ...offer, pricing }])).toMatchObject({ publishable: true });
      await transition('UNPUBLISHED', 'PUBLISHED', 4);
      const fx = vi.spyOn(world.api.container.fx, 'quoteFor');
      fx.mockResolvedValue({ kind: 'QUOTE', quote });
      const first = await shown();
      const confirm = (termsTextHash: string) =>
        world.call('POST', DIGITAL_SHOP_ROUTES.confirm, token, {
          variantId: id,
          expectedRevision: 4,
          quantity: 1,
          expectedForm: null,
          termsTextHash,
          inputs: {},
        });
      fx.mockResolvedValue({
        kind: 'QUOTE',
        quote: { ...quote, quoteId: 'replacement', rate: { mantissa: 2000n, scale: 0 } },
      });
      expect((await confirm(first.termsTextHash)).status).toBe(409);
      const current = await shown();
      let pending: ReturnType<typeof confirm> | undefined;
      await world.ctx.container.database.db.transaction(async (tx) => {
        const [holder] = (
          await tx.execute<{ pid: number }>(
            sql`UPDATE resellers SET status='SUSPENDED' WHERE id=${resellerId} RETURNING pg_backend_pid() AS pid`,
          )
        ).rows;
        if (!holder) throw new Error('Missing reseller.');
        pending = confirm(current.termsTextHash);
        await vi.waitFor(
          async () => {
            expect(
              await world.rows(
                sql`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${holder.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`,
              ),
            ).toEqual([{ waiting: true }]);
          },
          { timeout: 5000 },
        );
      });
      await expect(pending).resolves.toMatchObject({ status: 409 });
      expect(await world.rows(sql`SELECT id FROM dp_order_lines WHERE variant_id=${id}`)).toEqual(
        [],
      );
      await world.rows(sql`UPDATE resellers SET status='ACTIVE' WHERE id=${resellerId}`);
      const orderId = await world.order(token, sample);
      expect(
        await world.rows(
          sql`SELECT unit_price_amount::text AS amount,reseller_tier_id,fx_snapshot FROM dp_order_lines WHERE order_id=${orderId}`,
        ),
      ).toMatchObject([
        {
          amount: '22400',
          reseller_tier_id: tierId,
          fx_snapshot: { digital: { rule: pricing, rate: { quoteId: 'replacement' } } },
        },
      ]);
    },
    60000,
  );
});
