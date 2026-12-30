import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  AUTH_ROUTES,
  SESSION_COOKIE_NAME,
  TETRAPAY_ADMIN_ROUTES,
  TETRAPAY_BASE_URL,
  TETRAPAY_EVENT_HEADER,
  TETRAPAY_EVENT_ID_HEADER,
  TETRAPAY_SANDBOX_BASE_URL,
  TETRAPAY_SANDBOX_HEADER,
  TETRAPAY_SIGNATURE_HEADER,
  money,
  tetraPayConsoleSchema,
  tetraPaySandboxAttemptViewSchema,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type TenantContext,
  type TetraPaySandboxAttemptView,
  type UserId,
} from '@nexa/contracts';
import { DrizzleReportingRepository } from '../../apps/api/src/modules/commerce/reporting/infrastructure/drizzle-reporting.repository';
import { tetrapaySignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/tetrapay-signature';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  createTestContext,
  SEED_IDS,
  tenantA,
  tenantB,
  testConfig,
  type TestContext,
} from './harness';

const BOT = SEED_IDS.botA1 as BotInstanceId;
const KEY = 'tp_live_local_mock_only';
const SECRET = 'whsec_local_mock_only';
const walletAmount = 10_000n;
const requestedRial = 100_000n;
const ACTOR = (id: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: id as CorrelationId,
});

type Link = {
  host: string;
  orderId: string;
  token: string;
  amount: bigint;
  create: Record<string, unknown>;
  status: 'created' | 'pending' | 'paid' | 'expired';
  method: 'card' | 'online' | null;
  received: bigint | null;
  partial: boolean;
  underpaid: boolean;
};

class Provider {
  readonly links: Link[] = [];
  readonly requests: { host: string; verb: string; path: string }[] = [];
  disabled = false;
  missing = false;
  rateLimit = false;
  loseCreateResponse = false;
  loseDecision: 'before' | 'after' | null = null;

