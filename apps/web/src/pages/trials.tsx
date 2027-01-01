import { confirmedCount, persianDigits } from '../digits';
import { useLoadedSearch } from '../ui/loaded-search';
import { useState } from 'react';
import { ListFreshness } from '../ui/list-search';
import { ListFilterBar } from '../ui/filter-bar';
import { chipFilter } from './money-filters';
import { Drawer } from '../ui/overlays';
import { useConfirmedClose } from '../ui/unsaved';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  TRIAL_ADMIN_REASON_MAX_LENGTH,
  trafficInputOf,
  type PanelTrialOverviewResponse,
  type PanelTrialOverviewRow,
  type TrialOverrideRowResponse,
  type TrialResetPreviewResponse,
  type TrialResetSummaryResponse,
} from '@nexa/contracts';
import {
  executeTrialReset,
  fetchTrialOverrides,
  fetchTrialResetPreview,
  fetchTrialResets,
  fetchTrialPanels,
} from '../api/client';
import { formatTimestampNumeric, formatNumber } from '../format';
import { useSubmissionKey } from '../submission-key';
import { t } from '../i18n/web.fa';
import { useLinkHandler } from '../router';
import { messageFor } from './settings';
import {
  Badge,
  Banner,
  Button,
  Card,
  IdText,
  CursorPager,
  DataTable,
  Empty,
  Field,
  Input,
  KV,
  Ltr,
  PageHead,
  StateSwitch,
  useToast,
  useUnsavedChanges,
  type Column,
  LIST_PAGE_SIZE,
} from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';

/**
 * Trials, for an operator (WP6-B, `docs/wp6-audit.md` §7, ADR-0015).
 *
 * Three sections, each drawn on its OWN permission and refused by the server on the
 * same one: the customers with a custom limit (`users.view`), the global reset
 * (`settings.destructive`), and the reset history (`settings.view`). A section the actor
 * may not use says so by name rather than vanishing, so an operator can tell "this does
 * not exist" from "this is not yours".
 */
const PANEL_FILTER_LABEL = {
  offered: 'web.trials_panel_offered',
  not_offered: 'web.trials_panel_not_offered',
  disabled: 'web.trials_panel_disabled',
} as const;

type PanelTrialFilter = 'all' | 'offered' | 'not_offered' | 'disabled';

function panelTrialStateOf(row: PanelTrialOverviewRow): Exclude<PanelTrialFilter, 'all'> {
  if (!row.trial.enabled) return 'disabled';
  return row.offeredNow ? 'offered' : 'not_offered';
}

export function TrialsPage({
  mayViewOverrides,
  mayReset,
  mayViewHistory,
  mayViewPanels = false,
}: {
  mayViewOverrides: boolean;
  mayReset: boolean;
  mayViewHistory: boolean;
  /** R1: `panels.view`, which the per-panel overview is charged on. */
  mayViewPanels?: boolean;
}) {
  const panels = useQuery({
    queryKey: ['trial-panels'],
    queryFn: fetchTrialPanels,
    enabled: mayViewPanels,
  });
  return (
    <>
      <PageHead
        title={t('web.trials_title')}
        actions={
          <>
            {mayViewPanels && <ListFreshness query={panels} />}
            <ResetButton mayReset={mayReset} />
          </>
        }
      />
      <PanelTrialsCard mayView={mayViewPanels} panels={panels} />
      {/* W3: the reset is a head button opening a drawer; the two lists are full width. */}
      <OverridesCard mayView={mayViewOverrides} />
      <HistoryCard mayView={mayViewHistory} />
    </>
  );
}

/**
 * R1: every panel with a trial configured, and whether a customer is offered it now — the
 * server's answer from the same evaluator the bot asks. Edited on each panel's page.
 */
