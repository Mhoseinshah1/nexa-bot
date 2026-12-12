import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { Executor } from '../../apps/api/src/infrastructure/persistence/database';
import type { TestContext } from './harness';

async function whileDispatchWaits(
  ctx: TestContext,
  lock: (writer: Executor) => Promise<unknown>,
  dispatch: () => Promise<void>,
  changeAuthorization: (writer: Executor) => Promise<unknown>,
): Promise<void> {
  let pending: Promise<void> | undefined;
  try {
    await ctx.container.database.db.transaction(async (writer) => {
      await lock(writer);
      pending = dispatch();
      await vi.waitFor(
        async () => {
          const [current] = (
            await writer.execute(sql`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                  AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
              ) AS waiting
            `)
          ).rows;
          expect(current?.waiting).toBe(true);
        },
        { timeout: 5000 },
      );
      await changeAuthorization(writer);
    });
  } finally {
    await pending;
  }
}

/** Hold the panel, as provisioning would, until the native dispatcher reaches its final check. */
export async function whileServiceDispatchWaits(
  ctx: TestContext,
  panelId: string,
  serviceId: string,
  dispatch: () => Promise<void>,
  changeAuthorization: () => Promise<unknown>,
): Promise<void> {
  await whileDispatchWaits(
    ctx,
    (writer) => writer.execute(sql`SELECT id FROM panels WHERE id = ${panelId} FOR UPDATE`),
    dispatch,
    async (writer) => {
      // Provisioning must still be able to lock the service while dispatch waits for the panel.
      const service = await writer.execute(
        sql`SELECT id FROM services WHERE id = ${serviceId} FOR UPDATE NOWAIT`,
      );
      expect(service.rows).toEqual([{ id: serviceId }]);
      await changeAuthorization();
    },
  );
}

export async function whileSupportActionsDispatchWaits(
  ctx: TestContext,
  tenantId: string,
  dispatch: () => Promise<void>,
  changeAuthorization: () => Promise<unknown>,
): Promise<void> {
  await whileDispatchWaits(
    ctx,
    (writer) =>
      writer.execute(sql`
      SELECT id FROM setting_values WHERE tenant_id = ${tenantId} AND setting_key = 'support.ai.actions_enabled'
      FOR UPDATE
    `),
    dispatch,
    changeAuthorization,
  );
}

export async function blockCustomerWhileDispatchWaitsOnActions(
  ctx: TestContext,
  tenantId: string,
  customerId: string,
  dispatch: () => Promise<void>,
): Promise<void> {
  await whileSupportActionsDispatchWaits(ctx, tenantId, dispatch, () =>
    ctx.container.database.db.execute(sql`
      UPDATE customers SET status = 'BLOCKED', blocked_at = clock_timestamp()
      WHERE tenant_id = ${tenantId} AND id = ${customerId}
    `),
  );
}