  readonly fetch: typeof globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    const base = url.origin + '/api/v1';
    const verb = options?.method ?? 'GET';
    const path = url.pathname.slice('/api/v1'.length);
    expect([TETRAPAY_BASE_URL, TETRAPAY_SANDBOX_BASE_URL]).toContain(base);
    expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    this.requests.push({ host: base, path, verb });
    if (this.disabled && base === TETRAPAY_SANDBOX_BASE_URL)
      return this.json(403, { error: { code: 'SANDBOX_DISABLED' } });
    if (this.rateLimit && base === TETRAPAY_SANDBOX_BASE_URL)
      return this.json(429, { error: { code: 'RATE_LIMITED', retryAfter: 180 } });
    if (verb === 'POST' && path === '/payments') {
      const body = JSON.parse(String(options?.body)) as Record<string, unknown>;
      const orderId = String(body['order_id']);
      const amount = BigInt(String(body['amount']));
      const link: Link = {
        host: base,
        orderId,
        token: `tok-${this.links.length + 1}`,
        amount,
        create: body,
        status: 'created',
        method: null,
        received: null,
        partial: false,
        underpaid: false,
      };
      this.links.push(link);
      if (this.loseCreateResponse) throw new Error('Local mock lost the create response');
      return this.json(201, {
        ...this.figures(link),
        token: link.token,
        payment_url: `https://sandbox.tetra98.com/pay/${link.token}`,
        bot_payment_url: `https://t.me/TetraPayBot?start=sandbox_pay_${link.token}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
    }
    const [, , token, action, decision] = path.split('/');
    const link = this.links.find((l) => l.host === base && l.token === token);
    if (link === undefined || this.missing) return this.json(404, { error: { code: 'NOT_FOUND' } });
    if (action === 'partial') {
      if (this.loseDecision === 'before') throw new DOMException('timeout', 'AbortError');
      if (!link.underpaid) return this.json(409, { error: { code: 'NOT_UNDERPAID' } });
      link.underpaid = false;
      if (decision === 'accept') {
        this.pay(link, 'card', true);
      } else {
        link.status = 'created';
        link.received = null;
      }
      if (this.loseDecision === 'after') throw new DOMException('timeout', 'AbortError');
    }
    return this.json(200, {
      ...this.figures(link),
      token: link.token,
      order_id: link.orderId,
      status: link.status,
      method: link.method,
      paid_at: link.status === 'paid' ? new Date().toISOString() : null,
      ...(action === 'verify' ? { verified_before: false } : {}),
      ...(link.partial ? { partial: true } : {}),
      ...(link.underpaid
        ? {
            underpaid: {
              received_amount: (link.amount / 2n).toString(),
              shortfall: (link.amount / 2n + 1_000n).toString(),
              net_amount_if_accepted: (link.amount / 2n - 750n).toString(),
              fee_total_if_accepted: '750',
              decide_by: new Date(Date.now() + 3_600_000).toISOString(),
            },
          }
        : {}),
    });
  };

  private json(status: number, body: unknown) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  private figures(link: Link) {
    const payer = link.partial ? 500n : 1_000n;
    const merchant = link.partial ? 250n : 500n;
    return {
      amount: link.amount.toString(),
      payable_amount: (link.amount + payer).toString(),
      received_amount: link.received?.toString() ?? null,
      net_amount: ((link.partial ? link.amount / 2n - payer : link.amount) - merchant).toString(),
      fee_payer: payer.toString(),
      fee_merchant: merchant.toString(),
      fee_total: (payer + merchant).toString(),
    };
  }

  pay(link: Link, method: 'online' | 'card', partial = false) {
    link.status = 'paid';
    link.received = partial ? link.amount / 2n : link.amount + 1_000n;
    link.method = method;
    link.partial = partial;
  }

  underpay(link: Link) {
    link.status = 'pending';
    link.received = link.amount / 2n;
    link.underpaid = true;
  }
}

describe('TetraPay v1, with the real container and isolated database', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let customer: UserId;
  let provider: Provider;
  let seq = 0;

  const key = () => `tetrapay-v1-key-${++seq}`;
  const settings = (environment: 'SANDBOX' | 'PRODUCTION') =>
    ctx.container.tetraPay.configure(tenantA, owner, {
      environment,
      perPaymentWebhook: true,
      idempotencyKey: key(),
    });
  const create = (
    purpose: TetraPaySandboxAttemptView['purpose'] = 'WALLET_TOPUP',
    allowPartial = false,
  ) =>
    ctx.container.tetraPay.createSandbox(tenantA, owner, {
      idempotencyKey: key(),
      purpose,
      allowPartial,
      botInstanceId: BOT,
      amountRial: requestedRial.toString(),
    });
  const verify = (id: string) => ctx.container.tetraPay.readSandbox(tenantA, owner, id, 'verify');
  const db = () => ctx.container.database.db;
  const gateway = () => ctx.container.gatewayPayments;
  const consoleView = () => ctx.container.tetraPay.console(tenantA, owner);

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);
  afterAll(async () => ctx.close());
  afterEach(() => vi.restoreAllMocks());
  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'tetrav1-owner', roleKeys: ['owner'] }),
    );
    customer = (
      await ctx.container.customers.resolveFromUpdate(tenantA, ACTOR(key()), {
        intake: 'INTERNAL',
        idempotencyKey: key(),
        telegramUserId: '12341234',
        from: { id: 12341234, first_name: 'Test' },
        botInstanceId: BOT,
      })
    ).customer.id;
    await db()
      .execute(sql`UPDATE bot_instances SET username = 'tetra_v1_bot', webhook_url = 'https://example.test/telegram/webhook'
      WHERE tenant_id = ${tenantA.tenantId} AND id = ${BOT}`);
    await ctx.container.paymentGateways.setCredential(tenantA, owner, {
      provider: 'TETRAPAY',
      idempotencyKey: key(),
      apiKey: KEY,
    });
    await ctx.container.paymentGateways.setWebhookSecret(tenantA, owner, {
      provider: 'TETRAPAY',
      idempotencyKey: key(),
      secret: SECRET,
    });
    await ctx.container.paymentGateways.setStatus(tenantA, owner, {
      provider: 'TETRAPAY',
      idempotencyKey: key(),
      status: 'ACTIVE',
    });
    provider = new Provider();
    vi.spyOn(globalThis, 'fetch').mockImplementation(provider.fetch);
  });

  async function prodTopup() {
    const scope = { ...tenantA, botInstanceId: BOT };
    const attempt = await ctx.container.payments.requestGatewayTopup(
      scope,
      ACTOR(key()),
      customer,
      {
        provider: 'TETRAPAY',
        idempotencyKey: key(),
        amount: money(walletAmount, 'IRT'),
      },
    );
    await gateway().runOnce(tenantA);
    const link = provider.links.find((l) => l.host === TETRAPAY_BASE_URL);
    if (link === undefined) throw new Error('Production link was not created');
    return { paymentId: attempt.payment.id, link };
  }

  async function productionVerify(paymentId: string) {
    await db().execute(sql`UPDATE gateway_invoices SET next_inquiry_at = now() - interval '1 minute'
      WHERE payment_id = ${paymentId}`);
    await gateway().runOnce(tenantA);
  }

  async function effects() {
    const result = await db().execute(sql`SELECT
      (SELECT count(*)::int FROM payments) AS payments,
      (SELECT count(*)::int FROM wallet_entries) AS wallet,
      (SELECT count(*)::int FROM orders) AS orders,
      (SELECT count(*)::int FROM services) AS services,
      (SELECT count(*)::int FROM order_referral_commissions) AS commissions,
      (SELECT count(*)::int FROM referral_signup_gifts) AS referral_gifts,
      (SELECT count(*)::int FROM outbox_messages) AS outbox`);
    return result.rows[0];
  }

  function webhook(
    link: Link,
    sandbox: boolean,
    id: string,
    event: 'payment.paid' | 'payment.underpaid' = 'payment.paid',
  ) {
    const body = {
      event,
      event_id: id,
      token: link.token,
      order_id: link.orderId,
      status: event === 'payment.paid' ? 'paid' : 'pending',
      amount: link.amount.toString(),
      ...(sandbox ? { sandbox: true } : {}),
    };
    const raw = Buffer.from(JSON.stringify(body, null, 2));
    const t = String(Math.floor(Date.now() / 1000));
    return {
      body,
      raw,
      signature: `t=${t},v1=${tetrapaySignatureOf(SECRET, t, raw)}`,
      headers: { event, eventId: id, sandbox: sandbox ? 'true' : undefined },
    };
  }
  function deliverSandbox(event: ReturnType<typeof webhook>, scope: TenantContext = tenantA) {
    return ctx.container.tetraPay.receiveSandboxWebhook(
      scope,
      event.body,
      event.headers,
      event.signature,
      event.raw,
    );
  }

  it('defaults to Production, pauses new live checkouts in Sandbox, and verifies old Production on its original host', async () => {
    expect((await consoleView()).environment).toBe('PRODUCTION');
    const { paymentId, link } = await prodTopup();
    expect(link.create['callback_url']).toBe(`https://t.me/tetra_v1_bot?start=tp-${paymentId}`);
    await settings('SANDBOX');
    await expect(
      ctx.container.payments.requestGatewayTopup(tenantA, ACTOR(key()), customer, {
        provider: 'TETRAPAY',
        idempotencyKey: key(),
        amount: money(11_000n, 'IRT'),
      }),
    ).rejects.toMatchObject({ code: 'commerce.topup_not_offered' });
    provider.pay(link, 'online');
    await productionVerify(paymentId);
    const row = await db().execute(sql`SELECT p.state, gi.tetrapay_environment, gi.tetrapay_evidence
      FROM payments p JOIN gateway_invoices gi ON gi.payment_id = p.id WHERE p.id = ${paymentId}`);
    expect(row.rows[0]).toMatchObject({
      state: 'CONFIRMED',
      tetrapay_environment: 'PRODUCTION',
      tetrapay_evidence: {
        figures: { feePayerRial: '1000', feeMerchantRial: '500', netRial: '99500' },
      },
    });
  });

  it.each([
    ['WALLET_TOPUP', 'online', false, '100000', false],
    ['PURCHASE', 'card', false, null, true],
    ['RENEWAL', 'card', false, null, true],
    ['WALLET_TOPUP', 'card', true, '49500', false],
    ['PURCHASE', 'card', true, null, false],
    ['RENEWAL', 'card', true, null, false],
  ] as const)(
    'isolates %s / %s (partial %s) and preserves its host after the settings change',
    async (purpose, method, partial, credit, entitlement) => {
      const before = await effects();
      await settings('SANDBOX');
      const attempt = await create(purpose, partial);
      const link = provider.links[0]!;
      expect(link.host).toBe(TETRAPAY_SANDBOX_BASE_URL);
      expect(link.create).toMatchObject({
        allow_partial: partial,
        notify_underpaid: true,
        callback_url: `https://t.me/tetra_v1_bot?start=tps-${attempt.id}`,
        webhook_url: `https://example.test/payments/webhook/tetrapay-sandbox/${tenantA.tenantId}`,
      });
      provider.pay(link, method, partial);
      await settings('PRODUCTION');
      const result = await verify(attempt.id);
      expect(result).toMatchObject({
        environment: 'SANDBOX',
        state: 'PAID',
        testCreditRial: credit,
        testEntitlement: entitlement,
        evidence: { method, partial },
      });
      expect(provider.requests.every((request) => request.host === TETRAPAY_SANDBOX_BASE_URL)).toBe(
        true,
      );
      expect(await effects()).toEqual(before);
    },
  );

  it.each([
    ['pending', 'pending', 'OPEN'],
    ['failed', 'created', 'OPEN'],
    ['cancelled', 'created', 'OPEN'],
    ['expired', 'expired', 'EXPIRED'],
  ] as const)(
    'maps the official %s Sandbox scenario to provider status %s without a production write',
    async (_scenario, status, local) => {
      const before = await effects();
      await settings('SANDBOX');
      const attempt = await create();
      provider.links[0]!.status = status;
      expect(await verify(attempt.id)).toMatchObject({ state: local, evidence: { status } });
      expect(await effects()).toEqual(before);
    },
  );

  it('recovers a lost Sandbox create response by signed delivery without reissuing it', async () => {
    await settings('SANDBOX');
    const before = await effects();
    const input = {
      idempotencyKey: key(),
      purpose: 'WALLET_TOPUP' as const,
      amountRial: requestedRial.toString(),
      allowPartial: false,
      botInstanceId: BOT,
    };
    provider.loseCreateResponse = true;
    const attempt = await ctx.container.tetraPay.createSandbox(tenantA, owner, input);
    expect(attempt).toMatchObject({ state: 'UNKNOWN', paymentUrl: null });
    expect(await ctx.container.tetraPay.createSandbox(tenantA, owner, input)).toMatchObject({
      id: attempt.id,
      state: 'UNKNOWN',
    });
    const [link] = provider.links;
    provider.pay(link!, 'card');
    expect(await deliverSandbox(webhook(link!, true, key()))).toBe('OK');
    await ctx.container.tetraPay.runOnce(tenantA);
    expect((await consoleView()).attempts[0]).toMatchObject({
      id: attempt.id,
      state: 'PAID',
      testCreditRial: requestedRial.toString(),
    });
    expect(provider.requests.map(({ verb, path }) => [verb, path])).toEqual([
      ['POST', '/payments'],
      ['POST', `/payments/${link!.token}/verify`],
    ]);
    expect(await effects()).toEqual(before);
  });

  it('reports Sandbox disabled and never retries against Production', async () => {
    await settings('SANDBOX');
    provider.disabled = true;
    expect(await create()).toMatchObject({
      state: 'REFUSED',
      errorCode: 'tetrapay.SANDBOX_DISABLED',
    });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.host).toBe(TETRAPAY_SANDBOX_BASE_URL);
  });

