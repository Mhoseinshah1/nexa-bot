import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PgBlockedCategoryLock,
  RICKPANEL_LOCK_APPLICATION_NAME,
} from '../../apps/api/src/modules/platform/providers/infrastructure/pg-blocked-category-lock';
import { testAppDatabaseUrl, testOwnerDatabaseUrl } from './harness';

describe('the shared PostgreSQL RickPanel category writer lock', () => {
  it('serializes equivalent upstream URLs and the same user across replicas', async () => {
    const lock = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const anotherReplica = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const user = { kind: 'user', username: randomUUID() } as const;
    const base = 'https://rickpanel.example.test/provider';
    await expect(
      lock.run(base, user, async (owns) => {
        expect(await owns()).toBe(true);
        expect(
          await anotherReplica.run('https://alias.example.test', user, async () => 'aliased'),
        ).toBeNull();
        expect(
          await anotherReplica.run(base + '/', user, async () => 'competing writer'),
        ).toBeNull();
        expect(
          await anotherReplica.run(
            base,
            { ...user, username: 'different' },
            async () => 'independent',
          ),
        ).toBe('independent');
        return 'holder';
      }),
    ).resolves.toBe('holder');
    expect(await anotherReplica.run(base, user, async () => 'next writer')).toBe('next writer');
  });

  it('bounds a 128-mutation burst across two independent application processes', async () => {
    const observer = new Client({ connectionString: testOwnerDatabaseUrl() });
    await observer.connect();
    const replicas = ['first', 'second'].map((replica) =>
      fork(
        fileURLToPath(new URL('../support/rickpanel-lock-burst-worker.mts', import.meta.url)),
        [replica, '64'],
        {
          execArgv: [
            '--import',
            createRequire(new URL('../../apps/api/package.json', import.meta.url)).resolve('tsx'),
          ],
          env: { ...process.env, BLOCKS_TEST_APP_URL: testAppDatabaseUrl() },
        },
      ),
    );
    const count = async () => {
      const result = await observer.query<{ connections: number }>(
        'SELECT count(*)::int AS connections FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1',
        [RICKPANEL_LOCK_APPLICATION_NAME],
      );
      return result.rows[0]?.connections;
    };
    try {
      const ready = await Promise.all(
        replicas.map((replica) =>
          Promise.race([
            once(replica, 'message'),
            once(replica, 'exit').then(([code]) => {
              throw new Error(`Replica exited before acquiring locks: ${String(code)}`);
            }),
          ]),
        ),
      );
      expect(ready.map(([message]) => message)).toEqual([{ ready: true }, { ready: true }]);
      const peak = await count();
      expect(peak).toBe(8);
      const results = replicas.map((replica) => once(replica, 'message'));
      const exits = replicas.map((replica) => once(replica, 'exit'));
      replicas.forEach((replica) => replica.send('release'));
      expect((await Promise.all(results)).map(([message]) => message)).toEqual([
        { admitted: 4, busy: 60 },
        { admitted: 4, busy: 60 },
      ]);
      expect(await Promise.all(exits)).toEqual([
        [0, null],
        [0, null],
      ]);
      await expect.poll(count).toBe(0);
      const remaining = await count();
      console.info('RickPanel lock burst', {
        attempted: 128,
        admitted: 8,
        busy: 120,
        peak,
        remaining,
      });
    } finally {
      replicas.forEach((replica) => {
        if (replica.exitCode === null) replica.kill();
      });
      await observer.end();
    }
  }, 20_000);

  it('returns its permit when the PostgreSQL connection fails before acquisition', async () => {
    let connections = 0;
    const listener = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    try {
      const address = listener.address();
      if (address === null || typeof address === 'string') throw new Error('No TCP endpoint');
      const url = new URL(testAppDatabaseUrl());
      url.port = String(address.port);
      const lock = new PgBlockedCategoryLock(url.toString(), 1);
      const subject = { kind: 'user', username: 'connection-failure' } as const;
      const work = () => Promise.reject(new Error('Work must not run without a connection'));
      for (const _ of [1, 2]) {
        await expect(lock.run('https://panel.example.test', subject, work)).resolves.toBeNull();
      }
      expect(connections).toBe(2);
    } finally {
      listener.close();
    }
  });

  it('releases an administrator lock if the work throws', async () => {
    const lock = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const subject = { kind: 'admin', username: randomUUID() } as const;
    const base = 'https://rickpanel.example.test';
    await expect(
      lock.run(base, subject, async () => {
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect(await lock.run(base, subject, async () => 'available')).toBe('available');
  });
});
