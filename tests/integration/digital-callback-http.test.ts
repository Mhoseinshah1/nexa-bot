import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DigitalGatewaySecret } from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import { MockCustomBridge } from '../support/mock-custom-bridge';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
} from './harness';

/**
 * The digital shop's public callback addresses over HTTP. Each verifies with the digital account's
 * own secret: a body the VPN shop's secret signed is refused here, and the reverse is refused
 * there. No invoice exists in these cases, so an accepted callback can only be acknowledged.
 */

const DIGITAL = 'cgw_digital_http_secret_0123456789abcdef';
const ORDINARY = 'cgw_ordinary_http_secret_0123456789abcdef';
const TENANT = String(tenantA.tenantId);

describe('the digital shop’s callback addresses', () => {
  let api: ApiApp;
  let key = 0;
  const next = () => `digital-http-${String((key += 1))}-${String(Date.now())}`;

  beforeAll(async () => {
    const config = testConfig();
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  });

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(async () => {
    const { container } = api;
    await resetDatabase(container.database.db);
    await seed(container.database.db, container.cipher);
    container.setInstallationTenant(tenantA.tenantId);
    const owner = adminActorFor(
      await createAdmin(container, tenantA, { username: 'owner', roleKeys: ['owner'] }),
    );
    const secret = (provider: string, name: DigitalGatewaySecret, value: string) =>
      container.digitalPayments.setSecret(tenantA, owner, {
        provider: provider as never,
        secret: name,
        value,
        idempotencyKey: next(),
      });
    await secret('CUSTOM', 'API_KEY', DIGITAL);
    await secret('NOWPAYMENTS', 'API_KEY', 'np_digital_http_key');
    await secret('NOWPAYMENTS', 'WEBHOOK_SECRET', 'np_digital_http_ipn');
    await container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: next(),
      provider: 'CUSTOM',
      apiKey: ORDINARY,
    });
    await container.paymentGateways.setCredential(tenantA, owner, {
      idempotencyKey: next(),
      provider: 'NOWPAYMENTS',
      apiKey: 'np_ordinary_http_key',
    });
    await container.paymentGateways.setWebhookSecret(tenantA, owner, {
      idempotencyKey: next(),
      provider: 'NOWPAYMENTS',
      secret: 'np_ordinary_http_ipn',
    });
  });

  const post = (path: string, body: string, headers: Record<string, string> = {}) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: `/payments/webhook/${path}`,
        headers: { 'content-type': 'application/json', ...headers },
        payload: body,
      } as never) as unknown as Promise<{ statusCode: number; body: string }>;

  const signedBridge = (secret: string) =>
    new MockCustomBridge({ secret, now: () => new Date() }).callback('nothing-that-exists', {
      status: 'PAID',
      reference: 'BR-1',
    });
  const signedIpn = (secret: string) => {
    const body = JSON.stringify({ payment_status: 'finished' });
    return {
      body,
      headers: { 'x-nowpayments-sig': createHmac('sha512', secret).update(body).digest('hex') },
    };
  };

  it.each([
    ['custom', signedBridge, DIGITAL, ORDINARY, 200, 401],
    // NOWPayments' unverified callbacks are acknowledged and dropped before the body is read, so
    // a body that is not a notification answers 400 only to the account whose secret signed it.
    ['nowpayments', signedIpn, 'np_digital_http_ipn', 'np_ordinary_http_ipn', 400, 200],
  ] as const)('%s: each address accepts only its own account’s signature', async (...row) => {
    const [segment, sign, digital, ordinary, verified, dropped] = row;
    const at = async (path: string, secret: string) => {
      const signed = sign(secret);
      return (await post(path, signed.body, signed.headers)).statusCode;
    };
    expect({
      digitalHere: await at(`digital/${segment}/${TENANT}`, digital),
      ordinaryHere: await at(`digital/${segment}/${TENANT}`, ordinary),
      ordinaryThere: await at(`${segment}/${TENANT}`, ordinary),
      digitalThere: await at(`${segment}/${TENANT}`, digital),
    }).toEqual({
      digitalHere: verified,
      ordinaryHere: dropped,
      ordinaryThere: verified,
      digitalThere: dropped,
    });
    const unsigned = sign(digital).body;
    expect((await post(`digital/${segment}/${TENANT}`, unsigned)).statusCode).toBe(dropped);
    // Another tenant has no account, so nothing of tenant A's opens it.
    expect(await at(`digital/${segment}/${String(tenantB.tenantId)}`, digital)).toBe(dropped);
    const written = await api.container.database.db.execute(
      sql`SELECT (SELECT count(*) FROM payments) + (SELECT count(*) FROM wallet_entries) AS n`,
    );
    expect(Number((written.rows[0] as { n: string }).n)).toBe(0);
  });

  it('answers an unknown provider with 404, a stranger tenant with nothing, and leaks no secret', async () => {
    expect((await post(`digital/no-such/${TENANT}`, '{}')).statusCode).toBe(404);
    const stranger = await post('digital/tonpays/not-a-tenant', '{"order_id":"x"}');
    expect(stranger).toMatchObject({ statusCode: 200 });
    const refused = signedBridge(ORDINARY);
    const answer = await post(`digital/custom/${TENANT}`, refused.body, refused.headers);
    expect(answer.body).not.toMatch(/cgw_(digital|ordinary)/u);
  });

  it('refuses a TonPays V2 approval while no digital V2 account exists', async () => {
    const answer = await post(`digital/tonpays_v2/${TENANT}`, '{"event":"invoice.approved"}', {
      'x-tonpays-event': 'invoice.approved',
      'x-tonpays-signature': 't=1,v1=00',
    });
    expect([400, 401, 503]).toContain(answer.statusCode);
  });
});
