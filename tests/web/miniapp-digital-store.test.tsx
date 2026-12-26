import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniAppApi } from '../../apps/miniapp/src/api';
import { t } from '../../apps/miniapp/src/i18n/t';
import {
  DigitalCatalog,
  DigitalOrderDetail,
  DigitalOrders,
} from '../../apps/miniapp/src/screens/digital-store';

const state = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../apps/miniapp/src/app', () => ({ useApp: () => state.ctx }));

const bot = '01900000-0000-7000-8000-00000000a001';
const category = '01900000-0000-7000-8000-00000000a002';
const product = '01900000-0000-7000-8000-00000000a003';
const variant = '01900000-0000-7000-8000-00000000a004';
const orderId = '01900000-0000-7000-8000-00000000a005';
const allocation = '01900000-0000-7000-8000-00000000a006';
const amount = { amountMinor: '3200', currency: 'IRT' };
const summary = {
  id: orderId,
  orderCode: 'ABCDEFGH',
  product: 'محصول آزمایشی',
  variant: 'گونهٔ آزمایشی',
  quantity: 1,
  state: 'PAID',
  total: amount,
  createdAt: '2026-12-21T00:00:00Z',
  fulfillment: 'DELIVERED',
};

function setup(payload: (url: URL) => unknown) {
  sessionStorage.setItem(`nexa.miniapp.session.${bot}`, 'synthetic-session');
  const navigate = vi.fn();
  state.ctx = { navigate, api: new MiniAppApi(bot) };
  const fetch = vi.fn(async (url: string) =>
    Response.json(payload(new URL(url, 'https://fixture.invalid'))),
  );
  vi.stubGlobal('fetch', fetch);
  return { navigate, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('the Mini App digital storefront and owned orders', () => {
  it('navigates through actual catalog responses and carries the selected parent', async () => {
    const { navigate, fetch } = setup((url) => {
      const kind = url.searchParams.get('kind');
      const parent = url.searchParams.get('parentId');
      let items: readonly unknown[] = [];
      if (kind === 'category' && parent === null)
        items = [{ id: category, title: 'دستهٔ آزمایشی', price: null }];
      if (kind === 'product' && parent === category)
        items = [{ id: product, title: summary.product, price: null }];
      if (kind === 'variant' && parent === product)
        items = [{ id: variant, title: summary.variant, price: amount }];
      return { enabled: true, items, next: null };
    });
    const { rerender } = render(<DigitalCatalog category={null} product={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'دستهٔ آزمایشی' }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'digital-catalog', category });
    rerender(<DigitalCatalog category={category} product={null} />);
    fireEvent.click(await screen.findByRole('button', { name: summary.product }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'digital-catalog', product });
    rerender(<DigitalCatalog category={null} product={product} />);
    expect(await screen.findByText(summary.variant)).toBeInTheDocument();
    expect(fetch.mock.calls.map(([url]) => url)).toContain(
      '/miniapp/api/v1/digital-catalog?kind=variant&parentId=' + product,
    );
  });

  it('shows a closed catalog while an owned paid order and its delivery stay accessible', async () => {
    const { navigate, fetch } = setup((url) => {
      if (url.pathname.endsWith('/digital-catalog'))
        return { enabled: false, items: [], next: null };
      if (url.pathname.endsWith('/digital-orders')) return { items: [summary], next: null };
      if (url.pathname.endsWith('/reveal')) return { code: 'synthetic-delivery' };
      return { ...summary, allocations: [allocation], nextAllocation: null };
    });
    const { rerender } = render(<DigitalCatalog category={null} product={null} />);
    expect(await screen.findByText(t('miniapp.digital_catalog_closed'))).toBeInTheDocument();
    rerender(<DigitalOrders />);
    fireEvent.click(await screen.findByRole('button', { name: t('miniapp.digital_order_detail') }));
    expect(navigate).toHaveBeenLastCalledWith({ name: 'digital-order', orderId });
    rerender(<DigitalOrderDetail orderId={orderId} />);
    expect(await screen.findByText(summary.orderCode)).toBeInTheDocument();
    expect(screen.queryByText(orderId)).toBeNull();
    expect(screen.queryByText(allocation)).toBeNull();
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/reveal'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: t('miniapp.digital_delivery_reveal') }));
    expect(await screen.findByText('synthetic-delivery')).toBeInTheDocument();
    expect(fetch.mock.calls.map(([url]) => url)).toContain(
      `/miniapp/api/v1/digital-orders/${orderId}/allocations/${allocation}/reveal`,
    );
  });
});
