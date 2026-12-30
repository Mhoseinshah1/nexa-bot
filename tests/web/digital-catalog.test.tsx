import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PriceFields } from '../../apps/web/src/pages/digital-catalog/pricing';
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

const foreign = {
  amount: '1',
  conversion: {
    source: 'MANUAL',
    asset: 'USD',
    rate: '100.01',
    asOf: '2020-01-01T00:00:00Z',
    expiresAt: '2100-01-01T00:00:00Z',
  },
  markupBps: '0',
  fixedMinor: '0',
  feesMinor: '0',
  minimumMinor: '0',
  roundToMinor: '1',
} as const;

describe('digital catalog admin pages', () => {
  it.each([true, false])(
    'never shows the zero placeholder as a sale price, edit=%s',
    async (mayEdit) => {
      const variant = {
        id: '019250ab-cdef-7012-8345-6789abcdef04',
        createdAt: product.createdAt,
        productId: product.id,
        titleFa: 'گونهٔ محاسبه‌شده',
        titleEn: null,
        durationDays: null,
        denomination: null,
        region: null,
        minQuantity: 1,
        maxQuantity: 1,
        price: { amountMinor: '0', currency: 'IRT' },
        fixedStars: null,
        cost: null,
        form: null,
        availability: { startsAt: null, endsAt: null },
        purchaseLimits: { perCustomer: null },
        policy: { termsFa: 'آزمایش', warrantyDays: null, ...(mayEdit ? { pricing: foreign } : {}) },
        fulfillmentPlan: {
          strategy: 'INVENTORY',
          steps: [{ kind: 'ALLOCATE_INVENTORY' }],
          revealAfter: 'COMPLETION',
        },
        status: 'PUBLISHED',
        publishable: true,
        revision: 1,
      };
      const api = stubApi([
        { url: '/digital-catalog/products', body: { items: [product], next: null } },
        { url: '/digital-catalog/categories', body: { items: [], next: null } },
        { url: '/digital-catalog/variants', body: { items: [variant], next: null } },
        { url: '/digital-catalog/forms', body: { items: [], next: null } },
      ]);
      renderPage(
        <DigitalCatalogPage
          resource="products"
          title="محصولات و گونه‌ها"
          mayEdit={mayEdit}
          denied={false}
        />,
      );
      const row = (await screen.findByText(variant.titleFa)).closest('.dg-variant')!;
      expect(row.querySelector('.money')).toBeNull();
      expect(row).toHaveTextContent(mayEdit ? t('web.dp_calculated') : '—');
      if (!mayEdit) {
        expect(row).not.toHaveTextContent(t('web.dp_calculated'));
        fireEvent.click(
          within(row as HTMLElement).getByRole('button', { name: t('web.word_details') }),
        );
        const drawer = within(screen.getByRole('dialog'));
        expect(drawer.getByLabelText(t('web.digital_price'))).toHaveProperty('value', '');
        expect(drawer.queryByLabelText(t('web.dp_method'))).toBeNull();
        expect(api.calls.some((c) => c.url.includes('/fx/status'))).toBe(false);
      }
    },
  );

  it.each([false, true])('compares fixed rial and toman costs exactly, reseller=%s', (tier) => {
    const warning = t(tier ? 'web.digital_reseller_below_cost' : 'web.dp_below_cost');
    const fields = (
      currency: 'IRT' | 'IRR',
      amount: string,
      unit: 'IRT' | 'IRR' | 'USD' | 'USDT',
      amountMinor: string,
    ) => (
      <PriceFields
        context={{ currency, cost: { amountMinor, currency: unit }, rate: null }}
        input={{ pricing: null, discountBps: null }}
        {...(tier ? { retail: '2000' } : {})}
        amount={amount}
        change={() => {}}
      />
    );
    const view = renderPage(fields('IRT', '100', 'IRR', '1001'));
    expect(screen.getByText(warning)).toBeVisible();
    view.rerender(fields('IRT', '100', 'IRR', '1000'));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.queryByText(t('web.dp_cost_unavailable'))).toBeNull();
    view.rerender(fields('IRR', '999', 'IRT', '100'));
    expect(screen.getByText(warning)).toBeVisible();
    view.rerender(fields('IRR', '1000', 'IRT', '100'));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.queryByText(t('web.dp_cost_unavailable'))).toBeNull();
    view.rerender(fields('IRR', '999999999999999', 'IRT', '999999999999999'));
    expect(screen.getByText(warning)).toBeVisible();
    for (const asset of ['USD', 'USDT'] as const) {
      view.rerender(fields('IRT', '100', asset, '1001'));
      expect(screen.queryByText(warning)).toBeNull();
      expect(screen.getByText(t('web.dp_cost_unavailable'))).toBeVisible();
    }
  });

  it('compares foreign procurement with the same exact rule, without applying its retail rounding to cost', () => {
    const fields = (cost: string, asset: 'USD' | 'USDT', step = '1') => (
      <PriceFields
        context={{ currency: 'IRT', cost: { amountMinor: cost, currency: asset }, rate: null }}
        input={{ pricing: { ...foreign, roundToMinor: step }, discountBps: null }}
        amount="0"
        change={() => {}}
      />
    );
    // 1 USD rounds up to 101. 1.01 USD costs 101.0101, strictly more than 101.
    const view = renderPage(fields('101', 'USD'));
    expect(screen.getByText(t('web.dp_below_cost'))).toBeVisible();
    view.rerender(fields('101', 'USD', '10'));
    expect(screen.queryByText(t('web.dp_below_cost'))).toBeNull();
    view.rerender(fields('1010000', 'USDT'));
    expect(screen.getByText(t('web.dp_cost_unavailable'))).toBeVisible();
    expect(screen.queryByText(t('web.dp_below_cost'))).toBeNull();
  });

  it('uses the retail conversion for a tier discount and never assumes an expired rate', () => {
    const fields = (expiresAt: string) => (
      <PriceFields
        context={{
          currency: 'IRT',
          cost: { amountMinor: '100', currency: 'USD' },
          rate: null,
          retailConversion: { ...foreign.conversion, expiresAt },
        }}
        input={{ pricing: null, discountBps: '1000' }}
        retail="101"
        amount="0"
        change={() => {}}
      />
    );
    const view = renderPage(fields(foreign.conversion.expiresAt));
    expect(screen.getByText(t('web.digital_reseller_below_cost'))).toBeVisible();
    view.rerender(fields('2021-01-01T00:00:00Z'));
    expect(screen.queryByText(t('web.digital_reseller_below_cost'))).toBeNull();
    expect(screen.getByText(t('web.dp_cost_unavailable'))).toBeVisible();
  });

  it('does not request catalog data when the actor lacks digital.catalog.view', () => {
    const api = stubApi([]);
    renderPage(<DigitalCatalogPage resource="categories" title="دسته‌ها" mayEdit={false} denied />);
    expect(screen.queryByRole('button', { name: t('web.digital_add') })).toBeNull();
    expect(api.calls).toEqual([]);
  });

  it('requires an explicit choice to inherit a product rule and previews the selected cost', async () => {
    const productPricing = {
      price: { amountMinor: '0', currency: 'IRT' },
      pricing: { ...foreign, amount: null, conversion: null },
    };
    const api = stubApi([
      {
        url: '/digital-catalog/products',
        body: { items: [{ ...product, productPricing }], next: null },
      },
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
    const control = panel.getByLabelText(t('web.dp_follow_product'));
    expect(control).not.toBeChecked();
    fireEvent.click(control);
    expect(panel.getByLabelText(t('web.dp_method'))).toBeDisabled();
    fireEvent.change(panel.getByLabelText(t('web.digital_title_fa')), {
      target: { value: 'گونه' },
    });
    fireEvent.change(panel.getByLabelText(t('web.digital_terms')), { target: { value: 'شرایط' } });
    fireEvent.change(panel.getByLabelText(t('web.digital_cost')), { target: { value: '1200' } });
    expect(panel.getByText(new RegExp(t('web.dp_preview'), 'u'))).toBeVisible();
    fireEvent.click(panel.getByRole('button', { name: t('web.digital_save') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        draft: {
          price: productPricing.price,
          policy: { followProduct: true, pricing: productPricing.pricing },
        },
      }),
    );
  });
  it('saves an independent product rule with the observed default', async () => {
    const productPricing = { price: { amountMinor: '500', currency: 'IRT' }, pricing: null };
    const api = stubApi([
      {
        url: '/digital-catalog/products',
        body: { items: [{ ...product, productPricing }], next: null },
      },
      {
        url: '/digital-catalog/categories',
        body: {
          items: [
            {
              id: product.categoryId,
              createdAt: product.createdAt,
              parentId: null,
              depth: 0,
              titleFa: 'دسته',
              titleEn: null,
              sortOrder: 1,
            },
          ],
          next: null,
        },
      },
      { url: '/digital-catalog/variants', body: { items: [], next: null } },
      { url: '/digital-catalog/forms', body: { items: [], next: null } },
      { url: '/digital-catalog/commands', method: 'POST', status: 409, body: {} },
    ]);
    renderPage(
      <DigitalCatalogPage resource="products" title="محصولات و گونه‌ها" mayEdit denied={false} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: t('web.digital_product_edit') }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByLabelText(t('web.dp_product_price'))).toBeChecked();
    fireEvent.change(panel.getByLabelText(t('web.dp_method')), { target: { value: 'COST' } });
    fireEvent.click(panel.getByRole('button', { name: t('web.digital_save') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        action: 'UPDATE_PRODUCT',
        expectedProductPricing: productPricing,
        draft: {
          productPricing: {
            price: { amountMinor: '0' },
            pricing: { amount: null, conversion: null },
          },
        },
      }),
    );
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
