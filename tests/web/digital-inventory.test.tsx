import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_PREFIX, COMMERCE_ERROR_CODES, DIGITAL_INVENTORY_PATH } from '@nexa/contracts';
import { DigitalInventoryPage } from '../../apps/web/src/pages/digital-inventory';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const URL = `${API_PREFIX}${DIGITAL_INVENTORY_PATH}`;
const VARIANT = '01900000-0000-7000-8000-000000000001';
const PREVIEW = '01900000-0000-7000-8000-000000000002';
const list = (availableCount: number) => ({
  variants: [{ id: VARIANT, productTitle: 'آزمایشی', title: 'گونهٔ آزمایشی', availableCount }],
});

afterEach(() => vi.unstubAllGlobals());

describe('digital inventory admin', () => {
  it('does not request stock without permission and does not offer intake to read-only operators', async () => {
    const api = stubApi([]);
    const denied = renderPage(<DigitalInventoryPage denied mayIngest={false} />);
    expect(screen.getByText(t('web.no_permission'))).toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
    denied.unmount();

    stubApi([{ url: URL, method: 'GET', body: list(12) }]);
    renderPage(<DigitalInventoryPage denied={false} mayIngest={false} />);
    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.queryByLabelText(t('web.digital_inventory_codes'))).toBeNull();
  });

  it('renders only the stock error translation and safe reference', async () => {
    const code = COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID;
    const correlationId = 'synthetic-inventory-reference';
    const privateText = 'SYNTHETIC marker that must not appear in the rendered error';
    stubApi([
      { url: URL, method: 'GET', body: list(12) },
      {
        url: `${URL}/preview`,
        method: 'POST',
        status: 409,
        body: { error: { code, kind: 'CONFLICT', message: privateText, correlationId } },
      },
    ]);
    renderPage(<DigitalInventoryPage denied={false} mayIngest />);
    // V5: intake opens from the variant's own row, with that variant already chosen.
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_stock_add') }));
    expect(screen.getByLabelText(t('web.digital_inventory_variant'))).toHaveValue(VARIANT);
    fireEvent.change(screen.getByLabelText(t('web.digital_inventory_codes')), {
      target: { value: 'sample-A' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_inventory_preview') }));
    expect(await screen.findByText(t('web.err_commerce_request_invalid'))).toBeInTheDocument();
    expect(screen.getByText(correlationId)).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText(code)).toHaveAttribute('dir', 'ltr');
    expect(screen.queryByText(privateText)).toBeNull();
  });

  it('limits automatic legacy indexing to ten pages and keeps the entered codes', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: list(12) },
      {
        url: `${URL}/preview`,
        method: 'POST',
        status: 409,
        body: {
          error: {
            code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            kind: 'CONFLICT',
            message: 'progress',
            correlationId: 'inventory-progress',
            details: { reason: 'INVENTORY_INDEX_PROGRESS' },
          },
        },
      },
    ]);
    renderPage(<DigitalInventoryPage denied={false} mayIngest />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_stock_add') }));
    const codes = screen.getByLabelText(t('web.digital_inventory_codes'));
    fireEvent.change(codes, { target: { value: 'sample-A' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_inventory_preview') }));
    expect(await screen.findByText(t('web.digital_inventory_indexing'))).toBeInTheDocument();
    expect(codes).toHaveValue('sample-A');
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(10);
  });

  it('shows opaque preview counts and requires them typed before committing', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: list(12) },
      {
        url: `${URL}/preview`,
        method: 'POST',
        body: { previewId: PREVIEW, newCount: 1, duplicateCount: 1 },
      },
      { url: `${URL}/confirm`, method: 'POST', body: { insertedCount: 1 } },
    ]);
    renderPage(<DigitalInventoryPage denied={false} mayIngest />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_stock_add') }));
    const variant = screen.getByLabelText(t('web.digital_inventory_variant'));
    expect(variant).toHaveValue(VARIANT);
    const codes = screen.getByLabelText(t('web.digital_inventory_codes'));
    fireEvent.change(codes, { target: { value: 'sample-A\nsample-A' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.digital_inventory_preview') }));
    const commit = await screen.findByRole('button', { name: t('web.digital_inventory_commit') });
    expect(commit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t('web.digital_inventory_typed_count')), {
      target: { value: '2' },
    });
    expect(commit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t('web.digital_inventory_typed_count')), {
      target: { value: '1' },
    });
    expect(commit).toBeEnabled();
    fireEvent.click(commit);
    await waitFor(() => expect(codes).toHaveValue(''));
    expect(api.calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { variantId: VARIANT, codes: ['sample-A', 'sample-A'], expiresAt: null },
      { previewId: PREVIEW, typedCount: 1 },
    ]);
  });
});
