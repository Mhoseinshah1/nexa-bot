import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { GROWTH_NOT_CONFIGURED } from '@nexa/contracts';
import { GrowthTab } from '../../apps/web/src/pages/growth';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/** W09, W10, W11 as the owner sees them. Every figure here is a fixture. */
const LINK = '019250ab-cdef-7012-8345-6789abcdef10';
const EMPTY = {
  funnel: { from: null, to: null, collectingSince: null, stages: [] },
  campaigns: {
    model: 'LAST_TOUCH',
    windowHours: null,
    collectingSince: null,
    incremental: 'NOT_MEASURED',
    links: [],
  },
};
const routes = (report: unknown = EMPTY) => [
  { url: '/growth/report', body: report },
  { url: '/growth/settings', method: 'POST', body: { ...GROWTH_NOT_CONFIGURED, version: 1 } },
  { url: '/growth/settings', body: GROWTH_NOT_CONFIGURED },
  { url: '/growth/links', body: { links: [] } },
  { url: '/bots', body: { bots: [] } },
];
const tab = (mayEdit = true) => <GrowthTab selection={{ range: 'THIS_MONTH' }} mayEdit={mayEdit} />;

describe('the growth tab', () => {
  it('starts off with no figure chosen, and will not switch on until the figures are stated', async () => {
    const api = stubApi(routes());
    renderPage(tab());
    const save = await screen.findByRole('button', { name: t('web.growth_save') });
    for (const key of ['retention_days', 'window_hours', 'cap_messages', 'cap_days'] as const) {
      expect((screen.getByLabelText(t(`web.growth_${key}`)) as HTMLInputElement).value).toBe('');
    }
    const digital = screen.getAllByLabelText(t('web.growth_digital_bot'));
    expect(digital).toHaveLength(4);
    for (const toggle of digital) expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.getAllByLabelText(t('web.growth_digital_web'))).toHaveLength(3);
    expect(screen.getAllByLabelText(t('web.growth_digital_mini'))).toHaveLength(3);
    fireEvent.click(screen.getByLabelText(t('web.growth_attribution_enable')));
    expect((save as HTMLButtonElement).disabled).toBe(true);
    screen.getByText(t('web.growth_problem_retention'));
    fireEvent.change(screen.getByLabelText(t('web.growth_retention_days')), {
      target: { value: '30' },
    });
    screen.getByText(t('web.growth_problem_window'));
    fireEvent.change(screen.getByLabelText(t('web.growth_window_hours')), {
      target: { value: '48' },
    });
    fireEvent.click(save);
    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    expect(api.calls.find((call) => call.method === 'POST')!.body).toMatchObject({
      attributionEnabled: true,
      funnelEnabled: false,
      recoveryEnabled: false,
      retentionDays: 30,
      attributionWindowHours: 48,
      recoveryMaxMessages: null,
      rules: [],
      version: 0,
    });
    cleanup();
  });

  it('says from when it counts, and that attributed is not caused', async () => {
    stubApi(
      routes({
        funnel: {
          from: '2026-12-10T00:00:00.000Z',
          to: '2026-12-22T00:00:00.000Z',
          collectingSince: '2026-12-10T00:00:00.000Z',
          stages: [
            { stage: 'ENTRY', customers: 12, orders: null },
            { stage: 'QUOTE_CREATED', customers: 4, orders: 5 },
          ],
        },
        campaigns: {
          ...EMPTY.campaigns,
          windowHours: 48,
          collectingSince: '2026-12-10T00:00:00.000Z',
          links: [
            {
              linkId: LINK,
              name: 'کانال',
              visitors: 9,
              buyers: 2,
              orders: 2,
              revenue: [{ amountMinor: '500000', currency: 'IRT' }],
              refundedOrders: 0,
            },
          ],
        },
      }),
    );
    renderPage(tab(false));
    await screen.findByText(t('web.growth_stage_entry'));
    screen.getByText('کانال');
    screen.getByText(t('web.growth_not_incremental'));
    expect(screen.queryByRole('button', { name: t('web.growth_save') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.growth_link_new') })).toBeNull();
    cleanup();
  });
});
