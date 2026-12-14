import type { Clock, TenantId } from '@nexa/contracts';

export const KNOWLEDGE_CACHE_TENANT_BYTES = 4 * 1024 * 1024;
const KNOWLEDGE_CACHE_PROCESS_BYTES = 32 * 1024 * 1024;
const CACHE_ENTRY_OVERHEAD = 256;

interface KnowledgeSnapshot {
  readonly estimatedBytes: number;
  readonly validUntil?: number;
}

interface CacheEntry<T> {
  readonly generation: bigint;
  readonly snapshot: T | null;
  readonly bytes: number;
}

/** Only committed tenant-published indexes are shared. A raced or oversized build uses the fallback. */
export class SupportKnowledgeCache<T extends KnowledgeSnapshot> {
  private readonly entries = new Map<TenantId, CacheEntry<T>>();
  private readonly pending = new Map<TenantId, Promise<CacheEntry<T> | null>>();
  private bytes = 0;

  constructor(private readonly clock: Clock) {}

  async read(
    tenant: TenantId,
    generationOf: () => Promise<bigint>,
    build: () => Promise<T | null>,
  ): Promise<T | null> {
    const generation = await generationOf();
    const cached = this.entries.get(tenant);
    if (cached !== undefined) {
      this.entries.delete(tenant);
      if (
        cached.generation === generation &&
        (cached.snapshot?.validUntil ?? Infinity) > this.clock.now().getTime()
      ) {
        this.entries.set(tenant, cached);
        return cached.snapshot;
      }
      this.bytes -= cached.bytes;
    }

    const active = this.pending.get(tenant);
    if (active !== undefined) {
      const finished = await active;
      return finished?.generation === generation &&
        (finished.snapshot?.validUntil ?? Infinity) > this.clock.now().getTime()
        ? finished.snapshot
        : null;
    }
    // At most eight concurrent cold builds can hold a tenant-size index in this process.
    if (this.pending.size >= KNOWLEDGE_CACHE_PROCESS_BYTES / KNOWLEDGE_CACHE_TENANT_BYTES)
      return null;
    this.makeRoom((this.pending.size + 1) * KNOWLEDGE_CACHE_TENANT_BYTES);
    const loaded = (async () => {
      const snapshot = await build();
      if ((await generationOf()) !== generation) return null;
      const bytes = (snapshot?.estimatedBytes ?? 0) + CACHE_ENTRY_OVERHEAD;
      const entry =
        bytes <= KNOWLEDGE_CACHE_TENANT_BYTES
          ? { generation, snapshot, bytes }
          : { generation, snapshot: null, bytes: CACHE_ENTRY_OVERHEAD };
      this.makeRoom((this.pending.size - 1) * KNOWLEDGE_CACHE_TENANT_BYTES + entry.bytes);
      this.entries.set(tenant, entry);
      this.bytes += entry.bytes;
      return entry;
    })();
    this.pending.set(tenant, loaded);
    try {
      return (await loaded)?.snapshot ?? null;
    } finally {
      this.pending.delete(tenant);
    }
  }

  private makeRoom(reserved: number) {
    while (this.bytes + reserved > KNOWLEDGE_CACHE_PROCESS_BYTES) {
      const oldest = this.entries.entries().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest[0]);
      this.bytes -= oldest[1].bytes;
    }
  }
}
