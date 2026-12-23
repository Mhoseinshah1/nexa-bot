import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ExtraDevicesPage, everyPage } from '../../apps/web/src/pages/extra-devices';
import { resolve } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { panel, product, renderPage, stubApi } from './harness';

/**
 * The extra users / devices rate (WP-A5): an `ADD_DEVICES` service add-on, configured in
 * Persian, under the catalogue's own two permissions.
 *
 * What these cases protect is what an operator can get wrong without noticing: writing a
 * rate that is not per-user, scoping it to a panel that cannot apply it without being
 * told so, or drawing write controls for a role the server will refuse.
 */

const RATE = {
  id: '019250ab-cdef-7012-8345-6789abcdef77',
  kind: 'ADD_DEVICES',
  title: 'کاربر اضافه',
  status: 'ACTIVE',
  sortOrder: 0,
  trafficBytes: null,
  durationDays: null,
  maxQuantity: 3,
  panelId: null,
  productId: null,
  version: 2,
  priceAmount: '50000',
  priceCurrency: 'IRT',
  createdAt: '2026-09-10T12:30:00.000Z',
  updatedAt: '2026-09-11T12:30:00.000Z',
};

const routes = (rates: unknown[] = [RATE]) => [
  { url: '/service-addons?', body: { addons: rates, nextCursor: null } },
  { url: '/service-addons', body: { addon: RATE } },
  { url: '/panels', body: { panels: [panel()], nextCursor: null } },
  { url: '/products', body: { products: [product()], nextCursor: null } },
];

