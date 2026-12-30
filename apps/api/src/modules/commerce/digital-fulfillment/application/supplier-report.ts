import type { SupplierEvidenceRow, SupplierReport } from '@nexa/contracts';

type ReportRow = SupplierReport['rows'][number];
function finding(row: SupplierEvidenceRow): ReportRow['finding'] {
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
    const gross =
      complete &&
      row.status === 'EXECUTED' &&
      row.actual !== null &&
      row.sales !== null &&
      row.refunds !== null &&
      row.currency === row.saleCurrency
        ? (BigInt(row.sales) - BigInt(row.refunds) - BigInt(row.actual)).toString()
        : null;
    return {
      ...row,
      finding: issue,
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
      field: 'actual' | 'variance' | 'sales' | 'refunds' | 'gatewayFee' | 'compensation' | 'gross',
    ) => {
      let total = 0n;
      for (const row of group) {
        const value = row[field];
        if (value === null || (field === 'actual' && row.variance === null)) return null;
        if (field !== 'actual' && field !== 'variance' && row.currency !== row.saleCurrency)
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
