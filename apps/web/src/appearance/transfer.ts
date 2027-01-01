import { THEME_CHOICES, type ThemeChoice } from '../theme';
import type { Appearance } from './store';
import { isPaletteId } from './palettes';

/**
 * A look as a short code, to carry it to another device by hand.
 *
 * The code is the visual settings and nothing else: not the administrator, the shop, the
 * session, or the colours used before. Reading one is strict — the whole code matches or none
 * of it is applied — because it is text somebody pasted.
 *
 * `NEXA9-<palette>-<custom>-<intensity>-<artwork>-<mode>-<menu>`: the approved reference's
 * format, so a code made there is read here.
 */
export type TransferredLook = Omit<Appearance, 'recent' | 'performance'>;

export function appearanceCode(look: TransferredLook): string {
  return [
    'NEXA9',
    look.palette,
    look.custom.slice(1).toUpperCase(),
    String(look.strength),
    look.artwork ? '1' : '0',
    look.mode,
    look.menu === 'tasks' ? '1' : '0',
  ].join('-');
}

const CODE = /^NEXA9-([a-z]+)-([0-9a-f]{6})-(\d{1,3})-([01])-([a-z]+)-([01])$/iu;

export function readAppearanceCode(text: string): TransferredLook | null {
  const match = CODE.exec(text.trim());
  if (match === null) return null;
  const [, id = '', hex = '', level = '', artwork, theme = '', menu] = match;
  const palette = id.toLowerCase();
  const mode = theme.toLowerCase();
  const strength = Number(level);
  if (!isPaletteId(palette)) return null;
  if (!(THEME_CHOICES as readonly string[]).includes(mode)) return null;
  // The slider's own steps: anything else was not written by this page.
  if (strength > 100 || strength % 5 !== 0) return null;
  return {
    palette,
    custom: `#${hex.toUpperCase()}`,
    strength,
    artwork: artwork === '1',
    mode: mode as ThemeChoice,
    menu: menu === '1' ? 'tasks' : 'classic',
  };
}
