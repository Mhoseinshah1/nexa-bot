import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SettingsPage } from '../../apps/web/src/pages/settings';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, setting, stubApi } from './harness';

const key = 'costs.gateway_fee_rates';
const inactive = { basisPoints: 45, basis: 'FINAL' };
const row = setting({
  key,
  version: 3,
  source: 'TENANT',
  configures: null,
  value: {
    MANUAL_TRANSFER: { basisPoints: 50, basis: 'INITIAL' },
    TELEGRAM_STARS: inactive,
  },
});

function gateway(provider: string, displayName: string, sortOrder: number, status = 'ACTIVE') {
  return {
    provider,
    displayName,
    status,
    sortOrder,
    instructions: null,
    minAmountMinor: '0',
    maxAmountMinor: '0',
    currency: 'IRT',
    eligibility: {
      activateAfterPayments: 0,
      deactivateAfterPayments: 0,
      activateAfterAccountDays: 0,
    },
    topupCashbackPercent: 0,
    customerFeeBasisPoints: 0,
    allowServicePurchase: true,
    allowWalletTopup: true,
    createdAt: '2026-09-10T12:30:00.000Z',
    updatedAt: '2026-09-10T12:30:00.000Z',
  };
}
async function openFees(mayEdit = true) {
  const gateways = [
    gateway('TONPAYS', 'درگاه دوم', 2),
    gateway('MANUAL_TRANSFER', 'درگاه اول', 1),
    gateway('TELEGRAM_STARS', 'درگاه غیرفعال', 3, 'DISABLED'),
  ];
  const api = stubApi([
    { url: '/settings', body: { settings: [row] } },
    { url: '/payment-gateways', body: { gateways } },
    { url: '/settings/' + key, body: { setting: row, changed: true } },
  ]);
  renderPage(<SettingsPage mayViewGateways mayEdit={mayEdit} denied={false} />);
  const first = within(await screen.findByRole('group', { name: /درگاه اول/u }));
  const second = within(screen.getByRole('group', { name: /درگاه دوم/u }));
  return { first, second, posts: () => api.calls.filter((c) => c.method === 'POST') };
}
const save = () => fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));
const enter = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe('payment gateway cost estimates', () => {
  it('edits each active rate and basis independently and retains the collapsed disabled gateway', async () => {
    const { first, second, posts } = await openFees();
    expect(screen.getByText('درگاه غیرفعال').closest('details')).not.toHaveAttribute('open');
    enter(first.getByRole('textbox'), '۱٫۲۵');
    enter(second.getByRole('textbox'), '0');
    enter(second.getByRole('combobox'), 'FINAL');
    save();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toMatchObject({
      expectedVersion: 3,
      value: {
        MANUAL_TRANSFER: { basisPoints: 125, basis: 'INITIAL' },
        TONPAYS: { basisPoints: 0, basis: 'FINAL' },
        TELEGRAM_STARS: inactive,
      },
    });
  });
  it('blocks invalid percentages, then clears only the blank rule', async () => {
    const { first, second, posts } = await openFees();
    const field = second.getByRole('textbox');
    for (const value of ['101', '1.235', '-1']) {
      enter(field, value);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText(t('web.fee_invalid'))).toBeInTheDocument();
      save();
      expect(posts()).toHaveLength(0);
    }
    enter(field, '2.34');
    enter(first.getByRole('textbox'), '');
    save();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toMatchObject({
      value: { TONPAYS: { basisPoints: 234, basis: 'INITIAL' }, TELEGRAM_STARS: inactive },
    });
    expect(posts()[0]?.body).not.toHaveProperty('value.MANUAL_TRANSFER');
  });
  it('keeps rate and basis controls disabled for read-only access', async () => {
    const { first, second } = await openFees(false);
    for (const group of [first, second]) {
      expect(group.getByRole('textbox')).toBeDisabled();
      expect(group.getByRole('combobox')).toBeDisabled();
    }
  });
});
