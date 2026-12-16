import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProviderHttpResult, ProviderTarget } from '@nexa/contracts';
import { walkRickpanelUsage } from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel-inventory';

const target: ProviderTarget = {
  baseUrl: 'https://fixture.example.test',
  credentials: { shape: 'USERNAME_PASSWORD', username: 'fixture', password: 'fixture' },
};
const respond = (body: unknown, status = 200): ProviderHttpResult => ({
  ok: true,
  status,
  headers: {},
  setCookie: [],
  bodyText: JSON.stringify(body),
});
const row = (index: number) => ({
  username: `fleet${String(index).padStart(7, '0')}`,
  used_traffic: index,
  data_limit: 100_000_000,
  expire: null,
  status: 'active',
  created_at: new Date(1_700_000_000_000 + index * 1000).toISOString(),
});

describe('RickPanel background inventory pagination', () => {
  it.each([
    [20_000, false],
    [200_000, false],
    [200_000, true],
  ])('reads %i accounts (timestamps: %s)', async (users, withLastSeen) => {
    const cpu = process.cpuUsage();
    const start = performance.now();
    const startRss = process.memoryUsage().rss;
    let peakRss = startRss;
    let pageRequests = 0;
    let loginRequests = 0;
    let received = 0;
    const expectedPages = 1 + Math.ceil((users - 2000) / 1990);
    const result = await walkRickpanelUsage(
      target,
      {
        exchangeToken: async () => {
          loginRequests += 1;
          return respond({ access_token: 'fixture' });
        },
        listUsersPage: async (_bearer, offset, limit) => {
          expect(offset).toBe(pageRequests === 0 ? 0 : received - 10);
          expect(limit).toBe(2000);
          pageRequests += 1;
          return respond({
            users: Array.from({ length: Math.min(users - offset, limit) }, (_, i) =>
              withLastSeen
                ? { ...row(offset + i), online_at: '2026-10-06T08:30:00.123456' }
                : row(offset + i),
            ),
            total: users,
          });
        },
        readUser: async () => {
          throw new Error('background usage must never perform an individual read');
        },
      },
      2000,
      () => new Date(),
      async (batch) => {
        expect(batch.length).toBeLessThanOrEqual(2000);
        expect(batch[0]?.usage.usedBytes).toBe(BigInt(received));
        expect(batch[0]?.usage.lastSeen).toEqual(
          withLastSeen
            ? { kind: 'AT', at: new Date('2026-10-06T08:30:00.123Z') }
            : { kind: 'UNSUPPORTED' },
        );
        received += batch.length;
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
      },
    );
    expect(result).toMatchObject({
      outcome: 'COMPLETE',
      received: users,
      rejected: 0,
      pages: expectedPages,
      restarts: 0,
    });
    expect(loginRequests).toBe(1);
    expect(pageRequests).toBe(expectedPages);
    const reportPath = process.env.NEXA_BULK_USAGE_REPORT;
    if (reportPath !== undefined && reportPath !== '') {
      const elapsed = performance.now() - start;
      appendFileSync(
        reportPath,
        `${JSON.stringify({
          users,
          withLastSeen,
          loginRequests,
          pageRequests,
          elapsedMs: elapsed,
          cpu: process.cpuUsage(cpu),
          observedRssGrowthBytes: peakRss - startRss,
          rowsPerSecond: Math.round(users / (elapsed / 1000)),
        })}\n`,
      );
    }
  });

  it('preserves trustworthy pages and reports partial coverage when usage is malformed', async () => {
    const observed: bigint[] = [];
    const malformed = { ...row(1), used_traffic: undefined };
    const users = [row(0), malformed, row(2), row(3)];
    let requests = 0;
    const result = await walkRickpanelUsage(
      target,
      {
        exchangeToken: async () => respond({ access_token: 'fixture' }),
        listUsersPage: async (_bearer, offset, limit) => {
          const total = requests++ === 0 ? 3 : 4;
          return respond({ total, users: users.slice(offset, offset + limit) });
        },
        readUser: async () => {
          throw new Error('unexpected lookup');
        },
      },
      2,
      () => new Date(),
      async (batch) => {
        observed.push(...batch.map((item) => item.usage.usedBytes));
      },
    );
    expect(result).toMatchObject({
      outcome: 'PARTIAL',
      pages: 3,
      rejected: 1,
      totalChanges: 1,
      restarts: 0,
    });
    expect(observed).toEqual([0n, 2n, 3n]);
  });

  it('learns a smaller server page cap and continues while the tail grows', async () => {
    const counts = [115, 124, 130];
    const requested: number[] = [];
    const observed: bigint[] = [];
    const result = await walkRickpanelUsage(
      target,
      {
        exchangeToken: async () => respond({ access_token: 'fixture' }),
        listUsersPage: async (_bearer, offset, limit) => {
          requested.push(limit);
          const total = counts.shift() ?? 130;
          return respond({
            total,
            users: Array.from({ length: Math.min(total - offset, limit, 37) }, (_, j) =>
              row(offset + j),
            ),
          });
        },
        readUser: async () => {
          throw new Error('unexpected lookup');
        },
      },
      200,
      () => new Date(),
      async (batch) => {
        observed.push(...batch.map((item) => item.usage.usedBytes));
      },
    );
    expect(result).toMatchObject({
      outcome: 'COMPLETE',
      pages: 5,
      expectedCount: 130,
      received: 130,
      totalChanges: 2,
      restarts: 0,
    });
    expect(observed).toEqual(Array.from({ length: 130 }, (_, index) => BigInt(index)));
    expect(requested).toEqual([200, 37, 37, 37, 37]);
  });

  it.each([false, true])(
    'restarts from zero once when users shift before the cursor (keeps changing: %s)',
    async (ongoing) => {
      const observed: bigint[] = [];
      const offsets: number[] = [];
      let first = 0;
      const result = await walkRickpanelUsage(
        target,
        {
          exchangeToken: async () => respond({ access_token: 'fixture' }),
          listUsersPage: async (_bearer, offset, limit) => {
            offsets.push(offset);
            // Delete a user before the cursor and append one after it. The count is identical.
            if (offset !== 0 && (first === 0 || ongoing)) first += 1;
            return respond({
              total: 44,
              users: Array.from({ length: Math.min(44 - offset, limit) }, (_, j) =>
                row(first + offset + j),
              ),
            });
          },
          readUser: async () => {
            throw new Error('unexpected lookup');
          },
        },
        20,
        () => new Date(),
        async (batch) => {
          observed.push(...batch.map((item) => item.usage.usedBytes));
        },
      );
      expect(result).toMatchObject({
        outcome: ongoing ? 'PARTIAL' : 'COMPLETE',
        pages: ongoing ? 4 : 6,
        received: ongoing ? 20 : 44,
        expectedCount: 44,
        totalChanges: 0,
        restarts: 1,
      });
      expect(offsets).toEqual(ongoing ? [0, 10, 0, 10] : [0, 10, 0, 10, 20, 30]);
      expect(observed.slice(20)).toEqual(
        Array.from({ length: ongoing ? 20 : 44 }, (_, index) => BigInt(index + 1)),
      );
    },
  );
});
