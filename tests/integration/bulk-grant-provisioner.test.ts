import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  money,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { profitStatement } from '../../apps/api/src/modules/commerce/reporting/application/profit-statement';
import { DrizzleProfitReader } from '../../apps/api/src/modules/commerce/reporting/infrastructure/drizzle-profit.reader';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  validatePanelConnection,
  type TestContext,
} from './harness';

/**
 * A mass traffic grant end to end (round N, B2): the bulk item plans an ordinary ADD_TRAFFIC
 * operation, the EXISTING provisioner executes it against a panel (the pinned Marzban fake),
 * and only then is the item SUCCEEDED and the customer told. No new provider write path.
 */

const systemActor = (key: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: key as CorrelationId,
});

describe('a mass traffic grant through the provisioner', () => {
  let ctx: TestContext;
  let panel: FakeMarzban;
  let panelId: string;
  let owner: ActorContext;
  let customer: UserId;

  beforeAll(async () => {
    ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  }, 120_000);

  afterAll(async () => {
    await panel?.close();
    await ctx?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    await panel?.close();
    panel = await startFakeMarzban({ host: '127.0.0.2' });
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-grant', roleKeys: ['owner'] }),
    );
    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban G',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-grant-create',
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(ctx.container, tenantA, panelId);
    const resolved = await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r'), {
      intake: 'INTERNAL',
      idempotencyKey: 'resolve-grant',
      telegramUserId: '920920',
      from: { id: 920920, first_name: 'Sara' },
      botInstanceId: SEED_IDS.botA1 as BotInstanceId,
    });
    customer = resolved.customer.id;
  });

  async function activeService(): Promise<{ id: string; username: string; limit: bigint }> {
    const products = new DrizzleProductRepository(ctx.container.database.db);
    const product = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'plan',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, product.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    const draft = await ctx.container.orders.createDraft(tenantA, systemActor('o'), {
      idempotencyKey: 'grant-draft',
      customerId: customer,
      productId: product.id,
    });
    const confirmed = await ctx.container.orders.confirm(tenantA, systemActor('o'), {
      idempotencyKey: 'grant-confirm',
      customerId: customer,
      orderId: draft.id,
    });
    await ctx.container.wallet.adjust(tenantA, owner, customer, {
      idempotencyKey: 'grant-fund',
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor('o'), customer, {
      idempotencyKey: 'grant-pay',
      orderId: confirmed.id,
    });
    await ctx.container.provisionerLoop.tick();
    const service = await new DrizzleServiceRepository(ctx.container.database.db).findByOrderId(
      tenantA,
      confirmed.id,
    );
    if (service === null || service === undefined || service.state !== 'ACTIVE') {
      throw new Error('fixture service did not become ACTIVE');
    }
    return { id: service.id, username: service.providerUsername, limit: service.trafficLimitBytes };
  }

  it.each(['ACTIVE', 'EXPIRED', 'SUSPENDED'] as const)(
    'applies a grant on a %s service before the item or customer says so',
    async (state) => {
      const rial = state === 'SUSPENDED';
      const rule = await ctx.container.costs.recordRule(tenantA, owner, {
        idempotencyKey: 'grant-traffic-cost',
        subject: 'PANEL',
        subjectId: panelId,
        component: 'PROVIDER',
        basis: 'PER_GB',
        currency: rial ? 'IRR' : 'IRT',
        amountMinor: rial ? '30000' : '3000',
      });
      const service = await activeService();
      const held = panel.users.get(service.username);
      if (held === undefined) throw new Error('no panel account');
      const expiresAt =
        state === 'EXPIRED'
          ? new Date(Date.now() - 86_400_000)
          : new Date((held.expire ?? 0) * 1000);
      held.expire = Math.floor(expiresAt.getTime() / 1000);
      held.usedTraffic = 1_073_741_824;
      if (state === 'SUSPENDED') held.status = 'disabled';
      if (state === 'EXPIRED') held.nextPlan = null;
      await ctx.container.database.db.execute(sql`UPDATE services
      SET state = ${state}, expires_at = ${expiresAt}, traffic_used_bytes = ${held.usedTraffic}
      WHERE id = ${service.id}`);
      const grant = { kind: 'SERVICE_TRAFFIC' as const, trafficGb: '10' };
      const definition = { version: 1 as const, service: {} };
      const preview = await ctx.container.bulkOperations.preview(tenantA, owner, {
        grant,
        definition,
      });
      expect(preview.count).toBe(1);
      const operation = await ctx.container.bulkOperations.create(tenantA, owner, {
        idempotencyKey: 'grant-op',
        grant,
        definition,
        notify: true,
        note: 'gift',
        expectedDefinitionHash: preview.definitionHash,
        expectedCount: preview.count,
        expectedFingerprint: preview.fingerprint,
        expectedTotalMinor: null,
        typedCount: preview.count,
        notBefore: null,
      });

      await ctx.container.bulkOperationProcessor.pass(tenantA);
      // Planned, not yet applied: nothing is reported and nobody is told.
      let progress = await ctx.container.bulkOperations.progress(tenantA, owner, [operation.id]);
      expect(progress.counts.get(operation.id)).toMatchObject({
        planned: 1,
        succeeded: 0,
        notified: 0,
        notificationQueued: 0,
      });

      await ctx.container.provisionerLoop.tick();
      if (state === 'EXPIRED') {
        // The panel still reports active while its expiry review is due. No allowance
        // write or success notification is safe until the panel has marked it expired.
        expect(held.status).toBe('active');
        expect(BigInt(held.dataLimit ?? 0)).toBe(service.limit);
        expect(panel.requests.filter(({ method }) => method === 'PUT')).toHaveLength(0);
        const pending = await ctx.container.database.db.execute<{
          state: string;
          failure: string;
        }>(sql`
          SELECT state, failure_message AS failure FROM provisioning_operations
           WHERE service_id = ${service.id} AND type = 'ADD_TRAFFIC'`);
        expect(pending.rows).toEqual([
          { state: 'PLANNED', failure: 'PROVIDER_REFUSED: ACCOUNT_STATE_PENDING' },
        ]);
        await ctx.container.bulkOperationProcessor.pass(tenantA);
        expect(
          (await ctx.container.bulkOperations.progress(tenantA, owner, [operation.id])).counts.get(
            operation.id,
          ),
        ).toMatchObject({ planned: 1, succeeded: 0, notified: 0, notificationQueued: 0 });

        held.status = 'expired';
        await ctx.container.database.db.execute(sql`
          UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
           WHERE service_id = ${service.id} AND type = 'ADD_TRAFFIC' AND state = 'PLANNED'`);
        await ctx.container.provisionerLoop.tick();
      }
      const expected = service.limit + 10n * 1_073_741_824n;
      expect(BigInt(panel.users.get(service.username)?.dataLimit ?? 0)).toBe(expected);
      expect(held.expire).toBe(Math.floor(expiresAt.getTime() / 1000));
      expect(held.usedTraffic).toBe(1_073_741_824);
      if (state === 'SUSPENDED') expect(held.status).toBe('disabled');
      if (state === 'EXPIRED') expect(held.status).toBe('expired');

      await ctx.container.bulkOperationProcessor.pass(tenantA);
      progress = await ctx.container.bulkOperations.progress(tenantA, owner, [operation.id]);
      expect(progress.counts.get(operation.id)).toMatchObject({
        succeeded: 1,
        notified: 0,
        notificationQueued: 1,
      });
      expect((await ctx.container.bulkOperations.get(tenantA, owner, operation.id)).state).toBe(
        'COMPLETED',
      );
      const stored = await ctx.container.database.db.execute<{
        state: string;
        traffic: string;
        used: string;
      }>(
        sql`SELECT state, traffic_limit_bytes::text AS traffic, traffic_used_bytes::text AS used
        FROM services WHERE id = ${service.id}::uuid`,
      );
      expect(stored.rows).toEqual([{ state, traffic: String(expected), used: '1073741824' }]);
      // A replayed pass plans nothing more.
      await ctx.container.bulkOperationProcessor.pass(tenantA);
      const count = await ctx.container.database.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM provisioning_operations WHERE type = 'ADD_TRAFFIC'`,
      );
      expect(count.rows[0]?.n).toBe(1);
      const costs = await ctx.container.database.db.execute(sql`
        SELECT traffic_bytes::text, amount::text, currency, fx_by_rule FROM traffic_gift_costs
      `);
      expect(costs.rows).toEqual([
        {
          traffic_bytes: '10737418240',
          amount: '30000',
          currency: 'IRT',
          fx_by_rule: rial
            ? {
                [rule.id]: {
                  base: 'IRR',
                  quote: 'IRT',
                  mantissa: '1',
                  scale: 1,
                  source: 'UNIT',
                  fetchedAt: null,
                  quoteId: null,
                },
              }
            : {},
        },
      ]);
      const report = await ctx.container.reports.profit(
        tenantA,
        owner,
        { range: 'TODAY' },
        { section: 'VPN' },
      );
      expect(report.totals).toMatchObject({
        orders: 1,
        directCost: '150000',
        trafficGiftCost: '30000',
        grossProfit: '100000',
        operatingProfit: '70000',
      });
      expect(report.quality.trafficGiftsWithoutCost).toBe(0);
      // The service was paid earlier. In the grant-only window the cost is still
      // incurred, and a historical estimate must not override a recorded charge.
      const db = ctx.container.database.db;
      const [gift] = (
        await db.execute<{ id: string; completed_at: Date }>(sql`
        SELECT id,completed_at FROM provisioning_operations
        WHERE tenant_id=${tenantA.tenantId} AND service_id=${service.id}
          AND type='ADD_TRAFFIC' AND state='SUCCEEDED'`)
      ).rows;
      if (!gift) throw new Error('Missing completed grant');
      await db.execute(sql`INSERT INTO traffic_gift_estimates
        (tenant_id,operation_id,batch_id,recorded_at,traffic_bytes,unit_amount,currency,amount)
        VALUES (${tenantA.tenantId},${gift.id},${ctx.container.ids.uuid()},now(),10737418240,9000,'IRT',90000)`);
      const from = new Date(gift.completed_at);
      const facts = await new DrizzleProfitReader(db).facts(tenantA, [
        from,
        new Date(from.getTime() + 1),
      ]);
      const grantOnly = profitStatement(facts, 'IRT', 'VPN');
      expect(grantOnly.totals).toMatchObject({
        orders: 0,
        netRevenue: '0',
        directCost: '0',
        trafficGiftCost: '30000',
        grossProfit: '0',
        operatingProfit: '-30000',
      });
      expect(grantOnly.lines(0)).toEqual(grantOnly.totals);
      expect(grantOnly.quality.trafficGiftsWithoutCost).toBe(0);
    },
  );
});
