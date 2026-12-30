import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DigitalWorld } from '../support/digital-world';
import { adminActorFor, createAdmin, tenantA, tenantB } from './harness';

describe('supplier evidence in order costs and profit', () => {
  let world: DigitalWorld;
  let buyerSession: string;
  beforeAll(async () => {
    world = await DigitalWorld.start();
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });
  beforeEach(async () => {
    await world.ctx.reset();
    await world.open();
    // Telegram signs the login to the second. Reusing the same signed login
    // for rapid purchases is a replay. One buyer uses one session per test.
    buyerSession = await world.session(9009);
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
    const token = buyerSession;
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
    const report = (format?: 'csv' | 'xlsx') =>
      supplierPurchases.report(tenantA, owner, {
        export: format,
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
    // Reproduce pre-plan rows without modifying an append-only audit log.
    async function legacyStatement(name: string, reference: string) {
      await run({ action: 'CLAIM' });
      const leaseVersion = 1;
      const intentId = (await run({ action: 'START', leaseVersion })).intent!.id;
      await run({ action: 'COMPLETE', leaseVersion, intentId, delivery: 'تحویل' });
      await world.rows(sql`INSERT INTO dp_supplier_purchases
        (tenant_id, intent_id, mapping_id, supplier_name, sku, quantity, currency, estimated_total_minor, created_at)
        VALUES (${tenantA.tenantId}, ${intentId}, ${mappingId}, ${name}, 'S-1', 1, ${currency}, 450, now())`);
      await world.rows(sql`INSERT INTO dp_supplier_reconciliations
        (tenant_id, intent_id, reviewer_id, actual_total_minor, reference, created_at)
        VALUES (${tenantA.tenantId}, ${intentId}, ${owner.id}, 450, ${reference}, now())`);
    }
    return {
      legacyStatement,
      run,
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
    const { attempt, reconcile, cost, orderId, token, report } = await purchase();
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
    expect((await report()).rows).toMatchObject([
      { refunds: '1000', gross: '-350', marginBps: null },
    ]);
    expect((await profit()).totals).toMatchObject({
      netRevenue: '0',
      directCost: '350',
      grossProfit: '-350',
    });
  });
  async function revoke(permission: string) {
    // Simulate an owner role without one grant, as on a partially seeded install.
    const rows = await world.rows(sql`DELETE FROM role_permissions p USING roles r
      WHERE p.tenant_id=${tenantA.tenantId} AND r.tenant_id=p.tenant_id AND r.id=p.role_id
      AND r.key='owner' AND p.permission_key=${permission} RETURNING p.role_id`);
    expect(rows).toHaveLength(1);
  }

  it.each(['digital.reconcile', 'reports.view'])(
    'requires %s for supplier corrections, withdrawal, restoration and replay',
    async (permission) => {
      const { attempt, reconcile, orderId, adjust } = await purchase();
      const id = await attempt(1, true);
      await reconcile(id, evidence('350'));
      const request = {
        component: 'PROCUREMENT',
        amountMinor: '300',
        currency: 'IRT',
        evidence: 'STATEMENT',
        observedAt: world.ctx.container.clock.now().toISOString(),
        reference: 's-1',
        supersedesId: id,
        idempotencyKey: randomUUID(),
      };
      const replay = () =>
        world.ctx.container.costs.observe(tenantA, world.owner, orderId, request);
      const next = await replay();
      const withdrawal = await adjust(next.id, null, 'w-1');
      const before = await world.rows(
        sql`SELECT id FROM order_cost_observations WHERE order_id=${orderId} ORDER BY id`,
      );
      await revoke(permission);
      const denied = { kind: 'PERMISSION_DENIED', details: { permission } };
      if (permission === 'digital.reconcile') {
        const current = await world.ctx.container.costs.order(tenantA, world.owner, orderId);
        expect(current.observations.find((row) => row.id === withdrawal.id)).toMatchObject({
          supplier: { currency: 'IRT', mayCorrect: false },
        });
      }
      await expect(adjust(withdrawal.id, '320', 'restate')).rejects.toMatchObject(denied);
      await expect(adjust(next.id, null, 'w-2')).rejects.toMatchObject(denied);
      await expect(adjust(id, '330', 'correct')).rejects.toMatchObject(denied);
      await expect(replay()).rejects.toMatchObject(denied);
      expect(
        await world.rows(
          sql`SELECT id FROM order_cost_observations WHERE order_id=${orderId} ORDER BY id`,
        ),
      ).toEqual(before);
      expect(
        await world.rows(
          sql`SELECT count(*)::int AS n FROM audit_logs WHERE entity_id=${orderId} AND action='cost.observation' AND result='DENIED' AND after->>'deniedPermission'=${permission}`,
        ),
      ).toEqual([{ n: 4 }]);
    },
  );

  it('matches order profit including supplier charges and leaves missing conversions unknown', async () => {
    const { attempt, reconcile, orderId, report, cost } = await purchase();
    const id = await attempt(1, true);
    await reconcile(id, evidence('350'));
    const charge = (component: string, amountMinor: string, currency = 'IRT') =>
      world.ctx.container.costs.observe(tenantA, world.owner, orderId, {
        component,
        amountMinor,
        currency,
        evidence: 'INVOICE',
        observedAt: world.ctx.container.clock.now().toISOString(),
        reference: component + '-' + currency,
        idempotencyKey: randomUUID(),
      });
    await charge('SUPPLIER', '50');
    expect((await profit()).totals).toMatchObject({ directCost: '400', grossProfit: '600' });
    expect((await report()).rows).toMatchObject([
      { actual: '350', supplierFee: '50', directCost: '400', gross: '600', net: null },
    ]);
    await charge('PAYMENT_FEE', '10');
    await charge('COMPENSATION', '20');
    expect((await cost()).profit).toMatchObject({ grossMinor: '600', netMinor: '570' });
    expect((await report()).totals).toMatchObject([
      { supplierFee: '50', gross: '600', net: '570' },
    ]);
    await charge('SUPPLIER', '50', 'EUR');
    expect((await profit()).quality.missing).toBe(1);
    expect((await report()).rows).toMatchObject([
      { supplierFee: null, directCost: null, gross: null, net: null },
    ]);
  });

  it('exports the same financial evidence only with permission and records both requests', async () => {
    const { attempt, reconcile, report } = await purchase();
    const id = await attempt(1, true);
    await reconcile(id, evidence('350'));
    const expected = await report();
    expect(await report('csv')).toEqual(expected);
    expect(await report('xlsx')).toEqual(expected);
    await revoke('reports.export');
    await expect(report('csv')).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    expect(
      await world.rows(sql`SELECT count(*)::int AS n FROM audit_logs
      WHERE tenant_id=${tenantA.tenantId} AND action='digital.supplier.report.export' AND result='SUCCESS'`),
    ).toEqual([{ n: 2 }]);
  });

  it('keeps the original purchase currency on every statement revision', async () => {
    const { attempt, reconcile, orderId, adjust, cost, report } = await purchase();
    const id = await attempt(1, true);
    await reconcile(id, evidence('350'));
    const next = await adjust(id, '350', 's-1');
    const change = (supersedesId: string, amountMinor: string | null) =>
      world.ctx.container.costs.observe(tenantA, world.owner, orderId, {
        component: 'PROCUREMENT',
        amountMinor,
        currency: 'IRR',
        evidence: 'STATEMENT',
        observedAt: world.ctx.container.clock.now().toISOString(),
        reference: 's-1',
        supersedesId,
        idempotencyKey: randomUUID(),
      });
    const mismatch = { details: { reason: 'SUPPLIER_CURRENCY' } };
    await expect(change(next.id, '3000')).rejects.toMatchObject(mismatch);
    await expect(change(next.id, null)).rejects.toMatchObject(mismatch);
    expect((await profit()).totals.directCost).toBe('350');
    expect((await report()).rows).toMatchObject([{ actual: '350', currency: 'IRT' }]);
    const withdrawn = await adjust(next.id, null, 'w-1');
    await expect(change(withdrawn.id, '3000')).rejects.toMatchObject(mismatch);
    expect((await cost()).observations.find((row) => row.id === withdrawn.id)).toMatchObject({
      supplier: { currency: 'IRT', mayCorrect: true },
    });
    await adjust(withdrawn.id, '300', 's-1');
    expect((await profit()).totals.directCost).toBe('300');
  });

  it('preserves ordinary charge corrections independently of supplier authorization', async () => {
    const { orderId, cost } = await purchase();
    const charge = (patch: object) =>
      world.ctx.container.costs.observe(tenantA, world.owner, orderId, {
        component: 'PROCUREMENT',
        amountMinor: '350',
        currency: 'IRT',
        evidence: 'INVOICE',
        observedAt: world.ctx.container.clock.now().toISOString(),
        reference: 'independent',
        idempotencyKey: randomUUID(),
        ...patch,
      });
    const first = await charge({});
    await revoke('digital.reconcile');
    await charge({ supersedesId: first.id, currency: 'IRR', amountMinor: '3000' });
    const current = (await cost()).observations.find((row) => row.current);
    expect(current).toMatchObject({ currency: 'IRR', convertedMinor: '300' });
    expect(current).not.toHaveProperty('supplier');
  });

  it('redacts purchase order identifiers with the same permission as the report', async () => {
    const { attempt, orderId, report } = await purchase();
    const intentId = await attempt(1, true);
    const page = () => world.ctx.container.supplierPurchases.purchases(tenantA, world.owner, {});
    expect((await page()).items).toMatchObject([{ intentId, orderId }]);
    await revoke('digital.orders.view');
    expect((await page()).items).toMatchObject([{ intentId, orderId: null }]);
    expect((await report()).rows).toMatchObject([{ intentId, orderId: null }]);
  });

  it('matches order loss for a failed purchase only after the actual refund is recorded', async () => {
    const { attempt, reconcile, report, orderId, run } = await purchase();
    const id = await attempt(1, false);
    await reconcile(id, evidence('20'));
    expect((await report()).rows).toMatchObject([{ finding: 'FAILED_CHARGE', gross: null }]);
    await run({ action: 'GIVE_UP', reason: 'امکان تحویل نیست' });
    expect((await report()).rows).toMatchObject([
      { delivery: 'REFUND_REQUESTED', refunds: '0', gross: null },
    ]);
    await world.ctx.container.digitalRefundDesk.recordRefund(tenantA, world.owner, {
      orderId,
      note: 'بازگشت آزمایشی',
      externalReference: 'TEST-REF-FAILED',
      idempotencyKey: randomUUID(),
    });
    const { totals } = await profit();
    expect(totals).toMatchObject({ netRevenue: '0', directCost: '20', grossProfit: '-20' });
    const result = await report();
    for (const list of [result.rows, result.totals])
      expect(list).toMatchObject([
        { sales: '1000', refunds: '1000', gross: totals.grossProfit, marginBps: null },
      ]);
  });

  it('retains a failed partial charge alongside a later purchase without counting a duplicate reference', async () => {
    const { attempt, reconcile, cost, report } = await purchase();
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
    expect((await report()).totals).toMatchObject([
      { actual: '320', sales: null, directCost: null, gross: null, net: null },
    ]);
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
  it('distinguishes legacy statements by frozen name while flagging repeats for the same name', async () => {
    const a = await purchase();
    const b = await purchase('IRT', a.supplierId);
    await a.legacyStatement('first', 'INV-001');
    await b.legacyStatement('second', 'INV-001');
    const distinct = await a.report();
    expect(distinct.rows).toHaveLength(2);
    for (const row of distinct.rows)
      expect(row).toMatchObject({ supplierId: null, duplicate: false, finding: 'MATCH' });
    expect(distinct.totals).toMatchObject([{ actual: '450' }, { actual: '450' }]);

    const repeat = await purchase('IRT', a.supplierId);
    await repeat.legacyStatement('first', ' inv-001 ');
    const repeated = await a.report();
    expect(repeated.rows.filter((row) => row.finding === 'DUPLICATE')).toHaveLength(2);
    expect(repeated.totals.find((row) => row.supplierName === 'first')?.actual).toBeNull();
    expect(repeated.totals.find((row) => row.supplierName === 'second')?.actual).toBe('450');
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
    await expect(
      supplierPurchases.review(tenantA, world.owner, id, {
        observationId: next.id,
        reference: 'matched',
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect((await profit()).totals.directCost).toBe('450');
    const withdrawal = await adjust(next.id, null, 'retraction');
    expect((await cost()).observations).toHaveLength(3);
    expect((await report()).rows).toMatchObject([{ actual: null, finding: 'MISSING' }]);
    expect((await profit()).quality.estimated).toBe(1);
    const restored = await adjust(withdrawal.id, '350', 'invoice-12');
    expect((await cost()).observations).toHaveLength(4);
    expect((await report()).rows).toMatchObject([
      { actual: '350', finding: 'VARIANCE', reviewReference: null, observationId: restored.id },
    ]);
    expect((await profit()).totals).toMatchObject({ directCost: '350', grossProfit: '650' });
  });
  it.each([
    ['IRR', '35'],
    ['EUR', null],
  ])(
    'uses the frozen %s currency and preserves unknown conversion',
    async (currency, converted) => {
      const { attempt, reconcile, cost, report } = await purchase(currency!);
      const id = await attempt(1, true);
      await reconcile(id, evidence('350'));
      expect((await cost()).effective).toMatchObject([
        { basis: 'ACTUAL', convertedMinor: converted },
      ]);
      expect((await report()).rows).toMatchObject([
        {
          convertedActual: converted,
          gross: converted === null ? null : '965',
          fxDifference: null,
        },
      ]);
      expect((await profit()).quality).toMatchObject({
        actual: converted === null ? 0 : 1,
        missing: converted === null ? 1 : 0,
      });
    },
  );
});
