import type { WebKey } from '../i18n/web.fa';

/**
 * The Web Admin's palettes and the colour arithmetic behind them (owner decision, Web Admin
 * R11). Pure: nothing here reads or writes the page.
 *
 * A palette decides the ACCENT of the chrome and nothing about meaning — ok, warn and danger
 * keep their own colours, words and icons in every palette (`styles/palettes.css`).
 */
export const PRESET_IDS = ['azure', 'jade', 'violet', 'rose', 'dune', 'graphite'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export type PaletteId = PresetId | 'custom';

export interface Preset {
  readonly id: PresetId;
  readonly label: WebKey;
  /** The accent in the light theme, and in the dark one. */
  readonly day: string;
  readonly night: string;
  /** What the gallery's four chips show. */
  readonly chips: readonly [string, string, string, string];
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'azure',
    label: 'web.ap_palette_azure',
    day: '#265BD6',
    night: '#90B7FF',
    chips: ['#123675', '#265BD6', '#74A9FF', '#D7E9FF'],
  },
  {
    id: 'jade',
    label: 'web.ap_palette_jade',
    day: '#007674',
    night: '#58D4CF',
    chips: ['#034743', '#008B76', '#56CBB1', '#CFF3E6'],
  },
  {
    id: 'violet',
    label: 'web.ap_palette_violet',
    day: '#7442C1',
    night: '#C6A7FF',
    chips: ['#402586', '#7950D3', '#B493F6', '#EDE1FF'],
  },
  {
    id: 'rose',
    label: 'web.ap_palette_rose',
    day: '#BB326E',
    night: '#FF89D8',
    chips: ['#87193F', '#CB406C', '#F68DA7', '#FFD9E2'],
  },
  {
    id: 'dune',
    label: 'web.ap_palette_dune',
    day: '#AB540F',
    night: '#FFB475',
    chips: ['#853414', '#CD6320', '#FFAE54', '#FFE5B6'],
  },
  {
    id: 'graphite',
    label: 'web.ap_palette_graphite',
    day: '#18181B',
    night: '#F4F4F5',
    chips: ['#17181B', '#495367', '#97A0AE', '#E1E5ED'],
  },
];

export function isPaletteId(value: unknown): value is PaletteId {
  return value === 'custom' || PRESETS.some((preset) => preset.id === value);
}

/** `#RRGGBB` and nothing else: the value is written into a stylesheet, so it is never looser. */
export function isHexColour(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value);
}

export function clampStrength(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

type Rgb = readonly [number, number, number];

function channels(hex: string): Rgb {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
}

function toHex(rgb: readonly number[]): string {
  return `#${rgb.map((one) => Math.round(one).toString(16).padStart(2, '0')).join('')}`;
}

export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((one) => {
    const v = one / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The nearest shade of a colour that can carry text: dark enough for white text in the light
 * theme, light enough for near-black text in the dark one. Both bounds are past 4.5:1.
 */
export function readableShade(hex: string, dark: boolean): string {
  const rgb = channels(hex);
  for (let step = 0; step <= 100; step += 1) {
    const mixed = toHex(rgb.map((v) => v + ((dark ? 255 : 0) - v) * (step / 100)));
    const light = luminance(mixed);
    if (dark ? light > 0.388 : light < 0.145) return mixed;
  }
  return dark ? '#ffffff' : '#000000';
}

/** An accent at an intensity: towards a neutral below 50, towards full saturation above it. */
export function pigment(base: string, dark: boolean, strength: number): string {
  const rgb = channels(base);
  const k = clampStrength(strength) / 50 - 1;
  const neutral = dark ? [186, 199, 222] : [48, 62, 85];
  const high = Math.max(...rgb);
  const low = Math.min(...rgb);
  const mixed = rgb.map((v, at) => {
    const target = k <= 0 ? (neutral[at] ?? v) : high > low ? ((v - low) * 255) / (high - low) : v;
    return v + (target - v) * Math.abs(k) * (k <= 0 ? 0.72 : 0.24);
  });
  return readableShade(toHex(mixed), dark);
}

export function paletteTones(id: PaletteId, custom: string): { day: string; night: string } {
  const preset = PRESETS.find((one) => one.id === id);
  if (preset !== undefined) return { day: preset.day, night: preset.night };
  return { day: readableShade(custom, false), night: readableShade(custom, true) };
}

/** Which second and third chart colours sit apart from a custom accent. */
export function hueFamily(hex: string): 'green' | 'red' | 'blue' {
  const [r, g, b] = channels(hex);
  if (g > r && g >= b - 24) return 'green';
  return r > g && r > b ? 'red' : 'blue';
}

/** The custom properties a choice sets on the document (`styles/palettes.css` reads them). */
export function paletteVariables(
  id: PaletteId,
  custom: string,
  strength: number,
): Readonly<Record<string, string>> {
  const tones = paletteTones(id, custom);
  const k = clampStrength(strength) / 100;
  const percent = (value: number) => `${value.toFixed(2)}%`;
  return {
    '--ap-day': pigment(tones.day, false, strength),
    '--ap-night': pigment(tones.night, true, strength),
    '--ap-art': id === 'custom' ? custom : tones.day,
    '--ap-wash': percent(1 + k * 19),
    '--ap-glow': percent(1 + k * 13),
    '--ap-hot': percent(5 + k * 16),
    '--ap-field': percent(1.75 + k * 5.25),
    '--ap-hero': percent(2 + k * 17),
    '--ap-veil': percent(5 + k * 17),
    '--ap-depth': (0.6 + k * 0.4).toFixed(3),
  };
}
