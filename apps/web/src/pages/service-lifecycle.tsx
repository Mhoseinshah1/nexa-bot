import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SERVICE_LIFECYCLE_FILTERS,
  uuidV7Schema,
  type ServiceLifecycleQuery,
  type ServiceLifecyclePage,
  type RetryServiceWarning,
} from '@nexa/contracts';
import { fetchServiceLifecycle, retryServiceWarning } from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { formatNumber, formatTimestampNumeric } from '../format';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  CursorPager,
  DataTable,
  Drawer,
  Select,
  type Column,
} from '../ui/kit';
import { keepPageWhileTurning } from '../ui/paging';
import { useSubmissionKey } from '../submission-key';
import { FilePicker } from '../ui/file-picker';
import { RecordLink, recordHref } from '../ui/record-ref';

type Row = ServiceLifecyclePage['items'][number];
type Filter = ServiceLifecycleQuery['filter'];
const filters: Record<Filter, WebKey> = {
  TRAFFIC: 'web.ad_traffic',
  TIME: 'web.ad_time',
  GRACE: 'web.ad_grace',
  HISTORICAL: 'web.ad_historical',
  FINANCIAL: 'web.ad_financial',
  DRAFT: 'web.ad_draft',
  WARNING: 'web.ad_warning',
  TERMINATED: 'web.service_state_terminated',
  HISTORY: 'web.ad_history',
};
const warnings: Record<NonNullable<Row['warning']>, WebKey> = {
  FAILED: 'web.ad_failed',
  UNCONFIRMED: 'web.ad_unconfirmed',
  DELIVERED: 'web.ad_delivered',
  PENDING: 'web.ad_pending',
  MISSING: 'web.ad_missing',
  SUPERSEDED: 'web.ad_superseded',
};
const events: Record<NonNullable<Row['event']>, WebKey> = {
  AUTHORIZED: 'web.ad_authorized',
  SKIPPED: 'web.ad_skipped',
  FAILED: 'web.ad_failed',
  DISPATCH: 'web.ad_dispatch',
  ACKNOWLEDGED: 'web.ad_accepted',
  HELD: 'web.ad_held',
  REQUEUED: 'web.ad_done',
};
const operations: Record<NonNullable<Row['operation']>, WebKey> = {
  SUCCEEDED: 'web.operation_state_succeeded',
  PLANNED: 'web.operation_state_planned',
  IN_FLIGHT: 'web.operation_state_in_flight',
  FAILED: 'web.operation_state_failed',
  UNKNOWN: 'web.operation_state_unknown',
  ABANDONED: 'web.operation_state_abandoned',
};
const classifications = {
  AMBIGUOUS_OWNERSHIP: 'web.ad_ambiguous',
  SPELLING_OR_OWNERSHIP_MISMATCH: 'web.ad_spelling',
  MIRZA_ARCHIVE_UNMAPPED: 'web.ad_mirza',
  MANUAL_OR_RENAMED_UNVERIFIED: 'web.ad_manual',
  TERMINATED_REMOTE_PRESENT: 'web.ad_remote',
} as const;
type Unmatched = { ordinal: number; labels: WebKey[] };
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Discard raw JSON, all account identifiers and every field outside the display projection. */
export function unmatchedRows(report: unknown, tenantId: string): Unmatched[] | null {
  if (
    !record(report) ||
    report['mode'] !== 'DRY_RUN' ||
    report['tenantId'] !== tenantId ||
    !uuidV7Schema.safeParse(report['panelId']).success ||
    !record(report['diagnostics']) ||
    report['diagnostics']['complete'] !== true ||
    !Array.isArray(report['rows']) ||
    report['rows'].length > 100000 ||
    report['rows'].length !== report['examined'] ||
    !Number.isSafeInteger(report['createdAt'])
  )
    return null;
  const rows: Unmatched[] = [];
  let ordinal = 0;
  for (const row of report['rows'] as unknown[]) {
    ordinal++;
    if (
      !record(row) ||
      row['ordinal'] !== ordinal ||
      typeof row['eligible'] !== 'boolean' ||
      typeof row['providerVerified'] !== 'boolean' ||
      !(row['serviceId'] === null || uuidV7Schema.safeParse(row['serviceId']).success) ||
      !Array.isArray(row['reasons']) ||
      row['reasons'].length > 64
    )
      return null;
    const labels: WebKey[] = [];
    for (const reason of row['reasons'] as unknown[]) {
      if (typeof reason !== 'string' || !/^[A-Z_]{1,80}$/u.test(reason)) return null;
      if (Object.hasOwn(classifications, reason))
        labels.push(classifications[reason as keyof typeof classifications]);
    }
    if (labels.length) {
      if (row['eligible']) return null;
      rows.push({ ordinal, labels });
    }
  }
  return rows;
}

