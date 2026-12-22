import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationalEventInput } from '@nexa/contracts';
import { HeavyJobGate } from '../../apps/api/src/modules/platform/capacity/application/heavy-job-gate';
import {
  cgroupHeadroomBytes,
  cgroupReclaimableFileBytes,
} from '../../apps/api/src/modules/platform/capacity/domain/memory';
import { ProcSystemProbe } from '../../apps/api/src/modules/platform/capacity/infrastructure/system-probe';
import { BackupScheduler } from '../../apps/api/src/modules/platform/backup/application/backup-scheduler';

/**
 * OPS-01 — a due backup that waited for ever for memory nobody was using.
 *
 * The admission gate compares the worker's own headroom with 96 MiB. The headroom was
 * `memory.max - memory.current`, and `memory.current` counts page cache: once a backup had
 * run, the container stayed charged for the archive it keeps on disk (308.7 MB in the
 * report), and nothing ever took those pages back, because the job that would have was the
 * one being refused. The figures below are the shape a real capped cgroup showed
 * (evidence/cgroup-repro.txt): 731 MiB "used" of 819, 309 of it the retained archive.
 */
const MIB = 1024 * 1024;
const HOUR = 3_600_000;
const TICK = 5 * 60_000;

interface Usage {
  readonly anon: number;
  readonly inactive?: number;
  readonly active?: number;
  readonly dirty?: number;
  readonly writeback?: number;
  readonly mapped?: number;
}