describe('the extra users / devices screen', () => {
  it('lists the per-user rate, and no longer narrates which panel types lack it (W5)', async () => {
    stubApi(routes());
    const { container } = renderPage(<ExtraDevicesPage denied={false} mayEdit={false} />);
    await screen.findByText('کاربر اضافه');

    expect(container.textContent).toContain('قیمت هر کاربر');
    expect(container.textContent).toContain('حداکثر قابل خرید');
    // W5: the «none supports it in this version» note is gone; the panel select says it.
    expect(container.textContent).not.toContain('هیچ‌یک از انواع پنل پشتیبانی‌شده');
    // A view-only role is given no write control at all.
    expect(container.textContent).not.toContain('تعرفهٔ جدید');
    expect(container.textContent).not.toContain('ویرایش');
    cleanup();
  });

  /*
   * Codex #2 on PR #102: a view-only role (the seeded observer holds `catalog.view` and
   * `panels.view`, not `catalog.edit`) reads a scoped rate by NAME. The label lists were
   * gated on edit access, so it read two raw ids.
   */
  it('names a scoped rate for a role that may only view it', async () => {
    const scoped = {
      ...RATE,
      panelId: String(panel()['id']),
      productId: String(product()['id']),
    };
    stubApi(routes([scoped]));
    const view = renderPage(<ExtraDevicesPage denied={false} mayEdit={false} mayViewPanels />);
    // The scope cell reads «panel / product», by name.
    await screen.findByText('Frankfurt A / پلن یک‌ماهه');
    expect(view.container.textContent ?? '').not.toContain(scoped.panelId);
    expect(view.container.textContent ?? '').not.toContain(scoped.productId);
    cleanup();
  });

  it('writes an ADD_DEVICES rate with a per-user price, a maximum and a scope', async () => {
    const api = stubApi(routes([]));
    renderPage(<ExtraDevicesPage denied={false} mayEdit mayViewPanels />);
    // W2: «افزودن» opens the editor in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: t('web.cb_add') }));
    await screen.findByText('تعرفهٔ جدید');
    // The panel list marks a panel whose adapter cannot raise a limit.
    await screen.findByText(/این پنل افزایش کاربر را پشتیبانی نمی‌کند/u);

    fireEvent.change(screen.getByLabelText('عنوان'), { target: { value: 'کاربر اضافه' } });
    fireEvent.change(screen.getByLabelText('قیمت هر کاربر'), { target: { value: '50000' } });
    fireEvent.change(screen.getByLabelText('حداکثر قابل خرید'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('پنل'), {
      target: { value: String(panel()['id']) },
    });
    fireEvent.click(screen.getByText('ذخیره'));

    await waitFor(() =>
      expect(
        api.calls.some((call) => call.method === 'POST' && call.url.endsWith('/service-addons')),
      ).toBe(true),
    );
    const write = api.calls.find((call) => call.method === 'POST')!;
    expect(write.body).toMatchObject({
      kind: 'ADD_DEVICES',
      title: 'کاربر اضافه',
      priceAmount: '50000',
      priceCurrency: 'IRT',
      maxQuantity: 4,
      trafficGb: null,
      durationDays: null,
      panelId: panel()['id'],
      productId: null,
    });
    cleanup();
  });

  it('refuses to save a maximum outside what one service may be sold', async () => {
    stubApi(routes([]));
    renderPage(<ExtraDevicesPage denied={false} mayEdit mayViewPanels />);
    // W2: «افزودن» opens the editor in a drawer.
    fireEvent.click(await screen.findByRole('button', { name: t('web.cb_add') }));
    await screen.findByText('تعرفهٔ جدید');
    fireEvent.change(screen.getByLabelText('عنوان'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('قیمت هر کاربر'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('حداکثر قابل خرید'), { target: { value: '21' } });
    expect((screen.getByText('ذخیره') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('حداکثر قابل خرید'), { target: { value: '0' } });
    expect((screen.getByText('ذخیره') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('حداکثر قابل خرید'), { target: { value: '20' } });
    expect((screen.getByText('ذخیره') as HTMLButtonElement).disabled).toBe(false);
    cleanup();
  });

  it('walks the rate list by its cursor, so a rate past the first page is reachable', async () => {
    /*
     * Codex review #1 on PR #97, C2: the page read the first hundred and ignored
     * `nextCursor`, so a later rate could be created and never seen or edited again.
     */
    const later = { ...RATE, id: '019250ab-cdef-7012-8345-6789abcdef78', title: 'تعرفهٔ دوم' };
    const api = stubApi([
      { url: '/service-addons?limit=10&kind', body: { addons: [RATE], nextCursor: 'c-2' } },
      { url: '/service-addons?limit=10&cursor=c-2', body: { addons: [later], nextCursor: null } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
      { url: '/products', body: { products: [product()], nextCursor: null } },
    ]);
    renderPage(<ExtraDevicesPage denied={false} mayEdit={false} />);
    await screen.findByText('کاربر اضافه');
    expect(screen.queryByText('تعرفهٔ دوم')).toBeNull();

    fireEvent.click(screen.getByText(t('web.page_next')));
    await screen.findByText('تعرفهٔ دوم');
    expect(api.calls.some((call) => call.url.includes('cursor=c-2'))).toBe(true);
    expect(screen.queryByText('کاربر اضافه')).toBeNull();

    // And back, to exactly the page it came from.
    fireEvent.click(screen.getByText(t('web.page_previous')));
    await screen.findByText('کاربر اضافه');
    cleanup();
  });

  it('offers every panel and product as a scope, past the first page of either', async () => {
    const far = panel({ id: '01a05e35-c9ad-7e93-bef3-1ed9b55292d9', name: 'Tehran Z' });
    stubApi([
      { url: '/service-addons?', body: { addons: [], nextCursor: null } },
      { url: '/panels?limit=100', body: { panels: [panel()], nextCursor: 'p-2' } },
      { url: '/panels?limit=100&cursor=p-2', body: { panels: [far], nextCursor: null } },
      { url: '/products', body: { products: [product()], nextCursor: null } },
    ]);
    renderPage(<ExtraDevicesPage denied={false} mayEdit mayViewPanels />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.cb_add') }));
    await screen.findByText(/Tehran Z/u);
    cleanup();
  });

  it('reads the scope lists until the last page, and refuses a repeated cursor', async () => {
    // Past fifty pages — the count the first helper stopped at, silently.
    let calls = 0;
    const all = await everyPage(async (cursor) => {
      calls += 1;
      const at = cursor === null ? 0 : Number(cursor);
      return { items: [at], nextCursor: at < 59 ? String(at + 1) : null };
    });
    expect(all).toHaveLength(60);
    expect(calls).toBe(60);

    await expect(
      everyPage(async (cursor) => ({ items: [cursor], nextCursor: 'same' })),
    ).rejects.toThrow(/already returned/u);
  });

  it('says so when a scope list could not be read whole', async () => {
    stubApi([
      { url: '/service-addons?', body: { addons: [], nextCursor: null } },
      { url: '/panels?limit=100', body: { panels: [panel()], nextCursor: 'p-2' } },
      { url: '/panels?limit=100&cursor=p-2', body: { panels: [], nextCursor: 'p-2' } },
      { url: '/products', body: { products: [product()], nextCursor: null } },
    ]);
    renderPage(<ExtraDevicesPage denied={false} mayEdit mayViewPanels />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.cb_add') }));
    await screen.findByText(/فهرست کامل پنل‌ها یا محصولات خوانده نشد/u);
    cleanup();
  });

  it('is routed at /extra-devices, under the catalogue permissions', () => {
    const route = { path: '/extra-devices', query: new URLSearchParams() };
    const viewer = resolve(route, ['catalog.view']);
    expect(viewer.title).toBe('حجم، زمان و کاربر اضافه');
  });
});

describe('the rate editor drawer (W2)', () => {
  it('opens a row in the drawer, asks before closing over a draft, and opens «افزودن» empty', async () => {
    stubApi(routes());
    renderPage(<ExtraDevicesPage denied={false} mayEdit mayViewPanels />);
    const cell = await screen.findByText('کاربر اضافه', { selector: 'td *, td' });
    expect(document.getElementById('xd-title')).toBeNull();
    fireEvent.click(
      within(cell.closest('tr') as HTMLElement).getByRole('button', {
        name: t('web.extra_devices_edit'),
      }),
    );
    const drawer = screen.getByRole('dialog', { name: t('web.extra_devices_editing') });
    const title = () => document.getElementById('xd-title') as HTMLInputElement;
    expect(title().value).toBe('کاربر اضافه');
    fireEvent.change(title(), { target: { value: 'پیش‌نویس' } });

    fireEvent.click(within(drawer).getByRole('button', { name: t('web.close') }));
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: t('web.unsaved_title') })).getByRole(
        'button',
        { name: t('web.unsaved_stay') },
      ),
    );
    expect(title().value).toBe('پیش‌نویس');

    fireEvent.click(within(drawer).getByRole('button', { name: t('web.close') }));
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: t('web.unsaved_title') })).getByRole(
        'button',
        { name: t('web.discard') },
      ),
    );
    await waitFor(() => expect(document.getElementById('xd-title')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: t('web.cb_add') }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('dialog', { name: t('web.extra_devices_new') })).toBeInTheDocument();
    expect(title().value).toBe('');
  });
});
