import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SERVICE_ADDON_ROUTES } from '@nexa/contracts';
import { ResellerAddonPrices } from '../../apps/web/src/pages/reseller-addon-prices';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const resellerId = '019290ab-cdef-7012-8345-6789abcdef01';
const addonId = '019290ab-cdef-7012-8345-6789abcdef02';
const addonPath = `/resellers/${resellerId}/addon-prices`;

afterEach(() => vi.unstubAllGlobals());

it('previews an inherited price and requires review before saving an explicit zero', async () => {
  const api = stubApi([
    {
      url: SERVICE_ADDON_ROUTES.list,
      method: 'GET',
      body: {
        nextCursor: null,
        addons: [
          {
            id: addonId,
            title: 'بستهٔ پنج گیگابایت',
            kind: 'ADD_TRAFFIC',
            status: 'ACTIVE',
            sortOrder: 10,
            trafficBytes: '5368709120',
            durationDays: null,
            maxQuantity: null,
            panelId: null,
            productId: null,
            version: 1,
            priceAmount: '50000',
            priceCurrency: 'IRT',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ],
      },
    },
    {
      url: addonPath,
      method: 'GET',
      body: {
        items: [{ addonId, tier: { amountMinor: '30000', currency: 'IRT' }, individual: null }],
      },
    },
    { url: addonPath, method: 'POST', body: { updated: 1 } },
  ]);
  renderPage(
    <ResellerAddonPrices
      target={{ kind: 'individual', id: resellerId }}
      mayEdit
      onDirtyChange={() => {}}
    />,
  );
  const field = await screen.findByLabelText('بستهٔ پنج گیگابایت');
  expect(screen.getByText(t('web.addon_prices_inherited'))).toBeVisible();
  fireEvent.change(field, { target: { value: '۰' } });
  expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: t('web.addon_prices_review') }));
  expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: t('web.addon_prices_save') }));
  await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
  expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
    prices: [{ addonId, price: { amountMinor: '0', currency: 'IRT' }, authorizeZero: true }],
  });
});
