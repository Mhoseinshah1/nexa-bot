import type { TelegramInsets, TelegramLayoutEvent, TelegramWebApp } from './telegram.js';

const sides = ['top', 'right', 'bottom', 'left'] as const;
const layoutEvents: readonly TelegramLayoutEvent[] = [
  'safeAreaChanged',
  'contentSafeAreaChanged',
  'viewportChanged',
  'fullscreenChanged',
];

/** Publishes measurements for the shared shell and fixed overlays. CSS owns their composition. */
export function bindMiniAppViewport(
  app: Pick<
    TelegramWebApp,
    'safeAreaInset' | 'contentSafeAreaInset' | 'onEvent' | 'offEvent'
  > | null,
): () => void {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  let keyboardInset = 0;
  let focusFrame = 0;

  const writeInsets = (kind: 'safe' | 'content', insets: TelegramInsets | undefined) => {
    for (const side of sides) {
      const property = `--mini-tg-${kind}-${side}`;
      const value = insets?.[side];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        root.style.setProperty(property, `${value}px`);
      } else {
        root.style.removeProperty(property);
      }
    }
  };

  const measureViewport = () => {
    // At native zoom, the visual viewport moves or shrinks around the on-screen keyboard.
    // A user pinch is browser magnification and must not relayout the application.
    const unzoomed = viewport != null && viewport.scale === 1;
    const top = unzoomed ? Math.max(0, viewport.offsetTop) : 0;
    const bottom = unzoomed ? Math.max(0, root.clientHeight - top - viewport.height) : 0;
    root.style.setProperty('--mini-visual-top', `${top}px`);
    root.style.setProperty('--mini-keyboard-inset', `${bottom}px`);

    const focus = document.activeElement;
    if (
      bottom > keyboardInset &&
      focus instanceof HTMLElement &&
      focus.matches(
        'input:not([type="file"]):not([readonly]), textarea, [contenteditable="true"]',
      ) &&
      focus.closest('.app-shell') !== null
    ) {
      window.cancelAnimationFrame(focusFrame);
      focusFrame = window.requestAnimationFrame(() => {
        if (document.activeElement === focus) {
          focus.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      });
    }
    keyboardInset = bottom;
  };

  const update = () => {
    writeInsets('safe', app?.safeAreaInset);
    writeInsets('content', app?.contentSafeAreaInset);
    measureViewport();
  };

  update();
  for (const event of layoutEvents) app?.onEvent?.(event, update);
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', update);
  viewport?.addEventListener('resize', measureViewport);
  viewport?.addEventListener('scroll', measureViewport);

  return () => {
    for (const event of layoutEvents) app?.offEvent?.(event, update);
    window.removeEventListener('resize', update);
    window.removeEventListener('orientationchange', update);
    viewport?.removeEventListener('resize', measureViewport);
    viewport?.removeEventListener('scroll', measureViewport);
    window.cancelAnimationFrame(focusFrame);
    writeInsets('safe', undefined);
    writeInsets('content', undefined);
    root.style.removeProperty('--mini-visual-top');
    root.style.removeProperty('--mini-keyboard-inset');
  };
}
