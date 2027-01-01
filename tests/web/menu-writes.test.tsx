import { expect, it, vi } from 'vitest';
import { clearRuntimeVars, setRuntimeVars } from '../../apps/web/src/appearance/runtime-vars';
it('writes identical geometry once, then applies changed geometry and removal', () => {
  const replaceSync = vi.fn();
  vi.stubGlobal(
    'CSSStyleSheet',
    class {
      replaceSync = replaceSync;
    },
  );
  Object.defineProperty(document, 'adoptedStyleSheets', {
    configurable: true,
    value: [],
    writable: true,
  });
  try {
    for (let i = 0; i < 60; i++) setRuntimeVars('flyout', { '--tn-top': '10px' });
    expect(replaceSync).toHaveBeenCalledTimes(1);
    setRuntimeVars('flyout', { '--tn-top': '11px' });
    clearRuntimeVars('flyout');
    clearRuntimeVars('flyout');
    expect(replaceSync).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'adoptedStyleSheets');
  }
});
