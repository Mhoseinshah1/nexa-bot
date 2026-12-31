import { useSyncExternalStore } from 'react';
import { changeAppearance, currentAppearance, onOutsideChange, type Appearance } from './store';

/**
 * One step back, from every appearance control: a palette, the intensity, the theme, the menu,
 * a reset and a pasted code. It stays until it is used or dismissed, another change replaces
 * it, or the page is left — never on a timer, which a keyboard cannot race.
 */
export interface UndoStep {
  readonly before: Appearance;
  /** What was done, as the notice says it. */
  readonly label: string;
  /** Where the focus was, to give it back. */
  readonly control: HTMLElement | null;
}

let step: UndoStep | null = null;
const listeners = new Set<() => void>();

function set(next: UndoStep | null): void {
  if (next === step) return;
  step = next;
  for (const listener of listeners) listener();
}

export function dismissUndo(): void {
  set(null);
}

/**
 * Makes a change that can be undone. `control` is what the operator pressed. `continues` joins it
 * to the step the same control just made: a slider walked by arrow keys is one change.
 */
export function applyWithUndo(
  patch: Partial<Appearance>,
  label: string,
  control: HTMLElement | null = focused(),
  continues = false,
): void {
  const joined = continues && step?.control === control && step?.label === label;
  const before = joined && step !== null ? step.before : currentAppearance();
  changeAppearance(patch);
  set({ before, label, control });
}

export function undoLast(): void {
  const last = step;
  if (last === null) return;
  set(null);
  changeAppearance(last.before);
  requestAnimationFrame(() => returnFocus(last.control));
}

function focused(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * Back to the control that made the change; when it is gone (the panel closed, or the control
 * is disabled), to the panel's own current choice, and last to the toolbar's button.
 */
export function returnFocus(control: HTMLElement | null): void {
  const quick = document.querySelector<HTMLElement>('.ap-fast');
  const area = quick ?? document.querySelector<HTMLElement>('.ap-studio') ?? document.body;
  const usable = (one: HTMLElement | null): one is HTMLElement =>
    one !== null &&
    one !== document.body &&
    one.isConnected &&
    (quick === null || quick.contains(one)) &&
    !(one as HTMLButtonElement).disabled;
  const target = [
    control,
    area.querySelector<HTMLElement>('[aria-pressed=true]:not([disabled])'),
    area.querySelector<HTMLElement>('.ap-reset'),
    document.querySelector<HTMLElement>('.ap-go'),
  ].find(usable);
  if (target === undefined) return;
  target.focus({ preventScroll: true });
  (target.closest('label') ?? target).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

onOutsideChange(dismissUndo);

export function useUndoStep(): UndoStep | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => step,
  );
}
