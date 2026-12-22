import { readFileSync } from 'node:fs';
import type { TenantContext } from '@nexa/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { DrizzleDigitalRefundStatusReader } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-digital-refund-status.reader';

const scope: TenantContext = {
  tenantId: 'aa000000-0000-4000-8000-000000000001' as never,
  botInstanceId: 'aa000000-0000-4000-8000-000000000002' as never,
};
const refundId = 'aa000000-0000-4000-8000-000000000003';
const terminalAt = '2026-12-20T08:00:00.000Z';

function fixture(driverRows: readonly unknown[][]) {
  const query = vi.fn(async (_query: { text: string }, _params: readonly string[]) => ({
    rows: driverRows,
  }));
  const db = drizzle({ client: { query } as unknown as Pool });
  const reader = new DrizzleDigitalRefundStatusReader();
  async function read(s = scope) {
    return reader.read(s, refundId, { tx: db as unknown as TransactionScope['tx'], scope: s });
  }
  return { query, read };
}

describe('the native digital refund status projection', () => {
  it('selects only state and timestamps, binding tenant, refund ID, and original bot', async () => {
    const f = fixture([
      ['COMPLETED', terminalAt, 2, 'SUCCEEDED', terminalAt, null, terminalAt, null],
    ]);
    expect(await f.read()).toEqual({
      state: 'COMPLETED',
      completedAt: terminalAt,
      attempt: {
        number: 2,
        state: 'SUCCEEDED',
        requestSentAt: terminalAt,
        nextActionAt: null,
        resolvedAt: terminalAt,
        escalatedAt: null,
      },
    });
    const [query, params] = f.query.mock.calls[0]!;
    const select = query.text.split(/\bfrom\b/u)[0];
    expect(select).toMatch(/"refunds"\."state"/u);
    expect(select).toMatch(/"refund_provider_attempts"\."n"/u);
    expect(select).not.toMatch(
      /customer_id|charge_id|attempt_key|evidence|amount|provider_invoice/u,
    );
    expect(query.text).toMatch(
      /"gateway_invoices"\."bot_instance_id" = "dp_order_lines"\."bot_instance_id"/u,
    );
    expect(query.text).toMatch(/"orders"\."business_domain" = \$\d+/u);
    expect(query.text).toMatch(/"payments"\."business_domain" = \$\d+/u);
    expect(query.text).toMatch(/"refunds"\."tenant_id" = \$\d+ and "refunds"\."id" = \$\d+/u);
    expect(query.text).toMatch(/"gateway_invoices"\."bot_instance_id" = \$\d+/u);
    expect(query.text).toMatch(/order by "refund_provider_attempts"\."n" desc/u);
    expect(query.text).not.toMatch(/for update|for share/u);
    expect(params).toEqual(
      expect.arrayContaining([
        scope.tenantId,
        refundId,
        scope.botInstanceId,
        'DIGITAL',
        'DIGITAL_PRODUCT',
      ]),
    );
  });

  it('returns no case and keeps tenant scoping when the admin has no bot binding', async () => {
    const f = fixture([]);
    expect(await f.read({ ...scope, botInstanceId: null })).toBeNull();
    const [query, params] = f.query.mock.calls[0]!;
    expect(query.text).not.toMatch(/"gateway_invoices"\."bot_instance_id" = \$\d+/u);
    expect(params).toEqual(expect.arrayContaining([scope.tenantId, refundId, 'DIGITAL']));
  });

  it('marks the status GET route no-store', () => {
    const controller = readFileSync(
      new URL('../../apps/api/src/surfaces/web/digital-refunds.controller.ts', import.meta.url),
      'utf8',
    );
    expect(controller).toMatch(
      /@Get\(DIGITAL_PAYMENT_ROUTES\.refundStatus\)\s+@Header\('Cache-Control', 'no-store'\)/u,
    );
  });
});
