import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ActorContext, PanelDeletionCommand } from '@nexa/contracts';
import { AudienceFixtures } from './audience-fixtures';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/** Hiding a finished panel: refused while it is needed, undone at will, and history untouched. */
describe('deleting a panel', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let operator: ActorContext;
  let technical: ActorContext;
  let panelId: string;
  let n = 0;
  const key = () => `panel-deletion-${String((n += 1))}`;
  const rows = async (query: ReturnType<typeof sql>) =>
    (await ctx.container.database.db.execute(query)).rows as Record<string, unknown>[];

  beforeEach(async () => {
    ctx ??= await createTestContext();
    await ctx.reset();
    const admin = async (username: string, role: string) =>
      adminActorFor(await createAdmin(ctx.container, tenantA, { username, roleKeys: [role] }));
    [owner, operator, technical] = [
      await admin('owner', 'owner'),
      await admin('operator', 'operator'),
      await admin('technical', 'technical'),
    ];
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Frankfurt',
      providerType: 'marzban',
      baseUrl: 'https://panel.example.test',
      idempotencyKey: key(),
      credentials: { username: 'panel-user', password: 'panel-password' },
    });
    panelId = created.view.panel.id;
  });
  afterAll(async () => {
    await ctx?.close();
  });

  type Input = PanelDeletionCommand extends infer One
    ? One extends unknown
      ? Omit<One, 'idempotencyKey'>
      : never
    : never;
  const run = (command: Input, actor = owner, scope = tenantA) =>
    ctx.container.panelDeletion.execute(scope, actor, panelId, {
      ...command,
      idempotencyKey: key(),
    } as PanelDeletionCommand);
  const remove = (actor = owner) => run({ action: 'DELETE', confirmName: 'Frankfurt' }, actor);
  const archive = () =>
    ctx.container.panels.setStatus(tenantA, owner, panelId, {
      status: 'ARCHIVED',
      idempotencyKey: key(),
    });
  const listed = async (archived: 'LIVE' | 'ARCHIVED' | 'DELETED') =>
    (await ctx.container.panels.list(tenantA, owner, { archived })).panels.length;

  it('is hidden everywhere, recovered to the archive, and only then usable again', async () => {
    await expect(remove()).rejects.toMatchObject({
      code: 'panel.in_use',
      details: { blockers: [{ kind: 'NOT_ARCHIVED', count: 1 }] },
    });
    await archive();
    await expect(run({ action: 'DELETE', confirmName: 'Berlin' })).rejects.toMatchObject({
      code: 'panel.name_mismatch',
    });
    expect(await remove()).toMatchObject({ deletedAt: expect.any(String), blockers: [] });
    expect([await listed('LIVE'), await listed('ARCHIVED'), await listed('DELETED')]).toEqual([
      0, 0, 1,
    ]);
    await expect(
      ctx.container.panels.setStatus(tenantA, owner, panelId, {
        status: 'DISABLED',
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: 'panel.deleted' });
    await expect(remove()).rejects.toMatchObject({ code: 'panel.deleted' });

    expect(await run({ action: 'RECOVER' })).toMatchObject({
      deletedAt: null,
      hasCredentials: true,
    });
    expect([await listed('ARCHIVED'), await listed('DELETED')]).toEqual([1, 0]);
    await expect(run({ action: 'RECOVER' })).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect(
      await rows(sql`SELECT action, actor_id FROM audit_logs
        WHERE action IN ('panel.delete', 'panel.recover') AND result = 'SUCCESS'
        ORDER BY occurred_at`),
    ).toEqual([
      { action: 'panel.delete', actor_id: owner.id },
      { action: 'panel.recover', actor_id: owner.id },
    ]);
  });

  it('is refused while a service or a product needs it, and keeps what has ended', async () => {
    const audience = new AudienceFixtures(ctx, tenantA.tenantId);
    const customerId = await audience.customer({ telegramUserId: '7001' });
    const productId = await audience.product(panelId);
    const serviceId = await audience.service({ customerId, panelId, productId, state: 'ACTIVE' });
    await audience.order({ customerId, panelId, productId, state: 'AWAITING_PAYMENT' });
    await archive();
    await expect(remove()).rejects.toMatchObject({
      details: {
        blockers: [
          { kind: 'LIVE_SERVICES', count: 1 },
          { kind: 'OPEN_ORDERS', count: 1 },
          { kind: 'PRODUCTS', count: 1 },
        ],
      },
    });
    await rows(sql`UPDATE services SET state = 'TERMINATED', terminated_at = now()
      WHERE id = ${serviceId}`);
    await rows(sql`UPDATE orders SET state = 'EXPIRED' WHERE state = 'AWAITING_PAYMENT'`);
    await rows(sql`UPDATE products SET status = 'INACTIVE', deleted_at = now()`);
    expect(await remove()).toMatchObject({ kept: { services: 1, orders: 2 } });
    expect(await rows(sql`SELECT panel_id FROM services`)).toEqual([{ panel_id: panelId }]);
  });

  it('erases the keys only of a deleted panel, only for who may replace them, and for good', async () => {
    const erase = (actor = owner) =>
      run({ action: 'ERASE_CREDENTIALS', confirmName: 'Frankfurt' }, actor);
    await archive();
    await expect(erase()).rejects.toMatchObject({ kind: 'CONFLICT' });
    await remove();
    await expect(erase(technical)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    expect(await erase()).toMatchObject({ hasCredentials: false });
    expect(
      await rows(sql`SELECT username_ciphertext, password_ciphertext FROM panel_credentials`),
    ).toEqual([{ username_ciphertext: null, password_ciphertext: null }]);
    expect(await run({ action: 'RECOVER' })).toMatchObject({ hasCredentials: false });
  });

  it('is not for an administrator without the permission, nor for another shop', async () => {
    await archive();
    await expect(remove(operator)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    const stranger = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-b', roleKeys: ['owner'] }),
    );
    await expect(
      run({ action: 'DELETE', confirmName: 'Frankfurt' }, stranger, tenantB),
    ).rejects.toMatchObject({ code: 'panel.not_found' });
    await expect(
      ctx.container.panelDeletion.report(tenantB, stranger, panelId),
    ).rejects.toMatchObject({ code: 'panel.not_found' });
  });
});
