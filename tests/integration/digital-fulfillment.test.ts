import { randomUUID } from 'node:crypto';
import {
  errors,
  PLATFORM_ERROR_CODES,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type PermissionKey,
  type SecretCipher,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DigitalFulfillmentService } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/digital-fulfillment.service';
import { ManualFulfillmentService } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/manual-fulfillment.service';
import { DrizzleDigitalFulfillmentRepository } from '../../apps/api/src/modules/commerce/digital-fulfillment/infrastructure/drizzle-digital-fulfillment.repository';
import { DrizzleManualFulfillmentRepository } from '../../apps/api/src/modules/commerce/digital-fulfillment/infrastructure/drizzle-manual-fulfillment.repository';
import { DrizzleDigitalInventory } from '../../apps/api/src/modules/commerce/digital-inventory/infrastructure/drizzle-digital-inventory';
import { DrizzleDigitalOrderStock } from '../../apps/api/src/modules/commerce/digital-order-stock/stock.repository';
import { DrizzleDigitalWarrantySubmissionRepository } from '../../apps/api/src/modules/commerce/digital-warranty/infrastructure/drizzle-digital-warranty-submission.repository';
import { warrantyClaimBlock } from '../../apps/api/src/modules/commerce/digital-warranty/domain/warranty-eligibility';
import {
  withDatabaseScope,
  withSystemScope,
  withSystemScopeIn,
  withTenantScopeIn,
} from '../../apps/api/src/infrastructure/persistence/database-scope';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../apps/api/src/infrastructure/persistence/database';
import { DrizzleUnitOfWork } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { UNGATED } from '../../apps/api/src/infrastructure/persistence/write-gate';
import {
  DigitalRefundAttemptExecution,
  type DigitalRefundAttemptTransport,
} from '../../apps/api/src/modules/commerce/payments/application/digital-refund-attempt';
import { DigitalRefundDeskService } from '../../apps/api/src/modules/commerce/payments/application/digital-refund-desk.service';
import { DrizzleDigitalRefundDeskRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-digital-refund-desk.repository';
import { DrizzleRefundRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-refund.repository';
import { DrizzleWalletRepository } from '../../apps/api/src/modules/commerce/wallet/infrastructure/drizzle-wallet.repository';
import { DrizzleDigitalRefundAttemptStore } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-digital-refund-attempt.store';
import { DrizzleIdempotencyStore } from '../../apps/api/src/modules/platform/idempotency/infrastructure/drizzle-idempotency-store';
import { Uuidv7IdGenerator } from '../../apps/api/src/infrastructure/ids';
import { TENANT_REPLACE_REASON } from '../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-apply';
import { migrateOnce, testAppDatabaseUrl, testOwnerDatabaseUrl } from './harness';

const now = new Date('2026-01-01T10:00:00Z');
const cipher: SecretCipher = {
  encrypt: () => ({ ciphertext: 'fixture', keyId: 'fixture' }),
  decrypt: () => '{}',
} as never;
const plan =
  '{"strategy":"INVENTORY","steps":[{"kind":"ALLOCATE_INVENTORY"}],"revealAfter":"COMPLETION"}';

describe('paid digital fulfillment', () => {
  let owner: DatabaseHandle;
  let app: DatabaseHandle;
  let primary: string;
  const service = new DigitalFulfillmentService(
    new DrizzleDigitalFulfillmentRepository(),
    new DrizzleDigitalOrderStock(),
    { uuid: randomUUID, callbackRef: randomUUID },
    async () => 24,
  );

  beforeAll(async () => {
    const ownerUrl = testOwnerDatabaseUrl();
    await migrateOnce(ownerUrl);
    owner = createDatabase(ownerUrl, 2);
    app = createDatabase(testAppDatabaseUrl(ownerUrl), 3);
    expect(await app.scopeEnforcement()).toBe('enforcing');
    const proposedPrimary = randomUUID();
    await owner.db.execute(sql`
      INSERT INTO tenants (id, kind, slug, display_name)
      VALUES (${proposedPrimary}, 'PRIMARY', 'digital-fulfillment-root', 'Synthetic')
      ON CONFLICT (kind) WHERE kind = 'PRIMARY' DO NOTHING`);
    const result = await owner.db.execute(sql`SELECT id FROM tenants WHERE kind = 'PRIMARY'`);
    primary = (result.rows[0] as { id: string }).id;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
  });

  async function seed(
    quantity: number,
    stock: number,
    fulfillmentPlan = plan,
    starsAmount: bigint | null = null,
    policy = '{}',
    hasPrivateInputs = false,
  ) {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const orderId = randomUUID();
    const paymentId = randomUUID();
    const bot = randomUUID();
    const variant = randomUUID();
    const category = randomUUID();
    const product = randomUUID();
    const line = randomUUID();
    const firstItem = randomUUID();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name)
        VALUES (${tenantId}, 'HOSTED', ${primary}, ${'fixture-' + tenantId}, 'Synthetic')`);
      await tx.execute(sql`INSERT INTO customers (id, tenant_id, telegram_user_id)
        VALUES (${customerId}, ${tenantId}, 1)`);
      await tx.execute(sql`INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
        VALUES (${bot}, ${tenantId}, ${bot}, 'fixture', 'fixture')`);
      await tx.execute(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
        VALUES (${tenantId}, ${category}, 'Synthetic', ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
        VALUES (${tenantId}, ${product}, ${category}, 'Synthetic', ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa,
        price_amount, currency, fulfillment_plan, created_at)
        VALUES (${tenantId}, ${variant}, ${product}, 'Synthetic', 100, 'IRT', ${fulfillmentPlan}::jsonb, ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain,
        state, confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
        subtotal_amount, total_amount, currency, quote)
        VALUES (${orderId}, ${tenantId}, ${customerId}, 'DIGITAL_PRODUCT', 'DIGITAL',
          'PAID', ${now.toISOString()}, ${now.toISOString()}, 'Synthetic', 100, ${quantity},
          ${BigInt(quantity) * 100n}, ${BigInt(quantity) * 100n}, 'IRT', '{}')`);
      await tx.execute(sql`INSERT INTO payments (id, tenant_id, customer_id, order_id, method,
        state, amount, currency, reference, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain)
        VALUES (${paymentId}, ${tenantId}, ${customerId}, ${orderId}, 'GATEWAY', 'CONFIRMED',
          ${BigInt(quantity) * 100n}, 'IRT', ${paymentId}, ${now.toISOString()}, 'TELEGRAM_STARS', 'GATEWAY_CALLBACK',
          ${now.toISOString()}, 'DIGITAL')`);
      await tx.execute(sql`INSERT INTO dp_order_lines (tenant_id, id, order_id, variant_id,
        variant_revision, product_title, variant_title, quantity, unit_price_amount, currency,
        policy, fulfillment_plan, terms_text_hash, bot_instance_id, sales_channel, created_at, stars_amount,
        inputs_ciphertext, inputs_key_id)
        VALUES (${tenantId}, ${line}, ${orderId}, ${variant}, 1, 'Synthetic', 'Synthetic', ${quantity},
          100, 'IRT', ${policy}::jsonb, ${fulfillmentPlan}::jsonb, repeat('a',64), ${bot}, 'TELEGRAM_BOT', ${now.toISOString()}, ${starsAmount},
          ${hasPrivateInputs ? 'fixture' : null}, ${hasPrivateInputs ? 'fixture' : null})`);
      for (let index = 0; index < stock; index += 1) {
        const item = index === 0 ? firstItem : randomUUID();
        await tx.execute(sql`INSERT INTO dp_inventory_items (tenant_id, id, variant_id, state,
          reserved_order_line_id, reserved_until, code_ciphertext, code_key_id, created_at)
          VALUES (${tenantId}, ${item}, ${variant}, 'RESERVED', ${line},
            ${now.toISOString()}::timestamptz + interval '15 minutes', 'fixture', 'fixture', ${now.toISOString()})`);
      }
    });
    const scope = {
      tenantId: tenantId as TenantContext['tenantId'],
      botInstanceId: bot as TenantContext['botInstanceId'],
    };
    return { scope, orderId, paymentId, customerId, firstItem, lineId: line };
  }

  type Fixture = Awaited<ReturnType<typeof seed>>;

  async function manualCase(
    strategy: 'MANUAL' | 'INVENTORY_THEN_MANUAL',
    startedAt = new Date(),
    hasPrivateInputs = false,
  ) {
    const steps = strategy === 'MANUAL' ? [] : [{ kind: 'ALLOCATE_INVENTORY' }];
    const fixture = await seed(
      1,
      strategy === 'MANUAL' ? 0 : 1,
      JSON.stringify({
        strategy,
        revealAfter: 'COMPLETION',
        steps: [...steps, { kind: 'MANUAL_ACTION', instructionsFa: 'مرحلهٔ آزمایشی' }],
      }),
      null,
      '{}',
      hasPrivateInputs,
    );
    const ids = new Uuidv7IdGenerator();
    const stepId = ids.uuid();
    const holder = ids.uuid();
    const reviewer = ids.uuid();
    let instant = startedAt;
    await owner.db.transaction(async (tx) => {
      for (const id of [holder, reviewer]) {
        await tx.execute(sql`INSERT INTO admins
          (id, tenant_id, username, display_name, password_hash, password_updated_at)
          VALUES (${id}, ${fixture.scope.tenantId}, ${id}, 'Synthetic reviewer', 'fixture',
            ${now.toISOString()})`);
      }
      if (strategy === 'INVENTORY_THEN_MANUAL') {
        await tx.execute(sql`UPDATE dp_inventory_items
          SET state='ALLOCATED', reserved_until=NULL, reserved_order_line_id=NULL
          WHERE tenant_id=${fixture.scope.tenantId} AND id=${fixture.firstItem}`);
        await tx.execute(sql`INSERT INTO dp_allocations
          (tenant_id, id, order_line_id, item_id, variant_id, seq, reason, created_at)
          SELECT ${fixture.scope.tenantId}, ${ids.uuid()}, ${fixture.lineId}, id, variant_id, 1, 'SALE',
            ${now.toISOString()} FROM dp_inventory_items WHERE tenant_id=${fixture.scope.tenantId}
            AND id=${fixture.firstItem}`);
      }
      await tx.execute(sql`INSERT INTO dp_order_fulfillments
        (tenant_id, order_id, customer_id, order_line_id, payment_id, state, settled_at)
        VALUES (${fixture.scope.tenantId}, ${fixture.orderId}, ${fixture.customerId},
          ${fixture.lineId}, ${fixture.paymentId}, 'AWAITING_DELIVERY', ${now.toISOString()})`);
      await tx.execute(sql`INSERT INTO dp_manual_steps
        (tenant_id, id, order_id, line_id, payment_id, deadline, created_at, updated_at)
        VALUES (${fixture.scope.tenantId}, ${stepId}, ${fixture.orderId}, ${fixture.lineId},
          ${fixture.paymentId}, ${new Date(startedAt.getTime() + 60 * 60_000).toISOString()},
          ${startedAt.toISOString()}, ${startedAt.toISOString()})`);
    });
    const actor = (id: string): ActorContext => ({
      type: 'WEB_ADMIN',
      id,
      surface: 'WEB',
      label: 'Synthetic operator',
      correlationId: randomUUID() as CorrelationId,
    });
    const permissions = (a: ActorContext) =>
      new Set<PermissionKey>([
        a.id === reviewer ? 'digital.reconcile' : 'digital.fulfillment.manage',
      ]);
    const lane = new ManualFulfillmentService({
      clock: { now: () => instant },
      ids,
      scopeActivity: { scopeIsActive: async () => true },
      uow: new DrizzleUnitOfWork(app.db, UNGATED),
      idempotency: new DrizzleIdempotencyStore(app.db, ids),
      repository: new DrizzleManualFulfillmentRepository(),
      audit: { record: vi.fn() },
      cipher,
      outbox: { write: vi.fn() },
      notifier: { notifyThrough: vi.fn() } as never,
      releaseAllocations: (scope, lineId, at, tx) =>
        new DrizzleDigitalFulfillmentRepository().releaseAllocations(scope, lineId, at, tx),
      opsLog: { record: vi.fn() } as never,
      sessions: { isLive: vi.fn(async () => true) } as never,
      guard: {
        permissionsOf: vi.fn(async (_scope, a: ActorContext) => permissions(a)),
        check: vi.fn(async (_scope, a: ActorContext, permission: PermissionKey) => {
          if (!permissions(a).has(permission))
            throw errors.permissionDenied(
              PLATFORM_ERROR_CODES.PERMISSION_DENIED,
              'Synthetic permission denied',
              { permission },
            );
        }),
        denialEvent: vi.fn(() => ({ code: 'access.permission_denied' })),
      } as never,
    });
    return {
      lane,
      scope: fixture.scope,
      holder: actor(holder),
      reviewer: actor(reviewer),
      stepId,
      fixture,
      advance(ms: number) {
        instant = new Date(startedAt.getTime() + ms);
      },
    };
  }

  it('PR 10 commits a leased manual execution intent before its separate completion', async () => {
    const { lane, scope, holder, stepId, fixture } = await manualCase('MANUAL');
    await expect(
      lane.detail(
        { ...scope, tenantId: randomUUID() as TenantContext['tenantId'] },
        holder,
        stepId,
      ),
    ).rejects.toThrow('unavailable');
    const claim = { action: 'CLAIM', idempotencyKey: 'fixture-claim' };
    const [claimed, replayed] = await Promise.all([
      lane.command(scope, holder, stepId, claim),
      lane.command(scope, holder, stepId, claim),
    ]);
    expect(claimed).toMatchObject({ state: 'CLAIMED', leaseVersion: 1 });
    expect(replayed).toEqual(claimed);
    const started = await lane.command(scope, holder, stepId, {
      action: 'START',
      leaseVersion: 1,
      idempotencyKey: 'fixture-start',
    });
    expect(started).toMatchObject({ state: 'EXECUTING', intent: { state: 'COMMITTED' } });
    expect(
      (
        await owner.db.execute(sql`SELECT state FROM dp_execution_intents
      WHERE tenant_id=${scope.tenantId} AND step_id=${stepId}`)
      ).rows,
    ).toEqual([{ state: 'COMMITTED' }]);
    const intentId = started.intent?.id;
    expect(intentId).toBeDefined();
    const simulate = {
      action: 'COMPLETE',
      leaseVersion: 1,
      intentId,
      delivery: 'نتیجهٔ ساختگی',
      idempotencyKey: 'fixture-simulate',
    };
    await expect(
      lane.command(scope, holder, stepId, { ...simulate, leaseVersion: 2 }),
    ).rejects.toThrow('unavailable');
    const delivered = await lane.command(scope, holder, stepId, simulate);
    expect(delivered).toMatchObject({
      state: 'DELIVERED',
      intent: { id: intentId, state: 'EXECUTED' },
    });
    expect(await lane.command(scope, holder, stepId, simulate)).toEqual(delivered);
    expect(
      (
        await owner.db.execute(sql`SELECT state FROM orders WHERE tenant_id=${scope.tenantId}
      AND id=${fixture.orderId}`)
      ).rows,
    ).toEqual([{ state: 'PAID' }]);
  });

  it('withholds private inputs at lease expiry without another operator command', async () => {
    const { lane, scope, holder, reviewer, stepId, advance } = await manualCase(
      'MANUAL',
      new Date(),
      true,
    );
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    await lane.command(scope, holder, stepId, {
      action: 'START',
      leaseVersion: 1,
      idempotencyKey: 'fixture-start',
    });
    expect(await lane.detail(scope, holder, stepId)).toMatchObject({
      state: 'EXECUTING',
      hasPrivateInputs: true,
      privateInputs: {},
    });
    expect(await lane.detail(scope, reviewer, stepId)).toMatchObject({ privateInputs: null });
    advance(30 * 60_000);
    expect(await lane.detail(scope, holder, stepId)).toMatchObject({
      state: 'EXECUTING',
      hasPrivateInputs: true,
      privateInputs: null,
    });
  });

  it('PR 10 releases an expired claim only with a locked absence of durable intent', async () => {
    const { lane, scope, holder, stepId, advance } = await manualCase('MANUAL');
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    advance(30 * 60_000);
    expect(
      await lane.command(scope, holder, stepId, {
        action: 'START',
        leaseVersion: 1,
        idempotencyKey: 'fixture-expired-start',
      }),
    ).toMatchObject({
      state: 'QUEUED',
      leaseVersion: 1,
      intent: null,
      noIntentOutcome: 'LAPSED_NO_INTENT',
    });
    expect(
      (
        await owner.db.execute(sql`
      SELECT state, release_reason FROM dp_manual_claims
      WHERE tenant_id=${scope.tenantId} AND step_id=${stepId} AND version=1`)
      ).rows,
    ).toEqual([{ state: 'LAPSED', release_reason: null }]);
    expect(
      await lane.command(scope, holder, stepId, {
        action: 'CLAIM',
        idempotencyKey: 'fixture-claim-new',
      }),
    ).toMatchObject({ state: 'CLAIMED', leaseVersion: 2 });
  });

  it('PR 10 lets a reviewer close exact unstarted evidence after the deadline without financial effects', async () => {
    const { lane, scope, holder, reviewer, stepId, fixture, advance } = await manualCase('MANUAL');
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    advance(60 * 60_000);
    const cmd = {
      action: 'RECONCILE_UNSTARTED',
      leaseVersion: 1,
      evidence: 'NO_COMMITTED_INTENT',
      idempotencyKey: 'fixture-close',
    };
    expect(
      await lane.command(scope, holder, stepId, {
        action: 'START',
        leaseVersion: 1,
        idempotencyKey: 'fixture-expired-start',
      }),
    ).toMatchObject({ state: 'RECONCILING', noIntentOutcome: 'LAPSED_NO_INTENT' });
    await expect(lane.command(scope, holder, stepId, cmd)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
    });
    await expect(
      lane.command(scope, reviewer, stepId, { ...cmd, leaseVersion: 2 }),
    ).rejects.toThrow('unavailable');
    const closed = await lane.command(scope, reviewer, stepId, cmd);
    expect(closed).toMatchObject({
      state: 'RECONCILING',
      noIntentOutcome: 'CLOSED_NO_INTENT',
      intent: null,
    });
    expect(await lane.command(scope, reviewer, stepId, cmd)).toEqual(closed);
    await expect(
      lane.command(scope, holder, stepId, {
        action: 'CLAIM',
        idempotencyKey: 'fixture-reassign',
      }),
    ).rejects.toThrow('unavailable');
    expect(
      (
        await owner.db.execute(sql`SELECT id FROM refunds
      WHERE tenant_id=${scope.tenantId} AND payment_id=${fixture.paymentId}`)
      ).rows,
    ).toEqual([]);
  });

  it('PR 10 rejects a backdated live intent when the database clock has passed the deadline', async () => {
    const { lane, scope, holder, stepId } = await manualCase(
      'MANUAL',
      new Date(Date.now() - 2 * 60 * 60_000),
    );
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    await expect(
      lane.command(scope, holder, stepId, {
        action: 'START',
        leaseVersion: 1,
        idempotencyKey: 'fixture-backdated',
      }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    expect(await lane.detail(scope, holder, stepId)).toMatchObject({
      state: 'CLAIMED',
      intent: null,
    });
  });

  it('PR 10 restores terminal evidence only under a confirmed tenant rewrite', async () => {
    const { lane, scope, holder, stepId } = await manualCase('MANUAL');
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    const started = await lane.command(scope, holder, stepId, {
      action: 'START',
      leaseVersion: 1,
      idempotencyKey: 'fixture-start',
    });
    await lane.command(scope, holder, stepId, {
      action: 'COMPLETE',
      leaseVersion: 1,
      intentId: started.intent?.id,
      delivery: 'نتیجهٔ ساختگی',
      idempotencyKey: 'fixture-preserve',
    });
    const historyOf = () =>
      owner.db.execute(sql`
      SELECT to_jsonb(i) AS history FROM dp_execution_intents i
      WHERE tenant_id=${scope.tenantId} AND step_id=${stepId}`);
    const original = (await historyOf()).rows;
    expect(original).toMatchObject([{ history: { state: 'EXECUTED' } }]);
    const history = JSON.stringify(original[0]?.['history']);
    const remove = sql`DELETE FROM dp_execution_intents WHERE tenant_id=${scope.tenantId} AND step_id=${stepId}`;
    const restore = sql`
      INSERT INTO dp_execution_intents
      SELECT * FROM jsonb_populate_record(NULL::dp_execution_intents, ${history}::jsonb)`;
    const requestId = await confirmedTenantReplace(scope);
    const copyReason = 'tenant archive: copy reserved digital rows';
    await expect(
      withSystemScope(TENANT_REPLACE_REASON, () => app.db.execute(remove)),
    ).rejects.toMatchObject({ cause: { code: '23001' } });
    await expect(
      withSystemScope(copyReason, () =>
        app.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('nexa.tenant_rewrite', ${requestId}, true)`);
          await tx.execute(restore);
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await withSystemScope(TENANT_REPLACE_REASON, () =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE tenant_restores
        SET rewrite_xact_id = (pg_current_xact_id()::text)::bigint WHERE id=${requestId}`);
        await tx.execute(sql`SELECT set_config('nexa.tenant_rewrite', ${requestId}, true)`);
        expect((await tx.execute(remove)).rowCount).toBe(1);
        await withSystemScopeIn(tx, copyReason, () => tx.execute(restore));
      }),
    );
    expect((await historyOf()).rows).toEqual(original);
    await finishConfirmedTenantReplace(requestId);
  });

  async function confirmedTenantReplace(scope: TenantContext) {
    const requestId = randomUUID();
    const installationAdmin = new Uuidv7IdGenerator().uuid();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO admins (id, tenant_id, username, display_name, password_hash,
        password_updated_at) VALUES (${installationAdmin}, ${primary}, ${installationAdmin},
        'Synthetic archive owner', 'fixture', now())`);
      await tx.execute(sql`INSERT INTO tenant_restores (id, tenant_id, hosted_tenant_id, mode,
        state, stage, artifact_sha256, requested_by_admin_id, confirm_requested_at, created_at,
        updated_at) VALUES (${requestId}, ${primary}, ${scope.tenantId}, 'REPLACE', 'APPLYING',
        'APPLY', ${'a'.repeat(64)}, ${installationAdmin}, now(), now(), now())`);
    });
    return requestId;
  }

  async function finishConfirmedTenantReplace(requestId: string) {
    const finished = await owner.db.execute(sql`
      UPDATE tenant_restores
      SET state = 'SUCCEEDED', stage = 'DONE', finished_at = now(), updated_at = now()
      WHERE id = ${requestId} AND tenant_id = ${primary} AND state = 'APPLYING'
    `);
    expect(finished.rowCount).toBe(1);
  }

  it('PR 10 holds an expired hybrid execution for separate reconciliation and preserves its stock', async () => {
    const { lane, scope, holder, reviewer, stepId, fixture, advance } =
      await manualCase('INVENTORY_THEN_MANUAL');
    await lane.command(scope, holder, stepId, { action: 'CLAIM', idempotencyKey: 'fixture-claim' });
    const started = await lane.command(scope, holder, stepId, {
      action: 'START',
      leaseVersion: 1,
      idempotencyKey: 'fixture-start',
    });
    const intentId = started.intent?.id;
    advance(30 * 60_000);
    expect(
      await lane.command(scope, holder, stepId, {
        action: 'COMPLETE',
        leaseVersion: 1,
        intentId,
        delivery: 'نتیجهٔ ساختگی',
        idempotencyKey: 'fixture-late',
      }),
    ).toMatchObject({
      state: 'RECONCILING',
      intent: { id: intentId, state: 'UNCERTAIN' },
    });
    const reconcile = {
      action: 'RECONCILE',
      intentId,
      outcome: 'EXECUTED',
      reason: 'شاهد ساختگی معتبر',
      delivery: 'نتیجهٔ ساختگی',
      idempotencyKey: 'fixture-reconcile',
    };
    await expect(lane.command(scope, holder, stepId, reconcile)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
    });
    expect(await lane.command(scope, reviewer, stepId, reconcile)).toMatchObject({
      state: 'DELIVERED',
      intent: { id: intentId, state: 'EXECUTED' },
    });
    expect(
      (
        await owner.db.execute(sql`SELECT state FROM dp_inventory_items
      WHERE tenant_id=${scope.tenantId} AND id=${fixture.firstItem}`)
      ).rows,
    ).toEqual([{ state: 'ALLOCATED' }]);
    expect(
      (
        await owner.db.execute(sql`SELECT id FROM refunds
      WHERE tenant_id=${scope.tenantId} AND payment_id=${fixture.paymentId}`)
      ).rows,
    ).toEqual([]);
  });

  async function settle(
    fixture: Fixture,
    options: { rollback?: boolean; requireRefund?: boolean } = {},
  ) {
    const { scope } = fixture;
    return withDatabaseScope(scope, () =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM payments
          WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.paymentId} FOR UPDATE`);
        await tx.execute(sql`SELECT id FROM orders
          WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.orderId} FOR UPDATE`);
        const outcome = await service.settle(
          scope,
          { ...fixture, now, sellableThrough: now, requireRefund: options.requireRefund === true },
          { tx, scope },
        );
        if (options.rollback) throw new Error('test interruption');
        return outcome;
      }),
    );
  }

  it('persists one warranty claim for a delivered digital line and isolates it from other tenants', async () => {
    const fixture = await seed(2, 2, plan, null, '{"termsFa":"ضمانت کالا","warrantyDays":2}');
    const other = await seed(1, 0);
    const { scope, lineId } = fixture;
    const customerId = fixture.customerId as UserId;
    const repo = new DrizzleDigitalWarrantySubmissionRepository();
    const uow = new DrizzleUnitOfWork(app.db, UNGATED);
    const read = (requestScope: TenantContext, buyer = customerId) =>
      uow.run(requestScope, (tx) => repo.lockOwnedLine(requestScope, buyer, lineId, tx));
    expect((await read(scope))?.deliveredAt).toBeNull();
    expect(await read(other.scope)).toBeNull();
    expect(await read(scope, other.customerId as UserId)).toBeNull();
    expect(await read({ ...scope, botInstanceId: other.scope.botInstanceId })).toBeNull();
    await settle(fixture);
    const facts = await read(scope);
    expect(facts?.deliveredAt).toEqual(now);
    expect(facts && warrantyClaimBlock(facts, now)).toBeNull();

    const insert = (requestScope: TenantContext) =>
      uow.run(requestScope, (tx) =>
        repo.insertIfNoOpenClaim(
          requestScope,
          {
            claimId: randomUUID(),
            state: 'SUBMITTED',
            lineId,
            customerId,
            submittedAt: now,
          },
          tx,
        ),
      );
    expect((await Promise.all([insert(scope), insert(scope)])).sort()).toEqual([false, true]);
    expect((await read(scope))?.hasOpenClaimForLine).toBe(true);
    await expect(insert(other.scope)).rejects.toMatchObject({
      cause: { code: '23503', constraint: 'dp_warranty_claims_line_fk' },
    });
    const countClaims = (requestScope: TenantContext) =>
      uow.run(requestScope, ({ tx }) =>
        tx.execute<{ count: number }>(
          sql`SELECT count(*)::int AS count FROM dp_warranty_claims WHERE order_line_id = ${lineId}`,
        ),
      );
    expect((await countClaims(scope)).rows).toEqual([{ count: 1 }]);
    expect((await countClaims(other.scope)).rows).toEqual([{ count: 0 }]);
    await expect(
      uow.run(scope, ({ tx }) =>
        tx.execute(sql`DELETE FROM dp_warranty_claims WHERE order_line_id = ${lineId}`),
      ),
    ).rejects.toMatchObject({ cause: { code: '23001' } });

    const saved = () =>
      uow.run(scope, ({ tx }) =>
        tx.execute<{ claim: unknown }>(sql`
      SELECT to_jsonb(c) AS claim FROM dp_warranty_claims c
      WHERE tenant_id = ${scope.tenantId} AND order_line_id = ${lineId}`),
      );
    const original = (await saved()).rows;
    expect(original).toHaveLength(1);
    const archived = JSON.stringify(original[0]?.claim);
    const remove = sql`DELETE FROM dp_warranty_claims WHERE tenant_id = ${scope.tenantId} AND order_line_id = ${lineId}`;
    await expect(
      withSystemScope(TENANT_REPLACE_REASON, () => app.db.execute(remove)),
    ).rejects.toMatchObject({ cause: { code: '23001' } });
    const requestId = await confirmedTenantReplace(scope);
    await withSystemScope(TENANT_REPLACE_REASON, () =>
      app.db.transaction(async (tx) => {
        await tx.execute(
          sql`UPDATE tenant_restores SET rewrite_xact_id = (pg_current_xact_id()::text)::bigint WHERE id = ${requestId}`,
        );
        await tx.execute(sql`SELECT set_config('nexa.tenant_rewrite', ${requestId}, true)`);
        expect((await tx.execute(remove)).rowCount).toBe(1);
        await withTenantScopeIn(tx, scope, () =>
          tx.execute(sql`INSERT INTO dp_warranty_claims
        SELECT * FROM jsonb_populate_record(NULL::dp_warranty_claims, ${archived}::jsonb)`),
        );
      }),
    );
    expect((await saved()).rows).toEqual(original);
    await finishConfirmedTenantReplace(requestId);
  });

  async function revealItem(
    fixture: Fixture,
    allocationId: string,
    customerId = fixture.customerId,
  ) {
    const { scope } = fixture;
    return withDatabaseScope(scope, () =>
      app.db.transaction(async (tx) => {
        const item = await new DrizzleDigitalInventory().findDelivered(
          {
            tenantId: scope.tenantId,
            customerId,
            botInstanceId: String(scope.botInstanceId),
            orderId: fixture.orderId,
            allocationId,
            now,
          },
          { tx, scope },
        );
        return item?.id;
      }),
    );
  }

  async function counts(fixture: Fixture) {
    const { scope } = fixture;
    const result = await owner.db.execute(sql`SELECT
      (SELECT count(*)::int FROM dp_allocations WHERE tenant_id = ${scope.tenantId}) AS allocations,
      (SELECT count(*)::int FROM dp_inventory_deliveries WHERE tenant_id = ${scope.tenantId}) AS deliveries,
      (SELECT state FROM dp_order_fulfillments WHERE tenant_id = ${scope.tenantId}) AS fulfillment,
      (SELECT state FROM orders WHERE tenant_id = ${scope.tenantId} AND id = ${fixture.orderId}) AS order_state,
      (SELECT count(*)::int FROM wallet_entries WHERE tenant_id = ${scope.tenantId}) AS wallet`);
    return result.rows[0];
  }

  async function seedRefundAttempt(
    state: 'PLANNED' | 'IN_FLIGHT' = 'PLANNED',
    options: {
      starsAmount?: bigint | null;
      otherBot?: boolean;
      alreadyRefunded?: boolean;
      unplanned?: boolean;
    } = {},
  ) {
    const {
      starsAmount = 40n,
      otherBot = false,
      alreadyRefunded = false,
      unplanned = false,
    } = options;
    const fixture = await seed(1, 0, plan, starsAmount);
    const { scope, paymentId, orderId, customerId } = fixture;
    const refundId = randomUUID();
    const chargeId = randomUUID();
    await expect(settle(fixture, { requireRefund: true })).resolves.toBe('REFUND_REQUESTED');
    await owner.db.transaction(async (tx) => {
      const invoiceBotId = otherBot ? randomUUID() : scope.botInstanceId;
      if (otherBot) {
        await tx.execute(sql`INSERT INTO bot_instances (id, tenant_id, username, token_ciphertext, token_key_id)
          VALUES (${invoiceBotId}, ${scope.tenantId}, ${invoiceBotId}, 'fixture', 'fixture')`);
      }
      await tx.execute(sql`
        INSERT INTO gateway_invoices
          (tenant_id, payment_id, provider, provider_order_id, creation_state, outcome, outcome_at,
           bot_instance_id, provider_charge_id, provider_charge_at, provider_unit, sent_amount,
           conversion_policy, digital_policy_version, provider_status)
        VALUES (${scope.tenantId}, ${paymentId}, 'TELEGRAM_STARS', ${paymentId}, 'CREATE_UNKNOWN',
          'SETTLED', ${now.toISOString()}, ${invoiceBotId}, ${chargeId}, ${now.toISOString()}, 'XTR', 40, 'FIXED_STARS', 1,
          ${alreadyRefunded ? 'refunded_payment' : null})`);
      if (unplanned) return;
      await tx.execute(sql`
        INSERT INTO refunds (tenant_id, id, order_id, payment_id, customer_id, amount, currency, channel, state, reason)
        VALUES (${scope.tenantId}, ${refundId}, ${orderId}, ${paymentId}, ${customerId}, 100, 'IRT',
          'PROVIDER', 'AWAITING_EXTERNAL', 'Synthetic refund hold')`);
      await tx.execute(sql`
        INSERT INTO refund_provider_attempts (tenant_id, refund_id, n, attempt_key, state, request_sent_at, created_at)
        VALUES (${scope.tenantId}, ${refundId}, 1, ${refundId}, ${state},
          ${state === 'PLANNED' ? null : now.toISOString()}::timestamptz, ${now.toISOString()})`);
    });
    const readAttempt = async () =>
      (
        await owner.db
          .execute(sql`SELECT state, request_sent_at = ${now.toISOString()}::timestamptz AS stamped
        FROM refund_provider_attempts
        WHERE tenant_id = ${scope.tenantId} AND refund_id = ${refundId}`)
      ).rows[0];
    const history = async () =>
      (
        await owner.db.execute(sql`
      SELECT a.n, a.state, a.evidence_kind, a.request_sent_at, a.next_action_at,
        a.escalated_at, r.state AS refund_state
      FROM refund_provider_attempts a JOIN refunds r ON r.tenant_id = a.tenant_id AND r.id = a.refund_id
      WHERE a.tenant_id = ${scope.tenantId} AND a.refund_id = ${refundId} ORDER BY a.n`)
      ).rows;
    return { ...fixture, refundId, chargeId, readAttempt, history };
  }

  function refundExecution(
    transport: DigitalRefundAttemptTransport,
    at: Date | (() => Date) = now,
    authorize = vi.fn(async () => true),
    effects: Partial<
      Pick<
        ConstructorParameters<typeof DigitalRefundAttemptExecution>[0],
        'onCompleted' | 'onEscalated' | 'onDefinitiveFailure'
      >
    > = {},
  ) {
    return new DigitalRefundAttemptExecution({
      uow: new DrizzleUnitOfWork(app.db, UNGATED),
      clock: { now: typeof at === 'function' ? at : () => at },
      store: new DrizzleDigitalRefundAttemptStore(),
      scopeActivity: { scopeIsActive: async () => true },
      authorize,
      transport,
      onCompleted: vi.fn(async () => undefined),
      onEscalated: vi.fn(async () => undefined),
      onDefinitiveFailure: vi.fn(async () => undefined),
      ...effects,
    });
  }

  it('PR 8 commits the stamp before the fake provider sees it and never resends a lost response', async () => {
    const fixture = await seedRefundAttempt();
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    let committedAtSend: Awaited<ReturnType<typeof fixture.readAttempt>>;
    const send = vi.fn<DigitalRefundAttemptTransport['send']>(async () => {
      committedAtSend = await fixture.readAttempt();
      throw new Error('simulated lost provider response');
    });
    const transport = refundExecution({ send, read: vi.fn(async () => null) });
    const command = () => transport.dispatch(fixture.scope, actor, fixture.refundId);
    expect(await Promise.all([command(), command()])).toEqual(
      expect.arrayContaining(['HELD', 'UNAVAILABLE']),
    );
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ attemptKey: fixture.refundId, state: 'IN_FLIGHT' }),
      expect.any(AbortSignal),
    );
    expect(committedAtSend).toMatchObject({ state: 'IN_FLIGHT', stamped: true });
    expect(await command()).toBe('UNAVAILABLE');
    expect(await fixture.readAttempt()).toMatchObject({ state: 'UNKNOWN', stamped: true });
    expect(await counts(fixture)).toMatchObject({
      order_state: 'PAID',
      fulfillment: 'REFUND_REQUESTED',
      wallet: 0,
    });
  });

  const atMinute = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

  it('compensates a definitively failed Stars refund once, for the consented original principal', async () => {
    const fixture = await seedRefundAttempt('IN_FLIGHT');
    const unrelated = await seedRefundAttempt();
    const { scope, orderId, refundId, paymentId } = fixture;
    const customerId = fixture.customerId as UserId;
    const adminId = randomUUID();
    await owner.db.execute(sql`
      INSERT INTO admins (id, tenant_id, username, display_name, password_hash, password_updated_at)
      VALUES (${adminId}, ${scope.tenantId}, ${adminId}, 'Synthetic reviewer', 'fixture', now())`);
    const reviewer: ActorContext = {
      type: 'WEB_ADMIN',
      id: adminId,
      label: null,
      surface: 'WEB',
      correlationId: randomUUID() as CorrelationId,
    };
    const customer: ActorContext = {
      ...reviewer,
      type: 'CUSTOMER',
      id: customerId,
      surface: 'TELEGRAM',
    };
    const system = systemJobActor('fixture-refund', randomUUID() as CorrelationId);
    const ids = new Uuidv7IdGenerator();
    const notifications = vi.fn();
    const audit = vi.fn();
    let walletCurrency = 'IRT';
    const desk = new DigitalRefundDeskService({
      repository: new DrizzleDigitalRefundDeskRepository(),
      starsWallet: new DrizzleDigitalRefundAttemptStore(),
      refunds: new DrizzleRefundRepository(app.db),
      wallet: new DrizzleWalletRepository(app.db),
      settings: { valueOf: vi.fn(async () => walletCurrency) } as never,
      idempotency: new DrizzleIdempotencyStore(app.db, ids),
      ids,
      uow: new DrizzleUnitOfWork(app.db, UNGATED),
      clock: { now: () => atMinute(6) },
      scopeActivity: { scopeIsActive: async () => true },
      sessions: { isLive: vi.fn(async () => true) } as never,
      guard: {
        check: vi.fn(async (_scope, actor: ActorContext, permission: PermissionKey) => {
          if (permission === 'digital.refunds.manage' && actor.id !== adminId) {
            throw errors.permissionDenied(
              PLATFORM_ERROR_CODES.PERMISSION_DENIED,
              'Synthetic denial',
              { permission },
            );
          }
        }),
        denialEvent: vi.fn(() => ({ code: 'access.permission_denied' })),
      } as never,
      opsLog: { record: vi.fn() } as never,
      audit: { record: audit },
      outbox: { write: vi.fn() },
      notifier: { notifyThrough: notifications },
    });
    const compensate = (idempotencyKey: string = randomUUID()) =>
      desk.compensateStars(scope, reviewer, {
        orderId,
        providerRefundId: refundId,
        note: 'Synthetic compensation',
        idempotencyKey,
      });
    const observe = vi.fn<DigitalRefundAttemptTransport['read']>();
    const execution = refundExecution({ send: vi.fn(), read: observe }, atMinute(5));
    observe.mockResolvedValueOnce(null);
    expect(await execution.reconcileDue(scope, system, refundId)).toBe('UNVERIFIED');
    expect(await desk.walletConsentOffer(scope, customerId, orderId)).toBeNull();
    await expect(compensate()).rejects.toMatchObject({
      details: { reason: 'STARS_WALLET_UNAVAILABLE' },
    });
    observe.mockImplementation(async ({ charge, attemptKey }) => ({
      kind: 'PROVEN_NOT_EXECUTED',
      charge,
      attemptKey,
      retrySafe: false,
      retryNotBefore: null,
    }));
    expect(
      await refundExecution({ send: vi.fn(), read: observe }, atMinute(15)).reconcileDue(
        scope,
        system,
        refundId,
      ),
    ).toBe('FAILED');
    expect(await desk.walletConsentOffer(unrelated.scope, customerId, orderId)).toBeNull();
    expect(
      await desk.walletConsentOffer(scope, unrelated.customerId as UserId, orderId),
    ).toBeNull();
    walletCurrency = 'IRR';
    expect(await desk.walletConsentOffer(scope, customerId, orderId)).toBeNull();
    walletCurrency = 'IRT';
    expect(await desk.walletConsentOffer(scope, customerId, orderId)).toMatchObject({
      principal: 100n,
      currency: 'IRT',
      consentedAt: null,
    });
    await expect(compensate()).rejects.toMatchObject({
      details: { reason: 'STARS_WALLET_UNAVAILABLE' },
    });
    const consent = { orderId, providerRefundId: refundId, idempotencyKey: randomUUID() };
    await expect(
      desk.consentToStarsWallet(scope, reviewer, customerId, consent),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    await expect(
      desk.consentToStarsWallet(scope, customer, customerId, {
        ...consent,
        providerRefundId: unrelated.refundId,
      }),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    await desk.consentToStarsWallet(scope, customer, customerId, consent);
    await desk.consentToStarsWallet(scope, customer, customerId, consent);
    await expect(
      desk.compensateStars(scope, customer, {
        orderId,
        providerRefundId: refundId,
        note: 'Synthetic denial',
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });

    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const results = await Promise.allSettled([compensate(firstKey), compensate(secondKey)]);
    const winner = results.findIndex((result) => result.status === 'fulfilled');
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await compensate(winner === 0 ? firstKey : secondKey)).toEqual(
      expect.objectContaining({ channel: 'WALLET_CREDIT' }),
    );
    expect(await execution.dispatch(scope, system, refundId)).toBe('UNAVAILABLE');
    await expect(
      desk.consentToStarsWallet(scope, customer, customerId, consent),
    ).resolves.toBeUndefined();
    await expect(
      desk.consentToStarsWallet(scope, customer, customerId, {
        ...consent,
        providerRefundId: unrelated.refundId,
      }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH });
    expect(await counts(fixture)).toMatchObject({ order_state: 'REFUNDED', wallet: 1 });
    const ledger = await owner.db.execute(sql`
      SELECT amount, currency, reason FROM wallet_entries
      WHERE tenant_id = ${scope.tenantId} AND payment_id = ${paymentId}`);
    expect(ledger.rows).toEqual([{ amount: 100n, currency: 'IRT', reason: 'REFUND' }]);
    expect(
      audit.mock.calls.filter(([, , record]) => record.action === 'digital_refund.wallet_consent'),
    ).toHaveLength(1);
    expect(
      audit.mock.calls.filter(
        ([, , record]) =>
          record.action === 'digital_refund.stars_wallet_compensate' && record.result === 'SUCCESS',
      ),
    ).toHaveLength(1);
    expect(notifications).toHaveBeenCalledTimes(1);
  });

  it('PR 8 recovers an in-flight attempt at the approved schedule and completes only matching evidence', async () => {
    const fixture = await seedRefundAttempt('IN_FLIGHT');
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>();
    const onCompleted = vi.fn(async () => undefined);
    let minutes = 4;
    const service = refundExecution({ send, read }, () => atMinute(minutes), undefined, {
      onCompleted,
    });
    const reconcile = () => service.reconcileDue(fixture.scope, actor, fixture.refundId);
    expect(await reconcile()).toBe('UNAVAILABLE');
    expect(read).not.toHaveBeenCalled();

    minutes = 5;
    read.mockResolvedValueOnce(null);
    expect(await reconcile()).toBe('UNVERIFIED');
    expect(await fixture.readAttempt()).toMatchObject({ state: 'UNKNOWN' });
    expect(await reconcile()).toBe('UNAVAILABLE');
    expect(await service.dispatch(fixture.scope, actor, fixture.refundId)).toBe('UNAVAILABLE');

    minutes = 15;
    read.mockImplementationOnce(async ({ charge }) => ({
      kind: 'OUTGOING_TRANSACTION',
      charge: { ...charge, amountMinor: charge.amountMinor + 1n },
    }));
    expect(await reconcile()).toBe('UNVERIFIED');

    minutes = 60;
    read.mockImplementationOnce(async ({ charge }) => ({
      kind: 'OUTGOING_TRANSACTION',
      charge: { ...charge, botInstanceId: randomUUID() },
    }));
    expect(await reconcile()).toBe('UNVERIFIED');

    minutes = 240;
    read.mockImplementation(async ({ charge }) => ({ kind: 'OUTGOING_TRANSACTION', charge }));
    expect(await reconcile()).toBe('COMPLETED');
    expect(await reconcile()).toBe('UNAVAILABLE');
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        charge: expect.objectContaining({
          chargeId: fixture.chargeId,
          amountMinor: 40n,
          currency: 'XTR',
        }),
      }),
      expect.any(AbortSignal),
    );
    expect(send).not.toHaveBeenCalled();
    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(await fixture.history()).toMatchObject([
      { state: 'SUCCEEDED', refund_state: 'COMPLETED', evidence_kind: 'OUTGOING_TRANSACTION' },
    ]);
    expect(await counts(fixture)).toMatchObject({
      order_state: 'REFUNDED',
      fulfillment: 'REFUND_REQUESTED',
      wallet: 0,
    });
  });

  it('commits exact True only for its own attempt and completes each order once', async () => {
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const matched = await seedRefundAttempt();
    const wrong = await seedRefundAttempt();
    const onCompleted = vi.fn(async () => undefined);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>(async ({ charge, attemptKey }) => ({
      kind: 'EXACT_TRUE',
      charge,
      attemptKey: charge.chargeId === wrong.chargeId ? matched.refundId : attemptKey,
    }));
    const service = refundExecution({ send, read: vi.fn(async () => null) }, now, undefined, {
      onCompleted,
    });
    expect(await service.dispatch(wrong.scope, actor, wrong.refundId)).toBe('HELD');
    expect(await service.dispatch(matched.scope, actor, matched.refundId)).toBe('COMPLETED');
    expect(await service.dispatch(matched.scope, actor, matched.refundId)).toBe('UNAVAILABLE');
    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(await matched.history()).toMatchObject([
      { state: 'SUCCEEDED', refund_state: 'COMPLETED', evidence_kind: 'EXACT_TRUE' },
    ]);
    expect(await wrong.history()).toMatchObject([
      { state: 'UNKNOWN', refund_state: 'AWAITING_EXTERNAL', evidence_kind: null },
    ]);
  });

  it('takes authoritative read-only evidence for a provider-refunded hint without inventing a send', async () => {
    const fixture = await seedRefundAttempt('PLANNED', { alreadyRefunded: true });
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>(async ({ charge }) => ({
      kind: 'OUTGOING_TRANSACTION',
      charge,
    }));
    const service = refundExecution({ send, read }, atMinute(5));
    expect(await service.dispatch(fixture.scope, actor, fixture.refundId)).toBe('UNAVAILABLE');
    expect(await service.reconcileDue(fixture.scope, actor, fixture.refundId)).toBe('COMPLETED');
    expect(send).not.toHaveBeenCalled();
    expect(await fixture.history()).toMatchObject([
      {
        state: 'SUCCEEDED',
        request_sent_at: null,
        refund_state: 'COMPLETED',
        evidence_kind: 'OUTGOING_TRANSACTION',
      },
    ]);
  });

  it('honors provider delays, the 15/60 minute floors, and a hard limit of three external executions', async () => {
    const fixture = await seedRefundAttempt();
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    let minutes = 0;
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>(
      async ({ charge, n, attemptKey }) => ({
        kind: 'PROVEN_NOT_EXECUTED',
        charge,
        attemptKey,
        retrySafe: true,
        retryNotBefore: n === 1 ? atMinute(20) : null,
      }),
    );
    const onDefinitiveFailure = vi.fn(async () => undefined);
    const service = refundExecution({ send, read }, () => atMinute(minutes), undefined, {
      onDefinitiveFailure,
    });
    const dispatch = () => service.dispatch(fixture.scope, actor, fixture.refundId);
    const reconcile = () => service.reconcileDue(fixture.scope, actor, fixture.refundId);
    expect(await dispatch()).toBe('HELD');
    minutes = 5;
    expect(await reconcile()).toBe('RETRY_PLANNED');
    minutes = 19;
    expect(await dispatch()).toBe('UNAVAILABLE');
    minutes = 20;
    expect(await dispatch()).toBe('HELD');
    minutes = 25;
    expect(await reconcile()).toBe('RETRY_PLANNED');
    minutes = 79;
    expect(await dispatch()).toBe('UNAVAILABLE');
    minutes = 80;
    expect(await dispatch()).toBe('HELD');
    minutes = 85;
    expect(await reconcile()).toBe('FAILED');
    expect(await dispatch()).toBe('UNAVAILABLE');
    expect(send).toHaveBeenCalledTimes(3);
    expect(onDefinitiveFailure).toHaveBeenCalledTimes(1);
    expect(await fixture.history()).toMatchObject(
      [1, 2, 3].map((n) => ({
        n,
        state: 'FAILED',
        evidence_kind: 'PROVEN_NOT_EXECUTED',
        refund_state: 'FAILED',
      })),
    );
    expect(await counts(fixture)).toMatchObject({
      order_state: 'PAID',
      fulfillment: 'REFUND_REQUESTED',
      wallet: 0,
    });
  });

  it('plans, sends and verifies the refund of a charge that has no recorded date', async () => {
    const fixture = await seedRefundAttempt('PLANNED', { unplanned: true });
    await owner.db.execute(sql`UPDATE payments SET created_at = ${now.toISOString()}
      WHERE id = ${fixture.paymentId}`);
    await owner.db.execute(sql`ALTER TABLE gateway_invoices DISABLE TRIGGER USER`);
    await owner.db.execute(sql`UPDATE gateway_invoices SET provider_charge_at = NULL
      WHERE payment_id = ${fixture.paymentId}`);
    await owner.db.execute(sql`ALTER TABLE gateway_invoices ENABLE TRIGGER USER`);
    const planned = await new DrizzleUnitOfWork(app.db, UNGATED).run(fixture.scope, (tx) =>
      new DrizzleDigitalRefundAttemptStore().plan(
        fixture.scope,
        fixture.orderId,
        { refundId: fixture.refundId, attemptKey: randomUUID() },
        now,
        tx,
      ),
    );
    expect(planned).toEqual({ refundId: fixture.refundId, created: true });
    const send = vi.fn<DigitalRefundAttemptTransport['send']>(async () => undefined);
    const read = vi.fn<DigitalRefundAttemptTransport['read']>(async ({ charge }) => ({
      kind: 'OUTGOING_TRANSACTION',
      charge,
    }));
    let minutes = 0;
    const service = refundExecution({ send, read }, () => atMinute(minutes));
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    expect(await service.dispatch(fixture.scope, actor, fixture.refundId)).toBe('HELD');
    const charge = send.mock.calls[0]?.[0].charge;
    expect(charge?.chargeId).toBe(fixture.chargeId);
    expect(charge?.chargeAt.getTime()).toBeLessThan(now.getTime());
    minutes = 5;
    expect(await service.reconcileDue(fixture.scope, actor, fixture.refundId)).toBe('COMPLETED');
    expect(await counts(fixture)).toMatchObject({ order_state: 'REFUNDED', wallet: 0 });
  });

  it('lists only due read work, retaining a read-only route for a pre-send refunded hint', async () => {
    const planned = await seedRefundAttempt();
    const interrupted = await seedRefundAttempt('IN_FLIGHT');
    const hint = await seedRefundAttempt('PLANNED', { alreadyRefunded: true });
    const store = new DrizzleDigitalRefundAttemptStore();
    const uow = new DrizzleUnitOfWork(app.db, UNGATED);
    const due = (scope: TenantContext, minutes: number) =>
      uow.run(scope, (tx) => store.findDue(scope, atMinute(minutes), 4, tx));
    expect(await due(planned.scope, 10)).toEqual([]);
    expect(await due(interrupted.scope, 4)).toEqual([]);
    expect(await due(interrupted.scope, 5)).toEqual([
      { refundId: interrupted.refundId, state: 'IN_FLIGHT' },
    ]);
    expect(await due(hint.scope, 5)).toEqual([{ refundId: hint.refundId, state: 'UNKNOWN' }]);
  });

  it('escalates unresolved attempts at 24 hours without another external read or transfer', async () => {
    const fixture = await seedRefundAttempt('IN_FLIGHT');
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>();
    const onEscalated = vi.fn(async () => undefined);
    const service = refundExecution({ send, read }, atMinute(24 * 60), undefined, { onEscalated });
    expect(await service.reconcileDue(fixture.scope, actor, fixture.refundId)).toBe('ESCALATED');
    expect(await service.reconcileDue(fixture.scope, actor, fixture.refundId)).toBe('UNAVAILABLE');
    expect(onEscalated).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    const history = await fixture.history();
    expect(history).toMatchObject([{ state: 'UNKNOWN', refund_state: 'AWAITING_EXTERNAL' }]);
    expect(Date.parse(String(history[0]?.escalated_at))).toBe(atMinute(24 * 60).getTime());
    expect(await counts(fixture)).toMatchObject({
      order_state: 'PAID',
      fulfillment: 'REFUND_REQUESTED',
      wallet: 0,
    });
  });

  it('plans one automatic provider obligation when two commands race on an exact paid order', async () => {
    const fixture = await seedRefundAttempt('PLANNED', { unplanned: true });
    const store = new DrizzleDigitalRefundAttemptStore();
    const uow = new DrizzleUnitOfWork(app.db, UNGATED);
    const plan = (refundId: string) =>
      uow.run(fixture.scope, (tx) =>
        store.plan(fixture.scope, fixture.orderId, { refundId, attemptKey: refundId }, now, tx),
      );
    const results = await Promise.all([plan(fixture.refundId), plan(randomUUID())]);
    const created = results.find((result) => result?.created);
    expect(created).toBeDefined();
    expect(results).toContainEqual({ refundId: created?.refundId, created: false });
    expect(results.filter((result) => result?.created)).toHaveLength(1);
  });

  it.each([
    { mismatch: 'no frozen Stars amount', options: { starsAmount: null } },
    { mismatch: 'a different frozen Stars amount', options: { starsAmount: 41n } },
    { mismatch: 'a different bot in the same tenant', options: { otherBot: true } },
  ])('PR 8 fences $mismatch before dispatch or reconciliation', async ({ options }) => {
    const planned = await seedRefundAttempt('PLANNED', options);
    const interrupted = await seedRefundAttempt('IN_FLIGHT', options);
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>();
    const execution = refundExecution({ send, read }, new Date(now.getTime() + 60_000));

    // A tenant-wide operator scope must still enforce the bot bound to the order line.
    expect(
      await execution.dispatch({ ...planned.scope, botInstanceId: null }, actor, planned.refundId),
    ).toBe('UNAVAILABLE');
    expect(
      await execution.reconcile(
        { ...interrupted.scope, botInstanceId: null },
        actor,
        interrupted.refundId,
      ),
    ).toBe('UNAVAILABLE');
    expect(send).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(await planned.readAttempt()).toMatchObject({ state: 'PLANNED', stamped: null });
    expect(await interrupted.readAttempt()).toMatchObject({ state: 'IN_FLIGHT', stamped: true });
  });

  it('PR 8 refuses to claim or query a stopped bot from tenant-wide scope', async () => {
    const planned = await seedRefundAttempt();
    const interrupted = await seedRefundAttempt('IN_FLIGHT');
    for (const { scope } of [planned, interrupted]) {
      await owner.db.execute(sql`UPDATE bot_instances SET status = 'STOPPED'
        WHERE tenant_id = ${scope.tenantId} AND id = ${scope.botInstanceId}`);
    }
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const read = vi.fn<DigitalRefundAttemptTransport['read']>();
    const execution = refundExecution({ send, read }, new Date(now.getTime() + 60_000));
    expect(
      await execution.dispatch({ ...planned.scope, botInstanceId: null }, actor, planned.refundId),
    ).toBe('UNAVAILABLE');
    expect(
      await execution.reconcile(
        { ...interrupted.scope, botInstanceId: null },
        actor,
        interrupted.refundId,
      ),
    ).toBe('UNAVAILABLE');
    expect(send).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(await planned.readAttempt()).toMatchObject({ state: 'PLANNED' });
    expect(await interrupted.readAttempt()).toMatchObject({ state: 'IN_FLIGHT' });
  });

  it('PR 8 waits for the invoice without locking its payment or order first', async () => {
    const { scope, paymentId, orderId, refundId } = await seedRefundAttempt();
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const send = vi.fn<DigitalRefundAttemptTransport['send']>();
    const execution = refundExecution({ send, read: vi.fn(async () => null) });
    let dispatch: ReturnType<typeof execution.dispatch> | undefined;
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT payment_id FROM gateway_invoices
          WHERE tenant_id = ${scope.tenantId} AND payment_id = ${paymentId} FOR UPDATE`);
        const [holder] = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))
          .rows;
        if (holder === undefined) throw new Error('Missing fixture database blocker.');
        dispatch = execution.dispatch(scope, actor, refundId);
        await vi.waitFor(async () => {
          const [row] = (
            await owner.db.execute(sql`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE ${holder.pid} = ANY(pg_blocking_pids(pid))
          ) AS blocked`)
          ).rows;
          expect(row).toEqual({ blocked: true });
        });
        expect(send).not.toHaveBeenCalled();
        await tx.execute(sql`SELECT id FROM payments
          WHERE tenant_id = ${scope.tenantId} AND id = ${paymentId} FOR UPDATE NOWAIT`);
        await tx.execute(sql`SELECT id FROM orders
          WHERE tenant_id = ${scope.tenantId} AND id = ${orderId} FOR UPDATE NOWAIT`);
      });
    } finally {
      await expect(dispatch).resolves.toBe('HELD');
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('PR 8 refuses cross-tenant and unauthorized access before contacting the fake provider', async () => {
    const fixture = await seedRefundAttempt();
    const otherScope = (await seed(1, 0)).scope;
    const actor = systemJobActor('synthetic-refund', randomUUID() as CorrelationId);
    const transport = {
      send: vi.fn<DigitalRefundAttemptTransport['send']>(),
      read: vi.fn<DigitalRefundAttemptTransport['read']>(),
    };
    const authorized = refundExecution(transport);
    const unauthenticated = refundExecution(
      transport,
      now,
      vi.fn(async () => false),
    );
    expect(await authorized.dispatch(otherScope, actor, fixture.refundId)).toBe('UNAVAILABLE');
    expect(await unauthenticated.dispatch(fixture.scope, actor, fixture.refundId)).toBe(
      'UNAVAILABLE',
    );
    expect(await unauthenticated.reconcile(fixture.scope, actor, fixture.refundId)).toBe(
      'UNAVAILABLE',
    );
    expect(transport.send).not.toHaveBeenCalled();
    expect(transport.read).not.toHaveBeenCalled();
    expect(await fixture.readAttempt()).toMatchObject({ state: 'PLANNED', stamped: null });
  });

  it('allocates the full quantity once on concurrent settlement and grants separate delivery entitlements', async () => {
    const fixture = await seed(2, 2);
    expect(await Promise.all([settle(fixture), settle(fixture)])).toEqual([
      'DELIVERED',
      'DELIVERED',
    ]);
    const allocations = await owner.db.execute<{ id: string }>(sql`SELECT id FROM dp_allocations
      WHERE tenant_id = ${fixture.scope.tenantId} AND item_id = ${fixture.firstItem}`);
    const allocationId = allocations.rows[0]?.id;
    expect(allocationId).toBeDefined();
    await expect(revealItem(fixture, String(allocationId))).resolves.toBe(fixture.firstItem);
    await expect(revealItem(fixture, String(allocationId))).resolves.toBe(fixture.firstItem);
    await expect(revealItem(fixture, String(allocationId), randomUUID())).resolves.toBeUndefined();
    expect(await counts(fixture)).toEqual({
      allocations: 2,
      deliveries: 2,
      fulfillment: 'DELIVERED',
      order_state: 'PAID',
      wallet: 0,
    });
  });

  it('rolls back allocation, fulfillment and delivery together, then retries safely', async () => {
    const fixture = await seed(1, 1);
    await expect(settle(fixture, { rollback: true })).rejects.toThrow('test interruption');
    expect(await counts(fixture)).toMatchObject({
      allocations: 0,
      deliveries: 0,
      fulfillment: null,
    });
    await expect(settle(fixture)).resolves.toBe('DELIVERED');
    expect(await counts(fixture)).toMatchObject({ allocations: 1, deliveries: 1 });
  });

  it('requires the scoped system path even for a tenant writing its own fulfillment fact', async () => {
    const fixture = await seed(1, 0);
    await expect(
      withDatabaseScope(fixture.scope, () =>
        app.withClient((client) =>
          client.query(
            `INSERT INTO dp_order_fulfillments (tenant_id, order_id, customer_id,
               order_line_id, payment_id, state, settled_at)
             VALUES ($1, $2, $3, $4, $5, 'REFUND_REQUESTED', $6)`,
            [
              fixture.scope.tenantId,
              fixture.orderId,
              fixture.customerId,
              fixture.lineId,
              fixture.paymentId,
              now,
            ],
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await counts(fixture)).toMatchObject({ fulfillment: null });
  });

  it('refuses to complete another tenant’s paid order from a tenant-bound transaction', async () => {
    const customer = await seed(1, 0);
    const other = await seed(1, 0);
    const repository = new DrizzleDigitalFulfillmentRepository();
    await expect(
      withDatabaseScope(other.scope, () =>
        app.db.transaction((tx) =>
          repository.complete(
            customer.scope,
            {
              ...customer,
              outcome: 'REFUND_REQUESTED',
              deliveredAllocationIds: [],
              manualStep: null,
              now,
            },
            { tx, scope: other.scope },
          ),
        ),
      ),
    ).rejects.toThrow('Digital fulfillment transaction scope mismatch.');
    expect(await counts(customer)).toMatchObject({ fulfillment: null, deliveries: 0 });
  });

  it('rejects a confirmed payment for another digital order of the same tenant and customer', async () => {
    const fixture = await seed(1, 0);
    const otherOrderId = randomUUID();
    const otherPaymentId = randomUUID();
    const { tenantId } = fixture.scope;
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO orders (id, tenant_id, customer_id, purpose, business_domain,
        state, confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
        subtotal_amount, total_amount, currency, quote)
        SELECT ${otherOrderId}, tenant_id, customer_id, purpose, business_domain, state,
          confirmed_at, settled_at, line_title, line_unit_price_amount, line_quantity,
          subtotal_amount, total_amount, currency, quote FROM orders
        WHERE tenant_id = ${tenantId} AND id = ${fixture.orderId}`);
      await tx.execute(sql`INSERT INTO payments (id, tenant_id, customer_id, order_id, method, state,
        amount, currency, reference, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain)
        SELECT ${otherPaymentId}, tenant_id, customer_id, ${otherOrderId}, method, state, amount,
          currency, ${otherPaymentId}, expires_at, gateway_provider, evidence_kind, confirmed_at, business_domain
        FROM payments WHERE tenant_id = ${tenantId} AND id = ${fixture.paymentId}`);
    });
    await expect(
      owner.withClient((client) =>
        client.query(
          `INSERT INTO dp_order_fulfillments (tenant_id, order_id, customer_id,
             order_line_id, payment_id, state, settled_at)
           VALUES ($1, $2, $3, $4, $5, 'REFUND_REQUESTED', $6)`,
          [tenantId, fixture.orderId, fixture.customerId, fixture.lineId, otherPaymentId, now],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'Digital fulfillment must reference its own payment and order line',
    });
    expect(await counts(fixture)).toMatchObject({ fulfillment: null });
  });

  it('records an authoritative late charge as refund-requested even with sellable stock', async () => {
    const fixture = await seed(1, 1);
    await expect(settle(fixture, { requireRefund: true })).resolves.toBe('REFUND_REQUESTED');
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    expect(await counts(fixture)).toMatchObject({
      allocations: 0,
      deliveries: 0,
      fulfillment: 'REFUND_REQUESTED',
      order_state: 'PAID',
      wallet: 0,
    });
  });

  it('queues a hand-made order for its operator, and one nobody can carry out for its refund', async () => {
    const manual = JSON.stringify({
      strategy: 'MANUAL',
      steps: [{ kind: 'MANUAL_ACTION', instructionsFa: 'آزمایشی' }],
      revealAfter: 'COMPLETION',
    });
    for (const [plan, outcome, steps] of [
      [manual, 'AWAITING_DELIVERY', 1],
      ['{"strategy":"UNKNOWN","steps":[],"revealAfter":"COMPLETION"}', 'REFUND_REQUESTED', 0],
    ] as const) {
      const fixture = await seed(1, 1, plan);
      await expect(settle(fixture)).resolves.toBe(outcome);
      await expect(settle(fixture)).resolves.toBe(outcome);
      expect(await counts(fixture)).toMatchObject({
        allocations: 0,
        deliveries: 0,
        fulfillment: outcome,
        order_state: 'PAID',
      });
      const queued = await owner.db.execute(sql`SELECT state FROM dp_manual_steps
        WHERE tenant_id = ${fixture.scope.tenantId}`);
      expect(queued.rows).toHaveLength(steps);
    }
  });

  it('keeps a paid refund obligation without partial allocations or wallet credit', async () => {
    const fixture = await seed(2, 1);
    const peer = await seed(1, 1);
    await expect(settle({ ...fixture, customerId: peer.customerId })).rejects.toThrow(
      'requires the confirmed payment and its paid order',
    );
    await expect(settle({ ...fixture, scope: peer.scope })).rejects.toThrow(
      'requires the confirmed payment and its paid order',
    );
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    await expect(settle(fixture)).resolves.toBe('REFUND_REQUESTED');
    expect(await counts(fixture)).toEqual({
      allocations: 0,
      deliveries: 0,
      fulfillment: 'REFUND_REQUESTED',
      order_state: 'PAID',
      wallet: 0,
    });
    expect(await counts(peer)).toMatchObject({ allocations: 0, deliveries: 0, fulfillment: null });
  });
});
