import { useState, useEffect, type FormEvent } from 'react';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import type { ReportRange } from '@nexa/contracts';
import type { ReportRangeSelection } from '../api/client';
import { setQueries, type Route } from '../router';
import { latinDigits } from '../ui/jalali';
import { Icon } from '../ui/icons';
import { t } from '../i18n/web.fa';
import { finalAnswer } from '../polling';
import { REPORT_RANGE_LABELS } from '../report-view';

const quick = [
  ['TODAY', t('web.report_period_today')],
  ['YESTERDAY', t('web.report_period_yesterday')],
  ['LAST_7_DAYS', t('web.report_period_7d')],
  ['LAST_30_DAYS', t('web.report_period_30d')],
  ['THIS_MONTH', t('web.report_period_month')],
] as const;
const other = ['PREVIOUS_MONTH', 'THIS_YEAR'] as const;
function normal(s: string) {
  return latinDigits(s)
    .trim()
    .replace(/[/.]/g, '-')
    .split('-')
    .map((x) => x.padStart(2, '0'))
    .join('-');
}
function valid(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  if (y < 1000 || m < 1 || m > 12 || d < 1) return false;
  if (y > 1700) return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > (m <= 6 ? 31 : 30)) return false;
  if (m === 12 && d === 30) {
    const calendar = new Intl.DateTimeFormat('fa-IR-u-nu-latn', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return [18, 19, 20, 21, 22].some(
      (i) => calendar.format(new Date(Date.UTC(y + 622, 2, i))) === s.replaceAll('-', '/'),
    );
  }
  return true;
}
function PeriodDates({
  route,
  selection,
  dismiss,
}: {
  route: Route;
  selection: ReportRangeSelection;
  dismiss: () => void;
}) {
  const [from, start] = useState(selection.from || '');
  const [to, end] = useState(selection.to || '');
  const [error, warn] = useState('');
  function apply(e: FormEvent) {
    e.preventDefault();
    const a = normal(from),
      b = normal(to);
    if (!valid(a) || !valid(b)) {
      warn(t('web.report_dates_invalid'));
      return;
    }
    if (b < a) {
      warn(t('web.report_dates_reversed'));
      return;
    }
    setQueries(route, [
      ['range', 'CUSTOM'],
      ['from', a],
      ['to', b],
    ]);
    dismiss();
  }
  return (
    <form
      className="rt-custom"
      onSubmit={apply}
      onKeyDown={(e) => {
        if (e.key === 'Escape') dismiss();
      }}
    >
      <label>
        {t('web.word_from')}
        <input
          id="report-from"
          className="input"
          type="text"
          autoFocus
          autoComplete="off"
          dir="ltr"
          value={from}
          placeholder={t('web.report_date_from_example')}
          onChange={(e) => {
            start(e.target.value);
            warn('');
          }}
        />
      </label>
      <label>
        {t('web.word_until')}
        <input
          id="report-to"
          className="input"
          type="text"
          autoComplete="off"
          dir="ltr"
          value={to}
          placeholder={t('web.report_date_to_example')}
          onChange={(e) => {
            end(e.target.value);
            warn('');
          }}
        />
      </label>
      <button className="btn primary" type="submit">
        {t('web.report_dates_apply')}
      </button>
      <button type="button" className="btn ghost" onClick={dismiss}>
        {t('web.word_cancel')}
      </button>
      {error && (
        <span className="rt-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

export function ReportTools({
  route,
  selection,
  compare,
  showCompare = false,
  defaultRange = 'THIS_MONTH',
}: {
  route: Route;
  selection: ReportRangeSelection;
  compare: boolean;
  showCompare?: boolean;
  defaultRange?: ReportRange;
}) {
  const incomplete = selection.range === 'CUSTOM' && (!selection.from || !selection.to);
  const [open, expand] = useState(false);
  const visible = open || incomplete;
  const choose = (range: ReportRange) => {
    expand(false);
    setQueries(route, [
      ['range', range],
      ['from', null],
      ['to', null],
    ]);
  };
  const selected = other.find((x) => selection.range === x);
  const custom = selection.range === 'CUSTOM' && !incomplete;
  return (
    <section className="rt-tools" aria-label={t('web.report_range_and_compare')}>
      <div className="rt-bar">
        <div role="group" aria-label={t('web.report_range_label')} className="rt-presets">
          {quick.map(([k, label]) => (
            <button
              type="button"
              key={k}
              title={t(REPORT_RANGE_LABELS[k])}
              aria-pressed={selection.range === k}
              onClick={() => choose(k)}
            >
              {label}
            </button>
          ))}
          <label className="rt-other" data-chosen={!!selected}>
            <span>{selected ? t(REPORT_RANGE_LABELS[selected]) : t('web.word_more')}</span>
            <Icon name="chevron" size={12} />
            <select
              value={selected || ''}
              aria-label={t('web.report_range_other')}
              onChange={(e) => choose(e.target.value as ReportRange)}
            >
              <option disabled value="">
                {t('web.report_range_other')}
              </option>
              {other.map((k) => (
                <option key={k} value={k}>
                  {t(REPORT_RANGE_LABELS[k])}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="button"
          className="rt-cal"
          aria-expanded={visible}
          data-chosen={custom}
          onClick={() => expand(!visible)}
        >
          <Icon name="calendar" size={15} />
          {custom ? (
            <bdi dir="ltr">
              {selection.from!.replaceAll('-', '/')} – {selection.to!.replaceAll('-', '/')}
            </bdi>
          ) : (
            t('web.report_period_custom')
          )}
        </button>
        {showCompare && (
          <button
            type="button"
            className="rt-compare"
            role="switch"
            aria-checked={compare}
            onClick={() => setQueries(route, [['compare', compare ? '0' : null]])}
          >
            <span aria-hidden="true" />
            {t('web.report_period_compare')}
          </button>
        )}
      </div>
      {visible && (
        <PeriodDates
          key={selection.from + '|' + selection.to}
          route={route}
          selection={selection}
          dismiss={() => {
            if (incomplete) choose(defaultRange);
            expand(false);
          }}
        />
      )}
    </section>
  );
}

export function ReportRefresh({ tab, disabled = false }: { tab: string; disabled?: boolean }) {
  const client = useQueryClient();
  const [state, set] = useState('idle');
  const queryKey = [tab === 'growth' || tab === 'costs' ? tab : 'reports'];
  const fetching = useIsFetching({ queryKey }) > 0;
  const busy = state === 'busy' || fetching;
  useEffect(() => {
    if (state !== 'done' && state !== 'error') return;
    const timer = window.setTimeout(() => set('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);
  const refresh = async () => {
    set('busy');
    try {
      // A paused or disabled read can resolve without receiving any data.
      const active = client.getQueryCache().findAll({ queryKey, type: 'active' });
      const counts = new Map(
        active.filter((q) => !finalAnswer(q.state.error)).map((q) => [q, q.state.dataUpdateCount]),
      );
      await client.refetchQueries(
        { queryKey, type: 'active', predicate: (q) => counts.has(q) },
        { throwOnError: true, cancelRefetch: false },
      );
      const fresh =
        active.length > 0 &&
        active.every(
          (q) =>
            q.isActive() &&
            q.state.status === 'success' &&
            q.state.dataUpdateCount > (counts.get(q) ?? Infinity),
        );
      set(fresh ? 'done' : 'error');
    } catch {
      set('error');
    }
  };
  return (
    <button
      type="button"
      className="btn sm rt-refresh"
      aria-live="polite"
      onClick={() => void refresh()}
      disabled={disabled || busy}
    >
      <Icon name={!busy && state === 'done' ? 'check' : 'refresh'} size={15} />
      {busy
        ? t('web.report_refreshing')
        : state === 'done'
          ? t('web.report_refreshed')
          : state === 'error'
            ? t('web.word_retry')
            : t('web.report_refresh')}
    </button>
  );
}
