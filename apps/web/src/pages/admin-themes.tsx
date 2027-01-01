import { useEffect, useId, useRef, useState } from 'react';
import {
  Intensity,
  MenuLayoutChoice,
  ModeOptions,
  THEME_MODES,
  paletteApplied,
  paletteName,
} from '../appearance/controls';
import { PRESETS, isHexColour, pigment, readableShade, type Preset } from '../appearance/palettes';
import { clearRuntimeVars, setRuntimeVars } from '../appearance/runtime-vars';
import {
  DEFAULT_APPEARANCE,
  PERFORMANCE_MODES,
  useAppearance,
  type PerformanceMode,
} from '../appearance/store';
import { appearanceCode, readAppearanceCode } from '../appearance/transfer';
import { applyWithUndo } from '../appearance/undo';
import { formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { navigate } from '../router';
import { Icon } from '../ui/icons';
import { Badge, PageHead } from '../ui/kit';
import { Modal } from '../ui/overlays';

const performanceCopy = {
  auto: { label: 'web.ap_perf_auto', hint: 'web.ap_perf_auto_hint' },
  full: { label: 'web.ap_perf_full', hint: 'web.ap_perf_full_hint' },
  light: { label: 'web.ap_perf_light', hint: 'web.ap_perf_light_hint' },
  max: { label: 'web.ap_perf_max', hint: 'web.ap_perf_max_hint' },
} satisfies Record<PerformanceMode, { label: WebKey; hint: WebKey }>;

/**
 * «ظاهر و قالب‌ها» (R11): the look of the Web Admin on this device, for this administrator.
 *
 * No permission: it changes nothing but how the person's own console is drawn, and nothing here
 * is sent to the server. The undo row is the shell's (`app.tsx`), above the scrolling page.
 */
export function AdminThemesPage() {
  const look = useAppearance();
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const customButton = useRef<HTMLButtonElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const modeTitle = useId();
  const galleryTitle = useId();
  const gallery = useId();
  const artworkId = useId();
  return (
    <div className="ap-studio">
      <PageHead
        title={t('web.nav_admin_themes')}
        actions={
          <div className="ap-actions">
            <button
              type="button"
              ref={moveButton}
              className="btn ap-transfer"
              aria-haspopup="dialog"
              onClick={() => setMoving(true)}
            >
              <Icon name="devices" size={16} />
              {t('web.ap_transfer')}
            </button>
            <button
              type="button"
              className="btn ap-reset"
              onClick={(event) =>
                applyWithUndo(
                  { ...DEFAULT_APPEARANCE, recent: look.recent },
                  t('web.ap_done_reset'),
                  event.currentTarget,
                )
              }
            >
              <Icon name="undo" size={16} />
              <span>{t('web.ap_reset')}</span>
            </button>
            <button type="button" className="btn primary ap-open" onClick={() => navigate('/')}>
              <Icon name="grid" size={16} />
              {t('web.ap_open')}
            </button>
          </div>
        }
      />
      <MenuLayoutChoice />
      <div className="ap-columns">
        <section className="ap-pane ap-library" aria-labelledby={galleryTitle}>
          <div className="ap-row">
            <h2 id={galleryTitle}>
              <Icon name="palette" size={20} />
              {t('web.ap_library')}
            </h2>
            <div
              className="ap-saved"
              title={t(look.saved ? 'web.ap_saved_hint' : 'web.ap_not_saved_hint')}
            >
              <Icon name={look.saved ? 'cloudCheck' : 'alert'} size={18} />
              {t(look.saved ? 'web.ap_saved' : 'web.ap_not_saved')}
            </div>
          </div>
          <div className="ap-gallery" role="radiogroup" aria-labelledby={galleryTitle}>
            {PRESETS.map((preset) => (
              <PaletteTile
                key={preset.id}
                preset={preset}
                name={gallery}
                chosen={look.palette === preset.id}
              />
            ))}
          </div>
          <button
            type="button"
            ref={customButton}
            className={`ap-custom${look.palette === 'custom' ? ' chosen' : ''}`}
            aria-haspopup="dialog"
            onClick={() => setEditing(true)}
          >
            <span className="ap-spectrum" aria-hidden="true" />
            <strong>{t('web.ap_custom')}</strong>
            {look.palette === 'custom' && (
              <span className="ap-mini-check" aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
            )}
            <bdi dir="ltr">{look.custom}</bdi>
            <Icon name="edit" size={17} />
          </button>
        </section>

        <div className="ap-aside">
          <Preview />
          <section className="ap-pane ap-mode">
            <div className="ap-row">
              <h2 id={modeTitle}>
                <Icon name="contrast" size={19} />
                {t('web.ap_mode_label')}
              </h2>
              <ModeOptions labelledBy={modeTitle} />
            </div>
            <Intensity />
            <div className="ap-row ap-switchrow">
              <label htmlFor={artworkId}>
                <Icon name="photo" size={18} />
                {t('web.ap_artwork')}
              </label>
              <button
                id={artworkId}
                type="button"
                role="switch"
                className="ap-switch"
                aria-checked={look.artwork}
                aria-label={t('web.ap_artwork')}
                onClick={(event) =>
                  applyWithUndo(
                    { artwork: !look.artwork },
                    t(look.artwork ? 'web.ap_done_artwork_off' : 'web.ap_done_artwork_on'),
                    event.currentTarget,
                  )
                }
              >
                <i />
              </button>
            </div>
          </section>
          <fieldset className="ap-pane ap-performance">
            <legend>{t('web.ap_performance')}</legend>
            <div className="ap-performance-options">
              {PERFORMANCE_MODES.map((mode) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="performance"
                    value={mode}
                    checked={look.performance === mode}
                    onChange={(event) =>
                      applyWithUndo(
                        { performance: mode },
                        t(performanceCopy[mode].label),
                        event.currentTarget,
                      )
                    }
                  />
                  {t(performanceCopy[mode].label)}
                </label>
              ))}
            </div>
            <p className="small muted">{t(performanceCopy[look.performance].hint)}</p>
          </fieldset>
        </div>
      </div>
      {moving && <Transfer control={moveButton.current} close={() => setMoving(false)} />}
      {editing && <CustomColour control={customButton.current} close={() => setEditing(false)} />}
    </div>
  );
}

