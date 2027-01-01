import { describe, expect, it, vi } from 'vitest';
import type { TenantContext, TenantId, BotInstanceId } from '@nexa/contracts';
import { MenuProjection, renderMenu } from '../../apps/api/src/modules/control/menu-reads';

describe('menu display reads', () => {
  const scope = { tenantId: 'shop' as TenantId, botInstanceId: null } satisfies TenantContext;
  it('shares only one render and bypasses transactions, other tenants and other bots', async () => {
    const state = new MenuProjection<number>();
    const load = vi.fn(async () => 1);
    const read = () => state.read(scope, undefined, load);
    expect(read()).toBeUndefined();
    await renderMenu(scope, async () => {
      expect(await Promise.all([read(), read(), renderMenu(scope, async () => read())])).toEqual([
        1, 1, 1,
      ]);
      expect(state.read(scope, {}, load)).toBeUndefined();
      expect(
        state.read({ ...scope, tenantId: 'other' as TenantId }, undefined, load),
      ).toBeUndefined();
      expect(
        state.read({ ...scope, botInstanceId: 'another' as BotInstanceId }, undefined, load),
      ).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(1);
    });
    await Promise.all([
      renderMenu(scope, async () => read()),
      renderMenu(scope, async () => read()),
    ]);
    expect(load).toHaveBeenCalledTimes(3);
    expect(read()).toBeUndefined();
  });
  it('releases the projection after an unsuccessful render', async () => {
    const state = new MenuProjection<string>();
    await expect(
      renderMenu(scope, async () =>
        state.read(scope, undefined, async () => {
          throw new Error('failed');
        }),
      ),
    ).rejects.toThrow('failed');
    expect(
      await renderMenu(scope, async () => state.read(scope, undefined, async () => 'current')),
    ).toBe('current');
  });
});
