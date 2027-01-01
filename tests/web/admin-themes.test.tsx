import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import {
  PRESETS,
  luminance,
  paletteVariables,
  pigment,
  readableShade,
} from '../../apps/web/src/appearance/palettes';
import { runtimeCss } from '../../apps/web/src/appearance/runtime-vars';
import {
  DEFAULT_APPEARANCE,
  appearanceKey,
  changeAppearance,
  currentAppearance,
  openAppearance,
  openDeviceAppearance,
  parseAppearance,
  watchAppearance,
} from '../../apps/web/src/appearance/store';
import { appearanceCode, readAppearanceCode } from '../../apps/web/src/appearance/transfer';
import { dismissUndo } from '../../apps/web/src/appearance/undo';
import { UndoNotice } from '../../apps/web/src/appearance/controls';
import { AppearanceQuick } from '../../apps/web/src/appearance/quick-panel';
import { AdminThemesPage } from '../../apps/web/src/pages/admin-themes';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/** «ظاهر و قالب‌ها» (R11): palettes, per-account storage, transfer, and undo from both panels. */
const HOST = window.location.host;
const stored = (scope: string) => parseAppearance(localStorage.getItem(appearanceKey(scope)));
const named = (key: Parameters<typeof t>[0]) => t('web.ap_done_palette').replace('{name}', t(key));

beforeEach(() => {
  localStorage.clear();
  openDeviceAppearance();
  openAppearance(`${HOST}:one`);
});
afterEach(() => {
  act(() => dismissUndo());
  openDeviceAppearance();
  localStorage.clear();
});

const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

describe('palette colours', () => {
  it('carry white text by day and near-black text by night at every intensity', () => {
    const night = luminance('#0c111c');
    for (const preset of PRESETS)
      for (let strength = 0; strength <= 100; strength += 5) {
        expect(contrast(1, luminance(pigment(preset.day, false, strength)))).toBeGreaterThan(4.5);
        expect(contrast(night, luminance(pigment(preset.night, true, strength)))).toBeGreaterThan(
          4.5,
        );
      }
  });

  it('adjust any custom colour until it is readable, and leave a readable one alone', () => {
    for (const hex of ['#FFFFFF', '#FFFF00', '#000000', '#808080', '#00FF00']) {
      expect(contrast(1, luminance(readableShade(hex, false)))).toBeGreaterThan(4.5);
      expect(contrast(luminance('#0c111c'), luminance(readableShade(hex, true)))).toBeGreaterThan(
        4.5,
      );
    }
    expect(readableShade('#265bd6', false)).toBe('#265bd6');
  });

  it('write nothing but numbers and checked colours into the runtime sheet', () => {
    expect(runtimeCss([paletteVariables('azure', '#3666C9', 50)])).toContain('--ap-day:#');
    expect(runtimeCss([{ '--ap-day': 'red;}body{display:none', '--x y': '1px' }])).toBe(
      ':root[data-theme]{}',
    );
  });
});

