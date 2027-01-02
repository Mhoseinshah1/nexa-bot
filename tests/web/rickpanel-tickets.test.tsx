import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { RickpanelTicketDetail } from '@nexa/contracts';
import { RickpanelSettings, RickpanelTicketPage } from '../../apps/web/src/pages/rickpanel-tickets';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const ID = '0181c646-1234-7521-91bb-ff665dd527b4';
const SERVICE = '0181c646-1234-7521-91bb-ff665dd527b6';
const at = '2026-12-30T08:00:00.000Z';
const detail = (change: Partial<RickpanelTicketDetail> = {}): RickpanelTicketDetail => ({
  ticket: {
    id: ID,
    panelId: SERVICE,
    panelName: 'ریک',
    remoteId: 41,
    subject: 'قطعی',
    username: 'sara01',
    identity: 'VERIFIED',
    ticketId: SERVICE,
    ticketNumber: '12',
    serviceId: SERVICE,
    status: 'open',
    unread: true,
    lastActivityAt: at,
    lastSender: 'CUSTOMER',
    owner: 'HUMAN',
    syncError: null,
    failedReplies: 1,
  },
  draft: null,
  assistEnabled: true,
  automatic: true,
  emergency: true,
  messages: [
    {
      id: ID,
      sender: 'CUSTOMER',
      body: '<img src=x onerror=alert(1)>',
      at,
      state: null,
      attachments: [
        { id: 7, filename: 'shot.png', contentType: 'image/png', size: 9, allowed: true },
        { id: 8, filename: 'run.exe', contentType: 'x/y', size: 9, allowed: false },
      ],
    },
    { id: SERVICE, sender: 'STAFF', body: 'سلام', at, state: 'UNKNOWN', attachments: [] },
  ],
  ...change,
});
const page = (may: Partial<Parameters<typeof RickpanelTicketPage>[0]> = {}) => (
  <RickpanelTicketPage
    id={ID}
    denied={false}
    mayReply
    mayDraft
    mayClose
    mayLink
    mayRecharge
    mayExplain={false}
    {...may}
  />
);

describe('RickPanel tickets', () => {
  it.each([502, 409])('keeps the action key on retry after an unresolved %i', async (status) => {
    const api = stubApi([
      { url: `/rickpanel-support/tickets/${ID}`, body: detail() },
      {
        url: `/rickpanel-support/tickets/${ID}/action`,
        method: 'POST',
        status,
        body:
          status === 502
            ? null
            : {
                error: {
                  code: 'platform.idempotency_in_flight',
                  message: 'busy',
                  kind: 'CONFLICT',
                  correlationId: 'desk',
                },
              },
      },
    ]);
    renderPage(page());
    const close = await screen.findByRole('button', { name: t('web.rick_close') });
    const posts = () => api.calls.filter((c) => c.method === 'POST').map((c) => c.body);
    fireEvent.click(close);
    await screen.findByRole('alert');
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[0]).toEqual({ action: 'CLOSE', idempotencyKey: expect.any(String) });
    expect(posts()[1]).toEqual(posts()[0]);
  });

  it('draws customer text as text, offers only allowed files and never a resend of an unknown reply', async () => {
    stubApi([{ url: `/rickpanel-support/tickets/${ID}`, body: detail() }]);
    const { container } = renderPage(page());
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getByText(t('web.rick_m_UNKNOWN'))).toBeTruthy();
    const files = screen.getAllByRole('link').filter((a) => a.hasAttribute('download'));
    expect(files.map((a) => a.getAttribute('href'))).toEqual([
      expect.stringContaining(`/rickpanel-support/tickets/${ID}/attachments/7`),
    ]);
  });

  it('asks before an emergency recharge and reports an unclear answer without claiming success', async () => {
    const api = stubApi([
      { url: `/rickpanel-support/tickets/${ID}`, body: detail() },
      {
        url: `/rickpanel-support/services/${SERVICE}/emergency`,
        method: 'POST',
        body: { state: 'UNCERTAIN', code: 'UNCONFIRMED', customerText: null },
      },
    ]);
    renderPage(page());
    fireEvent.click(await screen.findByRole('button', { name: t('web.rick_emergency') }));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.click(
      [...dialog.querySelectorAll('button')].find(
        (b) => b.textContent === t('web.rick_emergency'),
      )!,
    );
    expect(await screen.findByText(t('web.rick_g_UNCONFIRMED'))).toBeTruthy();
    expect((screen.getByLabelText(t('web.rick_reply')) as HTMLTextAreaElement).value).toBe('');
  });

  it('a draft is put in the box only on request, and an old one cannot be used', async () => {
    stubApi([
      {
        url: `/rickpanel-support/tickets/${ID}`,
        body: detail({ draft: { state: 'READY', body: 'متن پیشنهادی', current: false } }),
      },
    ]);
    renderPage(page());
    expect(await screen.findByText(t('web.rick_draft_old'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('web.rick_draft_use') })).toBeNull();
  });

  it('hides every action a person has no permission for', async () => {
    stubApi([{ url: `/rickpanel-support/tickets/${ID}`, body: detail() }]);
    renderPage(
      page({
        mayReply: false,
        mayDraft: false,
        mayClose: false,
        mayLink: false,
        mayRecharge: false,
      }),
    );
    await screen.findByText('سلام');
    for (const label of [
      'web.rick_send',
      'web.rick_emergency',
      'web.rick_close',
      'web.rick_return',
      'web.rick_read',
    ] as const)
      expect(screen.queryByRole('button', { name: t(label) })).toBeNull();
  });

  it('cannot start synchronising until the read side effect is accepted', async () => {
    const config = {
      syncEnabled: false,
      assistEnabled: false,
      autoReplyEnabled: false,
      wordsEnabled: false,
      deliveryChoice: 'LINK',
      emergencyMode: 'OFF',
    };
    const api = stubApi([
      {
        url: '/rickpanel-support/panels',
        body: {
          panels: [
            {
              panelId: ID,
              panelName: 'ریک',
              version: 0,
              config,
              lastSyncAt: null,
              lastError: null,
              nextSyncAt: null,
            },
          ],
        },
      },
    ]);
    renderPage(<RickpanelSettings mayConfigure />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('web.rick_settings'), 'u') }));
    fireEvent.click(await screen.findByRole('switch', { name: t('web.rick_set_sync') }));
    const save = screen.getByRole('button', { name: t('web.rick_save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(t('web.rick_set_ack_do')));
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        expectedVersion: 0,
        acknowledgeReadSideEffect: true,
        config: { ...config, syncEnabled: true },
      }),
    );
  });
});
