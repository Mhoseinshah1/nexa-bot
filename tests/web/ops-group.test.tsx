import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  OPS_GROUP_MANAGED_SETTING_KEYS,
  OPS_LOG_TOPIC_CATEGORIES,
  featureFlagSchema,
} from '@nexa/contracts';
import { OpsGroupPage, opsGroupPollsFast } from '../../apps/web/src/pages/ops-group';
import { SettingsPage } from '../../apps/web/src/pages/settings';
import { FeaturesPage } from '../../apps/web/src/pages/features';
import { resolve } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, setting, stubApi } from './harness';

/**
 * «گروه گزارش‌های مدیریتی» (WP-A4). What the page must get right: connection status in
 * the operator's words, each permission problem as its remedy, the actions only for
 * `settings.edit`, a connection that never asks for a chat id — and the settings page no
 * longer showing the keys this panel supersedes.
 */

const BOT_ID = '01900000-0000-7000-8000-00000000a001';

const view = (overrides: Record<string, unknown> = {}) => ({
  connection: 'CONNECTED',
  group: {
    title: 'Nexa Ops',
    bot: { id: BOT_ID, username: 'acme_store_bot' },
    connectedAt: '2026-09-01T10:00:00.000Z',
    disconnectedAt: null,
  },
  health: 'HEALTHY',
  problems: [],
  checkedAt: '2026-09-01T10:01:00.000Z',
  lastDeliveredAt: '2026-09-01T10:02:00.000Z',
  topics: [
    {
      category: 'SYSTEM',
      state: 'READY',
      lastDeliveredAt: null,
      recreatedCount: 0,
      threadId: null,
      mapped: false,
    },
    {
      category: 'PAYMENTS',
      state: 'READY',
      lastDeliveredAt: null,
      recreatedCount: 0,
      threadId: null,
      mapped: false,
    },
    {
      category: 'BACKUPS',
      state: 'MISSING',
      lastDeliveredAt: null,
      recreatedCount: 1,
      threadId: null,
      mapped: false,
    },
  ],
  queue: { pending: 0, preserved: 0 },
  laneEnabled: true,
  autoTopics: true,
  pendingCodeExpiresAt: null,
  bots: [{ id: BOT_ID, username: 'acme_store_bot' }],
  manual: { configured: false, inUse: false },
  ...overrides,
});

const statusRoute = (body = view()) => ({ url: '/ops-group', body: { opsGroup: body } });

const page = (props: { mayManage?: boolean; denied?: boolean }) =>
  (
    <OpsGroupPage denied={props.denied ?? false} mayManage={props.mayManage ?? false} />
  ) as ReactElement;

