import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  LUCKY_WHEEL_COOLDOWN_MS,
  asId,
  systemJobActor,
  type ActorContext,
  type LuckyWheelPrize,
} from '@nexa/contracts';
import { wheelCallbackData } from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback.js';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness.js';

const botInstanceId = asId<'BotInstanceId'>(SEED_IDS.botA1);
const ordinary = '943011';
const admin = '943012';
const foreignAdmin = '943013';
const settings = {
  audience: 'ADMINS_ONLY',
  enabled: false,
  showPoints: true,
  showPrizePreview: true,
  disabledKinds: [],
} as const;

describe('wheel setup, isolation and replay', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let actor: ActorContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'wheel-admin',
        telegramUserId: admin,
        roleKeys: ['owner'],
      }),
    );
    await createAdmin(ctx.container, tenantB, {
      username: 'wheel-other-admin',
      telegramUserId: foreignAdmin,
      roleKeys: ['owner'],
    });
    actor = systemJobActor(
      'telegram-update:wheel-acceptance',
      asId<'CorrelationId'>(ctx.container.ids.uuid()),
    );
  });

  function config(points: number): LuckyWheelPrize {
    return {
      id: ctx.container.ids.uuid(),
      title: 'امتیاز',
      enabled: true,
      chanceBps: 10000,
      kind: 'POINTS',
      points,
    };
  }

  async function publish(prize: LuckyWheelPrize, audience: 'ADMINS_ONLY' | 'ALL', enabled = false) {
    const service = ctx.container.luckyWheelAdmin;
    const before = await service.read(tenantA, owner);
    const draft = { ...settings, audience, draft: [prize] };
    const saved = await service.update(tenantA, owner, {
      ...draft,
      version: before.version,
      idempotencyKey: ctx.container.ids.uuid(),
    });
    const published = await service.publish(tenantA, owner, {
      version: saved.version,
      idempotencyKey: ctx.container.ids.uuid(),
    });
    if (enabled) {
      await service.update(tenantA, owner, {
        ...draft,
        enabled,
        version: published.version,
        idempotencyKey: ctx.container.ids.uuid(),
      });
    }
    if (published.publishedVersion === null) throw new Error('Expected published wheel');
    return published.publishedVersion;
  }

  async function customer(telegramUserId: string) {
    const { customer } = await ctx.container.customers.resolveFromUpdate(tenantA, actor, {
      telegramUserId,
      idempotencyKey: ctx.container.ids.uuid(),
      botInstanceId,
      intake: 'INTERNAL',
      from: { id: Number(telegramUserId), first_name: 'آزمایش' },
    });
    return { actor, telegramUserId, customerId: customer.id };
  }

  it('does not expose test data to ordinary users or admins from other tenants', async () => {
    const version = await publish(config(60), 'ADMINS_ONLY');
    const live = await customer(ordinary);
    const other = await customer(foreignAdmin);
    const wheel = ctx.container.luckyWheel;
    const token = ctx.container.ids.uuid();
    expect(await wheel.spin(tenantA, live, version, token)).toEqual({ outcome: 'DENIED' });
    expect(await wheel.spinTest(tenantA, other, version, token)).toEqual({ outcome: 'DENIED' });
    const denials = await ctx.container.database.db.execute(sql`
      SELECT action, "after"->>'telegramUserId' AS sender FROM audit_logs
      WHERE tenant_id = ${tenantA.tenantId} AND result = 'DENIED'
        AND action IN ('lucky_wheel.spin', 'lucky_wheel.test.spin')
      ORDER BY action
    `);
    expect(denials.rows).toEqual([
      { action: 'lucky_wheel.spin', sender: ordinary },
      { action: 'lucky_wheel.test.spin', sender: foreignAdmin },
    ]);
    const operational = await ctx.container.database.db.execute(sql`
      SELECT context->>'permission' AS action FROM operational_events
      WHERE tenant_id = ${tenantA.tenantId} AND code = 'access.permission_denied'
        AND context->>'permission' IN ('lucky_wheel.spin', 'lucky_wheel.test.spin')
      ORDER BY action
    `);
    expect(operational.rows).toEqual([
      { action: 'lucky_wheel.spin' },
      { action: 'lucky_wheel.test.spin' },
    ]);
    const testInput = { actor, telegramUserId: admin };
    const first = await wheel.spinTest(tenantA, testInput, version, token);
    expect(first).toMatchObject({
      outcome: 'AWARD',
      award: { status: 'DELIVERED', prize: { points: 60 } },
    });
    expect(await wheel.spinTest(tenantA, testInput, version, token)).toEqual({
      ...first,
      replayed: true,
    });
    expect(
      await wheel.spinTest(tenantA, testInput, version, ctx.container.ids.uuid()),
    ).toMatchObject({ outcome: 'AWARD' });
    const stats = await ctx.container.database.db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM lucky_wheel_test_effects) AS effects,
        (SELECT count(*)::int FROM lucky_wheel_points) AS points,
        (SELECT count(*)::int FROM lucky_wheel_awards) AS live
    `);
    expect(stats.rows).toEqual([{ effects: 2, points: 0, live: 0 }]);
  });

  it('handles staff test callbacks without creating customer records', async () => {
    const version = await publish(config(60), 'ADMINS_ONLY');
    const { botRuntime } = ctx.container;
    const send = vi
      .spyOn(botRuntime.deps.messenger, 'send')
      .mockResolvedValue({ outcome: 'DELIVERED' });
    const ack = vi.spyOn(botRuntime.deps.messenger, 'acknowledge').mockResolvedValue(undefined);
    try {
      const result = await botRuntime.handle({ ...tenantA, botInstanceId }, actor, {
        botInstanceId,
        idempotencyKey: ctx.container.ids.uuid(),
        telegramUserId: admin,
        from: { id: Number(admin), first_name: 'آزمایش' },
        update: {
          update_id: 32003,
          callback_query: {
            id: 'wheel-test-callback',
            data: wheelCallbackData({
              test: true,
              action: 'SPIN',
              version,
              token: ctx.container.ids.uuid(),
            }),
            message: { chat: { id: Number(admin), type: 'private' } },
          },
        },
      });
      expect(result).toMatchObject({ replyKey: 'bot.wheel.test_result', customerId: null });
      expect(send).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ templateKey: 'bot.wheel.test_result' }),
      );
      const customers = await ctx.container.database.db.execute(
        sql`SELECT count(*)::int AS count FROM customers WHERE telegram_user_id = ${admin}`,
      );
      expect(customers.rows).toEqual([{ count: 0 }]);
    } finally {
      ack.mockRestore();
      send.mockRestore();
    }
  });

  it('returns one durable result under simultaneous requests and rolls a full 24 hours', async () => {
    const version = await publish(config(42), 'ALL', true);
    const input = await customer(ordinary);
    const { luckyWheel: wheel, ids, clock } = ctx.container;
    const token = ids.uuid();
    const [first, duplicate] = await Promise.all([
      wheel.spin(tenantA, input, version, token),
      wheel.spin(tenantA, input, version, token),
    ]);
    if (first.outcome !== 'AWARD' || duplicate.outcome !== 'AWARD')
      throw new Error('Expected wheel results');
    expect(first.award.id).toBe(duplicate.award.id);
    expect(first.award.status).toBe('DELIVERED');
    expect(duplicate.award.status).toBe('DELIVERED');
    const clockStub = vi.spyOn(clock, 'now');
    const waitingToken = ids.uuid();
    try {
      clockStub.mockReturnValue(
        new Date(first.award.createdAt.getTime() + LUCKY_WHEEL_COOLDOWN_MS - 1),
      );
      expect(await wheel.spin(tenantA, input, version, waitingToken)).toMatchObject({
        outcome: 'WAIT',
        award: { id: first.award.id },
      });
      clockStub.mockReturnValue(
        new Date(first.award.createdAt.getTime() + LUCKY_WHEEL_COOLDOWN_MS),
      );
      expect(await wheel.spin(tenantA, input, version, waitingToken)).toMatchObject({
        outcome: 'WAIT',
        award: { id: first.award.id },
      });
      expect(await wheel.spin(tenantA, input, version + 1, waitingToken)).toEqual({
        outcome: 'TABLE_CHANGED',
      });
      expect(await wheel.spin(tenantA, input, version, ids.uuid())).toMatchObject({
        outcome: 'AWARD',
      });
      expect(await wheel.screen(tenantA, input)).toMatchObject({ points: '84' });
    } finally {
      clockStub.mockRestore();
    }
  });

  it('protects wallet prizes from a currency change until the wheel stops and its award is delivered', async () => {
    const { luckyWheel, luckyWheelAdmin, settingsService, settingsResolver, ids, database } =
      ctx.container;
    const prize: LuckyWheelPrize = {
      id: ids.uuid(),
      title: 'اعتبار آزمایشی',
      enabled: true,
      chanceBps: 10000,
      kind: 'WALLET',
      amountMinor: '25000',
      currency: 'IRT',
    };
    const version = await publish(prize, 'ALL', true);
    const input = await customer(ordinary);
    const key = 'sales.currency';
    const currencySetting = await settingsResolver.resolve(tenantA, key);
    expect(currencySetting.value).toBe('IRT');
    const changeCurrency = () =>
      settingsService.set(tenantA, owner, {
        key,
        value: 'IRR',
        expectedVersion: currencySetting.version,
        idempotencyKey: ids.uuid(),
      });
    await expect(changeCurrency()).rejects.toThrow('published wallet prizes');

    await database.db.execute(sql`
      CREATE FUNCTION wheel_test_refuse_credit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.reason = 'LUCK_WHEEL_WIN' THEN RAISE EXCEPTION 'test credit interruption'; END IF;
        RETURN NEW;
      END $$`);
    await database.db.execute(sql`
      CREATE TRIGGER wheel_test_refuse_credit BEFORE INSERT ON wallet_entries
      FOR EACH ROW EXECUTE FUNCTION wheel_test_refuse_credit()`);
    const token = ids.uuid();
    const setEnabled = async (enabled: boolean) => {
      const current = await luckyWheelAdmin.read(tenantA, owner);
      return luckyWheelAdmin.update(tenantA, owner, {
        ...settings,
        audience: 'ALL',
        draft: [prize],
        enabled,
        version: current.version,
        idempotencyKey: ids.uuid(),
      });
    };
    try {
      expect(await luckyWheel.spin(tenantA, input, version, token)).toMatchObject({
        outcome: 'AWARD',
        award: { status: 'DELIVERING' },
      });
      await setEnabled(false);
      await expect(changeCurrency()).rejects.toThrow('outstanding wheel wallet prizes');
    } finally {
      await database.db.execute(sql`DROP TRIGGER wheel_test_refuse_credit ON wallet_entries`);
      await database.db.execute(sql`DROP FUNCTION wheel_test_refuse_credit()`);
    }

    expect(await luckyWheel.spin(tenantA, input, version, token)).toMatchObject({
      outcome: 'AWARD',
      award: { status: 'DELIVERED' },
    });
    const [activation, change] = await Promise.allSettled([setEnabled(true), changeCurrency()]);
    if (activation.status === 'fulfilled') {
      expect(change.status).toBe('rejected');
      await setEnabled(false);
      await changeCurrency();
    } else {
      expect(change.status).toBe('fulfilled');
    }
    await expect(setEnabled(true)).rejects.toThrow('Wallet prize currency must match');
    const credits = await database.db.execute(sql`
      SELECT currency, amount::text FROM wallet_entries WHERE reason = 'LUCK_WHEEL_WIN'
    `);
    expect(credits.rows).toEqual([{ currency: 'IRT', amount: '25000' }]);
  });

  it('keeps the previous table when publication fails and lets the owner stop live spins', async () => {
    const version = await publish(config(42), 'ALL', true);
    const { luckyWheelAdmin, luckyWheel, ids } = ctx.container;
    const current = await luckyWheelAdmin.read(tenantA, owner);
    const save = await luckyWheelAdmin.update(tenantA, owner, {
      ...settings,
      audience: 'ALL',
      draft: [{ ...config(60), chanceBps: 9999 }],
      version: current.version,
      idempotencyKey: ids.uuid(),
    });
    await expect(
      luckyWheelAdmin.publish(tenantA, owner, {
        version: save.version,
        idempotencyKey: ids.uuid(),
      }),
    ).rejects.toMatchObject({ code: 'control.invalid_value' });
    expect(await luckyWheelAdmin.read(tenantA, owner)).toMatchObject({
      enabled: false,
      publishedVersion: version,
      published: [{ points: 42, chanceBps: 10000 }],
    });
    expect(await luckyWheel.spin(tenantA, await customer(ordinary), version, ids.uuid())).toEqual({
      outcome: 'DISABLED',
    });
  });
});
