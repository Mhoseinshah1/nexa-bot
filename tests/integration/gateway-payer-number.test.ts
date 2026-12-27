import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CentralPayAdapter } from '../../apps/api/src/modules/commerce/payments/infrastructure/centralpay-adapter';
import { TonPaysV2Adapter } from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-adapter';
import { createTestContext, type TestContext } from './harness';

/**
 * Migration 0445 narrowed what `gateway_invoices.provider_user_id` may hold. This asks the
 * constraint as it stands in the database about every payer number NEXA can produce: Telegram ids
 * of every length, and the ten digits drawn for a customer who has none.
 */
describe('the payer number a gateway invoice may carry', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);
  afterAll(async () => ctx?.close());

  async function accepted(provider: string, number: string | null): Promise<boolean> {
    const { db } = ctx.container.database;
    const [found] = (
      await db.execute<{ rule: string }>(sql`
        SELECT pg_get_expr(conbin, conrelid) AS rule FROM pg_constraint
         WHERE conname = 'gateway_invoices_provider_user_id_check'`)
    ).rows;
    if (found === undefined) throw new Error('no such constraint');
    const [answer] = (
      await db.execute<{ ok: boolean }>(sql`
        SELECT ${sql.raw(found.rule)} AS ok
          FROM (SELECT ${provider}::text AS provider, ${number}::text AS provider_user_id) row`)
    ).rows;
    return answer?.ok === true;
  }

  it('takes any Telegram id for TonPays V2, from three digits to the longest a bigint holds', async () => {
    for (const id of ['100', '4242', '910910', '1234567890', '7000000302', '9223372036854775807']) {
      expect(await accepted('TONPAYS_V2', id), id).toBe(true);
    }
    for (const id of ['', '12', '-100123', '12345a', '@name', '9'.repeat(65)]) {
      expect(await accepted('TONPAYS_V2', id), id).toBe(false);
    }
  });

  it('takes every number drawn for a customer, from the lowest to the highest', async () => {
    const edge = (byte: number) =>
      new CentralPayAdapter({ random: (size) => new Uint8Array(size).fill(byte) });
    const drawn = [
      edge(0).newCustomerNumber(),
      edge(255).newCustomerNumber(),
      ...Array.from({ length: 20 }, () => new TonPaysV2Adapter().newCustomerNumber()),
    ];
    for (const number of drawn) {
      for (const provider of ['CENTRALPAY', 'CUSTOM', 'TONPAYS_V2']) {
        expect(await accepted(provider, number), `${provider} ${number}`).toBe(true);
      }
    }
  });

  it('takes none for a route that names no payer', async () => {
    for (const provider of ['TONPAYS', 'TONPAYS_TELEGRAM', 'NOWPAYMENTS', 'TELEGRAM_STARS']) {
      expect(await accepted(provider, null), provider).toBe(true);
      expect(await accepted(provider, '1234567890'), provider).toBe(false);
    }
  });
});
