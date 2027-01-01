import { pollUnlessFinal } from '../polling';
import { pollBulk, BULK_LIVE_REFRESH_MS } from '../operation-polling';
import { confirmedCount } from '../digits';
import { Disclosure } from '../ui/kit';
import type { ReactNode } from 'react';
import { Modal } from '../ui/overlays';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  BULK_ITEM_STATES,
  BULK_LARGE_OPERATION,
  BULK_NOTE_MAX_LENGTH,
  TRAFFIC_GB_PATTERN,
  type BulkGrant,
  type BulkItemState,
  type BulkOperationKind,
  type BulkOperationResponseItem,
  type BulkOperationState,
  type BulkPreview,
  type BulkSkipReason,
  type CustomerNotificationState,
} from '@nexa/contracts';
import {
  ApiError,
  cancelBulkOperation,
  steerBulkOperation,
  createBulkOperation,
  fetchAudienceOptions,
  fetchBulkItems,
  fetchBulkOperation,
  fetchBulkOperations,
  previewBulkOperation,
  previewBulkRetry,
  retryBulkOperation,
} from '../api/client';
import {
  formatNumber,
  formatTimestampNumeric,
  formatTrafficGbText,
  formatPercent,
} from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { RecordLink, recordHref } from '../ui/record-ref';
import { navigate, setQuery, useLinkHandler, type Route } from '../router';
import { useSubmissionKey } from '../submission-key';
import {
  LIST_PAGE_SIZE,
  Badge,
  Banner,
  Card,
  CursorPager,
  DataTable,
  Empty,
  Field,
  KV,
  Money,
  PageHead,
  StateSwitch,
  Button,
  ConfirmDialog,
  Progress,
  StatCard,
  TwoColumn,
  useToast,
  useUnsavedChanges,
  type Column,
  type Tone,
  PermissionDeniedState,
} from '../ui/kit';
import { Icon } from '../ui/icons';
import { ListFreshness } from '../ui/list-search';
import { CheckField } from './editor-layout';
import { CodeName } from './code-name';
import { REPORT_FAILURE_KIND_LABEL } from '../report-view';
import { messageFor } from './settings';
import {
  AudienceBuilder,
  EMPTY_AUDIENCE,
  audienceMessage,
  describeAudience,
  wireAudience,
  type AudienceDraft,
} from './audience-builder';
import { ErrorRef } from '../ui/technical-details';

/**
 * «عملیات گروهی» — safe mass actions (round N, B2): a mass wallet credit (Mirza's
 * `👥 شارژ همگانی`, with the count, total liability and confirmation Mirza does not have) and
 * a mass traffic or time grant on existing services. Every step ADR-0010 asks for: preview,
 * exact count, total liability for money, a typed confirmation and a reason, then progress
 * and a per-item record. Charged by the server on `users.wallet.mass` / `services.mass.grant`.
 */

const kindIcon = {
  WALLET_CREDIT: 'wallet',
  SERVICE_TRAFFIC: 'gift',
  SERVICE_TIME: 'clock',
  SERVICE_SUSPEND: 'pause',
  SERVICE_RESUME: 'play',
} as const;

const KIND_LABELS: Readonly<Record<BulkOperationKind, WebKey>> = {
  WALLET_CREDIT: 'web.bulk_kind_wallet',
  SERVICE_TRAFFIC: 'web.bulk_kind_traffic',
  SERVICE_TIME: 'web.bulk_kind_time',
  // Program §13: a mass status change, reversible by the other.
  SERVICE_SUSPEND: 'web.bulk_kind_suspend',
  SERVICE_RESUME: 'web.bulk_kind_resume',
};

/** Program §13: the kinds that change a service's status rather than give it something. */
function isStatusKind(kind: BulkOperationKind): boolean {
  return kind === 'SERVICE_SUSPEND' || kind === 'SERVICE_RESUME';
}
const STATE_LABELS: Readonly<Record<BulkOperationState, WebKey>> = {
  RUNNING: 'web.bulk_state_running',
  PAUSED: 'web.bulk_state_paused',
  COMPLETED: 'web.bulk_state_completed',
  CANCELLED: 'web.bulk_state_cancelled',
};
const STATE_TONES: Readonly<Record<BulkOperationState, Tone>> = {
  RUNNING: 'warn',
  PAUSED: 'warn',
  COMPLETED: 'ok',
  CANCELLED: 'neutral',
};
/** An operation's state, with a moving dot while it runs. */
function BulkStateBadge({ value }: { value: BulkOperationState }) {
  return (
    <Badge tone={STATE_TONES[value]} dot pulse={value === 'RUNNING'}>
      {t(STATE_LABELS[value])}
    </Badge>
  );
}

const ITEM_LABELS: Readonly<Record<BulkItemState, WebKey>> = {
  PENDING: 'web.bulk_item_pending',
  CREDITED: 'web.bulk_item_credited',
  PLANNED: 'web.bulk_item_planned',
  SUCCEEDED: 'web.bulk_item_succeeded',
  FAILED: 'web.bulk_item_failed',
  SKIPPED: 'web.bulk_item_skipped',
  CANCELLED: 'web.bulk_item_cancelled',
};
/** How often a RUNNING operation's detail and its items are read again. */
export { BULK_LIVE_REFRESH_MS } from '../operation-polling';

