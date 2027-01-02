import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  INCIDENT_ROUTES,
  SUPPORT_OPS_ROUTES,
  type FollowupView,
  type OpsOverview,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { IncidentsPanel } from '../../apps/web/src/pages/support-operations';
import { renderPage, stubApi } from './harness';

const first = {
  id: '01900000-0000-7000-8000-000000000001',
  title: 'اختلال آلمان',
  version: 3,
  reviewAt: null,
  due: false,
  waiting: 2,
};
const second = { ...first, id: '01900000-0000-7000-8000-000000000002', title: 'اختلال فرانسه' };
const at = '2027-01-01T10:00:00.000Z';

function panel(incidents: OpsOverview['incidents']) {
  const info: OpsOverview = {
    tenantId: '01900000-0000-7000-8000-000000000003',
    store: 'فروشگاه',
    enabled: true,
    adminAi: false,
    automationPaused: false,
    counts: { incidents: incidents.length, reviewDue: 0, instructions: 0, pending: 0, waiting: 2 },
    incidents,
    budget: null,
    turns: [],
    suggestion: null,
  };
  return <IncidentsPanel info={info} mayManage mayNotify />;
}

function resolveRoute(incident: typeof first) {
  return {
    url: INCIDENT_ROUTES.resolve(incident.id),
    method: 'POST',
    body: {
      incident: {
        ...incident,
        version: incident.version + 1,
        kind: 'INCIDENT',
        severity: 'MAJOR',
        status: 'RESOLVED',
        description: '',
        customerMessage: null,
        targets: [],
        stopSales: false,
        adminBanner: false,
        scheduledStartAt: null,
        scheduledEndAt: null,
        startedAt: at,
        resolvedAt: at,
        createdAt: at,
        effects: [],
      },
    },
  };
}

const preview = (incidentId: string, id: string, text: string): FollowupView => ({
  incidentId,
  id,
  text,
  state: 'PREVIEW',
  recipients: 2,
  byChannel: { TICKET: 2 },
  excluded: [],
  secondCount: true,
  startBy: null,
  expiresAt: at,
  results: { queued: 2, sent: 0, suppressed: 0, failed: 0, unknown: 0 },
});
const resolve = { name: t('web.ops_resolved') };
const confirm = () =>
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', resolve));

describe('incident resolution and follow-up', () => {
  it('uses the reviewed version across a background refresh and shows a stale conflict', async () => {
    const api = stubApi([
      {
        url: INCIDENT_ROUTES.resolve(first.id),
        method: 'POST',
        status: 409,
        body: {
          error: {
            code: 'incident.version_conflict',
            message: 'changed',
            kind: 'CONFLICT',
            correlationId: 'stale',
          },
        },
      },
    ]);
    const page = renderPage(panel([first]));
    fireEvent.click(screen.getByRole('button', resolve));
    page.rerender(panel([{ ...first, version: 4, title: 'اختلال تازه' }]));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(first.title);
    confirm();
    expect(await screen.findByText(t('web.err_incident_version_conflict'))).toBeInTheDocument();
    expect(api.calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        body: { expectedVersion: 3, idempotencyKey: expect.any(String) },
      }),
    ]);
    expect(screen.queryByLabelText(t('web.ops_followup_text'))).toBeNull();
  });

  it('discards the previous message, approval and typed count when a different incident resolves', async () => {
    const a = preview(first.id, '01900000-0000-7000-8000-000000000011', 'پیام اول');
    const b = preview(second.id, '01900000-0000-7000-8000-000000000012', 'پیام دوم');
    const api = stubApi([
      resolveRoute(first),
      resolveRoute(second),
      { url: SUPPORT_OPS_ROUTES.followupPreview(first.id), body: a },
      { url: SUPPORT_OPS_ROUTES.followupPreview(second.id), body: b },
      { url: SUPPORT_OPS_ROUTES.followupApprove(b.id), body: { ...b, state: 'RUNNING' } },
      { url: SUPPORT_OPS_ROUTES.followup(b.id), body: { ...b, state: 'RUNNING' } },
    ]);
    const page = renderPage(panel([first, second]));
    fireEvent.click(screen.getAllByRole('button', resolve)[0]!);
    confirm();
    const draft = t('web.ops_followup_text');
    const prepare = { name: t('web.ops_followup_prepare') };
    const count = t('web.ops_followup_count');
    fireEvent.change(await screen.findByLabelText(draft), { target: { value: a.text } });
    fireEvent.click(screen.getByRole('button', prepare));
    fireEvent.change(await screen.findByLabelText(count), { target: { value: '۲' } });
    page.rerender(panel([second]));
    fireEvent.click(screen.getByRole('button', resolve));
    confirm();
    expect(await screen.findByLabelText(draft)).toHaveValue('');
    expect(screen.queryByText(a.text)).toBeNull();
    fireEvent.click(screen.getByRole('button', prepare));
    expect(await screen.findByLabelText(count)).toHaveValue('');
    const approve = screen.getByRole('button', { name: t('web.ops_followup_approve') });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText(count), { target: { value: '۲' } });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(
        api.calls.some(
          (c) => c.method === 'GET' && c.url.endsWith(SUPPORT_OPS_ROUTES.followup(b.id)),
        ),
      ).toBe(true),
    );
    expect(api.calls.filter((c) => c.url.endsWith('/approve'))).toEqual([
      expect.objectContaining({
        url: expect.stringContaining(SUPPORT_OPS_ROUTES.followupApprove(b.id)),
        body: { count: 2, idempotencyKey: expect.any(String) },
      }),
    ]);
  });
});
