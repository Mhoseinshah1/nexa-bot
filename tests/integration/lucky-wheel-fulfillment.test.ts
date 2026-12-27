import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  LUCKY_WHEEL_COOLDOWN_MS,
  systemJobActor,
  type BotInstanceId,
  type CorrelationId,
  type LuckyWheelPrize,
  type OrderId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { wheelCallbackData } from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback';
import { WheelChat } from '../support/wheel-chat';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  validatePanelConnection,
  type TestContext,
} from './harness';

const gib = 1_073_741_824n;

function prizeDetails(id: string) {
  return { id, title: 'جایزهٔ آزمایشی', chanceBps: 10_000, enabled: true };
}

describe('live wheel fulfillment against PostgreSQL and a simulated VPN panel', () => {
  let ctx: TestContext | undefined;
  let panel: FakeRickpanel | undefined;

  afterAll(async () => {
    vi.restoreAllMocks();
    await panel?.close();
    await ctx?.close();
  });

  it('creates a free VPN plan and then applies both components of a separate prize once', async () => {
    ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
    await ctx.reset();
    const { container } = ctx;
    container.setInstallationTenant(tenantA.tenantId);
    panel = await startFakeRickpanel({ host: '127.0.0.2' });
    const owner = adminActorFor(
      await createAdmin(container, tenantA, { username: 'owner-wheel', roleKeys: ['owner'] }),
    );
    const created = await container.panels.create(tenantA, owner, {
      name: 'Wheel test panel',
      providerType: 'rickpanel',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: {},
      idempotencyKey: 'wheel-live-panel',
    });
    const panelId = created.view.panel.id as PanelId;
    await validatePanelConnection(container, tenantA, panelId);

    const products = new DrizzleProductRepository(container.database.db);
    const planId = container.ids.uuid() as ProductId;
    const now = container.clock.now();
    const planDraft = {
      title: 'Thirty day wheel plan',
      description: null,
      audience: 'HIDDEN' as const,
      sortOrder: 20,
      panelId,
      categoryId: SEED_IDS.categoryA as ProductCategoryId,
      specification: { durationDays: 30, trafficBytes: 2n * gib, deviceLimit: null },
      price: null,
      display: EMPTY_PRODUCT_DISPLAY,
    };
    await products.create(tenantA, { id: planId, draft: planDraft, now });
    await products.setStatus(tenantA, planId, 'INACTIVE', 'ACTIVE', now);

    const actor = {
      ...systemJobActor('telegram-update:wheel-fulfillment', container.ids.uuid() as CorrelationId),
      surface: 'TELEGRAM' as const,
    };
    async function customer(telegramUserId: string) {
      const resolved = await container.customers.resolveFromUpdate(tenantA, actor, {
        intake: 'INTERNAL',
        idempotencyKey: `wheel-customer:${telegramUserId}`,
        telegramUserId,
        from: { id: Number(telegramUserId), first_name: 'تست' },
        botInstanceId: SEED_IDS.botA1 as BotInstanceId,
      });
      return { actor, telegramUserId, customerId: resolved.customer.id };
    }
    const winner = await customer('950951');
    const other = await customer('950952');

    async function publish(prize: LuckyWheelPrize) {
      const current = await container.luckyWheelAdmin.read(tenantA, owner);
      const key = prize.id;
      const draft = {
        enabled: false,
        audience: 'ALL',
        showPrizePreview: true,
        showPoints: true,
        disabledKinds: [],
        draft: [prize],
      };
      const saved = await container.luckyWheelAdmin.update(tenantA, owner, {
        ...draft,
        version: current.version,
        idempotencyKey: `draft-${key}`,
      });
      const published = await container.luckyWheelAdmin.publish(tenantA, owner, {
        version: saved.version,
        idempotencyKey: `publish-${key}`,
      });
      await container.luckyWheelAdmin.update(tenantA, owner, {
        ...draft,
        enabled: true,
        version: published.version,
        idempotencyKey: `enable-${key}`,
      });
      if (published.publishedVersion === null) throw new Error('No wheel table was published.');
      return published.publishedVersion;
    }

    const planVersion = await publish({
      ...prizeDetails(container.ids.uuid()),
      kind: 'MONTHLY_PLAN',
      planId,
      quota: 1,
    });
    await products.update(
      tenantA,
      planId,
      {
        ...planDraft,
        title: 'Edited plan',
        specification: { ...planDraft.specification, trafficBytes: 5n * gib },
      },
      container.clock.now(),
    );
    const planToken = container.ids.uuid();
    const spin = await container.luckyWheel.spin(tenantA, winner, planVersion, planToken);
    expect(spin).toMatchObject({ outcome: 'AWARD', award: { status: 'DELIVERING' } });
    if (spin.outcome !== 'AWARD') throw new Error('Free plan spin was refused.');
    const orderId = spin.award.id;

    const storedOrder = await container.database.db.execute(
      sql`SELECT purpose, total_amount::text AS total, line_title FROM orders WHERE id = ${orderId}`,
    );
    expect(storedOrder.rows).toEqual([
      { purpose: 'WHEEL_PRIZE', total: '0', line_title: planDraft.title },
    ]);
    await container.provisioner.runOnce(tenantA);
    const services = new DrizzleServiceRepository(container.database.db);
    const initial = await services.findByOrderId(tenantA, orderId as OrderId);
    expect(initial).toMatchObject({
      customerId: winner.customerId,
      state: 'ACTIVE',
      isTrial: false,
    });
    if (initial === null || initial.expiresAt === null)
      throw new Error('New plan service was not provisioned.');
    expect(panel.users.get(initial.providerUsername)?.dataLimit).toBe(Number(2n * gib));
    expect(await container.luckyWheel.spin(tenantA, winner, planVersion, planToken)).toMatchObject({
      outcome: 'AWARD',
      award: { id: orderId, status: 'DELIVERED' },
    });

    const planWonAt = spin.award.createdAt.getTime();
    vi.spyOn(container.clock, 'now').mockReturnValue(new Date(planWonAt + LUCKY_WHEEL_COOLDOWN_MS));
    const addonVersion = await publish({
      ...prizeDetails(container.ids.uuid()),
      kind: 'VOLUME_TIME',
      volumeBytes: gib.toString(),
      days: 7,
    });

    // An administrator who is also this customer tries the same table: their own service, by its
    // own name, on the customer's own screens, and nothing about it changes.
    await createAdmin(container, tenantA, {
      username: 'wheel-tester',
      telegramUserId: winner.telegramUserId,
      roleKeys: ['owner'],
    });
    const commercial = async () =>
      (
        await container.database.db.execute(sql`
          SELECT (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM services s) AS services,
            (SELECT count(*)::int FROM provisioning_operations) AS operations,
            (SELECT count(*)::int FROM lucky_wheel_awards) AS awards,
            (SELECT count(*)::int FROM wallet_entries) AS wallet`)
      ).rows;
    const untouched = await commercial();
    const tester = new WheelChat(
      container,
      tenantA,
      SEED_IDS.botA1 as BotInstanceId,
      actor,
      winner.telegramUserId,
    );
    try {
      await tester.type('/wheel_test');
      const notice = [...tester.messages.values()].find(({ key }) => key === 'bot.wheel.test_mode');
      expect(notice?.text).toContain('حالت آزمایشی');
      tester.messages.delete(notice?.id ?? 0);
      const seen: string[] = [];
      const read = () => seen.push(tester.only.text);
      await tester.tap('wheel.spin');
      await tester.tap('wheel.show_result');
      read();
      await tester.tap('wheel.choose');
      read();
      expect(tester.only.buttons[0]).toMatchObject({
        inline: 'services.item',
        label: { values: { username: initial.providerUsername } },
      });
      await tester.tap('services.item');
      read();
      expect(tester.only.text).toContain(initial.providerUsername);
      await tester.tap('wheel.confirm');
      read();
      expect(tester.only.text).toContain(`جایزه به سرویس «${initial.providerUsername}» اضافه شد`);
      for (const text of seen) expect(text.replace('جایزهٔ آزمایشی', '')).not.toContain('آزمایشی');
    } finally {
      tester.close();
    }
    expect(await commercial()).toEqual(untouched);
    await container.database.db.execute(
      sql`UPDATE admins SET telegram_user_id = NULL WHERE telegram_user_id = ${winner.telegramUserId}`,
    );

    const addonSpin = await container.luckyWheel.spin(
      tenantA,
      winner,
      addonVersion,
      container.ids.uuid(),
    );
    expect(addonSpin).toMatchObject({ outcome: 'AWARD', award: { status: 'AWAITING_SERVICE' } });
    if (addonSpin.outcome !== 'AWARD') throw new Error('Combined prize spin was refused.');
    const awardId = addonSpin.award.id;
    expect(await container.luckyWheel.select(tenantA, other, awardId, initial.id)).toEqual({
      outcome: 'DENIED',
    });
    expect(await container.luckyWheel.select(tenantA, winner, awardId, initial.id)).toMatchObject({
      outcome: 'AWARD',
      award: { status: 'DELIVERING', operationIds: [expect.any(String)] },
    });
    // A reward on its way to a service cannot be given up any more.
    expect(await container.luckyWheel.forfeit(tenantA, winner, awardId)).toMatchObject({
      outcome: 'KEPT',
      award: { status: 'DELIVERING', serviceId: initial.id },
    });
    await container.provisioner.runOnce(tenantA);
    const first = await services.findById(tenantA, initial.id);
    expect(first?.trafficLimitBytes).toBe(3n * gib);
    expect(first?.expiresAt).toEqual(initial.expiresAt);

    const setPanelStatus = (status: 'ACTIVE' | 'DISABLED') =>
      container.database.db.execute(sql`
        UPDATE panels SET status = ${status} WHERE id = ${panelId} AND tenant_id = ${tenantA.tenantId}
      `);
    await setPanelStatus('DISABLED');
    const paused = await container.luckyWheel.select(tenantA, winner, awardId, initial.id);
    expect(paused).toMatchObject({
      outcome: 'AWARD',
      award: { status: 'DELIVERING', serviceId: initial.id, operationIds: [expect.any(String)] },
    });
    const pausedAward = await container.luckyWheel.liveAward(tenantA, winner, awardId);
    await setPanelStatus('ACTIVE');
    const retryClock = vi.mocked(container.clock.now);
    retryClock.mockReturnValue(new Date(container.clock.now().getTime() + 6_000));
    await container.luckyWheel.settleDue(tenantA, 10);
    const resumed = await container.luckyWheel.liveAward(tenantA, winner, awardId);
    expect(resumed?.award).toMatchObject({
      status: 'DELIVERING',
      serviceId: initial.id,
      operationIds: [expect.any(String), expect.any(String)],
    });
    expect(resumed?.award.operationIds[0]).toBe(pausedAward?.award.operationIds[0]);
    const timeOperationId = resumed?.award.operationIds[1];
    if (timeOperationId === undefined) throw new Error('Expected the time operation.');
    await setPanelStatus('DISABLED');
    await container.provisioner.runOnce(tenantA);
    const [held] = (
      await container.database.db.execute<{
        state: string;
        attempts: number;
        retry_at_ms: number;
      }>(
        sql`SELECT state, attempts, EXTRACT(EPOCH FROM next_attempt_at)::float8 * 1000 AS retry_at_ms
            FROM provisioning_operations
            WHERE tenant_id = ${tenantA.tenantId} AND id = ${timeOperationId}`,
      )
    ).rows;
    expect(held).toMatchObject({
      state: 'PLANNED',
      attempts: 0,
      retry_at_ms: expect.any(Number),
    });
    if (held === undefined) throw new Error('Expected the same operation to be held.');
    expect(
      (await container.luckyWheel.liveAward(tenantA, winner, awardId))?.award.operationIds,
    ).toEqual(resumed?.award.operationIds);
    await setPanelStatus('ACTIVE');
    retryClock.mockReturnValue(new Date(held.retry_at_ms + 1));
    await container.provisioner.runOnce(tenantA);
    const second = await services.findById(tenantA, initial.id);
    expect(second?.trafficLimitBytes).toBe(3n * gib);
    expect(second?.expiresAt?.getTime()).toBe(
      initial.expiresAt.getTime() + 7 * LUCKY_WHEEL_COOLDOWN_MS,
    );
    expect(await container.luckyWheel.select(tenantA, winner, awardId, initial.id)).toMatchObject({
      outcome: 'AWARD',
      award: { status: 'DELIVERED' },
    });
    expect(panel.users.size).toBe(1);

    // What the customer reads once the panel confirmed both halves, and where the plan went.
    const phone = new WheelChat(
      container,
      tenantA,
      SEED_IDS.botA1 as BotInstanceId,
      actor,
      winner.telegramUserId,
    );
    try {
      await phone.type('/wheel');
      const open = (id: string) =>
        phone.send(wheelCallbackData({ test: false, action: 'AWARD', awardId: id }), phone.only);
      await open(awardId);
      expect(phone.only.text).toContain(`جایزه به سرویس «${initial.providerUsername}» اضافه شد`);
      await open(orderId);
      expect(phone.only.text).toContain('سرویس جایزه ساخته شد');
      await phone.tap('wheel.back');
      await phone.tap('wheel.odds');
      expect(phone.only.text).not.toContain('ظرفیت');
      expect(phone.messages.size).toBe(1);
    } finally {
      phone.close();
    }

    // A claim and a surrender of the same reward at the same moment: exactly one of them happens.
    for (let round = 1; round <= 4; round += 1) {
      retryClock.mockReturnValue(
        new Date(container.clock.now().getTime() + LUCKY_WHEEL_COOLDOWN_MS + 1),
      );
      const won = await container.luckyWheel.spin(
        tenantA,
        winner,
        addonVersion,
        container.ids.uuid(),
      );
      if (won.outcome !== 'AWARD') throw new Error(`Round ${String(round)} was refused.`);
      const claim = () => container.luckyWheel.select(tenantA, winner, won.award.id, initial.id);
      const surrender = () => container.luckyWheel.forfeit(tenantA, winner, won.award.id);
      const [first, second] = round % 2 === 0 ? [claim, surrender] : [surrender, claim];
      await Promise.all([first(), second()]);
      const operations = (
        await container.database.db.execute(sql`
          SELECT a.status, cardinality(a.operation_ids)::int AS operations
          FROM lucky_wheel_awards a WHERE a.id = ${won.award.id}`)
      ).rows[0] as { status: string; operations: number };
      if (operations.status === 'FORFEITED') {
        expect(operations.operations).toBe(0);
        expect(await claim()).toMatchObject({ outcome: 'INELIGIBLE' });
      } else {
        expect(operations.operations).toBe(1);
        expect(await surrender()).toMatchObject({ outcome: 'KEPT' });
        for (let step = 0; step < 4; step += 1) {
          await container.provisioner.runOnce(tenantA);
          retryClock.mockReturnValue(new Date(container.clock.now().getTime() + 6_000));
          await container.luckyWheel.settleDue(tenantA, 10);
        }
        expect(
          (await container.luckyWheel.liveAward(tenantA, winner, won.award.id))?.award.status,
        ).toBe('DELIVERED');
      }
    }

    await container.cashback.settleDue(tenantA, 10);
    await container.referralCommissions.settleDue(tenantA, 10);
    const finance = await container.database.db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM wallet_entries WHERE customer_id = ${winner.customerId}) AS wallet,
        (SELECT count(*)::int FROM payments WHERE customer_id = ${winner.customerId}) AS payments,
        (SELECT count(*)::int FROM order_reseller_terms WHERE order_id = ${orderId}) AS reseller,
        (SELECT count(*)::int FROM order_referral_commissions WHERE order_id = ${orderId}) AS referral,
        (SELECT count(*)::int FROM order_cashback WHERE order_id = ${orderId}) AS cashback
    `);
    expect(finance.rows).toEqual([
      { wallet: 0, payments: 0, reseller: 0, referral: 0, cashback: 0 },
    ]);
  }, 120_000);
});