describe('the operations log group page', () => {
  it('says connected, names the group and bot, and shows each topic — with nothing to press for a viewer', async () => {
    stubApi([statusRoute()]);
    const { container } = renderPage(page({}));
    await screen.findByText('Nexa Ops');
    const text = container.textContent ?? '';
    expect(text).toContain('متصل');
    expect(text).toContain('@acme_store_bot');
    expect(text).toContain('⚙️ سیستم');
    // Spec 12: the dedicated backups topic is shown by its Persian name.
    expect(text).toContain('💾 بکاپ‌ها');
    expect(text).toContain('💳 پرداخت‌ها');
    expect(screen.queryByRole('button', { name: 'اتصال گروه تلگرام' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'قطع اتصال' })).toBeNull();
    // No raw ids for the operator to understand.
    expect(text).not.toContain('message_thread_id');
  });

  it('tells each permission problem as its remedy', async () => {
    stubApi([
      statusRoute(view({ health: 'PROBLEM', problems: ['CANNOT_MANAGE_TOPICS', 'NOT_FORUM'] })),
    ]);
    renderPage(page({ mayManage: true }));
    const problems = await screen.findByTestId('ops-group-problems');
    expect(problems.textContent).toContain('مدیریت تاپیک‌ها');
    expect(problems.textContent).toContain('Topics');
  });

  it('shows the five actions to a manager, and asks before disconnecting', async () => {
    const api = stubApi([
      statusRoute(),
      { url: '/ops-group/disconnect', body: { opsGroup: view({ connection: 'DISCONNECTED' }) } },
    ]);
    renderPage(page({ mayManage: true }));
    for (const name of [
      'اتصال گروه تلگرام',
      'بررسی دسترسی‌ها',
      'ارسال پیام آزمایشی',
      'اتصال مجدد',
      'قطع اتصال',
    ]) {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'قطع اتصال' }));
    expect(await screen.findByText('اتصال گروه قطع شود؟')).toBeInTheDocument();
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    const confirm = screen.getAllByRole('button', { name: 'قطع اتصال' }).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.endsWith('/ops-group/disconnect'))).toBe(true),
    );
  });

  it('connects with one action: a code, a deep link and a command, never a chat id field', async () => {
    const api = stubApi([
      statusRoute(view({ connection: 'NOT_CONFIGURED', group: null, health: 'UNVERIFIED' })),
      {
        url: '/ops-group/connect-code',
        body: {
          code: 'ABCDEFGHJKMN',
          command: '/connect_ops@acme_store_bot ABCDEFGHJKMN',
          deepLink: 'https://t.me/acme_store_bot?startgroup=ops-ABCDEFGHJKMN&admin=manage_topics',
          expiresAt: '2026-09-01T10:10:00.000Z',
          botUsername: 'acme_store_bot',
        },
      },
    ]);
    const { container } = renderPage(page({ mayManage: true }));
    expect((await screen.findAllByText('قطع')).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole('button', { name: 'اتصال گروه تلگرام' }));
    const code = await screen.findByTestId('ops-group-code');
    expect(code.querySelector('a')?.getAttribute('href')).toContain('startgroup=ops-ABCDEFGHJKMN');
    expect(code.textContent).toContain('/connect_ops@acme_store_bot ABCDEFGHJKMN');
    const sent = api.calls.find((call) => call.url.endsWith('/ops-group/connect-code'));
    expect(sent?.body).toMatchObject({ botInstanceId: BOT_ID });
    // The normal flow has no field for a chat id; the manual one is closed under «پیشرفته».
    expect(container.querySelector('details')?.hasAttribute('open')).toBe(false);
  });

  it('asks for a decision on a topic Telegram never answered about, and sends exactly that decision', async () => {
    const undecided = {
      category: 'DIGITAL_ORDERS',
      state: 'UNKNOWN',
      lastDeliveredAt: null,
      recreatedCount: 0,
      threadId: null,
      mapped: false,
    } as const;
    const after = view({ topics: [{ ...undecided, state: 'READY', threadId: 42, mapped: true }] });
    const api = stubApi([
      statusRoute(view({ topics: [undecided] })),
      {
        url: '/ops-group/topics/DIGITAL_ORDERS',
        body: { opsGroup: after, category: 'DIGITAL_ORDERS', outcome: 'LINKED', errorCode: null },
      },
    ]);
    renderPage(page({ mayManage: true }));
    fireEvent.click(await screen.findByRole('button', { name: /^تعیین تکلیف/ }));
    const save = await screen.findByRole('button', { name: 'اتصال به این تاپیک' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('لینک یا شمارهٔ تاپیک'), { target: { value: ' 42 ' } });
    fireEvent.click(save);
    await waitFor(() => {
      const sent = api.calls.find((call) => call.url.endsWith('/ops-group/topics/DIGITAL_ORDERS'));
      expect(sent?.body).toMatchObject({ action: 'LINK', reference: '42' });
    });
    // A new topic is never the default, and says what was on screen when it was asked for.
    fireEvent.click(await screen.findByRole('button', { name: /^تعیین تکلیف/ }));
    fireEvent.click(screen.getByLabelText('یک تاپیک تازه'));
    fireEvent.click(screen.getByRole('button', { name: 'ساخت تاپیک تازه' }));
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.url.endsWith('/ops-group/topics/DIGITAL_ORDERS')).at(-1)
          ?.body,
      ).toMatchObject({ action: 'CREATE', expectedState: 'UNKNOWN', expectedThreadId: null }),
    );
  });

  it('offers the retry of preserved reports, and sends it', async () => {
    const api = stubApi([
      statusRoute(view({ queue: { pending: 0, preserved: 3 } })),
      {
        url: '/ops-group/requeue',
        body: { opsGroup: view({ queue: { pending: 3, preserved: 0 } }), requeued: 3 },
      },
    ]);
    renderPage(page({ mayManage: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'ارسال مجدد گزارش‌های ارسال‌نشده' }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.endsWith('/ops-group/requeue'))).toBe(true),
    );
  });

  it('warns when the reports are switched off', async () => {
    stubApi([statusRoute(view({ laneEnabled: false }))]);
    renderPage(page({}));
    expect(await screen.findByText(/ارسال گزارش‌ها خاموش است/)).toBeInTheDocument();
  });

  it('is reachable from the navigation for settings.view', () => {
    const resolved = resolve({ path: '/ops-group', query: new URLSearchParams() }, [
      'settings.view',
    ]);
    expect(resolved.title).toBe('گروه لاگ');
  });
});

