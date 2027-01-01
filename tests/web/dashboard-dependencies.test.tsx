import { expect, it, vi } from 'vitest';
import { PERMISSION_KEYS } from '@nexa/contracts';

// These routes used to pull order placement, support tools and the full
// report catalogue into the first dashboard visit through shared imports.
const loaded = vi.hoisted(() => new Set<string>());
vi.mock('../../apps/web/src/pages/orders', async (load) => {
  loaded.add('orders');
  return load();
});
vi.mock('../../apps/web/src/pages/support', async (load) => {
  loaded.add('support');
  return load();
});
vi.mock('../../apps/web/src/pages/business', async (load) => {
  loaded.add('reports');
  return load();
});
vi.mock('../../apps/web/src/pages/payment-method', async (load) => {
  loaded.add('payment methods');
  return load();
});

it('resolves an owner dashboard without evaluating unrelated routes', async () => {
  const { resolve } = await import('../../apps/web/src/app');
  const page = resolve(
    { path: '/', query: new URLSearchParams() },
    [...PERMISSION_KEYS],
    ['owner'],
  );
  expect(page.element).toBeTruthy();
  expect([...loaded]).toEqual([]);
});
