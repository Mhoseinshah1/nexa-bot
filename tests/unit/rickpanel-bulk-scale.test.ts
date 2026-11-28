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
  it.each([20_000, 200_000])('reads %i accounts one bounded page at a time', async (users) => {
    const cpu = process.cpuUsage();
    const start = performance.now();
    const startRss = process.memoryUsage().rss;
    let peakRss = startRss;
    let pageRequests = 0;
    let loginRequests = 0;
    let received = 0;
    const result = await walkRickpanelUsage(
      target,
      {
        exchangeToken: async () => {
          loginRequests += 1;
          return respond({ access_token: 'fixture' });
        },
        listUsersPage: async (_bearer, offset, limit) => {
          expect(offset).toBe(pageRequests * 2000);
          expect(limit).toBe(2000);
          pageRequests += 1;
          return respond({
            users: Array.from({ length: Math.min(users - offset, limit) }, (_, i) =>
              row(offset + i),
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
        received += batch.length;
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
      },
    );
    expect(result).toMatchObject({
      outcome: 'COMPLETE',
      received: users,
      rejected: 0,
      pages: users / 2000,
    });
    expect(loginRequests).toBe(1);
    expect(pageRequests).toBe(users / 2000);
    const reportPath = process.env.NEXA_BULK_USAGE_REPORT;
    if (reportPath !== undefined && reportPath !== '') {
      const elapsed = performance.now() - start;
      appendFileSync(
        reportPath,
        `${JSON.stringify({
          users,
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

  it('preserves trustworthy pages when a moving total or malformed usage makes inventory partial', async () => {
    const observed: bigint[] = [];
    const result = await walkRickpanelUsage(
      target,
      {
        exchangeToken: async () => respond({ access_token: 'fixture' }),
        listUsersPage: async (_bearer, offset) =>
          offset === 0
            ? respond({ total: 3, users: [row(0), { ...row(1), used_traffic: undefined }] })
            : respond({ total: 4, users: [row(2), row(3)] }),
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
    expect(result).toMatchObject({ outcome: 'PARTIAL', pages: 2, rejected: 1 });
    expect(observed).toEqual([0n]);
  });
});