function LocalReport({ tenantId }: { tenantId: string }) {
  const [rows, setRows] = useState<Unmatched[] | null>();
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  async function read(file: File) {
    setRows(undefined);
    setPage(0);
    if (file.size > 16 * 1024 * 1024) {
      setRows(null);
      return;
    }
    setBusy(true);
    try {
      setRows(unmatchedRows(JSON.parse(await file.text()) as unknown, tenantId));
    } catch {
      setRows(null);
    } finally {
      setBusy(false);
    }
  }
  const visible = rows?.slice(page * 10, page * 10 + 10);
  return (
    <section>
      <h3>{t('web.ad_report')}</h3>
      <p className="small">{t('web.ad_report_hint')}</p>
      <FilePicker
        label={t('web.ad_report')}
        accept=".json"
        kind="any"
        extensions={['.json']}
        disabled={busy}
        selected={null}
        onFiles={(files) => {
          if (files[0]) void read(files[0]);
        }}
      />
      {rows === null && <p role="alert">{t('web.ad_report_error')}</p>}
      {rows &&
        visible &&
        (rows.length === 0 ? (
          <p>{t('web.empty')}</p>
        ) : (
          <>
            <DataTable
              dense
              caption={t('web.ad_report')}
              rows={visible}
              rowKey={(row) => String(row.ordinal)}
              columns={[
                {
                  key: 'ordinal',
                  header: t('web.ad_ordinal'),
                  render: (r) => formatNumber(r.ordinal),
                },
                {
                  key: 'detail',
                  header: t('web.detail'),
                  render: (r) => r.labels.map(t).join(t('web.list_separator')),
                },
              ]}
            />
            <CursorPager
              order="oldest-first"
              shown={visible.length}
              hasPrevious={page > 0}
              hasNext={(page + 1) * 10 < rows.length}
              onPrevious={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
            />
          </>
        ))}
    </section>
  );
}

export function ServiceLifecycle({ mayResolve }: { mayResolve: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t('web.ad_open')}
      </Button>
      <Drawer wide title={t('web.ad_open')} open={open} onClose={() => setOpen(false)}>
        <Queue mayResolve={mayResolve} />
      </Drawer>
    </>
  );
}

