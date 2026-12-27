import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LUCKY_WHEEL_COOLDOWN_MS,
  asId,
  systemJobActor,
  type ActorContext,
  type LuckyWheelPrize,
} from '@nexa/contracts';
import { WheelReveals } from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-screen';
import {
  parseWheelCallback,
  wheelCallbackData,
} from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback';
import type { WheelServiceOption } from '../../apps/api/src/modules/commerce/lucky-wheel/application/ports';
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
const customerId = '943101';
const otherCustomerId = '943102';
const adminId = '943103';
const SPIN_MS = 1_000;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const GIB = 1024n ** 3n;

/** What a customer and a testing administrator see. Every message is one the chat really holds. */
describe('the lucky wheel in Telegram', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let actor: ActorContext;
  const chats: WheelChat[] = [];

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'wheel-owner',
        telegramUserId: adminId,
        roleKeys: ['owner'],
      }),
    );
    actor = systemJobActor(
      'telegram-update:wheel-screens',
      asId<'CorrelationId'>(ctx.container.ids.uuid()),
    );
  });
  afterEach(() => {
    versions.clear();
    for (const chat of chats.splice(0)) chat.close();
    vi.restoreAllMocks();
  });

  function chat(telegramUserId = customerId): WheelChat {
    const opened = new WheelChat(ctx.container, tenantA, botInstanceId, actor, telegramUserId);
    chats.push(opened);
    return opened;
  }

  function prize(patch: Partial<LuckyWheelPrize> & { kind: LuckyWheelPrize['kind'] }) {
    return {
      id: ctx.container.ids.uuid(),
      title: 'جایزهٔ آزمایشی',
      enabled: true,
      chanceBps: 10_000,
      ...patch,
    } as LuckyWheelPrize;
  }
  const points = (patch = {}) =>
    prize({ kind: 'POINTS', points: 50, title: '۵۰ امتیاز', ...patch });
  const none = (patch = {}) => prize({ kind: 'NONE', title: 'این بار نشد', ...patch });
  const days = (patch = {}) => prize({ kind: 'TIME', days: 3, title: 'سه روز هدیه', ...patch });

  async function publish(
    draft: LuckyWheelPrize[],
    controls: Partial<{ showPrizePreview: boolean; animationMs: number; enabled: boolean }> = {},
  ) {
    const service = ctx.container.luckyWheelAdmin;
    const body = {
      audience: 'ALL',
      showPoints: true,
      showPrizePreview: true,
      disabledKinds: [],
      animationMs: SPIN_MS,
      draft,
      ...controls,
    };
    const key = () => ctx.container.ids.uuid();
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
      enabled: controls.enabled ?? true,
      version: published.version,
      idempotencyKey: key(),
    });
  }

  const versions = new Map<string, { version: number; revision: number }>();
  async function override(key: string, body: string) {
    const result = await ctx.container.templatesService.set(tenantA, owner, {
      key,
      body,
      locale: 'fa',
      expectedVersion: versions.get(key)?.version ?? null,
      expectedRevision: versions.get(key)?.revision ?? null,
      idempotencyKey: ctx.container.ids.uuid(),
    });
    versions.set(key, { version: result.template.version ?? 0, revision: result.revision });
  }

  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows;
  const awards = () =>
    rows(sql`select status, prize->>'kind' as kind from lucky_wheel_awards order by created_at`);
  const settled = async (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 25 });

  it('spins, turns for the configured time and reveals the stored result, in one message', async () => {
    await publish([points()]);
    const phone = chat();
    await phone.type('/wheel');
    expect(phone.only).toMatchObject({ key: 'bot.wheel.menu', media: null });
    expect(phone.only.text).toContain('۵۰ امتیاز · ۱۰۰٫۰۰٪');
    // The amount is already the title: it is not repeated beside it.
    expect(phone.only.text.match(/۵۰|50/gu)).toHaveLength(1);
    const { id } = phone.only;

    const turn = await phone.tap('wheel.spin');
    expect(turn).toMatchObject({ replyKey: 'bot.wheel.spinning', sent: 'DELIVERED' });
    expect(phone.only).toMatchObject({ id, media: expect.stringContaining('wheel.mp4') });
    // Already decided and already paid while the wheel turns.
    expect(await awards()).toEqual([{ status: 'DELIVERED', kind: 'POINTS' }]);
    expect(await rows(sql`select points::text from lucky_wheel_points`)).toEqual([
      { points: '50' },
    ]);
    // Neither the words nor the picture of the turning wheel name a result.
    expect(phone.only.text).not.toContain('امتیاز');

    await settled(() => expect(phone.only.key).toBe('bot.wheel.result'));
    // The turning wheel is gone: a still one is under the result, in the same message.
    expect(phone.only).toMatchObject({ id, media: expect.stringContaining('wheel.jpg') });
    expect(phone.only.text).toContain('امتیاز جایزه به امتیاز باشگاه شما اضافه شد');
    expect(phone.only.text).not.toMatch(/DELIVERED|undefined|\{|\}/u);

    // Every later screen is that same message.
    for (const key of ['wheel.back', 'wheel.odds'] as const) {
      await phone.tap(key);
      expect(phone.only.id).toBe(id);
    }
    expect(phone.calls.filter((method) => method === 'send')).toHaveLength(1);
  });

  it('shows the result at once when asked, and never again by itself', async () => {
    await publish([none()]);
    const phone = chat();
    await phone.type('/wheel');
    await phone.tap('wheel.spin');
    await phone.tap('wheel.show_result');
    expect(phone.only.key).toBe('bot.wheel.result');
    await phone.tap('wheel.back');
    await new Promise((resolve) => setTimeout(resolve, SPIN_MS + 300));
    expect(phone.only.key).toBe('bot.wheel.menu');
    expect(phone.only.text).toContain('تا نوبت بعدی');
  });

  it('spends one spin however often, and however late, the button is tapped', async () => {
    await publish([points()]);
    const phone = chat();
    await phone.type('/wheel');
    const before = structuredClone(phone.only);
    const data = phone.data('wheel.spin');
    await Promise.all([
      phone.send(data, before),
      phone.send(data, before),
      phone.send(data, before),
    ]);
    await settled(() => expect(phone.only.key).toBe('bot.wheel.result'));
    // A redelivery a day later, with the next turn already open, still answers the first spin.
    const clock = vi.spyOn(ctx.container.clock, 'now');
    clock.mockReturnValue(new Date(Date.now() + LUCKY_WHEEL_COOLDOWN_MS + 60_000));
    await phone.send(data, before);
    expect(phone.only.key).toBe('bot.wheel.result');
    expect(await awards()).toHaveLength(1);
    expect(await rows(sql`select points::text from lucky_wheel_points`)).toHaveLength(1);
  });

  it('keeps the result when the process dies mid-spin: the button and the list both have it', async () => {
    await publish([points()]);
    const phone = chat();
    await phone.type('/wheel');
    await phone.tap('wheel.spin');
    expect(phone.only.key).toBe('bot.wheel.spinning');
    // The restart: every timer and every remembered file is gone.
    const runtime = ctx.container.botRuntime as unknown as { wheelReveals: WheelReveals };
    runtime.wheelReveals.cancel(`${botInstanceId}:${customerId}:${String(phone.only.id)}`);
    runtime.wheelReveals = new WheelReveals();
    await new Promise((resolve) => setTimeout(resolve, SPIN_MS + 300));
    expect(phone.only.key).toBe('bot.wheel.spinning');
    await phone.tap('wheel.show_result');
    expect(phone.only.text).toContain('۵۰ امتیاز');
    expect(await awards()).toHaveLength(1);
  });

  it('gives the same result with the animation off, refused, rate limited or unanswered', async () => {
    const phone = chat();
    const spin = async () => {
      phone.messages.clear();
      await ctx.container.database.db.execute(sql`truncate lucky_wheel_awards cascade`);
      await phone.type('/wheel');
      return phone.tap('wheel.spin');
    };
    await publish([points()], { animationMs: 0 });
    expect(await spin()).toMatchObject({ replyKey: 'bot.wheel.result' });
    expect(phone.only).toMatchObject({ key: 'bot.wheel.result', media: null });

    await publish([points()]);
    // Telegram refuses the picture by id and by bytes: the words still arrive, then the result.
    phone.fail('editMedia', { outcome: 'REFUSED' });
    expect(await spin()).toMatchObject({ sent: 'DELIVERED' });
    await settled(() => expect(phone.only.key).toBe('bot.wheel.result'));

    phone.fail('editMedia', { outcome: 'UNKNOWN' });
    expect(await spin()).toMatchObject({ replyKey: 'bot.wheel.result' });
    expect(phone.only.key).toBe('bot.wheel.result');

    phone.fail('editMedia', { outcome: 'RATE_LIMITED', retryAfterMs: 5_000 });
    expect(await spin()).toMatchObject({ sent: 'RATE_LIMITED' });
    // The prize is there; the same button now shows it instead of spinning again.
    await phone.tap('wheel.spin');
    expect(phone.only.key).toBe('bot.wheel.result');
    expect(await awards()).toHaveLength(1);
  });

  it('draws the same prize for the same ticket whether or not it is animated', async () => {
    const table = [points({ chanceBps: 2_500 }), none({ chanceBps: 7_500 })];
    const service = ctx.container.luckyWheel as unknown as {
      deps: { drawTicket: (max: number) => number };
    };
    const tickets = [0, 2_499, 2_500, 9_999];
    const seen: string[][] = [];
    for (const animationMs of [0, 1_000]) {
      await publish(table, { animationMs });
      await ctx.container.database.db.execute(sql`truncate lucky_wheel_awards cascade`);
      const draw = vi.spyOn(service.deps, 'drawTicket');
      for (const ticket of tickets) {
        draw.mockImplementationOnce((max) => {
          expect(max).toBe(10_000);
          return ticket;
        });
        const phone = chat(adminId);
        await phone.type('/wheel_test');
        for (const { id, key } of phone.messages.values())
          if (key === 'bot.wheel.test_mode') phone.messages.delete(id);
        await phone.tap('wheel.spin');
        if (animationMs > 0) await phone.tap('wheel.show_result');
        phone.close();
      }
      draw.mockRestore();
      seen.push(
        (
          await rows(
            sql`select prize->>'kind' as kind from lucky_wheel_test_awards order by created_at, id`,
          )
        ).map((row) => String(row['kind'])),
      );
      await ctx.container.database.db.execute(sql`truncate lucky_wheel_test_awards cascade`);
    }
    expect(seen[0]?.sort()).toEqual(['NONE', 'NONE', 'POINTS', 'POINTS']);
    expect(seen[1]?.sort()).toEqual(seen[0]);
  });

  it('pages complete odds of the published table and says what a used-up quota means', async () => {
    const table = Array.from({ length: 30 }, (_, index) =>
      points({ title: `جایزهٔ شمارهٔ ${String(index + 1)}`, chanceBps: index === 0 ? 7_100 : 100 }),
    );
    await publish(table);
    const phone = chat();
    await phone.type('/wheel');
    // Too many to show whole on the wheel page, so no spin is offered before they were seen.
    expect(phone.has('wheel.spin')).toBe(false);
    await phone.tap('wheel.odds');
    let all = phone.only.text;
    expect(all).toContain('صفحهٔ');
    expect(phone.has('wheel.spin')).toBe(true);
    let pages = 1;
    while (phone.has('wheel.next')) {
      await phone.tap('wheel.next');
      expect(phone.only.text.length).toBeLessThanOrEqual(1024);
      all += phone.only.text;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    for (const { title } of table) expect(all).toContain(title);
    expect(all.match(/ ۱٫۰۰٪/gu)).toHaveLength(29);
    expect(all.match(/۷۱٫۰۰٪/gu)).toHaveLength(1);
    expect(all).not.toContain('ظرفیت');

    // The table changes under an open odds page: its old spin button is refused, not substituted.
    const stale = structuredClone(phone.only);
    await publish([none()]);
    await phone.send(phone.data('wheel.spin', 0, stale), stale);
    expect(phone.only.key).toBe('bot.wheel.table_changed');
    expect(await awards()).toHaveLength(0);
  });

  it('keeps no list of earlier prizes, and old buttons that opened one open the wheel', async () => {
    await publish([points()], { animationMs: 0 });
    const phone = chat();
    await phone.type('/wheel');
    await phone.tap('wheel.spin');
    expect(phone.only.buttons.map(({ inline }) => inline)).toEqual(['wheel.back']);
    await phone.tap('wheel.back');
    expect(phone.only.buttons.map(({ inline }) => inline)).toEqual(['wheel.odds']);
    for (const old of ['wl:h:0', 'wl:n:0']) {
      await phone.send(old, phone.only);
      expect(phone.only.key).toBe('bot.wheel.menu');
    }
    // The record itself stays.
    expect(await awards()).toEqual([{ status: 'DELIVERED', kind: 'POINTS' }]);
  });

  function services(count: number): WheelServiceOption[] {
    return Array.from({ length: count }, (_, index) => {
      const id = ctx.container.ids.uuid();
      const title = `user${String(index + 1)}`;
      const expiresAt = new Date(Date.now() + (index + 1) * 86_400_000 - 60_000);
      return {
        id,
        title,
        expiresAt,
        trafficLeftBytes: index === 0 ? null : 5n * GIB,
        listed: {
          id,
          providerUsername: title,
          state: 'ACTIVE' as const,
          expiresAt,
          trafficLimitBytes: index === 0 ? 0n : 5n * GIB,
          trafficUsedBytes: 0n,
          usageSyncedAt: new Date(),
          customerNote: null,
        },
      };
    });
  }

  it('asks for a service, confirms it, and says it was added only once it was', async () => {
    await publish([days()], { animationMs: 0 });
    const { fulfillment } = (
      ctx.container.luckyWheel as unknown as {
        deps: {
          fulfillment: {
            eligibleServices(): Promise<readonly WheelServiceOption[]>;
            ownService(): Promise<WheelServiceOption | null>;
            serviceRefusal(): Promise<string | null>;
            advance(): Promise<unknown>;
            deliveryPhase(): Promise<string>;
          };
        };
      }
    ).deps;
    const eligible = vi.spyOn(fulfillment, 'eligibleServices').mockResolvedValue([]);
    const phone = chat();
    await phone.type('/wheel');
    await phone.tap('wheel.spin');
    expect(phone.only.text).toContain('فعلاً سرویس سازگاری');
    const inline = () => phone.only.buttons.map((button) => button.inline);
    expect(inline()).toEqual(['wheel.choose', 'wheel.back']);

    // Closed and opened again later: the unclaimed reward is where the wheel leads.
    const own = services(10);
    eligible.mockResolvedValue(own);
    phone.messages.clear();
    await phone.type('/wheel');
    expect(phone.only.key).toBe('bot.wheel.result');
    expect(phone.only.text).toContain('برای دریافت 3 روز، اشتراک خود را انتخاب کنید');
    expect(phone.only.text).toContain('این جایزه از دست می‌رود');
    // Only what is needed, and nothing that puts it off.
    expect(inline()).toEqual(['wheel.choose', 'wheel.back']);

    await phone.tap('wheel.choose');
    expect(phone.only.text).toContain(
      'یکی از سرویس‌های خود را انتخاب کنید تا 3 روز به آن اضافه شود',
    );
    // The rows of «سرویس‌های من»: the real username of each.
    const names = phone.only.buttons
      .filter((button) => button.inline === 'services.item')
      .map((button) => ('label' in button && 'values' in button.label ? button.label.values : {}));
    expect(names).toHaveLength(8);
    expect(names[0]).toMatchObject({ username: 'user1' });
    await phone.tap('wheel.next');
    await phone.tap('services.item', 1);
    expect(phone.only.key).toBe('bot.wheel.confirm_service');
    expect(phone.only.text).toContain('user10 · 10 روز مانده · 5 گیگابایت مانده');
    expect(inline()).toEqual(['wheel.confirm', 'wheel.other_service']);
    expect(await awards()).toEqual([{ status: 'AWAITING_SERVICE', kind: 'TIME' }]);

    // It stopped being eligible between the question and the answer.
    vi.spyOn(fulfillment, 'serviceRefusal').mockResolvedValue('PANEL_DISABLED');
    await phone.tap('wheel.confirm');
    expect(phone.only.text).toContain('قابل انتخاب نیست');
    expect(await awards()).toEqual([{ status: 'AWAITING_SERVICE', kind: 'TIME' }]);
  });

  it('warns before an unclaimed reward is lost, and gives it up only when told to', async () => {
    await publish([days()], { animationMs: 0 });
    const phone = chat();
    await phone.type('/wheel');
    const spin = phone.data('wheel.spin');
    await phone.tap('wheel.spin');
    const waiting = [{ status: 'AWAITING_SERVICE', kind: 'TIME' }];

    // Returning asks first; so does every older way of leaving. None of them costs anything yet.
    await phone.tap('wheel.back');
    expect(phone.only.key).toBe('bot.wheel.leave_warning');
    expect(phone.only.text).toContain('3 روز را از دست می‌دهید');
    expect(phone.only.buttons.map(({ inline }) => inline)).toEqual([
      'wheel.choose',
      'wheel.forfeit',
    ]);
    const forfeit = phone.data('wheel.forfeit');
    const warning = structuredClone(phone.only);
    await phone.tap('wheel.choose');
    await phone.send('wl:h:0', phone.only);
    expect(phone.only.key).toBe('bot.wheel.result');
    expect(await awards()).toEqual(waiting);

    // The next turn cannot be spun over it, even once the day has passed.
    const clock = vi.spyOn(ctx.container.clock, 'now');
    clock.mockReturnValue(new Date(Date.now() + LUCKY_WHEEL_COOLDOWN_MS + 60_000));
    const { version, token } = parseWheelCallback(spin) as { version: number; token: string };
    expect(token).toBeDefined();
    const another = { test: false, action: 'SPIN', version, token: ctx.container.ids.uuid() };
    await phone.send(wheelCallbackData(another as never), phone.only);
    expect(phone.only.buttons.map(({ inline }) => inline)).toEqual(['wheel.choose', 'wheel.back']);
    expect(await awards()).toEqual(waiting);
    clock.mockRestore();

    await phone.send(forfeit, warning);
    expect(phone.only.key).toBe('bot.wheel.menu');
    expect(phone.only.text).toContain('تا نوبت بعدی');
    await phone.send(forfeit, warning);
    expect(phone.only.key).toBe('bot.wheel.menu');
    expect(await awards()).toEqual([{ status: 'FORFEITED', kind: 'TIME' }]);
    expect(
      await rows(sql`select result from audit_logs where action = 'lucky_wheel.forfeit'`),
    ).toEqual([{ result: 'SUCCESS' }]);

    // The old message still offers it. Choosing now changes nothing and says why.
    await phone.send(
      wheelCallbackData({ test: false, action: 'CHOOSE', awardId: await onlyAward(), page: 0 }),
      phone.only,
    );
    expect(phone.only.text).toContain('صرف‌نظر شده است');
  });

  const onlyAward = async () =>
    String((await rows(sql`select id from lucky_wheel_awards`))[0]?.['id']);

  it('tells queued, running and unanswered deliveries apart, and never calls one delivered', async () => {
    await publish([points()], { animationMs: 0 });
    const phone = chat();
    await phone.type('/wheel');
    await phone.tap('wheel.spin');
    const { fulfillment } = (
      ctx.container.luckyWheel as unknown as {
        deps: { fulfillment: { deliveryPhase(): Promise<string> } };
      }
    ).deps;
    await ctx.container.database.db.execute(
      sql`update lucky_wheel_awards set status = 'DELIVERING'`,
    );
    const phase = vi.spyOn(fulfillment, 'deliveryPhase');
    const texts: string[] = [];
    for (const value of ['QUEUED', 'WORKING', 'UNCERTAIN']) {
      phase.mockResolvedValue(value);
      await phone.send(
        wheelCallbackData({ test: false, action: 'AWARD', awardId: await onlyAward() }),
        phone.only,
      );
      // The way to look again is on the screen itself.
      expect(phone.has('wheel.show_result')).toBe(true);
      texts.push(phone.only.text);
      expect(phone.only.text).not.toContain('تحویل شد');
    }
    expect(new Set(texts).size).toBe(3);
    expect(texts[2]).toContain('محفوظ است');
    await ctx.container.database.db.execute(
      sql`update lucky_wheel_awards set status = 'NEEDS_ATTENTION', reason = 'PLAN_OUTCOME_UNKNOWN'`,
    );
    await phone.tap('wheel.show_result');
    expect(phone.only.text).toContain('پشتیبانی');
    expect(phone.only.text).not.toContain('PLAN_OUTCOME_UNKNOWN');
  });

  it('refuses another customer’s award, another tenant’s, and a tap on a stopped wheel', async () => {
    await publish([days()], { animationMs: 0 });
    const winner = chat();
    await winner.type('/wheel');
    await winner.tap('wheel.spin');
    await winner.tap('wheel.back');
    const taps = [winner.data('wheel.choose'), winner.data('wheel.forfeit')];
    winner.close();

    const stranger = chat(otherCustomerId);
    await stranger.type('/wheel');
    const wheel = stranger.only;
    for (const tap of taps) await stranger.send(tap, wheel);
    // The refusal is its own message: the stranger's own wheel is left as it was.
    expect([...stranger.messages.values()].map((message) => message.key)).toEqual([
      'bot.wheel.menu',
      'error.permission_denied',
      'error.permission_denied',
    ]);
    expect(await awards()).toEqual([{ status: 'AWAITING_SERVICE', kind: 'TIME' }]);
    stranger.close();

    const [award] = await rows(sql`select id from lucky_wheel_awards`);
    const service = ctx.container.luckyWheel;
    const [customer] = await rows(
      sql`select id from customers where telegram_user_id = ${customerId}`,
    );
    expect(
      await service.liveAward(
        tenantB,
        { actor, telegramUserId: customerId, customerId: asId<'UserId'>(String(customer?.['id'])) },
        String(award?.['id']),
      ),
    ).toBeNull();
    // `/wheel_test` callbacks from somebody who is not an administrator of this tenant.
    const again = chat(otherCustomerId);
    await again.type('/wheel_test');
    expect(again.only.key).toBe('error.permission_denied');
  });

  it('leaves a message that is not the wheel’s alone, and replaces one it cannot edit', async () => {
    await publish([points()], { animationMs: 0 });
    const phone = chat();
    await phone.type('/wheel');
    const wheel = phone.only;
    // A notice with a wheel button and one of its own: the wheel opens under it.
    const notice = {
      ...wheel,
      id: 9_001,
      key: 'notice',
      buttons: [
        ...wheel.buttons,
        { label: { kind: 'TEXT' as const, text: 'x' }, data: 'menu:other' },
      ],
    };
    phone.messages.clear();
    phone.messages.set(notice.id, notice as never);
    await phone.send(
      wheelCallbackData({ test: false, action: 'MENU', odds: true }),
      notice as never,
    );
    expect(phone.messages.get(9_001)?.key).toBe('notice');
    expect(phone.messages.size).toBe(2);

    // The wheel's own message is gone from Telegram: one new copy, no error.
    phone.messages.clear();
    await phone.send(wheelCallbackData({ test: false, action: 'MENU', odds: true }), wheel);
    expect(phone.only.key).toBe('bot.wheel.odds');

    // It can no longer be edited, but can be removed: replaced, not duplicated.
    phone.messages.clear();
    await phone.type('/wheel');
    const old = phone.only.id;
    phone.fail('edit', { outcome: 'REFUSED', reason: 'NOT_EDITABLE' });
    await phone.tap('wheel.odds');
    expect(phone.only.id).not.toBe(old);
  });

  it('uses the tenant’s pictures and words, and falls back slot by slot', async () => {
    await publish([points()]);
    const upload = (purpose: 'WHEEL_HOME' | 'WHEEL_WIN' | 'WHEEL_WIN_POINTS') =>
      ctx.container.tenantMedia.upload(tenantA, owner, purpose, {
        mimeType: 'image/png',
        contentBase64: PNG.toString('base64'),
        idempotencyKey: ctx.container.ids.uuid(),
      });
    await upload('WHEEL_HOME');
    const phone = chat();
    await phone.type('/wheel');
    expect(phone.only).toMatchObject({
      key: 'bot.wheel.menu',
      media: expect.stringContaining('wheel.png'),
    });
    await phone.tap('wheel.spin');
    expect(phone.only.media).toContain('wheel.mp4');
    await settled(() => expect(phone.only.key).toBe('bot.wheel.result'));
    expect(phone.only.media).toContain('wheel.jpg');
    await upload('WHEEL_WIN');
    await phone.send(
      wheelCallbackData({ test: false, action: 'AWARD', awardId: await onlyAward() }),
      phone.only,
    );
    // The bytes are the ones the home page already sent, so Telegram is told their id.
    expect(phone.only.media).toBe('held:wheel.png');

    // An override written for the release before this one, without any of the new variables.
    await override('bot.wheel.delivered', 'به دستتان رسید.');
    await override('bot.wheel.result', '{title} | {details} | {status}');
    await phone.send(
      wheelCallbackData({ test: false, action: 'AWARD', awardId: await onlyAward() }),
      phone.only,
    );
    expect(phone.only.text).toBe('۵۰ امتیاز |  | به دستتان رسید.');
  });

  it('keeps an over-long caption whole by leaving the picture behind', async () => {
    await publish([points()], { animationMs: 0 });
    await ctx.container.tenantMedia.upload(tenantA, owner, 'WHEEL_HOME', {
      mimeType: 'image/png',
      contentBase64: PNG.toString('base64'),
      idempotencyKey: ctx.container.ids.uuid(),
    });
    const phone = chat();
    await phone.type('/wheel');
    const withPicture = phone.only;
    expect(withPicture.media).not.toBeNull();
    await phone.tap('wheel.odds');
    const long = 'قانون '.repeat(200);
    await override('bot.wheel.menu', `${long}\n{status}`);
    await phone.tap('wheel.back');
    expect(phone.only).toMatchObject({ key: 'bot.wheel.menu', media: null });
    expect(phone.only.id).not.toBe(withPicture.id);
    expect(phone.only.text.length).toBeGreaterThan(1024);
    expect(phone.only.text).toContain('اکنون می‌توانید بچرخانید.');

    // A broken picture on a new screen: the words arrive without it.
    await override('bot.wheel.menu', '{status}');
    phone.messages.clear();
    phone.fail('sendFile', { outcome: 'REFUSED' }, { outcome: 'REFUSED' });
    await phone.type('/wheel');
    expect(phone.only).toMatchObject({ key: 'bot.wheel.menu', media: null });
  });

  it('gives a testing administrator the customer’s own screens, without touching anything real', async () => {
    await publish([days()], { enabled: false });
    const phone = chat(adminId);
    await phone.type('/wheel_test');
    // Which mode this is stands in a message of its own, outside the customer's presentation.
    expect([...phone.messages.values()].map(({ key }) => key)).toEqual([
      'bot.wheel.test_mode',
      'bot.wheel.menu',
    ]);
    const [notice] = [...phone.messages.values()];
    expect(notice?.text).toContain('هیچ مبلغ، حجم، زمان یا سرویسی واقعاً اضافه نمی‌شود');
    phone.messages.delete(notice?.id ?? 0);
    const { id } = phone.only;
    await phone.tap('wheel.spin');
    expect(phone.only.key).toBe('bot.wheel.spinning');
    await settled(() => expect(phone.only.key).toBe('bot.wheel.result'));
    // No customer account of their own: what such a customer would read, and no invented service.
    expect(phone.only.text).toContain('فعلاً سرویس سازگاری');
    await phone.tap('wheel.choose');
    expect(phone.has('services.item')).toBe(false);
    // The web's fixture id is not a service anybody can pick here.
    const [award] = await rows(sql`select id from lucky_wheel_test_awards`);
    await phone.send(
      wheelCallbackData({
        test: true,
        action: 'SELECT',
        awardId: String(award?.['id']),
        serviceId: '00000000-0000-4000-8000-000000000001',
      }),
      phone.only,
    );
    expect(phone.only.text).not.toContain('اضافه شد');

    // The same warning, the same end; and no day to wait for the next test.
    await phone.tap('wheel.back');
    expect(phone.only.key).toBe('bot.wheel.leave_warning');
    await phone.tap('wheel.forfeit');
    expect(phone.only.key).toBe('bot.wheel.menu');
    expect(phone.only.id).toBe(id);
    expect(phone.messages.size).toBe(1);
    await phone.tap('wheel.spin');
    await phone.tap('wheel.show_result');
    expect(
      await rows(sql`select status from lucky_wheel_test_awards order by created_at, id`),
    ).toEqual([{ status: 'FORFEITED' }, { status: 'AWAITING_SERVICE' }]);
    expect(
      await rows(sql`
        select (select count(*)::int from lucky_wheel_awards) as awards,
          (select count(*)::int from lucky_wheel_points) as points,
          (select count(*)::int from wallet_entries where reason = 'LUCK_WHEEL_WIN') as wallet,
          (select count(*)::int from orders where purpose = 'WHEEL_PRIZE') as orders,
          (select count(*)::int from provisioning_operations) as operations,
          (select count(*)::int from customers where telegram_user_id = ${adminId}) as customers,
          (select count(*)::int from lucky_wheel_test_effects) as effects
      `),
    ).toEqual([
      { awards: 0, points: 0, wallet: 0, orders: 0, operations: 0, customers: 0, effects: 0 },
    ]);

    // The administrator is demoted while the test is open.
    await ctx.container.database.db.execute(
      sql`update admins set telegram_user_id = null where telegram_user_id = ${adminId}`,
    );
    await phone.tap('wheel.choose');
    expect([...phone.messages.values()].at(-1)?.key).toBe('error.permission_denied');
  });
});
