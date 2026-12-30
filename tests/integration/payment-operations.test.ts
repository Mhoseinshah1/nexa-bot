import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PAYMENT_OPS_QUEUES,
  classifyListSearch,
  isNexaError,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PaymentGatewayProvider,
  type PaymentId,
  type PaymentOpsQueue,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import {
  reconcilableNow,
  reconciliationVocabularies,
} from '../../apps/api/src/modules/commerce/payments/domain/gateway-reconciliation';
import { DrizzlePaymentRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-payment.repository';
import { DrizzlePaymentAttentionReader } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-payment-attention.reader';
import { paymentOpsQueueCondition } from '../../apps/api/src/modules/commerce/payments/infrastructure/payment-ops-queue-sql';
import { schema } from '../../apps/api/src/infrastructure/persistence/schema';
import { DrizzleGatewayInvoiceRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-gateway-invoice.repository';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * The Payment Operations Center against a real PostgreSQL (program §10,
 * `docs/payment-operations-center.md`).
 *
 * Rows are written directly, in the shapes the lanes write, so each queue's predicate is
 * tested on the exact record it reads — across providers, across tenants, at the window's
 * edges and through pagination. The NOWPayments file runs the same queues over the REAL
 * lane (duplicate callbacks, a partial payment, a late completion); this one proves the
 * predicates, the counts and the authority.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;
const BOT_B = SEED_IDS.botB1 as BotInstanceId;

const system = (id: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'test',
  surface: 'TELEGRAM',
  correlationId: id as CorrelationId,
});

type Row = Record<string, unknown>;

