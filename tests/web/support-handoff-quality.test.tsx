import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SupportHandoffQuality } from '../../apps/web/src/pages/support-handoff-quality';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const ID = '01900000-0000-7000-8000-000000000001';
const URL = `/support-ai/handoffs/${ID}/label`;

for (const channel of ['BUSINESS', 'TICKET'] as const) {
  describe(`${channel} handoff quality`, () => {
    it('sends an eligible label on its native channel', async () => {
      const api = stubApi([
        {
          url: URL,
          method: 'POST',
          body: { quality: { source: 'OPERATOR', label: 'UNNECESSARY_HANDOFF' }, changed: true },
        },
      ]);
      renderPage(
        <SupportHandoffQuality
          id={ID}
          channel={channel}
          threadId="thread"
          mayLabel
          view={{ source: 'OPERATOR', label: null }}
        />,
      );
      const unnecessary = screen.getByRole('button', { name: t('web.sa_handoff_unnecessary') });
      fireEvent.click(unnecessary);
      await waitFor(() => expect(api.calls).toHaveLength(1));
      expect(api.calls[0]).toMatchObject({
        method: 'POST',
        body: { channel, label: 'UNNECESSARY_HANDOFF', idempotencyKey: expect.any(String) },
      });
      await waitFor(() => expect(unnecessary).not.toBeDisabled());
      expect(screen.queryByText(t('web.sa_handoff_label_failed'))).not.toBeInTheDocument();
    });
  });
}

it('shows existing labels and operational fallbacks without an available mutation', () => {
  const api = stubApi([]);
  const page = renderPage(
    <SupportHandoffQuality
      id={ID}
      channel="BUSINESS"
      threadId="thread"
      mayLabel={false}
      view={{ source: 'OPERATOR', label: 'CORRECT_HANDOFF' }}
    />,
  );
  expect(screen.getByText(t('web.sa_handoff_correct'))).toBeInTheDocument();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  page.rerender(
    <SupportHandoffQuality
      id={ID}
      channel="BUSINESS"
      threadId="thread"
      mayLabel
      view={{ source: 'BUDGET_FALLBACK', label: 'CORRECT_HANDOFF' }}
    />,
  );
  expect(screen.getByText(t('web.sa_handoff_budget'))).toBeInTheDocument();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(api.calls).toEqual([]);
});

it('explains a missing handoff in Persian', async () => {
  stubApi([
    {
      url: URL,
      method: 'POST',
      status: 404,
      body: {
        error: {
          kind: 'NOT_FOUND',
          code: 'support_ai.handoff_not_found',
          message: 'No such support handoff.',
          correlationId: 'handoff-test',
        },
      },
    },
  ]);
  renderPage(
    <SupportHandoffQuality
      id={ID}
      channel="BUSINESS"
      threadId="thread"
      mayLabel
      view={{ source: 'OPERATOR', label: null }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: t('web.sa_handoff_correct') }));
  expect(await screen.findByText('این ارجاع پیدا نشد.')).toBeInTheDocument();
  expect(screen.queryByText('No such support handoff.')).not.toBeInTheDocument();
});
