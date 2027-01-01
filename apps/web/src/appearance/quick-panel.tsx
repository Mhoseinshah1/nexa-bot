import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/web.fa';
import { navigate } from '../router';
import { Icon } from '../ui/icons';
import { MenuLayoutChoice, ModeOptions, UndoNotice, paletteApplied, paletteName } from './controls';
import { PRESETS, type PaletteId } from './palettes';
import { useAppearance } from './store';
import { applyWithUndo } from './undo';

export const THEMES_PATH = '/admin-themes';

const CHOICES: readonly PaletteId[] = [...PRESETS.map((one) => one.id), 'custom'];

/** The topbar's palette button and its panel. A region, not a dialog: the page stays usable. */
export function AppearanceQuick({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const { palette } = useAppearance();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const onPage = path === THEMES_PATH;

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || box.current?.contains(event.target) !== true)
        setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div className="ap-quick" ref={box}>
      <button
        type="button"
        ref={trigger}
        className="btn ghost icon ap-go"
        aria-label={t('web.nav_admin_themes')}
        title={t('web.ap_quick')}
        aria-expanded={open}
        aria-controls={open ? 'ap-fast' : undefined}
        aria-current={onPage ? 'page' : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="palette" />
      </button>
      {open && (
        <div className="ap-fast" id="ap-fast" role="region" aria-label={t('web.ap_quick')}>
          <div className="ap-quick-hero">
            <strong>{t('web.ap_quick_theme').replace('{name}', paletteName(palette))}</strong>
            <button type="button" aria-label={t('web.close')} onClick={close}>
              <Icon name="x" size={17} />
            </button>
          </div>
          <div className="ap-pickrow">
            {CHOICES.map((id) => (
              <button
                key={id}
                type="button"
                data-tone={id}
                aria-label={paletteName(id)}
                title={paletteName(id)}
                aria-pressed={palette === id}
                onClick={(event) => {
                  if (palette !== id)
                    applyWithUndo({ palette: id }, paletteApplied(id), event.currentTarget);
                }}
              >
                {palette === id && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>
          <ModeOptions />
          <MenuLayoutChoice compact />
          <button
            type="button"
            className="ap-manage"
            onClick={() => {
              if (onPage) close();
              else navigate(THEMES_PATH);
            }}
          >
            <Icon name="sliders" size={17} />
            {t('web.ap_manage')}
          </button>
          <UndoNotice place="panel" />
        </div>
      )}
    </div>
  );
}
