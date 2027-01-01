import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import type { TenantContext } from '@nexa/contracts';
import type { Database } from '../../apps/api/src/infrastructure/persistence/database';
import { DrizzleProfitReader } from '../../apps/api/src/modules/commerce/reporting/infrastructure/drizzle-profit.reader';

const scope = {
  tenantId: '01900000-0000-7000-8000-000000000001',
  botInstanceId: null,
} as TenantContext;
const months = [
  '2026-03-01T05:00Z',
  '2026-04-01T04:00Z',
  '2026-05-01T04:00Z',
  '2026-06-01T04:00Z',
  '2026-06-11T08:17Z',
].map((at) => new Date(at));

function capture(
  afterRead?: (n: number) => void | Promise<void>,
  beforeAdjustment?: (sql: string) => Promise<void>,
) {
  const dialect = new PgDialect();
  const sales: unknown[][] = [];
  const transactions: unknown[] = [];
  const adjustments: string[] = [];
  const db = {
    execute: async (statement: SQL) => {
      const text = dialect.sqlToQuery(statement).sql;
      adjustments.push(text);
      await beforeAdjustment?.(text);
      return { rows: [] };
    },
    transaction: async (work: (tx: unknown) => Promise<unknown>, options: unknown) => {
      transactions.push(options);
      return work({
        execute: async (statement: SQL) => {
          const { sql, params } = dialect.sqlToQuery(statement);
          if (sql === 'SET LOCAL jit = off') return { rows: [] };
          expect(sql).toContain('AS paid_without_cost');
          const values = /o\.settled_at >= \$(\d+) AND o\.settled_at < \$(\d+)/u.exec(sql);
          if (!values) throw new Error('Unbounded sales query');
          sales.push(values.slice(1).map((index) => params[Number(index) - 1]));
          expect(params).toContainEqual(months.map((month) => month.toISOString()));
          await afterRead?.(sales.length);
          return { rows: [] };
        },
      });
    },
  };
  return {
    reader: new DrizzleProfitReader(db as unknown as Database),
    sales,
    transactions,
    adjustments,
  };
}

describe('long P&L reads', () => {
  it.each([{ currency: 'IRT', section: 'ALL' }, 'timeline'] as const)(
    'keeps one read snapshot and the original bucket indices for %j',
    async (projection) => {
      const probe = capture();
      await probe.reader.facts(scope, months, projection);
      expect(probe.sales).toEqual(months.slice(1).map((end, i) => [months[i], end]));
      expect(probe.transactions).toEqual([
        { accessMode: 'read only', isolationLevel: 'repeatable read' },
      ]);
      expect(probe.adjustments).toHaveLength(4);
    },
  );

  it('stops issuing sales statements when the client goes away', async () => {
    const controller = new AbortController();
    const probe = capture(() => controller.abort());
    await expect(
      probe.reader.facts(scope, months, { currency: 'IRT', section: 'ALL' }, controller.signal),
    ).rejects.toMatchObject({ code: 'control.report_busy', httpStatus: 429 });
    expect(probe.sales).toHaveLength(1);
  });

  it('drains the current sales query but does not start the next one after a refund error', async () => {
    let drained = false;
    const probe = capture(
      async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        drained = true;
      },
      async (text) => {
        if (text.includes('WITH back AS')) throw new Error('refund failed');
      },
    );
    await expect(probe.reader.facts(scope, months, 'timeline')).rejects.toThrow('refund failed');
    expect(drained).toBe(true);
    expect(probe.sales).toHaveLength(1);
  });

  it('does not request expenses or gifts after a sales error', async () => {
    const probe = capture(
      () => {
        throw new Error('sales failed');
      },
      async () => new Promise<void>((resolve) => setImmediate(resolve)),
    );
    await expect(probe.reader.facts(scope, months, 'timeline')).rejects.toThrow('sales failed');
    expect(probe.adjustments).toHaveLength(2);
  });

  it('rejects the entire result when a later sales statement fails', async () => {
    const probe = capture((n) => {
      if (n === 2) throw new Error('query failed');
    });
    await expect(probe.reader.facts(scope, months, 'timeline')).rejects.toThrow('query failed');
    expect(probe.sales).toHaveLength(2);
  });
});
