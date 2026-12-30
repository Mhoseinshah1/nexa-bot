import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  TETRAPAY_ADMIN_ROUTES,
  type TetraPayConsole,
  type TetraPaySandboxAttemptView,
} from '@nexa/contracts';
import { TetraPayConsolePanel } from '../../apps/web/src/pages/tetrapay-console';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const botId = '018f0000-0000-7000-8000-000000000001';
const attemptId = '018f0000-0000-7000-8000-000000000002';
const sandbox: TetraPayConsole = {
  environment: 'SANDBOX',
  perPaymentWebhook: true,
  sandboxWebhookUrl: 'https://test.example/payments/webhook/tetrapay-sandbox/test',
  bots: [{ id: botId, username: 'test_tetra_bot' }],
  attempts: [],
  productionUnderpayments: [],
};

describe('the TetraPay console', () => {
  it.each([null, 'accept', 'reject'] as const)(
    'shows the public payment link and permitted decisions (retry %s)',
    async (decision) => {
      const paymentCode = 'ABC23XYZ';
      const data: TetraPayConsole = {
        ...sandbox,
        environment: 'PRODUCTION',
        productionUnderpayments: [
          {
            paymentId: attemptId,
            paymentCode,
            walletTopup: true,
            canAccept: true,
            decision,
            responseCode: decision === null ? null : 'RETRY_ALLOWED',
            evidence: {
              status: 'pending',
              figures: null,
              method: null,
              paidAt: null,
              expiresAt: null,
              verifiedBefore: null,
              partial: false,
              underpaid: {
                receivedRial: '50000',
                shortfallRial: '51000',
                netIfAcceptedRial: '49250',
                feeIfAcceptedRial: '750',
                decideBy: '2026-11-27T01:00:00.000Z',
              },
            },
          },
        ],
      };
      stubApi([{ url: TETRAPAY_ADMIN_ROUTES.console, body: data }]);
      const { container } = renderPage(<TetraPayConsolePanel mayEdit={false} />);
      const summaryCode = await screen.findByText(paymentCode, { selector: 'summary *' });
      fireEvent.click(summaryCode.closest('summary')!);
      expect(screen.getByRole('link', { name: paymentCode })).toHaveAttribute(
        'href',
        `/payments/${attemptId}`,
      );
      expect(container.textContent).not.toContain(attemptId.slice(0, 8));
      if (decision !== null) {
        expect(
          screen.getByRole('button', {
            name: t(
              decision === 'accept' ? 'web.tetrapay_partial_accept' : 'web.tetrapay_partial_reject',
            ),
          }),
        ).toBeInTheDocument();
        expect(
          screen.queryByRole('button', {
            name: t(
              decision === 'accept' ? 'web.tetrapay_partial_reject' : 'web.tetrapay_partial_accept',
            ),
          }),
        ).not.toBeInTheDocument();
      }
    },
  );

  it('gets explicit confirmation before changing the mode and shows a Persian Sandbox warning', async () => {
    const api = stubApi([
      {
        url: TETRAPAY_ADMIN_ROUTES.console,
        method: 'GET',
        body: { ...sandbox, environment: 'PRODUCTION' },
      },
      { url: TETRAPAY_ADMIN_ROUTES.settings, method: 'POST', body: sandbox },
    ]);
    renderPage(<TetraPayConsolePanel mayEdit />);
    const select = await screen.findByRole('combobox', { name: t('web.tetrapay_environment') });
    fireEvent.change(select, { target: { value: 'SANDBOX' } });
    expect(screen.getByText(t('web.tetrapay_sandbox_warning'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.payment_gateway_save') }));
    const modal = screen.getByRole('alertdialog');
    expect(api.calls.filter(({ method }) => method === 'POST')).toEqual([]);
    fireEvent.click(within(modal).getByRole('button', { name: t('web.payment_gateway_save') }));
    await waitFor(() =>
      expect(api.calls.at(-1)).toMatchObject({
        method: 'POST',
        body: {
          environment: 'SANDBOX',
          perPaymentWebhook: true,
          idempotencyKey: expect.any(String),
        },
      }),
    );
    expect(await screen.findByRole('button', { name: t('web.tetrapay_create') })).toBeDisabled();
  });

  it('offers no Sandbox or configuration mutations to a viewer', async () => {
    const api = stubApi([{ url: TETRAPAY_ADMIN_ROUTES.console, body: { ...sandbox, bots: [] } }]);
    renderPage(<TetraPayConsolePanel mayEdit={false} />);
    expect(await screen.findByText(t('web.tetrapay_sandbox_warning'))).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: t('web.tetrapay_create') }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(api.calls.map(({ method }) => method)).toEqual(['GET']);
  });

  it('submits the selected Sandbox scenario, exact amount, bot, and disabled-by-default partial option', async () => {
    const attempt: TetraPaySandboxAttemptView = {
      id: attemptId,
      environment: 'SANDBOX',
      purpose: 'RENEWAL',
      state: 'OPEN',
      amountRial: '105000',
      paymentUrl: 'https://sandbox.tetra98.com/pay/mock',
      botPaymentUrl: null,
      createdAt: '2026-11-27T00:00:00.000Z',
      retainedUntil: '2026-11-27T12:00:00.000Z',
      errorCode: null,
      evidence: null,
      testCreditRial: null,
      testEntitlement: false,
    };
    const api = stubApi([
      { url: TETRAPAY_ADMIN_ROUTES.console, method: 'GET', body: sandbox },
      { url: TETRAPAY_ADMIN_ROUTES.sandbox, method: 'POST', body: attempt },
    ]);
    renderPage(<TetraPayConsolePanel mayEdit />);
    fireEvent.change(await screen.findByRole('combobox', { name: t('web.tetrapay_purpose') }), {
      target: { value: 'RENEWAL' },
    });
    fireEvent.change(screen.getByLabelText(t('web.tetrapay_amount_rial')), {
      target: { value: '105000' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.tetrapay_create') }));
    await waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: {
          purpose: 'RENEWAL',
          amountRial: '105000',
          botInstanceId: botId,
          allowPartial: false,
        },
      }),
    );
  });
});
