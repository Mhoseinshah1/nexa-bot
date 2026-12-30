import type { SupplierEvidenceRow, SupplierReport } from '@nexa/contracts';

import { costAtSnapshot, netOrderProfit } from '../../costs/domain/cost.js';

type ReportRow = SupplierReport['rows'][number];
export function finding(
  row: Pick<SupplierEvidenceRow, 'status' | 'actual' | 'estimated' | 'reference' | 'duplicate'>,
): ReportRow['finding'] {
  if (row.status === 'UNCERTAIN') return 'UNCERTAIN';
  if (row.status === 'COMMITTED') return 'OPEN';
  if (!row.reference?.trim() || row.actual === null) return 'MISSING';
  if (row.duplicate) return 'DUPLICATE';
  if (row.status === 'NOT_EXECUTED') return BigInt(row.actual) === 0n ? 'MATCH' : 'FAILED_CHARGE';
  return row.actual === row.estimated ? 'MATCH' : 'VARIANCE';
}

function margin(gross: string | null, sales: string | null, refunds: string | null) {
  if (gross === null || sales === null || refunds === null) return null;
  const revenue = BigInt(sales) - BigInt(refunds);
  return revenue > 0n ? ((BigInt(gross) * 10000n) / revenue).toString() : null;
}

// Manual reconciliation is a recorded charge, never independent confirmation
// of a provider balance. An unresolved duplicate poisons the total instead of
// counting it twice or silently dropping the disputed purchase.
export function supplierReport(evidence: SupplierEvidenceRow[]): SupplierReport {
  const rows = evidence.map((row): ReportRow => {
    const issue = finding(row);
    const complete = issue === 'MATCH' || issue === 'VARIANCE' || issue === 'FAILED_CHARGE';
    const variance =
      complete && row.actual !== null
        ? (BigInt(row.actual) - BigInt(row.estimated)).toString()
        : null;
    const principal = complete && row.actual !== null ? BigInt(row.actual) : null;
    const converted =
      principal === null
        ? null
        : costAtSnapshot(principal, row.currency, row.saleCurrency, row.actualFx);
    const convertedActual =
      converted !== null && converted.toString() === row.convertedActual
        ? row.convertedActual
        : null;
    const atEstimate =
      principal === null || row.currency === row.saleCurrency
        ? null
        : costAtSnapshot(principal, row.currency, row.saleCurrency, row.estimateFx);
    const fxDifference =
      convertedActual !== null && atEstimate !== null
        ? (BigInt(convertedActual) - atEstimate).toString()
        : null;
    // Giving up on delivery only requests a refund. The evidence reader
    // attributes sales and completed same-currency refunds to a single purchase.
    const refundedFailure =
      row.status === 'NOT_EXECUTED' &&
      (row.delivery === 'REFUND_REQUESTED' || row.delivery === 'REFUNDED') &&
      row.sales !== null &&
      BigInt(row.sales) > 0n &&
      row.refunds === row.sales;
    const gross =
      (row.status === 'EXECUTED' || refundedFailure) &&
      convertedActual !== null &&
      row.directCost != null &&
      row.sales !== null &&
      row.refunds !== null
        ? (BigInt(row.sales) - BigInt(row.refunds) - BigInt(row.directCost)).toString()
        : null;
    const net =
      gross !== null &&
      row.gatewayFee !== null &&
      row.compensation !== null &&
      row.customerFee != null &&
      row.rewards != null
        ? netOrderProfit(
            BigInt(gross),
            BigInt(row.customerFee),
            BigInt(row.gatewayFee),
            BigInt(row.compensation),
            BigInt(row.rewards),
          ).toString()
        : null;
    return {
      ...row,
      finding: issue,
      missingCost: row.actual === null,
      missingReference: !row.reference?.trim(),
      convertedActual,
      fxDifference,
      net,
      variance,
      gross,
      marginBps: margin(gross, row.sales, row.refunds),
    };
  });
  // A mutable mapping or label cannot identify an older purchase. Keep legacy
  // entries without a frozen identity separate from identified purchases.
  const groups = new Map<string, ReportRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.supplierId ?? null,
      row.supplierId ? null : row.supplierName,
      row.currency,
      row.saleCurrency,
    ]);
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  const totals = Array.from(groups.values(), (group) => {
    const first = group[0];
    if (!first) throw new Error('Empty supplier group');
    const { currency, supplierName } = first;
    const count = (status: ReportRow['status']) =>
      group.filter((row) => row.status === status).length;
    const sum = (
      field:
        | 'actual'
        | 'variance'
        | 'sales'
        | 'refunds'
        | 'gatewayFee'
        | 'compensation'
        | 'gross'
        | 'net'
        | 'customerFee'
        | 'rewards'
        | 'convertedActual'
        | 'fxDifference'
        | 'supplierFee'
        | 'directCost',
    ) => {
      let total = 0n;
      for (const row of group) {
        const value = row[field];
        if (value == null || (field === 'actual' && row.variance === null)) return null;
        if (
          field !== 'actual' &&
          field !== 'variance' &&
          row.currency !== row.saleCurrency &&
          row.convertedActual == null
        )
          return null;
        total += BigInt(value);
      }
      return total.toString();
    };
    const gross = sum('gross'),
      sales = sum('sales'),
      refunds = sum('refunds');
    return {
      currency,
      saleCurrency: first.saleCurrency,
      customerFee: sum('customerFee'),
      rewards: sum('rewards'),
      convertedActual: sum('convertedActual'),
      directCost: sum('directCost'),
      supplierFee: sum('supplierFee'),
      fxDifference: sum('fxDifference'),
      net: sum('net'),
      supplierName,
      supplierId: first.supplierId ?? null,
      count: group.length,
      executed: count('EXECUTED'),
      failed: count('NOT_EXECUTED'),
      pending: count('COMMITTED'),
      uncertain: count('UNCERTAIN'),
      estimated: group.reduce((n, row) => n + BigInt(row.estimated), 0n).toString(),
      actual: sum('actual'),
      variance: sum('variance'),
      sales,
      refunds,
      gatewayFee: sum('gatewayFee'),
      compensation: sum('compensation'),
      gross,
      marginBps: margin(gross, sales, refunds),
    };
  });
  return { rows, totals };
}