  it('keeps separate quota and provider Retry-After, and handles deleted Sandbox tokens', async () => {
    await settings('SANDBOX');
    const attempt = await create();
    provider.missing = true;
    expect(await verify(attempt.id)).toMatchObject({ errorCode: 'tetrapay.NOT_FOUND' });
    await db().execute(
      sql`UPDATE tetrapay_sandbox_attempts SET retained_until = now() - interval '1 second' WHERE id = ${attempt.id}`,
    );
    expect(await verify(attempt.id)).toMatchObject({ state: 'PURGED', paymentUrl: null });
    provider.missing = false;
    provider.rateLimit = true;
    expect(await create()).toMatchObject({ errorCode: 'tetrapay.RATE_LIMITED' });
    await expect(create()).rejects.toMatchObject({ details: { reason: 'TETRAPAY_RATE_LIMITED' } });
    await settings('PRODUCTION');
    await prodTopup();
    expect(provider.requests.at(-1)?.host).toBe(TETRAPAY_BASE_URL);
  });

  it('validates both signed environment and headers, rejects mismatches, and dedupes replays after other deliveries', async () => {
    const live = await prodTopup();
    await settings('SANDBOX');
    const attempt = await create();
    const sandboxLink = provider.links.at(-1)!;
    const production = webhook(live.link, false, 'live-event');
    const test = webhook(sandboxLink, true, 'sandbox-event');
    expect(await deliverSandbox(production)).toBe('INVALID');
    expect(
      await deliverSandbox({ ...test, headers: { ...test.headers, sandbox: undefined } }),
    ).toBe('INVALID');
    expect(
      await deliverSandbox({ ...test, headers: { ...test.headers, eventId: 'foreign' } }),
    ).toBe('INVALID');
    expect(await deliverSandbox({ ...test, raw: Buffer.from('{}') })).toBe('UNVERIFIED');
    expect(await deliverSandbox(test, tenantB)).toBe('UNVERIFIED');
    const toProduction = (event: ReturnType<typeof webhook>) =>
      gateway().receiveWebhook(
        String(tenantA.tenantId),
        'TETRAPAY',
        event.body,
        event.headers.eventId,
        event.signature,
        event.raw,
        undefined,
        event.headers,
      );
    // Even a signed Sandbox event naming a real payment's exact token, amount and order.
    expect(await toProduction(webhook(live.link, true, 'wrong-environment'))).toBe('MALFORMED');
    const wrongAmount = webhook(
      { ...live.link, amount: live.link.amount + 1n },
      false,
      'wrong-amount',
    );
    expect(await toProduction(wrongAmount)).toBe('IGNORED_MISMATCH');
    expect(await toProduction(production)).toBe('SCHEDULED');
    await toProduction(webhook(live.link, false, 'another-live-event', 'payment.underpaid'));
    expect(await toProduction(production)).toBe('DUPLICATE');
    expect(await deliverSandbox(test)).toBe('OK');
    expect(await deliverSandbox(test)).toBe('OK');
    expect((await consoleView()).attempts[0]).toMatchObject({ id: attempt.id, state: 'OPEN' });
    provider.pay(sandboxLink, 'card');
    await ctx.container.tetraPay.runOnce(tenantA);
    expect((await consoleView()).attempts[0]).toMatchObject({ id: attempt.id, state: 'PAID' });
    expect((await effects())?.['wallet']).toBe(0);
  });

