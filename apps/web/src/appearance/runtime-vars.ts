/**
 * Continuous values the stylesheet reads as custom properties: the chosen accent, a slider's
 * fill, where the menu's flyout sits.
 *
 * The document policy is `style-src 'self'`, so no element carries a `style` attribute. A
 * CONSTRUCTED stylesheet is not inline style and needs no exception in that policy: its text
 * comes only from the callers below, each of which writes a number or a checked `#RRGGBB`.
 * A browser without constructed sheets keeps the static defaults in `styles/palettes.css`.
 */
const layers = new Map<string, Readonly<Record<string, string>>>();
let applied: string | undefined;
let sheet: CSSStyleSheet | null = null;

const NAME = /^--[a-z-]+$/u;
const VALUE = /^(?:#[0-9a-f]{6}|-?\d+(?:\.\d+)?(?:%|px)?)$/iu;

function target(): CSSStyleSheet | null {
  if (sheet !== null) return sheet;
  try {
    const made = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, made];
    sheet = made;
  } catch {
    return null;
  }
  return sheet;
}

export function runtimeCss(all: Iterable<Readonly<Record<string, string>>>): string {
  const lines: string[] = [];
  for (const one of all) {
    for (const [name, value] of Object.entries(one)) {
      // Refused rather than escaped: nothing legitimate looks like anything else.
      if (NAME.test(name) && VALUE.test(value)) lines.push(`${name}:${value}`);
    }
  }
  return `:root[data-theme]{${lines.join(';')}}`;
}

export function setRuntimeVars(layer: string, values: Readonly<Record<string, string>>): void {
  layers.set(layer, values);
  try {
    const css = runtimeCss(layers.values());
    if (css === applied) return;
    const destination = target();
    if (destination === null) return;
    destination.replaceSync(css);
    applied = css;
  } catch {
    // The static defaults stand: a decoration that cannot be drawn is not a failure.
  }
}

export function clearRuntimeVars(layer: string): void {
  if (layers.has(layer)) setRuntimeVars(layer, {});
}
