import { createHash } from 'node:crypto';
import type { ProviderFailureResult } from '@nexa/contracts';

interface CategoryState {
  readonly categories: readonly string[];
  readonly inherited?: readonly string[];
  readonly cooldown?: Readonly<Record<string, number>> | undefined;
  readonly editable?: boolean;
}

type ProviderRead<T> = { readonly ok: true; readonly value: T } | ProviderFailureResult;

interface CategoryUpdate<T extends CategoryState> {
  readonly category: string;
  readonly blocked: boolean;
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

/** One category change, executed under the caller's upstream lock. */
export async function updateBlockedCategory<T extends CategoryState>(
  input: CategoryUpdate<T>,
): Promise<CategoryUpdateResult<T>> {
  const before = await input.read();
  if (!before.ok) return { outcome: 'REFUSED', status: before.status };
  const current = before.value;
  if (current.editable === false || current.inherited?.includes(input.category) === true) {
    return { outcome: 'LOCKED', state: current };
  }

  if (current.categories.includes(input.category) === input.blocked) {
    return (await input.holdsLock())
      ? { outcome: 'UNCHANGED', state: current }
      : { outcome: 'LOCK_LOST', observed: current };
  }
  if (
    Object.hasOwn(current.cooldown ?? {}, input.category) &&
    (current.cooldown?.[input.category] ?? 0) > 0
  ) {
    return { outcome: 'RATE_LIMITED', state: current };
  }

  const replacement = input.blocked
    ? [...current.categories, input.category]
    : current.categories.filter((category) => category !== input.category);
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
  return sameCategories(after.value.categories, replacement)
    ? { outcome: 'CHANGED', state: after.value }
    : { outcome: 'UNCONFIRMED' };
}
