import { useQuery } from '@tanstack/react-query';
import { fetchDigitalSales, type ReportRangeSelection } from '../api/client';
import { DASHBOARD_SUMMARY_REFRESH_MS } from '@nexa/contracts';
import { pollUnlessFinal } from '../polling';
import { staleAfterError } from '../view-state';
import { currencyLabel } from '../format';
import { t } from '../i18n/web.fa';
import { formatInstantIn, rangeIsComplete } from '../report-view';
import { Card, DataTable, Money, Num, StateSwitch } from '../ui/kit';

// Keep the full purchase report (including its named customers) off both sales cards.
export function useDigitalSalesMetrics(
  selection: ReportRangeSelection,
  permitted = true,
  live = false,
) {
  return useQuery({
    queryKey: ['reports', 'digital-sales', selection],
    queryFn: ({ signal }) => fetchDigitalSales(selection, signal),
    enabled: permitted && rangeIsComplete(selection),
    refetchInterval: live ? pollUnlessFinal(DASHBOARD_SUMMARY_REFRESH_MS) : false,
  });
}

export function DigitalSalesMetrics({ selection }: { selection: ReportRangeSelection }) {
  const query = useDigitalSalesMetrics(selection);
  return <DigitalSalesCard query={query} />;
}

export function DigitalSalesCard({ query }: { query: ReturnType<typeof useDigitalSalesMetrics> }) {
  const digitalSales = query.data?.digitalSales;
  const period = query.data?.period;
  return (
    <Card
      title={t('web.digital_sales_metrics')}
      hint={
        period && (query.isSuccess || staleAfterError(query))
          ? t('web.dashboard_updated_at') +
            ' ' +
            formatInstantIn(period.generatedAt, period.timezone, period.calendar)
          : undefined
      }
    >
      <p className="muted small">{t('web.digital_sales_vpn_note')}</p>
      {query.error instanceof Error && query.error.name === 'ZodError' && (
        <p className="muted small">{t('web.digital_sales_unavailable')}</p>
      )}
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
