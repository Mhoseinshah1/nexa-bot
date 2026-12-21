/**
 * Phase 6A PR-2: what the host says is available (`/proc/meminfo` MemAvailable) and what
 * this container's cgroup still allows (its limit less the usage the kernel cannot give back
 * on demand; cgroup v2 and v1) — two separate readings, never one minimum.
 *
 * The usage a cgroup reports INCLUDES page cache. After a backup the container is still
 * charged for the archive it keeps on disk, so `memory.max - memory.current` stays low for as
 * long as nothing needs the memory — and a gate that waits for it to rise waits for ever.
 * Pure parsing; reading the files is the infrastructure's.
 */

/** MemAvailable in bytes, or null when the text has none. */
export function memAvailableBytes(meminfo: string): number | null {
  const match = /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo);
  return match === null ? null : Number(match[1]) * 1024;
}

/** MemTotal in bytes, or null. */
export function memTotalBytes(meminfo: string): number | null {
  const match = /^MemTotal:\s+(\d+)\s*kB/m.exec(meminfo);
  return match === null ? null : Number(match[1]) * 1024;
}

/** One counter of a `memory.stat`, preferring v1's hierarchical `total_*`; null when absent. */
function statBytes(stat: string, name: string): number | null {
  const match =
    new RegExp(`^total_${name}[ \\t]+(\\d+)[ \\t]*$`, 'm').exec(stat) ??
    new RegExp(`^${name}[ \\t]+(\\d+)[ \\t]*$`, 'm').exec(stat);
  return match === null ? null : Number(match[1]);
}

/**
 * The page cache a cgroup is charged for that the kernel gives back on demand: both file LRU
 * lists, less what cannot be dropped at once (dirty, under writeback) and what a process has
 * mapped (the running binary). Never `shmem`, never anonymous memory.
 *
 * BOTH lists, as the kernel's own `MemAvailable` counts them for the host. A backup's archive
 * is read again for its checksum, its verification and its delivery, which moves it to the
 * ACTIVE list; crediting the inactive list alone would still call it used (OPS-01).
 */
export function cgroupReclaimableFileBytes(stat: string | null): number {
  if (stat === null) return 0;
  const of = (...names: readonly string[]): number => {
    for (const name of names) {
      const value = statBytes(stat, name);
      if (value !== null) return value;
    }
    return 0;
  };
  return Math.max(
    0,
    of('inactive_file') +
      of('active_file') -
      of('file_mapped', 'mapped_file') -
      of('file_dirty', 'dirty') -
      of('file_writeback', 'writeback'),
  );
}

/**
 * What a cgroup still allows, or null when it sets no limit (`max`, an absurd v1 sentinel)
 * or the values cannot be read. `statText` is its `memory.stat`: without it nothing is
 * credited as reclaimable, the conservative answer.
 */
export function cgroupHeadroomBytes(
  limitText: string | null,
  usageText: string | null,
  statText: string | null = null,
): number | null {
  if (limitText === null || usageText === null) return null;
  const limit = limitText.trim();
  const usage = Number(usageText.trim());
  if (limit === 'max' || !/^\d+$/.test(limit) || !Number.isFinite(usage)) return null;
  const max = Number(limit);
  // cgroup v1 reports "no limit" as a page-rounded 2^63: anything past a petabyte is that.
  if (max >= 2 ** 50) return null;
  return Math.max(0, max - Math.max(0, usage - cgroupReclaimableFileBytes(statText)));
}

/** Percent of a volume used, from statfs-style block counts; null for an empty volume. */
export function diskUsedPercent(totalBytes: number, availableBytes: number): number | null {
  if (!(totalBytes > 0)) return null;
  return ((totalBytes - availableBytes) / totalBytes) * 100;
}
