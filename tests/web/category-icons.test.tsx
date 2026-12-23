import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ProductCategoriesPage } from '../../apps/web/src/pages/product-categories';
import {
  canonicalCategoryIcons,
  invalidCategoryIcons,
} from '../../apps/web/src/pages/category-icons';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, setting, stubApi } from './harness';

/**
 * Phase 2 UX wave, Item 2 on the Web Admin: «آیکون دسته‌بندی‌ها» on the categories page. Each
 * category takes an optional premium icon BEFORE (a custom emoji id) and an optional ordinary
 * emoji AFTER; each can be added, changed and removed on its own; the save waits for valid
 * input and is ONE settings write with the version read; the preview marks the premium icon
 * and never fakes it.
 */

const VPN = '0190a5d6-1c2b-7e3f-8a4b-5c6d7e8f9a01';
const GAMING = '0190a5d6-1c2b-7e3f-8a4b-5c6d7e8f9a02';
const DELETED = '0190a5d6-1c2b-7e3f-8a4b-5c6d7e8f9aff';
const ICON = '5368324170671202286';

const category = (overrides: Record<string, unknown>) => ({
  id: VPN,
  name: 'VPN',
  description: null,
  emoji: null,
  status: 'ACTIVE',
  visibility: 'VISIBLE',
  sortOrder: 0,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  productCount: 1,
  ...overrides,
});

function api(options: { icons?: unknown; version?: number | null; invalid?: boolean } = {}) {
  return stubApi([
    {
      url: '/settings',
      body: {
        settings: [
          setting({
            key: 'bot.category_icons',
            value: options.icons ?? {},
            version: options.version ?? null,
            configures: null,
            storedValueInvalid: options.invalid ?? false,
          }),
          setting({ key: 'bot.category_colors', value: { [GAMING]: 'success' }, configures: null }),
          setting({ key: 'bot.inline_buttons', value: {}, configures: null }),
          setting({ key: 'bot.inline_button_icons', value: {}, configures: null }),
        ],
      },
    },
    {
      url: '/product-categories',
      body: {
        categories: [
          category({ id: GAMING, name: 'Gaming', emoji: '🎮', sortOrder: 2 }),
          category({ id: VPN, name: 'VPN', sortOrder: 1 }),
        ],
      },
    },
    {
      url: '/settings/bot.category_icons',
      body: {
        setting: setting({ key: 'bot.category_icons', value: {}, version: 9, configures: null }),
        changed: true,
      },
    },
  ]);
}

const page = (settingsEdit = true, settingsView = true) => (
  <ProductCategoriesPage
    denied={false}
    mayEdit
    maySettingsView={settingsView}
    maySettingsEdit={settingsEdit}
  />
);
/** V5: one category at a time, opened from its own cell in the list, in a drawer. */
const cell = (name: string, edit = true) =>
  screen.getByRole('button', { name: `${t(edit ? 'web.ci_edit' : 'web.ci_view')} ${name}` });
const open = async (name: string, edit = true) => {
  await screen.findByRole('button', {
    name: `${t(edit ? 'web.ci_edit' : 'web.ci_view')} ${name}`,
  });
  // The cells read the stored icons; the drawer shares that read.
  await waitFor(() => expect(cell(name, edit).textContent).not.toBe('…'));
  fireEvent.click(cell(name, edit));
  await waitFor(() => expect(panel()).not.toBeNull());
};
const panel = () => document.querySelector<HTMLElement>('#category-icons');
const inside = () => within(panel() as HTMLElement);
const before = () =>
  inside().getByLabelText(new RegExp(`^${t('web.ci_before_label')} —`)) as HTMLInputElement;
const after = () =>
  inside().getByLabelText(new RegExp(`^${t('web.ci_after_label')} —`)) as HTMLInputElement;
const previewText = () => inside().getByTestId('ci-preview-text').textContent;
const mark = () => inside().queryByTestId('ci-icon-mark');
const saveButton = () => screen.getByRole('button', { name: t('web.ci_save_one') });
const change = () =>
  fireEvent.click(screen.getByRole('button', { name: t('web.ci_change_category') }));
const pick = (name: string) =>
  fireEvent.click(inside().getByRole('button', { name: new RegExp(name, 'u') }));
const writes = (calls: ReturnType<typeof api>) =>
  calls.calls.filter((call) => call.url.endsWith('/settings/bot.category_icons'));

