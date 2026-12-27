import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMERCE_ERROR_CODES,
  PAYMENT_GATEWAY_PROVIDERS,
  PLATFORM_ERROR_CODES,
  isNexaError,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type UserId,
  money,
} from '@nexa/contracts';
import type { FetchLike } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-adapter';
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
 * Payment routes: what an operator may configure, and what it does to a customer.
 *
 * Every case here is one of the ways a route could come to promise something it cannot
 * do, or refuse something it should allow:
 *
 *   - a route is `(tenant, provider)`, so one tenant's configuration is unreachable
 *     with the other tenant's actor and a provider outside the catalogue is refused
 *     before any query runs;
 *   - a view-only role can read and cannot write, and the refusal is the guard's rather
 *     than a missing button's;
 *   - a configuration that admits nothing — crossed bounds either side — is refused by
 *     the schema AND by the table;
 *   - the eligibility thresholds decide what the TOP-UP path does, not just what a read
 *     model reports;
 *   - the amount bounds bind together with `wallet.topup.minimum`, most-restrictive
 *     either side;
 *   - a status change is conditional, so a replay and a double-click both produce one
 *     change and one audit row;
 *   - and migration 0071 leaves an upgraded installation indistinguishable from a fresh
 *     one, applied twice.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

/** Every condition off, so each case turns on exactly the one it is about. */
const OPEN = {
  displayName: null,
  instructions: null,
  minAmountMinor: 0n,
  maxAmountMinor: 0n,
  eligibility: {
    activateAfterPayments: 0,
    deactivateAfterPayments: 0,
    activateAfterAccountDays: 0,
  },
  sortOrder: 0,
  // No top-up gift (D5): 0 is the default, and the case about the gift sets it.
  topupCashbackPercent: 0,
  // Offered for both purposes, the state every route starts in; the purposes suite
  // (`payment-gateway-purposes.test.ts`) is where one is switched off.
  allowServicePurchase: true,
  allowWalletTopup: true,
} as const;

