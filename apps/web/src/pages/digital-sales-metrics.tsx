import { useEffect } from 'react';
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
export function DigitalSalesMetrics({
  selection,
  onActivity,
}: {
  selection: ReportRangeSelection;
  onActivity?: (hasActivity: boolean | undefined) => void;
}) {
  const complete = rangeIsComplete(selection);
  const discovery = useQuery({
    queryKey: ['reports', 'customer-purchases', selection, '', ''],
    queryFn: () =>
      fetchCustomerPurchasesReport(selection, { granularity: undefined, currency: undefined }),
    enabled: complete,
  });
  const digitalSales = discovery.data?.digitalSales;
  const hasActivity =
    digitalSales !== undefined &&
    (digitalSales.buyers > 0 ||
      digitalSales.totals.some(
        (row) => row.orders > 0 || BigInt(row.paidMinor) !== 0n || BigInt(row.refundedMinor) !== 0n,
      ));
  useEffect(() => {
    if (discovery.data !== undefined)
      onActivity?.(digitalSales === undefined ? undefined : hasActivity);
  }, [discovery.data, digitalSales, hasActivity, onActivity]);

  return (
    <Card title={t('web.digital_sales_metrics')}>
      <p className="muted small">{t('web.digital_sales_vpn_note')}</p>
      <StateSwitch
        query={discovery}
        isEmpty={digitalSales !== undefined && !hasActivity}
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
