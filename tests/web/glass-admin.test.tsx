import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { GiftCardBatchWire, LuckyWheelConfig, LuckyWheelPrize } from '@nexa/contracts';
import { NAV } from '../../apps/web/src/nav';
import { GiftCardDownloads } from '../../apps/web/src/pages/gift-card-downloads';
import { ReferrerLookup } from '../../apps/web/src/pages/referrer-lookup';
import { WheelPreview } from '../../apps/web/src/pages/wheel-preview';
import { navigate, useRoute } from '../../apps/web/src/router';
import { tuckedColumns } from '../../apps/web/src/ui/column-fit';
import { foldText } from '../../apps/web/src/ui/search-text';
import { buildXlsx, parseCsv } from '../../apps/web/src/ui/xlsx';
import { Favorites, Workspace } from '../../apps/web/src/workspace';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/** The parts the glass redesign (V5) added, each held to what it may and may not do. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the workbook writer', () => {
  it('reads back a fully quoted CSV: quotes, commas and line breaks inside a cell', () => {
    const csv = '\uFEFF"code","note"\r\n"A-1","one, two"\r\n"B-2","say ""hi""\nagain"\r\n';
    expect(parseCsv(csv)).toEqual([
      ['code', 'note'],
      ['A-1', 'one, two'],
      ['B-2', 'say "hi"\nagain'],
    ]);
  });

  it('writes every text as a string cell, so nothing in it can run as a formula', () => {
    const book = text(buildXlsx('کدها', [['=1+1', '+cmd', '@x', '<b>&"'], [12]]));
    expect(book).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1</t>');
    expect(book).toContain('&lt;b&gt;&amp;&quot;');
    expect(book).toContain('<c r="A2"><v>12</v></c>');
    expect(book).not.toContain('<f>');
    expect(book).toContain('rightToLeft="1"');
  });

  it('is a ZIP whose directory names each part once', () => {
    const bytes = buildXlsx('s', [['a']]);
    expect(text(bytes.slice(0, 2))).toBe('PK');
    const end = new DataView(bytes.buffer, bytes.length - 22);
    expect(end.getUint32(0, true)).toBe(0x06054b50);
    expect(end.getUint16(10, true)).toBe(5);
  });
});

describe('a gift-card batch’s files', () => {
  const batch = (exportAvailableUntil: string | null) =>
    ({ id: '01a07000-0000-7000-8000-0000000000aa', exportAvailableUntil }) as GiftCardBatchWire;

  it('offers neither file once the server no longer has the codes', () => {
    renderPage(<GiftCardDownloads batch={batch(null)} />);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('builds the workbook from the server’s own export, and holds the same codes', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown) => {
        calls.push(String(input));
        return Promise.resolve(new Response('"code"\r\n"REAL-CODE-1"\r\n', { status: 200 }));
      }),
    );
    const files: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (file: Blob) => (files.push(file), 'blob:x'),
        revokeObjectURL: () => undefined,
      }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderPage(<GiftCardDownloads batch={batch('2030-01-01T00:00:00.000Z')} />);
    const csv = screen.getByRole('link', { name: t('web.gift_cards_download') });
    fireEvent.click(screen.getByRole('button', { name: t('web.gift_cards_download_excel') }));
    await waitFor(() => expect(files).toHaveLength(1));
    // One export route, the one the CSV link opens.
    expect(calls).toEqual([csv.getAttribute('href')]);
    const bytes = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(files[0]!);
    });
    expect(bytes).toContain('REAL-CODE-1');
  });

  it('shows the server’s refusal and writes no file', async () => {
    stubApi([
      {
        url: '/export',
        status: 403,
        body: {
          error: {
            kind: 'FORBIDDEN',
            code: 'access.permission_denied',
            message: 'no',
            correlationId: 'ref-1',
          },
        },
      },
    ]);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    renderPage(<GiftCardDownloads batch={batch('2030-01-01T00:00:00.000Z')} />);
    fireEvent.click(screen.getByRole('button', { name: t('web.gift_cards_download_excel') }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ref-1');
    expect(click).not.toHaveBeenCalled();
  });
});

describe('finding a referrer', () => {
  const ID = '019210ab-cdef-7012-8345-6789abcdef01';
  function Lookup({ may }: { may: boolean }) {
    return <ReferrerLookup route={useRoute()} mayFindCustomers={may} />;
  }
  beforeEach(() => navigate('/referrals', { replace: true }));

  it('resolves a Telegram id through the customers list, and filters by the id it returned', async () => {
    const api = stubApi([{ url: '/users?', body: { customers: [], nextCursor: null } }]);
    renderPage(<Lookup may />);
    fireEvent.change(screen.getByLabelText(t('web.referrer_telegram_id')), {
      target: { value: '۵۵۵۱۲۳۴۵۶۷' },
    });
    expect(api.calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: t('web.referrer_find') }));
    // Nobody by that id is said as such; no referrer is made up and no filter is applied.
    expect(await screen.findByText(t('web.referrer_not_found'))).toBeInTheDocument();
    expect(api.calls[0]!.url).toContain('telegramUserId=5551234567');
    expect(window.location.search).toBe('');
  });

  it('asks nothing about customers without users.view, and still takes the internal id', async () => {
    const api = stubApi([]);
    renderPage(<Lookup may={false} />);
    const box = screen.getByLabelText(t('web.referrals_filter_referrer'));
    fireEvent.change(box, { target: { value: '5551234567' } });
    expect(screen.getByRole('button', { name: t('web.referrer_find') })).toBeDisabled();
    fireEvent.change(box, { target: { value: ID } });
    await waitFor(() => expect(window.location.search).toBe(`?referrerId=${ID}`));
    expect(api.calls).toHaveLength(0);
  });
});

describe('the wheel’s preview animation', () => {
  const prize = (n: number, chanceBps: number) =>
    ({
      id: `01a07000-0000-7000-8000-00000000000${String(n)}`,
      title: `جایزهٔ ${String(n)}`,
      kind: 'NONE',
      chanceBps,
      enabled: true,
    }) as LuckyWheelPrize;
  const config = { enabled: false, audience: 'ADMINS_ONLY', animationMs: 0 } as LuckyWheelConfig;
  const spin = () => screen.getByRole('button');

  it('keeps the SVG pivot in CSS and stops at each selected midpoint', async () => {
    const weights = [3636, 909, 2182, 909, 364, 545, 364, 182, 364, 145, 36, 182, 109, 55, 18];
    const api = stubApi([]);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    renderPage(<WheelPreview rows={weights.map((w, i) => prize(i + 1, w))} config={config} />);
    const random = vi.spyOn(Math, 'random');
    let start = 0;
    for (const [i, weight] of weights.entries()) {
      const mid = (start + weight / 2) / 10000;
      random.mockReturnValue(mid);
      fireEvent.click(spin());
      await waitFor(() => expect(spin()).toBeEnabled());
      const transform = document.querySelector('.gr-rotor')?.getAttribute('transform');
      expect(transform).toMatch(/^rotate\([0-9.]+\)$/u);
      expect(Number(transform?.slice(7, -1)) % 360).toBeCloseTo(360 - mid * 360);
      expect(document.querySelector('.gr-win')).toHaveTextContent(prize(i + 1, weight).title);
      start += weight;
    }
    expect(api.calls).toEqual([]);
  });

  it('sends no request, and says the server decides the real prize', async () => {
    const api = stubApi([]);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    renderPage(<WheelPreview rows={[prize(1, 4000), prize(2, 6000)]} config={config} />);
    expect(screen.getByText(t('web.wheel_preview_note'))).toBeInTheDocument();
    fireEvent.click(spin());
    expect(
      await screen.findByText(new RegExp(`^${t('web.wheel_preview_stopped_on')}`, 'u')),
    ).toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });

  it('does not turn for a set whose chances are not a whole', () => {
    renderPage(<WheelPreview rows={[prize(1, 4000)]} config={config} />);
    expect(spin()).toBeDisabled();
    expect(screen.getByText(t('web.wheel_preview_invalid'))).toBeInTheDocument();
  });
});

describe('the workspace preferences', () => {
  const KEY = 'nexa.workspace.v1:test';
  const show = (entries = NAV) =>
    renderPage(
      <Workspace entries={entries} path="/" scope="test">
        <Favorites />
      </Workspace>,
    );

  it('never offers a page the session may not open, even one pinned before', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ pins: ['/users', '/payments', '//evil'] }));
    show(NAV.filter((entry) => entry.path !== '/payments'));
    expect(screen.getByText(t('web.workspace_pin_users'))).toBeInTheDocument();
    expect(screen.queryByText(t('web.workspace_pin_payments'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('web.workspace_pins_edit') }));
    expect(
      within(screen.getByRole('dialog')).queryByRole('button', {
        name: new RegExp(t('web.nav_payments'), 'u'),
      }),
    ).toBeNull();
  });

  it('falls back to its defaults over a stored value of any shape', () => {
    for (const stored of ['{', '[]', '7', '{"pins":7,"tables":[1]}']) {
      window.localStorage.setItem(KEY, stored);
      const view = show();
      expect(screen.getByText(t('web.workspace_pin_users')), stored).toBeInTheDocument();
      view.unmount();
    }
  });

  it('keeps a changed pin for this scope only', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: t('web.workspace_pins_edit') }));
    const users = within(screen.getByRole('dialog')).getAllByRole('button', { pressed: true })[0]!;
    fireEvent.click(users);
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toHaveProperty('pins');
    expect(window.localStorage).toHaveLength(1);
  });
});

describe('small rules the lists share', () => {
  it('tucks columns only where the list and its width say so, and none before it is measured', () => {
    const keys = ['basis', 'scope', 'percent', 'promised'];
    expect([...tuckedColumns('/referrals', keys, 0)]).toEqual([]);
    expect([...tuckedColumns('/referrals', keys, 1200)]).toEqual([]);
    expect([...tuckedColumns('/referrals', keys, 1000)]).toEqual(['scope', 'reversed']);
    expect([...tuckedColumns('/users', keys, 300)]).toEqual([]);
  });

  it('finds a word whatever keyboard typed it', () => {
    expect(foldText('كيف پول ۱۲')).toBe(foldText('کیف پول 12'));
  });
});