function PaletteTile({ preset, name, chosen }: { preset: Preset; name: string; chosen: boolean }) {
  return (
    <label className={`ap-tile${chosen ? ' chosen' : ''}`}>
      <input
        type="radio"
        name={name}
        checked={chosen}
        aria-label={t(preset.label)}
        onChange={(event) =>
          applyWithUndo({ palette: preset.id }, paletteApplied(preset.id), event.currentTarget)
        }
      />
      <span className="ap-art" data-tone={preset.id} aria-hidden="true">
        <i />
        <i />
      </span>
      <span className="ap-caption">
        <span>{t(preset.label)}</span>
        <span className="ap-chips" aria-hidden="true">
          <svg viewBox="0 0 63 20">
            {preset.chips.map((chip, at) => (
              <circle key={chip} cx={10 + at * 14.3} cy={10} r={9} fill={chip} />
            ))}
          </svg>
        </span>
      </span>
      {chosen && (
        <span className="ap-check" aria-hidden="true">
          <Icon name="check" size={16} />
        </span>
      )}
    </label>
  );
}

/* ---------------------------------------------------------------- preview --- */

/** The chosen look on a neutral sample: no customer, no figure, nothing that reads as data. */
function Sample({ variant }: { variant?: 'day' | 'night' }) {
  const { palette } = useAppearance();
  const curve = 'M4 92C40 88 52 62 92 66S150 84 188 56S262 60 300 34S372 26 396 14';
  return (
    <div className={`ap-composition ${variant ?? 'normal'}`}>
      <div className="ap-cover">
        <div className="ap-curtain" key={palette} />
        {variant === undefined && <div className="ap-covertag">{paletteName(palette)}</div>}
      </div>
      <div className="ap-sample">
        <div className="ap-row ap-summary">
          <b>
            <Icon name="layers" size={17} />
            {t('web.ap_sample_surface')}
          </b>
          <small>{t('web.ap_sample_note')}</small>
        </div>
        <p className="ap-sample-line">{t('web.ap_sample_line')}</p>
        <div className="ap-graph" aria-hidden="true">
          <svg viewBox="0 0 400 126" preserveAspectRatio="none">
            {[25, 69, 111].map((y) => (
              <path key={y} className="rule" d={`M0 ${y}H400`} />
            ))}
            <path className="fill" d={`${curve}V126H4Z`} />
            <path className="line" d={curve} vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
        <div className="ap-row ap-sample-actions">
          <span className="ap-sample-button">{t('web.ap_sample_button')}</span>
          <span className="ap-link">{t('web.ap_sample_link')}</span>
        </div>
      </div>
      <div className="ap-orders">
        <Badge tone="ok" dot>
          {t('web.ap_sample_ok')}
        </Badge>
        <Badge tone="warn" dot>
          {t('web.ap_sample_warn')}
        </Badge>
        <Badge tone="danger" dot>
          {t('web.ap_sample_danger')}
        </Badge>
      </div>
    </div>
  );
}

