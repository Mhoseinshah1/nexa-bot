import { formatNumber } from '../../apps/web/src/format';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import {
  appearancePackageSchema,
  APPEARANCE_REVIEW_SESSION_HEADER,
  BOT_MENU_BUILDER_ROUTES,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  CONTROL_ERROR_CODES,
  settingListResponseSchema,
  templateViewSchema,
} from '@nexa/contracts';
import { AppearanceWorkbench } from '../../apps/web/src/pages/appearance-workbench';
import {
  exportAppearance,
  previewAppearanceRestore,
} from '../../apps/web/src/pages/appearance-transfer-model';
import { alternatingPaymentStyles } from '../../apps/web/src/pages/payment-appearance-preset';
import { t } from '../../apps/web/src/i18n/web.fa';
import { builderView, draftView } from './bot-buttons-builder-fixture';
import { appearanceReviewSessionFixture, renderPage, setting, stubApi } from './harness';

const ID = '5368324170671202286';

describe('appearance transfer', () => {
  it('exports only marker placements and refuses to restore against changed text, foreign categories or open drafts', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const body = `سلام‌ شما {icon:${ID}:⚡} خدمت خصوصی https://private.example/path`;
    const template = templateViewSchema.parse({
      key: 'bot.start.welcome',
      locale: 'fa',
      description: 'welcome',
      format: 'PLAIN_TEXT',
      placeholders: [],
      maxLength: 4096,
      body,
      defaultBody: body,
      overrideBody: body,
      source: 'TENANT',
      overrideSuppressed: false,
      version: 3,
      revision: 4,
      updatedAt: null,
      updatedByAdminId: null,
    });
    const menu = builderView();
    const source = {
      menu,
      categoryIds: new Set<string>(),
      slots: [],
      templates: [template],
      settings: settingListResponseSchema.parse({
        settings: [
          setting({
            key: 'bot.category_icons',
            version: 2,
            value: {
              '01900000-0000-7000-8000-00000000a001': { before: ID },
            },
          }),
          setting({ key: 'commerce.unrelated', version: 1, value: { secret: 'private' } }),
        ],
      }).settings,
    };
    const exported = appearancePackageSchema.parse(
      JSON.parse(JSON.stringify(await exportAppearance(source))),
    );
    expect(JSON.stringify(exported)).not.toContain('private');
    expect(exported.messages).toEqual([
      {
        key: template.key,
        baseSha256: expect.any(String),
        markers: [{ offset: 'سلام‌ شما '.length, marker: `${ID}:⚡` }],
      },
    ]);
    const target = {
      ...source,
      templates: [
        { ...template, version: 5, revision: 9, body: body.replace(`{icon:${ID}:⚡}`, '') },
      ],
    };
    const changes = await previewAppearanceRestore(target, exported);
    expect(changes).toContainEqual({ id: 'bot.category_icons', issue: 'missing' });
    expect(changes.find(({ id }) => id === template.key)?.write).toMatchObject({
      kind: 'message',
      command: { body, expectedVersion: 5, expectedRevision: 9 },
    });
    const altered = {
      ...target,
      menu: builderView({ draft: draftView({ version: 2 }) }),
      templates: [{ ...template, body: 'متن متفاوت' }],
    };
    expect(await previewAppearanceRestore(altered, exported)).toEqual(
      expect.arrayContaining([
        { id: 'main-menu', issue: 'conflict' },
        { id: template.key, issue: 'conflict' },
      ]),
    );
  });

  it.each([true, false])(
    'requires a confirmed settings review with a session fingerprint (%s)',
    async (bound) => {
      const key = 'bot.button_emoji_appearance';
      const before = setting({ key, version: 7, value: DEFAULT_BUTTON_EMOJI_APPEARANCE });
      const after = { ...DEFAULT_BUTTON_EMOJI_APPEARANCE, keyboard: false };
      const api = stubApi([
        { url: '/appearance', body: { slots: [], bots: [], operatorTelegramBound: false } },
        { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
        { url: '/settings', body: { settings: [before] } },
        {
          url: `/settings/${key}`,
          method: 'POST',
          body: { changed: true, setting: { ...before, version: 8, value: after } },
        },
      ]);
      renderPage(
        <AppearanceWorkbench
          mode="backup"
          mayEdit
          mayViewCategories={false}
          mayViewTemplates={false}
          mayEditTemplates={false}
        />,
        bound ? appearanceReviewSessionFixture() : undefined,
      );
      const paste = screen.getByRole('textbox', { name: t('web.sk_import_json') });
      await waitFor(() => expect(paste).toBeEnabled());
      fireEvent.change(paste, {
        target: {
          value: JSON.stringify({
            format: 'nexa.appearance',
            version: 1,
            settings: { [key]: after },
            slots: [],
            messages: [],
          }),
        },
      });
      fireEvent.click(screen.getByRole('button', { name: t('web.appearance_workbench_review') }));
      await screen.findByText(t('web.appearance_mode_title'));
      expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
      if (!bound) {
        expect(screen.getByText(t('web.appearance_workbench_session_unavailable'))).toBeVisible();
        expect(
          screen.getByRole('button', { name: new RegExp(t('web.appearance_workbench_apply')) }),
        ).toBeDisabled();
        return;
      }
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(t('web.appearance_workbench_apply')) }),
      );
      const confirm = screen.getByRole('alertdialog');
      expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
      fireEvent.click(
        within(confirm).getByRole('button', { name: t('web.appearance_workbench_apply') }),
      );
      await waitFor(() =>
        expect(api.calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
          value: after,
          expectedVersion: 7,
          idempotencyKey: expect.any(String),
        }),
      );
    },
  );

  it.each([
    { name: 'stops further restore writes after unmount', boundary: 'unmount' },
    { name: 'stops further restore writes after session replacement', boundary: 'replacement' },
    {
      name: 'stops further restore writes when the server refuses a replaced cookie',
      boundary: 'refusal',
    },
    { name: 'retries an unanswered restore write with the same key', boundary: 'same session' },
  ])('$name', async ({ boundary }) => {
    const key = 'bot.button_emoji_appearance';
    const otherKey = 'bot.inline_buttons';
    const before = setting({ key, version: 7, value: DEFAULT_BUTTON_EMOJI_APPEARANCE });
    const other = setting({ key: otherKey, version: 7, value: {} });
    const after = { ...DEFAULT_BUTTON_EMOJI_APPEARANCE, keyboard: false };
    const api = stubApi([
      { url: '/appearance', body: { slots: [], bots: [], operatorTelegramBound: false } },
      { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
      { url: '/settings', body: { settings: [before, other] } },
      {
        url: `/settings/${key}`,
        method: 'POST',
        body: { changed: true, setting: { ...before, version: 8, value: after } },
      },
      {
        url: `/settings/${otherKey}`,
        method: 'POST',
        body: {
          changed: true,
          setting: { ...other, version: 8, value: { 'wallet.open': 'primary' } },
        },
      },
    ]);
    let releaseResponse = () => {};
    const held = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const respond = globalThis.fetch;
    let firstWrite = true;
    const reviewHeaders: (string | null)[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST')
        reviewHeaders.push(new Headers(init.headers).get(APPEARANCE_REVIEW_SESSION_HEADER));
      const response = await respond(input, init);
      if (firstWrite && init?.method === 'POST' && String(input).endsWith(`/settings/${key}`)) {
        firstWrite = false;
        await held;
        if (boundary === 'same session') return new Response(null, { status: 503 });
        if (boundary === 'refusal') {
          return Response.json(
            {
              error: {
                kind: 'permission_denied',
                code: CONTROL_ERROR_CODES.APPEARANCE_REVIEW_SESSION_CHANGED,
                message: 'Session changed.',
                correlationId: 'test',
              },
            },
            { status: 403 },
          );
        }
      }
      return response;
    });

    let queries: QueryClient | undefined;
    function Workbench() {
      queries = useQueryClient();
      return (
        <AppearanceWorkbench
          mode="backup"
          mayEdit
          mayViewCategories={false}
          mayViewTemplates={false}
          mayEditTemplates={false}
        />
      );
    }
    const session = appearanceReviewSessionFixture();
    const page = renderPage(<Workbench />, session);
    const paste = screen.getByRole('textbox', { name: t('web.sk_import_json') });
    await waitFor(() => expect(paste).toBeEnabled());
    fireEvent.change(paste, {
      target: {
        value: JSON.stringify({
          format: 'nexa.appearance',
          version: 1,
          settings: { [key]: after, [otherKey]: { 'wallet.open': 'primary' } },
          slots: [],
          messages: [],
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.appearance_workbench_review') }));
    const confirm = async (count: number) => {
      fireEvent.click(
        await screen.findByRole('button', {
          name: `${t('web.appearance_workbench_apply')} (${formatNumber(count)})`,
        }),
      );
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: t('web.appearance_workbench_apply'),
        }),
      );
    };
    await confirm(2);
    const writes = () => api.calls.filter(({ method }) => method === 'POST');
    await waitFor(() => expect(writes()).toHaveLength(1));
    const submitted = writes()[0];
    expect(submitted?.url).toMatch(`/settings/${key}`);
    expect(queries?.isMutating()).toBe(1);

    if (boundary === 'unmount') page.unmount();
    if (boundary === 'replacement') {
      queries?.setQueryData(['session'], { ...session, appearanceReviewSession: 'b'.repeat(64) });
      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: t('web.sk_import_json') })).toHaveValue(''),
      );
      expect(
        screen.queryByRole('button', { name: new RegExp(t('web.appearance_workbench_apply')) }),
      ).toBeNull();
    }
    releaseResponse();

    await waitFor(() => expect(queries?.isMutating()).toBe(0));
    if (boundary === 'refusal') {
      expect(
        await screen.findByText(t('web.err_control_appearance_review_session_changed')),
      ).toBeVisible();
    }
    if (boundary === 'same session') {
      expect(writes()).toHaveLength(2);
      expect(writes()[1]?.url).toMatch(`/settings/${otherKey}`);
      await confirm(1);
      await waitFor(() => expect(writes()).toHaveLength(3));
      expect(writes()[2]).toEqual(submitted);
    } else {
      expect(writes()).toEqual([submitted]);
    }
    expect(reviewHeaders).toEqual(writes().map(() => session.appearanceReviewSession));
  });

  it('uses the given payment order and retains provider-specific overrides unless explicitly replacing colors', () => {
    const methods = ['WALLET', 'RIALIT', 'TONPAYS'] as const;
    const current = { RIALIT: { buttonStyle: 'danger', customEmojiId: ID } } as const;
    expect(alternatingPaymentStyles(methods, current, false)).toEqual({
      WALLET: { buttonStyle: 'primary' },
      RIALIT: current.RIALIT,
      TONPAYS: { buttonStyle: 'primary' },
    });
    expect(alternatingPaymentStyles(methods, current, true).RIALIT).toEqual({
      buttonStyle: 'success',
      customEmojiId: ID,
    });
  });
});
