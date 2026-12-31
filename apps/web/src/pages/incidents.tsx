import { useLoadedSearch } from '../ui/loaded-search';
import { useState, type MouseEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  INCIDENT_CUSTOMER_MESSAGE_MAX_LENGTH,
  INCIDENT_DESCRIPTION_MAX_LENGTH,
  INCIDENT_ERROR_CODES,
  INCIDENT_KINDS,
  INCIDENT_SEVERITIES,
  INCIDENT_TARGET_KINDS,
  INCIDENT_TARGETS_MAX,
  INCIDENT_TITLE_MAX_LENGTH,
  isValidIncidentTarget,
  type IncidentEffectItem,
  type IncidentEffectKind,
  type IncidentEffectState,
  type IncidentEventItem,
  type IncidentEventKind,
  type IncidentItem,
  type IncidentKind,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentTarget,
  type IncidentTargetKind,
} from '@nexa/contracts';
import {
  ApiError,
  actOnIncident,
  applyIncidentEffects,
  createIncident,
  fetchIncident,
  fetchIncidentBanner,
  fetchIncidentNoticePreview,
  fetchIncidents,
  fetchPanels,
  fetchPaymentGateways,
  fetchProducts,
  fetchServiceLocations,
  sendIncidentNotice,
  updateIncident,
  type IncidentAction,
} from '../api/client';
import { formatNumber, formatTimestamp } from '../format';
import { errorCodeLabel } from '../ops-code-labels';
import { t, type WebKey } from '../i18n/web.fa';
import { useLinkHandler } from '../router';
import { useSubmissionKey } from '../submission-key';
import { messageFor } from './settings';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  CursorPager,
  DataTable,
  Empty,
  Field,
  Input,
  KV,
  Ltr,
  Num,
  PageHead,
  Select,
  StateSwitch,
  Textarea,
  Timeline,
  useToast,
  type Tone,
} from '../ui/kit';
import { ActionPanel } from '../ui/action-panel';
import { DateField } from '../ui/date-field';
import { Drawer, Modal } from '../ui/overlays';
import { ListFreshness } from '../ui/list-search';
import { ErrorCodeLabel, ErrorRef } from '../ui/technical-details';

/**
 * Phase E3: incidents and maintenance windows (`docs/incidents.md`).
 *
 * The page is a client of `/incidents` and nothing else decides here. What an incident
 * DOES — stopping new sales on exactly its targets — happens on the server, through each
 * target's own module and that module's own permission; an effect the operator could not
 * apply comes back FAILED with its code and is shown as such, never hidden. Nothing here
 * pauses delivery of what customers already paid for: the money rules are untouched.
 */

/** How often the admin banner asks; an incident is not a stock ticker. */
export const INCIDENT_BANNER_REFRESH_MS = 60_000;

export const INCIDENT_KIND_LABELS: Readonly<Record<IncidentKind, WebKey>> = {
  INCIDENT: 'web.inc_kind_incident',
  MAINTENANCE: 'web.inc_kind_maintenance',
};

export const INCIDENT_SEVERITY_LABELS: Readonly<Record<IncidentSeverity, WebKey>> = {
  MINOR: 'web.inc_severity_minor',
  MAJOR: 'web.inc_severity_major',
  CRITICAL: 'web.inc_severity_critical',
};

const SEVERITY_TONES: Readonly<Record<IncidentSeverity, Tone>> = {
  MINOR: 'warn',
  MAJOR: 'danger',
  CRITICAL: 'danger',
};

export const INCIDENT_STATUS_LABELS: Readonly<Record<IncidentStatus, WebKey>> = {
  SCHEDULED: 'web.inc_status_scheduled',
  ACTIVE: 'web.inc_status_active',
  RESOLVED: 'web.inc_status_resolved',
  CANCELLED: 'web.inc_status_cancelled',
};

const STATUS_TONES: Readonly<Record<IncidentStatus, Tone>> = {
  SCHEDULED: 'info',
  ACTIVE: 'danger',
  RESOLVED: 'ok',
  CANCELLED: 'neutral',
};

export const INCIDENT_TARGET_LABELS: Readonly<Record<IncidentTargetKind, WebKey>> = {
  PANEL: 'web.inc_target_panel',
  LOCATION: 'web.inc_target_location',
  PRODUCT: 'web.inc_target_product',
  GATEWAY: 'web.inc_target_gateway',
};

export const INCIDENT_EFFECT_LABELS: Readonly<Record<IncidentEffectKind, WebKey>> = {
  PANEL_DRAIN: 'web.inc_effect_panel_drain',
  LOCATION_DISABLE: 'web.inc_effect_location_disable',
  PRODUCT_DEACTIVATE: 'web.inc_effect_product_deactivate',
  GATEWAY_DISABLE: 'web.inc_effect_gateway_disable',
};

export const INCIDENT_EFFECT_STATE_LABELS: Readonly<Record<IncidentEffectState, WebKey>> = {
  PENDING: 'web.inc_effect_state_pending',
  APPLIED: 'web.inc_effect_state_applied',
  ALREADY: 'web.inc_effect_state_already',
  FAILED: 'web.inc_effect_state_failed',
  REVERTING: 'web.inc_effect_state_reverting',
  REVERTED: 'web.inc_effect_state_reverted',
  KEPT: 'web.inc_effect_state_kept',
  HANDED_OVER: 'web.inc_effect_state_handed_over',
};

const EFFECT_STATE_TONES: Readonly<Record<IncidentEffectState, Tone>> = {
  PENDING: 'info',
  APPLIED: 'warn',
  ALREADY: 'neutral',
  FAILED: 'danger',
  REVERTING: 'info',
  REVERTED: 'ok',
  KEPT: 'neutral',
  HANDED_OVER: 'neutral',
};

