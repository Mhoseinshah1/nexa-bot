import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SUPPLIER_REHEARSAL_ROUTE } from '@nexa/contracts';
import { SupplierRehearsals } from '../../apps/web/src/pages/supplier-rehearsals';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const intentId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
const supplierId = 'c952d624-f107-4888-beab-4259c86808c3';
const variantId = 'f952d624-f107-4888-beab-4259c86808c3';
const mapping = {
  id: intentId,
  variantId,
  supplierId,
  sku: 'S-1',
  currency: 'IRT' as const,
  available: true,
  maxTotalMinor: '500',
  maxQuantity: 1,
  enabled: true,
};
function open(paused = false) {
  const api = stubApi([
    {
      url: SUPPLIER_REHEARSAL_ROUTE,
      method: 'GET',
      body: {
        policies: paused
          ? [
              {
                currency: 'IRT',
                revision: supplierId,
                enabled: false,
                committedMinor: '0',
                budgetMinor: '800',
                offers: [
                  { mappingId: intentId, supplierId, variantId, sku: 'S-1', unitMinor: '300' },
                ],
                scenario: 'SUCCESS',
                manualFallback: false,
                effectiveAt: '2026-12-19T10:00:00.000Z',
              },
            ]
          : [],
        nextCursor: null,
        items: [
          {
            intentId,
            hybrid: false,
            quantity: 1,
            supplierName: 'نمونه',
            sku: 'S-1',
            currency: 'IRT',
            totalMinor: '300',
            state: 'UNKNOWN',
            createdAt: '2026-12-19T10:00:00.000Z',
          },
        ],
      },
    },
    { url: SUPPLIER_REHEARSAL_ROUTE, method: 'POST', body: { id: intentId } },
  ]);
  renderPage(
    <SupplierRehearsals
      catalog={{
        suppliers: [{ id: supplierId, name: 'نمونه', enabled: true }],
        mappings: [mapping],
      }}
    />,
  );
  expect(api.calls).toHaveLength(0);
  fireEvent.click(screen.getByText(t('web.rehearsal_open')));
  return api;
}

describe('automatic rehearsal panel', () => {
  it('enables only explicitly priced offers in minor units under a total budget', async () => {
    const api = open();
    fireEvent.click(await screen.findByText(t('web.supplier_edit')));
    const submit = screen.getByRole('button', { name: t('web.rehearsal_enable') });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t('web.rehearsal_budget')), {
      target: { value: '۸۰۰' },
    });
    const price = screen.getByLabelText(new RegExp(t('web.rehearsal_price')));
    fireEvent.change(price, { target: { value: '۵۰۱' } });
    expect(submit).toBeDisabled();
    fireEvent.change(price, { target: { value: '۳۰۰' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        action: 'ENABLE',
        currency: 'IRT',
        expectedRevision: null,
        budgetMinor: '800',
        scenario: 'SUCCESS',
        manualFallback: false,
        offers: [{ mappingId: intentId, supplierId, variantId, sku: 'S-1', unitMinor: '300' }],
      }),
    );
  });
  it('resumes a disabled policy without requiring an artificial edit', async () => {
    const api = open(true);
    fireEvent.click(await screen.findByText(t('web.supplier_edit')));
    expect(screen.getByLabelText(new RegExp(variantId))).toHaveValue('300');
    fireEvent.click(screen.getByRole('button', { name: t('web.rehearsal_enable') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        action: 'ENABLE',
        expectedRevision: supplierId,
        budgetMinor: '800',
        currency: 'IRT',
      }),
    );
  });
  it('only allows inquiry for the same uncertain intent', async () => {
    const api = open();
    fireEvent.click(await screen.findByText(t('web.supplier_mock_check')));
    expect(screen.queryByText(t('web.supplier_mock_cancel'))).toBeNull();
    expect(screen.queryByText(t('web.rehearsal_accept'))).toBeNull();
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        action: 'INQUIRE',
        intentId,
      }),
    );
  });
});
