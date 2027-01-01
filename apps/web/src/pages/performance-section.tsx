import { useQuery } from '@tanstack/react-query';
import { fetchSystemDiagnostics } from '../api/client';
import { formatNumber, formatPercent, formatTimestamp } from '../format';
import { t } from '../i18n/web.fa';
import { localPerformance } from '../performance';
import { pollUnlessFinal } from '../polling';
import { Card, DataTable, Ltr, StateSwitch, StatCard } from '../ui/kit';

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const missing = () => t('web.perf_missing');
export function metric(values: (number | undefined)[], tail = false) {
  const valid = values
    .filter((value): value is number => value !== undefined)
    .sort((a, b) => a - b);
  if (!valid.length) return missing();
  if (tail && valid.length < 20) return t('web.perf_few');
  const mid = (valid.length - 1) / 2;
  return formatNumber(
    tail
      ? valid[Math.ceil(valid.length * 0.95) - 1]!
      : (valid[Math.floor(mid)]! + valid[Math.ceil(mid)]!) / 2,
  );
}

export function PerformanceSection({ denied }: { denied: boolean }) {
  // The same server check and tenant scope as Diagnostics. Require a live
  // answer on entry even if another section populated this key earlier.
  const check = useQuery({
    queryKey: ['system-diagnostics'],
    queryFn: fetchSystemDiagnostics,
    enabled: !denied,
    refetchOnMount: 'always',
    refetchInterval: pollUnlessFinal(30_000),
  });
  const data = !denied && check.isSuccess && check.isFetchedAfterMount ? check.data : undefined;
  const oldest = data?.outbox.oldestPendingAt;
  return (
    <StateSwitch query={check} denied={denied}>
      {data ? (
        <div className="stack">
          <Card title={t('web.perf_server')} hint={formatTimestamp(data.generatedAt)}>
            <div className="stat-grid diagnostics-stats">
              <StatCard label={t('web.perf_pending')} value={formatNumber(data.outbox.pending)} />
              <StatCard
                label={t('web.perf_oldest')}
                value={
                  oldest
                    ? formatNumber(
                        Math.max(
                          0,
                          Math.floor((Date.parse(data.generatedAt) - Date.parse(oldest)) / 1000),
                        ),
                      )
                    : '—'
                }
              />
              <StatCard label={t('web.perf_failing')} value={formatNumber(data.outbox.failing)} />
              <StatCard
                label={t('web.perf_stuck')}
                value={formatNumber(sum(Object.values(data.provisioning.counts)))}
              />
            </div>
            <p className="small muted">{t('web.perf_unavailable')}</p>
          </Card>
          <LocalPanel />
        </div>
      ) : (
        <p role="status">{t('web.loading')}</p>
      )}
    </StateSwitch>
  );
}

