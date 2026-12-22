import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_PREFIX, DIGITAL_INVENTORY_PATH, type PermissionKey } from '@nexa/contracts';
import { NAV, navPermitted, resolve } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const URL = `${API_PREFIX}${DIGITAL_INVENTORY_PATH}`;
const PATH = '/virtual-services/overview';

function overview(permissions: readonly PermissionKey[]) {
  return renderPage(
    <>{resolve({ path: PATH, query: new URLSearchParams() }, permissions).element}</>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('digital administration overview', () => {
  it('refuses direct access without any digital read permission', () => {
    const api = stubApi([]);
    overview(['orders.view']);
    expect(screen.getByText(t('web.no_permission'))).toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });

  it('links only to accepted destinations the operator can read and makes no stock request', () => {
    const api = stubApi([]);
    overview(['digital.catalog.view', 'digital.receipts.view', 'orders.view']);
    const links = within(
      screen.getByRole('navigation', { name: t('web.navgroup_virtual_services') }),
    )
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
    expect(links).toEqual([
      '/virtual-services/categories',
      '/virtual-services/products',
      '/virtual-services/forms',
      '/virtual-services/payment-receipts',
    ]);
    expect(api.calls).toEqual([]);
  });

  it('lets operators with settings access navigate to the support shortcut without reading orders or stock', () => {
    const api = stubApi([]);
    const permissions = ['settings.view'] as const;
    const overviewEntry = NAV.find(({ id }) => id === 'digital-overview');
    expect(overviewEntry && navPermitted(overviewEntry, permissions)).toBe(true);

    overview(permissions);
    const shortcuts = within(
      screen.getByRole('navigation', { name: t('web.navgroup_virtual_services') }),
    );
    expect(shortcuts.getAllByRole('link')).toHaveLength(1);
    expect(shortcuts.getByRole('link')).toHaveAttribute('href', '/virtual-services/support');
    expect(api.calls).toEqual([]);
  });

  it('surfaces the same operator shortcuts on the home dashboard without requesting stock', () => {
    const api = stubApi([]);
    renderPage(
      <>
        {resolve({ path: '/', query: new URLSearchParams() }, ['digital.inventory.view']).element}
      </>,
    );
    const shortcuts = within(
      screen.getByRole('navigation', { name: t('web.navgroup_virtual_services') }),
    );
    expect(shortcuts.getAllByRole('link')).toHaveLength(1);
    expect(shortcuts.getByRole('link')).toHaveAttribute('href', '/virtual-services/inventory');
    expect(api.calls.some(({ url }) => url === URL)).toBe(false);
  });

  it('shows server-provided stock values for an authorized reader', async () => {
    const api = stubApi([
      {
        url: URL,
        method: 'GET',
        body: {
          variants: [
            {
              id: '01900000-0000-7000-8000-000000000001',
              productTitle: 'آزمایشی',
              title: 'اول',
              availableCount: 9,
            },
            {
              id: '01900000-0000-7000-8000-000000000002',
              productTitle: 'آزمایشی',
              title: 'دوم',
              availableCount: 3,
            },
            {
              id: '01900000-0000-7000-8000-000000000003',
              productTitle: 'آزمایشی',
              title: 'سوم',
              availableCount: 0,
            },
          ],
        },
      },
    ]);
    overview(['digital.inventory.view']);
    expect(await screen.findByText('9')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(api.calls.map((call) => call.method)).toEqual(['GET']);
  });

  it('keeps the destinations available on a stock refusal without inventing a zero count', async () => {
    stubApi([
      {
        url: URL,
        method: 'GET',
        status: 403,
        body: {
          error: {
            code: 'access.permission_denied',
            kind: 'PERMISSION_DENIED',
            correlationId: 'fixture-inventory',
          },
        },
      },
    ]);
    overview(['digital.inventory.view']);
    expect(await screen.findByText(t('web.no_permission'))).toBeInTheDocument();
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.getByRole('link', { name: t('web.nav_digital_inventory') })).toHaveAttribute(
      'href',
      '/virtual-services/inventory',
    );
  });
});
