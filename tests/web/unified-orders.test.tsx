import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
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
});
