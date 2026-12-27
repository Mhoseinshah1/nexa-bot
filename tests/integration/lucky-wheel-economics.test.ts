import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asId,
  luckyWheelEconomicsSchema,
  PLATFORM_ERROR_CODES,
  systemJobActor,
  type ActorContext,
  type LuckyWheelBudget,
  type LuckyWheelPrize,
  type LuckyWheelTestScenario,
  type UserId,
} from '@nexa/contracts';
import type { LuckyWheelFulfillment } from '../../apps/api/src/modules/commerce/lucky-wheel/application/lucky-wheel-fulfillment';
import { WheelChat } from '../support/wheel-chat';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

const botInstanceId = asId<'BotInstanceId'>(SEED_IDS.botA1);

/** W04 and W05. Every amount and limit here is a test's own: none is a default anywhere. */
describe('what the lucky wheel may promise', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let actor: ActorContext;
  let nextCustomer = 951_000;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());
  afterEach(() => void vi.restoreAllMocks());
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'wheel-owner', roleKeys: ['owner'] }),
    );
    actor = systemJobActor(
      'telegram-update:wheel-economics',
      asId<'CorrelationId'>(ctx.container.ids.uuid()),
    );
  });

  const key = () => ctx.container.ids.uuid();
  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows;
  const report = () => ctx.container.luckyWheelEconomics.report(tenantA, owner);
  const awards = async () =>
    (await rows(sql`select count(*)::int as n from lucky_wheel_awards`))[0]?.['n'];

  type Draft<P = LuckyWheelPrize> = P extends LuckyWheelPrize
    ? Omit<P, 'id' | 'title' | 'enabled' | 'chanceBps'> &
        Partial<Pick<P, 'id' | 'title' | 'enabled' | 'chanceBps'>>
    : never;
  const prize = (one: Draft): LuckyWheelPrize =>
    ({ id: key(), title: 'هدیه', enabled: true, chanceBps: 10_000, ...one }) as LuckyWheelPrize;
  const irt = (daily: string | null, monthly: string | null): LuckyWheelBudget => ({
    dailyMinor: daily,
    monthlyMinor: monthly,
    currency: 'IRT',
  });

  async function publish(draft: LuckyWheelPrize[], budget: LuckyWheelBudget | null = null) {
    const service = ctx.container.luckyWheelAdmin;
    const body = {
      audience: 'ALL',
      showPoints: true,
      showPrizePreview: true,
      disabledKinds: [],
      animationMs: 0,
      draft,
    };
    const step = async (more: object) =>
      service.update(tenantA, owner, {
        ...body,
        ...more,
        version: (await service.read(tenantA, owner)).version,
        idempotencyKey: key(),
      });
    await step({ enabled: false, budget: null });
    const { version } = await service.read(tenantA, owner);
    const published = await service.publish(tenantA, owner, { version, idempotencyKey: key() });
    await step({ enabled: true, budget });
    return published.publishedVersion as number;
  }

  async function turn(telegramUserId = String((nextCustomer += 1))) {
    const { customer } = await ctx.container.customers.resolveFromUpdate(tenantA, actor, {
      telegramUserId,
      idempotencyKey: key(),
      botInstanceId,
      intake: 'INTERNAL',
      from: { id: Number(telegramUserId), first_name: 'آزمایش' },
    });
    return { actor, telegramUserId, customerId: customer.id as UserId };
  }
  async function spin(version: number, input?: Awaited<ReturnType<typeof turn>>, token = key()) {
    return ctx.container.luckyWheel.spin(tenantA, input ?? (await turn()), version, token);
  }
  const fulfillment = () =>
    (ctx.container.luckyWheel as unknown as { deps: { fulfillment: LuckyWheelFulfillment } }).deps
      .fulfillment;
  /** A reward the wheel could not deliver by itself. */
  async function stranded(version: number, reason = 'CURRENCY_MISMATCH') {
    const refuse = vi
      .spyOn(fulfillment(), 'advance')
      .mockResolvedValue({ status: 'NEEDS_ATTENTION', operationIds: [], reason });
    const result = await spin(version);
    refuse.mockRestore();
    if (result.outcome !== 'AWARD') throw new Error(`expected an award, got ${result.outcome}`);
    return result.award;
  }
  const resolve = (awardId: string, more: object) =>
    ctx.container.luckyWheelAttention.resolve(tenantA, owner, {
      idempotencyKey: key(),
      awardId,
      note: 'بررسی شد',
      ...more,
    });

  it('stops before the draw at a full quota: no award, no cooldown, and the tap stays good', async () => {
    const id = key();
    const version = await publish([
      prize({ id, kind: 'WALLET', amountMinor: '700', currency: 'IRT', quota: 1 }),
    ]);
    const first = await stranded(version);
    const input = await turn();
    const token = key();
    expect(await spin(version, input, token)).toEqual({ outcome: 'PAUSED' });
    expect(await awards()).toBe(1);
    expect(await ctx.container.luckyWheel.screen(tenantA, input)).toMatchObject({
      paused: true,
      availableInMs: 0,
    });
    const config = await ctx.container.luckyWheelAdmin.read(tenantA, owner);
    expect(config).toMatchObject({ enabled: true, published: [{ id, chanceBps: 10_000 }] });
    expect((await report()).paused).toEqual([{ prizeId: id, reason: 'PRIZE_QUOTA' }]);

    await resolve(first.id, { resolution: 'CLOSED', nonDeliveryConfirmed: true });
    expect(await spin(version, input, token)).toMatchObject({ outcome: 'AWARD' });
  });

  it('pauses the whole table for one prize that could be drawn and not given', async () => {
    const full = prize({ kind: 'POINTS', points: 5, quota: 1, chanceBps: 1 });
    const version = await publish([full, prize({ kind: 'NONE', chanceBps: 9_999 })]);
    const wheel = ctx.container.luckyWheel as unknown as { deps: { drawTicket: () => number } };
    const draw = vi.spyOn(wheel.deps, 'drawTicket').mockReturnValue(0);
    expect(await spin(version)).toMatchObject({ outcome: 'AWARD', award: { status: 'DELIVERED' } });
    draw.mockReturnValue(9_000);
    expect(await spin(version)).toEqual({ outcome: 'PAUSED' });
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('never promises more than the budget, however many spin at once', async () => {
    const version = await publish(
      [prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT' })],
      irt('1300', null),
    );
    const turns = [];
    for (let i = 0; i < 9; i += 1) turns.push(await turn());
    const results = await Promise.all(turns.map((one) => spin(version, one)));
    expect(results.map(({ outcome }) => outcome).sort()).toEqual([
      ...Array.from({ length: 3 }, () => 'AWARD'),
      ...Array.from({ length: 6 }, () => 'PAUSED'),
    ]);
    const answer = await report();
    expect(luckyWheelEconomicsSchema.parse(answer)).toEqual(answer);
    expect(answer).toMatchObject({
      today: { limit: '1300', reserved: '0', delivered: '1200', released: '0', remaining: '100' },
      month: { limit: null, delivered: '1200', remaining: null },
      paused: [{ reason: 'DAILY_BUDGET' }],
    });
    const [paid] = await rows(
      sql`select sum(amount)::text as total from wallet_entries where reason = 'LUCK_WHEEL_WIN'`,
    );
    expect(paid?.['total']).toBe('1200');
  });

  it('keeps an unproven reward reserved, and gives it back only when non-delivery is confirmed', async () => {
    const version = await publish(
      [prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT' })],
      irt(null, '2000'),
    );
    const closed = await stranded(version);
    const released = await stranded(version, 'OPERATION_FAILED');
    const byHand = await stranded(version);
    const waiting = await stranded(version, 'PLAN_OUTCOME_UNKNOWN');
    expect((await report()).month).toMatchObject({ reserved: '1600', remaining: '400' });

    // Closing the follow-up is an office decision, not proof of what the customer has.
    await resolve(closed.id, { resolution: 'CLOSED' });
    expect((await report()).month).toMatchObject({ reserved: '1600', released: '0' });
    await expect(
      resolve(released.id, { resolution: 'CLOSED', nonDeliveryConfirmed: true }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    await expect(
      resolve(byHand.id, { resolution: 'DELIVERED_BY_HAND', nonDeliveryConfirmed: true }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    await resolve(released.id, {
      resolution: 'CLOSED',
      nonDeliveryConfirmed: true,
      panelChecked: true,
    });
    await resolve(byHand.id, { resolution: 'DELIVERED_BY_HAND' });
    expect((await report()).month).toEqual({
      limit: '2000',
      reserved: '800',
      delivered: '400',
      released: '400',
      remaining: '800',
    });

    // A retry is the same reservation.
    expect(
      await ctx.container.luckyWheelAttention.retry(tenantA, owner, {
        awardId: waiting.id,
        idempotencyKey: key(),
      }),
    ).toMatchObject({ outcome: 'DELIVERED' });
    expect((await report()).month).toMatchObject({
      reserved: '400',
      delivered: '800',
      remaining: '800',
    });
  });

  it('refuses a release its own records contradict', async () => {
    const version = await publish([
      prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT', quota: 3 }),
    ]);
    const award = await stranded(version);
    vi.spyOn(fulfillment(), 'releaseRefusal').mockResolvedValue('STILL_OPEN');
    await expect(
      resolve(award.id, { resolution: 'CLOSED', nonDeliveryConfirmed: true }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    expect(await rows(sql`select resolution from lucky_wheel_awards`)).toEqual([
      { resolution: null },
    ]);
  });

  it('counts days and months by the shop calendar, each limit on its own', async () => {
    const id = key();
    const version = await publish([
      prize({ id, kind: 'POINTS', points: 1, dailyQuota: 1, monthlyQuota: 2 }),
    ]);
    // 1 Farvardin 1405 is 2026-03-21; Tehran is three and a half hours ahead of UTC.
    const clock = vi.spyOn(ctx.container.clock, 'now');
    const at = (iso: string) => clock.mockReturnValue(new Date(iso));
    at('2026-04-10T19:00:00Z');
    expect(await spin(version)).toMatchObject({ outcome: 'AWARD' });
    expect(await spin(version)).toEqual({ outcome: 'PAUSED' });
    expect((await report()).paused).toEqual([{ prizeId: id, reason: 'PRIZE_DAILY_QUOTA' }]);
    at('2026-04-10T20:31:00Z');
    expect(await spin(version)).toMatchObject({ outcome: 'AWARD' });
    at('2026-04-12T08:00:00Z');
    expect((await report()).paused).toEqual([{ prizeId: id, reason: 'PRIZE_MONTHLY_QUOTA' }]);
    // The first of Ordibehesht 1405 begins on 20 April at 20:30 UTC.
    at('2026-04-20T20:31:00Z');
    expect(await spin(version)).toMatchObject({ outcome: 'AWARD' });
    expect((await report()).prizes).toMatchObject([
      { prizeId: id, total: { delivered: 3 }, month: { delivered: 1, remaining: 1 } },
    ]);
  });

  it('holds every kind of reward to the budget by its stated value, and never guesses one', async () => {
    const worth = (amountMinor: string) => ({
      accountingValue: { amountMinor, currency: 'IRT' as const },
    });
    const points = prize({ kind: 'POINTS', points: 5 });
    await expect(publish([points], irt('100', null))).rejects.toMatchObject({
      code: 'control.invalid_value',
    });
    await expect(
      publish([prize({ kind: 'POINTS', points: 5, ...worth('5') })], {
        ...irt('100', null),
        currency: 'IRR',
      }),
    ).rejects.toMatchObject({ code: 'control.invalid_value' });
    const version = await publish(
      [prize({ kind: 'VOLUME', volumeBytes: '1073741824', ...worth('60') })],
      irt('100', null),
    );
    // Waiting for the customer to choose a service is already a promise.
    expect(await spin(version)).toMatchObject({ award: { status: 'AWAITING_SERVICE' } });
    expect(await spin(version)).toEqual({ outcome: 'PAUSED' });
    expect((await report()).today).toMatchObject({ reserved: '60', remaining: '40' });
    // An award from before the value was stated is shown as unknown, not as free.
    await ctx.container.database.db.execute(
      sql`update lucky_wheel_awards set prize = prize - 'accountingValue'`,
    );
    expect(await report()).toMatchObject({ today: { reserved: '0' }, unvaluedThisMonth: 1 });
  });

  it('starts with no budget and leaves another shop alone', async () => {
    expect((await ctx.container.luckyWheelAdmin.read(tenantA, owner)).budget).toBeNull();
    const version = await publish(
      [prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT' })],
      irt('400', '400'),
    );
    expect(await spin(version)).toMatchObject({ outcome: 'AWARD' });
    const foreign = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'other-owner', roleKeys: ['owner'] }),
    );
    expect(await ctx.container.luckyWheelEconomics.report(tenantB, foreign)).toMatchObject({
      today: { limit: null, delivered: '0' },
      prizes: [],
      paused: [],
    });
    const nobody = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'wheel-nobody', roleKeys: [] }),
    );
    await expect(ctx.container.luckyWheelEconomics.report(tenantA, nobody)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
  });

  it('tells the customer the wheel is paused and offers no spin', async () => {
    const version = await publish([prize({ kind: 'POINTS', points: 5, quota: 1 })]);
    const before = await turn('951900');
    await spin(version);
    const phone = new WheelChat(ctx.container, tenantA, botInstanceId, actor, '951900');
    try {
      await phone.type('/wheel');
      expect(phone.only.text).toContain('نوبت چرخش شما محفوظ است');
      expect(phone.only.text).not.toContain('اکنون می‌توانید بچرخانید');
      expect(phone.only.buttons.map((one) => one.inline)).not.toContain('wheel.spin');
    } finally {
      phone.close();
    }
    expect((await ctx.container.luckyWheel.screen(tenantA, before))?.availableInMs).toBe(0);
  });

  it('gives quota back when the winner gives the reward up, and only then', async () => {
    const version = await publish([prize({ kind: 'TIME', days: 3, quota: 1 })]);
    const winner = await turn('951910');
    const next = await turn('951911');
    const { luckyWheel, luckyWheelEconomics } = ctx.container;
    const won = await luckyWheel.spin(tenantA, winner, version, ctx.container.ids.uuid());
    if (won.outcome !== 'AWARD') throw new Error('the first spin was refused');
    const spinNext = () => luckyWheel.spin(tenantA, next, version, ctx.container.ids.uuid());
    expect(await spinNext()).toEqual({ outcome: 'PAUSED' });
    // Somebody else's reward is not theirs to give up.
    expect(await luckyWheel.forfeit(tenantA, next, won.award.id)).toEqual({ outcome: 'DENIED' });
    expect(await spinNext()).toEqual({ outcome: 'PAUSED' });

    const twice = await Promise.all([
      luckyWheel.forfeit(tenantA, winner, won.award.id),
      luckyWheel.forfeit(tenantA, winner, won.award.id),
    ]);
    expect(twice.map(({ outcome }) => outcome)).toEqual(['FORFEITED', 'FORFEITED']);
    const audited = await ctx.container.database.db.execute(
      sql`select result from audit_logs where action = 'lucky_wheel.forfeit' and result = 'SUCCESS'`,
    );
    expect(audited.rows).toHaveLength(1);
    const report = await luckyWheelEconomics.report(tenantA, owner);
    expect(report.prizes[0]?.total).toMatchObject({ reserved: 0, delivered: 0, released: 1 });
    expect(await spinNext()).toMatchObject({ outcome: 'AWARD' });
    // Given up is not given back: the turn itself was used.
    expect(await luckyWheel.spin(tenantA, winner, version, ctx.container.ids.uuid())).toMatchObject(
      { outcome: 'WAIT' },
    );
  });

  describe('a test of one prize', () => {
    const plan = {
      productId: '01920000-0000-7000-8000-000000000001',
      panelId: '01920000-0000-7000-8000-000000000002',
      title: 'پلن هدیه',
      durationDays: 30,
      trafficBytes: '1073741824',
      deviceLimit: null,
    };
    const test = (body: object, as = owner) =>
      ctx.container.luckyWheelTest.run(tenantA, as, { token: key(), scenario: 'SUCCESS', ...body });
    /** Everything a real spin could touch. */
    const real = () =>
      rows(sql`select
        (select count(*)::int from lucky_wheel_awards) as awards,
        (select count(*)::int from lucky_wheel_points) as points,
        (select count(*)::int from lucky_wheel_wait_receipts) as waits,
        (select count(*)::int from wallet_entries) as wallet,
        (select count(*)::int from orders) as orders,
        (select count(*)::int from services) as services,
        (select count(*)::int from provisioning_operations) as operations,
        (select row_to_json(c)::text from lucky_wheel_configs c where tenant_id = ${tenantA.tenantId}) as config`);

    it('shows every outcome of the prize that was chosen and touches nothing real', async () => {
      vi.spyOn(fulfillment(), 'snapshotPlan').mockResolvedValue(plan);
      const volume = prize({ kind: 'VOLUME', volumeBytes: '1073741824', chanceBps: 1, quota: 1 });
      const month = prize({ kind: 'MONTHLY_PLAN', planId: key(), quota: 1, chanceBps: 1 });
      const cash = prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT', chanceBps: 1 });
      const version = await publish([
        volume,
        month,
        cash,
        prize({ kind: 'NONE', chanceBps: 9_997 }),
      ]);
      const before = await real();
      const cases: [LuckyWheelPrize, LuckyWheelTestScenario, object][] = [
        [volume, 'SUCCESS', { status: 'DELIVERED', reservation: 'DELIVERED' }],
        [volume, 'PROVIDER_FAILURE', { status: 'NEEDS_ATTENTION', reservation: 'RESERVED' }],
        [volume, 'UNKNOWN_RESULT', { status: 'DELIVERING', reservation: 'RESERVED' }],
        [volume, 'NO_ELIGIBLE_SERVICE', { status: 'AWAITING_SERVICE', reservation: 'RESERVED' }],
        [month, 'SUCCESS', { status: 'DELIVERED' }],
        [month, 'UNKNOWN_RESULT', { status: 'DELIVERING' }],
        [cash, 'SUCCESS', { status: 'DELIVERED' }],
        [cash, 'BUDGET_EXHAUSTED', { outcome: 'PAUSED', status: null, reservation: 'NONE' }],
        [month, 'QUOTA_EXHAUSTED', { outcome: 'PAUSED', status: null, reservation: 'NONE' }],
      ];
      for (const [chosen, scenario, expected] of cases) {
        // Again and again: a test uses no quota up.
        for (let i = 0; i < 2; i += 1) {
          expect(await test({ version, prizeId: chosen.id, scenario })).toMatchObject({
            prize: { id: chosen.id },
            ...expected,
          });
        }
      }
      await expect(
        test({ version, prizeId: cash.id, scenario: 'PROVIDER_FAILURE' }),
      ).rejects.toMatchObject({ kind: 'VALIDATION' });
      expect(await test({ version, prizeId: null })).toMatchObject({ outcome: 'AWARD' });
      expect(await real()).toEqual(before);
      expect((await report()).prizes.every(({ total }) => total.reserved === 0)).toBe(true);
    });

    it('replays a paused test without creating an award or a second audit entry', async () => {
      const cash = prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT' });
      const version = await publish([cash]);
      for (const scenario of ['BUDGET_EXHAUSTED', 'QUOTA_EXHAUSTED'] as const) {
        const body = { version, prizeId: cash.id, token: key(), scenario };
        const first = await test(body);
        expect(first).toMatchObject({ outcome: 'PAUSED', award: null });
        expect(await test(body)).toEqual(first);
        await expect(test({ ...body, scenario: 'SUCCESS' })).rejects.toMatchObject({
          code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
        });
      }
      expect(await rows(sql`select count(*)::int as n from lucky_wheel_test_awards`)).toEqual([
        { n: 0 },
      ]);
      expect(
        await rows(
          sql`select count(*)::int as n from audit_logs where action = 'lucky_wheel.test.spin'`,
        ),
      ).toEqual([{ n: 2 }]);
    });

    it('is one test per token, for administrators who may change the wheel', async () => {
      const cash = prize({ kind: 'WALLET', amountMinor: '400', currency: 'IRT' });
      const version = await publish([cash]);
      const body = { version, prizeId: cash.id, token: key() };
      const first = await test(body);
      expect(await test(body)).toEqual(first);
      await expect(test({ ...body, prizeId: null })).rejects.toMatchObject({
        code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
      });
      await expect(test({ ...body, scenario: 'QUOTA_EXHAUSTED' })).rejects.toMatchObject({
        kind: 'CONFLICT',
      });
      await expect(test({ ...body, token: key(), version: version + 7 })).rejects.toMatchObject({
        kind: 'CONFLICT',
      });
      const nobody = adminActorFor(
        await createAdmin(ctx.container, tenantA, { username: 'wheel-nobody', roleKeys: [] }),
      );
      await expect(test({ version, prizeId: cash.id }, nobody)).rejects.toMatchObject({
        kind: 'PERMISSION_DENIED',
      });
      expect(await rows(sql`select count(*)::int as n from lucky_wheel_test_awards`)).toEqual([
        { n: 1 },
      ]);
    });
  });
});
