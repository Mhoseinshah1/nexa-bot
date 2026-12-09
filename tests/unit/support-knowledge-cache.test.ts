import type { TenantId } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  KNOWLEDGE_CACHE_TENANT_BYTES,
  SupportKnowledgeCache,
} from '../../apps/api/src/modules/commerce/support-context/application/support-knowledge-cache';
import {
  prepareKnowledgeSnapshot,
  safeKnowledgePrefilterTerms,
} from '../../apps/api/src/modules/commerce/support-context/domain/knowledge-relevance';

describe('bounded tenant knowledge index', () => {
  it('discards an in-flight generation for both callers and builds a new index', async () => {
    const tenant = 'synthetic-one' as TenantId;
    const cache = new SupportKnowledgeCache<{ estimatedBytes: number; value: string }>();
    let started!: () => void;
    const startedBuilding = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resume!: () => void;
    const continueBuilding = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let generation = 1n;
    const read = async () => generation;
    const build = vi.fn(async () => {
      started();
      await continueBuilding;
      return { estimatedBytes: 64, value: 'old' };
    });
    const original = cache.read(tenant, read, build);
    await startedBuilding;
    generation = 2n;
    const concurrent = cache.read(tenant, read, build);
    resume();
    await expect(Promise.all([original, concurrent])).resolves.toEqual([null, null]);
    expect(build).toHaveBeenCalledTimes(1);
    const replacement = { estimatedBytes: 64, value: 'current' };
    await expect(cache.read(tenant, read, async () => replacement)).resolves.toBe(replacement);
    await expect(cache.read(tenant, read, build)).resolves.toBe(replacement);
  });

  it('evicts oldest tenant indexes and continues to treat oversized builds as bounded misses', async () => {
    const cache = new SupportKnowledgeCache<{ estimatedBytes: number }>();
    const read = async () => 1n;
    const build = vi.fn(async () => ({ estimatedBytes: KNOWLEDGE_CACHE_TENANT_BYTES - 256 }));
    for (let index = 0; index < 30; index += 1) {
      await cache.read(`synthetic-${index}` as TenantId, read, build);
    }
    await cache.read('synthetic-29' as TenantId, read, build);
    expect(build).toHaveBeenCalledTimes(30);
    await cache.read('synthetic-0' as TenantId, read, build);
    expect(build).toHaveBeenCalledTimes(31);
    const oversized = vi.fn(async () => ({ estimatedBytes: KNOWLEDGE_CACHE_TENANT_BYTES + 1 }));
    await expect(cache.read('too-large' as TenantId, read, oversized)).resolves.toBeNull();
    await expect(cache.read('too-large' as TenantId, read, oversized)).resolves.toBeNull();
    expect(oversized).toHaveBeenCalledTimes(1);
  });

  it('ranks from prepared terms without retaining an article body in the projected entries', () => {
    const rows = [
      { id: 'sample', title: 'راهنمای ویندوز', body: 'راهنمای نسخه testmarker', tags: [] },
    ];
    const snapshot = prepareKnowledgeSnapshot(
      rows,
      ({ id }) => ({ id, portableMetadata: undefined }),
      KNOWLEDGE_CACHE_TENANT_BYTES,
    );
    expect(snapshot?.rank('testmarker', 8)).toEqual([
      { id: 'sample', portableMetadata: undefined },
    ]);
    expect(JSON.stringify(snapshot?.entries)).not.toContain(rows[0]!.body);
  });

  it('allows only fixed fallback lookup terms into the database query', () => {
    const lookup = safeKnowledgePrefilterTerms(
      'android dns synthetic-account 02155501234 alice@example.test',
    );
    expect(lookup).toEqual(expect.arrayContaining(['dns', 'android']));
    expect(lookup.every((term) => ['dns', 'android', 'اندروید'].includes(term))).toBe(true);
  });

  it('rebuilds a cache entry at its earliest review deadline without a generation change', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    const cache = new SupportKnowledgeCache<{ estimatedBytes: number; validUntil: number }>();
    const original = { estimatedBytes: 128, validUntil: 101 };
    const refreshed = { estimatedBytes: 128, validUntil: 200 };
    const build = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(refreshed);
    const read = () => cache.read('synthetic-tenant' as TenantId, async () => 1n, build);
    try {
      await expect(read()).resolves.toBe(original);
      await expect(read()).resolves.toBe(original);
      clock.mockReturnValue(101);
      await expect(read()).resolves.toBe(refreshed);
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });
});
