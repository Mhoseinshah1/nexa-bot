import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { OrdersLandingPage, UnifiedOrdersPage } from '../../apps/web/src/pages/unified-orders';
import { renderPage, stubApi } from './harness';

const route = { path: '/orders', query: new URLSearchParams() };

describe('unified orders', () => {
  it('keeps the existing VPN list available to an operator with both permissions', async () => {
    stubApi([{ url: '/orders', body: { orders: [], nextCursor: null } }]);
    renderPage(
      <OrdersLandingPage
        route={{ path: '/orders', query: new URLSearchParams({ tab: 'vpn' }) }}
        mayViewDigital
        mayViewVpn
      />,
    );
    expect(await screen.findByRole('tab', { name: 'سفارش‌های VPN' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('links digital rows to their existing details without inventing private fields', async () => {
    const id = '019210ab-cdef-7012-8345-6789abcdef01';
    stubApi([
      {
        url: '/orders/unified',
        body: {
          orders: [
            {
              businessDomain: 'DIGITAL',
              order: { id, code: 'NEXA1234', state: 'PAID', createdAt: '2026-01-01T00:00:00.000Z' },
            },
          ],
          nextCursor: null,
        },
      },
    ]);
    const api = renderPage(<UnifiedOrdersPage route={route} />);
    const link = await screen.findByRole('link', { name: 'محصول دیجیتال' });
    expect(link).toHaveAttribute('href', `/virtual-services/orders/${id}`);
    expect(api.container.textContent).not.toContain('NEXA1234 تومان');
  });

  it('names a digital order, links its customer, and tells restricted from missing', async () => {
    const id = (n: number) => `019210ab-cdef-7012-8345-6789abcdef0${n}`;
    const row = (n: number, more: object) => ({
      businessDomain: 'DIGITAL',
      order: {
        id: id(n),
        code: `NEXA000${n}`,
        state: 'PAID',
        createdAt: '2026-01-01T00:00:00.000Z',
        ...more,
      },
    });
    const api = stubApi([
      {
        url: '/orders/unified',
        body: {
          orders: [
            row(1, {
              lineTitle: 'گیفت 25 واحدی',
              total: { amountMinor: '1250000', currency: 'IRT' },
              customer: { id: id(9), telegramUserId: '5551234567', username: null },
              restricted: [],
            }),
            row(2, { lineTitle: 'Office 365', restricted: ['TOTAL', 'CUSTOMER'] }),
            row(3, { lineTitle: null, restricted: [] }),
          ],
          nextCursor: null,
        },
      },
    ]);
    renderPage(<UnifiedOrdersPage route={route} />);
    const full = (await screen.findByRole('link', { name: 'گیفت ۲۵ واحدی' })).closest('tr')!;
    expect(full).toHaveTextContent('۱٬۲۵۰٬۰۰۰');
    expect(within(full).getByRole('link', { name: /5551234567/u })).toHaveAttribute(
      'href',
      `/users/${id(9)}`,
    );
    const restricted = screen.getByRole('link', { name: 'Office 365' }).closest('tr')!;
    expect(within(restricted).getAllByText('دسترسی محدود')).toHaveLength(2);
    const missing = screen
      .getByRole('link', { name: 'محصول دیجیتال · عنوان هنگام سفارش ثبت نشده است' })
      .closest('tr')!;
    expect(missing).toHaveTextContent('مبلغ ثبت نشده');
    expect(missing).toHaveTextContent('مشتری ثبت نشده');
    // One request for the list, none per row.
    expect(api.calls).toHaveLength(1);
  });
});