describe('«آیکون دسته‌بندی‌ها»', () => {
  it('opens a real category from its cell with both fields and Telegram’s limits, and its own colour', async () => {
    api();
    renderPage(page());
    await open('Gaming');
    expect(inside().getByText(t('web.ci_limits'))).toBeTruthy();
    expect(previewText()).toBe('🎮 Gaming');
    expect(mark()).toBeNull();
    expect(before().value).toBe('');
    expect(after().value).toBe('');
    // The preview keeps the category's colour.
    expect(inside().getByTestId('ci-preview').className).toMatch(/bb-style-success/);
  });

  it('shows stored before/after: a marker (never a fake emoji) and the after emoji in the label', async () => {
    api({ icons: { [VPN]: { before: ICON }, [GAMING]: { after: '🔥' } }, version: 3 });
    renderPage(page());
    await open('VPN');
    expect(before().value).toBe(ICON);
    expect(mark()?.textContent).toBe('✦');
    expect(previewText()).toBe('VPN');
    change();
    pick('Gaming');
    expect(previewText()).toBe('🎮 Gaming 🔥');
    expect(mark()).toBeNull();
  });

  it('adds both, removes one independently, and saves ONE write with the version read', async () => {
    const calls = api({
      icons: { [DELETED]: { after: '⭐' }, [GAMING]: { after: '🔥' } },
      version: 4,
    });
    renderPage(page());
    await open('VPN');
    fireEvent.change(before(), { target: { value: ` ${ICON} ` } });
    fireEvent.change(after(), { target: { value: '🇮🇷' } });
    expect(previewText()).toBe('VPN 🇮🇷');
    expect(mark()).not.toBeNull();
    expect(screen.getByText(t('web.ci_unsaved'))).toBeInTheDocument();
    // The after emoji goes by its own button; the before icon stays.
    fireEvent.click(
      inside().getByRole('button', {
        name: new RegExp(`^${t('web.ci_remove')} ${t('web.ci_after_label')}`),
      }),
    );
    expect(previewText()).toBe('VPN');
    expect(mark()).not.toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]?.body).toMatchObject({
      value: {
        [DELETED]: { after: '⭐' },
        [GAMING]: { after: '🔥' },
        [VPN]: { before: ICON },
      },
      expectedVersion: 4,
    });
  });

  it('removes one field by its own button, and asks before leaving a category with a draft', async () => {
    const calls = api({ icons: { [GAMING]: { after: '🔥' } }, version: 4 });
    renderPage(page());
    await open('Gaming');
    fireEvent.click(inside().getByRole('button', { name: new RegExp(`^${t('web.ci_remove')} `) }));
    expect(previewText()).toBe('🎮 Gaming');
    change();
    const question = screen.getByRole('alertdialog');
    fireEvent.click(within(question).getByRole('button', { name: t('web.unsaved_stay') }));
    expect(previewText()).toBe('🎮 Gaming');
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]?.body).toMatchObject({ value: {}, expectedVersion: 4 });
  });

  it('refuses an invalid id before saving, and draws no marker for it', async () => {
    const calls = api();
    renderPage(page());
    await open('VPN');
    fireEvent.change(before(), { target: { value: '12ab' } });
    expect(inside().getByRole('alert').textContent).toBe(t('web.ci_before_invalid'));
    expect(before()).toHaveAttribute('aria-invalid', 'true');
    expect(mark()).toBeNull();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(writes(calls)).toHaveLength(0);
  });

  it('refuses markup, text or an over-long after emoji before saving, and never previews it', async () => {
    api();
    renderPage(page());
    await open('VPN');
    for (const bad of ['<b>🔥</b>', 'hot', '🔥'.repeat(9)]) {
      fireEvent.change(after(), { target: { value: bad } });
      expect(inside().getByRole('alert').textContent).toBe(t('web.ci_after_invalid'));
      expect(previewText()).toBe('VPN');
      expect(saveButton()).toBeDisabled();
    }
    fireEvent.change(after(), { target: { value: '🔥' } });
    expect(inside().queryByRole('alert')).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it('offers no change without settings.edit, and is not drawn without settings.view', async () => {
    const calls = api({ icons: { [VPN]: { before: ICON } } });
    const view = renderPage(page(false));
    await open('VPN', false);
    expect(before()).toBeDisabled();
    expect(screen.queryByRole('button', { name: t('web.ci_save_one') })).toBeNull();
    expect(screen.getByText(t('web.ci_denied_edit'))).toBeInTheDocument();
    expect(calls.calls.every((call) => call.method === 'GET')).toBe(true);
    view.unmount();
    const without = api();
    renderPage(page(false, false));
    await screen.findAllByText('VPN');
    expect(panel()).toBeNull();
    expect(screen.queryByRole('button', { name: `${t('web.ci_view')} VPN` })).toBeNull();
    expect(without.calls.some((call) => call.url.endsWith('/settings'))).toBe(false);
  });

  it('repairs an unreadable stored value by saving over it', async () => {
    const calls = api({ icons: { nonsense: { before: 'x' } }, version: 2, invalid: true });
    renderPage(page());
    await open('VPN');
    await screen.findByText(t('web.ci_stored_invalid'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]?.body).toMatchObject({ value: {}, expectedVersion: 2 });
  });
});

describe('the draft helpers', () => {
  it('canonicalises: trims, drops empty fields and entries, sorts ids', () => {
    expect(
      canonicalCategoryIcons({
        [VPN]: { before: ` ${ICON}`, after: '' },
        [GAMING]: { before: '', after: '' },
      }),
    ).toEqual({ [VPN]: { before: ICON } });
  });

  it('names each invalid field', () => {
    expect(
      invalidCategoryIcons({
        [VPN]: { before: 'x', after: '🔥' },
        [GAMING]: { before: ICON, after: 'a' },
      }),
    ).toEqual([
      { id: VPN, field: 'before' },
      { id: GAMING, field: 'after' },
    ]);
  });
});
