import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DigitalFormField } from '@nexa/contracts';
import { DigitalCatalogPage } from '../../apps/web/src/pages/digital-catalog';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';
import { setDateField } from './ui-helpers';

const product = {
  id: '019250ab-cdef-7012-8345-6789abcdef01',
  categoryId: '019250ab-cdef-7012-8345-6789abcdef02',
  createdAt: '2026-09-11T12:30:00.000Z',
  titleFa: 'محصول آزمایشی',
  titleEn: null,
  sortOrder: 1,
  mediaFileIds: [],
};

const field: DigitalFormField = {
  key: 'name',
  titleFa: 'نام آزمایشی',
  titleEn: null,
  classification: 'PERSONAL',
  kind: 'SHORT_TEXT',
  required: true,
  options: [],
  requiresWhen: null,
  helpFa: null,
  helpEn: null,
  playerId: null,
};
const form = {
  id: '019250ab-cdef-7012-8345-6789abcdef03',
  createdAt: product.createdAt,
  version: 1,
  fields: [field],
};

describe('digital catalog admin pages', () => {
  it('does not request catalog data when the actor lacks digital.catalog.view', () => {
    const api = stubApi([]);
    renderPage(<DigitalCatalogPage resource="categories" title="دسته‌ها" mayEdit={false} denied />);
    expect(screen.queryByRole('button', { name: t('web.digital_add') })).toBeNull();
    expect(api.calls).toEqual([]);
  });

  it('previews procurement markup and submits a cost rule without a fallback sale price', async () => {
    const api = stubApi([
      { url: '/digital-catalog/products', body: { items: [product], next: null } },
      { url: '/digital-catalog/categories', body: { items: [], next: null } },
      { url: '/digital-catalog/variants', body: { items: [], next: null } },
      { url: '/digital-catalog/forms', body: { items: [], next: null } },
      { url: '/digital-catalog/commands', method: 'POST', status: 409, body: {} },
    ]);
    renderPage(
      <DigitalCatalogPage resource="products" title="محصولات و گونه‌ها" mayEdit denied={false} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_variant_add') }));
    const panel = within(screen.getByRole('dialog'));
    const enter = (label: Parameters<typeof t>[0], value: string) =>
      fireEvent.change(panel.getByLabelText(t(label)), { target: { value } });
    enter('web.digital_title_fa', 'گونه');
    enter('web.digital_terms', 'شرایط');
    enter('web.digital_cost', '10000');
    enter('web.dp_method', 'COST');
    enter('web.dp_markup', '1000');
    expect(panel.getByText(new RegExp(t('web.dp_preview'), 'u'))).toBeVisible();
    fireEvent.click(panel.getByRole('button', { name: t('web.digital_save') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        draft: {
          price: { amountMinor: '0' },
          policy: { pricing: { amount: null, conversion: null, markupBps: '1000' } },
        },
      }),
    );
  });
  it('adds a synthetic variant linked to an exact form version', async () => {
    const internalError = 'synthetic backend detail excluded from the banner';
    const reference = 'catalog-fixture-reference';
    const api = stubApi([
      { url: '/digital-catalog/products', body: { items: [product], next: null } },
      { url: '/digital-catalog/categories', body: { items: [], next: null } },
      { url: '/digital-catalog/variants', body: { items: [], next: null } },
      { url: '/digital-catalog/forms', body: { items: [form], next: null } },
      {
        url: '/digital-catalog/commands',
        method: 'POST',
        body: {
          error: {
            kind: 'VALIDATION',
            code: 'commerce.request_invalid',
            message: internalError,
            correlationId: reference,
          },
        },
        status: 400,
      },
    ]);
    renderPage(
      <DigitalCatalogPage resource="products" title="محصولات و گونه‌ها" mayEdit denied={false} />,
    );
    // V5: a variant is added from its product's own card, with that product already chosen.
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_variant_add') }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByLabelText(t('web.digital_product'))).toHaveValue(product.id);
    fireEvent.change(panel.getByLabelText(t('web.digital_title_fa')), {
      target: { value: 'گونه آزمایشی' },
    });
    fireEvent.change(panel.getByLabelText(t('web.digital_form')), {
      target: { value: `${form.id}/1` },
    });
    fireEvent.change(panel.getByLabelText(t('web.digital_price')), { target: { value: '1000' } });
    fireEvent.change(panel.getByLabelText(t('web.digital_terms')), {
      target: { value: 'شرایط تمرین' },
    });
    const starts = panel.getByLabelText(t('web.digital_starts'));
    expect(starts.getAttribute('data-date-field')).toBe('datetime');
    setDateField(starts, '2026-12-20T13:45');
    expect(panel.queryByRole('button', { name: t('web.digital_publish') })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: t('web.digital_save') }));
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'POST')).toMatchObject({
        url: '/api/admin/v1/digital-catalog/commands',
        body: {
          action: 'CREATE_VARIANT',
          idempotencyKey: expect.any(String),
          draft: {
            productId: product.id,
            form: { id: form.id, version: 1 },
            price: { amountMinor: '1000', currency: 'IRT' },
            availability: { startsAt: '2026-12-20T13:45:00.000Z', endsAt: null },
            fulfillmentPlan: {
              strategy: 'INVENTORY',
              revealAfter: 'COMPLETION',
              steps: [{ kind: 'ALLOCATE_INVENTORY' }],
            },
          },
        },
      });
    });
    const alert = await panel.findByRole('alert');
    expect(alert.textContent).toContain(reference);
    expect(alert.textContent).not.toContain(internalError);
  });

  it('appends a form version and does not send forbidden fields', async () => {
    const api = stubApi([
      { url: '/digital-catalog/forms', body: { items: [form], next: null } },
      { url: '/digital-catalog/commands', method: 'POST', body: { ...form, version: 2 } },
    ]);
    renderPage(
      <DigitalCatalogPage resource="forms" title="فرم‌های سفارش" mayEdit denied={false} />,
    );
    const list = await screen.findByLabelText(t('web.digital_choose_record'));
    fireEvent.change(list, { target: { value: form.id } });
    const title = screen.getByLabelText(t('web.digital_title_fa'));
    const save = screen.getByRole('button', { name: t('web.digital_save_version') });
    fireEvent.change(title, { target: { value: 'کد بازیابی' } });
    fireEvent.click(save);
    expect(screen.getByText(t('web.digital_invalid'))).toBeTruthy();
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.change(title, { target: { value: 'نام نمایشی آزمایشی' } });
    fireEvent.click(save);
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'POST')).toMatchObject({
        body: {
          action: 'REVISE_FORM',
          id: form.id,
          expectedVersion: 1,
          fields: [{ ...field, titleFa: 'نام نمایشی آزمایشی' }],
        },
      });
    });
  });
});
