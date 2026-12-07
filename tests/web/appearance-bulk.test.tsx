import { act, fireEvent, screen, within } from '@testing-library/react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  BOT_MENU_BUILDER_ROUTES,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  settingListResponseSchema,
  templateViewSchema,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import {
  bulkAppearanceTargets,
  reviewBulkAppearance,
} from '../../apps/web/src/pages/appearance-bulk';
import { AppearanceWorkbench } from '../../apps/web/src/pages/appearance-workbench';
import { builderView, draftView } from './bot-buttons-builder-fixture';
import { appearanceReviewSessionFixture, renderPage, setting, stubApi } from './harness';

const ID = '5368324170671202286';
const OLD_ID = '4996984691283199142';
const BUTTON_SETTING = 'bot.button_emoji_appearance';

describe('bulk appearance review', () => {
  it('does not expose a previously loaded template when view permission is removed', async () => {
    const body = 'تنها برای ویرایشگر متن';
    const template = templateViewSchema.parse({
      key: 'bot.start.welcome',
      locale: 'fa',
      description: 'welcome',
      format: 'PLAIN_TEXT',
      placeholders: [],
      maxLength: 4096,
      body,
      defaultBody: body,
      overrideBody: null,
      source: 'DEFAULT',
      overrideSuppressed: false,
      version: null,
      revision: null,
      updatedAt: null,
      updatedByAdminId: null,
    });
    const api = stubApi([
      { url: '/appearance', body: { slots: [], bots: [], operatorTelegramBound: false } },
      { url: BOT_MENU_BUILDER_ROUTES.view, body: builderView() },
      { url: '/settings', body: { settings: [] } },
      { url: '/templates', body: { templates: [template] } },
    ]);
    function workbench(allowed: boolean) {
      return (
        <AppearanceWorkbench
          mode="bulk"
          mayEdit
          mayEditTemplates={allowed}
          mayViewTemplates={allowed}
          mayViewCategories={false}
        />
      );
    }
    const page = renderPage(workbench(true));
    fireEvent.change(screen.getByLabelText(t('web.appearance_workbench_group')), {
      target: { value: 'message' },
    });
    expect(await screen.findByRole('checkbox', { name: body })).toBeVisible();
    page.rerender(workbench(false));
    expect(screen.queryByRole('checkbox', { name: body })).toBeNull();
    expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });
  it('previews the stored treatment and keeps unchanged buttons out of the shared write result', () => {
    const cleanup = { emoji: '🚀', edge: 'START' } as const;
    const next = { id: ID, fallback: '⚡', cleanup };
    const old = { id: OLD_ID, fallback: '🚀', cleanup };
    const config = {
      ...DEFAULT_BUTTON_EMOJI_APPEARANCE,
      inline: {
        'wallet.open': { mode: 'CUSTOM', icon: next },
        'catalog.open': { mode: 'CUSTOM', icon: old },
      },
    };
    const catalogBody = '🚀خرید‌ سرویس';
    const source = {
      settings: settingListResponseSchema.parse({
        settings: [setting({ key: BUTTON_SETTING, value: config, version: 5 })],
      }).settings,
      menu: undefined,
      slots: [],
      categoryIds: new Set<string>(),
      templates: [
        templateViewSchema.parse({
          key: 'bot.catalog.open_button',
          locale: 'fa',
          description: 'catalog button',
          format: 'PLAIN_TEXT',
          placeholders: [],
          maxLength: 64,
          body: catalogBody,
          defaultBody: catalogBody,
          overrideBody: null,
          source: 'DEFAULT',
          overrideSuppressed: false,
          version: null,
          revision: null,
          updatedAt: null,
          updatedByAdminId: null,
        }),
      ],
    };
    const targets = bulkAppearanceTargets(source, []).filter(({ id }) =>
      ['inline:wallet.open', 'inline:catalog.open'].includes(id),
    );
    const review = reviewBulkAppearance(source, targets, next);
    expect(review.perTarget).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'inline:wallet.open', unchanged: true }),
        expect.objectContaining({
          id: 'inline:catalog.open',
          before: 'خرید‌ سرویس',
          beforeIcon: OLD_ID,
          after: 'خرید‌ سرویس',
          afterIcon: ID,
          ordinary: `⚡ ${catalogBody}`,
          sample: true,
          unchanged: false,
        }),
      ]),
    );
    expect(review.changes).toEqual([
      expect.objectContaining({
        write: {
          kind: 'setting',
          key: BUTTON_SETTING,
          expectedVersion: 5,
          value: {
            ...config,
            inline: { ...config.inline, 'catalog.open': { mode: 'CUSTOM', icon: next } },
          },
        },
      }),
    ]);
    const unchangedOnly = targets.filter(({ id }) => id === 'inline:wallet.open');
    expect(reviewBulkAppearance(source, unchangedOnly, next).changes).toEqual([]);
  });

  it('blocks an open confirmation when eligibility or the reviewed revision changes', async () => {
    const menu = builderView();
    const label = menu.items.find(({ id }) => id === 'wallet')!.label;
    const api = stubApi([
      { url: '/appearance', body: { slots: [], bots: [], operatorTelegramBound: false } },
      { url: BOT_MENU_BUILDER_ROUTES.view, body: menu },
      { url: '/settings', body: { settings: [] } },
    ]);
    let queries: QueryClient | undefined;
    function Workbench({ missingIds }: { readonly missingIds: readonly string[] }) {
      queries = useQueryClient();
      return (
        <AppearanceWorkbench
          mode="bulk"
          mayEdit
          mayViewCategories={false}
          mayViewTemplates={false}
          mayEditTemplates={false}
          missingIds={missingIds}
        />
      );
    }
    const rendered = renderPage(<Workbench missingIds={[]} />, appearanceReviewSessionFixture());
    fireEvent.click(await screen.findByRole('checkbox', { name: label }));
    fireEvent.click(screen.getByText(t('web.appearance_direct_button_icon')));
    fireEvent.change(screen.getByLabelText(t('web.bc_custom_emoji_id')), {
      target: { value: `![⚡](tg://emoji?id=${ID})` },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.appearance_direct_apply') }));
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(t('web.appearance_workbench_review')) }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(t('web.appearance_workbench_apply')) }),
    );
    const confirmButton = () =>
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: t('web.appearance_workbench_apply'),
      });
    expect(confirmButton()).toBeEnabled();
    rendered.rerender(<Workbench missingIds={[ID]} />);
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(confirmButton());

    rendered.rerender(<Workbench missingIds={[]} />);
    expect(confirmButton()).toBeEnabled();
    act(() => {
      queries?.setQueryData(
        ['bot-menu-builder'],
        builderView({ draft: draftView({ version: 1, differsFromPublished: false }) }),
      );
    });
    await screen.findByText(t('web.appearance_workbench_bulk_stale'));
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(confirmButton());
    expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });
});
