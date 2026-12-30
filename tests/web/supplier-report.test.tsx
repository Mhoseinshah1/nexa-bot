import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DIGITAL_SUPPLIER_ROUTES } from '@nexa/contracts';
import { SupplierReportPanel } from '../../apps/web/src/pages/supplier-report';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

describe('supplier report panel', () => {
  it('sends the selected supplier and displays an incomplete amount without export', async () => {
    const api = incompleteReport();
    renderPage(<SupplierReportPanel mayExport={false} mayViewOrders={false} />);
    fireEvent.change(screen.getByLabelText(t('web.supplier_name')), { target: { value: 'ABC' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.sr_run') }));
    expect(await screen.findByText('TEST')).toBeInTheDocument();
    expect(screen.getAllByText(t('web.sr_absent'))).toHaveLength(2);
    expect(screen.getByText(t('web.sr_missing_cost'))).toBeInTheDocument();
    expect(screen.getByText(t('web.sr_missing_reference'))).toBeInTheDocument();
    expect(api.calls.some((c) => c.url.includes('supplier=ABC'))).toBe(true);
    expect(screen.queryByText(t('web.report_export_csv'))).toBeNull();
    expect(screen.queryByText(t('web.order_detail'))).toBeNull();
  });
});

it('acknowledges only the displayed observation without posting a second charge', async () => {
  const intentId = 'e3785b6b-1c89-4d24-8c22-5d26a773749f';
  const observationId = 'b652d624-f107-4888-beab-4259c86808c3';
  const api = stubApi([
    {
      url: DIGITAL_SUPPLIER_ROUTES.report,
      method: 'GET',
      body: {
        rows: [
          {
            intentId,
            observationId,
            orderId: null,
            supplierName: 'نمونه',
            sku: 'VAR',
            quantity: 1,
            product: 'ایران',
            variant: 'هدیه',
            category: null,
            tier: null,
            status: 'EXECUTED',
            delivery: 'DELIVERED',
            currency: 'IRT',
            saleCurrency: 'IRT',
            estimated: '100',
            actual: '130',
            reference: 'ref',
            duplicate: false,
            sales: '180',
            refunds: '0',
            gatewayFee: null,
            compensation: null,
            paymentId: null,
            reviewedAt: '2026-01-03T00:00:00Z',
            createdAt: '2026-01-02T00:00:00Z',
            variance: '30',
            gross: '50',
            marginBps: '2777',
            finding: 'VARIANCE',
            reviewReference: null,
          },
        ],
        totals: [],
      },
    },
    {
      url: DIGITAL_SUPPLIER_ROUTES.review.replace(':intentId', intentId),
      method: 'POST',
      body: { id: intentId },
    },
  ]);
  renderPage(<SupplierReportPanel mayReview mayExport={false} mayViewOrders={false} />);
  fireEvent.click(screen.getByRole('button', { name: t('web.sr_run') }));
  fireEvent.click(await screen.findByText(/نمونه · VAR/u));
  const save = screen.getByRole('button', { name: t('web.sr_review_action') });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText(t('web.sr_reference')), { target: { value: 'case-3' } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(api.calls.find((c) => c.method === 'POST')?.body).toEqual({
      observationId,
      reference: 'case-3',
      idempotencyKey: expect.any(String),
    }),
  );
});

function incompleteReport() {
  return stubApi([
    {
      url: DIGITAL_SUPPLIER_ROUTES.report,
      method: 'GET',
      body: {
        rows: [
          {
            intentId: 'e3785b6b-1c89-4d24-8c22-5d26a773749f',
            orderId: 'c952d624-f107-4888-beab-4259c86808c3',
            supplierName: 'نمونه',
            sku: 'TEST',
            quantity: 1,
            product: 'ایران',
            variant: 'هدیه',
            category: null,
            tier: null,
            status: 'UNCERTAIN',
            delivery: 'RECONCILING',
            currency: 'IRT',
            saleCurrency: 'IRT',
            estimated: '1500',
            actual: null,
            reference: null,
            duplicate: false,
            sales: '1800',
            refunds: '0',
            gatewayFee: null,
            compensation: null,
            paymentId: null,
            reviewedAt: null,
            createdAt: '2026-01-02T00:00:00Z',
            variance: null,
            gross: null,
            marginBps: null,
            finding: 'UNCERTAIN',
          },
        ],
        totals: [
          {
            supplierName: 'نمونه',
            currency: 'IRT',
            count: 1,
            executed: 0,
            failed: 0,
            pending: 0,
            uncertain: 1,
            estimated: '1500',
            actual: null,
            variance: null,
            sales: '1800',
            refunds: '0',
            gatewayFee: null,
            compensation: null,
            gross: null,
            marginBps: null,
          },
        ],
      },
    },
  ]);
}

it('downloads the authorized detail columns in CSV and Excel', async () => {
  const api = incompleteReport();
  const blobs: Blob[] = [];
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL(blob: Blob) {
        blobs.push(blob);
        return 'blob:report';
      }
      static override revokeObjectURL() {}
    },
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  renderPage(<SupplierReportPanel mayExport mayViewOrders={false} />);
  fireEvent.click(screen.getByRole('button', { name: t('web.sr_run') }));
  await screen.findByText('TEST');
  for (const [index, format] of (['csv', 'xlsx'] as const).entries()) {
    const button = screen.getByRole('button', {
      name: t(format === 'csv' ? 'web.report_export_csv' : 'web.report_export_xlsx'),
    });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(index + 1));
    expect(api.calls.some((c) => c.url.includes('export=' + format))).toBe(true);
    // The XLSX writer stores inline XML without compression.
    const contents = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blobs[index]!);
    });
    for (const text of [
      'TEST',
      t('web.sr_fee'),
      t('web.sr_net'),
      t('web.sr_fx_delta'),
      t('web.sr_missing_cost'),
      t('web.sr_missing_reference'),
    ])
      expect(contents).toContain(text);
  }
});
