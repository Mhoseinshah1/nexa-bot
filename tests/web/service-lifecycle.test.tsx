import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SERVICE_LIFECYCLE_ROUTES } from '@nexa/contracts';
import { ServiceLifecycle, unmatchedRows } from '../../apps/web/src/pages/service-lifecycle';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const tenantId = '019250ab-cdef-7012-8345-6789abcdef01';
const runId = '019250ab-cdef-7012-8345-6789abcdef02';
const serviceId = '019250ab-cdef-7012-8345-6789abcdef03';
const body = {
  tenantId,
  enabled: true,
  next: null,
  items: [
    {
      serviceId,
      code: 'S-781',
      terminated: false,
      legacy: false,
      traffic: true,
      time: false,
      draft: false,
      financial: false,
      blocked: false,
      cause: 'TRAFFIC',
      deadline: null,
      runId,
      warning: 'UNCONFIRMED',
      retryAvailable: true,
      operation: null,
      event: null,
      eventAt: null,
    },
  ],
};

describe('service lifecycle', () => {
  it('refuses incomplete or foreign local reports and projects only closed classifications', () => {
    const report = {
      tenantId,
      mode: 'DRY_RUN',
      panelId: runId,
      createdAt: 123,
      diagnostics: { complete: true },
      examined: 1,
      rows: [
        {
          ordinal: 1,
          providerVerified: false,
          eligible: false,
          serviceId: null,
          reasons: ['MIRZA_ARCHIVE_UNMAPPED'],
          binding: 'PRIVATE',
        },
      ],
    };
    expect(unmatchedRows(report, tenantId)).toEqual([{ ordinal: 1, labels: ['web.ad_mirza'] }]);
    expect(unmatchedRows(report, serviceId)).toBeNull();
    expect(unmatchedRows({ ...report, diagnostics: { complete: false } }, tenantId)).toBeNull();
    expect(unmatchedRows({ ...report, examined: 2 }, tenantId)).toBeNull();
  });
  it('loads on demand and a viewer never gets a retry action', async () => {
    const api = stubApi([{ url: SERVICE_LIFECYCLE_ROUTES.list, body }]);
    renderPage(<ServiceLifecycle mayResolve={false} />);
    expect(api.calls).toHaveLength(0);
    fireEvent.click(screen.getByText(t('web.ad_open')));
    await screen.findByText('S-781');
    expect(screen.queryByRole('button', { name: t('web.ad_retry') })).toBeNull();
    fireEvent.change(screen.getByLabelText(t('web.ad_filter')), {
      target: { value: 'HISTORICAL' },
    });
    await waitFor(() => expect(api.calls.at(-1)?.url).toContain('filter=HISTORICAL'));
    expect(screen.queryByText(t('web.ad_report'))).toBeNull();
  });
  it('keeps rows without retry or advance while turning and clears them for another filter', async () => {
    const held: ((response: Response) => void)[] = [];
    const read = vi.fn(() => new Promise<Response>((resolve) => held.push(resolve)));
    read.mockResolvedValueOnce(Response.json({ ...body, next: serviceId }));
    vi.stubGlobal('fetch', read);
    renderPage(<ServiceLifecycle mayResolve />);
    fireEvent.click(screen.getByText(t('web.ad_open')));
    await screen.findByText('S-781');
    fireEvent.click(screen.getByRole('button', { name: t('web.page_next') }));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(screen.getByText('S-781')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('web.ad_retry') })).toBeDisabled();
    expect(screen.getByRole('button', { name: t('web.page_next') })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t('web.ad_filter')), { target: { value: 'TIME' } });
    await waitFor(() => expect(held).toHaveLength(2));
    expect(screen.queryByText('S-781')).toBeNull();
    held[0]!(Response.json(body));
    held[1]!(Response.json({ ...body, items: [] }));
    await screen.findByText(t('web.empty'));
    expect(screen.queryByText('S-781')).toBeNull();
  });
  it('requires explicit non-delivery confirmation before sending an ambiguous warning again', async () => {
    const api = stubApi([
      { url: SERVICE_LIFECYCLE_ROUTES.list, body },
      { url: SERVICE_LIFECYCLE_ROUTES.retry, method: 'POST', body: { requeued: true } },
    ]);
    renderPage(<ServiceLifecycle mayResolve />);
    fireEvent.click(screen.getByText(t('web.ad_open')));
    fireEvent.click(await screen.findByRole('button', { name: t('web.ad_retry') }));
    const check = await screen.findByLabelText(t('web.ad_ensure'));
    const dialog = check.closest('[role="alertdialog"],[role="dialog"]');
    if (!(dialog instanceof HTMLElement)) throw new Error('Missing confirmation');
    const confirm = within(dialog).getByRole('button', { name: t('web.ad_retry') });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.click(check);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
        { runId, evidence: 'CONFIRMED_NOT_SENT', idempotencyKey: expect.any(String) },
      ]),
    );
  });
});