function Queue({ mayResolve }: { mayResolve: boolean }) {
  const [filter, setFilter] = useState<Filter>('TRAFFIC');
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const submission = useSubmissionKey();
  const [command, setCommand] = useState<RetryServiceWarning | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const client = useQueryClient();
  const queue = useQuery(
    keepPageWhileTurning({
      queryKey: ['service-lifecycle', filter, cursor],
      queryFn: () => fetchServiceLifecycle({ filter, ...(cursor ? { cursor } : {}) }),
    }),
  );
  const retry = useMutation({
    mutationFn: retryServiceWarning,
    onSuccess: () => submission.settle(),
    onError: (error) => submission.settleOn(error),
    onSettled: () => client.invalidateQueries({ queryKey: ['service-lifecycle'] }),
  });
  const columns: Column<Row>[] = [
    {
      key: 'code',
      header: t('web.record_code'),
      render: (r) => (
        <RecordLink
          id={r.serviceId}
          href={recordHref.service(r.serviceId)}
          code={r.code}
          copy={false}
        />
      ),
    },
    {
      key: 'state',
      header: t('web.status'),
      wrap: 'tight',
      render: (r) =>
        [
          r.terminated && t('web.service_state_terminated'),
          r.traffic && t('web.ad_traffic'),
          r.time && t('web.ad_time'),
          r.legacy && t('web.ad_historical'),
          r.draft && t('web.ad_draft'),
          r.financial && t('web.ad_financial'),
          r.blocked && t('web.ad_blocked'),
        ]
          .filter(Boolean)
          .join(t('web.list_separator')) || '—',
    },
    {
      key: 'deadline',
      header: t('web.ad_deadline'),
      render: (r) => (r.deadline ? formatTimestampNumeric(r.deadline) : '—'),
    },
    {
      key: 'warning',
      header: t('web.ad_notice'),
      render: (r) => (r.warning ? t(warnings[r.warning]) : '—'),
    },
    {
      key: 'operation',
      header: t('web.service_refund_operation'),
      render: (r) => (r.operation ? t(operations[r.operation]) : '—'),
    },
  ];
  if (filter === 'HISTORY')
    columns.push({
      key: 'event',
      header: t('web.ad_event'),
      wrap: true,
      render: (r) =>
        r.event && r.eventAt ? (
          <>
            {t(events[r.event])} · {formatTimestampNumeric(r.eventAt)}
          </>
        ) : (
          '—'
        ),
    });
  else if (mayResolve && queue.data?.items.some((r) => r.retryAvailable))
    columns.push({
      key: 'retry',
      header: t('web.ad_retry'),
      render: (r) =>
        r.retryAvailable && r.runId && (r.warning === 'FAILED' || r.warning === 'UNCONFIRMED') ? (
          <Button
            size="sm"
            disabled={retry.isPending || queue.isPlaceholderData}
            onClick={() => {
              if (!r.runId) return;
              setConfirmed(false);
              const evidence = r.warning === 'UNCONFIRMED' ? 'CONFIRMED_NOT_SENT' : 'FAILED';
              const idempotencyKey = submission.current({ runId: r.runId, evidence });
              setCommand({ runId: r.runId, evidence, idempotencyKey });
            }}
          >
            {t('web.ad_retry')}
          </Button>
        ) : null,
    });
  const page = queue.data;
  return (
    <>
      <Select
        aria-label={t('web.ad_filter')}
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value as Filter);
          setPages([]);
          retry.reset();
        }}
      >
        {SERVICE_LIFECYCLE_FILTERS.map((key) => (
          <option key={key} value={key}>
            {t(filters[key])}
          </option>
        ))}
      </Select>
      <p className="small">{t(filter === 'HISTORICAL' ? 'web.ad_legacy_hint' : 'web.ad_guide')}</p>
      {queue.isPending && <p role="status">{t('web.loading')}</p>}
      {(queue.isError || retry.isError) && <p role="alert">{t('web.ad_error')}</p>}
      {retry.isSuccess && <p role="status">{t('web.ad_done')}</p>}
      {page && !queue.isError && (
        <>
          {!page.enabled && <p>{t('web.ad_disabled')}</p>}
          {page.items.length === 0 ? (
            <p>{t('web.empty')}</p>
          ) : (
            <DataTable
              dense
              stack="labelled"
              caption={t(filters[filter])}
              columns={columns}
              rows={page.items}
              rowKey={(r) => r.serviceId + (r.eventAt ?? '') + (r.event ?? '')}
            />
          )}
          <CursorPager
            order="newest-first"
            shown={page.items.length}
            hasPrevious={pages.length > 0}
            hasNext={page.next !== null && !queue.isPlaceholderData}
            onPrevious={() => setPages(pages.slice(0, -1))}
            onNext={() => {
              if (!queue.isPlaceholderData && page.next) setPages([...pages, page.next]);
            }}
          />
          {mayResolve && filter === 'HISTORICAL' && (
            <LocalReport key={page.tenantId} tenantId={page.tenantId} />
          )}
        </>
      )}
      {command && mayResolve && (
        <ConfirmDialog
          title={t('web.ad_retry')}
          question={t('web.ad_retry_ask')}
          detail={t('web.ad_limit')}
          confirmLabel={t('web.ad_retry')}
          cancelLabel={t('web.close')}
          extra={
            command.evidence === 'CONFIRMED_NOT_SENT' ? (
              <Checkbox label={t('web.ad_ensure')} checked={confirmed} onChange={setConfirmed} />
            ) : null
          }
          confirmDisabled={command.evidence === 'CONFIRMED_NOT_SENT' && !confirmed}
          onCancel={() => setCommand(null)}
          onConfirm={() => {
            retry.mutate(command);
            setCommand(null);
          }}
        />
      )}
    </>
  );
}
