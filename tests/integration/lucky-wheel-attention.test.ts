import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LUCKY_WHEEL_COOLDOWN_MS,
  asId,
  systemJobActor,
  type ActorContext,
  type LuckyWheelPrize,
  type UserId,
} from '@nexa/contracts';
import type { LuckyWheelFulfillment } from '../../apps/api/src/modules/commerce/lucky-wheel/application/lucky-wheel-fulfillment';
import { wheelCallbackData } from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback';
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

/** F-04: a reward that was won and not delivered is somebody's job, once. */
describe('lucky wheel rewards that wait for an operator', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let support: ActorContext;
  let actor: ActorContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'wheel-owner', roleKeys: ['owner'] }),
    );
    support = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'wheel-nobody', roleKeys: [] }),
    );
    actor = systemJobActor(
      'telegram-update:wheel-attention',
      asId<'CorrelationId'>(ctx.container.ids.uuid()),
    );
  });

  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows;
  const key = () => ctx.container.ids.uuid();
  const list = (as = owner, scope = tenantA, query: object = {}) =>
    ctx.container.luckyWheelAttention.list(scope, as, query);
  const retry = (awardId: string, idempotencyKey = key(), as = owner, scope = tenantA) =>
    ctx.container.luckyWheelAttention.retry(scope, as, { awardId, idempotencyKey });
  const resolve = (body: object, as = owner, scope = tenantA) =>
    ctx.container.luckyWheelAttention.resolve(scope, as, {
      idempotencyKey: key(),
      resolution: 'DELIVERED_BY_HAND',
      note: 'دستی انجام شد',
      ...body,
    });
  const alarm = (awardId: string) =>
    rows(sql`
      select resolved_at is not null as closed from operational_events
      where tenant_id = ${tenantA.tenantId}
        and dedupe_key = ${`lucky_wheel.award_needs_attention:${awardId}`}
    `);

  async function publish(prize: LuckyWheelPrize) {
    const service = ctx.container.luckyWheelAdmin;
    const body = {
      audience: 'ALL',
      showPoints: true,
      showPrizePreview: true,
      disabledKinds: [],
      animationMs: 0,
      draft: [prize],
    };
    const before = await service.read(tenantA, owner);
    const saved = await service.update(tenantA, owner, {
      ...body,
      enabled: false,
      version: before.version,
      idempotencyKey: key(),
    });
    const published = await service.publish(tenantA, owner, {
      version: saved.version,
      idempotencyKey: key(),
    });
    await service.update(tenantA, owner, {
      ...body,
      enabled: true,
      version: published.version,
      idempotencyKey: key(),
    });
    return published.publishedVersion as number;
  }

  const wallet = (): LuckyWheelPrize => ({
    id: key(),
    title: 'اعتبار هدیه',
    enabled: true,
    chanceBps: 10_000,
    kind: 'WALLET',
    amountMinor: '25000',
    currency: 'IRT',
  });
  const plan = (quota: number, id = key()): LuckyWheelPrize => ({
    id,
    title: 'پلن هدیه',
    enabled: true,
    chanceBps: 10_000,
    kind: 'MONTHLY_PLAN',
    planId: key(),
    quota,
  });

  async function win(version: number, telegramUserId = '943201') {
    const { customer } = await ctx.container.customers.resolveFromUpdate(tenantA, actor, {
      telegramUserId,
      idempotencyKey: key(),
      botInstanceId,
      intake: 'INTERNAL',
      from: { id: Number(telegramUserId), first_name: 'آزمایش' },
    });
    const turn = { actor, telegramUserId, customerId: customer.id as UserId };
    const result = await ctx.container.luckyWheel.spin(tenantA, turn, version, key());
    if (result.outcome !== 'AWARD') throw new Error(`expected an award, got ${result.outcome}`);
    return result.award;
  }

  const fulfillment = () =>
    (ctx.container.luckyWheel as unknown as { deps: { fulfillment: LuckyWheelFulfillment } }).deps
      .fulfillment;

  /** A wallet reward whose currency stopped matching the store's before it was credited. */
  async function strandedWallet(telegramUserId?: string) {
    const version = await publish(wallet());
    const refuse = vi.spyOn(fulfillment(), 'advance').mockResolvedValue({
      status: 'NEEDS_ATTENTION',
      operationIds: [],
      reason: 'CURRENCY_MISMATCH',
    });
    const award = await win(version, telegramUserId);
    refuse.mockRestore();
    return award;
  }

  it('lists what waits, to those who may see it, and tells an operator once', async () => {
    expect(await list()).toEqual({ items: [], nextCursor: null });
    const award = await strandedWallet();
    expect(award.status).toBe('NEEDS_ATTENTION');
    expect(await alarm(award.id)).toEqual([{ closed: false }]);
    expect((await list()).items).toMatchObject([
      { id: award.id, reason: 'CURRENCY_MISMATCH', outcomeUnknown: false },
    ]);
    await expect(list(support)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(retry(award.id, key(), support)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(resolve({ awardId: award.id }, support)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    // Stopping the wheel stops spins, not what is owed.
    const config = await ctx.container.luckyWheelAdmin.read(tenantA, owner);
    await ctx.container.luckyWheelAdmin.update(tenantA, owner, {
      version: config.version,
      idempotencyKey: key(),
      enabled: false,
      audience: 'ADMINS_ONLY',
      showPoints: true,
      showPrizePreview: true,
      disabledKinds: [],
      draft: [],
    });
    expect((await list()).items).toHaveLength(1);
  });

  it('credits a retried wallet reward exactly once, whatever is repeated or raced', async () => {
    const award = await strandedWallet();
    const same = key();
    const outcomes = await Promise.allSettled([
      retry(award.id, same),
      retry(award.id, same),
      retry(award.id),
      retry(award.id),
      resolve({ awardId: award.id }),
    ]);
    expect(outcomes.some((one) => one.status === 'fulfilled')).toBe(true);
    const credits = await rows(
      sql`select amount::text from wallet_entries where reason = 'LUCK_WHEEL_WIN'`,
    );
    const [stored] = await rows(sql`select status, resolution from lucky_wheel_awards`);
    // The retry or the operator's own word, never both.
    if (stored?.['resolution'] === null) {
      expect(stored['status']).toBe('DELIVERED');
      expect(credits).toEqual([{ amount: '25000' }]);
    } else expect(credits).toEqual([]);
    expect(await alarm(award.id)).toEqual([{ closed: true }]);
    expect(await list()).toEqual({ items: [], nextCursor: null });
    await expect(retry(award.id)).rejects.toMatchObject({ kind: 'CONFLICT' });
  });

  it('answers a repeated retry from its first answer and never from another tenant', async () => {
    const award = await strandedWallet();
    const same = key();
    const accepted = await retry(award.id, same);
    expect(accepted).toEqual({ outcome: 'DELIVERED', reason: null });
    expect(await alarm(award.id)).toEqual([{ closed: true }]);
    expect(await retry(award.id, same)).toEqual(accepted);
    expect(
      await rows(
        sql`select count(*)::int as n from audit_logs where action = 'lucky_wheel.retry' and result = 'SUCCESS'`,
      ),
    ).toEqual([{ n: 1 }]);

    const other = await strandedWallet('943202');
    const foreign = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'other-owner', roleKeys: ['owner'] }),
    );
    expect(await list(foreign, tenantB)).toEqual({ items: [], nextCursor: null });
    await expect(retry(other.id, key(), foreign, tenantB)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    await expect(resolve({ awardId: other.id }, foreign, tenantB)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
  });

  it('leaves a failed retry available under the same key until delivery planning commits', async () => {
    const award = await strandedWallet();
    const same = key();
    const plan = vi.spyOn(fulfillment(), 'advance').mockRejectedValueOnce(new Error('interrupted'));
    try {
      await expect(retry(award.id, same)).rejects.toThrow('interrupted');
      expect((await list()).items.map(({ id }) => id)).toEqual([award.id]);
      expect(await alarm(award.id)).toEqual([{ closed: false }]);
      const accepted = await retry(award.id, same);
      expect(accepted).toEqual({ outcome: 'DELIVERED', reason: null });
      expect(await retry(award.id, same)).toEqual(accepted);
      expect(plan).toHaveBeenCalledTimes(2);
    } finally {
      plan.mockRestore();
    }
  });

  it('does not report a recovery for a normal prize delivery', async () => {
    const award = await win(await publish(wallet()));
    expect(award.status).toBe('DELIVERED');
    expect(await alarm(award.id)).toEqual([]);
    expect(
      await rows(sql`
      select id from operational_events where code = 'lucky_wheel.award_settled'
    `),
    ).toEqual([]);
  });

  it('holds an exhausted quota until the owner raises it, and then only for as many as fit', async () => {
    const snapshot = vi.spyOn(fulfillment(), 'snapshotPlan').mockResolvedValue({
      productId: key(),
      panelId: key(),
      title: 'پلن هدیه',
      durationDays: 30,
      trafficBytes: '1073741824',
      deviceLimit: null,
    });
    const advance = vi
      .spyOn(fulfillment(), 'advance')
      .mockResolvedValue({ status: 'DELIVERING', operationIds: [], reason: null });
    try {
      const id = key();
      const version = await publish(plan(3, id));
      expect((await win(version, '943211')).status).toBe('DELIVERING');
      const second = await win(version, '943212');
      const third = await win(version, '943213');
      // The wheel now pauses before it draws over a quota. These two are as it left them before.
      await ctx.container.database.db.execute(sql`
        update lucky_wheel_awards set status = 'NEEDS_ATTENTION', reason = 'QUOTA_EXHAUSTED'
        where id in (${second.id}, ${third.id})`);
      await publish(plan(1, id));
      expect((await list()).items.map((item) => item.reason)).toEqual([
        'QUOTA_EXHAUSTED',
        'QUOTA_EXHAUSTED',
      ]);
      expect(await retry(second.id)).toEqual({ outcome: 'BLOCKED', reason: 'QUOTA_EXHAUSTED' });
      expect((await list()).items).toHaveLength(2);

      await publish(plan(2, id));
      const both = await Promise.all([retry(second.id), retry(third.id)]);
      expect(both.map((one) => one.outcome).sort()).toEqual(['BLOCKED', 'DELIVERING']);
      expect((await list()).items).toHaveLength(1);
      // The prize that was won is the prize that is delivered; nothing was redrawn.
      expect(
        await rows(sql`select count(*)::int as n from lucky_wheel_awards where prize_id = ${id}`),
      ).toEqual([{ n: 3 }]);
    } finally {
      advance.mockRestore();
      snapshot.mockRestore();
    }
  });

  it('needs the panel looked at before settling an unknown outcome, and pages the queue', async () => {
    const award = await strandedWallet();
    await ctx.container.database.db.execute(
      sql`update lucky_wheel_awards set reason = 'PLAN_OUTCOME_UNKNOWN' where id = ${award.id}`,
    );
    expect((await list()).items[0]?.outcomeUnknown).toBe(true);
    await expect(resolve({ awardId: award.id, resolution: 'CLOSED' })).rejects.toMatchObject({
      kind: 'VALIDATION',
    });
    await expect(resolve({ awardId: award.id, note: ' ' })).rejects.toThrow();
    const second = await strandedWallet('943221');
    const first = await list(owner, tenantA, { limit: 1 });
    expect(first.items.map(({ id }) => id)).toEqual([award.id]);
    expect(
      (await list(owner, tenantA, { limit: 1, cursor: first.nextCursor })).items.map(
        ({ id }) => id,
      ),
    ).toEqual([second.id]);

    expect(await resolve({ awardId: award.id, resolution: 'CLOSED', panelChecked: true })).toEqual({
      outcome: 'RESOLVED',
      reason: null,
    });
    expect(await alarm(award.id)).toEqual([{ closed: true }]);
    expect(
      await rows(sql`select resolution, resolved_by_admin_id as by, resolution_note as note
        from lucky_wheel_awards where id = ${award.id}`),
    ).toEqual([{ resolution: 'CLOSED', by: owner.id, note: 'دستی انجام شد' }]);
    // The delivery lane does not pick a settled award up again, and nothing was given.
    vi.spyOn(ctx.container.clock, 'now').mockReturnValue(
      new Date(Date.now() + LUCKY_WHEEL_COOLDOWN_MS),
    );
    await ctx.container.luckyWheel.settleDue(tenantA, 10);
    vi.restoreAllMocks();
    expect(await rows(sql`select id from wallet_entries`)).toEqual([]);
    const phone = new WheelChat(ctx.container, tenantA, botInstanceId, actor, '943201');
    try {
      await phone.type('/wheel');
      await phone.send(
        wheelCallbackData({ test: false, action: 'AWARD', awardId: award.id }),
        phone.only,
      );
      expect(phone.only.text).toContain('پشتیبانی بسته شد');
      expect(phone.only.text).not.toContain('دستی انجام شد');
    } finally {
      phone.close();
    }
  });
});
