import { errors, type ActorContext, type TenantContext, type UserId } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ServiceBlocksService } from '../../apps/api/src/modules/commerce/provisioning/application/service-blocks.service';
import { intentOf } from '../../apps/api/src/surfaces/telegram/runtime/intent-of';

const scope = { tenantId: 'tenant-a', botInstanceId: null } as TenantContext;
const actor = { id: 'acting-admin', surface: 'WEB' } as ActorContext;
const id = '018f0416-8c4b-7f27-b3ef-6f0628b85ffc';

describe('RickPanel application access boundaries', () => {
  it('rejects a shared account global write before opening credentials or contacting the provider', async () => {
    const check = vi.fn();
    const mayWriteGlobal = vi.fn().mockResolvedValue(false);
    const find = vi.fn();
    const put = vi.fn();
    const record = vi.fn();
    const service = new ServiceBlocksService({
      guard: { check },
      mayWriteGlobal,
      panels: { find },
      adapter: { adminBlocks: put },
      audit: { record },
    } as never);
    expect(
      await service.adminAccess(scope, actor, id, {
        category: 'one',
        blocked: true,
        confirmGlobal: true,
        idempotencyKey: 'request',
      }),
    ).toEqual({ outcome: 'REFUSED', status: 403 });
    expect(check).toHaveBeenCalledWith(scope, actor, 'panels.credentials.rotate');
    expect(find).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      scope,
      actor,
      expect.objectContaining({ result: 'DENIED', entityId: id }),
    );
  });

  it('audits a missing mutation permission before contacting the panel', async () => {
    const failure = errors.permissionDenied('platform.permission_denied', 'Access denied.', {
      permission: 'panels.credentials.rotate',
    });
    const check = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
    const record = vi.fn();
    const find = vi.fn();
    const service = new ServiceBlocksService({
      guard: { check, denialEvent: vi.fn() },
      audit: { record },
      opsLog: { record: vi.fn() },
      panels: { find },
    } as never);
    await expect(
      service.adminAccess(scope, actor, id, {
        category: 'one',
        blocked: true,
        confirmGlobal: true,
        idempotencyKey: 'denied',
      }),
    ).rejects.toBe(failure);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      scope,
      actor,
      expect.objectContaining({
        action: 'panel.rickpanel_global_blocks',
        result: 'DENIED',
        after: { deniedPermission: 'panels.credentials.rotate', reason: failure.code },
      }),
    );
    expect(find).not.toHaveBeenCalled();
  });

  it('stops before panel access when the service belongs to another customer', async () => {
    const getForCustomer = vi.fn().mockRejectedValue(new Error('Unknown service.'));
    const find = vi.fn();
    const service = new ServiceBlocksService({
      guard: { check: vi.fn() },
      services: { getForCustomer },
      panels: { find },
    } as never);
    const customer = 'another-customer' as UserId;
    await expect(service.access(scope, actor, customer, id)).rejects.toThrow('Unknown service.');
    expect(getForCustomer).toHaveBeenCalledWith(scope, customer, id);
    expect(find).not.toHaveBeenCalled();
  });

  it('accepts a bounded Telegram category reference and rejects malformed mutations', () => {
    const command = (data: string) => intentOf({ callback_query: { id: 'cb', data } });
    const valid = `sb:${id}.2.1.abcdefghijk12345`;
    expect(Buffer.byteLength(valid)).toBeLessThanOrEqual(64);
    expect(command(valid)).toMatchObject({ intent: 'SERVICE_BLOCKS', targetId: valid.slice(3) });
    expect(command(`sb:${id}.2.1.bad`)).toMatchObject({ intent: 'UNSUPPORTED' });
  });
});
