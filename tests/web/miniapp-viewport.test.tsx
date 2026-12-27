import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelegramInsets, TelegramWebApp } from '../../apps/miniapp/src/telegram.js';
import { bindMiniAppViewport } from '../../apps/miniapp/src/viewport.js';

const zero = { top: 0, right: 0, bottom: 0, left: 0 };
const property = (name: string) => document.documentElement.style.getPropertyValue(name);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shared Mini App viewport', () => {
  it('updates independent Telegram insets on safe-area and fullscreen events and removes listeners', () => {
    const listeners = new Map<string, () => void>();
    let os: TelegramInsets = { ...zero, top: 44, bottom: 34 };
    let content: TelegramInsets = { ...zero, top: 29 };
    const app = {
      get safeAreaInset() {
        return os;
      },
      get contentSafeAreaInset() {
        return content;
      },
      onEvent: (event: string, callback: () => void) => listeners.set(event, callback),
      offEvent: (event: string) => listeners.delete(event),
    } as TelegramWebApp;
    const stop = bindMiniAppViewport(app);
    expect(property('--mini-tg-safe-top')).toBe('44px');
    expect(property('--mini-tg-content-top')).toBe('29px');
    os = { ...zero, top: Number.NaN, left: 40 };
    content = { ...zero, right: 16 };
    listeners.get('fullscreenChanged')?.();
    expect(property('--mini-tg-safe-top')).toBe('');
    expect(property('--mini-tg-safe-left')).toBe('40px');
    expect(property('--mini-tg-content-right')).toBe('16px');
    stop();
    expect(listeners.size).toBe(0);
    expect(property('--mini-tg-content-right')).toBe('');
  });

  it('tracks a keyboard and restored viewport without treating user zoom as a keyboard', () => {
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    const stop = bindMiniAppViewport(null);
    expect(property('--mini-keyboard-inset')).toBe('0px');
    Object.assign(viewport, { height: 580, offsetTop: 20 });
    viewport.dispatchEvent(new Event('resize'));
    expect(property('--mini-keyboard-inset')).toBe('200px');
    expect(property('--mini-visual-top')).toBe('20px');
    viewport.scale = 1.5;
    viewport.dispatchEvent(new Event('resize'));
    expect(property('--mini-keyboard-inset')).toBe('0px');
    Object.assign(viewport, { height: 800, offsetTop: 0, scale: 1 });
    viewport.dispatchEvent(new Event('resize'));
    expect(property('--mini-visual-top')).toBe('0px');
    stop();
    expect(property('--mini-keyboard-inset')).toBe('');
  });
});