function LocalPanel() {
  const local = localPerformance();
  if (!local) return <p>{missing()}</p>;
  const { reads, visits, intents, queries, events, supported } = local;
  const routes = [...new Set(reads.map((r) => r.route))].sort().map((route) => {
    const group = reads.filter((r) => r.route === route);
    const ok = group.filter((r) => !r.error && !r.aborted);
    return {
      route,
      n: group.length,
      ok,
      errors: group.filter((r) => r.error).length,
      aborted: group.filter((r) => r.aborted).length,
    };
  });
  const pages = [...new Set(visits.map((v) => v.page))].flatMap((page) =>
    [false, true]
      .map((again) => ({
        page,
        again,
        values: visits.filter((v) => v.page === page && v.again === again),
      }))
      .filter((group) => group.values.length),
  );
  const count = (kind: string) =>
    supported.includes(kind)
      ? formatNumber(events.filter((e) => e.kind === kind).length)
      : missing();
  const prefetch = (kind: string) => {
    const all = intents.filter((i) => i.kind === kind);
    const unused = all.filter((i) => !i.used);
    return (
      <p>
        {t(kind === 'code' ? 'web.perf_code' : 'web.perf_data')} · {t('web.perf_used')}{' '}
        {formatNumber(all.length - unused.length)} / {formatNumber(all.length)} ·{' '}
        {t('web.perf_unused')}{' '}
        {unused.some((i) => i.bytes === undefined)
          ? missing()
          : formatNumber(sum(unused.map((i) => i.bytes ?? 0)))}
      </p>
    );
  };
  return (
    <>
      <Card title={t('web.perf_local')} hint={t('web.perf_window')}>
        <div className="stat-grid diagnostics-stats">
          <StatCard
            label={t('web.perf_repeat')}
            value={
              queries.length
                ? formatPercent(
                    Math.round((1000 * queries.filter((q) => q.repeat).length) / queries.length) /
                      10,
                  )
                : missing()
            }
          />
          <StatCard label={t('web.perf_long')} value={count('longtask')} />
          <StatCard label={t('web.perf_slow')} value={count('event')} />
          <StatCard label={t('web.perf_shifts')} value={count('layout-shift')} />
        </div>
        {prefetch('code')}
        {prefetch('data')}
        <p className="small muted">{t('web.perf_sampling')}</p>
      </Card>
      <Card title={t('web.perf_visits')} hint={t('web.perf_feedback_hint')}>
        <DataTable
          caption={t('web.perf_visits')}
          rows={pages}
          rowKey={(g) => g.page + String(g.again)}
          columns={[
            {
              key: 'path',
              header: t('web.perf_page'),
              render: (g) => (
                <>
                  <Ltr>{g.page === 'other' ? '…' : g.page}</Ltr> ·{' '}
                  {t(g.again ? 'web.perf_again' : 'web.perf_new')}
                </>
              ),
            },
            {
              key: 'count',
              header: t('web.perf_count'),
              render: (g) => formatNumber(g.values.length),
            },
            {
              key: 'reads',
              header: t('web.perf_reads'),
              render: (g) => metric(g.values.map((v) => v.reads)),
            },
            {
              key: 'feedback',
              header: t('web.perf_feedback'),
              render: (g) => metric(g.values.map((v) => v.feedback)),
            },
            {
              key: 'table',
              header: t('web.perf_table'),
              render: (g) => metric(g.values.map((v) => v.table)),
            },
            {
              key: 'first',
              header: t('web.perf_first'),
              render: (g) => metric(g.values.map((v) => v.first)),
            },
            {
              key: 'last',
              header: t('web.perf_last'),
              render: (g) => metric(g.values.map((v) => v.last)),
            },
          ]}
        />
      </Card>
      <Card title={t('web.perf_api')} hint={t('web.perf_api_hint')}>
        <DataTable
          caption={t('web.perf_api')}
          rows={routes}
          rowKey={(g) => g.route}
          columns={[
            { key: 'path', header: t('web.perf_page'), render: (g) => <Ltr>{g.route}</Ltr> },
            { key: 'count', header: t('web.perf_count'), render: (g) => formatNumber(g.n) },
            {
              key: 'time',
              header: t('web.perf_median'),
              render: (g) => metric(g.ok.map((r) => r.ms)),
            },
            {
              key: 'tail',
              header: t('web.perf_tail'),
              render: (g) =>
                metric(
                  g.ok.map((r) => r.ms),
                  true,
                ),
            },
            {
              key: 'head',
              header: t('web.perf_head'),
              render: (g) => metric(g.ok.map((r) => r.head)),
            },
            {
              key: 'bytes',
              header: t('web.perf_bytes'),
              render: (g) => metric(g.ok.map((r) => r.bytes)),
            },
            { key: 'errors', header: t('web.perf_errors'), render: (g) => formatNumber(g.errors) },
            { key: 'aborts', header: t('web.perf_aborts'), render: (g) => formatNumber(g.aborted) },
          ]}
        />
      </Card>
    </>
  );
}
