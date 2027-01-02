import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SupportAssistantPage } from '../../apps/web/src/pages/support-assistant';
import { QualityCard } from '../../apps/web/src/pages/support-analytics';
import { SupportSimulation } from '../../apps/web/src/pages/support-simulation';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';
import type { OpsOverview } from '@nexa/contracts';

const overview = (tenantId: string, change: Partial<OpsOverview> = {}): OpsOverview => ({
  tenantId,
  store: 'فروشگاه آزمایشی',
  enabled: true,
  adminAi: false,
  automationPaused: false,
  counts: { incidents: 1, reviewDue: 1, instructions: 2, pending: 0, waiting: 3 },
  incidents: [],
  budget: null,
  turns: [],
  suggestion: null,
  ...change,
});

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
        url: '/support/operations',
        body: overview(tenantId),
      },
      {
        url: '/support/operations/turn',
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

  const TENANT = '0181c646-1234-7521-91bb-ff665dd527b4';
  const TOKEN = '0181c646-1234-7521-91bb-ff665dd527b5';
  const soon = () => new Date(Date.now() + 300_000).toISOString();
  const say = async (text: string) => {
    fireEvent.change(await screen.findByLabelText(t('web.assistant_prompt')), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.assistant_send') }));
  };
  const stub = (reply: Record<string, unknown>, more: Parameters<typeof stubApi>[0] = []) =>
    stubApi([
      { url: '/support/operations', body: overview(TENANT) },
      { url: '/support/operations/turn', method: 'POST', body: { store: 'x', ...reply } },
      ...more,
    ]);

  it('shows the whole preview, the clauses it did not use, and cancels on the server', async () => {
    const api = stub({
      text: 'این تغییر را ثبت کنم؟',
      preview: [
        {
          title: 'اختلال اتصال',
          understood: 'مولتی‌لوکیشن روی همراه اول',
          included: ['مولتی‌لوکیشن'],
          excluded: ['ایرانسل'],
          customerText: 'اختلال گزارش شده است.',
          lifetime: 'تا بازبینی',
          reviewAt: '۱۲:۰۰',
          services: 4,
          conversations: 2,
          sends: 'پیامی ارسال نمی‌شود.',
          sample: null,
          conflicts: [],
          before: null,
          after: null,
        },
      ],
      unused: ['به حسین هم خبر بده'],
      proposal: { token: TOKEN, expiresAt: soon() },
    });
    renderPage(<SupportAssistantPage denied={false} canManage />);
    await say('مولتی لوکیشن روی همراه اول مشکل داره');
    expect(await screen.findByText('ایرانسل')).toBeTruthy();
    expect(screen.getByText('به حسین هم خبر بده')).toBeTruthy();
    expect(screen.getByText('پیامی ارسال نمی‌شود.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t('web.assistant_cancel') }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
        tenantId: TENANT,
        turn: { kind: 'CANCEL', token: TOKEN },
      }),
    );
  });

  it('waits for a sentence the assistant process is reading and then shows its answer', async () => {
    stub({ text: 'در حال بررسی است…', pending: TOKEN }, [
      {
        url: `/support/operations/requests/${TOKEN}`,
        body: { done: true, reply: { store: 'x', text: 'پاسخ خوانده‌شده' } },
      },
    ]);
    renderPage(<SupportAssistantPage denied={false} canManage />);
    await say('یک جملهٔ پیچیده');
    expect(await screen.findByText('پاسخ خوانده‌شده')).toBeTruthy();
  });

  it('requires the exact recipient count before a large list can be confirmed', async () => {
    stub({ text: 'پیگیری', proposal: { token: TOKEN, expiresAt: soon(), needsCount: 62 } });
    renderPage(<SupportAssistantPage denied={false} canManage />);
    await say('به همه خبر بده');
    const confirm = (await screen.findByRole('button', {
      name: t('web.assistant_confirm'),
    })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(t('web.ops_count_confirm')), {
      target: { value: '۶۲' },
    });
    expect(confirm.disabled).toBe(false);
  });

  it('sends only an exact typed Persian count with its proposal token', async () => {
    const api = stub({
      text: 'پیگیری',
      proposal: { token: TOKEN, expiresAt: soon(), needsCount: 34 },
    });
    renderPage(<SupportAssistantPage denied={false} canManage />);
    await say('به منتظرها خبر بده');
    const field = await screen.findByLabelText(t('web.ops_count_confirm'));
    const button = screen.getByRole('button', { name: t('web.assistant_confirm') });
    fireEvent.change(field, { target: { value: '۳۵' } });
    fireEvent.click(button);
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    fireEvent.change(field, { target: { value: '۳۴' } });
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
        tenantId: TENANT,
        turn: { kind: 'CONFIRM', token: TOKEN, count: 34 },
      }),
    );
  });

  it('snoozes by the chosen time and asks before an incident is marked resolved', async () => {
    const incident = {
      id: TOKEN,
      title: 'اختلال آلمان',
      version: 3,
      reviewAt: '2026-12-30T08:00:00.000Z',
      due: true,
      waiting: 2,
    };
    const api = stubApi([
      { url: '/support/operations', body: overview(TENANT, { incidents: [incident] }) },
      {
        url: `/support/operations/incidents/${TOKEN}/review`,
        method: 'POST',
        body: { text: 'ثبت شد' },
      },
    ]);
    renderPage(<SupportAssistantPage denied={false} canManage />);
    fireEvent.click(await screen.findByRole('tab', { name: /اختلال‌ها/u }));
    expect(screen.queryByRole('tab', { name: t('web.ops_tab_simulator') })).toBeNull();
    fireEvent.change(await screen.findByLabelText(t('web.ops_snooze_for')), {
      target: { value: '180' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.ops_snooze') }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.url.includes('/review'))?.body).toMatchObject({
        expectedVersion: 3,
        action: 'SNOOZE',
        minutes: 180,
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: t('web.ops_resolved') }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(api.calls.some((c) => c.url.includes('/resolve'))).toBe(false);
  });
});
