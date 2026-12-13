import { SUPPORT_AI_BUDGET_SETTING_KEYS, type ActorContext } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { Executor } from '../../apps/api/src/infrastructure/persistence/database';
import { tenantA, type TestContext } from './harness';

/** Price the pinned model for a stubbed adapter invoked through the real application chain. */
export async function priceSyntheticOpenAi(ctx: TestContext, owner: ActorContext) {
  const c = ctx.container;
  const model = 'gpt-4.1-2025-04-14';
  c.setInstallationTenant(tenantA.tenantId);
  await c.database.db.execute(sql`
    INSERT INTO support_ai_model_prices
      (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
    VALUES (${c.ids.uuid()}, 'OPENAI', ${model}, '2026-01-01', 1000000, 2000000)
  `);
  for (const key of [SUPPORT_AI_BUDGET_SETTING_KEYS.day, SUPPORT_AI_BUDGET_SETTING_KEYS.month]) {
    const current = await c.settingsService.get(tenantA, owner, key);
    await c.settingsService.set(tenantA, owner, {
      key,
      value: 10_000_000,
      expectedVersion: current.version,
      idempotencyKey: c.ids.uuid(),
    });
  }
  return { provider: 'OPENAI', model } as const;
}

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
