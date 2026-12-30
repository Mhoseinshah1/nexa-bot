import { describe, expect, it } from 'vitest';
import { supplierReportQuerySchema, type SupplierEvidenceRow } from '@nexa/contracts';
import { supplierReport } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/supplier-report';

const base: SupplierEvidenceRow = {
  intentId: 'a',
  orderId: 'b',
  createdAt: '2026-01-02T00:00:00Z',
  supplierName: 'test',
  sku: 'A',
  quantity: 1,
  product: 'test',
  variant: 'A',
  category: null,
  tier: null,
  status: 'EXECUTED',
  delivery: 'DELIVERED',
  currency: 'IRT',
  saleCurrency: 'IRT',
  estimated: '60',
  actual: '65',
  convertedActual: '65',
  directCost: '65',
  reference: 'one',
  duplicate: false,
  sales: '100',
  refunds: '0',
  gatewayFee: null,
  compensation: null,
  paymentId: null,
  reviewedAt: null,
};
describe('supplier report evidence', () => {
  it('keeps distinct currencies and never assumes an FX rate', () => {
    const result = supplierReport([base, { ...base, intentId: 'b', currency: 'IRR' }]);
    expect(result.totals).toMatchObject([
      {
        currency: 'IRT',
        actual: '65',
        variance: '5',
        gross: '35',
        marginBps: '3500',
        gatewayFee: null,
      },
      { currency: 'IRR', actual: '65', gross: null, sales: null, marginBps: null },
    ]);
  });
  it('surfaces conflicting, missing and pending evidence without zero-filling charges', () => {
    const result = supplierReport([
      { ...base, duplicate: true },
      { ...base, actual: null },
      { ...base, status: 'UNCERTAIN', actual: null },
      { ...base, status: 'NOT_EXECUTED' },
    ]);
    expect(result.rows.map((row) => row.finding)).toEqual([
      'DUPLICATE',
      'MISSING',
      'UNCERTAIN',
      'FAILED_CHARGE',
    ]);
    expect(result.totals).toMatchObject([
      { count: 4, uncertain: 1, failed: 1, gross: null, actual: null },
    ]);
  });
  it('attributes the failed charge only after a fully refunded, abandoned delivery', () => {
    const row: SupplierEvidenceRow = {
      ...base,
      status: 'NOT_EXECUTED',
      delivery: 'REFUND_REQUESTED',
      actual: '20',
      convertedActual: '20',
      directCost: '20',
      refunds: '100',
    };
    const result = supplierReport([row]);
    for (const list of [result.rows, result.totals])
      expect(list).toMatchObject([{ gross: '-20', marginBps: null, net: null }]);
    expect(result.rows[0]?.finding).toBe('FAILED_CHARGE');
    const zero = supplierReport([
      { ...row, delivery: 'REFUNDED', actual: '0', convertedActual: '0', directCost: '0' },
    ]);
    expect(zero.rows).toMatchObject([{ finding: 'MATCH', gross: '0' }]);
    for (const change of [
      { actual: null },
      { status: 'UNCERTAIN' },
      { delivery: 'RECONCILING' },
      { refunds: '99' },
      { refunds: '101' },
      { refunds: null },
      { sales: null },
      { sales: '0', refunds: '0' },
      { reference: null },
      { duplicate: true },
      { convertedActual: null },
      { currency: 'USDT' },
      { directCost: null },
    ] satisfies Partial<SupplierEvidenceRow>[]) {
      const unknown = supplierReport([{ ...row, ...change }]);
      for (const list of [unknown.rows, unknown.totals])
        expect(list).toMatchObject([{ gross: null, net: null }]);
    }
  });
  it('never counts ambiguous revenue and preserves exact large amounts', () => {
    const result = supplierReport([{ ...base, actual: '999999999999999999', sales: null }]);
    expect(result.totals).toMatchObject([
      { actual: '999999999999999999', variance: '999999999999999939', sales: null, gross: null },
    ]);
  });
  it('keeps suppliers in separate groups for the same currency', () => {
    const result = supplierReport([
      base,
      { ...base, intentId: 'b', supplierName: 'second', actual: '90' },
    ]);
    expect(result.totals).toMatchObject([
      { supplierName: 'test', actual: '65' },
      { supplierName: 'second', actual: '90' },
    ]);
  });
  it('rejects invalid windows and unknown filters', () => {
    const from = base.createdAt;
    for (const to of [from, '2028-01-01T00:00:00Z'])
      expect(supplierReportQuerySchema.safeParse({ from, to }).success).toBe(false);
    expect(
      supplierReportQuerySchema.safeParse({ from, to: '2026-01-03T00:00:00Z', tenantId: 'other' })
        .success,
    ).toBe(false);
  });
});

it('tracks stable identities across renames and retains failed paid attempts without allocating sales', () => {
  const rows = supplierReport([
    { ...base, supplierId: 'one', status: 'NOT_EXECUTED', sales: null },
    { ...base, supplierId: 'one', supplierName: 'renamed', intentId: 'b', sales: null },
    { ...base, supplierId: 'two', intentId: 'c' },
  ]).totals;
  expect(rows).toMatchObject([
    { supplierId: 'one', count: 2, failed: 1, actual: '130', gross: null, sales: null },
    { supplierId: 'two', count: 1, actual: '65' },
  ]);
});

it('uses the entire effective order cost and preserves missing evidence', () => {
  const row = {
    ...base,
    directCost: '75',
    supplierFee: '10',
    gatewayFee: '3',
    compensation: '2',
    customerFee: '1',
    rewards: '4',
  };
  const report = supplierReport([row]);
  for (const list of [report.rows, report.totals])
    expect(list).toMatchObject([{ gross: '25', supplierFee: '10', net: '17' }]);
  expect(supplierReport([{ ...row, directCost: null }]).rows[0]?.gross).toBeNull();
  expect(supplierReport([{ ...row, compensation: null }]).rows[0]?.net).toBeNull();
  expect(
    supplierReport([
      { ...row, reference: null },
      { ...row, actual: null },
    ]).rows,
  ).toMatchObject([
    { missingReference: true, missingCost: false },
    { missingReference: false, missingCost: true },
  ]);
});

it('replays both rate snapshots on the actual principal and separates sale currencies', () => {
  const actualFx = {
    base: 'USDT',
    quote: 'IRT',
    source: 'WALLEX',
    fetchedAt: '2026-01-02T00:00:00Z',
    quoteId: 'q2',
    mantissa: '120',
    scale: 0,
  } as const;
  const estimateFx = { ...actualFx, quoteId: 'q1', mantissa: '100' };
  const row = {
    ...base,
    currency: 'USDT' as const,
    estimated: '800000',
    actual: '500000',
    convertedActual: '60',
    directCost: '60',
    actualFx,
    estimateFx,
  };
  const { rows, totals } = supplierReport([row, { ...row, saleCurrency: 'IRR' }]);
  expect(rows).toMatchObject([
    { gross: '40', fxDifference: '10' },
    { gross: null, fxDifference: null },
  ]);
  expect(totals).toMatchObject([
    { saleCurrency: 'IRT', sales: '100', fxDifference: '10' },
    { saleCurrency: 'IRR', sales: null },
  ]);
  for (const patch of [
    { estimateFx: null },
    { estimateFx: { ...estimateFx, quoteId: null } },
    { convertedActual: '59' },
    { actualFx: null },
  ])
    expect(supplierReport([{ ...row, ...patch }]).rows[0]?.fxDifference).toBeNull();
});
