import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DIGITAL_SUPPLIER_ROUTES } from '@nexa/contracts';
import { DigitalSuppliersPage } from '../../apps/web/src/pages/digital-suppliers';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const intentId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
const purchase = {
  intentId,
  orderId: 'c952d624-f107-4888-beab-4259c86808c3',
  supplierName: 'نمونه',
  sku: 'TEST',
  quantity: 1,
  currency: 'IRT',
  estimatedTotalMinor: '500',
  createdAt: '2026-12-19T10:00:00.000Z',
  status: 'COMMITTED',
  reconciliation: null,
};
function open(simulation: 'UNKNOWN' | null, mayManage = true) {
  const api = stubApi([
    { url: DIGITAL_SUPPLIER_ROUTES.catalog, method: 'GET', body: { suppliers: [], mappings: [] } },
    {
      url: DIGITAL_SUPPLIER_ROUTES.purchases,
      method: 'GET',
      body: { items: [{ ...purchase, simulation }], nextCursor: null },
    },
    {
      url: DIGITAL_SUPPLIER_ROUTES.simulate.replace(':intentId', intentId),
      method: 'POST',
      body: { id: intentId },
    },
  ]);
  renderPage(
    <DigitalSuppliersPage
      denied={false}
      mayEdit={false}
      mayReconcile
      mayManage={mayManage}
      mayViewCatalog={false}
      mayViewOrders={false}
    />,
  );
  return api;
}

it('renders a redacted purchase without linking to a hidden order after a permission change', async () => {
  stubApi([
    { url: DIGITAL_SUPPLIER_ROUTES.catalog, method: 'GET', body: { suppliers: [], mappings: [] } },
    {
      url: DIGITAL_SUPPLIER_ROUTES.purchases,
      method: 'GET',
      body: { items: [{ ...purchase, orderId: null }], nextCursor: null },
    },
  ]);
  renderPage(
    <DigitalSuppliersPage
      denied={false}
      mayEdit={false}
      mayReconcile={false}
      mayManage={false}
      mayViewCatalog={false}
      mayViewOrders
    />,
  );
  await screen.findByText(/TEST/u);
  expect(screen.queryByText(t('web.order_detail'))).toBeNull();
});

describe('supplier simulation controls', () => {
  it('only offers inquiry after a timeout', async () => {
    const api = open('UNKNOWN');
    fireEvent.click(await screen.findByText(new RegExp(t('web.supplier_mock_unknown'))));
    expect(screen.queryByRole('button', { name: t('web.supplier_mock') })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('web.supplier_mock_check') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ action: 'INQUIRE' }),
    );
  });
  it('hides the controls without fulfillment permission', async () => {
    open(null, false);
    await screen.findByText(/TEST/u);
    expect(screen.queryByText(t('web.supplier_mock_note'))).toBeNull();
  });
});

it.each([true, false])(
  'requires monetary edit authority to post a statement (grant %s)',
  async (mayEditCosts) => {
    const api = stubApi([
      {
        url: DIGITAL_SUPPLIER_ROUTES.catalog,
        method: 'GET',
        body: { suppliers: [], mappings: [] },
      },
      {
        url: DIGITAL_SUPPLIER_ROUTES.purchases,
        method: 'GET',
        body: { items: [{ ...purchase, status: 'EXECUTED', simulation: null }], nextCursor: null },
      },
      {
        url: DIGITAL_SUPPLIER_ROUTES.reconcile.replace(':intentId', intentId),
        method: 'POST',
        body: { id: intentId },
      },
    ]);
    renderPage(
      <DigitalSuppliersPage
        denied={false}
        mayEdit={false}
        mayReconcile
        mayEditCosts={mayEditCosts}
        mayManage={false}
        mayViewCatalog={false}
        mayViewOrders={false}
      />,
    );
    await screen.findByText(/TEST/u);
    if (!mayEditCosts) {
      expect(screen.queryByText(t('web.supplier_record'))).toBeNull();
      return;
    }
    expect(screen.getByText(t('web.supplier_cost_notice'))).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t('web.supplier_actual_minor') + ' (IRT)'), {
      target: { value: '۳۰۰' },
    });
    fireEvent.change(screen.getByLabelText(t('web.supplier_reference')), {
      target: { value: 'invoice-A' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.supplier_record') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        actualTotalMinor: '300',
        reference: 'invoice-A',
      }),
    );
  },
);