describe('the stored look', () => {
  it('belongs to one administrator of one shop', () => {
    changeAppearance({ palette: 'rose', menu: 'classic' });
    openAppearance(`${HOST}:two`);
    expect(currentAppearance().palette).toBe('azure');
    expect(currentAppearance().menu).toBe('tasks');
    openAppearance('shop.example:one');
    expect(currentAppearance().palette).toBe('azure');
    openAppearance(`${HOST}:one`);
    expect(currentAppearance()).toMatchObject({ palette: 'rose', menu: 'classic' });
  });

  it('keeps the dark or light theme chosen before palettes existed', () => {
    localStorage.clear();
    localStorage.setItem('nexa.theme', 'dark');
    openDeviceAppearance();
    openAppearance(`${HOST}:old`);
    expect(currentAppearance()).toMatchObject({ mode: 'dark', palette: 'azure', menu: 'tasks' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('refuses a damaged record whole', () => {
    const good = JSON.stringify(DEFAULT_APPEARANCE);
    expect(parseAppearance(good)).not.toBeNull();
    for (const raw of [
      '{',
      'null',
      '[]',
      good.replace('azure', 'neon'),
      good.replace('#3666C9', 'red'),
      good.replace('"strength":50', '"strength":"50"'),
      good.replace('tasks', 'other'),
    ])
      expect(parseAppearance(raw)).toBeNull();
  });

  it('follows a change made in another tab and drops an undo that would no longer be true', () => {
    const stop = watchAppearance();
    renderPage(<UndoNotice place="dock" />);
    const key = appearanceKey(`${HOST}:one`);
    localStorage.setItem(key, JSON.stringify({ ...DEFAULT_APPEARANCE, palette: 'jade' }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    expect(document.documentElement.getAttribute('data-palette')).toBe('jade');
    expect(screen.queryByRole('button', { name: t('web.ap_undo') })).toBeNull();
    stop();
  });
});

describe('the transfer code', () => {
  it('carries the visual settings and nothing else, there and back', () => {
    const look = { ...DEFAULT_APPEARANCE, palette: 'custom' as const, recent: ['#112233'] };
    const code = appearanceCode(look);
    expect(code).toBe('NEXA9-custom-3666C9-50-1-system-1');
    const { recent: _recent, performance: _local, ...visual } = look;
    expect(readAppearanceCode(` ${code.toLowerCase()} `)).toEqual(visual);
  });

  it.each([
    '',
    'NEXA9-azure-3666C9-50-1-system',
    'NEXA9-neon-3666C9-50-1-system-1',
    'NEXA9-azure-3666C-50-1-system-1',
    'NEXA9-azure-3666C9-52-1-system-1',
    'NEXA9-azure-3666C9-105-1-system-1',
    'NEXA9-azure-3666C9-50-2-system-1',
    'NEXA9-azure-3666C9-50-1-sepia-1',
    'NEXA9-azure-3666C9-50-1-system-1;--x:1',
  ])('refuses %j', (code) => {
    expect(readAppearanceCode(code)).toBeNull();
  });

  it('changes nothing for an invalid code, and is undone after a valid one', async () => {
    stubApi([]);
    renderPage(
      <>
        <UndoNotice place="dock" />
        <AdminThemesPage />
      </>,
    );
    const before = currentAppearance();
    const opener = screen.getByRole('button', { name: t('web.ap_transfer') });
    opener.focus();
    fireEvent.click(opener);
    const field = await screen.findByLabelText(t('web.ap_transfer_other'));
    fireEvent.change(field, { target: { value: 'NEXA9-rose-xx' } });
    expect(screen.getByRole('alert')).toHaveTextContent(t('web.ap_transfer_invalid'));
    expect(screen.getByRole('button', { name: t('web.ap_transfer_apply') })).toBeDisabled();
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    expect(currentAppearance()).toEqual(before);

    fireEvent.change(field, { target: { value: 'NEXA9-rose-112233-75-0-dark-0' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_transfer_apply') }));
    expect(currentAppearance()).toMatchObject({ palette: 'rose', strength: 75, menu: 'classic' });
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_undo') }));
    expect(currentAppearance()).toEqual(before);
  });
});

describe('undo', () => {
  it('takes back a whole walk of the slider by arrow keys', () => {
    stubApi([]);
    renderPage(
      <>
        <UndoNotice place="dock" />
        <AdminThemesPage />
      </>,
    );
    const slider = screen.getByRole('slider', { name: t('web.ap_strength') });
    const start = currentAppearance().strength;
    for (const step of [5, 10, 15])
      fireEvent.change(slider, { target: { value: String(start - step) } });
    expect(currentAppearance().strength).toBe(start - 15);
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_undo') }));
    expect(currentAppearance().strength).toBe(start);
  });

  it('returns from the page and from the quick panel, reset included', () => {
    stubApi([]);
    renderPage(
      <>
        <AppearanceQuick path="/admin-themes" />
        <UndoNotice place="dock" />
        <AdminThemesPage />
      </>,
    );
    fireEvent.click(screen.getByRole('radio', { name: t('web.ap_palette_violet') }));
    expect(screen.getByText(named('web.ap_palette_violet'))).toBeInTheDocument();
    expect(currentAppearance().palette).toBe('violet');
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_reset') }));
    expect(currentAppearance().palette).toBe('azure');
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_undo') }));
    expect(currentAppearance().palette).toBe('violet');

    fireEvent.click(screen.getByRole('button', { name: t('web.nav_admin_themes') }));
    const panel = screen.getByRole('region', { name: t('web.ap_quick') });
    fireEvent.click(within(panel).getByRole('button', { name: t('web.ap_palette_dune') }));
    expect(within(panel).getByText(named('web.ap_palette_dune'))).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: t('web.ap_undo') }));
    expect(currentAppearance().palette).toBe('violet');
    expect(stored(`${HOST}:one`)?.palette).toBe('violet');
  });

  it('is still offered after twenty seconds and gives the focus back', () => {
    vi.useFakeTimers();
    renderPage(
      <>
        <AppearanceQuick path="/" />
        <UndoNotice place="inline" />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: t('web.nav_admin_themes') }));
    const jade = screen.getByRole('button', { name: t('web.ap_palette_jade') });
    jade.focus();
    fireEvent.click(jade);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    const panel = screen.getByRole('region', { name: t('web.ap_quick') });
    const undo = within(panel).getByRole('button', { name: t('web.ap_undo') });
    undo.focus();
    fireEvent.click(undo);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(document.activeElement).toBe(jade);
    vi.useRealTimers();
  });

  it('is dismissed by its own button', () => {
    renderPage(<UndoNotice place="inline" />);
    expect(screen.queryByRole('button', { name: t('web.ap_undo') })).toBeNull();
    renderPage(<AdminThemesPage />);
    fireEvent.click(screen.getByRole('switch', { name: t('web.ap_artwork') }));
    fireEvent.click(screen.getByRole('button', { name: t('web.ap_undo_close') }));
    expect(screen.queryByRole('button', { name: t('web.ap_undo') })).toBeNull();
    expect(currentAppearance().artwork).toBe(false);
  });
});

it('keeps the rendering mode local to this account and device, independent of palette and menu', () => {
  const { performance: _old, ...legacy } = DEFAULT_APPEARANCE;
  expect(parseAppearance(JSON.stringify(legacy))).toEqual(DEFAULT_APPEARANCE);
  expect(parseAppearance(JSON.stringify({ ...legacy, performance: 'invalid' }))?.performance).toBe(
    'auto',
  );
  changeAppearance({ palette: 'rose', menu: 'classic' });
  renderPage(<AdminThemesPage />);
  for (const id of ['light', 'max', 'full', 'auto', 'light'] as const) {
    const choice = screen.getByRole('radio', { name: t(`web.ap_perf_${id}`) });
    fireEvent.click(choice);
    expect(choice).toBeChecked();
    expect(document.documentElement.dataset['performance']).toBe(id);
    expect(stored(`${HOST}:one`)).toMatchObject({
      palette: 'rose',
      menu: 'classic',
      performance: id,
    });
  }
  act(() => openAppearance(`${HOST}:two`));
  expect(currentAppearance().performance).toBe('auto');
  act(() => openAppearance(`${HOST}:one`));
  expect(currentAppearance().performance).toBe('light');
});