  it('runs all three Sandbox purposes through the admin API and the signed raw webhook', async () => {
    const origin = 'https://admin.example.test';
    const api = await createApiApp(testConfig({ WEB_ADMIN_ORIGINS: origin }));
    try {
      api.container.setInstallationTenant(tenantA.tenantId);
      const inject = (options: Record<string, unknown>) =>
        api.app
          .getHttpAdapter()
          .getInstance()
          .inject(options as never);
      const login = await inject({
        method: 'POST',
        url: `${API_PREFIX}${AUTH_ROUTES.login}`,
        headers: { origin },
        payload: { username: 'tetrav1-owner', password: 'a-perfectly-fine-password' },
      });
      const cookie = new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`).exec(
        String(login.headers['set-cookie'] ?? ''),
      )?.[0];
      expect(cookie).toBeDefined();
      const post = (path: string, payload: unknown) =>
        inject({
          method: 'POST',
          url: `${API_PREFIX}${path}`,
          headers: { origin, cookie },
          payload,
        });
      const before = await effects();
      const configured = await post(TETRAPAY_ADMIN_ROUTES.settings, {
        environment: 'SANDBOX',
        idempotencyKey: key(),
        perPaymentWebhook: true,
      });
      const console = tetraPayConsoleSchema.parse(configured.json());
      expect(console.environment).toBe('SANDBOX');
      const url = new URL(console.sandboxWebhookUrl!).pathname;

      for (const purpose of ['PURCHASE', 'RENEWAL', 'WALLET_TOPUP'] as const) {
        const created = await post(TETRAPAY_ADMIN_ROUTES.sandbox, {
          purpose,
          amountRial: requestedRial.toString(),
          botInstanceId: BOT,
          idempotencyKey: key(),
        });
        const attempt = tetraPaySandboxAttemptViewSchema.parse(created.json());
        expect(attempt).toMatchObject({ purpose, state: 'OPEN' });
        const link = provider.links.at(-1)!;
        provider.pay(link, 'online');
        const event = webhook(link, true, key());
        const headers = {
          'content-type': 'application/json',
          [TETRAPAY_EVENT_HEADER]: event.headers.event,
          [TETRAPAY_EVENT_ID_HEADER]: event.headers.eventId,
          [TETRAPAY_SANDBOX_HEADER]: 'true',
          [TETRAPAY_SIGNATURE_HEADER]: event.signature,
        };
        const deliver = (path: string, payload: Buffer) =>
          inject({ method: 'POST', url: path, headers, payload });
        expect((await deliver(url, Buffer.from(JSON.stringify(event.body)))).statusCode).toBe(401);
        expect(
          (await deliver(url.replace('tetrapay-sandbox', 'tetrapay'), event.raw)).statusCode,
        ).toBe(400);
        expect((await deliver(url, event.raw)).statusCode).toBe(200);
        expect((await deliver(url, event.raw)).statusCode).toBe(200);
        const view = await post(TETRAPAY_ADMIN_ROUTES.sandboxRead(attempt.id), {
          operation: 'status',
        });
        expect(tetraPaySandboxAttemptViewSchema.parse(view.json())).toMatchObject({
          state: 'OPEN',
          evidence: { status: 'paid' },
          testCreditRial: null,
          testEntitlement: false,
        });
        const recorded = await post(TETRAPAY_ADMIN_ROUTES.sandboxRead(attempt.id), {
          operation: 'verify',
        });
        expect(tetraPaySandboxAttemptViewSchema.parse(recorded.json())).toMatchObject({
          state: 'PAID',
          testCreditRial: purpose === 'WALLET_TOPUP' ? requestedRial.toString() : null,
          testEntitlement: purpose !== 'WALLET_TOPUP',
        });
      }
      expect(await effects()).toEqual(before);
      const result = await db().execute(
        sql`SELECT count(*)::int AS count FROM tetrapay_webhook_deliveries`,
      );
      expect(result.rows).toEqual([{ count: 3 }]);
    } finally {
      await api.close();
    }
  });

  it('replays create by idempotency key and refuses unauthorized or cross-tenant reads', async () => {
    await settings('SANDBOX');
    const input = {
      idempotencyKey: key(),
      purpose: 'WALLET_TOPUP' as const,
      amountRial: '100000',
      allowPartial: false,
      botInstanceId: BOT,
    };
    const attempt = await ctx.container.tetraPay.createSandbox(tenantA, owner, input);
    expect(await ctx.container.tetraPay.createSandbox(tenantA, owner, input)).toMatchObject({
      id: attempt.id,
    });
    expect(provider.links).toHaveLength(1);
    const unprivileged = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'tetra-restricted' }),
    );
    await expect(
      ctx.container.tetraPay.createSandbox(tenantA, unprivileged, input),
    ).rejects.toThrow();
    const otherOwner = adminActorFor(
      await createAdmin(ctx.container, tenantB, {
        username: 'tetra-other-owner',
        roleKeys: ['owner'],
      }),
    );
    await expect(
      ctx.container.tetraPay.readSandbox(tenantB, otherOwner, attempt.id, 'verify'),
    ).rejects.toThrow();
    expect(provider.requests).toHaveLength(1);
  });

  it.each(['before', 'after'] as const)(
    'reconciles an answer lost %s the provider applied a partial decision',
    async (when) => {
      const { link, paymentId } = await prodTopup();
      provider.underpay(link);
      await productionVerify(paymentId);
      const decide = (decision: 'accept' | 'reject') =>
        ctx.container.tetraPay.decideProduction(tenantA, owner, paymentId, decision, key());
      provider.loseDecision = when;
      await decide('accept');
      provider.loseDecision = null;
      expect((await consoleView()).productionUnderpayments[0]).toMatchObject({
        responseCode: 'UNKNOWN',
      });
      await expect(decide('accept')).rejects.toThrow();
      expect((await effects())?.['wallet']).toBe(0);
      await productionVerify(paymentId);
      await expect(decide('reject')).rejects.toThrow();
      if (when === 'before') {
        expect((await consoleView()).productionUnderpayments[0]).toMatchObject({
          decision: 'accept',
          responseCode: 'RETRY_ALLOWED',
        });
        await decide('accept');
        expect((await effects())?.['wallet']).toBe(0);
        await productionVerify(paymentId);
      } else {
        await expect(decide('accept')).rejects.toThrow();
      }
      expect(provider.requests.filter(({ path }) => path.includes('/partial/'))).toHaveLength(
        when === 'before' ? 2 : 1,
      );
      expect((await effects())?.['wallet']).toBe(1);
    },
  );

  it.each(['accept', 'reject'] as const)(
    'records a manual %s and confirms only through the worker verify',
    async (decision) => {
      const { link, paymentId } = await prodTopup();
      provider.underpay(link);
      await productionVerify(paymentId);
      const [pending] = (await consoleView()).productionUnderpayments;
      expect(pending).toMatchObject({
        paymentId,
        paymentCode: expect.stringMatching(/^[2-9A-HJKMNP-TV-Z]{8}$/u),
        canAccept: true,
        evidence: { underpaid: { shortfallRial: '51000' } },
      });
      expect((await effects())?.['wallet']).toBe(0);
      const idempotencyKey = key();
      await ctx.container.tetraPay.decideProduction(
        tenantA,
        owner,
        paymentId,
        decision,
        idempotencyKey,
      );
      await ctx.container.tetraPay.decideProduction(
        tenantA,
        owner,
        paymentId,
        decision,
        idempotencyKey,
      );
      expect(provider.requests.filter(({ path }) => path.includes('/partial/'))).toHaveLength(1);
      expect((await effects())?.['wallet']).toBe(0);
      if (decision === 'reject') {
        expect(link.status).toBe('created');
        // The next transfer arrives before a worker can observe the reopened link.
        provider.underpay(link);
      }
      await productionVerify(paymentId);
      const credits = await db().execute(
        sql`SELECT amount::text, currency FROM wallet_entries WHERE payment_id = ${paymentId}`,
      );
      expect(credits.rows).toEqual(
        decision === 'accept' ? [{ amount: '4950', currency: 'IRT' }] : [],
      );
      await productionVerify(paymentId);
      expect((await effects())?.['wallet']).toBe(decision === 'accept' ? 1 : 0);
      if (decision === 'reject') {
        expect((await consoleView()).productionUnderpayments[0]).toMatchObject({
          paymentId,
          decision: null,
        });
        await ctx.container.tetraPay.decideProduction(tenantA, owner, paymentId, 'accept', key());
        await productionVerify(paymentId);
        expect((await effects())?.['wallet']).toBe(1);
      }
    },
  );

  it('verifies a Production payment once across concurrent signed webhooks and workers', async () => {
    const { link, paymentId } = await prodTopup();
    provider.pay(link, 'card');
    const event = webhook(link, false, 'race-paid');
    const receive = () =>
      gateway().receiveWebhook(
        String(tenantA.tenantId),
        'TETRAPAY',
        event.body,
        event.headers.eventId,
        event.signature,
        event.raw,
        undefined,
        event.headers,
      );
    const deliveries = await Promise.all([receive(), receive()]);
    expect(deliveries.sort()).toEqual(['DUPLICATE', 'SCHEDULED']);
    await Promise.all([gateway().runOnce(tenantA), gateway().runOnce(tenantA), receive()]);
    expect(
      (
        await db().execute(
          sql`SELECT amount::text FROM wallet_entries WHERE payment_id = ${paymentId}`,
        )
      ).rows,
    ).toEqual([{ amount: '10000' }]);
    expect(provider.requests.filter(({ path }) => path.endsWith('/verify'))).toHaveLength(1);
  });

  it.each(['accept', 'reject'] as const)(
    'keeps manual Sandbox %s isolated from the Production decision lane',
    async (decision) => {
      const before = await effects();
      await settings('SANDBOX');
      const attempt = await create();
      provider.underpay(provider.links[0]!);
      expect(await verify(attempt.id)).toMatchObject({
        evidence: { underpaid: { receivedRial: '50000' } },
      });
      await expect(
        ctx.container.tetraPay.decideProduction(tenantA, owner, attempt.id, decision, key()),
      ).rejects.toThrow();
      const decisionKey = key();
      await ctx.container.tetraPay.decideSandbox(tenantA, owner, attempt.id, decision, decisionKey);
      await ctx.container.tetraPay.decideSandbox(tenantA, owner, attempt.id, decision, decisionKey);
      expect(provider.requests.filter(({ path }) => path.includes('/partial/'))).toHaveLength(1);
      expect(await verify(attempt.id)).toMatchObject(
        decision === 'accept'
          ? { state: 'PAID', testCreditRial: '49500' }
          : { state: 'OPEN', testCreditRial: null, evidence: { status: 'created' } },
      );
      expect(await effects()).toEqual(before);
    },
  );

  it('reads Production status without authorizing a credit', async () => {
    const { link, paymentId } = await prodTopup();
    provider.pay(link, 'online');
    expect(await ctx.container.tetraPay.statusProduction(tenantA, owner, paymentId)).toMatchObject({
      kind: 'OBSERVED',
      evidence: { status: 'paid' },
    });
    expect(provider.requests.at(-1)).toMatchObject({
      verb: 'GET',
      path: `/payments/${link.token}`,
    });
    expect((await effects())?.['wallet']).toBe(0);
  });

  it('reports the actual partial principal and recomputes only the original Nexa fee', async () => {
    await ctx.container.paymentGateways.configure(tenantA, owner, {
      provider: 'TETRAPAY',
      idempotencyKey: key(),
      config: {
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
        topupCashbackPercent: 0,
        allowServicePurchase: true,
        allowWalletTopup: true,
        customerFeeBasisPoints: 500,
      },
    });
    const { link, paymentId } = await prodTopup();
    expect(link.amount).toBe(105_000n);
    provider.underpay(link);
    await productionVerify(paymentId);
    await ctx.container.tetraPay.decideProduction(tenantA, owner, paymentId, 'accept', key());
    await productionVerify(paymentId);
    const ledger = await db().execute(
      sql`SELECT amount::text FROM wallet_entries WHERE payment_id = ${paymentId}`,
    );
    expect(ledger.rows).toEqual([{ amount: '4952' }]);
    const now = ctx.container.clock.now().getTime();
    const rows = await new DrizzleReportingRepository(ctx.applicationDatabase.db).financialCash(
      tenantA,
      [new Date(now - 60_000), new Date(now + 60_000)],
    );
    expect(rows).toMatchObject([
      { provider: 'TETRAPAY', principal: 4_952n, fee: 248n, payable: 5_200n },
    ]);
  });
});
