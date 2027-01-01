import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { SupportAssistantPage } from '../../apps/web/src/pages/support-assistant';
import { QualityCard } from '../../apps/web/src/pages/support-analytics';
import { SupportSimulation } from '../../apps/web/src/pages/support-simulation';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

describe('support assistant', () => {
  it('AI-13: silence and clarification cannot produce a perfect accuracy or confirmed resolution', () => {
    const { container } = renderPage(
      <QualityCard
        quality={{
          deliveredAnswers: 0,
          clarifications: 1,
          silent: 1,
          staleBlocked: 0,
          handoffSamples: 0,
          handoffMedianMs: null,
          feedbackCorrect: 0,
          feedbackRated: 0,
          observed24h: 0,
          observed72h: 0,
          returned24h: 0,
          returned72h: 0,
        }}
      />,
    );
    expect(container.textContent).not.toMatch(/۱۰۰|100/u);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });
  it('AI-12: starts in the synthetic flow', async () => {
    stubApi([
      {
        url: '/support/assistant/simulate',
        method: 'POST',
        body: [
          { answer: 'نمونهٔ پاسخ', action: 'ANSWER', reason: 'آزمایش', tools: [], sources: [] },
        ],
      },
    ]);
    renderPage(<SupportSimulation />);
    fireEvent.change(screen.getByLabelText(t('web.sim_message')), {
      target: { value: 'هنوز قطعه' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.sim_next') }));
    expect(await screen.findByText('نمونهٔ پاسخ')).toBeTruthy();
  });
  it('shows the selected store before a proposal and discards it on request', async () => {
    const tenantId = '0181c646-1234-7521-91bb-ff665dd527b4';
    stubApi([
      {
        url: '/support/assistant',
        body: { tenantId, store: 'فروشگاه آزمایشی', reviewDue: 1, enabled: true },
      },
      {
        url: '/support/assistant/turn',
        method: 'POST',
        body: {
          store: 'فروشگاه آزمایشی',
          text: 'پیش‌نمایش رخداد',
          proposal: { token: tenantId, expiresAt: new Date(Date.now() + 300000).toISOString() },
        },
      },
    ]);
    renderPage(<SupportAssistantPage denied={false} canManage />);
    expect(await screen.findByText(/فروشگاه آزمایشی/u)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(t('web.assistant_prompt')), {
      target: { value: 'اتصال آلمان مشکل دارد' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.assistant_send') }));
    await screen.findByText('پیش‌نمایش رخداد');
    fireEvent.click(screen.getByRole('button', { name: t('web.assistant_cancel') }));
    expect(screen.queryByText(t('web.assistant_confirm'))).toBeNull();
  });
});