/** The items page's query: its state filter, its cursor and the page size. */
function bulkItemsQuery(
  state: BulkItemState | '',
  cursor: string | undefined,
): { state?: string; cursor?: string; limit?: number } {
  return {
    limit: LIST_PAGE_SIZE,
    ...(state === '' ? {} : { state }),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

const NOTICE_LABELS: Readonly<Record<CustomerNotificationState, WebKey>> = {
  PENDING: 'web.bulk_notice_pending',
  DELIVERED: 'web.bulk_notice_delivered',
  UNCONFIRMED: 'web.bulk_notice_unconfirmed',
  FAILED: 'web.bulk_notice_failed',
  SUPERSEDED: 'web.bulk_notice_superseded',
};

const SKIP_LABELS: Readonly<Record<BulkSkipReason, WebKey>> = {
  CUSTOMER_BLOCKED: 'web.bulk_skip_blocked',
  CURRENCY_CHANGED: 'web.bulk_skip_currency',
  SERVICE_NOT_ELIGIBLE: 'web.bulk_skip_state',
  SERVICE_NOT_OWNED: 'web.bulk_skip_owner',
  PANEL_NOT_OPERABLE: 'web.bulk_skip_panel',
  ACTION_IN_PROGRESS: 'web.bulk_skip_in_progress',
  UNLIMITED: 'web.bulk_skip_unlimited',
  LIMIT_EXCEEDED: 'web.bulk_skip_limit',
  REFUND_REQUESTED: 'web.bulk_skip_refund',
  TERMINATION_PENDING: 'web.bulk_skip_termination',
};

export function bulkMessage(error: unknown): string {
  const audience = audienceMessage(error);
  if (audience !== null) return audience;
  if (error instanceof ApiError) {
    const known: Record<string, WebKey> = {
      'bulk.liability_mismatch': 'web.bulk_error_liability',
      'bulk.confirmation_required': 'web.bulk_error_confirmation',
      'bulk.currency_unsupported': 'web.bulk_error_currency',
      'bulk.amount_invalid': 'web.bulk_error_amount',
      'bulk.state_conflict': 'web.bulk_error_state',
      'bulk.retry_nothing': 'web.bulk_error_retry_nothing',
      'bulk.notify_unsupported': 'web.bulk_error_notify_unsupported',
    };
    const key = known[error.code];
    if (key !== undefined) return t(key);
  }
  return messageFor(error);
}

function grantText(row: BulkOperationResponseItem) {
  if (isStatusKind(row.kind)) return t(KIND_LABELS[row.kind]);
  if (row.amount !== null) return <Money value={row.amount} />;
  if (row.trafficBytes !== null)
    return formatTrafficGbText(BigInt(row.trafficBytes)) + ' ' + t('web.unit_gib');
  return row.durationDays === null
    ? '—'
    : `${formatNumber(row.durationDays)} ${t('web.bulk_days')}`;
}

export function BulkOperationsPage({
  route,
  denied,
  mayRun,
}: {
  route: Route;
  denied: boolean;
  mayRun: boolean;
}) {
  const onLink = useLinkHandler();
  const cursor = route.query.get('cursor');
  const list = useQuery(
    keepPageWhileTurning({
      queryKey: ['bulk-operations', cursor],
      // W1.8: ten rows a page, on the same keyset.
      queryFn: () =>
        fetchBulkOperations({ limit: LIST_PAGE_SIZE, ...(cursor === null ? {} : { cursor }) }),
      enabled: !denied,
    }),
  );
  const [filter, setFilter] = useState<BulkOperationState | ''>('');
  const rows = list.data?.operations ?? [];
  const shown = rows.filter((row) => !filter || row.state === filter);
  const columns: readonly Column<BulkOperationResponseItem>[] = [
    {
      key: 'kind',
      header: t('web.bulk_kind'),
      render: (row) => (
        <a
          href={`/bulk-operations/${encodeURIComponent(row.id)}`}
          onClick={onLink}
          className="ops-kind strong"
        >
          <span className="ops-icon">
            <Icon name={kindIcon[row.kind]} size={18} />
          </span>
          {t(KIND_LABELS[row.kind])}
        </a>
      ),
    },
    { key: 'grant', header: t('web.bulk_grant'), render: grantText },
    {
      key: 'state',
      header: t('web.bulk_state'),
      render: (row) => <BulkStateBadge value={row.state} />,
    },
    {
      key: 'items',
      header: t('web.bulk_items'),
      align: 'end',
      render: (row) => <span className="num">{formatNumber(row.itemCount)}</span>,
    },
    {
      key: 'progress',
      header: t('web.bulk_progress'),
      render: (row) => (
        <span className="cb-progress-cell">
          <Progress
            value={row.progressPercent}
            max={100}
            label={t('web.bulk_progress')}
            tone={row.state === 'COMPLETED' ? 'ok' : 'info'}
          />
          <span className="num small">{formatPercent(row.progressPercent)}</span>
        </span>
      ),
    },
    {
      key: 'created',
      header: t('web.bulk_created'),
      render: (row) => (
        <span className="nowrap muted small">{formatTimestampNumeric(row.createdAt)}</span>
      ),
    },
  ];
  return (
    <div className="stack ops-bulk ops-bulk-list">
      <PageHead
        title={t('web.bulk_page_title')}
        actions={
          <>
            <ListFreshness query={list} />
            {mayRun ? (
              <a className="btn primary" href="/bulk-operations/new" onClick={onLink}>
                <Icon name="plus" />
                {t('web.bulk_new')}
              </a>
            ) : undefined}
          </>
        }
      />
      <Card
        title={t('web.bulk_activity_heading')}
        actions={
          !denied &&
          rows.length > 0 && (
            <div className="ops-chips" role="group" aria-label={t('web.bulk_filter_status')}>
              <button type="button" aria-pressed={!filter} onClick={() => setFilter('')}>
                {t('web.all')} <span>{formatNumber(rows.length)}</span>
              </button>
              {Array.from(new Set([...rows.map((r) => r.state), ...(filter ? [filter] : [])])).map(
                (state) => (
                  <button
                    type="button"
                    key={state}
                    aria-pressed={filter === state}
                    onClick={() => setFilter(state)}
                  >
                    {t(STATE_LABELS[state])}{' '}
                    <span>{formatNumber(rows.filter((r) => r.state === state).length)}</span>
                  </button>
                ),
              )}
            </div>
          )
        }
      >
        <StateSwitch query={list} denied={denied}>
          {list.data === undefined ? null : list.data.operations.length === 0 ? (
            <Empty title={t('web.bulk_empty')} icon="grid" />
          ) : (
            <>
              <DataTable
                stack
                caption={t('web.bulk_page_title')}
                columns={columns}
                rows={shown}
                rowKey={(row) => row.id}
              />
              <CursorPager
                order="newest-first"
                shown={shown.length}
                hasPrevious={cursor !== null}
                hasNext={list.data.nextCursor !== null}
                onPrevious={() => {
                  setFilter('');
                  setQuery(route, 'cursor', null);
                }}
                onNext={() => {
                  setFilter('');
                  setQuery(route, 'cursor', list.data?.nextCursor ?? null);
                }}
              />
            </>
          )}
        </StateSwitch>
      </Card>
    </div>
  );
}

/** The new mass operation: what to give, to whom, a preview, and the destructive confirmation. */
export function BulkOperationNewPage({
  mayWallet,
  mayGrant,
  mayStatus = false,
}: {
  mayWallet: boolean;
  mayGrant: boolean;
  /** Program §13: `services.mass.status` AND `services.edit`. */
  mayStatus?: boolean;
}) {
  const options = useQuery({ queryKey: ['audience-options'], queryFn: fetchAudienceOptions });
  const client = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const [kind, setKind] = useState<BulkOperationKind>(
    mayWallet ? 'WALLET_CREDIT' : mayGrant ? 'SERVICE_TRAFFIC' : 'SERVICE_SUSPEND',
  );
  const [amount, setAmount] = useState('');
  const [traffic, setTraffic] = useState('');
  const [days, setDays] = useState('');
  const [audience, setAudience] = useState<AudienceDraft>(EMPTY_AUDIENCE);
  const [notify, setNotify] = useState(true);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [typed, setTyped] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  /** The final question, asked in a dialog once everything above is filled in. */
  const [asking, setAsking] = useState(false);
  const dirty =
    amount !== '' ||
    traffic !== '' ||
    days !== '' ||
    note !== '' ||
    JSON.stringify(audience) !== JSON.stringify(EMPTY_AUDIENCE);
  useUnsavedChanges(dirty);

  const currency = options.data?.currency ?? 'IRT';
  const grant = (): BulkGrant | null => {
    if (kind === 'SERVICE_SUSPEND' || kind === 'SERVICE_RESUME') return { kind };
    if (kind === 'WALLET_CREDIT') {
      return /^[1-9]\d{0,17}$/u.test(amount)
        ? { kind, amountMinor: amount, currency: currency as never }
        : null;
    }
    if (kind === 'SERVICE_TRAFFIC') {
      return TRAFFIC_GB_PATTERN.test(traffic) ? { kind, trafficGb: traffic } : null;
    }
    const value = Number(days);
    return Number.isInteger(value) && value > 0 ? { kind, durationDays: value } : null;
  };
  const reset = () => {
    setPreview(null);
    setTyped('');
    setConfirmed(false);
  };
  const load = useMutation({
    mutationFn: () => {
      const g = grant();
      if (g === null) throw new Error('grant');
      // CX3 (review of PR #248): the wire form, as broadcasts and campaigns send it — the keys
      // added since the first release are dropped at their default, so an older, strict API
      // (a rolling update, a rollback) still accepts a preview that uses none of them.
      return previewBulkOperation({ grant: g, definition: wireAudience(audience) });
    },
    onSuccess: (response) => {
      setPreview(response.preview);
      setTyped('');
      setConfirmed(false);
    },
  });
  const typedCount = confirmedCount(typed, preview?.count);
  const execute = useMutation({
    mutationFn: () => {
      const g = grant();
      if (g === null || preview === null || typedCount === null) throw new Error('preview');
      const input = {
        grant: g,
        definition: wireAudience(audience),
        // Program §13: a status change has no notice to send.
        notify: isStatusKind(kind) ? false : notify,
        note,
        expectedDefinitionHash: preview.definitionHash,
        expectedCount: preview.count,
        expectedFingerprint: preview.fingerprint,
        expectedTotalMinor: preview.totalLiability?.amountMinor ?? null,
        typedCount,
        notBefore: null,
      };
      return createBulkOperation({ ...input, idempotencyKey: submission.current(input) });
    },
    onSuccess: (response) => {
      submission.settle();
      toast({ tone: 'ok', message: t('web.bulk_started') });
      void client.invalidateQueries({ queryKey: ['bulk-operations'] });
      // Started: the form's work is done, so leaving it is not leaving unsaved work.
      navigate(`/bulk-operations/${encodeURIComponent(response.operation.id)}`, { force: true });
    },
    onError: (error) => {
      submission.settleOn(error);
      reset();
    },
  });
  const ready =
    preview !== null && preview.count > 0 && confirmed && typedCount !== null && note.trim() !== '';

  if (!mayWallet && !mayGrant && !mayStatus) {
    return <PermissionDeniedState />;
  }

  return (
    <div className="stack ops-bulk ops-bulk-new">
      <PageHead title={t('web.bulk_new')} />
      <Card
        title={
          <>
            <span className="ops-stage">{t('web.bulk_stage_one')}</span> {t('web.bulk_what')}
          </>
        }
      >
        <div className="ops-choices" role="group" aria-label={t('web.bulk_kind')}>
          {(Object.keys(KIND_LABELS) as BulkOperationKind[])
            .filter((k) =>
              k === 'WALLET_CREDIT' ? mayWallet : isStatusKind(k) ? mayStatus : mayGrant,
            )
            .map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={k === kind}
                onClick={() => {
                  if (k !== kind) {
                    setKind(k);
                    reset();
                  }
                }}
              >
                <Icon name={kindIcon[k]} size={20} />
                {t(KIND_LABELS[k])}
              </button>
            ))}
        </div>
        <div className="form-grid ops-grant">
          <Field label={t('web.bulk_kind')} htmlFor="bulk-kind">
            <select
              id="bulk-kind"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as BulkOperationKind);
                reset();
              }}
            >
              {mayWallet && <option value="WALLET_CREDIT">{t('web.bulk_kind_wallet')}</option>}
              {mayGrant && <option value="SERVICE_TRAFFIC">{t('web.bulk_kind_traffic')}</option>}
              {mayGrant && <option value="SERVICE_TIME">{t('web.bulk_kind_time')}</option>}
              {mayStatus && <option value="SERVICE_SUSPEND">{t('web.bulk_kind_suspend')}</option>}
              {mayStatus && <option value="SERVICE_RESUME">{t('web.bulk_kind_resume')}</option>}
            </select>
          </Field>
          {kind === 'WALLET_CREDIT' && (
            <Field
              label={t('web.bulk_amount')}
              htmlFor="bulk-amount"
              hint={t('web.bulk_amount_hint')}
            >
              <input
                id="bulk-amount"
                inputMode="numeric"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value.trim());
                  reset();
                }}
              />
            </Field>
          )}
          {kind === 'SERVICE_TRAFFIC' && (
            <Field
              label={t('web.bulk_traffic')}
              htmlFor="bulk-traffic"
              hint={t('web.bulk_traffic_hint')}
            >
              <input
                id="bulk-traffic"
                inputMode="decimal"
                value={traffic}
                onChange={(event) => {
                  setTraffic(event.target.value.trim());
                  reset();
                }}
              />
            </Field>
          )}
          {kind === 'SERVICE_TIME' && (
            <Field label={t('web.bulk_days_label')} htmlFor="bulk-days">
              <input
                id="bulk-days"
                inputMode="numeric"
                value={days}
                onChange={(event) => {
                  setDays(event.target.value.trim());
                  reset();
                }}
              />
            </Field>
          )}
          {isStatusKind(kind) ? (
            <p className="muted small">{t('web.bulk_status_hint')}</p>
          ) : (
            <CheckField
              id="bulk-notify"
              label={t('web.bulk_notify')}
              checked={notify}
              onChange={setNotify}
            />
          )}
        </div>
        {kind !== 'WALLET_CREDIT' && !isStatusKind(kind) && (
          <p className="muted small">{t('web.bulk_grant_hint')}</p>
        )}
      </Card>
      <Card
        title={
          <>
            <span className="ops-stage">{t('web.bulk_stage_two')}</span> {t('web.bulk_audience')}
          </>
        }
      >
        <AudienceBuilder
          value={audience}
          onChange={(next) => {
            setAudience(next);
            reset();
          }}
        />
      </Card>
      <Card
        className="ops-bulk-preview"
        title={
          <>
            <span className="ops-stage">{t('web.bulk_stage_three')}</span> {t('web.bulk_preview')}
          </>
        }
        hint={t('web.bulk_preview_hint')}
      >
        <div className="form-actions">
          <Button
            icon="users"
            variant="primary"
            disabled={grant() === null || load.isPending}
            onClick={() => load.mutate()}
          >
            {t('web.bulk_preview_button')}
          </Button>
        </div>
        {load.error !== null && (
          <Banner tone="danger">
            {bulkMessage(load.error)}
            <ErrorRef error={load.error} />
          </Banner>
        )}
        {preview !== null && (
          <>
            <div className="stat-grid cb-stat-row">
              <StatCard
                label={
                  preview.kind === 'WALLET_CREDIT'
                    ? t('web.bulk_count_customers')
                    : t('web.bulk_count_services')
                }
                value={formatNumber(preview.count)}
              />
              <StatCard
                label={t('web.bulk_count_distinct')}
                value={formatNumber(preview.customers)}
              />
              {preview.totalLiability !== null && (
                <StatCard
                  label={t('web.bulk_liability')}
                  value={<Money value={preview.totalLiability} />}
                />
              )}
              <StatCard
                label={t('web.bc_as_of')}
                value={<span className="cb-stat-note">{formatTimestampNumeric(preview.asOf)}</span>}
              />
            </div>
            <DataTable
              stack
              caption={t('web.bulk_sample')}
              columns={[
                {
                  key: 'who',
                  header: t('web.bc_customer'),
                  render: (row) =>
                    row.firstName ??
                    row.username ?? (
                      <RecordLink
                        href={recordHref.customer(row.customerId)}
                        id={row.customerId}
                        code={null}
                      />
                    ),
                },
                {
                  key: 'service',
                  header: t('web.bulk_service'),
                  render: (row) => row.serviceLabel ?? '—',
                },
              ]}
              rows={preview.sample}
              rowKey={(row) => row.serviceId ?? row.customerId}
              dense
            />
            {preview.count === 0 ? (
              <Banner tone="info">{t('web.aud_error_empty')}</Banner>
            ) : (
              <div className="inset danger-zone stack-sm">
                <Banner tone="danger">{t('web.bulk_danger')}</Banner>
                <div className="form-grid">
                  <Field label={t('web.bulk_reason')} htmlFor="bulk-note">
                    <input
                      id="bulk-note"
                      value={note}
                      maxLength={BULK_NOTE_MAX_LENGTH}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </Field>
                  <Field label={t('web.bulk_typed')} htmlFor="bulk-typed">
                    <input
                      id="bulk-typed"
                      inputMode="numeric"
                      value={typed}
                      onChange={(event) => setTyped(event.target.value)}
                    />
                  </Field>
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={() => setConfirmed(!confirmed)}
                  />{' '}
                  {t('web.bulk_confirm_check')}
                </label>
                <div className="form-actions">
                  <Button
                    variant="danger-solid"
                    icon="zap"
                    disabled={!ready || execute.isPending}
                    onClick={() => setAsking(true)}
                  >
                    {t('web.bulk_execute')}
                  </Button>
                </div>
                {asking && (
                  <ConfirmDialog
                    title={t(KIND_LABELS[kind])}
                    question={t('web.cb_bulk_run_question').replace(
                      '{count}',
                      formatNumber(preview.count),
                    )}
                    detail={t('web.bulk_danger')}
                    confirmLabel={t('web.cb_bulk_run_yes')}
                    cancelLabel={t('web.cb_cancel')}
                    onConfirm={() => {
                      setAsking(false);
                      execute.mutate();
                    }}
                    onCancel={() => setAsking(false)}
                  />
                )}
              </div>
            )}
          </>
        )}
        {execute.error !== null && (
          <Banner tone="danger">
            {bulkMessage(execute.error)}
            <ErrorRef error={execute.error} />
          </Banner>
        )}
      </Card>
    </div>
  );
}