export const INCIDENT_EVENT_LABELS: Readonly<Record<IncidentEventKind, WebKey>> = {
  CREATED: 'web.inc_event_created',
  SCHEDULED: 'web.inc_event_scheduled',
  STARTED: 'web.inc_event_started',
  UPDATED: 'web.inc_event_updated',
  SCOPE_CHANGED: 'web.inc_event_scope_changed',
  EFFECT: 'web.inc_event_effect',
  EFFECTS_PENDING: 'web.inc_event_effects_pending',
  COMMUNICATED: 'web.inc_event_communicated',
  RESOLVED: 'web.inc_event_resolved',
  CANCELLED: 'web.inc_event_cancelled',
};

/** The incident codes an operator acts on, in their words; anything else, the server's. */
export function incidentMessageFor(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case INCIDENT_ERROR_CODES.VERSION_CONFLICT:
        return t('web.inc_error_version');
      case INCIDENT_ERROR_CODES.STATE_CONFLICT:
        return t('web.inc_error_state');
      case INCIDENT_ERROR_CODES.TARGET_INVALID:
        return t('web.inc_error_target');
      case INCIDENT_ERROR_CODES.SCHEDULE_INVALID:
        return t('web.inc_error_schedule');
      case INCIDENT_ERROR_CODES.NOTICE_REFUSED:
        return t('web.inc_error_notice');
      case INCIDENT_ERROR_CODES.NOT_FOUND:
        return t('web.inc_error_not_found');
    }
  }
  return messageFor(error);
}

