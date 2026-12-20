import { randomUUID } from 'node:crypto';
import type {
  ProviderDiagnostics,
  TonPaysV2CallbackOutcome,
  TonPaysV2CallbackTraffic,
  TonPaysV2ResponseTime,
} from '@nexa/contracts';
import type { Redis } from 'ioredis';

const HOUR_MS = 3_600_000;
const RETENTION_SECONDS = 48 * 60 * 60;
const MAX_PENDING_KEYS = 1024;

const COUNTERS = {
  loginRequests: 0,
  sessionHits: 0,
  sessionMisses: 0,
  tokenRefreshes: 0,
  cacheUnavailable: 0,
  bulkRequests: 0,
  individualLookups: 0,
  synchronizedUsers: 0,
  incompleteCycles: 0,
  rateLimits: 0,
};

export type ProviderDiagnosticCounter = keyof typeof COUNTERS;
type CounterValues = Partial<
  Record<
    ProviderDiagnosticCounter | TonPaysV2CallbackOutcome | 'responses' | 'totalMs' | 'maximumMs',
    number
  >
>;

const FINISH_CYCLE = `
redis.call('ZREM', KEYS[1], ARGV[1])
local at = tonumber(ARGV[2])
if at >= tonumber(redis.call('HGET', KEYS[2], 'lastCycleAt') or '0') then
  redis.call('HSET', KEYS[2], 'lastCycleAt', ARGV[2], 'duration', ARGV[3])
end
if ARGV[4] == '1' and at >= tonumber(redis.call('HGET', KEYS[2], 'usageAt') or '0') then
  redis.call('HSET', KEYS[2], 'usageAt', ARGV[2])
end
redis.call('EXPIRE', KEYS[2], ARGV[5])`;

const RECORD_RESPONSE_TIMES = `
redis.call('HINCRBY', KEYS[1], 'responses', ARGV[1])
redis.call('HINCRBY', KEYS[1], 'totalMs', ARGV[2])
if tonumber(ARGV[3]) > tonumber(redis.call('HGET', KEYS[1], 'maximumMs') or '-1') then
  redis.call('HSET', KEYS[1], 'maximumMs', ARGV[3])
end
redis.call('EXPIRE', KEYS[1], ARGV[4])`;

const prefixFor = (tenantId: string) => `nexa:provider-diagnostics:v1:{${tenantId}}`;
const callbackPrefixFor = (tenantId: string) => `${prefixFor(tenantId)}:callbacks:tonpays_v2`;
const responsePrefixFor = (tenantId: string) => `${prefixFor(tenantId)}:responses:tonpays_v2`;
const hourOf = (timestamp: number) => Math.floor(timestamp / HOUR_MS) * HOUR_MS;

