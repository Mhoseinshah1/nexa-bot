import { useEffect, useId, useRef, useState } from 'react';
import { formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import type { ThemeChoice } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { PRESETS, type PaletteId } from './palettes';
import { clearRuntimeVars, setRuntimeVars } from './runtime-vars';
import { previewStrength, useAppearance, type Appearance, type MenuLayout } from './store';
import { applyWithUndo, dismissUndo, undoLast, useUndoStep } from './undo';

/** The controls the quick panel and the appearance page share, and the row that offers to undo. */

const MODES: readonly { id: ThemeChoice; icon: IconName; label: WebKey }[] = [
  { id: 'light', icon: 'sun', label: 'web.ap_mode_light' },
  { id: 'dark', icon: 'moon', label: 'web.ap_mode_dark' },
  { id: 'system', icon: 'monitor', label: 'web.ap_mode_system' },
];
export const THEME_MODES = MODES;

export function paletteName(id: PaletteId): string {
  return t(PRESETS.find((one) => one.id === id)?.label ?? 'web.ap_palette_custom');
}

export const paletteApplied = (id: PaletteId): string =>
  t('web.ap_done_palette').replace('{name}', paletteName(id));

export function ModeOptions({ labelledBy }: { labelledBy?: string }) {
  const { mode } = useAppearance();
  const name = useId();
  return (
    <div
      role="radiogroup"
      className="ap-mode-options"
      {...(labelledBy === undefined
        ? { 'aria-label': t('web.ap_mode_label') }
        : { 'aria-labelledby': labelledBy })}
    >
      {MODES.map((one) => (
        <label key={one.id} className={mode === one.id ? 'active' : ''}>
          <input
            type="radio"
            name={name}
            checked={mode === one.id}
            onChange={(event) =>
              applyWithUndo({ mode: one.id }, t('web.ap_done_mode'), event.currentTarget)
            }
          />
          <Icon name={one.icon} size={17} />
          {t(one.label)}
        </label>
      ))}
    </div>
  );
}

/** The colour's intensity. Dragging only previews it; letting go stores one change. */
export function Intensity() {
  const { strength } = useAppearance();
  const [value, setValue] = useState(strength);
  const dragging = useRef(false);
  /** Arrow keys since the slider took the focus: one change, undone in one step. */
  const keys = useRef(false);
  const latest = useRef(strength);
  const id = useId();
  useEffect(() => {
    setValue(strength);
    latest.current = strength;
  }, [strength]);
  useEffect(() => setRuntimeVars('intensity', { '--ap-progress': `${value}%` }), [value]);
  useEffect(() => () => clearRuntimeVars('intensity'), []);

  const commit = (control: HTMLElement) => {
    dragging.current = false;
    if (latest.current !== strength)
      applyWithUndo({ strength: latest.current }, t('web.ap_done_strength'), control, keys.current);
  };
  return (
    <div className="ap-row ap-intensity">
      <label htmlFor={id}>
        <Icon name="drop" size={18} />
        {t('web.ap_strength')}
      </label>
      <div className="ap-level">
        <output htmlFor={id}>{t('web.ap_percent').replace('{n}', formatNumber(value))}</output>
        <input
          id={id}
          className="ap-strength"
          type="range"
          min={0}
          max={100}
          step={5}
          dir="ltr"
          value={value}
          aria-valuetext={t('web.ap_percent').replace('{n}', formatNumber(value))}
          onPointerDown={(event) => {
            keys.current = false;
            dragging.current = true;
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerUp={(event) => commit(event.currentTarget)}
          onPointerCancel={(event) => commit(event.currentTarget)}
          onBlur={(event) => {
            commit(event.currentTarget);
            keys.current = false;
          }}
          onChange={(event) => {
            const next = Number(event.currentTarget.value);
            latest.current = next;
            setValue(next);
            previewStrength(next);
            if (dragging.current) return;
            commit(event.currentTarget);
            keys.current = true;
          }}
        />
      </div>
    </div>
  );
}

const LAYOUTS: readonly {
  id: MenuLayout;
  title: WebKey;
  name: WebKey;
  hint: WebKey;
  done: WebKey;
}[] = [
  {
    id: 'tasks',
    title: 'web.ap_menu_tasks',
    name: 'web.ap_menu_tasks_name',
    hint: 'web.ap_menu_tasks_hint',
    done: 'web.ap_done_menu_tasks',
  },
  {
    id: 'classic',
    title: 'web.ap_menu_classic',
    name: 'web.ap_menu_classic_name',
    hint: 'web.ap_menu_classic_hint',
    done: 'web.ap_done_menu_classic',
  },
];

/** Which of the two menus the sidebar draws: independent of the palette. */
export function MenuLayoutChoice({ compact = false }: { compact?: boolean }) {
  const { menu, saved } = useAppearance();
  const titleId = useId();
  const options = (
    <div className="ml-options" role="group" aria-label={t('web.ap_menu')}>
      {LAYOUTS.map((one) => (
        <button
          key={one.id}
          type="button"
          aria-label={t(one.name)}
          aria-pressed={menu === one.id}
          onClick={(event) => {
            if (menu !== one.id) applyWithUndo({ menu: one.id }, t(one.done), event.currentTarget);
          }}
        >
          {compact ? (
            t(one.title)
          ) : (
            <>
              <MenuPicture layout={one.id} />
              <span className="ml-detail">
                <span className="ml-caption">
                  <strong>{t(one.title)}</strong>
                  {one.id === 'tasks' && <span className="ml-default">{t('web.ap_default')}</span>}
                </span>
                <span className="ml-hint">{t(one.hint)}</span>
              </span>
              <span className="ml-choice" aria-hidden="true">
                {menu === one.id && <Icon name="check" size={14} />}
              </span>
            </>
          )}
        </button>
      ))}
    </div>
  );
  if (compact)
    return (
      <div className="ml-quick">
        <div>
          <strong>{t('web.ap_menu')}</strong>
          {options}
        </div>
        {!saved && (
          <span className="ml-save" role="status">
            {t('web.ap_menu_not_saved')}
          </span>
        )}
      </div>
    );
  return (
    <section className="ap-pane ml-layout" aria-labelledby={titleId}>
      <div className="ml-summary">
        <h2 id={titleId}>
          <Icon name="sidebar" size={19} />
          {t('web.ap_menu')}
        </h2>
        <span className="ml-save" role="status">
          {t(saved ? 'web.ap_menu_saved' : 'web.ap_menu_not_saved')}
        </span>
      </div>
      {options}
    </section>
  );
}

/** A small drawing of each menu: the bands and the panel beside them, or the accordion. */
function MenuPicture({ layout }: { layout: MenuLayout }) {
  const bar = (x: number, y: number, width: number, tone: 'ink' | 'accent' | 'faint') => (
    <rect key={`${x}-${y}`} x={x} y={y} width={width} height={2.7} rx={1.3} className={tone} />
  );
  return (
    <svg className="ml-mini" viewBox="0 0 124 76" width={124} height={76} aria-hidden="true">
      <rect x={1} y={1} width={122} height={74} rx={9} className="ground" />
      <rect x={5} y={5} width={71} height={11} rx={4} className="panel" />
      <rect x={5} y={20} width={71} height={29} rx={4} className="panel" />
      <rect x={5} y={53} width={33} height={18} rx={4} className="panel" />
      <rect x={42} y={53} width={34} height={18} rx={4} className="panel" />
      {bar(45, 9, 26, 'faint')}
      {bar(12, 58, 14, 'faint')}
      {bar(49, 58, 12, 'faint')}
      <path className="curve" d="M11 41L18 38L24 40L33 32L40 34L49 29L57 34L69 26" />
      <rect x={80} y={5} width={39} height={66} rx={5} className="side" />
      <rect x={106} y={10} width={8} height={8} rx={2.3} className="accent" />
      {bar(87, 12, 15, 'ink')}
      {layout === 'tasks' ? (
        <>
          <rect x={85} y={22} width={13} height={6} rx={2} className="wash" />
          <rect x={100} y={22} width={14} height={6} rx={2} className="wash" />
          <rect x={84} y={32} width={31} height={9} rx={2} className="accent" />
          {bar(93, 46, 19, 'faint')}
          {bar(90, 54, 22, 'faint')}
          {bar(96, 62, 16, 'faint')}
          <rect x={33} y={24} width={44} height={40} rx={6} className="side" />
          {bar(44, 30, 27, 'accent')}
          <rect x={38} y={37} width={34} height={7} rx={2} className="wash" />
          {bar(47, 39, 22, 'accent')}
          {bar(52, 48, 17, 'faint')}
          {bar(48, 55.5, 21, 'faint')}
        </>
      ) : (
        <>
          {bar(92, 23, 20, 'faint')}
          <rect x={84} y={29} width={31} height={9} rx={2} className="accent" />
          <rect x={111} y={41} width={1.3} height={16} rx={0.6} className="accent" />
          {bar(90, 41, 17, 'accent')}
          {bar(94, 47.5, 13, 'faint')}
          {bar(91, 54, 16, 'faint')}
          {bar(89, 62, 23, 'faint')}
        </>
      )}
    </svg>
  );
}

/** What is chosen now, in the same row the undo takes: the page never moves when one replaces it. */
function CurrentLook({ look }: { look: Appearance }) {
  const mode = MODES.find((one) => one.id === look.mode) ?? MODES[2]!;
  return (
    <div className="ap-notice ap-dock ap-status">
      <span>
        <i aria-hidden="true" />
        {t('web.ap_quick_theme').replace('{name}', paletteName(look.palette))}
      </span>
      <b>
        <Icon name={mode.icon} size={15} />
        {t(mode.label)}
      </b>
      <b>
        <Icon name="palette" size={15} />
        {t('web.ap_strength_short').replace('{n}', formatNumber(look.strength))}
      </b>
    </div>
  );
}

/**
 * The undo row. `dock` is the appearance page's constant-height row, `inline` the row other
 * pages get above their content, and `panel` the copy inside the quick panel.
 */
export function UndoNotice({ place }: { place: 'dock' | 'inline' | 'panel' }) {
  const step = useUndoStep();
  const look = useAppearance();
  if (step === null) return place === 'dock' ? <CurrentLook look={look} /> : null;
  return (
    <div className={`ap-notice ap-${place}`}>
      <span role="status">
        <Icon name="check" size={15} />
        {step.label}
      </span>
      <button type="button" className="btn sm ap-undo" onClick={undoLast}>
        <Icon name="undo" size={15} />
        {t('web.ap_undo')}
      </button>
      {place !== 'panel' && (
        <button
          type="button"
          className="btn ghost icon sm"
          aria-label={t('web.ap_undo_close')}
          onClick={() => {
            dismissUndo();
            document.querySelector<HTMLElement>('.ap-go')?.focus({ preventScroll: true });
          }}
        >
          <Icon name="x" size={15} />
        </button>
      )}
    </div>
  );
}
