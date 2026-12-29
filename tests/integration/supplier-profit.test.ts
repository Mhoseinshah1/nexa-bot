import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DigitalWorld } from '../support/digital-world';
import { adminActorFor, createAdmin, tenantA, tenantB } from './harness';

describe('supplier evidence in order costs and profit', () => {
  let world: DigitalWorld;
  beforeAll(async () => {
    world = await DigitalWorld.start();
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });
  beforeEach(async () => {
    await world.ctx.reset();
    await world.open();
  });
  const profit = () =>
    world.ctx.container.reports.profit(
      tenantA,
      world.owner,
      { range: 'TODAY' },
      { section: 'DIGITAL' },
    );
  const evidence = (actualTotalMinor: string, reference = 'invoice-12') => ({
    actualTotalMinor,
    reference,
    idempotencyKey: randomUUID(),
  });
  async function purchase(currency = 'IRT', existing?: string) {
    const { supplierPurchases, manualFulfillment, costs } = world.ctx.container;
    const token = await world.session(9009);
    const variant = await world.variant('آزمون', { strategy: 'MANUAL', cost: 400 });
    const owner = world.owner;
    const { id: supplierId } = existing
      ? { id: existing }
      : await supplierPurchases.configure(tenantA, owner, {
          action: 'CREATE_SUPPLIER',
          name: 'supplier',
          enabled: true,
          idempotencyKey: randomUUID(),
        });
    const { id: mappingId } = await supplierPurchases.configure(tenantA, owner, {
      action: 'CREATE_MAPPING',
      supplierId,
      variantId: variant.variantId,
      sku: 'S-1',
      currency,
      maxQuantity: 1,
      maxTotalMinor: '5000',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    const orderId = await world.order(token, variant);
    await world.pay(token, orderId);
    const stepId = (await manualFulfillment.list(tenantA, owner, {})).items.find(
      (item) => item.orderId === orderId,
    )!.id;
    const run = (command: object) =>
      manualFulfillment.command(tenantA, owner, stepId, {
        ...command,
        idempotencyKey: randomUUID(),
      });
    async function attempt(leaseVersion: number, executed: boolean) {
      if (leaseVersion > 1) await run({ action: 'REQUEUE', hours: 720 });
      await run({ action: 'CLAIM' });
      const intentId = (
        await run({
          action: 'START',
          leaseVersion,
          supplier: { mappingId, estimatedTotalMinor: '450' },
        })
      ).intent!.id;
      if (executed) await run({ action: 'COMPLETE', leaseVersion, intentId, delivery: 'تحویل' });
      else {
        await run({ action: 'REPORT_UNCERTAIN', leaseVersion, intentId });
        await run({
          action: 'RECONCILE',
          intentId,
          outcome: 'NOT_EXECUTED',
          reason: 'مستند تأمین‌کننده',
        });
      }
      return intentId;
    }
    const reconcile = (intentId: string, body: object) =>
      supplierPurchases.reconcile(tenantA, owner, intentId, body);
    const cost = () => costs.order(tenantA, owner, orderId);
    const report = () =>
      supplierPurchases.report(tenantA, owner, {
        from: new Date(world.ctx.container.clock.now().getTime() - 86400000).toISOString(),
        to: new Date(world.ctx.container.clock.now().getTime() + 86400000).toISOString(),
      });
    const adjust = (supersedesId: string, amountMinor: string | null, reference: string) =>
      costs.observe(tenantA, owner, orderId, {
        component: 'PROCUREMENT',
        amountMinor,
        currency,
        evidence: 'STATEMENT',
        observedAt: world.ctx.container.clock.now().toISOString(),
        reference,
        supersedesId,
        idempotencyKey: randomUUID(),
      });
    return {
      token,
      orderId,
      attempt,
      reconcile,
      cost,
      report,
      supplierId,
      adjust,
      mappingId,
      variant,
    };
  }
  it('replaces only the procurement estimate and records evidence, audit and event exactly once', async () => {
    const { attempt, reconcile, cost, orderId, token } = await purchase();
    const id = await attempt(1, true);
    const proof = evidence('350');
    expect((await profit()).totals.directCost).toBe('400');
    await expect(Promise.all([reconcile(id, proof), reconcile(id, proof)])).resolves.toEqual([
      { id },
      { id },
    ]);
    await expect(reconcile(id, { ...proof, actualTotalMinor: '1' })).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    expect(
      await world.rows(
        sql`SELECT payload->>'observationId' AS id FROM outbox_messages WHERE aggregate_id=${orderId} AND event_type='OrderCostObserved'`,
      ),
    ).toEqual([{ id }]);
    expect(
      await world.rows(
        sql`SELECT after->>'supplierIntentId' AS id FROM audit_logs WHERE entity_id=${orderId} AND action='cost.observation'`,
      ),
    ).toEqual([{ id }]);
    expect((await profit()).totals).toMatchObject({ directCost: '350', grossProfit: '650' });
    expect(await cost()).toMatchObject({
      lines: [{ source: 'DIGITAL_VARIANT', amountMinor: '400' }],
      observations: [
        {
          id,
          component: 'PROCUREMENT',
          amountMinor: '350',
          currency: 'IRT',
          convertedMinor: '350',
          evidence: 'STATEMENT',
          reference: proof.reference,
          recordedBy: world.owner.id,
        },
      ],
      effective: [{ basis: 'ACTUAL', convertedMinor: '350' }],
    });
    await world.refund(token, orderId);
    expect((await profit()).totals).toMatchObject({
      netRevenue: '0',
      directCost: '350',
      grossProfit: '-350',
    });
  });
  it('retains a failed partial charge alongside a later purchase without counting a duplicate reference', async () => {
    const { attempt, reconcile, cost } = await purchase();
    const first = await attempt(1, false);
    await reconcile(first, evidence('20'));
    const second = await attempt(2, true);
    expect((await profit()).quality.missing).toBe(1);
    expect((await cost()).profit?.grossMinor).toBeNull();
    await expect(reconcile(second, evidence('300', 'INVOICE-12'))).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    await reconcile(second, evidence('300', 'other'));
    expect((await profit()).totals.directCost).toBe('320');
    expect((await cost()).observations).toHaveLength(2);
  });
  it('serializes competing references even across two orders, a supplier rename and a correction', async () => {
    const a = await purchase();
    const id = await a.attempt(1, true);
    await world.ctx.container.supplierPurchases.configure(tenantA, world.owner, {
      action: 'UPDATE_SUPPLIER',
      id: a.supplierId,
      name: 'renamed',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    const suppliers = world.ctx.container.supplierPurchases;
    const { id: replacement } = await suppliers.configure(tenantA, world.owner, {
      action: 'CREATE_SUPPLIER',
      name: 'supplier',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    await suppliers.configure(tenantA, world.owner, {
      action: 'UPDATE_MAPPING',
      id: a.mappingId,
      supplierId: replacement,
      variantId: a.variant.variantId,
      sku: 'S-1',
      currency: 'EUR',
      maxQuantity: 1,
      maxTotalMinor: '5000',
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    const b = await purchase('IRT', a.supplierId);
    const other = await b.attempt(1, true);
    const results = await Promise.allSettled([
      a.reconcile(id, evidence('300')),
      b.reconcile(other, evidence('300', ' INVOICE-12 ')),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(
      await world.rows(sql`SELECT count(*)::int AS n FROM dp_supplier_reconciliations`),
    ).toEqual([{ n: 1 }]);
    const [loser, losingId] =
      results[0]!.status === 'fulfilled' ? ([b, other] as const) : ([a, id] as const);
    await loser.reconcile(losingId, evidence('200', 'second'));
    await expect(loser.adjust(losingId, '300', 'invoice-12')).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    expect((await a.report()).totals).toMatchObject([
      { supplierId: a.supplierId, count: 2, actual: '500' },
    ]);
    expect((await profit()).totals.directCost).toBe('500');
  });
  it('keeps an exception review tied to the specific statement through adjustment and withdrawal', async () => {
    const { attempt, reconcile, adjust, cost, report } = await purchase();
    const id = await attempt(1, true);
    const { supplierPurchases } = world.ctx.container;
    const outsider = adminActorFor(
      await createAdmin(world.ctx.container, tenantA, {
        username: 'cost-reader',
        roleKeys: ['observer'],
      }),
    );
    await expect(
      supplierPurchases.reconcile(tenantA, outsider, id, evidence('500')),
    ).rejects.toThrow();
    await expect(
      supplierPurchases.reconcile(tenantB, world.owner, id, evidence('500')),
    ).rejects.toThrow();
    await expect(reconcile(id, evidence('450', 'mock-' + id))).rejects.toThrow();
    expect((await cost()).observations).toHaveLength(0);
    await reconcile(id, evidence('500'));
    const review = { observationId: id, reference: 'case-1', idempotencyKey: randomUUID() };
    await expect(supplierPurchases.review(tenantA, outsider, id, review)).rejects.toThrow();
    for (let i = 0; i < 2; i++)
      expect(await supplierPurchases.review(tenantA, world.owner, id, review)).toEqual({ id });
    expect((await report()).rows).toMatchObject([
      { actual: '500', finding: 'VARIANCE', reviewReference: 'case-1', observationId: id },
    ]);
    const next = await adjust(id, '450', 'invoice-12');
    await expect(
      supplierPurchases.review(tenantA, world.owner, id, {
        ...review,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow();
    expect((await report()).rows).toMatchObject([
      { actual: '450', finding: 'MATCH', reviewReference: null, observationId: next.id },
    ]);
    expect((await profit()).totals.directCost).toBe('450');
    await adjust(next.id, null, 'retraction');
    expect((await cost()).observations).toHaveLength(3);
    expect((await report()).rows).toMatchObject([{ actual: null, finding: 'MISSING' }]);
    expect((await profit()).quality.estimated).toBe(1);
  });
  it.each([
    ['IRR', '35'],
    ['EUR', null],
  ])(
    'uses the frozen %s currency and preserves unknown conversion',
    async (currency, converted) => {
      const { attempt, reconcile, cost } = await purchase(currency!);
      const id = await attempt(1, true);
      await reconcile(id, evidence('350'));
      expect((await cost()).effective).toMatchObject([
        { basis: 'ACTUAL', convertedMinor: converted },
      ]);
      expect((await profit()).quality).toMatchObject({
        actual: converted === null ? 0 : 1,
        missing: converted === null ? 1 : 0,
      });
    },
  );
});
