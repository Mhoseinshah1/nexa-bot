import { useSyncExternalStore } from 'react';
import { THEME_CHOICES, applyTheme, readStoredTheme, type ThemeChoice } from '../theme';
import {
  clampStrength,
  hueFamily,
  isHexColour,
  isPaletteId,
  paletteVariables,
  type PaletteId,
} from './palettes';
import { setRuntimeVars } from './runtime-vars';

/**
 * One administrator's look of the Web Admin on this device.
 *
 * Kept in the browser, per administrator AND per host — a hosted shop has its own domain, so
 * two shops, like two administrators, never share a record. Nothing here reaches the server,
 * and a record holds appearance only: no name, no session, no credential.
 *
 * A second, anonymous record per host holds the LAST look used there, so the sign-in screen
 * (which knows no administrator) opens in it instead of flashing another one.
 */
export type MenuLayout = 'tasks' | 'classic';

export const PERFORMANCE_MODES = ['auto', 'full', 'light', 'max'] as const;
export type PerformanceMode = (typeof PERFORMANCE_MODES)[number];

export interface Appearance {
  readonly performance: PerformanceMode;
  readonly palette: PaletteId;
  readonly custom: string;
  readonly strength: number;
  readonly artwork: boolean;
  readonly mode: ThemeChoice;
  readonly menu: MenuLayout;
  /** The custom colours used last, newest first. */
  readonly recent: readonly string[];
}

export const RECENT_COLOURS = 6;

export const DEFAULT_APPEARANCE: Appearance = {
  performance: 'auto',
  palette: 'azure',
  custom: '#3666C9',
  strength: 50,
  artwork: true,
  mode: 'system',
  menu: 'tasks',
  recent: [],
};

const PREFIX = 'nexa.appearance.v1:';
export const appearanceKey = (scope: string): string => `${PREFIX}${scope}`;

/** A stored record, or `null` when it is not wholly one: half a record is never applied. */
export function parseAppearance(raw: string | null): Appearance | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const one = value as Record<string, unknown>;
    if (
      !isPaletteId(one['palette']) ||
      !isHexColour(one['custom']) ||
      typeof one['strength'] !== 'number' ||
      !Number.isFinite(one['strength']) ||
      typeof one['artwork'] !== 'boolean' ||
      !(THEME_CHOICES as readonly unknown[]).includes(one['mode']) ||
      (one['menu'] !== 'tasks' && one['menu'] !== 'classic')
    )
      return null;
    return {
      // A v1 record written before performance choices keeps every other preference.
      performance: PERFORMANCE_MODES.find((mode) => mode === one['performance']) ?? 'auto',
      palette: one['palette'],
      custom: one['custom'].toUpperCase(),
      strength: clampStrength(one['strength']),
      artwork: one['artwork'],
      mode: one['mode'] as ThemeChoice,
      menu: one['menu'],
      recent: Array.isArray(one['recent'])
        ? one['recent'].filter(isHexColour).slice(0, RECENT_COLOURS)
        : [],
    };
  } catch {
    return null;
  }
}

export interface AppearanceView extends Appearance {
  /** False when the browser refused to store the choice: it then holds for this page only. */
  readonly saved: boolean;
}

/** The dark/light choice made before palettes existed is somebody's choice: it is kept. */
const fresh = (): Appearance => ({ ...DEFAULT_APPEARANCE, mode: readStoredTheme() });

let scope: string | null = null;
let view: AppearanceView = { ...DEFAULT_APPEARANCE, saved: true };
const listeners = new Set<() => void>();
/** Told when the look changes from OUTSIDE this page: an undo of it would be a lie. */
const outsiders = new Set<() => void>();

const deviceKey = (): string => appearanceKey(window.location.host);
const currentKey = (): string => (scope === null ? deviceKey() : appearanceKey(scope));

function read(key: string): { value: Appearance | null; saved: boolean } {
  try {
    return { value: parseAppearance(window.localStorage.getItem(key)), saved: true };
  } catch {
    return { value: null, saved: false };
  }
}

function write(key: string, value: Appearance): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function paint(value: Appearance): void {
  const root = document.documentElement;
  root.setAttribute('data-performance', value.performance);
  root.setAttribute('data-palette', value.palette);
  root.setAttribute('data-artwork', value.artwork ? 'on' : 'off');
  if (value.palette === 'custom') root.setAttribute('data-hue-family', hueFamily(value.custom));
  else root.removeAttribute('data-hue-family');
  setRuntimeVars('palette', paletteVariables(value.palette, value.custom, value.strength));
  applyTheme(value.mode);
}

function show(value: Appearance, saved: boolean): void {
  view = { ...value, saved };
  paint(value);
  for (const listener of listeners) listener();
}

function record({ saved: _saved, ...value }: AppearanceView): Appearance {
  return value;
}

/** Before the first paint, and again when a session ends: the device's last look. */
export function openDeviceAppearance(): void {
  scope = null;
  const stored = read(deviceKey());
  show(stored.value ?? fresh(), stored.saved);
}

/** An administrator's own look. `owner` is the installation and administrator, as `Workspace`'s. */
export function openAppearance(owner: string): void {
  if (scope === owner) return;
  scope = owner;
  const stored = read(appearanceKey(owner));
  // No record yet: the defaults, with the theme this browser already shows on the sign-in screen.
  const value = stored.value ?? { ...fresh(), mode: read(deviceKey()).value?.mode ?? fresh().mode };
  show(value, stored.saved);
  write(deviceKey(), value);
}

export function currentAppearance(): Appearance {
  return record(view);
}

export function changeAppearance(patch: Partial<Appearance>): void {
  const before = record(view);
  const next: Appearance = {
    ...before,
    ...patch,
    strength: clampStrength(patch.strength ?? before.strength),
    recent:
      patch.recent ??
      (patch.palette === 'custom' && patch.custom !== undefined
        ? [patch.custom, ...before.recent.filter((one) => one !== patch.custom)].slice(
            0,
            RECENT_COLOURS,
          )
        : before.recent),
  };
  const saved = write(currentKey(), next);
  if (scope !== null) write(deviceKey(), next);
  show(next, saved);
}

/** The intensity while the slider is being dragged: drawn, never stored. */
export function previewStrength(strength: number): void {
  setRuntimeVars('palette', paletteVariables(view.palette, view.custom, strength));
}

export function onOutsideChange(listener: () => void): () => void {
  outsiders.add(listener);
  return () => outsiders.delete(listener);
}

/** Another tab of the same administrator changed the look; the system changed its theme. */
export function watchAppearance(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== currentKey()) return;
    const stored = read(currentKey());
    show(stored.value ?? fresh(), stored.saved);
    for (const listener of outsiders) listener();
  };
  const system = window.matchMedia('(prefers-color-scheme: light)');
  const onSystem = () => applyTheme(view.mode);
  window.addEventListener('storage', onStorage);
  system.addEventListener('change', onSystem);
  return () => {
    window.removeEventListener('storage', onStorage);
    system.removeEventListener('change', onSystem);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppearance(): AppearanceView {
  return useSyncExternalStore(subscribe, () => view);
}
