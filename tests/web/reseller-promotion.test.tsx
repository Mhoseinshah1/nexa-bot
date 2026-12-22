import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResellerPromotionResponse } from '@nexa/contracts';
import { ResellerPromotionCard } from '../../apps/web/src/pages/reseller-promotion';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const BASE: ResellerPromotionResponse = {
  customerId: 'c1',
  status: 'ACTIVE',
  state: 'SALES_BEFORE_ASSIGNMENT',
  tier: { id: 't1', name: 'نقره‌ای', rank: 1, threshold: { amount: '10', currency: 'IRT' } },
  next: { id: 't2', name: 'طلایی', rank: 2, threshold: { amount: '100', currency: 'IRT' } },
  achieved: { amount: '20', currency: 'IRT' },
  remaining: { amount: '80', currency: 'IRT' },
  monthAchieved: { amount: '120', currency: 'IRT' },
  otherCurrencySales: [],
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2027-01-01T00:00:00.000Z',
  countedFrom: '2026-12-10T00:00:00.000Z',
  assignedAt: '2026-12-10T00:00:00.000Z',
  evaluatedThrough: null,
  unrankedTiers: [{ id: 't3', name: 'برنزی' }],
  mixedCurrencies: true,
};

const answer = (body: ResellerPromotionResponse) =>
  stubApi([{ url: '/resellers/c1/promotion', body }]);

describe('W03: the promotion diagnosis card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the one reason, the figures behind it and the configuration problems', async () => {
    answer(BASE);
    renderPage(<ResellerPromotionCard customerId="c1" />);
    expect(
      await screen.findByText(t('web.reseller_promotion_before_assignment')),
    ).toBeInTheDocument();
    expect(screen.getByText(t('web.reseller_promotion_counted_from'))).toBeInTheDocument();
    expect(screen.getByText(/برنزی/u)).toBeInTheDocument();
    expect(screen.getByText(t('web.reseller_promotion_mixed_currencies'))).toBeInTheDocument();
  });

  it('draws no bar for a tier with nothing above it', async () => {
    answer({
      ...BASE,
      state: 'HIGHEST_TIER',
      next: null,
      achieved: null,
      remaining: null,
      monthAchieved: null,
      unrankedTiers: [],
      mixedCurrencies: false,
    });
    renderPage(<ResellerPromotionCard customerId="c1" />);
    expect(await screen.findByText(t('web.reseller_promotion_highest_tier'))).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});