describe('the Payment Operations Center', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let customerA: UserId;
  let customerB: UserId;
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    seq = 0;
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-ops', roleKeys: ['owner'] }),
    );
    customerA = (
      await ctx.container.customers.resolveFromUpdate(tenantA, system('ra'), {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-ops-a',
        telegramUserId: '7100001',
        from: { id: 7100001, first_name: 'آرش' },
        botInstanceId: BOT_A,
      })
    ).customer.id;
    customerB = (
      await ctx.container.customers.resolveFromUpdate(tenantB, system('rb'), {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-ops-b',
        telegramUserId: '7200002',
        from: { id: 7200002, first_name: 'بهار' },
        botInstanceId: BOT_B,
      })
    ).customer.id;
  });

  const exec = async (query: ReturnType<typeof sql>) => ctx.container.database.db.execute(query);

  function insertRow(table: string, row: Row) {
    const columns = Object.keys(row);
    return exec(
      sql`INSERT INTO ${sql.raw(table)} (${sql.raw(columns.join(', '))}) VALUES (${sql.join(
        columns.map((column) => sql`${row[column]}`),
        sql`, `,
      )})`,
    );
  }

  /** A payment as a lane writes it. `state` defaults to PENDING. */
  async function payment(options: {
    scope?: TenantContext;
    provider?: PaymentGatewayProvider | null;
    method?: 'GATEWAY' | 'MANUAL_TRANSFER' | 'WALLET';
    state?: 'PENDING' | 'UNKNOWN' | 'CONFIRMED' | 'FAILED';
    createdAt?: Date;
    id?: string;
  }): Promise<PaymentId> {
    seq += 1;
    const scope = options.scope ?? tenantA;
    const id = options.id ?? ctx.container.ids.uuid();
    const createdAt = options.createdAt ?? new Date(Date.now() - 10 * 60_000);
    const provider = options.provider === undefined ? 'TONPAYS' : options.provider;
    const method =
      options.method ??
      (provider === null
        ? 'WALLET'
        : provider === 'MANUAL_TRANSFER'
          ? 'MANUAL_TRANSFER'
          : 'GATEWAY');
    const state = options.state ?? 'PENDING';
    const row: Row = {
      id,
      tenant_id: scope.tenantId,
      customer_id: scope === tenantB ? customerB : customerA,
      method,
      state,
      amount: 250000,
      currency: 'IRT',
      reference: `ops-${String(seq)}-${id.slice(-6)}`,
      gateway_provider: provider,
      created_at: createdAt,
      updated_at: createdAt,
    };
    if (state === 'PENDING' || state === 'UNKNOWN') {
      row.expires_at = new Date(createdAt.getTime() + 70 * 60_000);
    }
    if (state === 'CONFIRMED') {
      row.confirmed_at = createdAt;
      row.evidence_kind = method === 'WALLET' ? 'WALLET_DEBIT' : 'GATEWAY_CALLBACK';
    }
    if (state === 'FAILED') row.resolved_at = createdAt;
    await insertRow('payments', row);
    return id as PaymentId;
  }

  /** The gateway side of a payment, in the provider's own unit and shape. */
  async function invoice(paymentId: string, provider: PaymentGatewayProvider, extra: Row = {}) {
    seq += 1;
    const base: Row = {
      payment_id: paymentId,
      tenant_id: extra.tenant_id ?? tenantA.tenantId,
      provider,
      provider_order_id: `${String(1_000_000_000 + seq)}`,
      creation_state: 'CREATED',
      provider_invoice_id: `inv-${String(seq)}`,
      created_invoice_at: new Date(),
      provider_unit: 'IRT',
      sent_amount: 250000,
    };
    if (provider === 'CENTRALPAY') base.provider_user_id = String(2_000_000_000 + seq);
    if (provider === 'TONPAYS_TELEGRAM') base.bot_instance_id = BOT_A;
    if (provider === 'TONPAYS_V2') {
      Object.assign(base, {
        provider_unit: 'IRR',
        provider_order_id: `NX${seq.toString(16).padStart(18, '0')}`,
        provider_user_id: String(2_000_000_000 + seq),
        tonpays_v2_mode: { mode: 'hosted' },
      });
    }
    // A TetraPay attempt is billed in RIAL with no bot (`gateway_invoices_tetrapay_check`).
    if (provider === 'TETRAPAY') base.provider_unit = 'IRR';
    // A custom attempt is billed in RIAL to the bridge it was created against, under Nexa's own
    // `cg_` invoice id and the customer's opaque number (`gateway_invoices_custom_check`).
    if (provider === 'CUSTOM') {
      Object.assign(base, {
        provider_unit: 'IRR',
        provider_order_id: `cg_${String(seq).padStart(26, '0')}`,
        provider_user_id: String(2_000_000_000 + seq),
        endpoint_base_url: 'https://bridge.example.test',
      });
    }
    if (provider === 'NOWPAYMENTS') {
      Object.assign(base, {
        provider_unit: 'USD',
        sent_amount: 10,
        conversion_policy: 'CENTRAL_FX',
        fx_quote_id: `q-${String(seq)}`,
        fx_source: 'WALLEX',
        fx_base_asset: 'USDT',
        fx_quote_currency: 'IRT',
        fx_rate_mantissa: 103500,
        fx_rate_scale: 0,
        fx_fetched_at: new Date(),
        fx_quote_state: 'FRESH',
        fx_policy_version: 1,
        fx_unit_ratio_mantissa: 1,
        fx_unit_ratio_scale: 0,
        fx_effective_rate_numerator: 103500,
        fx_effective_rate_denominator: 1,
      });
    }
    await insertRow('gateway_invoices', { ...base, ...extra });
  }

  const ops = () => ctx.container.paymentOperations;

  async function listed(
    queue: PaymentOpsQueue,
    scope: TenantContext = tenantA,
    actor: ActorContext = owner,
  ): Promise<string[]> {
    const ids: string[] = [];
    let page = await ops().list(scope, actor, { limit: 100, search: { queue } }, {});
    ids.push(...page.items.map((item) => item.id));
    while (page.nextCursor !== null) {
      page = await ops().list(
        scope,
        actor,
        { limit: 100, cursor: page.nextCursor, search: { queue } },
        {},
      );
      ids.push(...page.items.map((item) => item.id));
    }
    return ids.sort();
  }

  const refused = async (work: () => Promise<unknown>) => {
    const error = await work().then(
      () => null,
      (caught: unknown) => caught,
    );
    if (error === null) throw new Error('the call was allowed');
    return error;
  };

  // -----------------------------------------------------------------------------------

  async function createV2Account() {
    await exec(sql`INSERT INTO payment_gateways (tenant_id, provider, status)
      VALUES (${tenantA.tenantId}, 'TONPAYS_V2', 'DISABLED') ON CONFLICT DO NOTHING`);
    await ctx.container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: 'ops-matrix-tonpays-v2-account',
      provider: 'TONPAYS_V2',
      apiKey: 'tpk_fixture_ops_matrix',
    });
    const [v2Account] = (
      await exec(sql`SELECT id FROM payment_gateway_credentials
        WHERE tenant_id = ${tenantA.tenantId} AND provider = 'TONPAYS_V2'`)
    ).rows;
    if (v2Account === undefined) throw new Error('Expected the synthetic TonPays V2 account.');

    return v2Account;
  }

  it('requires bound terminal evidence for historical V2 amounts and rejects stale or partial claims', async () => {
    const account = await createV2Account();
    const at = new Date();
    for (const reason of [
      'other',
      'underpaid',
      'stale',
      'missing',
      'partial',
      'overpaid',
      'refund',
    ]) {
      const id = await payment({ provider: 'TONPAYS_V2', state: 'UNKNOWN' });
      await invoice(id, 'TONPAYS_V2', {
        tonpays_v2_account_id: account.id,
        provider_status: reason === 'partial' ? 'need_action_less' : 'rejected',
        provider_paid: false,
        last_inquiry_at: at,
        last_successful_inquiry_at: at,
        outcome: 'UNSUCCESSFUL',
        outcome_at: at,
        tonpays_v2_paid_amount: 55156,
        tonpays_v2_overpayment_amount: reason === 'overpaid' ? 100 : null,
        tonpays_v2_refund_url: reason === 'refund' ? 'https://pay.tonpays.org/synthetic' : null,
        last_webhook_at: reason === 'stale' ? new Date(+at + 5000) : null,
      });
      if (reason !== 'missing')
        await insertRow('gateway_invoice_provider_facts', {
          tenant_id: tenantA.tenantId,
          payment_id: id,
          observed_at: at,
          reject_reasons: JSON.stringify([reason === 'underpaid' ? reason : 'other']),
        });
      const service = ctx.container.payments;
      const options = await service.operationOptions(tenantA, owner, [
        await service.get(tenantA, owner, id),
      ]);
      expect(options.get(id)).not.toContain('REFRESH');
      expect((await listed('NEEDS_RECONCILIATION')).includes(id)).toBe(reason === 'other');
      await expect(
        service.reinquireGatewayPayment(tenantA, owner, id, {
          idempotencyKey: 'ops-ask-' + reason,
        }),
      ).rejects.toThrow();
      const resolve = () =>
        service.reconcileGatewayPayment(tenantA, owner, id, {
          to: 'FAILED',
          note: null,
          idempotencyKey: 'ops-v2-' + reason,
        });
      if (reason === 'other') {
        expect((await resolve()).state).toBe('FAILED');
        expect(
          (await exec(sql`SELECT kind FROM customer_notifications WHERE subject_id=${id}`)).rows,
        ).toEqual([]);
        expect(
          (await exec(sql`SELECT reason FROM wallet_entries WHERE payment_id=${id}`)).rows,
        ).toEqual([]);
        await service.operate(tenantA, owner, id, {
          operation: 'ARCHIVE',
          confirmed: true,
          idempotencyKey: 'archive-other',
        });
        const archived = async () =>
          (await ops().list(tenantA, owner, { search: { workspace: 'archived' } }, {})).items;
        expect(await archived()).toHaveLength(1);
        await exec(sql`
          INSERT INTO tonpays_v2_callback_inbox
            (tenant_id, provider_account_id, delivery_id, event, invoice_id, order_id, payer,
             currency, request_amount, final_amount, paid_amount, payer_fee_amount, merchant_fee_amount,
             provider_created_at, provider_updated_at, evidence_digest, received_at, next_attempt_at)
          SELECT tenant_id, tonpays_v2_account_id, 'approval-after-archive', 'invoice.approved',
            provider_invoice_id, provider_order_id, provider_user_id, 'IRR', sent_amount, sent_amount,
            sent_amount, 0, 0, now(), now(), ${'a'.repeat(64)}, now(), now()
          FROM gateway_invoices WHERE payment_id=${id}`);
        expect(await archived()).toEqual([]);
      } else {
        await expect(resolve()).rejects.toThrow();
        expect((await service.get(tenantA, owner, id)).state).toBe('UNKNOWN');
      }
    }
  });

  it('F-01 archives a lost create recovered by an authenticated, terminal unpaid inquiry', async () => {
    const account = await createV2Account();
    const id = await payment({ provider: 'TONPAYS_V2', state: 'FAILED' });
    const at = new Date();
    // A prior worker adopted the ID by inquiry but retained the original creation state.
    await invoice(id, 'TONPAYS_V2', {
      creation_state: 'CREATE_UNKNOWN',
      creation_sent_at: new Date(+at - 60_000),
      created_invoice_at: null,
      tonpays_v2_account_id: account.id,
      provider_status: 'cancelled',
      provider_paid: false,
      last_inquiry_at: at,
      last_successful_inquiry_at: at,
      outcome: 'UNSUCCESSFUL',
      outcome_at: at,
      tonpays_v2_paid_amount: 0,
    });
    expect(
      await ctx.container.payments.operate(tenantA, owner, id, {
        operation: 'ARCHIVE',
        confirmed: true,
        idempotencyKey: 'ops-archive-recovered',
      }),
    ).toBe(true);
    const archived = await ops().list(tenantA, owner, { search: { workspace: 'archived' } }, {});
    expect(archived.items.map((row) => row.id)).toEqual([id]);
  });

  it('F-01 rejects historical failure when a concurrent signed approval is committing', async () => {
    const account = await createV2Account();
    const id = await payment({ provider: 'TONPAYS_V2', state: 'UNKNOWN' });
    const at = new Date();
    await invoice(id, 'TONPAYS_V2', {
      tonpays_v2_account_id: account.id,
      provider_status: 'rejected',
      provider_paid: false,
      last_inquiry_at: at,
      last_successful_inquiry_at: at,
      outcome: 'UNSUCCESSFUL',
      outcome_at: at,
      tonpays_v2_paid_amount: 0,
    });
    expect(await listed('NEEDS_RECONCILIATION')).toEqual([id]);
    const decision = await ctx.container.database.withClient(async (holder) => {
      await holder.query('BEGIN');
      try {
        // The inbox FK holds a key-share lock until COMMIT. The operator must wait
        // for its verdict before reading the evidence that could authorize FAILED.
        await holder.query(
          `INSERT INTO tonpays_v2_callback_inbox
            (tenant_id, provider_account_id, delivery_id, event, invoice_id, order_id, payer,
             currency, request_amount, final_amount, paid_amount, payer_fee_amount, merchant_fee_amount,
             provider_created_at, provider_updated_at, evidence_digest, received_at, next_attempt_at)
          SELECT tenant_id, tonpays_v2_account_id, 'approval-during-close', 'invoice.approved',
            provider_invoice_id, provider_order_id, provider_user_id, 'IRR', sent_amount, sent_amount,
            sent_amount, 0, 0, now(), now(), repeat('a',64), now(), now()
          FROM gateway_invoices WHERE payment_id=$1`,
          [id],
        );
        let finished = false;
        const outcome = ctx.container.payments
          .reconcileGatewayPayment(tenantA, owner, id, {
            to: 'FAILED',
            note: null,
            idempotencyKey: 'ops-concurrent-signed-approval',
          })
          .then(
            (result) => result.state,
            (error: unknown) => (isNexaError(error) ? error.code : 'unexpected'),
          )
          .finally(() => {
            finished = true;
          });
        await vi.waitFor(
          async () => {
            const waiters = await holder.query(
              `SELECT pid FROM pg_stat_activity WHERE datname=current_database()
             AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`,
            );
            expect(finished || waiters.rows.length > 0).toBe(true);
          },
          { timeout: 5000 },
        );
        await holder.query('COMMIT');
        return outcome;
      } catch (error) {
        await holder.query('ROLLBACK');
        throw error;
      }
    });
    expect(decision).toBe('commerce.payment_state_invalid');
    expect((await ctx.container.payments.get(tenantA, owner, id)).state).toBe('UNKNOWN');
    expect(await listed('NEEDS_RECONCILIATION')).toEqual([]);
    expect((await exec(sql`SELECT id FROM wallet_entries WHERE payment_id=${id}`)).rows).toEqual(
      [],
    );
  });

  it('refuses closure and archive when an invoice marker has no matching late credit', async () => {
    for (const state of ['FAILED', 'UNKNOWN'] as const) {
      const id = await payment({ state });
      await invoice(id, 'TONPAYS', {
        outcome: 'LATE_CREDITED',
        outcome_at: new Date(),
        provider_status: 'completed',
        provider_paid: true,
      });
      const service = ctx.container.payments;
      if (state === 'UNKNOWN') {
        for (const to of ['CONFIRMED', 'FAILED'] as const)
          await expect(
            service.reconcileGatewayPayment(tenantA, owner, id, {
              to,
              note: null,
              idempotencyKey: 'missing-credit-' + to,
            }),
          ).rejects.toThrow();
      }
      await expect(
        service.operate(tenantA, owner, id, {
          operation: 'ARCHIVE',
          confirmed: true,
          idempotencyKey: 'no-credit-' + state,
        }),
      ).rejects.toThrow();
    }
  });

  it('refuses closure and archive when a late credit has been reversed', async () => {
    const service = ctx.container.payments;
    for (const state of ['FAILED', 'UNKNOWN'] as const) {
      const id = await payment({ state });
      await invoice(id, 'TONPAYS', {
        outcome: 'LATE_CREDITED',
        outcome_at: new Date(),
        provider_status: 'completed',
        provider_paid: true,
      });
      const creditId = ctx.container.ids.uuid();
      const entry = {
        tenant_id: tenantA.tenantId,
        customer_id: customerA,
        amount: 250000,
        currency: 'IRT',
        payment_id: id,
      };
      await insertRow('wallet_entries', {
        ...entry,
        id: creditId,
        direction: 'CREDIT',
        reason: 'GATEWAY_LATE_CREDIT',
        reference: id + ':late-credit',
      });
      await insertRow('wallet_entries', {
        ...entry,
        id: ctx.container.ids.uuid(),
        direction: 'DEBIT',
        reason: 'CORRECTION',
        reference: id + ':reversal',
        reverses_entry_id: creditId,
      });
      expect(await listed('NEEDS_RECONCILIATION')).not.toContain(id);
      if (state === 'UNKNOWN')
        await expect(
          service.reconcileGatewayPayment(tenantA, owner, id, {
            to: 'FAILED',
            note: null,
            idempotencyKey: 'reversed-credit',
          }),
        ).rejects.toThrow();
      await expect(
        service.operate(tenantA, owner, id, {
          operation: 'ARCHIVE',
          confirmed: true,
          idempotencyKey: 'reversed-credit-' + state,
        }),
      ).rejects.toThrow();
    }
  });

  it('does not re-settle or fail an UNKNOWN whose invoice records settlement', async () => {
    for (const outcome of ['SETTLED', 'ALREADY_SETTLED']) {
      const id = await payment({ state: 'UNKNOWN' });
      await invoice(id, 'TONPAYS', {
        outcome,
        outcome_at: new Date(),
        provider_status: 'completed',
        provider_paid: true,
      });
      expect(await listed('NEEDS_RECONCILIATION')).not.toContain(id);
      for (const to of ['CONFIRMED', 'FAILED'] as const)
        await expect(
          ctx.container.payments.reconcileGatewayPayment(tenantA, owner, id, {
            to,
            note: null,
            idempotencyKey: 'settled-' + outcome + '-' + to,
          }),
        ).rejects.toThrow();
      expect(
        (await exec(sql`SELECT reason FROM wallet_entries WHERE payment_id=${id}`)).rows,
      ).toEqual([]);
    }
  });

  it('NEEDS_RECONCILIATION in SQL gives exactly the answer reconcileGatewayPayment’s evidence rules give, over every provider, status, paid and reference', async () => {
    const v2Account = await createV2Account();

    const statuses = [
      ...new Set(reconciliationVocabularies().flatMap((v) => [...v.confirmed, ...v.failed])),
      'waiting',
      'pending',
    ];
    const expected: string[] = [];
    for (const vocabulary of reconciliationVocabularies()) {
      for (const status of [...statuses, null]) {
        for (const paid of [true, false, null]) {
          for (const charge of [false, true]) {
            const id = await payment({ provider: vocabulary.provider, state: 'UNKNOWN' });
            await invoice(id, vocabulary.provider, {
              provider_status: status,
              provider_paid: paid,
              provider_charge_id: charge ? `ch-${id}` : null,
              ...(vocabulary.provider === 'TONPAYS_V2'
                ? { tonpays_v2_account_id: v2Account.id }
                : {}),
            });
            if (
              reconcilableNow(vocabulary.provider, {
                status,
                paid,
                providerChargeId: charge ? `ch-${id}` : null,
              })
            ) {
              expected.push(id);
            }
          }
        }
      }
    }
    // A PENDING payment holding approving evidence is not in it: only UNKNOWN is reconciled.
    const pending = await payment({ provider: 'TONPAYS', state: 'PENDING' });
    await invoice(pending, 'TONPAYS', { provider_status: 'completed', provider_paid: true });

    expect(expected.length).toBeGreaterThan(10);
    expect(await listed('NEEDS_RECONCILIATION')).toEqual(expected.sort());
    const attention = await ops().attention(tenantA, owner, {});
    expect(attention.totals.NEEDS_RECONCILIATION).toBe(expected.length);
  }, 120_000);

  it('counts every route separately — pending, unknown, a wallet settlement — and omits the empty ones', async () => {
    const tonPending = await payment({ provider: 'TONPAYS' });
    await invoice(tonPending, 'TONPAYS');
    const centralUnknown = await payment({ provider: 'CENTRALPAY', state: 'UNKNOWN' });
    await invoice(centralUnknown, 'CENTRALPAY', { provider_status: 'unverified' });
    await payment({ provider: 'MANUAL_TRANSFER' });
    await payment({ provider: null, state: 'CONFIRMED' });
    const tgFailed = await payment({ provider: 'TONPAYS_TELEGRAM', state: 'FAILED' });
    await invoice(tgFailed, 'TONPAYS_TELEGRAM');

    const view = await ops().attention(tenantA, owner, {});
    const byRoute = new Map(view.byGateway.map((row) => [row.gatewayProvider, row.counts]));
    expect(byRoute.get('TONPAYS')).toMatchObject({ PENDING: 1, UNKNOWN: 0 });
    expect(byRoute.get('CENTRALPAY')).toMatchObject({
      PENDING: 0,
      UNKNOWN: 1,
      NEEDS_RECONCILIATION: 1,
    });
    expect(byRoute.get('MANUAL_TRANSFER')).toMatchObject({ PENDING: 1 });
    // A settled wallet payment and a failed attempt need nobody: no row for either route.
    expect(byRoute.has(null)).toBe(false);
    expect(byRoute.has('TONPAYS_TELEGRAM')).toBe(false);
    expect(view.totals).toMatchObject({ PENDING: 2, UNKNOWN: 1, NEEDS_RECONCILIATION: 1 });
    // Every count is the list's own predicate.
    for (const queue of PAYMENT_OPS_QUEUES) {
      expect((await listed(queue)).length, queue).toBe(view.totals[queue]);
    }
  });

  it('files provider errors, late completions, partials and refunds by what the record says', async () => {
    const createFailed = await payment({ provider: 'TONPAYS', state: 'FAILED' });
    await invoice(createFailed, 'TONPAYS', {
      creation_state: 'CREATE_FAILED',
      provider_invoice_id: null,
      created_invoice_at: null,
      creation_error_code: 'INVALID_API_KEY',
    });
    const createUnknown = await payment({ provider: 'TONPAYS' });
    await invoice(createUnknown, 'TONPAYS', {
      creation_state: 'CREATE_UNKNOWN',
      provider_invoice_id: null,
      created_invoice_at: null,
      creation_error_code: 'TIMEOUT',
    });
    const inquiryError = await payment({ provider: 'CENTRALPAY' });
    await invoice(inquiryError, 'CENTRALPAY', { last_inquiry_error_code: 'HTTP_503' });
    // A CREATED row's machine NOTE is not a provider error.
    const noted = await payment({ provider: 'TONPAYS' });
    await invoice(noted, 'TONPAYS', { creation_error_code: 'nexa.no_payment_link' });
    const late = await payment({ provider: 'TONPAYS', state: 'FAILED' });
    await invoice(late, 'TONPAYS', {
      outcome: 'LATE_COMPLETION',
      outcome_at: new Date(),
      late_completion_observed_at: new Date(),
    });
    const partial = await payment({ provider: 'NOWPAYMENTS', state: 'UNKNOWN' });
    await invoice(partial, 'NOWPAYMENTS', {
      provider_status: 'partially_paid',
      provider_paid: false,
    });
    // Codex on #336 (3): the custom bridge's `UNDERPAID` is part of the money, too…
    const underpaid = await payment({ provider: 'CUSTOM', state: 'UNKNOWN' });
    await invoice(underpaid, 'CUSTOM', { provider_status: 'UNDERPAID', provider_paid: false });
    // …and its `OVERPAID` is not a partial payment (more arrived, not part).
    const overpaid = await payment({ provider: 'CUSTOM', state: 'UNKNOWN' });
    await invoice(overpaid, 'CUSTOM', { provider_status: 'OVERPAID', provider_paid: false });
    // TonPays has no partial status; one spelled like NOWPayments' is not a partial there.
    const notPartial = await payment({ provider: 'TONPAYS', state: 'UNKNOWN' });
    await invoice(notPartial, 'TONPAYS', { provider_status: 'partially_paid' });
    const refunded = await payment({ provider: null, state: 'CONFIRMED' });
    await insertRow('refunds', {
      id: ctx.container.ids.uuid(),
      tenant_id: tenantA.tenantId,
      payment_id: refunded,
      customer_id: customerA,
      state: 'REQUESTED',
      channel: 'WALLET_CREDIT',
      amount: 1000,
      currency: 'IRT',
      reason: 'ops test refund',
    });

    expect(await listed('PROVIDER_ERROR')).toEqual(
      [createFailed, createUnknown, inquiryError].sort(),
    );
    expect(await listed('LATE_COMPLETION')).toEqual([late]);
    expect(await listed('PARTIAL')).toEqual([partial, underpaid].sort());
    expect(await listed('REFUND_RELATED')).toEqual([refunded]);
    // None of these was a mismatch HOLD — only the lane's audited hold is.
    expect(await listed('MISMATCH')).toEqual([]);
  });

  it('reads MISMATCH from the lane’s audited hold, and not from a lapsed review’s', async () => {
    const held = await payment({ provider: 'NOWPAYMENTS', state: 'UNKNOWN' });
    const lapsed = await payment({ provider: 'TONPAYS_TELEGRAM', state: 'UNKNOWN' });
    const audit = (paymentId: string, after: Row) =>
      insertRow('audit_logs', {
        id: ctx.container.ids.uuid(),
        tenant_id: tenantA.tenantId,
        occurred_at: new Date(),
        actor_type: 'SYSTEM_JOB',
        action: 'payment.lose_track',
        entity_type: 'Payment',
        entity_id: paymentId,
        before: JSON.stringify({ state: 'PENDING' }),
        after: JSON.stringify(after),
        correlation_id: 'ops-test',
        source_surface: 'WORKER',
        result: 'SUCCESS',
      });
    await audit(held, { state: 'UNKNOWN', reason: 'PROVIDER_USER_MISMATCH' });
    await audit(lapsed, { state: 'UNKNOWN', providerReviewUntil: null });
    // The same audit in ANOTHER tenant, naming tenant A's payment, is not tenant A's fact.
    await insertRow('audit_logs', {
      id: ctx.container.ids.uuid(),
      tenant_id: tenantB.tenantId,
      occurred_at: new Date(),
      actor_type: 'SYSTEM_JOB',
      action: 'payment.lose_track',
      entity_type: 'Payment',
      entity_id: lapsed,
      after: JSON.stringify({ reason: 'PROVIDER_AMOUNT_MISMATCH' }),
      correlation_id: 'ops-test',
      source_surface: 'WORKER',
      result: 'SUCCESS',
    });

    expect(await listed('MISMATCH')).toEqual([held]);
    const timeline = await ctx.container.paymentTimeline.timeline(tenantA, owner, held);
    expect(timeline.entries.find((e) => e.kind === 'PAYMENT_OUTCOME_UNKNOWN')).toMatchObject({
      reason: 'PROVIDER_USER_MISMATCH',
    });
    const quiet = await ctx.container.paymentTimeline.timeline(tenantA, owner, lapsed);
    expect(quiet.entries.find((e) => e.kind === 'PAYMENT_OUTCOME_UNKNOWN')).toMatchObject({
      reason: null,
    });
  });

  it('never lists, counts or finds another tenant’s payments', async () => {
    const mine = await payment({ provider: 'CENTRALPAY', state: 'UNKNOWN' });
    await invoice(mine, 'CENTRALPAY', {
      provider_status: 'unverified',
      provider_order_id: '5550000001',
    });
    const theirs = await payment({ scope: tenantB, provider: 'CENTRALPAY', state: 'UNKNOWN' });
    await invoice(theirs, 'CENTRALPAY', {
      tenant_id: tenantB.tenantId,
      provider_status: 'unverified',
      provider_order_id: '5550000002',
      provider_charge_id: 'shared-ref-1',
    });

    expect(await listed('UNKNOWN')).toEqual([mine]);
    expect((await ops().attention(tenantA, owner, {})).totals.UNKNOWN).toBe(1);
    const ownerB = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-ops-b', roleKeys: ['owner'] }),
    );
    expect(await listed('UNKNOWN', tenantB, ownerB)).toEqual([theirs]);

    // Tenant B's provider ids find nothing in tenant A.
    for (const q of ['5550000002', 'shared-ref-1']) {
      const text = classifyListSearch(q);
      if (text === null) throw new Error('no search');
      const page = await ops().list(tenantA, owner, { search: { text } }, {});
      expect(page.items, q).toEqual([]);
    }
    const text = classifyListSearch('5550000001');
    if (text === null) throw new Error('no search');
    expect(
      (await ops().list(tenantA, owner, { search: { text } }, {})).items.map((i) => i.id),
    ).toEqual([mine]);
  });

  it('pages a queue deterministically by (created_at, id): every row once, in the same order every time', async () => {
    const at = new Date(Date.now() - 30 * 60_000);
    const ids: string[] = [];
    for (let i = 0; i < 23; i += 1) ids.push(await payment({ provider: 'TONPAYS', createdAt: at }));
    // Interleave rows OUTSIDE the queue at the same instant: they must not shift the pages.
    for (let i = 0; i < 5; i += 1)
      await payment({ provider: 'TONPAYS', state: 'FAILED', createdAt: at });

    const walk = async () => {
      const seen: string[] = [];
      let page = await ops().list(tenantA, owner, { limit: 7, search: { queue: 'PENDING' } }, {});
      seen.push(...page.items.map((item) => item.id));
      while (page.nextCursor !== null) {
        page = await ops().list(
          tenantA,
          owner,
          { limit: 7, cursor: page.nextCursor, search: { queue: 'PENDING' } },
          {},
        );
        seen.push(...page.items.map((item) => item.id));
      }
      return seen;
    };
    const first = await walk();
    expect(first).toEqual([...ids].sort());
    expect(new Set(first).size).toBe(23);
    expect(await walk()).toEqual(first);
  });

  it('bounds the list and the counts by a half-open created-at window', async () => {
    const start = new Date('2026-09-01T00:00:00Z');
    const end = new Date('2026-09-02T00:00:00Z');
    const atStart = await payment({ provider: 'TONPAYS', createdAt: start });
    const inside = await payment({ provider: 'TONPAYS', createdAt: new Date(end.getTime() - 1) });
    await payment({ provider: 'TONPAYS', createdAt: end });
    await payment({ provider: 'TONPAYS', createdAt: new Date(start.getTime() - 1) });

    const repository = new DrizzlePaymentRepository(ctx.container.database.db);
    const page = await repository.list(
      tenantA,
      { queue: 'PENDING', createdIn: { start, end } },
      100,
      null,
    );
    expect(page.items.map((item) => item.id).sort()).toEqual([atStart, inside].sort());
    const reader = new DrizzlePaymentAttentionReader(ctx.container.database.db);
    const rows = await reader.counts(tenantA, { start, end });
    expect(rows.find((row) => row.gatewayProvider === 'TONPAYS')?.counts.PENDING).toBe(2);
    expect((await reader.counts(tenantA, null))[0]?.counts.PENDING).toBe(4);
  });

  /**
   * FIX-11: the counts are DRIVEN from the rows that can put a payment in a queue rather
   * than from every payment the tenant took. The full scan they replaced is kept HERE, and
   * only here, as the oracle: same predicates, every payment of the tenant, no driver.
   *
   * The fixture holds every queue, and for each driver arm a payment that ONLY that arm can
   * reach (a FAILED or CONFIRMED payment with nothing but an invoice marker, a refund or an
   * audited hold), so dropping an arm from `paymentOpsCandidateIds` loses a count here. Each
   * shape is written at both window edges and just outside them, in BOTH tenants, beside
   * rows that must count nowhere.
   */
  it('counts exactly what the full scan counts — every queue, every driver arm, both window edges, per tenant', async () => {
    const start = new Date('2026-08-01T00:00:00Z');
    const end = new Date('2026-08-08T00:00:00Z');
    const instants = [new Date(start.getTime() - 1), start, new Date(end.getTime() - 1), end];
    const oracle = async (scope: TenantContext, window: { start: Date; end: Date } | null) => {
      const predicates = PAYMENT_OPS_QUEUES.map((queue) => paymentOpsQueueCondition(queue));
      const windowSql =
        window === null
          ? sql``
          : sql` AND payments.created_at >= ${window.start.toISOString()}::timestamptz AND payments.created_at < ${window.end.toISOString()}::timestamptz`;
      const result = await exec(sql`
        SELECT payments.gateway_provider AS "gatewayProvider",
               ${sql.join(
                 predicates.map(
                   (predicate, index) =>
                     sql`(count(*) FILTER (WHERE ${predicate}))::int AS ${sql.identifier(PAYMENT_OPS_QUEUES[index]!)}`,
                 ),
                 sql`, `,
               )}
          FROM payments
         WHERE payments.tenant_id = ${scope.tenantId}::uuid${windowSql}
           AND (${sql.join(predicates, sql` OR `)})
         GROUP BY payments.gateway_provider
         ORDER BY payments.gateway_provider ASC NULLS LAST`);
      return (result.rows as Row[]).map((row) => ({
        gatewayProvider: row.gatewayProvider ?? null,
        counts: Object.fromEntries(PAYMENT_OPS_QUEUES.map((q) => [q, Number(row[q])])),
      }));
    };

    // A manual transfer's open top-up is one per customer (`payments_open_topup_key`), so
    // each PENDING manual transfer gets its own customer.
    let customerSeq = 0;
    const freshCustomer = async (scope: TenantContext): Promise<string> => {
      customerSeq += 1;
      const telegramUserId = String(7_300_000 + customerSeq);
      return (
        await ctx.container.customers.resolveFromUpdate(scope, system(`fc-${telegramUserId}`), {
          intake: 'INTERNAL',
          idempotencyKey: `resolve-eq-${telegramUserId}`,
          telegramUserId,
          from: { id: Number(telegramUserId), first_name: 'آزمون' },
          botInstanceId: scope === tenantB ? BOT_B : BOT_A,
        })
      ).customer.id;
    };
    const audit = (scope: TenantContext, entityId: string, after: Row) =>
      insertRow('audit_logs', {
        id: ctx.container.ids.uuid(),
        tenant_id: scope.tenantId,
        occurred_at: new Date(),
        actor_type: 'SYSTEM_JOB',
        action: 'payment.lose_track',
        entity_type: 'Payment',
        entity_id: entityId,
        after: JSON.stringify(after),
        correlation_id: 'ops-eq',
        source_surface: 'WORKER',
        result: 'SUCCESS',
      });
    const refund = (scope: TenantContext, paymentId: string, state: string) =>
      insertRow('refunds', {
        id: ctx.container.ids.uuid(),
        tenant_id: scope.tenantId,
        payment_id: paymentId,
        customer_id: scope === tenantB ? customerB : customerA,
        state,
        channel: 'WALLET_CREDIT',
        amount: 1000,
        currency: 'IRT',
        reason: 'ops equivalence refund',
        ...(state === 'COMPLETED' ? { completed_at: new Date() } : {}),
      });
    const receipt = async (scope: TenantContext, paymentId: string, customerId: string) => {
      seq += 1;
      await insertRow('payment_receipts', {
        id: ctx.container.ids.uuid(),
        tenant_id: scope.tenantId,
        bot_instance_id: scope === tenantB ? BOT_B : BOT_A,
        customer_id: customerId,
        payment_id: paymentId,
        kind: 'PHOTO',
        file_id: `file-${String(seq)}`,
        file_unique_id: `unique-${String(seq)}`,
      });
    };
    /** A PENDING manual transfer, optionally with a receipt, under its own customer. */
    const manual = async (scope: TenantContext, createdAt: Date, withReceipt: boolean) => {
      const customer = await freshCustomer(scope);
      seq += 1;
      const id = ctx.container.ids.uuid();
      await insertRow('payments', {
        id,
        tenant_id: scope.tenantId,
        customer_id: customer,
        method: 'MANUAL_TRANSFER',
        state: 'PENDING',
        amount: 250000,
        currency: 'IRT',
        reference: `eq-${String(seq)}-${id.slice(-6)}`,
        gateway_provider: 'MANUAL_TRANSFER',
        created_at: createdAt,
        updated_at: createdAt,
        expires_at: new Date(createdAt.getTime() + 70 * 60_000),
      });
      if (withReceipt) await receipt(scope, id, customer);
      return id;
    };

    for (const scope of [tenantA, tenantB]) {
      const tenant_id = scope.tenantId;
      for (const createdAt of instants) {
        const at = { scope, createdAt };
        // PENDING driver: manual transfers (with a receipt: NEEDS_ACTION), a gateway attempt.
        await manual(scope, createdAt, false);
        await manual(scope, createdAt, true);
        const tonPending = await payment({ ...at, provider: 'TONPAYS' });
        await invoice(tonPending, 'TONPAYS', { tenant_id });
        // UNKNOWN driver: reconcilable, not reconcilable, and a routeless one.
        const reconcilable = await payment({ ...at, provider: 'CENTRALPAY', state: 'UNKNOWN' });
        await invoice(reconcilable, 'CENTRALPAY', { tenant_id, provider_status: 'unverified' });
        const waiting = await payment({ ...at, provider: 'TONPAYS', state: 'UNKNOWN' });
        await invoice(waiting, 'TONPAYS', { tenant_id, provider_status: 'waiting' });
        await payment({ ...at, provider: null, method: 'WALLET', state: 'UNKNOWN' });
        // Invoice driver ONLY: a payment no other arm reaches.
        const createFailed = await payment({ ...at, provider: 'TONPAYS', state: 'FAILED' });
        await invoice(createFailed, 'TONPAYS', {
          tenant_id,
          creation_state: 'CREATE_FAILED',
          provider_invoice_id: null,
          created_invoice_at: null,
          creation_error_code: 'INVALID_API_KEY',
        });
        const inquiryError = await payment({ ...at, provider: 'CENTRALPAY', state: 'CONFIRMED' });
        await invoice(inquiryError, 'CENTRALPAY', {
          tenant_id,
          last_inquiry_error_code: 'HTTP_503',
        });
        const late = await payment({ ...at, provider: 'TONPAYS', state: 'FAILED' });
        await invoice(late, 'TONPAYS', {
          tenant_id,
          outcome: 'UNSUCCESSFUL',
          outcome_at: new Date(),
          late_completion_observed_at: new Date(),
        });
        const partial = await payment({ ...at, provider: 'NOWPAYMENTS', state: 'CONFIRMED' });
        await invoice(partial, 'NOWPAYMENTS', {
          tenant_id,
          provider_status: 'partially_paid',
          provider_paid: false,
        });
        // Codex on #336 (3): the custom bridge's UNDERPAID counts as a partial payment.
        const underpaid = await payment({ ...at, provider: 'CUSTOM', state: 'CONFIRMED' });
        await invoice(underpaid, 'CUSTOM', {
          tenant_id,
          provider_status: 'UNDERPAID',
          provider_paid: false,
        });
        // A quiet invoice and a status spelled like a partial on a provider without one.
        const quiet = await payment({ ...at, provider: 'TONPAYS', state: 'CONFIRMED' });
        await invoice(quiet, 'TONPAYS', { tenant_id });
        const notPartial = await payment({ ...at, provider: 'TONPAYS', state: 'FAILED' });
        await invoice(notPartial, 'TONPAYS', { tenant_id, provider_status: 'partially_paid' });
        // Refund driver ONLY: an open refund (NEEDS_ACTION) and a completed one.
        const refundOpen = await payment({ ...at, provider: null, state: 'CONFIRMED' });
        await refund(scope, refundOpen, 'REQUESTED');
        const refundDone = await payment({ ...at, provider: null, state: 'CONFIRMED' });
        await refund(scope, refundDone, 'COMPLETED');
        // Audit driver ONLY: a mismatch hold on a payment nothing else reaches; a lapsed
        // review (no reason) that is not one.
        const held = await payment({ ...at, provider: 'NOWPAYMENTS', state: 'CONFIRMED' });
        await audit(scope, held, { state: 'UNKNOWN', reason: 'PROVIDER_AMOUNT_MISMATCH' });
        const lapsed = await payment({ ...at, provider: 'TONPAYS', state: 'CONFIRMED' });
        await audit(scope, lapsed, { state: 'UNKNOWN' });
        // Nothing at all.
        await payment({ ...at, provider: null, state: 'CONFIRMED' });
        await payment({ ...at, provider: 'TONPAYS', state: 'FAILED' });
      }
    }
    // Cross-tenant and malformed audit rows: tenant B's hold naming one of tenant A's
    // payments, and a hold whose entity id is no uuid at all — neither may count, nor throw.
    const aOnly = await payment({ provider: 'TONPAYS', state: 'CONFIRMED' });
    await audit(tenantB, aOnly, { reason: 'PROVIDER_USER_MISMATCH' });
    await audit(tenantA, 'not-a-uuid', { reason: 'PROVIDER_USER_MISMATCH' });
    await audit(tenantA, aOnly.toUpperCase(), { reason: 'PROVIDER_USER_MISMATCH' });

    const reader = new DrizzlePaymentAttentionReader(ctx.container.database.db);
    for (const scope of [tenantA, tenantB]) {
      for (const window of [
        null,
        { start, end },
        { start: end, end: new Date(end.getTime() + 1) },
      ]) {
        const label = `${scope.tenantId} ${window === null ? 'all' : window.start.toISOString()}`;
        const expected = await oracle(scope, window);
        expect(await reader.counts(scope, window), label).toEqual(expected);
      }
    }
    // The oracle is not vacuous: every queue counts something in the window.
    const inWindow = await oracle(tenantA, { start, end });
    for (const queue of PAYMENT_OPS_QUEUES) {
      expect(
        inWindow.reduce((sum, row) => sum + (row.counts[queue] ?? 0), 0),
        queue,
      ).toBeGreaterThan(0);
    }
    // Two of the four instants are inside `[start, end)`: the window kept the half-open pair.
    const all = await oracle(tenantA, null);
    const total = (rows: typeof all) =>
      rows.reduce((sum, row) => sum + (row.counts.PENDING ?? 0), 0);
    expect(total(all)).toBe(2 * total(inWindow));
  }, 180_000);

  it('runs the counts with JIT off, inside their own transaction', async () => {
    // FIX-11: compiling the nine-queue statement cost 3.4–4.1 s per request at 400 000
    // payments; executing it, 0.2–0.9 s. The setting is what removes the compile.
    const statements: string[] = [];
    const recording = drizzle(ctx.container.database.pool, {
      schema,
      logger: { logQuery: (query) => statements.push(query) },
    });
    await new DrizzlePaymentAttentionReader(recording).counts(tenantA, null);
    // `SET LOCAL` outside a transaction is a no-op with a warning, so the order is the rule.
    expect(statements).toHaveLength(4);
    expect(statements[0]).toBe('begin');
    expect(statements[1]).toBe('SET LOCAL jit = off');
    expect(statements[2]).toMatch(/count\(\*\) FILTER/);
    expect(statements[3]).toBe('commit');
  });

  it('resolves a named range in the tenant calendar through the reports’ resolver', async () => {
    await payment({ provider: 'TONPAYS', createdAt: new Date(Date.now() - 60_000) });
    await payment({ provider: 'TONPAYS', createdAt: new Date(Date.now() - 400 * 86_400_000) });
    const view = await ops().attention(tenantA, owner, { range: 'LAST_30_DAYS' });
    expect(view.window).not.toBeNull();
    expect(view.totals.PENDING).toBe(1);
    const page = await ops().list(tenantA, owner, { search: {} }, { range: 'LAST_30_DAYS' });
    expect(page.items).toHaveLength(1);
  });

  it('archives and restores a settlement without touching money, serializes replays and refuses cross-tenant or unresolved commands', async () => {
    const id = await payment({ provider: null, state: 'CONFIRMED' });
    const foreign = await payment({ scope: tenantB, provider: null, state: 'CONFIRMED' });
    const unknown = await payment({ state: 'UNKNOWN' });
    const command = {
      operation: 'ARCHIVE',
      confirmed: true,
      idempotencyKey: 'archive-ops-once',
    } as const;
    const run = () => ctx.container.payments.operate(tenantA, owner, id, command);
    const list = async (workspace: 'active' | 'archived') =>
      (await ops().list(tenantA, owner, { search: { workspace } }, {})).items.map(
        (item) => item.id,
      );
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'ops-reader', roleKeys: ['observer'] }),
    );
    await expect(
      ctx.container.payments.operate(tenantA, observer, id, command),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    for (const other of [foreign, unknown])
      await expect(
        ctx.container.payments.operate(tenantA, owner, other, command),
      ).rejects.toThrow();
    const before = await ctx.container.payments.get(tenantA, owner, id);
    expect(await Promise.all([run(), run()])).toEqual([true, true]);
    expect(await list('active')).not.toContain(id);
    expect(await list('archived')).toEqual([id]);
    expect(await ctx.container.payments.get(tenantA, owner, id)).toEqual(before);
    await expect(
      ctx.container.payments.operate(tenantA, owner, id, { ...command, operation: 'RESTORE' }),
    ).rejects.toThrow();
    await ctx.container.payments.operate(tenantA, owner, id, {
      ...command,
      operation: 'RESTORE',
      idempotencyKey: 'restore-ops-once',
    });
    expect(await list('active')).toContain(id);
    expect(await list('archived')).toEqual([]);
  });

  it('records an administrative review without resolving an UNKNOWN, then reopens it without losing history', async () => {
    const id = await payment({ provider: 'CUSTOM', state: 'UNKNOWN' });
    await invoice(id, 'CUSTOM', { provider_status: 'UNDERPAID', provider_paid: false });
    const service = ctx.container.payments;
    const before = await service.get(tenantA, owner, id);
    const current = async () => (await service.caseReviews(tenantA, owner, [before])).get(id)!;
    const initial = await current();
    expect(initial).toMatchObject({ status: 'OPEN', at: null, action: 'MARK_REVIEWED' });
    const command = {
      operation: initial.action,
      confirmed: true,
      reviewRevision: initial.revision,
      note: 'await provider response',
      idempotencyKey: 'review-ops-once',
    } as const;
    const run = () => service.operate(tenantA, owner, id, command);
    expect(await Promise.all([run(), run()])).toEqual([true, true]);
    const reviewed = await current();
    expect(reviewed).toMatchObject({
      status: 'REVIEWED',
      action: 'REOPEN_REVIEW',
      at: expect.any(String),
    });
    expect(reviewed.revision).not.toBe(initial.revision);
    expect(JSON.stringify(reviewed)).not.toContain(command.note);
    await expect(
      service.operate(tenantA, owner, id, { ...command, note: 'other' }),
    ).rejects.toThrow();
    await expect(
      service.operate(tenantA, owner, id, { ...command, idempotencyKey: 'new-key-bad' }),
    ).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
    expect(await listed('UNKNOWN')).toContain(id);
    expect(await listed('PARTIAL')).toContain(id);
    expect((await service.operationOptions(tenantA, owner, [before])).get(id)).not.toContain(
      'ARCHIVE',
    );
    const reopen = {
      ...command,
      operation: reviewed.action,
      reviewRevision: reviewed.revision,
      note: 'investigate further',
      idempotencyKey: 'review-ops-reopen',
    };
    expect(await service.operate(tenantA, owner, id, reopen)).toBe(true);
    expect(await current()).toMatchObject({ status: 'REOPENED', action: 'MARK_REVIEWED' });
    await expect(
      service.operate(tenantA, owner, id, { ...command, idempotencyKey: 'stale-aba' }),
    ).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
    expect(await run()).toBe(true);
    expect((await current()).status).toBe('REOPENED');
    expect(await service.get(tenantA, owner, id)).toEqual(before);
    const events = (
      await ctx.container.paymentTimeline.timeline(tenantA, owner, id)
    ).entries.filter((entry) => entry.kind === 'AUDIT_RECORDED');
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'payment.operations.mark_reviewed',
          internalNote: command.note,
        }),
        expect.objectContaining({
          action: 'payment.operations.reopen_review',
          internalNote: reopen.note,
        }),
      ]),
    );
    expect((await exec(sql`SELECT id FROM wallet_entries WHERE payment_id=${id}`)).rows).toEqual(
      [],
    );
    expect(
      (await exec(sql`SELECT id FROM customer_notifications WHERE subject_id=${id}`)).rows,
    ).toEqual([]);
  });

  it('invalidates an administrative review on new evidence and serializes competing reviewers', async () => {
    const id = await payment({ state: 'UNKNOWN' });
    await invoice(id, 'TONPAYS');
    const service = ctx.container.payments;
    const row = await service.get(tenantA, owner, id);
    const current = async () => (await service.caseReviews(tenantA, owner, [row])).get(id)!;
    const review = await current();
    const command = {
      operation: review.action,
      confirmed: true,
      note: 'awaiting proof',
      reviewRevision: review.revision,
      idempotencyKey: 'admin-review-a',
    } as const;
    const results = await Promise.allSettled([
      service.operate(tenantA, owner, id, command),
      service.operate(tenantA, owner, id, { ...command, idempotencyKey: 'admin-review-b' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toMatchObject([
      { reason: { code: 'commerce.payment_state_invalid' } },
    ]);
    const previous = await current();
    await exec(
      sql`UPDATE gateway_invoices SET webhook_count=webhook_count+1, last_webhook_at=now() WHERE payment_id=${id}`,
    );
    const changed = await current();
    expect(changed).toMatchObject({ status: 'CHANGED', action: 'MARK_REVIEWED' });
    await expect(
      service.operate(tenantA, owner, id, {
        ...command,
        operation: previous.action,
        reviewRevision: previous.revision,
        idempotencyKey: 'obsolete-preview',
      }),
    ).rejects.toMatchObject({ code: 'commerce.payment_state_invalid' });
    expect(
      await service.operate(tenantA, owner, id, {
        ...command,
        reviewRevision: changed.revision,
        idempotencyKey: 'updated-preview',
      }),
    ).toBe(true);
    expect((await current()).status).toBe('REVIEWED');
    expect(await listed('UNKNOWN')).toContain(id);
  });

  it('scopes administrative reviews to local authorized users and refuses a missing note', async () => {
    const service = ctx.container.payments;
    const id = await payment({ state: 'UNKNOWN' });
    const foreign = await payment({ scope: tenantB, state: 'UNKNOWN' });
    const row = await service.get(tenantA, owner, id);
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'ops-review-reader',
        roleKeys: ['observer'],
      }),
    );
    const review = (await service.caseReviews(tenantA, owner, [row])).get(id)!;
    const command = {
      operation: review.action,
      reviewRevision: review.revision,
      confirmed: true,
      note: 'private review https://example.test/receipt',
      idempotencyKey: 'review-private-key',
    } as const;
    expect((await service.caseReviews(tenantA, observer, [row])).size).toBe(0);
    expect((await service.caseReviews(tenantA, owner, [{ ...row, id: foreign }])).size).toBe(0);
    await expect(service.operate(tenantA, observer, id, command)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(service.operate(tenantA, owner, foreign, command)).rejects.toMatchObject({
      code: 'commerce.payment_not_found',
    });
    await expect(
      service.operate(tenantA, owner, id, { ...command, note: '   ' }),
    ).rejects.toThrow();
    expect(await service.operate(tenantA, owner, id, command)).toBe(true);
    const readTimeline = async (actor: ActorContext) =>
      JSON.stringify((await ctx.container.paymentTimeline.timeline(tenantA, actor, id)).entries);
    const authorized = await readTimeline(owner);
    expect(authorized).toContain('private review');
    expect(authorized).not.toContain('example.test');
    const withoutAudit = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'ops-no-audit',
        roleKeys: ['receipt_reviewer'],
      }),
    );
    expect(await readTimeline(withoutAudit)).not.toContain('private review');
    expect(
      (
        await exec(
          sql`SELECT result FROM audit_logs WHERE entity_type='Payment' AND entity_id=${id} AND action='payment.operations.mark_reviewed' ORDER BY result`,
        )
      ).rows,
    ).toEqual([{ result: 'DENIED' }, { result: 'SUCCESS' }]);
  });

  it('cancels only untouched transfers and records a note independently', async () => {
    const id = await payment({ provider: 'MANUAL_TRANSFER' });
    const gateway = await payment({ provider: 'TONPAYS' });
    const command = {
      operation: 'CANCEL',
      confirmed: true,
      idempotencyKey: 'cancel-ops-once',
    } as const;
    await expect(
      ctx.container.payments.operate(tenantA, owner, gateway, command),
    ).rejects.toThrow();
    expect(await ctx.container.payments.operate(tenantA, owner, id, command)).toBe(true);
    expect((await ctx.container.payments.get(tenantA, owner, id)).state).toBe('CANCELLED');
    await ctx.container.payments.operate(tenantA, owner, id, {
      ...command,
      operation: 'NOTE',
      note: 'follow up',
      idempotencyKey: 'ops-note-once',
    });
    expect(
      (
        await ctx.container.database.db.execute(
          sql`SELECT after->>'internalNote' AS note FROM audit_logs WHERE entity_id=${id} AND action='payment.operations.note'`,
        )
      ).rows,
    ).toEqual([{ note: 'follow up' }]);
  });

  it('refuses the list and the counts without payments.view, and ask-again without payments.reconcile — audited', async () => {
    const support = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'support-ops', roleKeys: ['support'] }),
    );
    for (const work of [
      () => ops().list(tenantA, support, { search: { queue: 'UNKNOWN' } }, {}),
      () => ops().attention(tenantA, support, {}),
    ]) {
      const error = await refused(work);
      expect(isNexaError(error) && error.kind).toBe('PERMISSION_DENIED');
    }

    const unknown = await payment({ provider: 'TONPAYS', state: 'UNKNOWN' });
    await invoice(unknown, 'TONPAYS', { provider_status: 'completed', provider_paid: true });
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'observer-ops',
        roleKeys: ['observer'],
      }),
    );
    // The observer reads the queue…
    expect(await listed('NEEDS_RECONCILIATION', tenantA, observer)).toEqual([unknown]);
    // …and may neither ask again nor reconcile.
    for (const work of [
      () =>
        ctx.container.payments.reinquireGatewayPayment(tenantA, observer, unknown, {
          idempotencyKey: 'observer-ask-1',
        }),
      () =>
        ctx.container.payments.reconcileGatewayPayment(tenantA, observer, unknown, {
          to: 'CONFIRMED',
          note: null,
          idempotencyKey: 'observer-reconcile-1',
        }),
    ]) {
      const error = await refused(work);
      expect(isNexaError(error) && error.kind).toBe('PERMISSION_DENIED');
    }
    const denials = (
      await exec(
        sql`SELECT action FROM audit_logs WHERE entity_id = ${unknown} AND result = 'DENIED' ORDER BY action`,
      )
    ).rows as { action: string }[];
    expect(denials.map((row) => row.action)).toEqual([
      'gateway_invoice.reconcile_inquiry_requested',
      'payment.reconcile_confirmed',
    ]);
    expect((await exec(sql`SELECT state FROM payments WHERE id = ${unknown}`)).rows).toEqual([
      { state: 'UNKNOWN' },
    ]);
  });

  it('shows the settling order’s settlement, delivery and refund only under orders.view, and the audit rows only under audit.view', async () => {
    const observer = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'observer-tl',
        roleKeys: ['observer'],
      }),
    );
    const paid = await payment({ provider: 'TONPAYS', state: 'CONFIRMED' });
    await invoice(paid, 'TONPAYS', {
      provider_status: 'completed',
      provider_paid: true,
      last_inquiry_at: new Date(),
      outcome: 'SETTLED',
      outcome_at: new Date(),
      webhook_count: 2,
      last_webhook_at: new Date(),
      webhook_status_hint: 'completed',
    });
    const owners = await ctx.container.paymentTimeline.timeline(tenantA, owner, paid);
    expect(owners.withheld).toEqual([]);
    expect(owners.entries.map((e) => e.kind)).toEqual(
      expect.arrayContaining([
        'GATEWAY_INVOICE_REQUESTED',
        'GATEWAY_INVOICE_CREATED',
        'GATEWAY_WEBHOOK_HINT',
        'GATEWAY_INQUIRY',
        'PAYMENT_CONFIRMED',
        'GATEWAY_OUTCOME',
      ]),
    );
    // The observer holds orders.view and audit.view (both LOW): nothing withheld either.
    const observers = await ctx.container.paymentTimeline.timeline(tenantA, observer, paid);
    expect(observers.withheld).not.toContain('ORDER');
    const support = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'rr-tl',
        roleKeys: ['receipt_reviewer'],
      }),
    );
    const reviewers = await ctx.container.paymentTimeline.timeline(tenantA, support, paid);
    expect(reviewers.withheld).toEqual(expect.arrayContaining(['ORDER', 'AUDIT']));
    expect(reviewers.entries.map((e) => e.kind)).not.toContain('AUDIT_RECORDED');
  });

  /** The ids the one search box finds for `q`, through the operator's list. */
  async function found(q: string): Promise<string[]> {
    const text = classifyListSearch(q);
    if (text === null) throw new Error('no search');
    return (await ops().list(tenantA, owner, { search: { text } }, {})).items.map((i) => i.id);
  }

  it('finds a lost-create attempt by the invoice id a verified webhook named (Codex review of #154)', async () => {
    const lost = await payment({ provider: 'NOWPAYMENTS' });
    await invoice(lost, 'NOWPAYMENTS', {
      creation_state: 'CREATE_UNKNOWN',
      creation_sent_at: new Date(),
      provider_invoice_id: null,
      created_invoice_at: null,
      creation_error_code: 'TIMEOUT',
      hinted_invoice_id: '6612300045',
    });
    await payment({ provider: 'NOWPAYMENTS' });
    // Digits and text are classified apart; both reach the hinted invoice id.
    expect(await found('6612300045')).toEqual([lost]);
    await exec(
      sql`UPDATE gateway_invoices SET hinted_invoice_id = 'np-inv-hint-1' WHERE payment_id = ${lost}`,
    );
    expect(await found('np-inv-hint-1')).toEqual([lost]);
  });

  it('finds a payment by a uuid-shaped provider id, beside its own ids (Codex review of #154)', async () => {
    const byInvoice = await payment({ provider: 'TONPAYS' });
    const invoiceId = ctx.container.ids.uuid();
    await invoice(byInvoice, 'TONPAYS', { provider_invoice_id: invoiceId });
    const byCharge = await payment({ provider: 'CENTRALPAY', state: 'UNKNOWN' });
    const chargeId = ctx.container.ids.uuid();
    await invoice(byCharge, 'CENTRALPAY', { provider_charge_id: chargeId });
    expect(classifyListSearch(invoiceId)?.kind).toBe('UUID');
    expect(await found(invoiceId)).toEqual([byInvoice]);
    expect(await found(chargeId)).toEqual([byCharge]);
    // The uuid arms that were already there still answer.
    expect(await found(byInvoice)).toEqual([byInvoice]);
    // Another tenant's uuid-shaped provider id finds nothing here.
    const theirs = await payment({ scope: tenantB, provider: 'TONPAYS' });
    const theirInvoiceId = ctx.container.ids.uuid();
    await invoice(theirs, 'TONPAYS', {
      tenant_id: tenantB.tenantId,
      provider_invoice_id: theirInvoiceId,
    });
    expect(await found(theirInvoiceId)).toEqual([]);
  });

  it('keeps an answered ask-again on the timeline, for a viewer without audit.view, and shows a failed inquiry without a stale status (Codex review of #154)', async () => {
    const unknown = await payment({
      provider: 'TONPAYS',
      state: 'UNKNOWN',
      createdAt: new Date(Date.now() - 30 * 60_000),
    });
    await invoice(unknown, 'TONPAYS', {
      provider_status: 'pending',
      provider_paid: false,
      last_inquiry_at: new Date(Date.now() - 20 * 60_000),
    });
    expect(
      await ctx.container.payments.reinquireGatewayPayment(tenantA, owner, unknown, {
        idempotencyKey: 'ask-again-tl-1',
      }),
    ).toBe(true);
    // Inside the spacing minute: audited, but nothing was requested — not an entry.
    expect(
      await ctx.container.payments.reinquireGatewayPayment(tenantA, owner, unknown, {
        idempotencyKey: 'ask-again-tl-2',
      }),
    ).toBe(false);
    const entriesFor = async (actor: ActorContext) =>
      (await ctx.container.paymentTimeline.timeline(tenantA, actor, unknown)).entries;
    expect(
      (await entriesFor(owner)).filter((e) => e.kind === 'GATEWAY_REINQUIRE_REQUESTED'),
    ).toHaveLength(1);

    // The inquiry the request let through fails, and clears the request column.
    await new DrizzleGatewayInvoiceRepository(ctx.container.database.db).recordInquiry(
      tenantA,
      unknown,
      {
        status: null,
        paid: null,
        requestAmount: null,
        finalAmount: null,
        errorCode: 'HTTP_503',
        adoptInvoiceId: null,
        nextInquiryAt: null,
        postDeadline: true,
      },
      new Date(),
    );
    const cleared = (
      await exec(
        sql`SELECT reconcile_inquiry_requested_at, provider_status FROM gateway_invoices WHERE payment_id = ${unknown}`,
      )
    ).rows[0] as { reconcile_inquiry_requested_at: unknown; provider_status: string };
    expect(cleared).toEqual({ reconcile_inquiry_requested_at: null, provider_status: 'pending' });

    const support = adminActorFor(
      await createAdmin(ctx.container, tenantA, {
        username: 'rr-ask-again',
        roleKeys: ['receipt_reviewer'],
      }),
    );
    for (const actor of [owner, support]) {
      const entries = await entriesFor(actor);
      expect(entries.filter((e) => e.kind === 'GATEWAY_REINQUIRE_REQUESTED')).toHaveLength(1);
      expect(entries.find((e) => e.kind === 'GATEWAY_INQUIRY')).toMatchObject({
        errorCode: 'HTTP_503',
        providerStatus: null,
        providerPaid: null,
      });
    }
    const supports = await ctx.container.paymentTimeline.timeline(tenantA, support, unknown);
    expect(supports.withheld).toContain('AUDIT');
  });
});
