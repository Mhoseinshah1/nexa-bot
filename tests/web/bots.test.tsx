import { describe, expect, it } from 'vitest';
import type { PermissionKey } from '@nexa/contracts';
import type { ReactElement } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { t } from '../../apps/web/src/i18n/web.fa';
import { BotsPage } from '../../apps/web/src/pages/bots';
import { resolve } from '../../apps/web/src/app';
import { renderPage, stubApi } from './harness';

/**
 * The Bots page (WP13, `docs/wp13-bots-management-audit.md`).
 *
 * What it must get right is the split: `settings.view` reads, `settings.edit` stops,
 * starts and runs the live check, `settings.destructive` replaces the token — each drawn
 * only for the role the server will accept it from. And the two things it must never do:
 * offer to add a bot (owner revision 20), or keep a token in the page once it was sent.
 */

const BOT_ID = '01900000-0000-7000-8000-00000000a001';

const bot = (overrides: Record<string, unknown> = {}) => ({
  id: BOT_ID,
  username: 'acme_store_bot',
  telegramBotId: '7000000001',
  status: 'ACTIVE',
  tenant: {
    id: '01900000-0000-7000-8000-000000000001',
    slug: 'acme',
    displayName: 'Acme',
    kind: 'PRIMARY',
  },
  createdAt: '2026-09-01T10:00:00.000Z',
  updatedAt: '2026-09-01T10:00:00.000Z',
  webhook: { registeredAt: null, url: null, secret: 'UNKNOWN' },
  commandMenu: 'CURRENT',
  readiness: { state: 'NOT_REGISTERED', causes: ['WEBHOOK_NEVER_REGISTERED'] },
  ...overrides,
});

const installation = { webhookRouteEnabled: true, webhookSecretConfigured: true };

const EXPECTED_URL = `https://bot.example.test/telegram/webhook/${BOT_ID}`;

/** What a successful replacement verified with Telegram (R4). */
const verified = {
  botInstanceId: BOT_ID,
  checkedAt: '2026-09-29T10:00:00.000Z',
  identity: {
    outcome: 'IDENTIFIED',
    telegramBotId: '7000000001',
    username: 'acme_store_bot',
    idMatches: true,
    usernameMatches: true,
  },
  webhook: {
    outcome: 'READ',
    url: EXPECTED_URL,
    urlMatchesRecorded: true,
    pendingUpdateCount: 4,
    lastErrorAt: null,
    lastErrorMessage: null,
    maxConnections: 40,
    expectedUrl: EXPECTED_URL,
    matchesExpected: true,
  },
  verdict: { readyToReceive: true, problems: [] },
};

const listRoute = (rows: unknown[] = [bot()]) => ({
  url: '/bots',
  body: { bots: rows, installation },
});

const page = (props: { mayOperate?: boolean; mayReplaceToken?: boolean; denied?: boolean }) =>
  (
    <BotsPage
      denied={props.denied ?? false}
      mayOperate={props.mayOperate ?? false}
      mayReplaceToken={props.mayReplaceToken ?? false}
    />
  ) as ReactElement;

/** Opens a bot's «جایگزینی توکن» drawer and returns its field and its submit button. */
const openToken = () => {
  const opener = screen
    .getAllByRole('button', { name: 'جایگزینی توکن' })
    .find((button) => button.closest('[role="dialog"]') === null);
  if (opener === undefined) throw new Error('no token button');
  fireEvent.click(opener);
  const drawer = screen.getByRole('dialog', { name: 'توکن ربات' });
  return {
    input: within(drawer).getByLabelText(/توکن جدید|توکن/u, {
      selector: 'input',
    }) as HTMLInputElement,
    submit: within(drawer).getByRole('button', { name: 'جایگزینی توکن' }),
  };
};

/**
 * The token is gone once an attempt settles: the drawer closes with its field, and opening
 * it again shows an empty one — nothing typed stays anywhere in the page.
 */
const expectTokenCleared = async () => {
  await waitFor(() => expect(document.querySelector('input[type="password"]')).toBeNull());
  const { input } = openToken();
  expect(input.value).toBe('');
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'توکن ربات' })).getByRole('button', { name: 'بستن' }),
  );
};

