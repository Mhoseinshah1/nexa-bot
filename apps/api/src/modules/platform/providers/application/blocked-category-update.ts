import { createHash } from 'node:crypto';
import type { ProviderFailureResult, ServiceBlockChange } from '@nexa/contracts';

interface CategoryState {
  readonly categories: readonly string[];
  readonly inherited?: readonly string[];
  readonly cooldown?: Readonly<Record<string, number>> | undefined;
  readonly editable?: boolean;
}

type ProviderRead<T> = { readonly ok: true; readonly value: T } | ProviderFailureResult;

interface CategoryUpdate<T extends CategoryState> {
  readonly changes: readonly ServiceBlockChange[];
  readonly read: () => Promise<ProviderRead<T>>;
  readonly replace: (categories: readonly string[]) => Promise<ProviderRead<T>>;
  readonly holdsLock: () => Promise<boolean>;
  readonly mayReplace?: () => Promise<boolean>;
}

export type CategoryUpdateResult<T> =
  | {
      readonly outcome: 'CHANGED' | 'UNCHANGED' | 'LOCKED' | 'RATE_LIMITED';
      readonly state: T;
    }
  | { readonly outcome: 'BUSY' | 'UNCONFIRMED' }
  | { readonly outcome: 'LOCK_LOST'; readonly observed?: T }
  | { readonly outcome: 'REFUSED'; readonly status: number | null };

/** A Telegram reference fits in a callback even if RickPanel defines a long category key. */
export function blockedCategoryRef(key: string): string {
  return createHash('sha256').update(key).digest('base64url').slice(0, 16);
}

function sameCategories(actual: readonly string[], expected: readonly string[]): boolean {
  const actualKeys = new Set(actual);
  const expectedKeys = new Set(expected);
  return (
    actualKeys.size === expectedKeys.size && [...expectedKeys].every((key) => actualKeys.has(key))
  );
}

// Keep the legacy single-category entry point for callers and tests.
export function updateBlockedCategory<T extends CategoryState>({
  category,
  blocked,
  ...input
}: Omit<CategoryUpdate<T>, 'changes'> & ServiceBlockChange): Promise<CategoryUpdateResult<T>> {
  return updateBlockedCategories({ ...input, changes: [{ category, blocked }] });
}

/** Reject the entire selection if any requested change can no longer be applied. */
export async function updateBlockedCategories<T extends CategoryState>(
  input: CategoryUpdate<T>,
): Promise<CategoryUpdateResult<T>> {
  const before = await input.read();
  if (!before.ok) return { outcome: 'REFUSED', status: before.status };
  const current = before.value;
  if (
    current.editable === false ||
    input.changes.some(({ category }) => current.inherited?.includes(category))
  ) {
    return { outcome: 'LOCKED', state: current };
  }

  const personal = new Set(current.categories);
  const pending = input.changes.filter(
    ({ category, blocked }) => personal.has(category) !== blocked,
  );
  if (pending.length === 0) {
    return (await input.holdsLock())
      ? { outcome: 'UNCHANGED', state: current }
      : { outcome: 'LOCK_LOST', observed: current };
  }
  if (
    pending.some(
      ({ category }) =>
        Object.hasOwn(current.cooldown ?? {}, category) && (current.cooldown?.[category] ?? 0) > 0,
    )
  ) {
    return { outcome: 'RATE_LIMITED', state: current };
  }

  for (const { category, blocked } of pending) {
    if (blocked) personal.add(category);
    else personal.delete(category);
  }
  const replacement = [...personal];
  if (input.mayReplace !== undefined && !(await input.mayReplace())) return { outcome: 'BUSY' };
  if (!(await input.holdsLock())) return { outcome: 'LOCK_LOST' };

  const write = await input.replace(replacement);
  const heldAfterWrite = await input.holdsLock();
  if (
    heldAfterWrite &&
    !write.ok &&
    write.status !== null &&
    [400, 401, 403, 404, 422].includes(write.status)
  ) {
    return { outcome: 'REFUSED', status: write.status };
  }
  const after = await input.read();
  if (!heldAfterWrite || !(await input.holdsLock())) {
    return { outcome: 'LOCK_LOST', ...(after.ok ? { observed: after.value } : {}) };
  }
  if (!after.ok) return { outcome: 'UNCONFIRMED' };
  if (!write.ok && write.status === 429) return { outcome: 'RATE_LIMITED', state: after.value };
  if (
    input.changes.some(
      ({ category, blocked }) => !blocked && after.value.inherited?.includes(category),
    )
  ) {
    return { outcome: 'UNCONFIRMED' };
  }
  return sameCategories(after.value.categories, replacement)
    ? { outcome: 'CHANGED', state: after.value }
    : { outcome: 'UNCONFIRMED' };
}
