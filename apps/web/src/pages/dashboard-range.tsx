import { digitShapes, persianDigits } from '../digits';
import { useState, type FormEvent } from 'react';
import { REPORT_CUSTOM_RANGE_MAX_DAYS, type DashboardSummaryResponse } from '@nexa/contracts';
import { t } from '../i18n/web.fa';
import { Modal } from '../ui/kit';
import { Icon } from '../ui/icons';
import {
  JALALI_WEEKDAY_KEYS,
  JALALI_MONTH_KEYS,
  latinDigits,
  jalaliToDayNumber,
  jalaliMonthLength,
  weekdayOf,
  gregorianToDayNumber,
  parseIsoDay,
} from '../ui/jalali';
import { type Route, setQueries } from '../router';
import { formatNumber } from '../format';

function normal(raw: string) {
  const value = latinDigits(raw.trim()).replace(/[./]/g, '-');
  return /^\d{4}-\d{1,2}-\d{1,2}$/.test(value)
    ? value
        .split('-')
        .map((x) => x.padStart(2, '0'))
        .join('-')
    : '';
}
function numberOf(raw: string, solar: boolean) {
  const date = normal(raw);
  if (!date) return null;
  if (!solar) {
    const g = parseIsoDay(date);
    return g ? gregorianToDayNumber(g) : null;
  }
  const [jy, jm, jd] = date.split('-').map(Number) as [number, number, number];
  if (jy < 1000 || jy > 3177 || jm < 1 || jm > 12 || jd < 1 || jd > jalaliMonthLength(jy, jm))
    return null;
  return jalaliToDayNumber({ jy, jm, jd });
}
function monthValue(s: string) {
  return Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
}
const digit = (i: number) => String(i).padStart(2, '0');
export function DashboardRangeDialog({
  route,
  summary,
  close,
  from,
  to,
}: {
  route: Route;
  summary: DashboardSummaryResponse;
  close: () => void;
  from: string;
  to: string;
}) {
  const solar = summary.period.calendar !== 'gregorian';
  const now = summary.period.generatedAt;
  const today = new Intl.DateTimeFormat(
    solar ? 'fa-IR-u-ca-persian-nu-latn' : 'sv-SE-u-ca-gregory',
    {
      timeZone: summary.period.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    },
  )
    .format(new Date(now))
    .replaceAll('/', '-');
  const [draft, setDraft] = useState({ from: digitShapes(from), to: digitShapes(to) });
  const [active, target] = useState<'from' | 'to'>('from');
  const [view, setView] = useState(() =>
    monthValue(numberOf(from, solar) !== null ? normal(from) : today),
  );
  const [error, warn] = useState('');
  const year = Math.floor(view / 12);
  const month = (view % 12) + 1;
  const start = numberOf(draft.from, solar);
  const end = numberOf(draft.to, solar);
  const first = year + '-' + digit(month) + '-';
  const firstDay = numberOf(first + '01', solar)!;
  const length = solar
    ? jalaliMonthLength(year, month)
    : new Date(Date.UTC(year, month, 0)).getUTCDate();
  const title = persianDigits(
    solar ? `${t(JALALI_MONTH_KEYS[month - 1]!)} ${year}` : `${year} / ${digit(month)}`,
  );
  function type(which: 'from' | 'to', raw: string) {
    setDraft({ ...draft, [which]: raw });
    warn('');
    if (numberOf(raw, solar) !== null) setView(monthValue(normal(raw)));
  }
  function pick(value: string) {
    warn('');
    if (active === 'from' || start === null) {
      setDraft({ from: digitShapes(value), to: '' });
      target('to');
    } else {
      const a = normal(draft.from);
      const [low, high] = value < a ? [value, a] : [a, value];
      setDraft({ from: digitShapes(low), to: digitShapes(high) });
      target('from');
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (start === null || end === null) {
      warn(t('web.db_invalid'));
      return;
    }
    if (end < start) {
      warn(t('web.report_dates_reversed'));
      return;
    }
    if (end - start + 1 > REPORT_CUSTOM_RANGE_MAX_DAYS) {
      warn(t('web.db_range_limit').replace('{n}', formatNumber(REPORT_CUSTOM_RANGE_MAX_DAYS)));
      return;
    }
    setQueries(route, [
      ['range', 'CUSTOM'],
      ['from', normal(draft.from)],
      ['to', normal(draft.to)],
    ]);
    close();
  }
  return (
    <Modal open onClose={close} title={t('web.db_pick')}>
      <form className="db-calendar" onSubmit={submit}>
        <div className="db-bounds">
          {(['from', 'to'] as const).map((which) => (
            <label key={which} data-active={which === active}>
              <span>{t(which === 'from' ? 'web.db_start' : 'web.db_end')}</span>
              <input
                autoComplete="off"
                dir="ltr"
                value={draft[which]}
                placeholder={t('web.db_place')}
                maxLength={14}
                onFocus={() => {
                  target(which);
                  if (numberOf(draft[which], solar) !== null)
                    setView(monthValue(normal(draft[which])));
                }}
                onChange={(event) => type(which, event.target.value)}
                // Redrawn only on the way out: a value rewritten under the caret moves it.
                onBlur={() => setDraft((now) => ({ ...now, [which]: digitShapes(now[which]) }))}
              />
            </label>
          ))}
        </div>
        <div className="db-month">
          <button
            className="btn sm"
            type="button"
            aria-label={t('web.date_prev_month')}
            disabled={view <= 12000}
            onClick={() => setView(view - 1)}
          >
            <Icon name="chevronLeft" size={15} />
          </button>
          <strong aria-live="polite">{title}</strong>
          <button
            className="btn sm"
            type="button"
            aria-label={t('web.date_next_month')}
            disabled={view >= (solar ? 3177 : 9999) * 12 + 11}
            onClick={() => setView(view + 1)}
          >
            <Icon name="chevronLeft" size={15} />
          </button>
        </div>
        <div className="db-days">
          {JALALI_WEEKDAY_KEYS.map((k) => (
            <small key={k}>{t(k)}</small>
          ))}
          {Array.from({ length: weekdayOf(firstDay) }, (_, i) => (
            <span key={'pad' + i} />
          ))}
          {Array.from({ length }, (_, i) => {
            const date = first + digit(i + 1),
              n = firstDay + i;
            return (
              <button
                type="button"
                key={date}
                aria-label={persianDigits(date)}
                aria-pressed={start === n || end === n}
                aria-current={date === today ? 'date' : undefined}
                data-in={start !== null && end !== null && start < n && end > n}
                onClick={() => pick(date)}
              >
                {formatNumber(i + 1)}
              </button>
            );
          })}
        </div>
        <div className="db-span">
          <span aria-live="polite">
            {start !== null && end !== null && end >= start
              ? formatNumber(end - start + 1) + ' ' + t('web.db_selected_days')
              : t(start === null ? 'web.db_pick_start' : 'web.db_pick_end')}
          </span>
          <button type="button" className="btn ghost sm" onClick={() => setView(monthValue(today))}>
            {t('web.db_today')}
          </button>
        </div>
        {error && (
          <div className="danger small" role="alert">
            {error}
          </div>
        )}
        <div className="db-date-actions">
          <button type="submit" className="btn primary">
            {t('web.db_custom_apply')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {t('web.db_custom_cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
