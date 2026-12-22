import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOGUE_FA } from '@nexa/i18n';
import {
  RESELLER_WEB_CALLBACK,
  RESELLER_WEB_LINKS_PER_HOUR,
  money,
  type UserId,
} from '@nexa/contracts';
import { tenantA, tenantB } from './harness';
import {
  BOT_A,
  TG,
  customerNamed,
  keyboardOf,
  lastKeyboard,
  lastText,
  receiptFixture,
  rows,
  say,
  systemActor,
  type Button,
  type ReceiptFixture,
} from './receipt-review-fixture';

/** The one menu button about reselling, for each person who can press it. */
const LABEL = CATALOGUE_FA['bot.menu.reseller_request'];
const PANEL_LABEL = CATALOGUE_FA['bot.menu.reseller_panel'];
const ORIGIN = 'https://panel.example';

describe('the reseller section of the bot', () => {
  let f: ReceiptFixture;
  let n = 0;
  const key = () => `rpe-${String((n += 1))}-${String(Date.now())}`;
  const c = () => f.ctx.container;

  beforeAll(async () => {
    f = await receiptFixture();
  }, 120_000);
  afterAll(async () => f?.close());
  beforeEach(async () => {
    await f.reset();
    await flag('reseller_requests', true);
    await flag('reseller_web_panel', true);
    const access = c().resellerWeb.access as unknown as {
      deps: { webOrigin(): Promise<string | null> };
    };
    vi.spyOn(access.deps, 'webOrigin').mockResolvedValue(ORIGIN);
  });

  async function flag(name: 'reseller_requests' | 'reseller_web_panel', enabled: boolean) {
    const current = await c().featureFlagResolver.resolve(tenantA, name);
    if (current.enabled === enabled) return;
    await c().featureFlags.set(tenantA, f.owner, {
      key: name,
      enabled,
      expectedVersion: current.version,
      idempotencyKey: key(),
      reason: 'reseller entry test',
    });
  }

  async function register(customerId: UserId = f.customer) {
    const tier = await c().resellersAdmin.createTier(tenantA, f.owner, {
      idempotencyKey: key(),
      write: {
        name: `Gold ${key()}`,
        pricingMode: 'LIST_PRICE',
        discountPercentage: null,
        creditLimit: money(0n, 'IRT'),
      },
    });
    const write = {
      tierId: tier.id,
      pricingMode: 'TIER' as const,
      discountPercentage: null,
      creditLimit: null,
    };
    await c().resellersAdmin.register(tenantA, f.owner, {
      idempotencyKey: key(),
      customerId,
      write,
    });
    return (status: 'ACTIVE' | 'SUSPENDED') =>
      c().resellersAdmin.update(tenantA, f.owner, {
        idempotencyKey: key(),
        customerId,
        reason: 'آزمون وضعیت',
        write: { ...write, status },
      });
  }

  const links = async () =>
    Number(
      (await rows<{ n: string }>(f, sql`select count(*) as n from reseller_web_login_tokens`))[0]
        ?.n,
    );
  const has = (buttons: readonly Button[], data: string) =>
    buttons.some((button) => button.callback_data === data);

  let update = 5_500_000;
  /** A tap on a message whose keyboard Telegram sends back with it. */
  const tapOn = (data: string, keyboard: readonly Button[], id = 77) => {
    f.sent = [];
    return c().botRuntime.handle(tenantA, systemActor('bot'), {
      idempotencyKey: key(),
      botInstanceId: BOT_A,
      telegramUserId: TG.customer,
      from: { id: Number(TG.customer), first_name: 'کاربر' },
      update: {
        update_id: (update += 1),
        callback_query: {
          id: key(),
          from: { id: Number(TG.customer), is_bot: false, first_name: 'کاربر' },
          data,
          message: {
            message_id: id,
            date: 1,
            chat: { id: Number(TG.customer), type: 'private' },
            text: 'x',
            reply_markup: { inline_keyboard: keyboard.map((button) => [button]) },
          },
        },
      },
    });
  };

  it('welcomes an active reseller with a login, and creates no link until it is asked for', async () => {
    await register();
    for (const label of [LABEL, PANEL_LABEL]) {
      expect((await say(f, label, TG.customer)).replyKey).toBe('bot.reseller_web.home');
    }
    expect(lastText(f)).toContain('خوش آمدید');
    expect(lastText(f)).not.toContain('هم‌اکنون نماینده هستید');
    expect(has(lastKeyboard(f), RESELLER_WEB_CALLBACK)).toBe(true);
    expect(JSON.stringify(f.sent)).not.toContain(ORIGIN);
    expect(await links()).toBe(0);
    expect(await rows(f, sql`select id from reseller_requests`)).toEqual([]);

    // The tap turns the same message into the link.
    const home = lastKeyboard(f);
    expect((await tapOn(RESELLER_WEB_CALLBACK, home)).replyKey).toBe('bot.reseller_web.link');
    const edited = f.sent.filter(({ method }) => method === 'editMessageText');
    expect(edited).toHaveLength(1);
    expect(f.sent.some(({ method }) => method === 'sendMessage')).toBe(false);
    expect(edited[0]?.body['message_id']).toBe(77);
    expect(String(edited[0]?.body['text'])).toContain('10 دقیقه');
    const link = keyboardOf(edited[0]?.body ?? {});
    const url = link.find((button) => (button as { url?: string }).url !== undefined) as {
      url?: string;
    };
    expect(url.url?.startsWith(ORIGIN)).toBe(true);
    expect(await links()).toBe(1);

    // A fresh one replaces it, in the same message again.
    await tapOn(RESELLER_WEB_CALLBACK, link);
    expect(f.sent.filter(({ method }) => method === 'editMessageText')).toHaveLength(1);
    expect(await links()).toBe(2);
    expect(JSON.stringify(f.sent)).not.toContain(url.url);

    // The link's secret is in the message and nowhere else.
    const secret = url.url?.split(/[/#?=]/u).at(-1) ?? '';
    expect(secret.length).toBeGreaterThan(20);
    const kept = await rows(
      f,
      sql`select (select coalesce(json_agg(a), '[]') from audit_logs a)::text
        || (select coalesce(json_agg(e), '[]') from operational_events e)::text
        || (select coalesce(json_agg(l), '[]') from reseller_web_login_tokens l)::text as everything`,
    );
    expect(JSON.stringify(kept)).not.toContain(secret);
  });

  it('leaves another message that carries the login button as it is', async () => {
    await register();
    await tapOn(RESELLER_WEB_CALLBACK, [
      { text: 'شارژ', callback_data: 'wt:' },
      { text: 'پنل', callback_data: RESELLER_WEB_CALLBACK },
    ] as Button[]);
    expect(f.sent.some(({ method }) => method === 'editMessageText')).toBe(false);
    expect(f.sent.filter(({ method }) => method === 'sendMessage')).toHaveLength(1);
  });

  it('offers the application to an ordinary customer, and its status while it waits', async () => {
    const intro = await say(f, LABEL, TG.customer);
    expect(intro.replyKey).toBe('bot.reseller_request.intro');
    expect(has(lastKeyboard(f), RESELLER_WEB_CALLBACK)).toBe(false);
    await c().database.db.execute(sql`
      insert into reseller_requests (id, tenant_id, customer_id, bot_instance_id, status, answers,
        opening_key, created_at, updated_at)
      values (${c().ids.uuid()}, ${tenantA.tenantId}, ${f.customer}, ${BOT_A}, 'PENDING',
        ${JSON.stringify([{ question: 'نام', answer: 'فروشگاه' }])}::jsonb, ${key()}, now(), now())`);
    expect((await say(f, LABEL, TG.customer)).replyKey).toBe('bot.reseller_request.status_pending');
    expect(has(lastKeyboard(f), RESELLER_WEB_CALLBACK)).toBe(false);
  });

  it('gives a suspended reseller neither a login nor another application', async () => {
    const status = await register();
    await say(f, LABEL, TG.customer);
    const old = lastKeyboard(f);
    await status('SUSPENDED');
    expect((await say(f, LABEL, TG.customer)).replyKey).toBe('bot.reseller_request.suspended');
    expect(lastText(f)).toContain('فعال نیست');
    expect(has(lastKeyboard(f), RESELLER_WEB_CALLBACK)).toBe(false);
    // The login button of the page drawn before the suspension is decided again.
    expect((await tapOn(RESELLER_WEB_CALLBACK, old)).replyKey).toBe('bot.reseller_web.unavailable');
    expect(await links()).toBe(0);
    expect(await rows(f, sql`select id from reseller_requests`)).toEqual([]);
    await status('ACTIVE');
    expect((await say(f, LABEL, TG.customer)).replyKey).toBe('bot.reseller_web.home');
  });

  it('tells an active reseller the panel is closed rather than offering a button that is not', async () => {
    await register();
    await flag('reseller_web_panel', false);
    expect((await say(f, LABEL, TG.customer)).replyKey).toBe(
      'bot.reseller_request.already_reseller',
    );
    expect(lastText(f)).toContain('نمایندگی شما فعال است');
    expect(has(lastKeyboard(f), RESELLER_WEB_CALLBACK)).toBe(false);
    // Applications being closed does not close an existing reseller's own page.
    await flag('reseller_web_panel', true);
    await flag('reseller_requests', false);
    expect((await say(f, LABEL, TG.customer)).replyKey).toBe('bot.reseller_web.home');
  });

  it('decides by this tenant’s standing only, and keeps the hourly limit', async () => {
    const other = await customerNamed(f, '750901', 'another');
    await register();
    const { access } = c().resellerWeb;
    expect(await access.isActiveReseller(tenantA, f.customer)).toBe(true);
    expect(await access.isActiveReseller(tenantB, f.customer)).toBe(false);
    expect(await access.isActiveReseller(tenantA, other)).toBe(false);
    await say(f, LABEL, TG.customer);
    const home = lastKeyboard(f);
    for (let index = 0; index < RESELLER_WEB_LINKS_PER_HOUR; index += 1) {
      expect((await tapOn(RESELLER_WEB_CALLBACK, home)).replyKey).toBe('bot.reseller_web.link');
    }
    expect((await tapOn(RESELLER_WEB_CALLBACK, home)).replyKey).toBe(
      'bot.reseller_web.link_rate_limited',
    );
    expect(await links()).toBe(RESELLER_WEB_LINKS_PER_HOUR);
  });
});
