import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  APPEARANCE_ROUTES,
  BROADCAST_ROUTES,
  BOT_MENU_BUILDER_ROUTES,
  settingListResponseSchema,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { AppearanceTestDelivery } from '../../apps/web/src/pages/appearance-test-delivery';
import { EmojiLibraryUsage } from '../../apps/web/src/pages/emoji-library-usage';
import { builderView } from './bot-buttons-builder-fixture';
import { appearanceReviewSessionFixture, renderPage, setting, stubApi } from './harness';

it('sends the selected bot its own synthetic preview only after explicit delivery', async () => {
  const bot = '01900000-0000-7000-8000-000000000001';
  const base = appearanceReviewSessionFixture();
  const api = stubApi([
    {
      url: APPEARANCE_ROUTES.view,
      body: {
        operatorTelegramBound: true,
        slots: [],
        bots: [{ id: bot, username: 'testbot', status: 'ACTIVE', customEmojiTest: null }],
      },
    },
    {
      url: APPEARANCE_ROUTES.deliverPreview,
      method: 'POST',
      body: { outcome: 'SENT', ordinary: true },
    },
  ]);
  const draft = { kind: 'template', key: 'bot.start.welcome', body: 'نمونه آزمایشی' } as const;
  renderPage(<AppearanceTestDelivery preview={draft} />, base);
  const details = screen.getByText(t('web.appearance_usage_test')).closest('details');
  expect(details).not.toBeNull();
  details!.open = true;
  fireEvent(details!, new Event('toggle'));
  const selected = screen.getByRole('combobox', { name: t('web.appearance_usage_test_bot') });
  await screen.findByRole('option', { name: '@testbot' });
  const button = screen.getByRole('button', { name: t('web.appearance_usage_send') });
  expect(button).toBeDisabled();
  fireEvent.change(selected, { target: { value: bot } });
  fireEvent.click(screen.getByRole('checkbox', { name: t('web.appearance_usage_caption') }));
  expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  fireEvent.click(button);
  await waitFor(() =>
    expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([
      expect.objectContaining({
        body: {
          botInstanceId: bot,
          idempotencyKey: expect.any(String),
          ordinary: false,
          preview: { ...draft, caption: true },
        },
      }),
    ]),
  );
});

it('links a specific configured button and follows an empty draft page to a saved caption', async () => {
  const id = '5368324170671202286';
  const cursor = '01900000-0000-7000-8000-000000000001';
  const draft = '01900000-0000-7000-8000-000000000002';
  const api = stubApi([
    { url: '/appearance', body: { operatorTelegramBound: false, slots: [], bots: [] } },
    { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
    { url: `${BROADCAST_ROUTES.emojiUsage}?id=${id}`, body: { drafts: [], next: cursor } },
    {
      url: `${BROADCAST_ROUTES.emojiUsage}?id=${id}&after=${cursor}`,
      body: {
        drafts: [
          {
            id: draft,
            title: 'پیش‌نویس آزمایشی',
            body: 'CAPTION',
            buttons: [{ index: 2, label: 'ادامه' }],
          },
        ],
        next: null,
      },
    },
  ]);
  const settings = settingListResponseSchema.parse({
    settings: [setting({ key: 'bot.inline_button_icons', value: { 'wallet.open': id } })],
  });
  renderPage(
    <EmojiLibraryUsage
      id={id}
      settings={settings}
      mayViewBroadcasts
      mayViewTemplates={false}
      mayViewCategories={false}
    />,
  );
  expect(api.calls).toEqual([]);
  const details = screen.getByText(t('web.appearance_emoji_usage')).closest('details');
  expect(details).not.toBeNull();
  details!.open = true;
  fireEvent(details!, new Event('toggle'));
  expect(await screen.findByRole('link', { name: 'inline:wallet.open' })).toHaveAttribute(
    'href',
    '/appearance?target=inline%3Awallet.open',
  );
  expect(await screen.findByText(t('web.appearance_usage_empty_draft_page'))).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: t('web.appearance_usage_more') }));
  const items = await screen.findAllByRole('link', { name: /پیش‌نویس آزمایشی/ });
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveAttribute('href', `/broadcasts/${draft}`);
  expect(items[1]).toHaveTextContent('2 · ادامه');
  expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
});

it('stops draft usage navigation after the server revokes access', async () => {
  const id = '5368324170671202286';
  const cursor = '01900000-0000-7000-8000-000000000001';
  const usageUrl = `${BROADCAST_ROUTES.emojiUsage}?id=${id}`;
  stubApi([
    { url: '/appearance', body: { operatorTelegramBound: false, slots: [], bots: [] } },
    { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
    {
      url: usageUrl,
      body: {
        drafts: [{ id: cursor, title: 'محتوای محافظت‌شده', body: 'CAPTION', buttons: [] }],
        next: cursor,
      },
    },
    {
      url: `${usageUrl}&after=${cursor}`,
      status: 403,
      body: {
        error: {
          kind: 'permission_denied',
          code: 'access.denied',
          message: 'Denied',
          correlationId: 'test',
        },
      },
    },
  ]);
  renderPage(
    <EmojiLibraryUsage
      id={id}
      settings={undefined}
      mayViewBroadcasts
      mayViewTemplates={false}
      mayViewCategories={false}
    />,
  );
  const details = screen.getByText(t('web.appearance_emoji_usage')).closest('details');
  expect(details).not.toBeNull();
  details!.open = true;
  fireEvent(details!, new Event('toggle'));
  expect(await screen.findByRole('link', { name: /محتوای محافظت‌شده/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: t('web.appearance_usage_more') }));
  await screen.findByText(t('web.appearance_workbench_missing'));
  expect(screen.queryByRole('link', { name: /محتوای محافظت‌شده/ })).toBeNull();
  expect(screen.queryByRole('button', { name: t('web.appearance_usage_first') })).toBeNull();
});

it('does not show previously loaded draft titles after an unsuccessful recheck', async () => {
  const id = '5368324170671202286';
  const draft = '01900000-0000-7000-8000-000000000001';
  const usageUrl = `${BROADCAST_ROUTES.emojiUsage}?id=${id}`;
  const base = [
    { url: '/appearance', body: { operatorTelegramBound: false, slots: [], bots: [] } },
    { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
  ];
  stubApi([
    ...base,
    {
      url: usageUrl,
      body: {
        drafts: [{ id: draft, title: 'محتوای محافظت‌شده', body: 'CAPTION', buttons: [] }],
        next: null,
      },
    },
  ]);
  renderPage(
    <EmojiLibraryUsage
      id={id}
      settings={undefined}
      mayViewBroadcasts
      mayViewTemplates={false}
      mayViewCategories={false}
    />,
  );
  const details = screen.getByText(t('web.appearance_emoji_usage')).closest('details');
  expect(details).not.toBeNull();
  details!.open = true;
  fireEvent(details!, new Event('toggle'));
  expect(await screen.findByRole('link', { name: /محتوای محافظت‌شده/ })).toBeVisible();

  details!.open = false;
  fireEvent(details!, new Event('toggle'));
  stubApi([
    ...base,
    {
      url: usageUrl,
      status: 503,
      body: {
        error: {
          kind: 'upstream_unavailable',
          code: 'unavailable',
          message: 'Unavailable',
          correlationId: 'test',
        },
      },
    },
  ]);
  details!.open = true;
  fireEvent(details!, new Event('toggle'));
  await screen.findByText(t('web.appearance_workbench_missing'));
  expect(screen.queryByRole('link', { name: /محتوای محافظت‌شده/ })).toBeNull();
});
