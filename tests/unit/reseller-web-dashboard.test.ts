import { expect, it, vi } from 'vitest';
import { money } from '@nexa/contracts';
import { TenantMonthlyPeriods } from '../../apps/api/src/infrastructure/time/monthly-period';
import { ResellerWebDashboardService } from '../../apps/api/src/modules/commerce/reseller-panel/application/reseller-web-dashboard.service';

it('cuts the reseller’s monthly sales at the same instant as the admin report', async () => {
  const now = new Date('2026-09-25T08:30:00Z');
  const resellerSalesOf = vi.fn(async () => []);
  const dashboard = new ResellerWebDashboardService({
    wallet: {
      balanceForCustomer: async () => money(0n, 'IRT'),
      historyForCustomer: async () => ({ items: [] }),
    } as never,
    services: { expiring: async () => ({ active: 0, count: 0, rows: [] }) } as never,
    sales: { resellerSalesOf },
    products: { resellerPriceList: vi.fn() },
    periods: new TenantMonthlyPeriods(),
    presentation: {
      presentationFor: async () => ({ timezone: 'Asia/Tehran', calendar: 'jalali' }),
    } as never,
    clock: { now: () => now },
  });
  const scope = { tenantId: 'tenant', botInstanceId: 'bot' };
  const response = await dashboard.dashboard({
    scope,
    customer: { id: 'reseller' },
    standing: { tier: { name: 'پایه' }, reseller: {} },
  } as never);
  expect(response.monthSales.count).toBe(0);
  expect(resellerSalesOf).toHaveBeenCalledWith(scope, 'reseller', {
    from: new Date('2026-09-22T20:30:00Z'),
    to: now,
  });
});