/** `datetime-local` speaks the browser's local wall clock; the wire speaks UTC instants. */
export function toLocalInput(iso: string | null): string {
  if (iso === null) return '';
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ---------------------------------------------------------------------------------------
// The admin banner
// ---------------------------------------------------------------------------------------

/**
 * Drawn above every page while an ACTIVE incident asked for one. Any administrator may
 * read it; a failure to ask draws nothing, because a missing banner is not an incident.
 */
export function IncidentBanner({ mayView }: { mayView: boolean }) {
  const onLink = useLinkHandler();
  const banner = useQuery({
    queryKey: ['incident-banner'],
    queryFn: fetchIncidentBanner,
    refetchInterval: INCIDENT_BANNER_REFRESH_MS,
  });
  const rows = banner.data?.incidents ?? [];
  if (rows.length === 0) return null;
  /*
   * The reference's incident card (demo parity A4): a red-tinted, full-width glass card under
   * the top bar — the kind in bold, the title and its scheduled end beneath — with a «جزئیات»
   * capsule at the far end. Drawn only for a real ACTIVE incident the server returned.
   */
  return (
    <div className="incident-banners" aria-label={t('web.inc_banner_label')}>
      {rows.map((row) => (
        <div
          key={row.id}
          className={`incident-banner ${row.severity === 'MINOR' ? 'is-warn' : 'is-danger'}`}
          role="status"
        >
          <div className="incident-banner-text">
            <strong>{t(INCIDENT_KIND_LABELS[row.kind])}</strong>
            <span>
              {row.title}
              {row.scheduledEndAt !== null && (
                <span className="faint">
                  {' · '}
                  {t('web.inc_banner_until')} {formatTimestamp(row.scheduledEndAt)}
                </span>
              )}
            </span>
          </div>
          {/* The detail page charges `incidents.view`: without it there is nothing to open,
              so no link is drawn — the banner itself is every administrator's (Codex, #162). */}
          {mayView && (
            <a
              className="btn sm incident-banner-open"
              href={`/incidents/${encodeURIComponent(row.id)}`}
              onClick={onLink}
            >
              {t('web.inc_banner_open')}
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------

export function IncidentsPage({
  denied,
  mayManage,
  mayNotify = false,
  mayViewPanels = false,
}: {
  denied: boolean;
  /** `incidents.manage`: create here; edit, start, resolve, cancel, apply in the drawer. */
  mayManage: boolean;
  /** `incidents.notify`: the customer notice, in the drawer. */
  mayNotify?: boolean;
  /** `panels.view`: the drawer names a panel target by the panel's name. */
  mayViewPanels?: boolean;
}) {
  // A stack of cursors: the last is the page shown, popping it goes back one.
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const cursor = cursors.length > 0 ? cursors[cursors.length - 1] : undefined;
  const list = useQuery(
    keepPageWhileTurning({
      queryKey: ['incidents', cursor ?? null],
      queryFn: () => fetchIncidents(cursor === undefined ? {} : { cursor }),
      enabled: !denied,
    }),
  );
  const [creating, setCreating] = useState(false);
  /*
   * The incident open in the side drawer, by the id of the row its name was pressed on. The
   * drawer reads that incident itself (`GET /incidents/:id`, the detail page's own query):
   * it never looks the id up among the rows of the page that happens to be loaded.
   */
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = list.data?.incidents ?? [];
  const lookup = useLoadedSearch(
    t('web.r3_inc_search'),
    rows,
    (row) =>
      [
        row.title,
        t(INCIDENT_KIND_LABELS[row.kind]),
        t(INCIDENT_SEVERITY_LABELS[row.severity]),
        t(INCIDENT_STATUS_LABELS[row.status]),
      ].join(' '),
    cursor ?? null,
  );
  const nextCursor = list.data?.nextCursor ?? null;
  // The drawer's head names the incident: the body's own read (one request, shared by key),
  // so a just-created incident not on this page is named too.
  const opened = useQuery({
    queryKey: ['incident', openId],
    queryFn: () => fetchIncident(openId ?? ''),
    enabled: !denied && openId !== null,
  });
  /* The name is a real link (a new tab, a copied address still reach the full page); a plain
     click opens the drawer instead of leaving the list. */
  const openInDrawer = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    setOpenId(id);
  };
  return (
    <>
      <PageHead
        title={t('web.nav_incidents')}
        {...(denied
          ? {}
          : {
              actions: (
                <>
                  <ListFreshness query={list} />
                  {mayManage && (
                    <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
                      {t('web.inc_new')}
                    </Button>
                  )}
                </>
              ),
            })}
      />
      <StateSwitch
        query={list}
        denied={denied}
        isEmpty={rows.length === 0 && cursors.length === 0}
        empty={<Empty title={t('web.inc_empty')} />}
      >
        <Card className="r3-incidents">
          <div className="r3-filters">
            {lookup.field}
            <span className="muted small">{t('web.inc_list_hint')}</span>
          </div>
          {lookup.empty ?? (
            <DataTable
              stack="labelled"
              caption={t('web.nav_incidents')}
              rows={lookup.matches}
              rowKey={(row) => row.id}
              rowClassName={(row) => (row.id === openId ? 'selected' : undefined)}
              columns={[
                {
                  key: 'title',
                  header: t('web.inc_col_title'),
                  wrap: true,
                  render: (row) => (
                    <a
                      href={`/incidents/${encodeURIComponent(row.id)}`}
                      onClick={(event) => openInDrawer(event, row.id)}
                    >
                      {row.title}
                    </a>
                  ),
                },
                {
                  key: 'kind',
                  header: t('web.inc_col_kind'),
                  render: (row) => t(INCIDENT_KIND_LABELS[row.kind]),
                },
                {
                  key: 'severity',
                  header: t('web.inc_col_severity'),
                  render: (row) => (
                    <Badge tone={SEVERITY_TONES[row.severity]}>
                      {t(INCIDENT_SEVERITY_LABELS[row.severity])}
                    </Badge>
                  ),
                },
                {
                  key: 'status',
                  header: t('web.inc_col_status'),
                  render: (row) => <StatusBadge status={row.status} />,
                },
                {
                  key: 'when',
                  header: t('web.inc_col_when'),
                  render: (row) => formatTimestamp(whenOf(row)),
                },
                {
                  key: 'scope',
                  header: t('web.inc_col_scope'),
                  align: 'end',
                  render: (row) => (
                    <>
                      <Num value={row.targets.length} />
                      {row.stopSales && (
                        <>
                          {' '}
                          <Badge tone="warn">{t('web.inc_stop_sales_short')}</Badge>
                        </>
                      )}
                    </>
                  ),
                },
              ]}
            />
          )}
          <CursorPager
            order="newest-first"
            hasPrevious={cursors.length > 0}
            hasNext={nextCursor !== null}
            onPrevious={() => setCursors((stack) => stack.slice(0, -1))}
            onNext={() => {
              if (nextCursor !== null) setCursors((stack) => [...stack, nextCursor]);
            }}
          />
        </Card>
      </StateSwitch>

      <Drawer
        open={openId !== null}
        onClose={() => setOpenId(null)}
        wide
        title={opened.data?.incident.title ?? t('web.inc_drawer_title')}
      >
        {openId !== null && (
          <IncidentDetail
            key={openId}
            id={openId}
            denied={denied}
            mayManage={mayManage}
            mayNotify={mayNotify}
            mayViewPanels={mayViewPanels}
            inDrawer
          />
        )}
      </Drawer>
      {creating && (
        <IncidentFormModal
          incident={null}
          onClose={() => setCreating(false)}
          onSaved={(saved) => setOpenId(saved.id)}
        />
      )}
    </>
  );
}

function whenOf(row: IncidentItem): string {
  return row.resolvedAt ?? row.startedAt ?? row.scheduledStartAt ?? row.createdAt;
}

function StatusBadge({ status }: { status: IncidentStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{t(INCIDENT_STATUS_LABELS[status])}</Badge>;
}

// ---------------------------------------------------------------------------------------
// The detail
// ---------------------------------------------------------------------------------------

export function IncidentDetailPage(props: IncidentDetailProps) {
  return <IncidentDetail {...props} />;
}

interface IncidentDetailProps {
  id: string;
  denied: boolean;
  /** `incidents.manage`: edit, start, resolve, cancel, apply effects. */
  mayManage: boolean;
  /** `incidents.notify`: the customer notice. */
  mayNotify: boolean;
  /**
   * `panels.view`: the scope card names a panel target by the panel's name. Without it no
   * panel list is asked for and the target shows its id, as before.
   */
  mayViewPanels?: boolean;
}

/**
 * One incident: the detail page's body, and the same body in the list's side drawer
 * (`inDrawer`), where the drawer's own head carries the title. Every query, mutation,
 * permission and dialog is this component's, wherever it is drawn.
 */
function IncidentDetail({
  id,
  denied,
  mayManage,
  mayNotify,
  mayViewPanels = false,
  inDrawer = false,
}: IncidentDetailProps & { inDrawer?: boolean }) {
  const detail = useQuery({
    queryKey: ['incident', id],
    queryFn: () => fetchIncident(id),
    enabled: !denied,
  });
  // The same panel list names a panel target in the scope list and a drained panel in the
  // effects table (a location's drain names panels the targets do not).
  const panelNames = useTargetOptions(
    'PANEL',
    mayViewPanels &&
      ((detail.data?.incident.targets.some((target) => target.kind === 'PANEL') ?? false) ||
        (detail.data?.incident.effects.some((effect) => effect.kind === 'PANEL_DRAIN') ?? false)),
  );
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState<IncidentAction | null>(null);
  const [noticing, setNoticing] = useState(false);
  const queries = useQueryClient();
  const toast = useToast();
  const onLink = useLinkHandler();
  const apply = useMutation({
    mutationFn: () => applyIncidentEffects(id),
    onSuccess: async () => {
      toast({ tone: 'ok', message: t('web.inc_effects_applied') });
      await refresh(queries, id);
    },
  });

  const incident = detail.data?.incident;
  const live = incident !== undefined && ['SCHEDULED', 'ACTIVE'].includes(incident.status);
  return (
    <StateSwitch query={detail} denied={denied}>
      {incident !== undefined && (
        <>
          {!inDrawer && <PageHead title={incident.title} />}
          {/* Owner ruling (demo parity): status, severity and kind are rows of the summary box, no head chips. */}
          {inDrawer && (
            <div className="incident-chips">
              <a
                className="incident-open-full small"
                href={`/incidents/${encodeURIComponent(incident.id)}`}
                onClick={onLink}
              >
                {t('web.inc_open_full')}
              </a>
            </div>
          )}
          {incident.status === 'ACTIVE' && incident.stopSales && (
            <Banner tone="info">{t('web.inc_money_note')}</Banner>
          )}
          {apply.isError && (
            <Banner tone="danger" role="alert">
              {incidentMessageFor(apply.error)}
              <ErrorRef error={apply.error} />
            </Banner>
          )}
          {live && (mayManage || mayNotify) && (
            <ActionPanel
              groups={[
                {
                  key: 'incident',
                  title: t('web.inc_actions_incident'),
                  actions: [
                    mayManage && (
                      <Button key="edit" size="sm" onClick={() => setEditing(true)}>
                        {t('web.inc_edit')}
                      </Button>
                    ),
                    mayManage && incident.status === 'SCHEDULED' && (
                      <Button
                        key="start"
                        size="sm"
                        variant="primary"
                        onClick={() => setConfirming('start')}
                      >
                        {t('web.inc_start')}
                      </Button>
                    ),
                    mayManage && incident.status === 'ACTIVE' && (
                      <Button
                        key="resolve"
                        size="sm"
                        variant="primary"
                        onClick={() => setConfirming('resolve')}
                      >
                        {t('web.inc_resolve')}
                      </Button>
                    ),
                  ],
                },
                {
                  key: 'sales',
                  title: t('web.inc_actions_sales'),
                  actions: [
                    mayManage && incident.status === 'ACTIVE' && incident.stopSales && (
                      <Button
                        key="apply"
                        size="sm"
                        disabled={apply.isPending}
                        onClick={() => apply.mutate()}
                      >
                        {apply.isPending ? t('web.working') : t('web.inc_apply_effects')}
                      </Button>
                    ),
                    mayNotify && incident.customerMessage !== null && (
                      <Button key="notice" size="sm" onClick={() => setNoticing(true)}>
                        {t('web.inc_notice')}
                      </Button>
                    ),
                  ],
                },
              ]}
              sensitive={[
                mayManage && incident.status === 'SCHEDULED' && (
                  <Button
                    key="cancel"
                    size="sm"
                    variant="danger"
                    onClick={() => setConfirming('cancel')}
                  >
                    {t('web.inc_cancel')}
                  </Button>
                ),
              ]}
            />
          )}
          <div className={`incident-detail${inDrawer ? ' in-drawer' : ''}`}>
            <Card title={t('web.inc_summary')} className="incident-summary">
              <KV
                items={[
                  [t('web.inc_col_status'), <StatusBadge key="s" status={incident.status} />],
                  [
                    t('web.inc_col_severity'),
                    <Badge key="v" tone={SEVERITY_TONES[incident.severity]}>
                      {t(INCIDENT_SEVERITY_LABELS[incident.severity])}
                    </Badge>,
                  ],
                  [t('web.inc_col_kind'), t(INCIDENT_KIND_LABELS[incident.kind])],
                  [
                    t('web.inc_scheduled_start'),
                    incident.scheduledStartAt === null
                      ? '—'
                      : formatTimestamp(incident.scheduledStartAt),
                  ],
                  [
                    t('web.inc_scheduled_end'),
                    incident.scheduledEndAt === null
                      ? '—'
                      : formatTimestamp(incident.scheduledEndAt),
                  ],
                  [
                    t('web.inc_started_at'),
                    incident.startedAt === null ? '—' : formatTimestamp(incident.startedAt),
                  ],
                  [
                    t('web.inc_resolved_at'),
                    incident.resolvedAt === null ? '—' : formatTimestamp(incident.resolvedAt),
                  ],
                  [
                    t('web.inc_stop_sales'),
                    incident.stopSales ? t('web.inc_yes') : t('web.inc_no'),
                  ],
                  [
                    t('web.inc_admin_banner'),
                    incident.adminBanner ? t('web.inc_yes') : t('web.inc_no'),
                  ],
                ]}
              />
              {incident.description !== '' && (
                <p className="incident-text">{incident.description}</p>
              )}
              <h3 className="small">{t('web.inc_customer_message')}</h3>
              {incident.customerMessage === null ? (
                <p className="faint small">{t('web.inc_no_customer_message')}</p>
              ) : (
                <p className="incident-text">{incident.customerMessage}</p>
              )}
            </Card>
            <div className="stack incident-side">
              <Card title={t('web.inc_scope')}>
                {incident.targets.length === 0 ? (
                  <p className="faint small">{t('web.inc_no_targets')}</p>
                ) : (
                  <ul className="incident-targets">
                    {incident.targets.map((target) => {
                      // A panel by its name when the list knows it; its id otherwise.
                      const name =
                        target.kind === 'PANEL'
                          ? panelNames.data?.find((option) => option.ref === target.ref)?.label
                          : undefined;
                      return (
                        <li key={`${target.kind}:${target.ref}`}>
                          <Badge tone="neutral">{t(INCIDENT_TARGET_LABELS[target.kind])}</Badge>{' '}
                          {name === undefined ? (
                            <Ltr>{target.ref}</Ltr>
                          ) : (
                            <bdi title={target.ref} data-testid="incident-target-name">
                              {name}
                            </bdi>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <EffectsTable effects={incident.effects} panelNames={panelNames.data} />
              </Card>
              <Card title={t('web.inc_timeline')}>
                <Timeline
                  items={(detail.data?.timeline ?? []).map((event) => ({
                    key: event.id,
                    at: formatTimestamp(event.occurredAt),
                    title: t(INCIDENT_EVENT_LABELS[event.kind]),
                    detail: eventDetail(event),
                    ...(event.kind === 'EFFECTS_PENDING' ? { tone: 'warn' as const } : {}),
                  }))}
                />
              </Card>
            </div>
          </div>
          {editing && (
            <IncidentFormModal
              incident={incident}
              onClose={() => setEditing(false)}
              onSaved={() => setEditing(false)}
            />
          )}
          {confirming !== null && (
            <ActionModal
              incident={incident}
              action={confirming}
              onClose={() => setConfirming(null)}
            />
          )}
          {noticing && <NoticeModal incident={incident} onClose={() => setNoticing(false)} />}
        </>
      )}
    </StateSwitch>
  );
}

async function refresh(queries: ReturnType<typeof useQueryClient>, id: string): Promise<void> {
  await queries.invalidateQueries({ queryKey: ['incident', id] });
  await queries.invalidateQueries({ queryKey: ['incidents'] });
  await queries.invalidateQueries({ queryKey: ['incident-banner'] });
}

/** A timeline detail: who, and the few structured facts the server chose to keep. */
function eventDetail(event: IncidentEventItem): string | undefined {
  const parts: string[] = [];
  if (event.actorLabel !== null) parts.push(event.actorLabel);
  const detail = event.detail ?? {};
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const label = INCIDENT_DETAIL_KEY_LABELS[key];
    // A key this screen has no name for is a server-side fact it was not written for.
    if (label === undefined) continue;
    parts.push(`${t(label)}: ${incidentDetailValue(key, value)}`);
  }
  return parts.length === 0 ? undefined : parts.join(' · ');
}

/** The timeline detail's keys, by name (W6). Keys outside this list are not drawn. */
export const INCIDENT_DETAIL_KEY_LABELS: Readonly<Record<string, WebKey>> = {
  step: 'web.inc_detail_step',
  kind: 'web.inc_detail_effect',
  effect: 'web.inc_detail_effect',
  subjectRef: 'web.inc_detail_subject',
  subject: 'web.inc_detail_subject',
  state: 'web.inc_detail_state',
  errorCode: 'web.inc_detail_error',
  recipients: 'web.inc_detail_recipients',
  from: 'web.inc_detail_from',
  to: 'web.inc_detail_to',
};

const INCIDENT_STEP_LABELS: Readonly<Record<string, WebKey>> = {
  apply: 'web.inc_detail_step_apply',
  adopt: 'web.inc_detail_step_adopt',
  revert: 'web.inc_detail_step_revert',
  on: 'web.inc_detail_step_on',
};

/** A detail value by name where it is a code; ids and counts as they are. */
function incidentDetailValue(key: string, value: string | number): string {
  if (typeof value === 'number') return formatNumber(value);
  const named =
    key === 'step'
      ? INCIDENT_STEP_LABELS[value]
      : key === 'kind' || key === 'effect'
        ? (INCIDENT_EFFECT_LABELS as Readonly<Record<string, WebKey>>)[value]
        : key === 'state'
          ? (INCIDENT_EFFECT_STATE_LABELS as Readonly<Record<string, WebKey>>)[value]
          : undefined;
  if (named !== undefined) return t(named);
  if (key === 'errorCode') return errorCodeLabel(value);
  return value;
}

/**
 * The thing an effect changed, by name where the scope list's panel list knows it (a drain's
 * subject is a panel); its id otherwise, and always as the title.
 */
function EffectSubject({
  effect,
  panelNames,
}: {
  effect: IncidentEffectItem;
  panelNames: readonly TargetOption[] | undefined;
}) {
  const name =
    effect.kind === 'PANEL_DRAIN'
      ? panelNames?.find((option) => option.ref === effect.subjectRef)?.label
      : undefined;
  if (name === undefined) return <Ltr>{effect.subjectRef}</Ltr>;
  return (
    <bdi title={effect.subjectRef} data-testid="incident-effect-subject-name">
      {name}
    </bdi>
  );
}

function EffectsTable({
  effects,
  panelNames,
}: {
  effects: readonly IncidentEffectItem[];
  panelNames: readonly TargetOption[] | undefined;
}) {
  if (effects.length === 0) return <p className="faint small">{t('web.inc_no_effects')}</p>;
  return (
    <DataTable
      caption={t('web.inc_effects')}
      dense
      rows={effects}
      rowKey={(row) => `${row.kind}:${row.subjectRef}`}
      columns={[
        {
          key: 'kind',
          header: t('web.inc_effect_col'),
          render: (row) => t(INCIDENT_EFFECT_LABELS[row.kind]),
        },
        {
          key: 'subject',
          header: t('web.inc_subject_col'),
          render: (row) => <EffectSubject effect={row} panelNames={panelNames} />,
        },
        {
          key: 'state',
          header: t('web.inc_col_status'),
          render: (row) => (
            <>
              <Badge tone={EFFECT_STATE_TONES[row.state]}>
                {t(INCIDENT_EFFECT_STATE_LABELS[row.state])}
              </Badge>
              {row.errorCode !== null && (
                <>
                  {' '}
                  <ErrorCodeLabel code={row.errorCode} />
                </>
              )}
            </>
          ),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------------------
// Start, resolve, cancel
// ---------------------------------------------------------------------------------------

const ACTION_COPY: Readonly<
  Record<IncidentAction, { title: WebKey; explain: WebKey; confirm: WebKey; done: WebKey }>
> = {
  start: {
    title: 'web.inc_start_title',
    explain: 'web.inc_start_explain',
    confirm: 'web.inc_start',
    done: 'web.inc_started',
  },
  resolve: {
    title: 'web.inc_resolve_title',
    explain: 'web.inc_resolve_explain',
    confirm: 'web.inc_resolve',
    done: 'web.inc_resolved',
  },
  cancel: {
    title: 'web.inc_cancel_title',
    explain: 'web.inc_cancel_explain',
    confirm: 'web.inc_cancel',
    done: 'web.inc_cancelled',
  },
};

function ActionModal({
  incident,
  action,
  onClose,
}: {
  incident: IncidentItem;
  action: IncidentAction;
  onClose: () => void;
}) {
  const copy = ACTION_COPY[action];
  const queries = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const run = useMutation({
    mutationFn: () => {
      const body = { id: incident.id, action, expectedVersion: incident.version };
      return actOnIncident({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: async () => {
      submission.settle();
      toast({ tone: 'ok', message: t(copy.done) });
      await refresh(queries, incident.id);
      onClose();
    },
    /*
     * A 409 means the incident moved on: re-read it, so the next press acts on what is there
     * now. Awaited, so the button stays disabled until the fresh version is installed — a
     * press in between would carry the stale one again.
     */
    onError: async (error: unknown) => {
      let conflicted = false;
      submission.settleOn(error, {
        onConflict: () => {
          conflicted = true;
        },
      });
      if (conflicted) await refresh(queries, incident.id);
    },
  });
  const close = () => {
    if (!run.isPending) onClose();
  };
  return (
    <Modal
      open
      onClose={close}
      danger={action === 'cancel'}
      title={t(copy.title)}
      foot={
        <>
          <Button
            variant={action === 'cancel' ? 'danger' : 'primary'}
            size="sm"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? t('web.working') : t(copy.confirm)}
          </Button>
          <Button size="sm" disabled={run.isPending} onClick={close}>
            {t('web.user_action_cancel')}
          </Button>
        </>
      }
    >
      <p>
        <strong>{incident.title}</strong>
      </p>
      <Banner tone="info">{t(copy.explain)}</Banner>
      {run.isError && (
        <Banner tone="danger" role="alert">
          {incidentMessageFor(run.error)}
          <ErrorRef error={run.error} />
        </Banner>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------
// The customer notice
// ---------------------------------------------------------------------------------------

/**
 * Counted, then confirmed with the count: the server refuses a send whose audience has
 * changed since the preview, so the number an operator agreed to is the number told.
 */
function NoticeModal({ incident, onClose }: { incident: IncidentItem; onClose: () => void }) {
  const preview = useQuery({
    queryKey: ['incident-notice-preview', incident.id, incident.version],
    queryFn: () => fetchIncidentNoticePreview(incident.id),
  });
  const queries = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const recipients = preview.data?.recipients;
  const run = useMutation({
    mutationFn: () => {
      const body = {
        id: incident.id,
        expectedVersion: preview.data?.version ?? incident.version,
        expectedRecipients: recipients ?? 0,
      };
      return sendIncidentNotice({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: async (result) => {
      submission.settle();
      toast({
        tone: 'ok',
        message: t('web.inc_notice_queued').replace('{count}', formatNumber(result.queued)),
      });
      await refresh(queries, incident.id);
      onClose();
    },
    onError: async (error: unknown) => {
      submission.settleOn(error);
      await preview.refetch();
    },
  });
  const close = () => {
    if (!run.isPending) onClose();
  };
  return (
    <Modal
      open
      onClose={close}
      title={t('web.inc_notice_title')}
      foot={
        <>
          <Button
            variant="primary"
            size="sm"
            disabled={recipients === undefined || recipients === 0 || run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? t('web.working') : t('web.inc_notice_confirm')}
          </Button>
          <Button size="sm" disabled={run.isPending} onClick={close}>
            {t('web.user_action_cancel')}
          </Button>
        </>
      }
    >
      <Banner tone="info">{t('web.inc_notice_explain')}</Banner>
      <p className="incident-text">{incident.customerMessage}</p>
      {/* The count's own loading, error and stale states are the kit's one rule. */}
      <StateSwitch query={preview}>
        <p>
          {t('web.inc_notice_recipients')} <Num value={recipients ?? 0} />
        </p>
      </StateSwitch>
      {run.isError && (
        <Banner tone="danger" role="alert">
          {incidentMessageFor(run.error)}
          <ErrorRef error={run.error} />
        </Banner>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------
// Create and edit
// ---------------------------------------------------------------------------------------

interface FormState {
  kind: IncidentKind;
  severity: IncidentSeverity;
  title: string;
  description: string;
  customerMessage: string;
  targets: IncidentTarget[];
  stopSales: boolean;
  adminBanner: boolean;
  scheduledStartAt: string;
  scheduledEndAt: string;
}

function initialForm(incident: IncidentItem | null): FormState {
  if (incident === null) {
    return {
      kind: 'INCIDENT',
      severity: 'MAJOR',
      title: '',
      description: '',
      customerMessage: '',
      targets: [],
      stopSales: false,
      adminBanner: true,
      scheduledStartAt: '',
      scheduledEndAt: '',
    };
  }
  return {
    kind: incident.kind,
    severity: incident.severity,
    title: incident.title,
    description: incident.description,
    customerMessage: incident.customerMessage ?? '',
    targets: [...incident.targets],
    stopSales: incident.stopSales,
    adminBanner: incident.adminBanner,
    scheduledStartAt: toLocalInput(incident.scheduledStartAt),
    scheduledEndAt: toLocalInput(incident.scheduledEndAt),
  };
}

/** The request body a form state stands for: one function, so create and edit agree. */
export function formBody(form: FormState, startEditable: boolean) {
  const message = form.customerMessage.trim();
  return {
    kind: form.kind,
    severity: form.severity,
    title: form.title.trim(),
    description: form.description.trim(),
    customerMessage: message === '' ? null : message,
    targets: form.targets,
    stopSales: form.stopSales,
    adminBanner: form.adminBanner,
    scheduledStartAt: startEditable ? fromLocalInput(form.scheduledStartAt) : null,
    scheduledEndAt: fromLocalInput(form.scheduledEndAt),
  };
}

function IncidentFormModal({
  incident,
  onClose,
  onSaved,
}: {
  incident: IncidentItem | null;
  onClose: () => void;
  onSaved: (saved: IncidentItem) => void;
}) {
  /*
   * The form and the version it was BASED ON travel together. The edit sends the whole
   * incident (kind, targets, stopSales, the schedule…), so the version it claims to have
   * read must be the one its fields came from — never the one the page re-read since.
   * Sending a fresh version with stale fields would pass the server's check and silently
   * revert another operator's change.
   */
  const [draft, setDraft] = useState<{ form: FormState; basedOn: number | null }>(() => ({
    form: initialForm(incident),
    basedOn: incident?.version ?? null,
  }));
  const form = draft.form;
  /** Set when a conflict replaced the operator's draft with the incident as it is now. */
  const [reloaded, setReloaded] = useState(false);
  const queries = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  // An ACTIVE incident has started; its start is history, not a field.
  const startEditable = incident === null || incident.status === 'SCHEDULED';
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setDraft((previous) => ({ ...previous, form: { ...previous.form, [key]: value } }));
  const save = useMutation({
    mutationFn: () => {
      const body = formBody(form, startEditable);
      if (incident === null) {
        return createIncident({ ...body, idempotencyKey: submission.current(body) });
      }
      const edit = { ...body, id: incident.id, expectedVersion: draft.basedOn ?? incident.version };
      return updateIncident({ ...edit, idempotencyKey: submission.current(edit) });
    },
    onMutate: () => setReloaded(false),
    onSuccess: async (result) => {
      submission.settle();
      toast({ tone: 'ok', message: t(incident === null ? 'web.inc_created' : 'web.inc_saved') });
      await refresh(queries, result.incident.id);
      onSaved(result.incident);
      onClose();
    },
    /*
     * A 409 means the incident changed since the form was filled. The form is REFILLED from
     * the incident as it is now, with that version as its basis, and the operator is told
     * their edits were not saved: re-applying them is their decision, made against what
     * the other operator did. Awaited, so Save stays disabled until the fresh form is in.
     */
    onError: async (error: unknown) => {
      let conflicted = false;
      submission.settleOn(error, {
        onConflict: () => {
          conflicted = true;
        },
      });
      if (!conflicted || incident === null) return;
      const fresh = await queries.fetchQuery({
        queryKey: ['incident', incident.id],
        queryFn: () => fetchIncident(incident.id),
        staleTime: 0,
      });
      setDraft({ form: initialForm(fresh.incident), basedOn: fresh.incident.version });
      setReloaded(true);
      await refresh(queries, incident.id);
    },
  });
  const close = () => {
    if (!save.isPending) onClose();
  };
  const valid = form.title.trim().length > 0;
  return (
    <Modal
      open
      onClose={close}
      title={incident === null ? t('web.inc_new') : t('web.inc_edit')}
      foot={
        <>
          <Button
            variant="primary"
            size="sm"
            disabled={!valid || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? t('web.working') : t('web.inc_save')}
          </Button>
          <Button size="sm" disabled={save.isPending} onClick={close}>
            {t('web.user_action_cancel')}
          </Button>
        </>
      }
    >
      {reloaded ? (
        <Banner tone="warn" role="alert">
          {t('web.inc_form_reloaded')}
        </Banner>
      ) : (
        save.isError && (
          <Banner tone="danger" role="alert">
            {incidentMessageFor(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )
      )}
      <div className="incident-form">
        <Field label={t('web.inc_col_kind')} htmlFor="inc-kind">
          <Select
            id="inc-kind"
            value={form.kind}
            onChange={(event) => set('kind', event.target.value as IncidentKind)}
          >
            {INCIDENT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(INCIDENT_KIND_LABELS[kind])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.inc_col_severity')} htmlFor="inc-severity">
          <Select
            id="inc-severity"
            value={form.severity}
            onChange={(event) => set('severity', event.target.value as IncidentSeverity)}
          >
            {INCIDENT_SEVERITIES.map((severity) => (
              <option key={severity} value={severity}>
                {t(INCIDENT_SEVERITY_LABELS[severity])}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={t('web.inc_col_title')} htmlFor="inc-title" required>
        <Input
          id="inc-title"
          value={form.title}
          maxLength={INCIDENT_TITLE_MAX_LENGTH}
          onChange={(event) => set('title', event.target.value)}
        />
      </Field>
      <Field
        label={t('web.inc_description')}
        hint={t('web.inc_description_hint')}
        htmlFor="inc-desc"
      >
        <Textarea
          id="inc-desc"
          value={form.description}
          maxLength={INCIDENT_DESCRIPTION_MAX_LENGTH}
          onChange={(event) => set('description', event.target.value)}
        />
      </Field>
      <Field
        label={t('web.inc_customer_message')}
        hint={t('web.inc_customer_message_hint')}
        htmlFor="inc-message"
      >
        <Textarea
          id="inc-message"
          value={form.customerMessage}
          maxLength={INCIDENT_CUSTOMER_MESSAGE_MAX_LENGTH}
          onChange={(event) => set('customerMessage', event.target.value)}
        />
      </Field>
      <div className="incident-form">
        {startEditable && (
          <Field
            label={t('web.inc_scheduled_start')}
            hint={t('web.inc_scheduled_start_hint')}
            htmlFor="inc-start"
          >
            <DateField
              id="inc-start"
              mode="datetime"
              value={form.scheduledStartAt}
              onChange={(value) => set('scheduledStartAt', value)}
            />
          </Field>
        )}
        <Field label={t('web.inc_scheduled_end')} htmlFor="inc-end">
          <DateField
            id="inc-end"
            mode="datetime"
            value={form.scheduledEndAt}
            onChange={(value) => set('scheduledEndAt', value)}
          />
        </Field>
      </div>
      <TargetsEditor targets={form.targets} onChange={(next) => set('targets', next)} />
      <Checkbox
        label={t('web.inc_stop_sales')}
        checked={form.stopSales}
        onChange={(next) => set('stopSales', next)}
      />
      {form.stopSales && <p className="faint small">{t('web.inc_stop_sales_hint')}</p>}
      <Checkbox
        label={t('web.inc_admin_banner')}
        checked={form.adminBanner}
        onChange={(next) => set('adminBanner', next)}
      />
    </Modal>
  );
}

interface TargetOption {
  readonly ref: string;
  readonly label: string;
}

/** A picker's whole list, by the server's keyset: bounded, so a loop can never run away. */
export const TARGET_PICKER_MAX_PAGES = 50;

export async function walkPages(
  fetchPage: (
    cursor: string | null,
  ) => Promise<{ readonly items: readonly TargetOption[]; readonly nextCursor: string | null }>,
): Promise<readonly TargetOption[]> {
  const all: TargetOption[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < TARGET_PICKER_MAX_PAGES; page += 1) {
    const next = await fetchPage(cursor);
    all.push(...next.items);
    if (next.nextCursor === null) break;
    cursor = next.nextCursor;
  }
  return all;
}

/**
 * The options for one target kind, from the module that owns them. When the operator may
 * not list that module, the picker falls back to a typed reference, which the server
 * checks exactly as it checks a picked one.
 */
function useTargetOptions(kind: IncidentTargetKind, enabled = true) {
  return useQuery({
    queryKey: ['incident-target-options', kind],
    enabled,
    queryFn: async (): Promise<readonly TargetOption[]> => {
      switch (kind) {
        case 'PANEL':
          return walkPages(async (cursor) => {
            const page = await fetchPanels({ limit: 100, ...(cursor === null ? {} : { cursor }) });
            return {
              items: page.panels.map((panel) => ({ ref: panel.id, label: panel.name })),
              nextCursor: page.nextCursor,
            };
          });
        case 'LOCATION':
          return (await fetchServiceLocations()).locations.map((location) => ({
            ref: location.id,
            label: `${location.label} (${location.locationKey})`,
          }));
        case 'PRODUCT':
          // Every page, not the first (Codex, #162): a product past the hundredth was not
          // offered, and could only be typed by its id.
          return walkPages(async (cursor) => {
            const page = await fetchProducts({
              limit: 100,
              ...(cursor === null ? {} : { cursor }),
            });
            return {
              items: page.products.map((product) => ({ ref: product.id, label: product.title })),
              nextCursor: page.nextCursor,
            };
          });
        case 'GATEWAY':
          return (await fetchPaymentGateways()).gateways.map((gateway) => ({
            ref: gateway.provider,
            label: gateway.displayName ?? gateway.provider,
          }));
      }
    },
    retry: false,
  });
}

function TargetsEditor({
  targets,
  onChange,
}: {
  targets: readonly IncidentTarget[];
  onChange: (next: IncidentTarget[]) => void;
}) {
  const [kind, setKind] = useState<IncidentTargetKind>('PANEL');
  const [ref, setRef] = useState('');
  const options = useTargetOptions(kind);
  const candidate: IncidentTarget = { kind, ref: ref.trim() };
  const duplicate = targets.some((target) => target.kind === kind && target.ref === candidate.ref);
  const addable =
    candidate.ref !== '' &&
    isValidIncidentTarget(candidate) &&
    !duplicate &&
    targets.length < INCIDENT_TARGETS_MAX;
  const labelOf = (target: IncidentTarget) =>
    target.kind === kind
      ? (options.data?.find((option) => option.ref === target.ref)?.label ?? target.ref)
      : target.ref;
  return (
    <fieldset className="incident-targets-editor">
      <legend>{t('web.inc_scope')}</legend>
      <p className="faint small">{t('web.inc_scope_hint')}</p>
      {targets.length > 0 && (
        <ul className="incident-targets">
          {targets.map((target) => (
            <li key={`${target.kind}:${target.ref}`}>
              <Badge tone="neutral">{t(INCIDENT_TARGET_LABELS[target.kind])}</Badge>{' '}
              <Ltr>{labelOf(target)}</Ltr>{' '}
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  onChange(
                    targets.filter(
                      (other) => !(other.kind === target.kind && other.ref === target.ref),
                    ),
                  )
                }
              >
                {t('web.inc_target_remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="incident-form">
        <Field label={t('web.inc_target_kind')} htmlFor="inc-target-kind">
          <Select
            id="inc-target-kind"
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as IncidentTargetKind);
              setRef('');
            }}
          >
            {INCIDENT_TARGET_KINDS.map((option) => (
              <option key={option} value={option}>
                {t(INCIDENT_TARGET_LABELS[option])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.inc_target_ref')} htmlFor="inc-target-ref">
          {options.data !== undefined && options.data.length > 0 ? (
            <Select
              id="inc-target-ref"
              value={ref}
              onChange={(event) => setRef(event.target.value)}
            >
              <option value="">{t('web.inc_target_choose')}</option>
              {options.data.map((option) => (
                <option key={option.ref} value={option.ref}>
                  {option.label}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              id="inc-target-ref"
              dir="ltr"
              value={ref}
              onChange={(event) => setRef(event.target.value)}
            />
          )}
        </Field>
      </div>
      <Button
        size="sm"
        disabled={!addable}
        onClick={() => {
          onChange([...targets, candidate]);
          setRef('');
        }}
      >
        {t('web.inc_target_add')}
      </Button>
    </fieldset>
  );
}