describe('the Bots page', () => {
  it('lets an operator save the native menu mode and main-menu shortcut independently', async () => {
    const api = stubApi([
      listRoute([bot({ telegramMenu: { mode: null, showMiniAppInMainMenu: false } })]),
      {
        url: `/bots/${BOT_ID}/telegram-menu`,
        body: {
          bot: bot({ telegramMenu: { mode: 'COMMANDS', showMiniAppInMainMenu: true } }),
          installation,
          changed: true,
        },
      },
    ]);
    renderPage(page({ mayOperate: true }));
    fireEvent.click(await screen.findByText(t('web.bot_native_menu'), { selector: 'summary' }));
    fireEvent.change(screen.getByRole('combobox', { name: t('web.bot_native_menu') }), {
      target: { value: 'COMMANDS' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: t('web.bot_native_menu_shortcut') }));
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await waitFor(() => {
      const saved = api.calls.find((call) => call.url.endsWith(`/bots/${BOT_ID}/telegram-menu`));
      expect(saved?.body).toMatchObject({
        mode: 'COMMANDS',
        showMiniAppInMainMenu: true,
        idempotencyKey: expect.any(String),
      });
    });
  });

  it('demo parity: the h1 is the page name alone, with no count chip beside it', async () => {
    stubApi([
      listRoute([bot(), bot({ id: '0192a0ab-cdef-7012-8345-6789abcdef02', username: 'b2_bot' })]),
    ]);
    renderPage(page({}));
    await screen.findByText('@acme_store_bot');
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent).toBe(t('web.nav_bots'));
    expect(h1.parentElement?.querySelector('.count, .chip, .badge')).toBeNull();
  });

  it('shows a view-only role the bot, its binding and every readiness cause, and nothing to press', async () => {
    stubApi([listRoute()]);
    const { container } = renderPage(page({}));
    await screen.findByText('@acme_store_bot');

    const text = container.textContent ?? '';
    expect(text).toContain('Acme');
    expect(text).toContain('7000000001');
    // The cause names its remedy.
    expect(text).toContain('botctl telegram register');
    expect(screen.queryByRole('button', { name: 'توقف ربات' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بررسی زنده با تلگرام' })).toBeNull();
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it('asks before stopping, and stops only on confirmation', async () => {
    const api = stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/status`,
        body: {
          bot: bot({ status: 'STOPPED' }),
          installation,
          changed: true,
        },
      },
    ]);
    renderPage(page({ mayOperate: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'توقف ربات' }));

    // The confirmation says what stopping does, and nothing has been sent yet.
    expect(await screen.findByText('ربات متوقف شود؟')).toBeInTheDocument();
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'بله، متوقف شود' }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.endsWith(`/bots/${BOT_ID}/status`))).toBe(true),
    );
    const sent = api.calls.find((call) => call.url.endsWith(`/bots/${BOT_ID}/status`));
    expect(sent?.body).toMatchObject({ status: 'STOPPED' });
    expect(typeof (sent?.body as { idempotencyKey?: unknown }).idempotencyKey).toBe('string');
  });

  it('offers the token form only with settings.destructive, sends it once and clears it', async () => {
    const token = `7000000001:${'A'.repeat(35)}`;
    const api = stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/token`,
        body: {
          bot: bot(),
          installation,
          changed: true,
          verification: verified,
          commandSync: null,
        },
      },
    ]);
    const { container, rerender } = renderPage(page({ mayOperate: true }));
    await screen.findByText('@acme_store_bot');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'جایگزینی توکن' })).toBeNull();

    rerender(page({ mayOperate: true, mayReplaceToken: true }));
    const { input, submit } = openToken();
    expect(input.value).toBe('');
    // Nothing typed, nothing to send.
    expect(submit).toBeDisabled();
    fireEvent.change(input, { target: { value: token } });
    fireEvent.click(submit);

    await expectTokenCleared();
    const sent = api.calls.filter((call) => call.url.endsWith(`/bots/${BOT_ID}/token`));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ token });
    // The token is in the body and nowhere else — not the URL.
    expect(api.calls.every((call) => !call.url.includes(token))).toBe(true);
  });

  it('tells a refused token as its remedy, and still clears the field', async () => {
    stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/token`,
        status: 400,
        body: {
          error: {
            kind: 'VALIDATION',
            code: 'bot.token_different_bot',
            message: 'different bot',
            correlationId: 'test',
          },
        },
      },
    ]);
    renderPage(page({ mayReplaceToken: true }));
    await screen.findByText('@acme_store_bot');
    const { input, submit } = openToken();
    fireEvent.change(input, { target: { value: `7000000999:${'B'.repeat(35)}` } });
    fireEvent.click(submit);

    expect(await screen.findByText(/متعلق به ربات دیگری است/u)).toBeInTheDocument();
    await expectTokenCleared();
  });

  it('reports what Telegram holds, and says when it is not what was recorded', async () => {
    stubApi([
      listRoute([
        bot({
          webhook: {
            registeredAt: '2026-09-01T10:00:00.000Z',
            url: 'https://bot.example.test/telegram/webhook/a1',
            secret: 'MATCHES',
          },
          readiness: { state: 'REGISTERED', causes: [] },
        }),
      ]),
      {
        url: `/bots/${BOT_ID}/diagnostics`,
        body: {
          diagnostic: {
            botInstanceId: BOT_ID,
            checkedAt: '2026-09-25T10:00:00.000Z',
            identity: {
              outcome: 'IDENTIFIED',
              telegramBotId: '7000000001',
              username: 'acme_store_bot',
              idMatches: true,
              usernameMatches: true,
            },
            webhook: {
              outcome: 'READ',
              url: 'https://elsewhere.example.test/hook',
              urlMatchesRecorded: false,
              pendingUpdateCount: 12,
              lastErrorAt: null,
              lastErrorMessage: null,
              maxConnections: 40,
              expectedUrl: 'https://bot.example.test/telegram/webhook/a1',
              matchesExpected: false,
            },
            requiredChannels: [{ channel: '@required_channel', outcome: 'NOT_ADMINISTRATOR' }],
            verdict: { readyToReceive: false, problems: ['WEBHOOK_ELSEWHERE'] },
          },
        },
      },
    ]);
    renderPage(page({ mayOperate: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'بررسی زنده با تلگرام' }));

    const result = await screen.findByTestId('bot-diagnostic');
    expect(within(result).getByText('تلگرام توکن را پذیرفت.')).toBeInTheDocument();
    expect(within(result).getByText('https://elsewhere.example.test/hook')).toBeInTheDocument();
    // R4: expected beside actual, compared exactly, and the verdict with its remedy.
    expect(
      within(result).getByText('https://bot.example.test/telegram/webhook/a1'),
    ).toBeInTheDocument();
    expect(within(result).getByText('با نشانی این نصب یکی نیست')).toBeInTheDocument();
    expect(within(result).getByText('ربات هنوز آمادهٔ دریافت پیام نیست:')).toBeInTheDocument();
    expect(within(result).getByText('@required_channel')).toBeInTheDocument();
    expect(within(result).getByText(t('web.bot_channel_check_not_admin'))).toBeInTheDocument();
    expect(result.textContent).toContain('تلگرام پیام‌ها را به نشانی دیگری می‌فرستد');
    expect(result.textContent).toContain('12');
  });

  it('falls back to the recorded comparison when the installation has no expected URL', async () => {
    stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/diagnostics`,
        body: {
          diagnostic: {
            botInstanceId: BOT_ID,
            checkedAt: '2026-09-25T10:00:00.000Z',
            identity: {
              outcome: 'IDENTIFIED',
              telegramBotId: '7000000001',
              username: 'acme_store_bot',
              idMatches: true,
              usernameMatches: true,
            },
            webhook: {
              outcome: 'READ',
              url: 'https://elsewhere.example.test/…',
              urlMatchesRecorded: false,
              pendingUpdateCount: 0,
              lastErrorAt: null,
              lastErrorMessage: null,
              maxConnections: 40,
              expectedUrl: null,
              matchesExpected: null,
            },
            verdict: { readyToReceive: false, problems: ['WEBHOOK_EXPECTED_UNKNOWN'] },
          },
        },
      },
    ]);
    renderPage(page({ mayOperate: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'بررسی زنده با تلگرام' }));
    const result = await screen.findByTestId('bot-diagnostic');
    expect(within(result).getByText('با نشانی ثبت‌شده در این نصب یکی نیست')).toBeInTheDocument();
    expect(result.textContent).toContain('این نصب هنوز نشانی عمومی خود را ثبت نکرده است');
  });

  it('clears a live check once the token it was taken with is replaced', async () => {
    const diagnosticRoute = {
      url: `/bots/${BOT_ID}/diagnostics`,
      body: {
        diagnostic: {
          botInstanceId: BOT_ID,
          checkedAt: '2026-09-25T10:00:00.000Z',
          identity: {
            outcome: 'REJECTED',
            telegramBotId: null,
            username: null,
            idMatches: null,
            usernameMatches: null,
          },
          webhook: {
            outcome: 'SKIPPED',
            url: null,
            urlMatchesRecorded: null,
            pendingUpdateCount: null,
            lastErrorAt: null,
            lastErrorMessage: null,
            maxConnections: null,
            expectedUrl: null,
            matchesExpected: null,
          },
          verdict: {
            readyToReceive: false,
            problems: ['TOKEN_NOT_ACCEPTED', 'WEBHOOK_UNREADABLE'],
          },
        },
      },
    };
    stubApi([
      listRoute(),
      diagnosticRoute,
      {
        url: `/bots/${BOT_ID}/token`,
        body: {
          bot: bot(),
          installation,
          changed: true,
          verification: verified,
          commandSync: null,
        },
      },
    ]);
    renderPage(page({ mayOperate: true, mayReplaceToken: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'بررسی زنده با تلگرام' }));
    expect(await screen.findByTestId('bot-diagnostic')).toBeInTheDocument();

    const { input, submit } = openToken();
    fireEvent.change(input, { target: { value: `7000000001:${'C'.repeat(35)}` } });
    fireEvent.click(submit);
    // The rejection was about the OLD credential; it must not stand beside the new one.
    // What stands instead is the verification the replacement made (R4).
    await waitFor(() =>
      expect(
        screen.queryByText('تلگرام توکن ذخیره‌شده را رد کرد؛ توکن را جایگزین کنید.'),
      ).toBeNull(),
    );
    expect(
      within(screen.getByTestId('bot-diagnostic')).getByText('ربات آمادهٔ دریافت پیام است.'),
    ).toBeInTheDocument();
  });

  it('shows what a replacement verified with Telegram at once, without a live check', async () => {
    const api = stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/token`,
        body: {
          bot: bot(),
          installation,
          changed: true,
          verification: verified,
          commandSync: null,
        },
      },
    ]);
    renderPage(page({ mayReplaceToken: true }));
    await screen.findByText('@acme_store_bot');
    const { input, submit } = openToken();
    fireEvent.change(input, { target: { value: `7000000001:${'D'.repeat(35)}` } });
    fireEvent.click(submit);

    const result = await screen.findByTestId('bot-diagnostic');
    expect(within(result).getByText('ربات آمادهٔ دریافت پیام است.')).toBeInTheDocument();
    expect(within(result).getByText('دقیقاً همان نشانی این نصب است')).toBeInTheDocument();
    expect(within(result).getAllByText(EXPECTED_URL)).toHaveLength(2);
    // The toast says the webhook was verified, not "run a live check to be sure".
    expect(
      await screen.findByText(/وب‌هوک این نصب با توکن جدید ثبت و از تلگرام بازخوانی و تأیید شد/u),
    ).toBeInTheDocument();
    expect(api.calls.some((call) => call.url.endsWith('/diagnostics'))).toBe(false);
  });

  it('never reports a replacement whose webhook failed, and says what was put back', async () => {
    stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/token`,
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'bot.webhook_verification_failed',
            message: 'not exact',
            correlationId: 'test',
            details: {
              stage: 'VERIFY_WEBHOOK',
              compensation: 'RESTORED',
              expectedUrl: EXPECTED_URL,
              actualUrl: 'https://elsewhere.example.test/…',
              telegramReason: null,
              cause: null,
            },
          },
        },
      },
    ]);
    renderPage(page({ mayReplaceToken: true }));
    await screen.findByText('@acme_store_bot');
    const { input, submit } = openToken();
    fireEvent.change(input, { target: { value: `7000000001:${'E'.repeat(35)}` } });
    fireEvent.click(submit);

    const failure = await screen.findByTestId('bot-replacement-failure');
    expect(screen.getByText(/بازخوانی آن دقیقاً نشانی این نصب را نشان نداد/u)).toBeInTheDocument();
    expect(within(failure).getByText(EXPECTED_URL)).toBeInTheDocument();
    expect(within(failure).getByText('https://elsewhere.example.test/…')).toBeInTheDocument();
    expect(failure.textContent).toContain('به حالت قبل');
    expect(screen.queryByText(/توکن جایگزین شد/u)).toBeNull();
    await expectTokenCleared();
  });

  it("shows Telegram's own reason when it refuses the webhook", async () => {
    stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/token`,
        status: 412,
        body: {
          error: {
            kind: 'PRECONDITION_FAILED',
            code: 'bot.webhook_refused',
            message: 'refused',
            correlationId: 'test',
            details: {
              stage: 'SET_WEBHOOK',
              compensation: 'NOT_NEEDED',
              expectedUrl: EXPECTED_URL,
              actualUrl: null,
              telegramReason: 'Bad Request: bad webhook: Failed to resolve host',
              cause: null,
            },
          },
        },
      },
    ]);
    renderPage(page({ mayReplaceToken: true }));
    await screen.findByText('@acme_store_bot');
    const { input, submit } = openToken();
    fireEvent.change(input, { target: { value: `7000000001:${'F'.repeat(35)}` } });
    fireEvent.click(submit);
    const failure = await screen.findByTestId('bot-replacement-failure');
    expect(
      within(failure).getByText('Bad Request: bad webhook: Failed to resolve host'),
    ).toBeInTheDocument();
    expect(screen.getByText(/تلگرام ثبت وب‌هوک این نصب را نپذیرفت/u)).toBeInTheDocument();
  });

  it('clears a live check once the bot is stopped', async () => {
    stubApi([
      listRoute(),
      {
        url: `/bots/${BOT_ID}/diagnostics`,
        body: {
          diagnostic: {
            botInstanceId: BOT_ID,
            checkedAt: '2026-09-25T10:00:00.000Z',
            identity: {
              outcome: 'REJECTED',
              telegramBotId: null,
              username: null,
              idMatches: null,
              usernameMatches: null,
            },
            webhook: {
              outcome: 'SKIPPED',
              url: null,
              urlMatchesRecorded: null,
              pendingUpdateCount: null,
              lastErrorAt: null,
              lastErrorMessage: null,
              maxConnections: null,
              expectedUrl: null,
              matchesExpected: null,
            },
            verdict: {
              readyToReceive: false,
              problems: ['TOKEN_NOT_ACCEPTED', 'WEBHOOK_UNREADABLE'],
            },
          },
        },
      },
      {
        url: `/bots/${BOT_ID}/status`,
        body: { bot: bot({ status: 'STOPPED' }), installation, changed: true },
      },
    ]);
    renderPage(page({ mayOperate: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'بررسی زنده با تلگرام' }));
    expect(await screen.findByTestId('bot-diagnostic')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'توقف ربات' }));
    const confirm = await screen.findAllByRole('button', { name: /توقف/u });
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);
    await waitFor(() => expect(screen.queryByTestId('bot-diagnostic')).toBeNull());
  });

  it('draws start, not stop and not the live check, for a stopped bot', async () => {
    stubApi([
      listRoute([
        bot({
          status: 'STOPPED',
          readiness: { state: 'HELD', causes: ['BOT_NOT_ACTIVE', 'WEBHOOK_NEVER_REGISTERED'] },
        }),
      ]),
    ]);
    renderPage(page({ mayOperate: true }));
    expect(await screen.findByRole('button', { name: 'راه‌اندازی ربات' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'توقف ربات' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بررسی زنده با تلگرام' })).toBeNull();
  });

  it('keeps the full details in a side sheet, and counts the bots that need attention', async () => {
    stubApi([
      listRoute([
        bot(),
        bot({
          id: `${BOT_ID.slice(0, -1)}2`,
          username: 'second_bot',
          status: 'STOPPED',
          readiness: { state: 'REGISTERED', causes: [] },
        }),
      ]),
    ]);
    renderPage(page({}));
    await screen.findByText('@acme_store_bot');
    const summary = screen.getByTestId('bots-summary');
    expect(summary).toHaveTextContent(/2\s*ربات/u);
    expect(summary).toHaveTextContent(/1\s*فعال/u);
    expect(summary).toHaveTextContent(/1\s*نیازمند توجه/u);
    // The internal id is not on the card; it is one click away, in the sheet.
    expect(screen.queryByText(BOT_ID)).toBeNull();
    const card = screen.getByRole('region', { name: '@acme_store_bot' });
    fireEvent.click(within(card).getByRole('button', { name: 'مشخصات ربات' }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByText(BOT_ID)).toBeInTheDocument();
    expect(within(sheet).getByText('مجموعه')).toBeInTheDocument();
  });

  it('draws «نیازمند توجه» even at zero, as the demo strip does', async () => {
    stubApi([listRoute([bot({ readiness: { state: 'REGISTERED', causes: [] } })])]);
    renderPage(page({}));
    await screen.findByText('@acme_store_bot');
    expect(screen.getByTestId('bots-summary')).toHaveTextContent(/[0۰]\s*نیازمند توجه/u);
  });

  it('draws «افزودن ربات» as its own titled card', async () => {
    stubApi([listRoute([bot()])]);
    renderPage(page({}));
    await screen.findByText('@acme_store_bot');
    expect(screen.getByRole('region', { name: 'افزودن ربات' })).toHaveTextContent('ربات اصلی');
  });

  it('fetches nothing for a role without settings.view', () => {
    const api = stubApi([listRoute()]);
    renderPage(page({ denied: true }));
    expect(api.calls).toHaveLength(0);
  });

  /** Owner revision 20 — no "primary bot" to add; the page carries no note about unbuilt bots. */
  it('records the add-flow decision at /bots, and offers no way to add a bot', async () => {
    stubApi([listRoute()]);
    const resolved = resolve({ path: '/bots', query: new URLSearchParams() }, [
      'settings.view',
      'settings.edit',
      'settings.destructive',
    ]);
    const { container } = renderPage(resolved.element as ReactElement);
    await screen.findByText('@acme_store_bot');
    const text = container.textContent ?? '';
    expect(text).toContain('ربات اصلی');
    expect(text).toContain('وجود نخواهد داشت');
    // C6: no meta note about what is not built yet, and no talk of a missing add button.
    expect(text).not.toContain('هنوز ساخته نشده');
    expect(text).not.toContain('دکمهٔ افزودن وجود ندارد');
    expect(text).not.toContain('ربات فروش نماینده');
    // Not the planned placeholder any more, and no add control anywhere.
    expect(text).not.toContain('چرا هنوز فعال نیست');
    for (const button of container.querySelectorAll('button')) {
      expect(button.textContent ?? '').not.toContain('افزودن');
    }
  });
});

/**
 * The route's wiring, not the page's.
 *
 * Every case above hands `BotsPage` its booleans directly, so none of them could see
 * `resolve` pass the wrong permission — or none — into `mayReplaceToken`. The token is
 * the one control on this page behind `settings.destructive`, so these go through the
 * real `resolve` with the permission sets a role actually holds, and each asserts the
 * page rendered (the bot, and the operate controls it was given) before asserting what
 * is absent, so an empty page cannot pass for a refused control.
 */
describe('the /bots route wires the token replacement to settings.destructive', () => {
  const open = (permissions: readonly PermissionKey[]) => {
    stubApi([listRoute()]);
    const resolved = resolve({ path: '/bots', query: new URLSearchParams() }, permissions);
    return renderPage(resolved.element as ReactElement);
  };

  it('offers no token replacement to a role that may operate the bot but not replace its token', async () => {
    const { container } = open(['settings.view', 'settings.edit']);
    await screen.findByText('@acme_store_bot');
    expect(screen.getByRole('button', { name: 'توقف ربات' })).toBeInTheDocument();

    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'جایگزینی توکن' })).toBeNull();
  });

  it('offers token replacement to a role holding settings.destructive, even without settings.edit', async () => {
    open(['settings.view', 'settings.destructive']);
    await screen.findByText('@acme_store_bot');

    expect(openToken().input).toHaveAttribute('type', 'text');
    expect(openToken().input).toHaveAttribute('autocomplete', 'off');
    // And the permission it holds grants nothing it does not name.
    expect(screen.queryByRole('button', { name: 'توقف ربات' })).toBeNull();
  });
});
