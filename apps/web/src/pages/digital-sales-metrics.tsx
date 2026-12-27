import { useQuery } from '@tanstack/react-query';
import { fetchCustomerPurchasesReport, type ReportRangeSelection } from '../api/client';
import { currencyLabel } from '../format';
import { t } from '../i18n/web.fa';
import { rangeIsComplete } from '../report-view';
import { Card, DataTable, Money, Num, StateSwitch } from '../ui/kit';

/**
 * Digital sales already have an authorized, settled-purchases report. Reuse its
 * digital section totals by native currency so currencies never mix.
 * The host pages render this only inside their existing reports.view gate.
 */
export function useDigitalSalesMetrics(selection: ReportRangeSelection, permitted = true) {
  return useQuery({
    queryKey: ['reports', 'customer-purchases', selection, '', ''],
    queryFn: () =>
      fetchCustomerPurchasesReport(selection, { granularity: undefined, currency: undefined }),
    enabled: permitted && rangeIsComplete(selection),
  });
}

export function DigitalSalesMetrics({ selection }: { selection: ReportRangeSelection }) {
  const query = useDigitalSalesMetrics(selection);
  return <DigitalSalesCard query={query} />;
}

export function DigitalSalesCard({ query }: { query: ReturnType<typeof useDigitalSalesMetrics> }) {
  const digitalSales = query.data?.digitalSales;
  return (
    <Card title={t('web.digital_sales_metrics')}>
      <p className="muted small">{t('web.digital_sales_vpn_note')}</p>
      <StateSwitch
        query={query}
        isEmpty={digitalSales?.totals.length === 0}
        empty={<p className="muted small">{t('web.digital_sales_empty')}</p>}
      >
        {digitalSales === undefined ? (
          <p className="muted small">{t('web.digital_sales_unavailable')}</p>
        ) : (
          <>
            <div className="kpi">
              <span className="kpi-label">{t('web.digital_sales_buyers')}</span>
              <strong>
                <Num value={digitalSales.buyers} />
              </strong>
            </div>
            <DataTable
              caption={t('web.digital_sales_metrics')}
              rows={digitalSales.totals}
              rowKey={(row) => row.currency}
              columns={[
                {
                  key: 'currency',
                  header: t('web.profit_currency'),
                  render: (row) => currencyLabel(row.currency),
                },
                {
                  key: 'orders',
                  header: t('web.digital_sales_orders'),
                  align: 'end',
                  render: (row) => <Num value={row.orders} />,
                },
                {
                  key: 'paidMinor',
                  header: t('web.digital_sales_paid'),
                  align: 'end',
                  render: (row) => (
                    <Money value={{ amountMinor: row.paidMinor, currency: row.currency }} />
                  ),
                },
                {
                  key: 'refundedMinor',
                  header: t('web.digital_sales_refunded'),
                  align: 'end',
                  render: (row) => (
                    <Money value={{ amountMinor: row.refundedMinor, currency: row.currency }} />
                  ),
                },
                {
                  key: 'netMinor',
                  header: t('web.digital_sales_net'),
                  align: 'end',
                  render: (row) => (
                    <Money value={{ amountMinor: row.netMinor, currency: row.currency }} />
                  ),
                },
              ]}
            />
          </>
        )}
      </StateSwitch>
    </Card>
  );
}