function Preview() {
  const [comparing, setComparing] = useState(false);
  const [split, setSplit] = useState(50);
  useEffect(() => setRuntimeVars('split', { '--ap-split': `${split}%` }), [split]);
  useEffect(() => () => clearRuntimeVars('split'), []);
  return (
    <section className="ap-preview ap-pane">
      <div className="ap-row ap-comparehead">
        <h2>
          <Icon name="eye" size={19} />
          {t('web.ap_preview')}
        </h2>
        <button
          type="button"
          className="ap-comparebtn"
          aria-pressed={comparing}
          onClick={() => {
            setSplit(50);
            setComparing(!comparing);
          }}
        >
          <Icon name={comparing ? 'x' : 'split'} size={16} />
          {t(comparing ? 'web.ap_compare_end' : 'web.ap_compare')}
        </button>
      </div>
      <div className={`ap-stage${comparing ? ' is-split' : ''}`}>
        {comparing ? (
          <>
            <div className="ap-comp-frames" inert aria-hidden="true">
              <Sample variant="day" />
              <Sample variant="night" />
            </div>
            <div className="ap-grabber" aria-hidden="true">
              <i>
                <Icon name="slide" size={20} />
              </i>
            </div>
            <input
              type="range"
              className="ap-split"
              min={0}
              max={100}
              dir="ltr"
              value={split}
              aria-label={t('web.ap_compare_label')}
              aria-valuetext={t('web.ap_compare_value').replace('{n}', formatNumber(split))}
              onChange={(event) => setSplit(Number(event.currentTarget.value))}
            />
          </>
        ) : (
          <Sample />
        )}
      </div>
    </section>
  );
}

/* ----------------------------------------------------------- custom colour --- */

const SUGGESTED = ['#057F8A', '#2E75CB', '#6343C9', '#AD3183', '#DF5F3D', '#AB720A', '#467732'];
const EXAMPLE = '#3366CC';

