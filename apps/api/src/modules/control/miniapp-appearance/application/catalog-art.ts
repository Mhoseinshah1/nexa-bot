import {
  errors,
  CONTROL_ERROR_CODES,
  COMMERCE_ERROR_CODES,
  type SaveCatalogArt,
} from '@nexa/contracts';
import type { ArtState, ArtTarget } from './ports.js';

export const artKey = (category: boolean, id: string, variant = false) =>
  (variant ? 'v:' : category ? 'c:' : 'p:') + id;

export function resolveArtwork(state: ArtState, targets: ArtTarget[]) {
  const index = new Map(targets.map((row) => [artKey(row.category, row.id, row.variant), row]));
  return (id: string, variantId?: string) => {
    if (!state.enabled) return null;
    const result = new Set<string>();
    let target = index.get(artKey(false, id));
    // Variant ids come from the already authorized product or order line.
    const variant = variantId && state.bindings[artKey(false, variantId, true)];
    if (target && variant) result.add(variant);
    for (let step = 0; target && step < 4; step++) {
      const digest = state.bindings[artKey(target.category, target.id)];
      if (digest) result.add(digest);
      target = target.parent ? index.get(artKey(true, target.parent)) : undefined;
    }
    return [...result].slice(0, 4);
  };
}

export function assignArtwork(
  before: ArtState,
  targets: ArtTarget[],
  input: SaveCatalogArt,
  digest: string | null,
) {
  if (before.version !== input.expectedVersion)
    throw errors.conflict(CONTROL_ERROR_CODES.VERSION_CONFLICT, 'Catalogue artwork has changed.');
  const next = { ...before, bindings: { ...before.bindings } };
  const change = input.change;
  let changed = 0;
  if (change.kind === 'visibility') {
    next.enabled = change.enabled;
    changed = Number(next.enabled !== before.enabled);
  } else {
    const allowed = new Set(
      targets
        .filter((row) => row.category === change.category && row.variant === change.variant)
        .map((row) => row.id),
    );
    if (
      (!digest && !change.replace) ||
      (change.category && change.ids.length !== 1) ||
      new Set(change.ids).size !== change.ids.length ||
      change.ids.some((id) => !allowed.has(id))
    ) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.MEDIA_INVALID,
        'Invalid catalogue image selection.',
      );
    }
    for (const id of change.ids) {
      const key = artKey(change.category, id, change.variant);
      const old = before.bindings[key] ?? null;
      if (old === digest || (old && !change.replace)) continue;
      if (digest) next.bindings[key] = digest;
      else delete next.bindings[key];
      changed++;
    }
  }
  if (changed) next.version++;
  const retained = new Set(Object.values(next.bindings));
  const removed = [...new Set(Object.values(before.bindings))].filter(
    (value) => !retained.has(value),
  );
  return { next, changed, removed };
}