describe('what a capped container may still use', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nexa-ops01-'));
    writeFileSync(join(dir, 'meminfo'), 'MemAvailable: 4194304 kB\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const v2 = (u: Usage, limitMib = 819): ProcSystemProbe => {
    const files = (u.inactive ?? 0) + (u.active ?? 0);
    writeFileSync(join(dir, 'memory.max'), `${String(limitMib * MIB)}\n`);
    writeFileSync(join(dir, 'memory.current'), `${String((u.anon + files) * MIB)}\n`);
    writeFileSync(
      join(dir, 'memory.stat'),
      [
        `anon ${String(u.anon * MIB)}`,
        `file ${String(files * MIB)}`,
        `file_mapped ${String((u.mapped ?? 0) * MIB)}`,
        `file_dirty ${String((u.dirty ?? 0) * MIB)}`,
        `file_writeback ${String((u.writeback ?? 0) * MIB)}`,
        `inactive_file ${String((u.inactive ?? 0) * MIB)}`,
        `active_file ${String((u.active ?? 0) * MIB)}`,
      ].join('\n'),
    );
    return new ProcSystemProbe({ meminfo: join(dir, 'meminfo'), cgroupRoot: dir });
  };
  const headroomMib = async (probe: ProcSystemProbe): Promise<number> =>
    ((await probe.memory()).containerHeadroomBytes ?? NaN) / MIB;

  it('does not call the retained archive’s page cache used memory', async () => {
    // Raw: 819 - 727 = 92 MiB, the incident's reading. Really in use: 418.
    expect(await headroomMib(v2({ anon: 418, inactive: 309 }))).toBe(401);
  });

  it('credits the ACTIVE list too: checksum, verify and delivery re-read the archive', async () => {
    expect(await headroomMib(v2({ anon: 418, active: 309 }))).toBe(401);
  });

  it('still reports a container that is really full: anonymous memory is never credited', async () => {
    expect(await headroomMib(v2({ anon: 727 }))).toBe(92);
  });

  it('charges dirty, writeback and mapped pages, and never credits below zero', async () => {
    expect(
      await headroomMib(
        v2({ anon: 418, inactive: 200, active: 109, dirty: 50, writeback: 20, mapped: 40 }),
      ),
    ).toBe(819 - 727 + 309 - 110);
    expect(cgroupReclaimableFileBytes('inactive_file 10\nfile_dirty 900\n')).toBe(0);
  });

  it('reads cgroup v1’s hierarchical counters', async () => {
    const v1 = join(dir, 'memory');
    mkdirSync(v1);
    writeFileSync(join(v1, 'memory.limit_in_bytes'), String(819 * MIB));
    writeFileSync(join(v1, 'memory.usage_in_bytes'), String(727 * MIB));
    writeFileSync(
      join(v1, 'memory.stat'),
      [
        'inactive_file 1',
        'active_file 1',
        `total_inactive_file ${String(300 * MIB)}`,
        `total_active_file ${String(9 * MIB)}`,
        `total_dirty ${String(4 * MIB)}`,
        `total_mapped_file ${String(5 * MIB)}`,
      ].join('\n'),
    );
    const probe = new ProcSystemProbe({ meminfo: join(dir, 'meminfo'), cgroupRoot: dir });
    expect(await headroomMib(probe)).toBe(392);
  });

  it('credits nothing when memory.stat cannot be read, and keeps "no limit" as null', () => {
    expect(cgroupHeadroomBytes('1000', '900')).toBe(100);
    expect(cgroupHeadroomBytes('1000', '900', null)).toBe(100);
    expect(cgroupHeadroomBytes('max', '900', 'inactive_file 800')).toBeNull();
  });

  describe('the scheduled backup behind it', () => {
    /** The real scheduler and gate; the pipeline is a stub that leaves its archive cached. */
    function world(initial: Usage) {
      let nowMs = Date.parse('2026-01-10T12:00:00.000Z');
      let usage = initial;
      let last = new Date(nowMs - HOUR);
      const starts: number[] = [];
      const events: OperationalEventInput[] = [];
      const clock = { now: () => new Date(nowMs) };
      const tickets = new Map<string, string>();
      let n = 0;
      const gate = new HeavyJobGate({
        repository: {
          enqueue: async ({ id }) => void tickets.set(id, 'QUEUED'),
          tryStart: async (id) => {
            tickets.set(id, 'RUNNING');
            return 'RUNNING';
          },
          heartbeat: async () => undefined,
          finish: async (id) => void tickets.set(id, 'DONE'),
          purgeFinished: async () => 0,
        },
        limits: { numberOf: async () => 768 },
        probe: { memory: () => v2(usage).memory() },
        ownerOpsLog: {
          record: async (event) => void events.push(event),
          conditionOpen: async () => false,
        },
        clock,
        ids: { uuid: () => `t${String((n += 1))}` } as never,
        installationTenantId: () => 'owner',
      });
      const info = vi.fn();
      const scheduler = new BackupScheduler({
        heavyJobs: gate,
        installationTenantId: () => 'owner',
        service: {
          run: async () => {
            starts.push(nowMs);
            last = new Date(nowMs);
            return {
              kind: 'RAN',
              run: { id: 'r', state: 'SUCCEEDED', deliveryState: 'SUCCEEDED' },
            };
          },
        } as never,
        runs: { lastSucceededAt: async () => last, latest: async () => [] } as never,
        quiesced: async () => false,
        clock,
        schedule: async () => ({ enabled: true, intervalMs: HOUR }),
        tickIntervalMs: TICK,
        runHeartbeatAt: () => null,
        runStaleAfterMs: HOUR,
        logger: { info, warn: () => undefined, error: () => undefined },
      });
      return {
        scheduler,
        starts,
        events,
        info,
        tickets,
        use: (next: Usage) => (usage = next),
        async ticks(count: number) {
          for (let i = 0; i < count; i += 1) {
            await scheduler.tick();
            nowMs += TICK;
          }
        },
      };
    }

    it('keeps taking hourly backups with the last archive still cached (the incident)', async () => {
      const w = world({ anon: 418, active: 209, inactive: 100 });
      await w.ticks(37);
      expect(w.starts).toHaveLength(4);
      expect(w.events).toEqual([]);
      expect(w.scheduler.waiting()).toBeNull();
    });

    it('sustained real saturation: nothing starts, one log line per wait, the owner is told', async () => {
      const w = world({ anon: 760 });
      await w.ticks(24);
      expect(w.starts).toEqual([]);
      expect(w.info).toHaveBeenCalledTimes(1);
      expect(w.events.every((e) => e.code === 'capacity.heavy_job_deferred')).toBe(true);
      expect(w.scheduler.waiting()).toEqual({
        reason: 'LOW_MEMORY',
        since: new Date('2026-01-10T12:00:00.000Z'),
      });
    });

    it('starts by itself on the first tick after the memory comes back, once', async () => {
      const w = world({ anon: 760 });
      await w.ticks(3);
      w.use({ anon: 400, inactive: 300 });
      await w.ticks(3);
      expect(w.starts).toHaveLength(1);
      expect(w.scheduler.waiting()).toBeNull();
      expect([...w.tickets.values()]).toEqual(['DONE']);
    });

    it('the 96 MiB floor is unchanged: 95 MiB of real headroom waits, 96 starts', async () => {
      const below = world({ anon: 819 - 95 });
      await below.ticks(1);
      expect(below.starts).toEqual([]);
      const at = world({ anon: 819 - 96 });
      await at.ticks(1);
      expect(at.starts).toHaveLength(1);
    });
  });
});
