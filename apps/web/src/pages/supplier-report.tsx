import { formatNumber } from '../format';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CURRENCY_CODES,
  rateToDecimalText,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  supplierReportQuerySchema,
  type SupplierReport,
  type SupplierReportQuery,
} from '@nexa/contracts';
import { useSubmissionKey } from '../submission-key';
import { useUnsavedChanges } from '../ui/unsaved';
import { fetchSupplierReport, reviewSupplierCost } from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { Card, Field, Select, Input, Button, Banner, Disclosure, ErrorRef } from '../ui/kit';
import { DateField } from '../ui/date-field';
import { downloadCsv, toCsv } from '../ui/row-export';
import { buildXlsx, XLSX_TYPE } from '../ui/xlsx';
import { DigLink } from './digital-parts';
import { messageFor } from './settings';

type Row = SupplierReport['rows'][number];
const delivery = {
  QUEUED: 'web.digital_delivery_queued',
  CLAIMED: 'web.digital_delivery_claimed',
  EXECUTING: 'web.digital_delivery_executing',
  RECONCILING: 'web.digital_delivery_reconciling',
  DELIVERED: 'web.digital_order_delivered',
  REFUND_REQUESTED: 'web.digital_order_refund_requested',
  REFUNDED: 'web.digital_delivery_refunded',
} as const;
const status = {
  COMMITTED: 'web.supplier_committed',
  UNCERTAIN: 'web.supplier_uncertain',
  EXECUTED: 'web.supplier_executed',
  NOT_EXECUTED: 'web.supplier_not_executed',
} as const;
const finding = {
  OPEN: status.COMMITTED,
  UNCERTAIN: status.UNCERTAIN,
  MATCH: 'web.sr_match',
  MISSING: 'web.sr_missing',
  DUPLICATE: 'web.sr_duplicate',
  VARIANCE: 'web.sr_mismatch',
  FAILED_CHARGE: 'web.sr_failed_charge',
} as const;
const money = {
  estimated: 'web.supplier_estimated',
  actual: 'web.supplier_actual',
  variance: 'web.sr_variance',
  convertedActual: 'web.sr_converted',
  fxDifference: 'web.sr_fx_delta',
  supplierFee: 'web.sr_fee',
  directCost: 'web.sr_direct_cost',
  customerFee: 'web.sr_customer_fee',
  rewards: 'web.sr_rewards',
  net: 'web.sr_net',
  sales: 'web.sr_sales',
  refunds: 'web.profit_refunds',
  gatewayFee: 'web.profit_actual_fees',
  compensation: 'web.profit_compensation',
  gross: 'web.profit_gross',
  marginBps: 'web.sr_margin',
} as const;
const labels = {
  createdAt: 'web.sr_created',
  supplierName: 'web.supplier_name',
  supplierId: 'web.sr_supplier_id',
  observationId: 'web.sr_observation',
  reviewReference: 'web.sr_reference',
  sku: 'web.supplier_sku',
  quantity: 'web.sr_quantity',
  product: 'web.sr_product',
  variant: 'web.sr_variant',
  category: 'web.sr_category',
  tier: 'web.sr_tier',
  status: 'web.status',
  delivery: 'web.sr_delivery',
  finding: 'web.sr_finding',
  currency: 'web.supplier_currency',
  saleCurrency: 'web.sr_sale_currency',
  ...money,
  actualFx: 'web.sr_actual_fx',
  estimateFx: 'web.sr_estimate_fx',
  supplierFeeBasis: 'web.sr_fee_basis',
  directCostBasis: 'web.sr_cost_basis',
  missingCost: 'web.sr_missing_cost',
  missingReference: 'web.sr_missing_reference',
  reference: 'web.supplier_reference',
  reviewedAt: 'web.sr_review',
  orderId: 'web.digital_payment_order',
  intentId: 'web.sr_intent',
} as const;
function columns() {
  return (Object.keys(labels) as Array<keyof typeof labels>).map((key) => ({
    header: t(labels[key]),
    value: (row: Row) => {
      if (key === 'delivery') return t(delivery[row.delivery]);
      if (key === 'status') return t(status[row.status]);
      if (key === 'finding') return t(finding[row.finding]);
      if (key === 'missingCost' || key === 'missingReference') {
        const missing =
          row[key] ?? (key === 'missingCost' ? row.actual === null : !row.reference?.trim());
        return t(missing ? 'web.sr_absent' : 'web.sr_present');
      }
      if (key === 'supplierFeeBasis' || key === 'directCostBasis') {
        const basis = row[key];
        if (!basis) return '—';
        return t(
          basis === 'ACTUAL'
            ? 'web.cost_actual'
            : basis === 'MIXED'
              ? 'web.sr_mixed'
              : 'web.cost_estimate',
        );
      }
      if (key === 'actualFx' || key === 'estimateFx') {
        const fx = row[key];
        if (!fx || !/^\d+$/u.test(fx.mantissa)) return '—';
        return [
          fx.base + '/' + fx.quote,
          rateToDecimalText({ mantissa: BigInt(fx.mantissa), scale: fx.scale }),
          fx.source,
          fx.fetchedAt,
          fx.quoteId,
        ]
          .filter(Boolean)
          .join(' · ');
      }
      return String(row[key] ?? '—');
    },
  }));
}
function download(rows: Row[], format: 'csv' | 'xlsx') {
  const fields = columns();
  if (format === 'csv') return downloadCsv('supplier-report.csv', toCsv(rows, fields));
  const data = [
    fields.map((field) => field.header),
    ...rows.map((row) => fields.map((field) => field.value(row))),
  ];
  const url = URL.createObjectURL(
    new Blob([buildXlsx(t('web.sr_title'), data)], { type: XLSX_TYPE }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'supplier-report.xlsx';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const day = 86400000;
export function SupplierReportPanel({
  mayExport,
  mayReview = false,
  mayViewOrders,
}: {
  readonly mayExport: boolean;
  readonly mayReview?: boolean;
  readonly mayViewOrders: boolean;
}) {
  const [from, setFrom] = useState(() =>
    new Date(Date.now() - 29 * day).toISOString().slice(0, 10),
  );
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [query, setQuery] = useState<SupplierReportQuery | null>(null);
  const selected = supplierReportQuerySchema.safeParse({
    ...filters,
    from: from + 'T00:00:00.000Z',
    to: to ? new Date(Date.parse(to) + day).toISOString() : '',
  });
  const report = useQuery({
    queryKey: ['supplier-report', query],
    enabled: query !== null,
    queryFn: () => fetchSupplierReport(supplierReportQuerySchema.parse(query)),
  });
  const exporting = useMutation({
    mutationFn: async (format: 'csv' | 'xlsx') => {
      if (query === null) return;
      const fresh = await fetchSupplierReport({ ...query, export: format });
      download(fresh.rows, format);
    },
  });
  function field(
    key: string,
    label: WebKey,
    options?: readonly string[],
    names?: Record<string, WebKey>,
  ) {
    const props = {
      id: 'sr-' + key,
      value: filters[key] ?? '',
      onChange: (e: { target: { value: string } }) => {
        const next = { ...filters };
        if (e.target.value) next[key] = e.target.value;
        else delete next[key];
        setFilters(next);
        setQuery(null);
      },
    };
    return (
      <Field label={t(label)} htmlFor={props.id}>
        {options ? (
          <Select {...props}>
            <option value="">{t('web.all')}</option>
            {options.map((value) => (
              <option key={value} value={value}>
                {names?.[value] ? t(names[value]) : value}
              </option>
            ))}
          </Select>
        ) : (
          <Input {...props} maxLength={120} />
        )}
      </Field>
    );
  }
  const error = report.error ?? exporting.error;
  return (
    <Card title={t('web.sr_title')}>
      <p>{t('web.sr_hint')}</p>
      <div className="form-grid">
        <Field label={t('web.sr_from')} htmlFor="sr-from">
          <DateField
            id="sr-from"
            value={from}
            onChange={(v) => {
              setFrom(v);
              setQuery(null);
            }}
          />
        </Field>
        <Field label={t('web.sr_to')} htmlFor="sr-to">
          <DateField
            id="sr-to"
            value={to}
            onChange={(v) => {
              setTo(v);
              setQuery(null);
            }}
          />
        </Field>
        {field('supplier', 'web.supplier_name')}
        {field('product', 'web.sr_product')}
        {field('variant', 'web.sr_variant')}
        {field('category', 'web.sr_category')}
        {field('currency', 'web.supplier_currency', CURRENCY_CODES)}
        {field('buyer', 'web.sr_buyer', ['DIRECT', 'RESELLER'], {
          DIRECT: 'web.sr_direct',
          RESELLER: 'web.sr_reseller',
        })}
        {field('tier', 'web.sr_tier')}
        {field('status', 'web.status', Object.keys(status), status)}
        {field('delivery', 'web.sr_delivery', DIGITAL_MANUAL_FULFILLMENT_STATES, delivery)}
      </div>
      <Button
        disabled={!selected.success || report.isFetching}
        onClick={() => {
          if (query) void report.refetch();
          else if (selected.success) setQuery(selected.data);
        }}
      >
        {t('web.sr_run')}
      </Button>
      {error && (
        <Banner tone="danger">
          {messageFor(error)} <ErrorRef error={error} />
        </Banner>
      )}
      {report.data && (
        <>
          {!report.data.rows.length && <p>{t('web.sr_empty')}</p>}
          <p>{t('web.sr_warning')}</p>
          {report.data.totals.map((total) => (
            <Card
              key={JSON.stringify([
                total.supplierId ?? total.supplierName,
                total.currency,
                total.saleCurrency,
              ])}
              title={[
                total.supplierName,
                t('web.supplier_currency') + ' ' + total.currency,
                t('web.sr_sale_currency') + ' ' + (total.saleCurrency ?? '—'),
              ].join(' · ')}
            >
              <p>
                {t(status.EXECUTED)} {formatNumber(total.executed)} · {t(status.NOT_EXECUTED)}{' '}
                {formatNumber(total.failed)} · {t(status.COMMITTED)} {formatNumber(total.pending)} ·{' '}
                {t(status.UNCERTAIN)} {formatNumber(total.uncertain)}
              </p>
              <div className="form-grid">
                {(Object.keys(money) as Array<keyof typeof money>).map((key) => (
                  <div key={key}>
                    {t(money[key])} <bdi>{total[key] ?? '—'}</bdi>
                  </div>
                ))}
              </div>
            </Card>
          ))}
          {mayExport && report.data.rows.length > 0 && (
            <div className="form-actions">
              <Button disabled={exporting.isPending} onClick={() => exporting.mutate('csv')}>
                {t('web.report_export_csv')}
              </Button>
              <Button disabled={exporting.isPending} onClick={() => exporting.mutate('xlsx')}>
                {t('web.report_export_xlsx')}
              </Button>
            </div>
          )}
          {report.data.rows.map((row) => (
            <Disclosure
              key={row.intentId}
              summary={
                <>
                  {row.supplierName} · {row.sku} · {row.variant} · {t(finding[row.finding])}
                </>
              }
            >
              <dl>
                {columns().map((column) => (
                  <div key={column.header}>
                    <dt>{column.header}</dt>
                    <dd>
                      <bdi>{column.value(row)}</bdi>
                    </dd>
                  </div>
                ))}
                <dt>{t('web.sr_payment')}</dt>
                <dd>
                  <bdi>{row.paymentId ?? '—'}</bdi>
                </dd>
              </dl>
              {row.reference && !row.observationId && <p>{t('web.sr_historical')}</p>}
              {mayReview &&
                row.observationId &&
                !row.reviewReference &&
                row.finding !== 'MATCH' && (
                  <Review
                    key={row.observationId}
                    intentId={row.intentId}
                    observationId={row.observationId}
                  />
                )}
              {mayViewOrders && row.orderId && (
                <DigLink to={`orders/${row.orderId}`}>{t('web.order_detail')}</DigLink>
              )}
            </Disclosure>
          ))}
        </>
      )}
    </Card>
  );
}

function Review({
  intentId,
  observationId,
}: {
  readonly intentId: string;
  readonly observationId: string;
}) {
  const client = useQueryClient();
  const [value, setValue] = useState('');
  const reference = value.trim();
  useUnsavedChanges(value !== '');
  const key = useSubmissionKey();
  const save = useMutation({
    mutationFn: () =>
      reviewSupplierCost(intentId, {
        observationId,
        reference,
        idempotencyKey: key.current({ intentId, observationId, reference }),
      }),
    onSuccess: async () => {
      key.settle();
      setValue('');
      await client.invalidateQueries({ queryKey: ['supplier-report'] });
    },
    onError: (error) => key.settleOn(error),
  });
  const id = 'sr-review-' + observationId;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (reference && !save.isPending) save.mutate();
      }}
    >
      <p>{t('web.sr_review_note')}</p>
      <Field htmlFor={id} label={t('web.sr_reference')}>
        <Input
          id={id}
          disabled={save.isPending}
          maxLength={120}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      {save.isError && (
        <Banner tone="danger">
          {messageFor(save.error)} <ErrorRef error={save.error} />
        </Banner>
      )}
      <Button type="submit" disabled={!reference || save.isPending}>
        {t('web.sr_review_action')}
      </Button>
    </form>
  );
}
