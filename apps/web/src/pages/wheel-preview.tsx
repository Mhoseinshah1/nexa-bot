import { titleText } from '../digits';
import { t } from '../i18n/web.fa';
import { useEffect, useRef, useState } from 'react';
import {
  LUCKY_WHEEL_CHANCE_TOTAL,
  type LuckyWheelConfig,
  type LuckyWheelPrize,
} from '@nexa/contracts';
import { Badge } from '../ui/kit';
import { Icon } from '../ui/icons';
import { formatDecimalText, formatNumber } from '../format';

/** The wedge and marker colours are `.gr-tone-N` in growth.css, from the wheel tokens. */
const TONES = 8;
const share = (bps: number) => formatDecimalText((bps / 100).toFixed(2));

function xy(d: number, r: number): [number, number] {
  const rad = (d * Math.PI) / 180;
  return [120 + r * Math.sin(rad), 120 - r * Math.cos(rad)];
}
/**
 * How the wheel LOOKS when it turns, for the draft in hand. It is an animation and nothing else:
 * the wedge it stops on is picked in this browser, no request is sent, no quota, budget or prize
 * moves, and the real draw is the server's. Trying the published wheel is `LuckyWheelTry`.
 */
export function WheelPreview({
  rows,
  config,
}: {
  rows: readonly LuckyWheelPrize[];
  config: LuckyWheelConfig;
}) {
  const [rotation, rotate] = useState(0);
  const [busy, spinning] = useState(false);
  const [winner, select] = useState(-1);
  const timer = useRef<number | undefined>(undefined);
  const rotor = useRef<SVGGElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const total = rows.reduce((s, p) => s + p.chanceBps, 0);
  const valid = total === LUCKY_WHEEL_CHANCE_TOTAL && rows.every((p) => p.chanceBps > 0);
  let pointer = 0;
  const slices = rows.map((p, i) => {
    const start = pointer,
      span = (360 * p.chanceBps) / (total || 1);
    pointer += span;
    const mid = start + span / 2;
    const [x, y] = xy(mid, 72);
    const shape =
      'M120 120L' +
      xy(start, 106).join(' ') +
      'A106 106 0 ' +
      Number(span > 180) +
      ' 1 ' +
      xy(pointer, 106).join(' ') +
      'Z';
    return { p, shape, mid, span, x, y, until: pointer, index: i };
  });
  function spin() {
    if (!valid || busy) return;
    const n = Math.random() * 360;
    const selected = slices.find((a) => n < a.until) ?? slices[slices.length - 1];
    if (!selected) return;
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : config.animationMs;
    spinning(true);
    select(-1);
    const next = Math.ceil(rotation / 360) * 360 + 3 * 360 - selected.mid;
    rotate(next);
    // The Web Animations API, not an inline style: the page's CSP allows no `style` attribute.
    if (duration > 0 && typeof rotor.current?.animate === 'function')
      rotor.current.animate(
        [{ transform: `rotate(${rotation}deg)` }, { transform: `rotate(${next}deg)` }],
        { duration, easing: 'cubic-bezier(.15,.55,.1,1)' },
      );
    timer.current = window.setTimeout(() => {
      select(selected.index);
      spinning(false);
    }, duration);
  }
  return (
    <section className="card gr-wheel" aria-label={t('web.wheel_preview_label')}>
      <div className="gr-wheel-wrap">
        <div className="gr-dial" dir="ltr">
          <svg viewBox="0 0 240 240" aria-hidden="true">
            <g ref={rotor} className="gr-rotor" transform={`rotate(${rotation})`}>
              <circle cx="120" cy="120" r="118" fill="var(--glass-hi)" stroke="var(--line-2)" />
              <circle
                cx="120"
                cy="120"
                r="112"
                fill="none"
                stroke="var(--fg-2)"
                strokeWidth="1.5"
                strokeDasharray="1 9.05"
                strokeLinecap="round"
                opacity=".58"
              />
              {slices.map(
                ({ p, shape, span, x, y, index: i }) =>
                  span > 0 && (
                    <g
                      key={p.id}
                      className={`gr-tone-${i % TONES}`}
                      stroke="var(--glass-hi)"
                      strokeWidth="1.4"
                    >
                      {span >= 359.999 ? <circle cx="120" cy="120" r="106" /> : <path d={shape} />}
                      {span >= 13 && (
                        <text
                          x={x}
                          y={y + 5.4}
                          className="gr-ink"
                          stroke="none"
                          fontWeight="700"
                          fontSize="16"
                          textAnchor="middle"
                        >
                          {formatNumber(i + 1)}
                        </text>
                      )}
                    </g>
                  ),
              )}
              <circle cx="120" cy="120" r="26" fill="var(--glass-hi)" stroke="var(--line-2)" />
            </g>
          </svg>
          <span aria-hidden="true" className="gr-pin"></span>
          <span aria-hidden="true" className="gr-hub">
            N
          </span>
        </div>
        <div className="gr-legend">
          <div>
            <h3>{t('web.wheel_preview_chances')}</h3>
            <span className="muted small">
              {t('web.wheel_preview_sum')} {share(total)}
              {t('web.percent_sign')}
            </span>
          </div>
          {rows.length === 0 && <p className="muted small">{t('web.wheel_preview_no_prizes')}</p>}
          {slices.map(({ p, index: i }) => (
            <div key={p.id} className={winner === i ? 'gr-win' : ''}>
              <span className={`gr-marker gr-tone-${i % TONES}`}>{formatNumber(i + 1)}</span>
              <span>{titleText(p.title)}</span>
              <b>
                {share(p.chanceBps)}
                {t('web.percent_sign')}
              </b>
            </div>
          ))}
        </div>
        <div className="gr-spin">
          <Badge tone={config.enabled ? 'ok' : 'neutral'}>
            {!config.enabled
              ? t('web.wheel_preview_off')
              : config.audience === 'ALL'
                ? t('web.wheel_preview_on_all')
                : t('web.wheel_preview_on_admins')}
          </Badge>
          <h3>{t('web.wheel_preview_title')}</h3>
          <p aria-live="polite">
            {!valid
              ? t('web.wheel_preview_invalid')
              : busy
                ? t('web.wheel_preview_turning')
                : winner >= 0
                  ? `${t('web.wheel_preview_stopped_on')} ` +
                    titleText(slices[winner]?.p.title ?? '')
                  : t('web.wheel_preview_note')}
          </p>
          <button className="btn primary" type="button" disabled={!valid || busy} onClick={spin}>
            <Icon name="refresh" size={16} />
            {t('web.wheel_preview_turn')}
          </button>
        </div>
      </div>
    </section>
  );
}