function numberOrNull(value: string | undefined): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** Tenant aggregates only. Metrics are disposable, with no endpoint, actor, credential or user data. */
export class RedisProviderDiagnostics {
  private pending = new Map<string, CounterValues>();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly redis: Pick<Redis, 'pipeline' | 'eval' | 'hgetall' | 'zcount'>,
    private readonly now = Date.now,
  ) {}

  count(tenantId: string, metric: ProviderDiagnosticCounter, by = 1): void {
    this.countAt(prefixFor(tenantId), metric, by);
  }

  countTonPaysV2Callback(tenantId: string, outcome: TonPaysV2CallbackOutcome): void {
    this.countAt(callbackPrefixFor(tenantId), outcome, 1);
  }

  async readTonPaysV2CallbackTraffic(tenantId: string): Promise<TonPaysV2CallbackTraffic | null> {
    const windowStartedAt = hourOf(this.now());
    try {
      const stored = await this.redis.hgetall(
        `${callbackPrefixFor(tenantId)}:hour:${windowStartedAt}`,
      );
      const accepted = numberOrNull(stored.accepted);
      const invalid = numberOrNull(stored.invalid);
      const duplicate = numberOrNull(stored.duplicate);
      if (accepted === null && invalid === null && duplicate === null) return null;
      return {
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        accepted: accepted ?? 0,
        invalid: invalid ?? 0,
        duplicate: duplicate ?? 0,
      };
    } catch {
      return null;
    }
  }

  recordTonPaysV2ResponseTime(tenantId: string, elapsedMs: number): void {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= HOUR_MS) return;
    const bucket = this.bucketFor(responsePrefixFor(tenantId));
    if (bucket === undefined) return;
    const ms = Math.round(elapsedMs);
    bucket.responses = (bucket.responses ?? 0) + 1;
    bucket.totalMs = (bucket.totalMs ?? 0) + ms;
    bucket.maximumMs = Math.max(bucket.maximumMs ?? 0, ms);
  }

  async readTonPaysV2ResponseTime(tenantId: string): Promise<TonPaysV2ResponseTime | null> {
    const windowStartedAt = hourOf(this.now());
    try {
      const stored = await this.redis.hgetall(
        `${responsePrefixFor(tenantId)}:hour:${windowStartedAt}`,
      );
      const responses = numberOrNull(stored.responses);
      const totalMs = numberOrNull(stored.totalMs);
      const maximumMs = numberOrNull(stored.maximumMs);
      if (responses === null || responses === 0 || totalMs === null || maximumMs === null)
        return null;
      return {
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        responses,
        averageMs: Math.round(totalMs / responses),
        maximumMs,
      };
    } catch {
      return null;
    }
  }

  private countAt(prefix: string, metric: keyof CounterValues, by: number): void {
    if (by <= 0) return;
    const bucket = this.bucketFor(prefix);
    if (bucket !== undefined) bucket[metric] = (bucket[metric] ?? 0) + by;
  }

  private bucketFor(prefix: string): CounterValues | undefined {
    const key = `${prefix}:hour:${hourOf(this.now())}`;
    let bucket = this.pending.get(key);
    if (bucket === undefined) {
      if (this.pending.size >= MAX_PENDING_KEYS) return;
      bucket = {};
      this.pending.set(key, bucket);
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, 1_000).unref();
    return bucket;
  }

  async flush(): Promise<void> {
    await this.running;
    const pending = this.pending;
    if (pending.size === 0) return;
    this.pending = new Map();
    const pipeline = this.redis.pipeline();
    for (const [key, counters] of pending) {
      if (counters.responses !== undefined) {
        pipeline.eval(
          RECORD_RESPONSE_TIMES,
          1,
          key,
          counters.responses,
          counters.totalMs ?? 0,
          counters.maximumMs ?? 0,
          RETENTION_SECONDS,
        );
        continue;
      }
      for (const [metric, by] of Object.entries(counters)) pipeline.hincrby(key, metric, by);
      pipeline.expire(key, RETENTION_SECONDS);
    }
    const write = pipeline.exec().then(
      () => undefined,
      () => undefined,
    );
    this.running = write;
    await write;
    if (this.running === write) this.running = undefined;
  }

  startCycle(
    tenantId: string,
    maxDurationMs: number,
  ): (result: { readonly written: number; readonly complete: boolean }) => Promise<void> {
    const prefix = prefixFor(tenantId);
    const activeKey = `${prefix}:active`;
    const activeId = randomUUID();
    const started = this.now();
    const registered = this.redis
      .pipeline()
      .zremrangebyscore(activeKey, '-inf', started)
      .zadd(activeKey, started + maxDurationMs, activeId)
      .expire(activeKey, RETENTION_SECONDS)
      .exec()
      .catch(() => undefined);
    return async ({ written, complete }) => {
      const at = this.now();
      this.count(tenantId, 'synchronizedUsers', written);
      if (!complete) this.count(tenantId, 'incompleteCycles');
      await registered;
      await this.redis
        .eval(
          FINISH_CYCLE,
          2,
          activeKey,
          `${prefix}:latest`,
          activeId,
          at,
          Math.max(0, at - started),
          written > 0 ? '1' : '0',
          RETENTION_SECONDS,
        )
        .catch(() => undefined);
    };
  }

  async read(
    tenantId: string,
    queuedUsageReads: number | null,
  ): Promise<ProviderDiagnostics | null> {
    const now = this.now();
    const windowStartedAt = hourOf(now);
    const prefix = prefixFor(tenantId);
    try {
      const [stored, latest, activeBulkCycles] = await Promise.all([
        this.redis.hgetall(`${prefix}:hour:${windowStartedAt}`),
        this.redis.hgetall(`${prefix}:latest`),
        this.redis.zcount(`${prefix}:active`, `(${now}`, '+inf'),
      ]);
      const counters = { ...COUNTERS };
      for (const metric of Object.keys(counters) as ProviderDiagnosticCounter[]) {
        counters[metric] = numberOrNull(stored[metric]) ?? 0;
      }
      const usageAt = numberOrNull(latest['usageAt']);
      return {
        ...counters,
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        activeBulkCycles,
        queuedUsageReads,
        lastCycleDurationMs: numberOrNull(latest['duration']),
        latestUsageAt: usageAt === null ? null : new Date(usageAt).toISOString(),
      };
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    await this.flush();
  }
}