function CustomColour({ control, close }: { control: HTMLElement | null; close: () => void }) {
  const look = useAppearance();
  const [typed, setTyped] = useState(look.custom);
  const hex = `#${typed.replace(/^#/u, '').toUpperCase()}`;
  const valid = isHexColour(hex);
  const shown = valid ? hex : look.custom;
  const errorId = useId();
  useEffect(
    () =>
      setRuntimeVars('custom', {
        '--ap-try': shown,
        '--ap-try-day': pigment(readableShade(shown, false), false, look.strength),
        '--ap-try-night': pigment(readableShade(shown, true), true, look.strength),
      }),
    [shown, look.strength],
  );
  useEffect(() => () => clearRuntimeVars('custom'), []);
  const swatches = [...new Set([...look.recent.map((one) => one.toUpperCase()), ...SUGGESTED])];
  return (
    <Modal open onClose={close} title={t('web.ap_custom')}>
      <form
        className="ap-dialog"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          applyWithUndo({ palette: 'custom', custom: hex }, paletteApplied('custom'), control);
          close();
        }}
      >
        <p>{t('web.ap_custom_hint')}</p>
        <div className="ap-edit">
          <label className="ap-native">
            <input
              type="color"
              value={shown.toLowerCase()}
              aria-label={t('web.ap_custom_spectrum')}
              onChange={(event) => setTyped(event.currentTarget.value.toUpperCase())}
            />
            <Icon name="pipette" size={20} />
          </label>
          <input
            type="text"
            className="input"
            dir="ltr"
            value={typed}
            placeholder={EXAMPLE}
            autoComplete="off"
            spellCheck={false}
            maxLength={7}
            aria-label={t('web.ap_custom_code')}
            aria-invalid={!valid}
            aria-describedby={valid ? undefined : errorId}
            onChange={(event) => setTyped(event.currentTarget.value.trim())}
          />
        </div>
        <div className="ap-hues">
          {swatches.slice(0, 7).map((one) => (
            <button
              key={one}
              type="button"
              title={one}
              aria-label={t('web.ap_custom_pick').replace('{hex}', one)}
              aria-pressed={one === hex}
              onClick={() => setTyped(one)}
            >
              <svg viewBox="0 0 26 26" width={26} height={26} aria-hidden="true">
                <circle cx={13} cy={13} r={12.5} fill={one} />
              </svg>
            </button>
          ))}
        </div>
        {valid ? (
          <div className="ap-contrast">
            <div className="ap-day">
              <span>{t('web.ap_sample_button')}</span>
              <small>{t('web.ap_custom_light')}</small>
            </div>
            <div className="ap-night">
              <span>{t('web.ap_sample_button')}</span>
              <small>{t('web.ap_custom_dark')}</small>
            </div>
          </div>
        ) : (
          <div className="ap-error" role="alert" id={errorId}>
            {t('web.ap_custom_invalid')} <bdi dir="ltr">{EXAMPLE}</bdi>
          </div>
        )}
        <p>{t('web.ap_custom_contrast')}</p>
        <div className="ap-actions">
          <button type="submit" className="btn primary" disabled={!valid}>
            {t('web.ap_custom_apply')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {t('web.ap_cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* --------------------------------------------------------------- transfer --- */

function Transfer({ control, close }: { control: HTMLElement | null; close: () => void }) {
  const look = useAppearance();
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const own = useRef<HTMLInputElement>(null);
  const code = appearanceCode(look);
  const next = readAppearanceCode(typed);
  const ownId = useId();
  const otherId = useId();
  const errorId = useId();
  const refused = typed.trim() !== '' && next === null;
  const copy = async () => {
    own.current?.select();
    try {
      await navigator.clipboard.writeText(code);
      setNote(t('web.ap_transfer_copied'));
    } catch {
      setNote(t('web.ap_transfer_select'));
    }
  };
  return (
    <Modal open onClose={close} title={t('web.ap_transfer_title')}>
      <form
        className="ap-dialog ap-transfer-dialog"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (next === null) return;
          applyWithUndo(next, t('web.ap_done_transfer'), control);
          close();
        }}
      >
        <p>{t('web.ap_transfer_hint')}</p>
        <label htmlFor={ownId}>{t('web.ap_transfer_current')}</label>
        <input
          id={ownId}
          ref={own}
          className="input"
          dir="ltr"
          readOnly
          value={code}
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
        <div className="ap-row">
          <button type="button" className="btn sm" onClick={() => void copy()}>
            <Icon name="copy" size={15} />
            {t('web.ap_transfer_copy')}
          </button>
          <span role="status">{note}</span>
        </div>
        <label htmlFor={otherId}>{t('web.ap_transfer_other')}</label>
        <input
          id={otherId}
          className="input"
          dir="ltr"
          maxLength={72}
          autoComplete="off"
          spellCheck={false}
          value={typed}
          aria-invalid={refused}
          aria-describedby={refused ? errorId : undefined}
          onChange={(event) => setTyped(event.currentTarget.value)}
        />
        {refused && (
          <span role="alert" id={errorId}>
            {t('web.ap_transfer_invalid')}
          </span>
        )}
        {next !== null && (
          <p>
            {[
              paletteName(next.palette),
              t(THEME_MODES.find((one) => one.id === next.mode)?.label ?? 'web.ap_mode_system'),
              t(next.menu === 'tasks' ? 'web.ap_menu_tasks_name' : 'web.ap_menu_classic_name'),
            ].join(' · ')}
          </p>
        )}
        <div className="ap-actions">
          <button type="submit" className="btn primary" disabled={next === null}>
            {t('web.ap_transfer_apply')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {t('web.ap_cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