export function BulkOperationDetailPage({
  id,
  denied,
  mayWallet,
  mayGrant,
  mayStatus = false,
}: {
  id: string;
  denied: boolean;
  mayWallet: boolean;
  mayGrant: boolean;
  /** Program §13: `services.mass.status` AND `services.edit`. */
  mayStatus?: boolean;
}) {
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ['bulk-operation', id],
    queryFn: () => fetchBulkOperation(id),
    enabled: !denied,
    refetchInterval: pollBulk,
  });
  const operationState = detail.data?.operation.state;
  const [cancelAsked, setCancelAsked] = useState(false);
  const cancel = useMutation({
    mutationFn: () => cancelBulkOperation(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['bulk-operation', id] }),
  });
  // Round N close (§B): pause claims nothing new; resume continues from exactly there.
  const steer = useMutation({
    mutationFn: (action: 'pause' | 'resume') => steerBulkOperation(id, action),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['bulk-operation', id] }),
  });
  const [state, setState] = useState<BulkItemState | ''>('');
  const [trail, setTrail] = useState<string[]>([]);
  const cursor = trail[trail.length - 1];
  const items = useQuery(
    keepPageWhileTurning({
      queryKey: ['bulk-items', id, state, cursor],
      queryFn: () => fetchBulkItems(id, bulkItemsQuery(state, cursor)),
      enabled: !denied,
      // Refreshed WITH the detail while running, and once more when the operation leaves a
      // state, so the item page never stays at what it was before it finished (Codex R7).
      refetchInterval:
        operationState === 'RUNNING' && !detail.isError
          ? pollUnlessFinal(BULK_LIVE_REFRESH_MS)
          : false,
    }),
  );
  const seenState = useRef(operationState);
  useEffect(() => {
    if (seenState.current !== undefined && seenState.current !== operationState) {
      void client.invalidateQueries({ queryKey: ['bulk-items', id] });
    }
    seenState.current = operationState;
  }, [operationState, client, id]);
  const op = detail.data?.operation;
  const onLink = useLinkHandler();
  const mayCancel =
    op !== undefined &&
    (op.kind === 'WALLET_CREDIT' ? mayWallet : isStatusKind(op.kind) ? mayStatus : mayGrant);
  return (
    <StateSwitch query={detail} denied={denied}>
      {op === undefined ? null : (
        <div className="stack ops-bulk ops-bulk-detail">
          {/*
            W3: steering and the retry are buttons in the page head — pause and resume act at
            once, cancel keeps its confirmation, the retry opens its dialog. The two notes
            are hints under the head; a refusal is said there too.
          */}
          <PageHead
            title={t(KIND_LABELS[op.kind])}
            badge={<BulkStateBadge value={op.state} />}
            subtitle={
              <span className="cb-meta">
                <span>{grantText(op)}</span>
                <span>{formatTimestampNumeric(op.createdAt)}</span>
              </span>
            }
            actions={
              mayCancel ? (
                <>
                  {op.kind !== 'WALLET_CREDIT' && op.counts.failed > 0 && (
                    <BulkRetryAction operation={op} />
                  )}
                  {op.state === 'RUNNING' && (
                    <Button
                      size="sm"
                      icon="pause"
                      disabled={steer.isPending}
                      onClick={() => steer.mutate('pause')}
                    >
                      {t('web.bulk_pause')}
                    </Button>
                  )}
                  {op.state === 'PAUSED' && (
                    <Button
                      size="sm"
                      icon="play"
                      disabled={steer.isPending}
                      onClick={() => steer.mutate('resume')}
                    >
                      {t('web.bulk_resume')}
                    </Button>
                  )}
                  {(op.state === 'RUNNING' || op.state === 'PAUSED') && (
                    <Button size="sm" variant="danger" onClick={() => setCancelAsked(true)}>
                      {t('web.bulk_cancel')}
                    </Button>
                  )}
                </>
              ) : undefined
            }
          />
          {mayCancel && (op.state === 'RUNNING' || op.state === 'PAUSED') && (
            <Disclosure className="muted small ops-bulk-help" summary={t('web.bulk_pause_cancel')}>
              <p>{t('web.bulk_cancel_note')}</p>
              <p>{t('web.bulk_pause_note')}</p>
            </Disclosure>
          )}
          {cancel.error !== null && (
            <Banner tone="danger">
              {bulkMessage(cancel.error)}
              <ErrorRef error={cancel.error} />
            </Banner>
          )}
          {steer.error !== null && (
            <Banner tone="danger">
              {bulkMessage(steer.error)}
              <ErrorRef error={steer.error} />
            </Banner>
          )}
          <div className="stat-grid cb-stat-row">
            <StatCard label={t('web.bulk_items')} value={formatNumber(op.itemCount)} />
            <StatCard
              label={t('web.bulk_item_succeeded')}
              value={formatNumber(op.counts.succeeded)}
            />
            <StatCard
              label={t('web.bulk_item_credited')}
              value={formatNumber(op.counts.credited)}
            />
            <StatCard
              label={t('web.bulk_item_failed')}
              value={formatNumber(op.counts.failed)}
              {...(op.counts.failed > 0 ? { tone: 'alert' as const } : {})}
            />
            {op.totalLiability !== null && (
              <StatCard
                label={t('web.bulk_liability')}
                value={<Money value={op.totalLiability} />}
              />
            )}
          </div>
          <TwoColumn
            main={
              <Card className="ops-bulk-report" title={t('web.bulk_report')}>
                <div className="cb-progress-line">
                  <Progress
                    value={op.progressPercent}
                    max={100}
                    label={t('web.bulk_progress')}
                    tone={op.state === 'COMPLETED' ? 'ok' : 'info'}
                    size="lg"
                  />
                  <span className="num">{formatPercent(op.progressPercent)}</span>
                </div>
                <KV
                  columns
                  items={[
                    ...(op.totalLiability === null
                      ? []
                      : ([
                          [t('web.bulk_liability'), <Money key="l" value={op.totalLiability} />],
                          [
                            t('web.bulk_credited_total'),
                            op.creditedTotal === null ? (
                              '—'
                            ) : (
                              <Money key="c" value={op.creditedTotal} />
                            ),
                          ],
                        ] as [string, ReactNode | string][])),
                    [t('web.bulk_item_pending'), formatNumber(op.counts.pending)],
                    [t('web.bulk_item_credited'), formatNumber(op.counts.credited)],
                    [t('web.bulk_item_planned'), formatNumber(op.counts.planned)],
                    [
                      t('web.bulk_awaiting_reconciliation'),
                      formatNumber(op.counts.awaitingReconciliation),
                    ],
                    [t('web.bulk_item_succeeded'), formatNumber(op.counts.succeeded)],
                    [t('web.bulk_item_failed'), formatNumber(op.counts.failed)],
                    [t('web.bulk_item_skipped'), formatNumber(op.counts.skipped)],
                    [t('web.bulk_item_cancelled'), formatNumber(op.counts.cancelled)],
                    [t('web.bulk_notified'), formatNumber(op.counts.notified)],
                    [t('web.bulk_notice_queued'), formatNumber(op.counts.notificationQueued)],
                  ]}
                />
              </Card>
            }
            side={
              <>
                <Card title={t('web.bc_summary')}>
                  <KV
                    items={[
                      [t('web.bulk_reason'), op.note],
                      [t('web.bc_created_by'), op.createdBy?.username ?? '—'],
                      [t('web.bulk_created'), formatTimestampNumeric(op.createdAt)],
                      [
                        t('web.bulk_not_before'),
                        op.notBefore === null ? '—' : formatTimestampNumeric(op.notBefore),
                      ],
                      [t('web.bc_as_of'), formatTimestampNumeric(op.audienceAsOf)],
                      ...(op.retryOfId === null
                        ? []
                        : ([
                            [
                              t('web.bulk_retry_of'),
                              <a
                                key="r"
                                href={`/bulk-operations/${encodeURIComponent(op.retryOfId)}`}
                                onClick={onLink}
                              >
                                {t('web.bulk_retry_of_link')}
                              </a>,
                            ],
                          ] as [string, ReactNode][])),
                    ]}
                  />
                  <h3>{t('web.bc_filters')}</h3>
                  {op.frozenAudienceId !== null && (
                    <p className="muted small">{t('web.bulk_frozen_audience')}</p>
                  )}
                  <ul className="small">
                    {describeAudience(op.audience).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </Card>
              </>
            }
          />
          {cancelAsked && (
            <ConfirmDialog
              title={t(KIND_LABELS[op.kind])}
              question={t('web.bulk_cancel_question')}
              confirmLabel={t('web.bc_cancel_confirm')}
              cancelLabel={t('web.bc_back')}
              onConfirm={() => {
                setCancelAsked(false);
                cancel.mutate();
              }}
              onCancel={() => setCancelAsked(false)}
            />
          )}
          <Card
            className="ops-item-list"
            title={t('web.bulk_run_details')}
            actions={
              <>
                <Field label={t('web.bulk_state')} htmlFor="bulk-item-state" compact>
                  <select
                    id="bulk-item-state"
                    value={state}
                    onChange={(event) => {
                      setState(event.target.value as BulkItemState | '');
                      setTrail([]);
                    }}
                  >
                    <option value="">{t('web.aud_any')}</option>
                    {BULK_ITEM_STATES.map((option) => (
                      <option key={option} value={option}>
                        {t(ITEM_LABELS[option])}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            }
          >
            <StateSwitch query={items}>
              {items.data === undefined ? null : (
                <>
                  <DataTable
                    stack
                    caption={t('web.bulk_items')}
                    columns={[
                      {
                        key: 'who',
                        header: t('web.bc_customer'),
                        render: (row) =>
                          row.firstName ??
                          row.username ?? (
                            <RecordLink
                              href={recordHref.customer(row.customerId)}
                              id={row.customerId}
                              code={null}
                            />
                          ),
                      },
                      {
                        key: 'service',
                        header: t('web.bulk_service'),
                        render: (row) => row.serviceLabel ?? '—',
                      },
                      {
                        key: 'state',
                        header: t('web.bulk_state'),
                        render: (row) =>
                          row.state === 'PLANNED' && row.operationState === 'UNKNOWN'
                            ? t('web.bulk_awaiting_reconciliation')
                            : t(ITEM_LABELS[row.state]),
                      },
                      {
                        key: 'why',
                        header: t('web.bulk_why'),
                        render: (row) =>
                          row.skipReason !== null ? (
                            t(SKIP_LABELS[row.skipReason])
                          ) : row.failureKind !== null ? (
                            <CodeName value={row.failureKind} labels={REPORT_FAILURE_KIND_LABEL} />
                          ) : (
                            '—'
                          ),
                      },
                      {
                        key: 'notice',
                        header: t('web.bulk_notice'),
                        // The lane's own state: enqueued is not told (Codex R4).
                        render: (row) =>
                          row.notificationState === null
                            ? '—'
                            : t(NOTICE_LABELS[row.notificationState]),
                      },
                    ]}
                    rows={items.data.items}
                    rowKey={(row) => row.id}
                    dense
                  />
                  <CursorPager
                    order="sequence"
                    shown={items.data.items.length}
                    hasPrevious={trail.length > 0}
                    hasNext={items.data.nextCursor !== null}
                    onPrevious={() => setTrail(trail.slice(0, -1))}
                    onNext={() =>
                      items.data?.nextCursor !== null && items.data?.nextCursor !== undefined
                        ? setTrail([...trail, items.data.nextCursor])
                        : undefined
                    }
                  />
                </>
              )}
            </StateSwitch>
          </Card>
        </div>
      )}
    </StateSwitch>
  );
}

/**
 * Program §13: retrying the FAILED items of a service operation — the provider refused
 * them, so asking again cannot apply anything twice. UNKNOWN outcomes are not offered: they
 * are still PLANNED and wait on the reconciliation read. Counted first, then confirmed
 * against that count (typed back from `BULK_LARGE_OPERATION`), then a NEW operation, whose
 * own page shows its progress.
 */
function BulkRetryAction({ operation }: { operation: BulkOperationResponseItem }) {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const [asking, setAsking] = useState(false);
  const preview = useMutation({ mutationFn: () => previewBulkRetry(operation.id) });
  const counted = preview.data?.preview;
  const large = counted !== undefined && counted.count >= BULK_LARGE_OPERATION;
  const typedCount = large ? confirmedCount(typed, counted.count) : null;
  const typedOk = !large || typedCount !== null;
  const retry = useMutation({
    mutationFn: () => {
      if (counted === undefined || !typedOk) throw new Error('preview');
      const input = {
        note: note.trim(),
        expectedCount: counted.count,
        expectedFingerprint: counted.fingerprint,
        typedCount,
      };
      return retryBulkOperation(operation.id, {
        ...input,
        idempotencyKey: submission.current({ retry: operation.id, ...input }),
      });
    },
    onSuccess: (response) => {
      submission.settle();
      toast({ tone: 'ok', message: t('web.bulk_started') });
      void client.invalidateQueries({ queryKey: ['bulk-operations'] });
      navigate(`/bulk-operations/${encodeURIComponent(response.operation.id)}`);
    },
    onError: (error) => submission.settleOn(error),
  });

  return (
    <>
      <Button size="sm" icon="refresh" onClick={() => setOpen(true)}>
        {t('web.bulk_retry_title')}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('web.bulk_retry_title')}>
        <p className="muted small">{t('web.bulk_retry_hint')}</p>
        {counted === undefined ? (
          <div className="form-actions">
            <Button
              size="sm"
              icon="refresh"
              disabled={preview.isPending}
              onClick={() => preview.mutate()}
            >
              {t('web.bulk_retry_preview')}
            </Button>
          </div>
        ) : counted.count === 0 ? (
          <Banner tone="info">{t('web.bulk_error_retry_nothing')}</Banner>
        ) : (
          <div className="stack-sm">
            <p>
              {t('web.bulk_retry_count')} <strong>{formatNumber(counted.count)}</strong>
            </p>
            <Field label={t('web.bulk_reason')} htmlFor="bulk-retry-note">
              <input
                id="bulk-retry-note"
                value={note}
                maxLength={BULK_NOTE_MAX_LENGTH}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            {counted.count >= BULK_LARGE_OPERATION && (
              <Field label={t('web.bulk_typed')} htmlFor="bulk-retry-typed">
                <input
                  id="bulk-retry-typed"
                  inputMode="numeric"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </Field>
            )}
            <div className="form-actions">
              <Button
                size="sm"
                variant="danger-solid"
                icon="refresh"
                disabled={note.trim() === '' || !typedOk || retry.isPending}
                onClick={() => setAsking(true)}
              >
                {t('web.bulk_retry_button')}
              </Button>
            </div>
            {asking && (
              <ConfirmDialog
                title={t('web.bulk_retry_title')}
                question={t('web.cb_bulk_run_question').replace(
                  '{count}',
                  formatNumber(counted.count),
                )}
                detail={t('web.bulk_retry_hint')}
                confirmLabel={t('web.bulk_retry_button')}
                cancelLabel={t('web.cb_cancel')}
                onConfirm={() => {
                  setAsking(false);
                  retry.mutate();
                }}
                onCancel={() => setAsking(false)}
              />
            )}
          </div>
        )}
        {preview.error !== null && (
          <Banner tone="danger">
            {bulkMessage(preview.error)}
            <ErrorRef error={preview.error} />
          </Banner>
        )}
        {retry.error !== null && (
          <Banner tone="danger">
            {bulkMessage(retry.error)}
            <ErrorRef error={retry.error} />
          </Banner>
        )}
      </Modal>
    </>
  );
}
