import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newCorrelationId } from '../../apps/api/src/infrastructure/logging/logger';
import { DigitalWorld, type SampleVariant } from '../support/digital-world';
import { adminActorFor, createAdmin, tenantA, tenantB } from './harness';

describe('isolated automatic supplier rehearsals', () => {
  let world: DigitalWorld;
  let token: string;
  beforeAll(async () => {
    world = await DigitalWorld.start();
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });
  beforeEach(async () => {
    world.api.container.setInstallationTenant(null);
    await world.ctx.reset();
    await world.open();
    token = await world.session(9009);
  });
  const service = () => world.ctx.container.supplierRehearsal;
  const list = () => service().list(tenantA, world.owner, {});
  const tick = () => service().tick(tenantA, newCorrelationId(randomUUID()));
  const reserve = () => service().reserve(tenantA, newCorrelationId(randomUUID()));
  const change = (body: object) =>
    service().command(tenantA, world.owner, { idempotencyKey: randomUUID(), ...body });
  async function offer({ variantId }: SampleVariant, priority = 1, currency = 'IRT') {
    const configure = (command: object) =>
      world.ctx.container.supplierPurchases.configure(tenantA, world.owner, {
        ...command,
        idempotencyKey: randomUUID(),
      });
    const sku = 'S-' + String(priority);
    const { id: supplierId } = await configure({
      action: 'CREATE_SUPPLIER',
      name: sku,
      enabled: true,
    });
    const { id: mappingId } = await configure({
      action: 'CREATE_MAPPING',
      supplierId,
      variantId,
      sku,
      currency,
      priority,
      available: true,
      maxQuantity: 2,
      maxTotalMinor: '500',
      enabled: true,
    });
    return { mappingId, supplierId, variantId, sku, unitMinor: '300' };
  }
  const policy = (offers: Awaited<ReturnType<typeof offer>>[], overrides: object = {}) => ({
    action: 'ENABLE',
    expectedRevision: null,
    currency: 'IRT',
    offers,
    budgetMinor: '500',
    scenario: 'SUCCESS',
    manualFallback: false,
    ...overrides,
  });
  const product = () => world.variant('آزمون', { strategy: 'MANUAL' });
  async function paid(variant: SampleVariant, quantity = 1) {
    const orderId = await world.order(token, variant, quantity);
    await world.pay(token, orderId);
    return orderId;
  }
  it('defaults off, ignores old work, requires settlement and skips a pending refund before the next eligible step', async () => {
    const variant = await product();
    const mapping = await offer(variant);
    await paid(variant);
    expect(await tick()).toBe(false);
    await change(policy([mapping]));
    const first = await world.order(token, variant);
    expect(await tick()).toBe(false);
    await world.pay(token, first);
    await world.rows(sql`INSERT INTO dp_refund_requests(tenant_id,id,order_id,customer_id,reason,created_at)
    SELECT tenant_id,${randomUUID()},id,customer_id,'درخواست بازگشت',now() FROM orders WHERE id=${first}`);
    const second = await paid(variant);
    expect(await tick()).toBe(true);
    expect(
      await world.rows(
        sql`SELECT s.order_id,r.state FROM dp_rehearsals r JOIN dp_manual_steps s ON s.id=r.step_id`,
      ),
    ).toEqual([{ order_id: second, state: 'DELIVERED' }]);
    expect(await tick()).toBe(false);
  });
  it('resumes a single reserved intent across workers, enforcing aggregate budget, priority and caps', async () => {
    const variant = await product();
    const best = await offer(variant);
    const alternate = await offer(variant, 2);
    await change(policy([alternate, best]));
    await paid(variant, 2);
    expect(await tick()).toBe(false);
    await paid(variant);
    await paid(variant);
    const [a, b] = await Promise.all([reserve(), reserve()]);
    expect(a).toEqual(b);
    expect(a).not.toBeNull();
    expect((await list()).policies[0]?.committedMinor).toBe('300');
    await Promise.all([tick(), tick()]);
    await tick();
    const page = await list();
    expect(page.items.map((row) => row.state).sort()).toEqual(['DELIVERED', 'LIMIT_REACHED']);
    expect(page.items.every((row) => row.sku === best.sku)).toBe(true);
    expect(page.policies[0]?.committedMinor).toBe('300');
    expect(await world.rows(sql`SELECT state FROM dp_manual_steps WHERE state<>'QUEUED'`)).toEqual(
      [],
    );
    expect(await world.rows(sql`SELECT state FROM orders WHERE state<>'PAID'`)).toEqual([]);
    expect(await world.rows(sql`SELECT * FROM dp_execution_intents`)).toEqual([]);
    expect(await world.rows(sql`SELECT * FROM dp_supplier_purchases`)).toEqual([]);
  });
  it('freezes ambiguity even after switching preferences, separates currencies and releases only simulated charges', async () => {
    const variant = await product();
    const best = await offer(variant);
    const alternate = await offer(variant, 2, 'USD');
    await change(policy([best], { scenario: 'TIMEOUT', manualFallback: true }));
    await change(policy([alternate], { currency: 'USD' }));
    await paid(variant);
    await tick();
    const page = await list();
    const intentId = page.items[0]!.intentId;
    expect(page.items[0]).toMatchObject({ state: 'UNKNOWN', sku: 'S-1' });
    await expect(change({ action: 'CANCEL', intentId })).rejects.toThrow();
    await expect(change({ action: 'ACCEPT_MANUAL', intentId })).rejects.toThrow();
    await change({
      action: 'DISABLE',
      currency: 'IRT',
      expectedRevision: page.policies[0]!.revision,
    });
    expect(await tick()).toBe(false);
    await paid(variant);
    await tick();
    expect((await list()).policies.map((p) => p.committedMinor)).toEqual(['300', '300']);
    const command = { action: 'INQUIRE', intentId, idempotencyKey: randomUUID() };
    expect(await change(command)).toEqual(await change(command));
    await expect(change({ action: 'INQUIRE', intentId })).rejects.toThrow();
    expect(
      await world.rows(
        sql`SELECT entity_id FROM audit_logs WHERE entity_id=${intentId} AND action='digital.supplier.rehearsal.inquire'`,
      ),
    ).toEqual([{ entity_id: intentId }]);
    const secondOwner = adminActorFor(
      await createAdmin(world.ctx.container, tenantB, {
        username: 'other-owner',
        roleKeys: ['owner'],
      }),
    );
    expect(await service().list(tenantB, secondOwner, {})).toEqual({
      items: [],
      policies: [],
      nextCursor: null,
    });
    await expect(
      service().command(tenantB, secondOwner, {
        action: 'REFUND',
        intentId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow();
    await change({ action: 'REFUND', intentId });
    expect((await list()).policies.map((p) => p.committedMinor)).toEqual(['0', '300']);
    expect(await world.rows(sql`SELECT * FROM refunds`)).toEqual([]);
  });
  it.each([
    ['REJECTION', true, 'MANUAL_REVIEW', 'ACCEPT_MANUAL', 'MANUAL_ACCEPTED'],
    ['REJECTION', false, 'REJECTED', null, 'REJECTED'],
    ['THROTTLED', true, 'RATE_LIMITED', null, 'RATE_LIMITED'],
    ['DELAYED', false, 'DELIVERY_PENDING', 'CANCEL', 'CANCELLED'],
  ] as const)(
    'handles %s with manual fallback %s',
    async (scenario, manualFallback, initial, action, final) => {
      const variant = await product();
      await change(policy([await offer(variant)], { scenario, manualFallback }));
      await paid(variant);
      await tick();
      const run = (await list()).items[0]!;
      expect(run.state).toBe(initial);
      if (action) await change({ action, intentId: run.intentId });
      expect(await tick()).toBe(false);
      expect((await list()).items.map((row) => row.state)).toEqual([final]);
      expect((await list()).policies[0]?.committedMinor).toBe('0');
    },
  );
  it('keeps the existing allocation sealed and the hybrid manual step available', async () => {
    const variant = await world.variant('ترکیبی');
    await world.rows(
      sql`UPDATE dp_variants SET fulfillment_plan='{"strategy":"INVENTORY_THEN_MANUAL","steps":[{"kind":"ALLOCATE_INVENTORY"},{"kind":"MANUAL_ACTION","instructionsFa":"تحویل"}],"revealAfter":"COMPLETION"}'::jsonb WHERE id=${variant.variantId}`,
    );
    await change(policy([await offer(variant)]));
    const orderId = await paid(variant);
    const allocations = await world.rows(sql`SELECT item_id FROM dp_allocations`);
    expect(allocations).toHaveLength(1);
    await tick();
    expect((await list()).items[0]).toMatchObject({ hybrid: true, state: 'DELIVERED' });
    expect(await world.rows(sql`SELECT item_id FROM dp_allocations`)).toEqual(allocations);
    expect(await world.rows(sql`SELECT * FROM dp_inventory_deliveries`)).toEqual([]);
    expect(JSON.stringify(await world.detail(token, orderId))).not.toContain('SECRET-CODE');
    await world.deliver(orderId);
  });
  it('stops a reservation when the actual manual lane wins and prevents another simulation', async () => {
    const variant = await product();
    const mapping = await offer(variant);
    await change(policy([mapping]));
    await paid(variant);
    const pending = (await reserve())!;
    const run = (command: object) =>
      world.ctx.container.manualFulfillment.command(tenantA, world.owner, pending.stepId, {
        ...command,
        idempotencyKey: randomUUID(),
      });
    await run({ action: 'CLAIM' });
    const intent = (
      await run({
        action: 'START',
        leaseVersion: 1,
        supplier: { mappingId: mapping.mappingId, estimatedTotalMinor: '300' },
      })
    ).intent!;
    await tick();
    expect((await list()).items[0]?.state).toBe('STOPPED');
    await expect(
      world.ctx.container.supplierPurchases.simulate(tenantA, world.owner, intent.id, {
        action: 'START',
        scenario: 'SUCCESS',
        manualFallback: false,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow();
  });
  it('rejects unauthorized and stale grants and immediately frees undispatched reservations on disable', async () => {
    const variant = await product();
    const command = policy([await offer(variant)], { idempotencyKey: randomUUID() });
    const viewer = adminActorFor(
      await createAdmin(world.ctx.container, tenantA, {
        username: 'viewer',
        roleKeys: ['observer'],
      }),
    );
    await expect(service().command(tenantA, viewer, command)).rejects.toThrow();
    await expect(service().list(tenantA, viewer, {})).rejects.toThrow();
    await expect(service().list(tenantB, world.owner, {})).rejects.toThrow();
    const { id } = await change(command);
    expect(await change(command)).toEqual({ id });
    await paid(variant);
    await reserve();
    await expect(
      change({ action: 'DISABLE', currency: 'IRT', expectedRevision: randomUUID() }),
    ).rejects.toThrow();
    await change({ action: 'DISABLE', currency: 'IRT', expectedRevision: id });
    expect(await list()).toMatchObject({
      policies: [{ enabled: false, committedMinor: '0' }],
      items: [{ state: 'STOPPED' }],
    });
  });
  it('stops without changing suppliers when the selected mapping becomes unavailable before dispatch', async () => {
    const variant = await product();
    const first = await offer(variant);
    const second = await offer(variant, 2);
    await change(policy([first, second]));
    await paid(variant);
    await reserve();
    await world.ctx.container.supplierPurchases.configure(tenantA, world.owner, {
      action: 'UPDATE_MAPPING',
      id: first.mappingId,
      supplierId: first.supplierId,
      variantId: first.variantId,
      sku: first.sku,
      currency: 'IRT',
      maxQuantity: 2,
      maxTotalMinor: '500',
      priority: 1,
      available: false,
      enabled: true,
      idempotencyKey: randomUUID(),
    });
    await tick();
    expect(await tick()).toBe(false);
    expect(await list()).toMatchObject({
      items: [{ state: 'STOPPED', sku: first.sku }],
      policies: [{ committedMinor: '0' }],
    });
    await paid(variant);
    await tick();
    expect((await list()).items.find((row) => row.state === 'DELIVERED')?.sku).toBe(second.sku);
  });
  it('rechecks the enabling administrator at dispatch', async () => {
    await createAdmin(world.ctx.container, tenantA, {
      username: 'other-owner',
      roleKeys: ['owner'],
    });
    const variant = await product();
    await change(policy([await offer(variant)]));
    await paid(variant);
    await reserve();
    await world.rows(
      sql`UPDATE admins SET status='DISABLED',disabled_at=now() WHERE id=${world.owner.id}`,
    );
    await tick();
    expect(await world.rows(sql`SELECT state FROM dp_rehearsals`)).toEqual([{ state: 'STOPPED' }]);
  });
});