describe('Codex review #2 of PR #99', () => {
  it('keeps the key when a test press finds the first still running, and asks for its answer', async () => {
    const api = stubApi([
      statusRoute(),
      {
        url: '/ops-group/test',
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'platform.idempotency_in_flight',
            message: 'still running',
            correlationId: 'test',
          },
        },
      },
    ]);
    renderPage(page({ mayManage: true }));
    const button = await screen.findByRole('button', { name: 'ارسال پیام آزمایشی' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.url.endsWith('/ops-group/test'))).toHaveLength(1),
    );
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.url.endsWith('/ops-group/test'))).toHaveLength(2),
    );
    const keys = api.calls
      .filter((call) => call.url.endsWith('/ops-group/test'))
      .map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('B8: while the test is being sent every topic shows «در صف», then each shows its own result', async () => {
    stubApi([
      statusRoute(),
      {
        url: '/ops-group/test',
        body: {
          opsGroup: view(),
          results: OPS_LOG_TOPIC_CATEGORIES.map((category, index) => ({
            category,
            outcome: index === 0 ? 'FAILED' : 'SENT',
            errorCode: index === 0 ? 'telegram.rate_limited' : null,
          })),
        },
      },
    ]);
    // Hold the test request open, as a paced send really is, so the waiting state is visible.
    const respond = globalThis.fetch;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        if (String(input).endsWith('/ops-group/test')) await gate;
        return respond(input as string, init);
      }),
    );
    renderPage(page({ mayManage: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'ارسال پیام آزمایشی' }));
    const queued = await screen.findByTestId('ops-group-test-queued');
    expect(queued.querySelectorAll('li')).toHaveLength(OPS_LOG_TOPIC_CATEGORIES.length);
    expect(queued.textContent?.split('در صف').length).toBe(OPS_LOG_TOPIC_CATEGORIES.length + 1);
    expect(screen.queryByTestId('ops-group-test')).toBeNull();

    release();
    const done = await screen.findByTestId('ops-group-test');
    expect(screen.queryByTestId('ops-group-test-queued')).toBeNull();
    expect(done.querySelectorAll('li')).toHaveLength(OPS_LOG_TOPIC_CATEGORIES.length);
    expect(done.textContent).not.toContain('در صف');
    expect(done.textContent).toContain('ارسال نشد');
    expect(done.textContent).toContain('ارسال شد');
  });

  it('polls fast only for a pending code or a connected group not yet checked', () => {
    const none = view({ connection: 'NOT_CONFIGURED', group: null, health: 'UNVERIFIED' });
    expect(opsGroupPollsFast(none as never)).toBe(false);
    expect(
      opsGroupPollsFast({ ...none, pendingCodeExpiresAt: '2026-09-01T10:10:00.000Z' } as never),
    ).toBe(true);
    expect(opsGroupPollsFast(view({ health: 'UNVERIFIED' }) as never)).toBe(true);
    expect(
      opsGroupPollsFast(view({ connection: 'DISCONNECTED', health: 'UNVERIFIED' }) as never),
    ).toBe(false);
    expect(opsGroupPollsFast(view() as never)).toBe(false);
  });
});

describe('the settings page, after WP-A4', () => {
  it('no longer shows the chat, topic, severity and attempt keys', async () => {
    stubApi([
      {
        url: '/settings',
        body: {
          settings: [
            ...OPS_GROUP_MANAGED_SETTING_KEYS.map((key) => setting({ key })),
            setting({ key: 'ops.notifications.max_per_minute', value: 20 }),
          ],
        },
      },
    ]);
    const { container } = renderPage((<SettingsPage mayEdit denied={false} />) as ReactElement);
    await screen.findByText('ops.notifications.max_per_minute');
    for (const key of OPS_GROUP_MANAGED_SETTING_KEYS) {
      expect(container.textContent ?? '').not.toContain(key);
    }
  });
});

describe('the features page, after WP-A4', () => {
  it('does not list the ops group’s managed keys among a feature’s related settings', async () => {
    stubApi([
      {
        url: '/features',
        body: {
          flags: [
            featureFlagSchema.parse({
              key: 'ops_notifications',
              description: 'Project operational events.',
              enabled: true,
              source: 'TENANT',
              blastRadius: 'TENANT_WIDE',
              version: 2,
              reason: null,
              updatedAt: '2026-09-01T00:00:00.000Z',
              updatedByAdminId: 'a1',
              configuration: [
                {
                  ...setting({ key: 'ops.notifications.telegram_chat_id', value: '-100777000' }),
                  inert: false,
                },
                {
                  ...setting({ key: 'ops.notifications.max_attempts', value: 10 }),
                  inert: false,
                },
                {
                  ...setting({ key: 'ops.notifications.max_per_minute', value: 20 }),
                  inert: false,
                },
              ],
            }),
          ],
        },
      },
    ]);
    const { container } = renderPage((<FeaturesPage mayEdit denied={false} />) as ReactElement);
    await screen.findByText(/^۲۰(\s|$)/u);
    expect(container.textContent).not.toContain('-100777000');
    expect(container.textContent).not.toContain(t('web.setting_ops_max_attempts'));
    expect(container.textContent).toContain(t('web.setting_ops_max_per_minute'));
  });
});