function PanelTrialsCard({
  mayView,
  panels,
}: {
  mayView: boolean;
  panels: UseQueryResult<PanelTrialOverviewResponse>;
}) {
  const onLink = useLinkHandler();
  const [stateFilter, setStateFilter] = useState<PanelTrialFilter>('all');
  const lookup = useLoadedSearch(
    t('web.r3_trial_search'),
    (panels.data?.panels ?? []).filter(
      (row) => stateFilter === 'all' || panelTrialStateOf(row) === stateFilter,
    ),
    (row) => [row.panelName, row.trial.label].join(' '),
    stateFilter,
  );
  if (!mayView) {
    return (
      <Card className="r3-cat r3-trial" title={t('web.trials_panels_title')}>
        <Banner tone="info">{t('web.trials_panels_denied')}</Banner>
      </Card>
    );
  }
  const columns: Column<PanelTrialOverviewRow>[] = [
    {
      key: 'panel',
      header: t('web.trials_panel'),
      render: (row) => (
        <a href={`/panels/${encodeURIComponent(row.panelId)}`} onClick={onLink} className="strong">
          <Ltr mono={false}>{row.trial.label ?? row.panelName}</Ltr>
        </a>
      ),
    },
    {
      key: 'traffic',
      header: t('web.trials_panel_traffic'),
      render: (row) => {
        if (row.trial.trafficBytes === null) return '—';
        const traffic = trafficInputOf(BigInt(row.trial.trafficBytes));
        return `${persianDigits(String(traffic.amount))} ${t(traffic.unit === 'GB' ? 'web.panel_trial_unit_gb' : 'web.panel_trial_unit_mb')}`;
      },
    },
    {
      key: 'hours',
      header: t('web.trials_panel_hours'),
      render: (row) =>
        row.trial.durationHours === null ? '—' : formatNumber(row.trial.durationHours),
    },
    {
      key: 'state',
      header: t('web.trials_panel_state'),
      render: (row) =>
        !row.trial.enabled ? (
          <Badge tone="neutral" dot>
            {t('web.trials_panel_disabled')}
          </Badge>
        ) : row.offeredNow ? (
          <Badge tone="ok" dot>
            {t('web.trials_panel_offered')}
          </Badge>
        ) : (
          <Badge tone="warn" dot>
            {t('web.trials_panel_not_offered')}
          </Badge>
        ),
    },
  ];
  return (
    <Card
      className="r3-cat r3-trial"
      title={t('web.trials_panels_title')}
      actions={panels.isSuccess ? lookup.field : undefined}
    >
      <StateSwitch query={panels}>
        {panels.data === undefined ? null : panels.data.panels.length === 0 ? (
          <Empty title={t('web.trials_panels_empty')} />
        ) : (
          <>
            {/* Demo parity: the state filter lives in the filters panel, not in an always-visible row. */}
            <ListFilterBar
              label={t('web.trials_panels_filter')}
              filters={[
                chipFilter({
                  key: 'trial-state',
                  label: t('web.trials_panels_filter'),
                  value: stateFilter === 'all' ? null : stateFilter,
                  allLabel: t('web.trials_filter_all'),
                  allCount: panels.data.panels.length,
                  onChange: (next) => setStateFilter(next ?? 'all'),
                  items: (['offered', 'not_offered', 'disabled'] as const).map((key) => ({
                    id: key,
                    label: t(PANEL_FILTER_LABEL[key]),
                    count: panels.data.panels.filter((row) => panelTrialStateOf(row) === key)
                      .length,
                  })),
                }),
              ]}
            />
            {lookup.empty ?? (
              <DataTable
                stack="labelled"
                columns={columns}
                rows={lookup.matches}
                rowKey={(row) => row.panelId}
                caption={t('web.trials_panels_title')}
                dense
              />
            )}
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

function customerName(row: TrialOverrideRowResponse['customer']): string {
  if (row.username !== null) return `@${row.username}`;
  return row.firstName ?? row.telegramUserId;
}

function OverridesCard({ mayView }: { mayView: boolean }) {
  const onLink = useLinkHandler();
  const [trail, setTrail] = useState<string[]>([]);
  const cursor = trail[trail.length - 1] ?? null;
  const overrides = useQuery(
    keepPageWhileTurning({
      queryKey: ['trial-overrides', cursor],
      queryFn: () =>
        fetchTrialOverrides({
          limit: LIST_PAGE_SIZE,
          ...(cursor === null ? {} : { cursor }),
        }),
      enabled: mayView,
    }),
  );

  if (!mayView) {
    return (
      <Card className="r3-cat r3-overrides" title={t('web.trials_overrides_title')}>
        <Banner tone="info">{t('web.trials_overrides_denied')}</Banner>
      </Card>
    );
  }

  const columns: Column<TrialOverrideRowResponse>[] = [
    {
      key: 'customer',
      header: t('web.trials_customer'),
      render: (row) => (
        <a
          href={`/users/${encodeURIComponent(row.customer.id)}`}
          onClick={onLink}
          className="strong"
        >
          <Ltr mono={false}>{customerName(row.customer)}</Ltr>
        </a>
      ),
    },
    { key: 'limit', header: t('web.trial_override'), render: (row) => formatNumber(row.limit) },
    { key: 'used', header: t('web.trial_used'), render: (row) => formatNumber(row.used) },
    {
      key: 'remaining',
      header: t('web.trial_remaining'),
      render: (row) => (
        <Badge tone={row.remaining > 0 ? 'ok' : 'neutral'}>{formatNumber(row.remaining)}</Badge>
      ),
    },
    {
      key: 'setAt',
      header: t('web.trials_set_at'),
      render: (row) => formatTimestampNumeric(row.setAt),
    },
  ];

  return (
    <Card className="r3-cat r3-overrides" title={t('web.trials_overrides_title')}>
      <StateSwitch query={overrides}>
        {overrides.data === undefined ? null : overrides.data.overrides.length === 0 &&
          cursor === null ? (
          <Empty title={t('web.trials_overrides_empty')} />
        ) : (
          <>
            <DataTable
              stack="labelled"
              caption={t('web.trials_overrides_title')}
              columns={columns}
              rows={overrides.data.overrides}
              rowKey={(row) => row.customer.id}
              dense
            />
            <CursorPager
              order="newest-first"
              shown={overrides.data.overrides.length}
              hasPrevious={trail.length > 0}
              hasNext={overrides.data.nextCursor !== null}
              onPrevious={() => setTrail((previous) => previous.slice(0, -1))}
              onNext={() => {
                const next = overrides.data?.nextCursor;
                if (next !== null && next !== undefined)
                  setTrail((previous) => [...previous, next]);
              }}
            />
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

/**
 * ADR-0010 on one card: dry run, counted preview, typed confirmation plus a reason,
 * then the server's recorded result.
 *
 * The count the operator types is sent as `expectedGrants`, and the server refuses the
 * reset if it would stamp any other number — so the confirmation binds to what was
 * shown, not to the button.
 */
function ResetButton({ mayReset }: { mayReset: boolean }) {
  const notify = useToast();
  const [open, setOpen] = useState(false);
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const [preview, setPreview] = useState<TrialResetPreviewResponse['preview'] | null>(null);
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');

  const load = useMutation({
    mutationFn: () => fetchTrialResetPreview(),
    onSuccess: (response) => {
      setPreview(response.preview);
      setTyped('');
    },
  });

  const expectedGrants = confirmedCount(typed, preview?.affectedGrants);
  const execute = useMutation({
    mutationFn: () => {
      if (preview === null || expectedGrants === null) throw new Error('preview');
      // The fingerprint binds the confirmation to the SET the preview showed, not only
      // to its size (Codex, PR #65). It is the server's, carried back unchanged.
      const body = {
        expectedGrants,
        expectedFingerprint: preview.fingerprint,
        reason: reason.trim(),
      };
      return executeTrialReset({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.trials_reset_done') });
      setPreview(null);
      setTyped('');
      setReason('');
      setOpen(false);
      void queries.invalidateQueries({ queryKey: ['trial-resets'] });
      void queries.invalidateQueries({ queryKey: ['trial-overrides'] });
      void queries.invalidateQueries({ queryKey: ['customer-trial'] });
    },
    // A stale preview is a 4xx answer: the key is retired and the operator previews
    // again. A 5xx may have committed, and keeps its key.
    onError: (error) => submission.settleOn(error),
  });

  const dirty = typed.trim() !== '' || reason.trim() !== '';
  // A typed confirmation is lost by navigating away; the guard asks first.
  useUnsavedChanges(mayReset && dirty);
  const { requestClose, dialog } = useConfirmedClose(dirty, () => {
    setOpen(false);
    setPreview(null);
    setTyped('');
    setReason('');
    load.reset();
    execute.reset();
  });

  if (!mayReset) {
    // Told, not hidden: the disabled button names the permission it needs.
    return (
      <>
        <Button size="sm" variant="danger" disabled aria-describedby="trials-reset-denied">
          {t('web.trials_reset_title')}
        </Button>
        <span id="trials-reset-denied" className="muted small">
          {t('web.trials_reset_denied')}
        </span>
      </>
    );
  }

  const confirmed =
    preview !== null &&
    preview.affectedGrants > 0 &&
    expectedGrants !== null &&
    reason.trim() !== '';

  return (
    <>
      <Button size="sm" variant="danger" icon="refresh" onClick={() => setOpen(true)}>
        {t('web.trials_reset_title')}
      </Button>
      <Drawer open={open} onClose={requestClose} title={t('web.trials_reset_title')} wide>
        <div className="stack">
          <Banner tone="danger">{t('web.trials_reset_body')}</Banner>
          <div className="form-actions">
            <Button size="sm" icon="eye" disabled={load.isPending} onClick={() => load.mutate()}>
              {t('web.trials_reset_preview')}
            </Button>
          </div>
          {load.error !== null && (
            <Banner tone="danger">
              {messageFor(load.error)}
              <ErrorRef error={load.error} />
            </Banner>
          )}

          {preview !== null &&
            (preview.affectedGrants === 0 ? (
              <Banner tone="info">{t('web.trials_reset_nothing')}</Banner>
            ) : (
              <>
                <KV
                  items={[
                    [t('web.trials_reset_affected'), formatNumber(preview.affectedGrants)],
                    [t('web.trials_reset_customers'), formatNumber(preview.affectedCustomers)],
                  ]}
                />
                <h3 className="ca-subhead">{t('web.trials_reset_sample')}</h3>
                <DataTable
                  stack="labelled"
                  caption={t('web.trials_reset_sample')}
                  columns={[
                    {
                      key: 'customer',
                      header: t('web.trials_customer'),
                      render: (row) => <Ltr mono={false}>{customerName(row.customer)}</Ltr>,
                    },
                    {
                      key: 'grants',
                      header: t('web.trials_reset_grants'),
                      render: (row) => formatNumber(row.grants),
                    },
                  ]}
                  rows={preview.sample}
                  rowKey={(row) => row.customer.id}
                  dense
                />
                <Field label={t('web.trials_reset_confirm_label')} htmlFor="trial-reset-count">
                  <Input
                    id="trial-reset-count"
                    size="sm"
                    dir="ltr"
                    inputMode="numeric"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </Field>
                <Field label={t('web.trials_reset_reason_label')} htmlFor="trial-reset-reason">
                  <Input
                    id="trial-reset-reason"
                    size="sm"
                    value={reason}
                    maxLength={TRIAL_ADMIN_REASON_MAX_LENGTH}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
                <div className="form-actions">
                  <Button
                    variant="danger-solid"
                    size="sm"
                    disabled={!confirmed || execute.isPending}
                    onClick={() => execute.mutate()}
                  >
                    {t('web.trials_reset_execute')}
                  </Button>
                </div>
                {execute.error !== null && (
                  <Banner tone="danger">
                    {messageFor(execute.error)}
                    <ErrorRef error={execute.error} />
                  </Banner>
                )}
              </>
            ))}
        </div>
      </Drawer>
      {dialog}
    </>
  );
}

function HistoryCard({ mayView }: { mayView: boolean }) {
  const [trail, setTrail] = useState<string[]>([]);
  const cursor = trail[trail.length - 1] ?? null;
  const resets = useQuery(
    keepPageWhileTurning({
      queryKey: ['trial-resets', cursor],
      queryFn: () =>
        fetchTrialResets({ limit: LIST_PAGE_SIZE, ...(cursor === null ? {} : { cursor }) }),
      enabled: mayView,
    }),
  );

  if (!mayView) {
    return (
      <Card className="r3-cat r3-history" title={t('web.trials_history_title')}>
        <Banner tone="info">{t('web.trials_history_denied')}</Banner>
      </Card>
    );
  }

  const columns: Column<TrialResetSummaryResponse>[] = [
    {
      key: 'createdAt',
      header: t('web.trials_history_time'),
      render: (row) => formatTimestampNumeric(row.createdAt),
    },
    {
      key: 'grants',
      header: t('web.trials_reset_affected'),
      render: (row) => formatNumber(row.affectedGrants),
    },
    {
      key: 'customers',
      header: t('web.trials_reset_customers'),
      render: (row) => formatNumber(row.affectedCustomers),
    },
    { key: 'reason', header: t('web.trials_history_reason'), render: (row) => row.reason },
    {
      key: 'actor',
      header: t('web.trials_history_actor'),
      render: (row) => <IdText value={row.actorAdminId} display={row.actorAdminId.slice(0, 8)} />,
    },
  ];

  return (
    <Card className="r3-cat r3-history" title={t('web.trials_history_title')}>
      <StateSwitch query={resets}>
        {resets.data === undefined ? null : resets.data.resets.length === 0 && cursor === null ? (
          <Empty title={t('web.trials_history_empty')} />
        ) : (
          <>
            <DataTable
              stack="labelled"
              caption={t('web.trials_history_title')}
              columns={columns}
              rows={resets.data.resets}
              rowKey={(row) => row.id}
              dense
            />
            <CursorPager
              order="newest-first"
              shown={resets.data.resets.length}
              hasPrevious={trail.length > 0}
              hasNext={resets.data.nextCursor !== null}
              onPrevious={() => setTrail((previous) => previous.slice(0, -1))}
              onNext={() => {
                const next = resets.data?.nextCursor;
                if (next !== null && next !== undefined)
                  setTrail((previous) => [...previous, next]);
              }}
            />
          </>
        )}
      </StateSwitch>
    </Card>
  );
}
