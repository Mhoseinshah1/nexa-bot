import { expect, it, vi } from 'vitest';
import { ResellerAdminService } from '../../apps/api/src/modules/commerce/resellers/application/reseller-admin.service';

it.each(['DIRECT', 'OWN_BOT'] as const)('forwards %s beside search and paging', async (kind) => {
  const list = vi.fn().mockResolvedValue({ items: [], next: null });
  const service = new ResellerAdminService({
    guard: { check: vi.fn().mockResolvedValue(undefined) },
    resellers: { list },
  } as never);
  const scope = { tenantId: 'primary', botInstanceId: null } as never;
  const cursor = { createdAt: '2026-01-01T00:00:00Z', id: 'a' };
  await service.list(scope, {} as never, { kind, search: 'name', limit: 3, cursor });
  expect(list).toHaveBeenCalledWith(scope, { kind, search: 'name' }, 3, cursor);
});
