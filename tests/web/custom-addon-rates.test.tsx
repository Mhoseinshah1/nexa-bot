import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { CustomAddonRates } from '../../apps/web/src/pages/custom-addon-rates';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/** W01: the owner's rate per GB and per day. Figures here are fixtures. */
const RATE = {
  id: '019250ab-cdef-7012-8345-6789abcdef10',
  version: 3,
  kind: 'TRAFFIC',
  title: 'گیگ دلخواه',
  active: true,
  panelId: null,
  productId: null,
  unitPriceMinor: '3000',
  currency: 'IRT',
  min: 5,
  max: 100,
  step: 5,
  updatedAt: '2026-12-22T10:00:00.000Z',
};
const routes = (rates: unknown[]) => [
  { url: '/service-addon-rates', method: 'POST', body: RATE },
  { url: '/service-addon-rates', body: { rates } },
  { url: '/panels', body: { panels: [], nextCursor: null } },
  { url: '/products', body: { products: [], nextCursor: null } },
];
const section = (mayEdit = true) => (
  <CustomAddonRates kind="TRAFFIC" denied={false} mayEdit={mayEdit} mayViewPanels />
);
const field = (key: Parameters<typeof t>[0]) =>
  screen.getByLabelText(new RegExp(`^${t(key)}`, 'u'));

describe('the custom amount rates', () => {
  it('a new rate suggests no figure, starts off, and is written as typed', async () => {
    const api = stubApi(routes([]));
    renderPage(section());
    await screen.findByText(t('web.addon_rate_empty'));
    fireEvent.click(screen.getByRole('button', { name: t('web.addon_rate_new') }));
    const save = await screen.findByRole('button', { name: t('web.extra_devices_save') });
    for (const key of ['price_gb', 'min', 'max', 'step'] as const) {
      expect((field(`web.addon_rate_${key}`) as HTMLInputElement).value).toBe('');
    }
    const type = (key: Parameters<typeof t>[0], value: string) =>
      fireEvent.change(field(key), { target: { value } });
    type('web.extra_devices_rate_title', 'گیگ');
    type('web.addon_rate_price_gb', '3000');
    type('web.addon_rate_min', '5');
    type('web.addon_rate_max', '12');
    type('web.addon_rate_step', '5');
    // 12 is not reached from 5 in steps of 5.
    expect((save as HTMLButtonElement).disabled).toBe(true);
    type('web.addon_rate_max', '15');
    fireEvent.click(save);
    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    expect(api.calls.find((call) => call.method === 'POST')!.body).toMatchObject({
      kind: 'TRAFFIC',
      active: false,
      unitPriceMinor: '3000',
      min: 5,
      max: 15,
      step: 5,
      panelId: null,
      productId: null,
      current: null,
    });
    cleanup();
  });

  it('an edit names the version it read; a viewer gets no buttons', async () => {
    const api = stubApi(routes([RATE]));
    renderPage(section());
    fireEvent.click(await screen.findByRole('button', { name: t('web.addon_rate_edit') }));
    fireEvent.change(field('web.addon_rate_price_gb'), { target: { value: '3500' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.extra_devices_save') }));
    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    expect(api.calls.find((call) => call.method === 'POST')!.body).toMatchObject({
      unitPriceMinor: '3500',
      current: { id: RATE.id, version: 3 },
    });
    cleanup();
    stubApi(routes([RATE]));
    renderPage(section(false));
    await screen.findByText('گیگ دلخواه');
    expect(screen.queryByRole('button', { name: t('web.addon_rate_edit') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.addon_rate_new') })).toBeNull();
    cleanup();
  });
});
