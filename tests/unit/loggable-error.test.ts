import { describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm';
import { loggableError } from '../../apps/api/src/infrastructure/logging/loggable-error';
import { TenantFanOut } from '../../apps/api/src/infrastructure/lifecycle/tenant-pass';

/** What a customer wrote, as it reaches a query's parameters. Synthetic. */
const WORDS = 'synthetic private sentence from a customer';
const failedQuery = (code: string): Error =>
  new DrizzleQueryError(
    'insert into "business_messages" ("text") values ($1)',
    [WORDS],
    Object.assign(new Error('driver failure'), { code }),
  );

describe('a failed query in a background log line', () => {
  it('is its class, never its parameters, wrapped or not', () => {
    for (const thrown of [
      failedQuery('40P01'),
      new Error('the pass failed', { cause: failedQuery('40P01') }),
    ]) {
      const logged = loggableError(thrown) as Error;
      expect(logged.message).toBe('database.deadlock');
      expect(`${String(logged)} ${logged.stack ?? ''} ${String(logged.cause)}`).not.toContain(
        WORDS,
      );
    }
    expect((loggableError(failedQuery('99999')) as Error).message).toBe('database.query_failed');
  });

  it('leaves every other error exactly as it was thrown', () => {
    const other = new TypeError('x is not a function');
    expect(loggableError(other)).toBe(other);
    expect(loggableError('a string')).toBe('a string');
  });

  it('the shared tenant pass logs the class for the tenant that failed', async () => {
    const error = vi.fn();
    const fanOut = new TenantFanOut({
      activeTenants: async () => ['t1'],
      installationTenantId: () => 't1',
      now: () => 0,
      logger: { info: vi.fn(), error },
    } as never);
    await fanOut
      .pass('assistant', { budgetMs: 1_000 })
      .each(async () => {
        throw failedQuery('40001');
      })
      .catch(() => undefined);
    expect(error).toHaveBeenCalled();
    const line = JSON.stringify(error.mock.calls);
    expect(line).toContain('database.serialization_failure');
    expect(line).not.toContain(WORDS);
  });
});