describe('payment routes', () => {
  let ctx: TestContext;
  let ownerA: ActorContext;
  let ownerB: ActorContext;
  let viewerA: ActorContext;
  let customerA: UserId;
  const tonPaysV2Fetch = vi.fn<FetchLike>(async () =>
    Response.json({ success: false, code: 'not_found', data: null }, { status: 404 }),
  );

  beforeAll(async () => {
    ctx = await createTestContext({}, { tonPaysV2Fetch });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    tonPaysV2Fetch.mockClear();
    await ctx.reset();
    await ctx.container.roles.ensureSystemRoles(tenantA);
    await ctx.container.roles.ensureSystemRoles(tenantB);

    ownerA = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-pg', roleKeys: ['owner'] }),
    );
    ownerB = adminActorFor(
      await createAdmin(ctx.container, tenantB, { username: 'owner-pgb', roleKeys: ['owner'] }),
    );
    // `operator` holds `payments.gateways.view` and not the edit key — the pair the
    // seed contract defines, used here rather than a hand-built custom role so the
    // case fails if that contract changes.
    viewerA = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'viewer-pg', roleKeys: ['operator'] }),
    );

    const { customer } = await ctx.container.customers.resolveFromUpdate(
      tenantA,
      systemActor('resolve-880001'),
      {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-880001',
        telegramUserId: '880001',
        from: { id: 880001, first_name: 'نیما' },
        botInstanceId: BOT_A,
      },
    );
    customerA = customer.id;

    /*
     * The presets, because `offeredTopup` runs BEFORE the route is consulted and a
     * tenant with none refuses with `TOPUP_UNAVAILABLE` first. That ordering is right —
     * an amount has to be one this installation offers before asking which route could
     * carry it — so the fixture configures presets and the cases below are about the
     * route rather than about the amount being on the menu.
     */
    await setSetting('wallet.topup.presets', [
      { amountMinor: '100000', currency: 'IRT' },
      { amountMinor: '500000', currency: 'IRT' },
    ]);
  });

  // -------------------------------------------------------------------------
  // The roster, and who may touch it
  // -------------------------------------------------------------------------

  it('Codex #141 (rollback safety): a route row for a provider this binary does not know is not listed or offered', async () => {
    /*
     * The state a rollback leaves: a LATER release seeded a provider this code has no
     * descriptor for. The CHECK constraint (this release's roster) is lifted for the length
     * of the case to put such a row in, exactly as the older binary would find it.
     */
    const db = ctx.container.database.db;
    const roster = PAYMENT_GATEWAY_PROVIDERS.map((provider) => `'${provider}'`).join(', ');
    await db.execute(
      sql`ALTER TABLE payment_gateways DROP CONSTRAINT payment_gateways_provider_check`,
    );
    try {
      await db.execute(
        sql`INSERT INTO payment_gateways (tenant_id, provider, status)
            SELECT tenant_id, 'FUTURE_GATEWAY', 'ACTIVE' FROM payment_gateways
            WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
      );
      const { gateways } = await ctx.container.paymentGateways.list(tenantA, ownerA);
      expect(gateways.map((gateway) => gateway.provider)).not.toContain('FUTURE_GATEWAY');
      const routes = await ctx.container.paymentGateways.routesFor(
        tenantA,
        customerA,
        'WALLET_TOPUP',
        money(100_000n, 'IRT'),
      );
      expect(routes.map((route) => route.provider)).not.toContain('FUTURE_GATEWAY');
    } finally {
      await db.execute(sql`DELETE FROM payment_gateways WHERE provider = 'FUTURE_GATEWAY'`);
      await db.execute(
        sql.raw(
          `ALTER TABLE payment_gateways ADD CONSTRAINT payment_gateways_provider_check CHECK (provider IN (${roster}))`,
        ),
      );
    }
  });

  it('seeds each tenant exactly the routes this release can operate', async () => {
    const { gateways, currency } = await ctx.container.paymentGateways.list(tenantA, ownerA);
    // In render order `(sort_order, provider)`: every seeded route has sort order 0.
    expect(gateways.map((gateway) => gateway.provider)).toEqual([
      'CENTRALPAY',
      'CUSTOM',
      'MANUAL_TRANSFER',
      'NOWPAYMENTS',
      'RIALIT',
      'TELEGRAM_STARS',
      'TETRAPAY',
      'TONPAYS',
      'TONPAYS_TELEGRAM',
      'TONPAYS_V2',
    ]);
    // NOWPayments needs a key and an IPN secret: seeded DISABLED like TonPays.
    expect(gateways.find((gateway) => gateway.provider === 'NOWPAYMENTS')?.status).toBe('DISABLED');
    // CentralPay needs a key and a verify key: seeded DISABLED like TonPays.
    expect(gateways.find((gateway) => gateway.provider === 'CENTRALPAY')?.status).toBe('DISABLED');
    // TetraPay needs a key: seeded DISABLED like TonPays (its webhook secret is optional).
    expect(gateways.find((gateway) => gateway.provider === 'TETRAPAY')?.status).toBe('DISABLED');
    // Rialit (Round 9) needs a key: seeded DISABLED like TonPays.
    expect(gateways.find((gateway) => gateway.provider === 'RIALIT')?.status).toBe('DISABLED');
    // The custom gateway (Round 10) needs its secret and its bridge address: seeded DISABLED.
    expect(gateways.find((gateway) => gateway.provider === 'CUSTOM')?.status).toBe('DISABLED');
    const route = gateways.find((gateway) => gateway.provider === 'MANUAL_TRANSFER');
    expect(route?.status).toBe('ACTIVE');
    // WP11A: a route that needs a credential is seeded DISABLED, with no key.
    expect(gateways.find((gateway) => gateway.provider === 'TONPAYS')?.status).toBe('DISABLED');
    // TonPays Telegram: its own route, seeded DISABLED like the website one.
    expect(gateways.find((gateway) => gateway.provider === 'TONPAYS_TELEGRAM')?.status).toBe(
      'DISABLED',
    );
    expect(gateways.find((gateway) => gateway.provider === 'TONPAYS_V2')).toMatchObject({
      status: 'DISABLED',
      tonpaysV2Mode: 'HOSTED',
      tonpaysV2Source: 'TELEGRAM',
    });
    // Package A: a route priced by an operator's rate is seeded DISABLED, with no rate.
    const stars = gateways.find((gateway) => gateway.provider === 'TELEGRAM_STARS');
    expect(stars?.status).toBe('DISABLED');
    expect(stars?.providerUnitRateMinor).toBeNull();
    // NULL, not a name: provisioning does not invent customer-facing copy.
    expect(route?.displayName).toBeNull();
    expect(route?.minAmountMinor).toBe(0n);
    expect(route?.maxAmountMinor).toBe(0n);
    expect(route?.activateAfterPayments).toBe(0);
    // The denomination travels with the list, so a surface cannot pair them wrongly.
    expect(currency).toBe('IRT');
  });

  it('refuses a provider outside the catalogue before it reaches a query', async () => {
    await expect(
      ctx.container.paymentGateways.configure(tenantA, ownerA, {
        idempotencyKey: 'gw-bogus-1',
        provider: 'ZARINPAL',
        config: { ...OPEN },
      }),
    ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID });
  });

  it('replaces a V2 API key with no previous obligation and keeps the legacy routes untouched', async () => {
    const service = ctx.container.paymentGateways;
    await service.setCredential(tenantA, ownerA, {
      idempotencyKey: 'gw-v2-initial-key',
      provider: 'TONPAYS_V2',
      apiKey: 'tpk_fixture_original',
    });
    const replaced = await service.setCredential(tenantA, ownerA, {
      idempotencyKey: 'gw-v2-replace-key',
      provider: 'TONPAYS_V2',
      apiKey: 'tpk_fixture_replacement',
    });
    expect(replaced).toMatchObject({ provider: 'TONPAYS_V2', status: 'DISABLED' });
    expect(tonPaysV2Fetch).toHaveBeenCalledTimes(1);
    const [url, options] = tonPaysV2Fetch.mock.calls[0]!;
    expect(String(url)).toMatch(
      /^https:\/\/api\.tonpays\.org\/api\/v2\/invoices\/NX[0-9a-f]{18}\/$/u,
    );
    expect(options.method).toBe('GET');
    expect(new Headers(options.headers).get('X-API-Key')).toBe('tpk_fixture_replacement');
    const records = await ctx.container.database.db.execute(sql`
      SELECT provider FROM payment_gateway_credentials
      WHERE tenant_id = ${tenantA.tenantId} AND provider IN ('TONPAYS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2')
      ORDER BY provider
    `);
    expect(records.rows).toEqual([{ provider: 'TONPAYS_V2' }]);
  });

  it('lets a view-only role read and refuses its writes at the guard', async () => {
    const { gateways } = await ctx.container.paymentGateways.list(tenantA, viewerA);
    expect(gateways).toHaveLength(PAYMENT_GATEWAY_PROVIDERS.length);

    const refused = await ctx.container.paymentGateways
      .setStatus(tenantA, viewerA, {
        idempotencyKey: 'gw-viewer-1',
        provider: 'MANUAL_TRANSFER',
        status: 'DISABLED',
      })
      .catch((error: unknown) => error);
    expect(isNexaError(refused)).toBe(true);

    // And nothing moved: the refusal is the guard's, not a missing button's.
    const after = await ctx.container.paymentGateways.list(tenantA, ownerA);
    expect(after.gateways.find((gateway) => gateway.provider === 'MANUAL_TRANSFER')?.status).toBe(
      'ACTIVE',
    );
  });

  it('cannot configure or read across tenants', async () => {
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-iso-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, displayName: 'Only tenant A', sortOrder: 7 },
    });

    // Tenant B's own route is untouched — the key is `(tenant, provider)`, so the two
    // rows cannot be confused however identical their provider is.
    const { gateways } = await ctx.container.paymentGateways.list(tenantB, ownerB);
    const manualB = gateways.find((gateway) => gateway.provider === 'MANUAL_TRANSFER');
    expect(manualB?.displayName).toBeNull();
    expect(manualB?.sortOrder).toBe(0);

    // And tenant A's actor reaches nothing in tenant B.
    await expect(ctx.container.paymentGateways.list(tenantB, ownerA)).rejects.toSatisfy(
      isNexaError,
    );
  });

  // -------------------------------------------------------------------------
  // The configuration a route refuses to hold
  // -------------------------------------------------------------------------

  it('refuses a maximum below the minimum, and the table refuses it too', async () => {
    await expect(
      ctx.container.paymentGateways.configure(tenantA, ownerA, {
        idempotencyKey: 'gw-window-1',
        provider: 'MANUAL_TRANSFER',
        // Built past the schema on purpose: this case is about the LAST line of
        // defence, and a hand-written UPDATE is what meets it.
        config: { ...OPEN, minAmountMinor: 500_000n, maxAmountMinor: 100_000n },
      }),
    ).rejects.toSatisfy(() => true);

    const direct = await ctx.container.database.db
      .execute(
        sql`UPDATE payment_gateways SET min_amount_minor = 500000, max_amount_minor = 100000
            WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
      )
      .then(() => null)
      .catch((error: unknown) => error);
    expect(direct).not.toBeNull();
  });

  it('refuses payment-count bounds that cross, in the schema and in the table', async () => {
    await expect(
      ctx.container.paymentGateways.configure(tenantA, ownerA, {
        idempotencyKey: 'gw-cross-1',
        provider: 'MANUAL_TRANSFER',
        config: {
          ...OPEN,
          eligibility: {
            activateAfterPayments: 5,
            deactivateAfterPayments: 5,
            activateAfterAccountDays: 0,
          },
        },
      }),
    ).rejects.toSatisfy(() => true);

    const direct = await ctx.container.database.db
      .execute(
        sql`UPDATE payment_gateways
               SET activate_after_payments = 5, deactivate_after_payments = 5
             WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
      )
      .then(() => null)
      .catch((error: unknown) => error);
    expect(direct).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // What the thresholds do to a real payment
  // -------------------------------------------------------------------------

  it('refuses a top-up when no route is eligible for this customer', async () => {
    // Two confirmed payments are needed and the customer has none.
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-elig-1',
      provider: 'MANUAL_TRANSFER',
      config: {
        ...OPEN,
        eligibility: {
          activateAfterPayments: 2,
          deactivateAfterPayments: 0,
          activateAfterAccountDays: 0,
        },
      },
    });

    const refused = await ctx.container.payments
      .requestWalletTopup(
        { ...tenantA, botInstanceId: BOT_A },
        systemActor('gw-elig-turn'),
        customerA,
        { idempotencyKey: 'topup-elig-1', amountMinor: 500_000n },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
    });

    // No payment was issued. A refusal that left an invoice behind would be the worst
    // of both: a customer holding bank details for a route they may not use.
    const { rows } = (await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS total FROM payments WHERE tenant_id = ${tenantA.tenantId}`,
    )) as unknown as { rows: { total: number }[] };
    expect(rows[0]?.total).toBe(0);
  });

  it('refuses a route whose bounds were written in another currency, until they are re-saved', async () => {
    // Bounds saved while the installation sells in IRT: they MEAN IRT.
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-cur-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, minAmountMinor: 100_000n },
    });
    const before = (await ctx.container.paymentGateways.list(tenantA, ownerA)).gateways.find(
      (gateway) => gateway.provider === 'MANUAL_TRANSFER',
    );
    expect(before?.boundsCurrency).toBe('IRT');

    /*
     * The installation switches to IRR. The bounds used to be relabelled with whatever
     * `sales.currency` was at comparison time, so `100000` silently became 100000 IRR —
     * a tenth of what the operator had set, with no bound edited and no conversion
     * performed. The route now fails closed on the mismatch its own error code always
     * named, and the record shows the operator why.
     */
    await setSetting('sales.currency', 'IRR');
    await setSetting('wallet.topup.presets', [{ amountMinor: '500000', currency: 'IRR' }]);

    const refused = await ctx.container.payments
      .requestWalletTopup(
        { ...tenantA, botInstanceId: BOT_A },
        systemActor('gw-cur-turn-1'),
        customerA,
        { idempotencyKey: 'topup-cur-1', amountMinor: 500_000n },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE });
    const stale = (await ctx.container.paymentGateways.list(tenantA, ownerA)).gateways.find(
      (gateway) => gateway.provider === 'MANUAL_TRANSFER',
    );
    expect(stale?.boundsCurrency).toBe('IRT');

    // Re-saving the bounds is the operator confirming what they mean now.
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-cur-2',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, minAmountMinor: 100_000n },
    });
    const after = (await ctx.container.paymentGateways.list(tenantA, ownerA)).gateways.find(
      (gateway) => gateway.provider === 'MANUAL_TRANSFER',
    );
    expect(after?.boundsCurrency).toBe('IRR');

    const issued = await ctx.container.payments.requestWalletTopup(
      { ...tenantA, botInstanceId: BOT_A },
      systemActor('gw-cur-turn-2'),
      customerA,
      { idempotencyKey: 'topup-cur-2', amountMinor: 500_000n },
    );
    expect(issued.payment.amount.currency).toBe('IRR');
  });

  it('treats a route the previous release wrote without a denomination as that release did', async () => {
    /*
     * The column is nullable THIS release on purpose — `OQ-5H-05` — because the previous
     * release still provisions the zero row without it during a rolling update. This is
     * that row: the only way a NULL can exist after 0078, so the row is made the way that
     * release made it rather than through any path this release offers.
     */
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-null-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, minAmountMinor: 200_000n },
    });
    await ctx.container.database.db.execute(
      sql`UPDATE payment_gateways SET bounds_currency = NULL
           WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
    );
    const legacy = (await ctx.container.paymentGateways.list(tenantA, ownerA)).gateways.find(
      (gateway) => gateway.provider === 'MANUAL_TRANSFER',
    );
    expect(legacy?.boundsCurrency).toBeNull();

    // That release relabelled the bounds with the amount's currency, so a NULL means
    // exactly that: the top-up is offered, not refused for a mismatch it cannot have.
    const issued = await ctx.container.payments.requestWalletTopup(
      { ...tenantA, botInstanceId: BOT_A },
      systemActor('gw-null-turn-1'),
      customerA,
      { idempotencyKey: 'topup-null-1', amountMinor: 500_000n },
    );
    expect(issued.payment.amount.currency).toBe('IRT');

    // And the bound is still a bound: below the minimum is still refused.
    const refused = await ctx.container.payments
      .requestWalletTopup(
        { ...tenantA, botInstanceId: BOT_A },
        systemActor('gw-null-turn-2'),
        customerA,
        { idempotencyKey: 'topup-null-2', amountMinor: 100_000n },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_AMOUNT_REJECTED,
    });
  });

  it('refuses a top-up when the only route is DISABLED', async () => {
    await ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
      idempotencyKey: 'gw-off-1',
      provider: 'MANUAL_TRANSFER',
      status: 'DISABLED',
    });

    const refused = await ctx.container.payments
      .requestWalletTopup(
        { ...tenantA, botInstanceId: BOT_A },
        systemActor('gw-off-turn'),
        customerA,
        { idempotencyKey: 'topup-off-1', amountMinor: 500_000n },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
    });
  });

  it('refuses an amount above the route maximum, and names which side it fell on', async () => {
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-max-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, maxAmountMinor: 100_000n },
    });

    const refused = await ctx.container.payments
      .requestWalletTopup(
        { ...tenantA, botInstanceId: BOT_A },
        systemActor('gw-max-turn'),
        customerA,
        { idempotencyKey: 'topup-max-1', amountMinor: 500_000n },
      )
      .catch((error: unknown) => error);
    /*
     * Its own code, and the detail says ABOVE_MAXIMUM. A preset outside a route's
     * bounds is a misconfiguration an operator fixes, and answering it as "no route
     * available" would send them to the eligibility thresholds instead of to the two
     * numbers that actually refused.
     */
    expect(refused).toMatchObject({
      code: COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_AMOUNT_REJECTED,
      details: { side: 'ABOVE_MAXIMUM' },
    });
  });

  it('issues a top-up when the route admits both the customer and the amount', async () => {
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-ok-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, minAmountMinor: 100_000n, maxAmountMinor: 1_000_000n },
    });

    const instruction = await ctx.container.payments.requestWalletTopup(
      { ...tenantA, botInstanceId: BOT_A },
      systemActor('gw-ok-turn'),
      customerA,
      { idempotencyKey: 'topup-ok-1', amountMinor: 500_000n },
    );
    expect(instruction.payment.state).toBe('PENDING');
    expect(instruction.payment.method).toBe('MANUAL_TRANSFER');
    expect(instruction.payment.amount).toEqual(money(500_000n, 'IRT'));
  });

  // -------------------------------------------------------------------------
  // The status transition
  // -------------------------------------------------------------------------

  it('answers a repeated status change once, with one audit row', async () => {
    const first = await ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
      idempotencyKey: 'gw-idem-1',
      provider: 'MANUAL_TRANSFER',
      status: 'DISABLED',
    });
    expect(first.status).toBe('DISABLED');

    // The same key and the same payload: a replay, answered from the store.
    const replayed = await ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
      idempotencyKey: 'gw-idem-1',
      provider: 'MANUAL_TRANSFER',
      status: 'DISABLED',
    });
    expect(replayed.status).toBe('DISABLED');

    // A DIFFERENT key asking for the state it is already in: a no-op, and it must not
    // write an audit row for a change that did not happen.
    const again = await ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
      idempotencyKey: 'gw-idem-2',
      provider: 'MANUAL_TRANSFER',
      status: 'DISABLED',
    });
    expect(again.status).toBe('DISABLED');

    const { rows } = (await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS total FROM audit_logs
           WHERE tenant_id = ${tenantA.tenantId} AND action = 'payment_gateway.set_status'`,
    )) as unknown as { rows: { total: number }[] };
    expect(rows[0]?.total).toBe(1);
  });

  it('restricts a pilot to an active admin of this tenant with permission to edit gateways', async () => {
    const provider = 'MANUAL_TRANSFER';
    const amount = money(500_000n, 'IRT');
    const scope = { ...tenantA, botInstanceId: BOT_A };
    const { gateways } = await ctx.container.paymentGateways.list(tenantA, ownerA);
    const legacy = gateways.find((gateway) => gateway.provider === provider);
    expect(legacy).toMatchObject({ status: 'ACTIVE', rolloutAudience: 'ALL' });
    const beforeCutover = await ctx.container.legacyCutover.stopSalesFacts(tenantA);
    const command = {
      idempotencyKey: 'gw-start-pilot',
      provider,
      status: 'ACTIVE',
      rolloutAudience: 'AUTHORIZED_ADMINS',
    } as const;
    await expect(
      ctx.container.paymentGateways.setStatus(tenantA, viewerA, command),
    ).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      details: { permission: 'payments.gateways.edit' },
    });
    const activationStartedAt = ctx.container.clock.now().toISOString();
    await expect(
      ctx.container.paymentGateways.setStatus(tenantA, ownerA, command),
    ).resolves.toMatchObject({
      status: 'ACTIVE',
      rolloutAudience: 'AUTHORIZED_ADMINS',
    });
    const activationFinishedAt = ctx.container.clock.now().toISOString();
    const stored = await ctx.container.database.db.execute(
      sql`SELECT status, rollout_audience FROM payment_gateways
           WHERE tenant_id = ${tenantA.tenantId} AND provider = ${provider}`,
    );
    expect(stored.rows).toEqual([{ status: 'DISABLED', rollout_audience: 'AUTHORIZED_ADMINS' }]);
    expect(await ctx.container.legacyCutover.stopSalesFacts(tenantA)).toMatchObject({
      gatewaysActive: beforeCutover.gatewaysActive,
    });
    await expect(
      ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
        idempotencyKey: 'gw-legacy-status',
        provider,
        status: 'ACTIVE',
      }),
    ).resolves.toMatchObject({ rolloutAudience: 'AUTHORIZED_ADMINS' });

    const visible = async () =>
      (
        await ctx.container.paymentGateways.visibleRoutesFor(
          scope,
          customerA,
          'WALLET_TOPUP',
          amount,
        )
      ).map((route) => route.provider);
    const manualOrderOffered = () =>
      ctx.container.payments.manualTransferOffered(scope, 'SERVICE_PURCHASE', customerA);
    const issue = (key: string) =>
      ctx.container.payments.requestWalletTopupTyped(scope, systemActor(key), customerA, {
        idempotencyKey: key,
        provider,
        amount,
      });

    // The exact same Telegram identity holding an owner role in another tenant is not eligible.
    await createAdmin(ctx.container, tenantB, {
      username: 'pilot-owner-elsewhere',
      roleKeys: ['owner'],
      telegramUserId: '880001',
    });
    expect(await visible()).not.toContain(provider);
    expect(await manualOrderOffered()).toBe(false);
    await expect(issue('gw-foreign-admin')).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED,
    });

    const viewer = await createAdmin(ctx.container, tenantA, {
      username: 'pilot-viewer',
      roleKeys: ['operator'],
      telegramUserId: '880001',
    });
    expect(await visible()).not.toContain(provider);
    await expect(issue('gw-view-only')).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED,
    });

    const roles = await ctx.container.roles.idsForKeys(tenantA, ['owner']);
    const ownerRole = roles.found.get('owner');
    if (ownerRole === undefined) throw new Error('Owner role not found');
    await ctx.container.roles.setAdminRoles(tenantA, viewer.id, [ownerRole], null);
    expect(await visible()).toContain(provider);
    expect(await manualOrderOffered()).toBe(true);
    const { payment } = await issue('gw-pilot-attempt');
    expect(payment.state).toBe('PENDING');

    await ctx.container.admins.setStatus(tenantA, viewer.id, 'DISABLED', ctx.container.clock.now());
    expect(await visible()).not.toContain(provider);
    expect(await manualOrderOffered()).toBe(false);
    await expect(
      ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
        idempotencyKey: 'gw-end-pilot',
        provider,
        status: 'DISABLED',
      }),
    ).resolves.toMatchObject({ status: 'DISABLED', rolloutAudience: 'ALL' });
    await expect(issue('gw-pilot-attempt')).resolves.toMatchObject({ payment: { id: payment.id } });
    expect(await ctx.container.legacyCutover.stopSalesFacts(tenantA)).toMatchObject({
      gatewaysActive: beforeCutover.gatewaysActive - 1,
    });

    await ctx.container.paymentGateways.setStatus(tenantA, ownerA, {
      idempotencyKey: 'gw-public-rollout',
      provider,
      status: 'ACTIVE',
      rolloutAudience: 'ALL',
    });
    expect(await visible()).toContain(provider);
    expect(await manualOrderOffered()).toBe(true);
    const audit = await ctx.container.database.db.execute(
      sql`SELECT actor_id, actor_label, before, after,
                 occurred_at BETWEEN ${activationStartedAt}::timestamptz
                                 AND ${activationFinishedAt}::timestamptz AS at_activation
           FROM audit_logs WHERE tenant_id = ${tenantA.tenantId} AND action = 'payment_gateway.set_status'
             AND result = 'SUCCESS'`,
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows).toContainEqual(
      expect.objectContaining({
        actor_id: ownerA.id,
        actor_label: ownerA.label,
        at_activation: true,
        before: expect.objectContaining({ status: 'ACTIVE', rolloutAudience: 'ALL' }),
        after: expect.objectContaining({ status: 'ACTIVE', rolloutAudience: 'AUTHORIZED_ADMINS' }),
      }),
    );
  });

  it('audits a configuration change with a before and an after', async () => {
    await ctx.container.paymentGateways.configure(tenantA, ownerA, {
      idempotencyKey: 'gw-audit-1',
      provider: 'MANUAL_TRANSFER',
      config: { ...OPEN, displayName: 'کارت به کارت', minAmountMinor: 200_000n },
    });

    const { rows } = (await ctx.container.database.db.execute(
      sql`SELECT before, after FROM audit_logs
           WHERE tenant_id = ${tenantA.tenantId} AND action = 'payment_gateway.configure'`,
    )) as unknown as {
      rows: { before: Record<string, unknown>; after: Record<string, unknown> }[];
    };
    expect(rows).toHaveLength(1);
    // The amounts are STRINGS in the payload, because a bigint does not survive JSON.
    expect(rows[0]?.before).toMatchObject({ displayName: null, minAmountMinor: '0' });
    expect(rows[0]?.after).toMatchObject({
      displayName: 'کارت به کارت',
      minAmountMinor: '200000',
    });
  });

  it('refuses every write once the scope has stopped accepting work', async () => {
    await ctx.container.database.db.execute(
      sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}`,
    );

    const refused = await ctx.container.paymentGateways
      .setStatus(tenantA, ownerA, {
        idempotencyKey: 'gw-stopped-1',
        provider: 'MANUAL_TRANSFER',
        status: 'DISABLED',
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID });
  });

  // -------------------------------------------------------------------------
  // The upgrade path
  // -------------------------------------------------------------------------

  describe('migration 0071', () => {
    /**
     * The shipped FILE, sliced at its first statement.
     *
     * Reading the file rather than restating its SQL is the rule
     * `payment-accounts.test.ts` and `recovery-permission-backfill.test.ts` both
     * follow: a test carrying its own copy would pass while the shipped file said
     * something else.
     */
    const backfill = () => {
      const file = readFileSync('apps/api/drizzle/0071_payment_gateway_backfill.sql', 'utf8');
      const start = file.indexOf('INSERT INTO "payment_gateways"');
      expect(start).toBeGreaterThan(-1);
      return file.slice(start);
    };

    /**
     * The shipped 0078, the same way: the statement that gives 0071's rows their
     * denomination, which is what an installation upgrading through both releases runs.
     */
    const denominate = () => {
      const file = readFileSync(
        'apps/api/drizzle/0078_payment_gateway_bounds_currency_backfill.sql',
        'utf8',
      );
      const start = file.indexOf('UPDATE "payment_gateways"');
      expect(start).toBeGreaterThan(-1);
      return file.slice(start);
    };

    /**
     * 0071 ran in a schema with no `bounds_currency`; 0077 added it nullable and 0078
     * filled it. An installation upgrading through both releases runs them in that
     * order, so the replay does too: 0071's rows arrive with a NULL, and 0078 is what
     * gives them their denomination.
     */
    async function asUpgradeThrough0071(fn: () => Promise<void>): Promise<void> {
      await fn();
      await ctx.container.database.withClient((client) => client.query(denominate()));
    }

    /**
     * What the role half must produce, written out rather than derived from
     * `ROLE_SEEDS`. Deriving it would run the same computation the migration
     * implements and agree with it however wrong both were.
     */
    const EXPECTED_GRANTS = [
      'finance:payments.gateways.edit',
      'finance:payments.gateways.view',
      'observer:payments.gateways.view',
      'operator:payments.gateways.view',
      'owner:payments.gateways.edit',
      'owner:payments.gateways.view',
    ];

    it('reaches an installation that predates this release, and is safe to apply twice', async () => {
      // As a pre-5C installation: no routes, and no gateway grant on any role.
      await ctx.container.database.db.execute(
        sql`DELETE FROM payment_gateways WHERE tenant_id = ${tenantA.tenantId}`,
      );
      await ctx.container.database.db.execute(
        sql`DELETE FROM role_permissions
             WHERE tenant_id = ${tenantA.tenantId}
               AND permission_key LIKE 'payments.gateways.%'`,
      );
      expect(await grantsIn(tenantA.tenantId)).toEqual([]);

      await asUpgradeThrough0071(async () => {
        await ctx.container.database.withClient((client) => client.query(backfill()));
        await ctx.container.database.withClient((client) => client.query(backfill()));
      });

      expect(await grantsIn(tenantA.tenantId)).toEqual(EXPECTED_GRANTS);

      const { gateways } = await ctx.container.paymentGateways.list(tenantA, ownerA);
      expect(gateways).toHaveLength(1);
      expect(gateways[0]?.status).toBe('ACTIVE');
      expect(gateways[0]?.displayName).toBeNull();
      expect(gateways[0]?.minAmountMinor).toBe(0n);
      // 0078 gave the upgraded row the denomination its bounds always meant: the
      // registry default, since this tenant has no `sales.currency` row.
      expect(gateways[0]?.boundsCurrency).toBe('IRT');
    });

    it('never resets a route an operator has already tuned', async () => {
      await ctx.container.paymentGateways.configure(tenantA, ownerA, {
        idempotencyKey: 'gw-tuned-1',
        provider: 'MANUAL_TRANSFER',
        config: { ...OPEN, displayName: 'Tuned', minAmountMinor: 750_000n, sortOrder: 3 },
      });

      await asUpgradeThrough0071(async () => {
        await ctx.container.database.withClient((client) => client.query(backfill()));
      });

      const { gateways } = await ctx.container.paymentGateways.list(tenantA, ownerA);
      // By provider: TonPays (WP11A) sorts ahead of a route an operator moved to 3.
      const tuned = gateways.find((gateway) => gateway.provider === 'MANUAL_TRANSFER');
      expect(tuned?.displayName).toBe('Tuned');
      expect(tuned?.minAmountMinor).toBe(750_000n);
      expect(tuned?.sortOrder).toBe(3);
    });
  });

  async function setSetting(key: string, value: unknown): Promise<void> {
    await ctx.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, ${key},
              ${JSON.stringify(value)}::jsonb, 1, now())
      ON CONFLICT (tenant_id, setting_key)
        DO UPDATE SET value = ${JSON.stringify(value)}::jsonb, version = setting_values.version + 1`);
  }

  async function grantsIn(tenantId: string): Promise<string[]> {
    const rows = (await ctx.container.database.db.execute(
      sql`
      SELECT r.key AS role_key, rp.permission_key
      FROM role_permissions rp JOIN roles r ON r.id = rp.role_id AND r.tenant_id = rp.tenant_id
      WHERE rp.tenant_id = ${tenantId} AND rp.permission_key LIKE 'payments.gateways.%'
      ORDER BY r.key, rp.permission_key` as never,
    )) as unknown as {
      rows: { role_key: string; permission_key: string }[];
    };
    return rows.rows.map((row) => `${row.role_key}:${row.permission_key}`);
  }
  /**
   * The toggle has to switch something off, and before this it half did.
   *
   * `FBR-002` records the enable/disable control as deciding "whether customers can pay
   * through that route at all". 5C bound it to the wallet top-up path and nowhere else,
   * so an operator could switch MANUAL_TRANSFER off and watch ORDER payments keep
   * arriving through it. This is the read that both surfaces now consult; the order path
   * itself is proved in `payments.test.ts`.
   *
   * STATUS only, deliberately: the route's bounds and eligibility thresholds are
   * `OQ-5C-01`, an open product decision, and this case would pass either way.
   */
  it('stops offering the manual transfer once the operator switches the route off', async () => {
    expect(await ctx.container.payments.manualTransferOffered(tenantA)).toBe(true);

    await ctx.container.database.db.execute(
      sql`UPDATE payment_gateways SET status = 'DISABLED'
           WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
    );
    expect(await ctx.container.payments.manualTransferOffered(tenantA)).toBe(false);

    await ctx.container.database.db.execute(
      sql`UPDATE payment_gateways SET status = 'ACTIVE'
           WHERE tenant_id = ${tenantA.tenantId} AND provider = 'MANUAL_TRANSFER'`,
    );
    expect(await ctx.container.payments.manualTransferOffered(tenantA)).toBe(true);
  });

  /** The other half of the same answer: no destination, nothing offered. */
  it('stops offering it when the last enabled account goes away', async () => {
    await ctx.container.database.db.execute(
      sql`UPDATE payment_accounts SET enabled = false, is_default = false
           WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect(await ctx.container.payments.manualTransferOffered(tenantA)).toBe(false);
  });
});
