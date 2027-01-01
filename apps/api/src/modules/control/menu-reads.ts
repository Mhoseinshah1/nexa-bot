import { AsyncLocalStorage } from 'node:async_hooks';
import type { ScopeContext, TenantContext } from '@nexa/contracts';

interface MenuReads {
  readonly scope: TenantContext;
  readonly projections: Map<object, Promise<unknown>>;
  closed: boolean;
}

const current = new AsyncLocalStorage<MenuReads>();

function menuFor(scope: ScopeContext): MenuReads | undefined {
  const menu = current.getStore();
  if (!menu || menu.closed || !('tenantId' in scope)) return undefined;
  return scope.tenantId === menu.scope.tenantId && scope.botInstanceId === menu.scope.botInstanceId
    ? menu
    : undefined;
}

/** One read-only menu render, including its nested keyboards. No completed
 * cache, no turn-wide state and never shared by independent requests. */
export async function renderMenu<T>(scope: ScopeContext, render: () => Promise<T>): Promise<T> {
  if (!('tenantId' in scope) || menuFor(scope)) return render();
  const menu: MenuReads = { scope, projections: new Map(), closed: false };
  try {
    return await current.run(menu, render);
  } finally {
    menu.closed = true;
    menu.projections.clear();
  }
}

/** Each resolver instance owns a distinct typed key. Transactional reads and
 * unrelated functionality (including actor and audience checks) stay live. */
export class MenuProjection<T> {
  read(scope: ScopeContext, tx: unknown, load: () => Promise<T>): Promise<T> | undefined {
    if (tx !== undefined) return undefined;
    const menu = menuFor(scope);
    if (!menu) return undefined;
    const existing = menu.projections.get(this);
    if (existing) return existing as Promise<T>;
    const pending = load();
    menu.projections.set(this, pending);
    return pending;
  }
}
