import { loggableError } from '../logging/loggable-error.js';
import type { TenantContext, TenantId } from '@nexa/contracts';
import { isUnreadableSecretError } from './unreadable-secret.js';

/**
 * Phase 6A PR-6 — one background loop, every ACTIVE tenant.
 *
 * Until PR-6 every per-tenant loop of the worker was built with ONE fixed scope, the
 * installation's own tenant (`{ tenantId: installationTenantId }`), so a hosted bot's
 * reminders were never raised, its notifications never sent, its gateway payments never
 * inquired and its services never provisioned. It failed closed — nothing crossed tenants —
 * but the hosted bot was simply not served (`tests/integration/isolation-proof/worker-jobs`).
 *
 * The fix changes ONLY the loop's input. A loop's `scope` option is either the old closure
 * (`() => TenantContext | null`, kept for the installation-wide loops and the unit tests) or
 * a `TenantPass`; `forEachLoopTenant` runs the loop's SAME pass body once per tenant either
 * way. Nothing in a loop's body is copied per tenant.
 *
 * A pass, fairly and within PR-2's capacity guards:
 *
 * - the tenants are those ACTIVE when the pass starts, read on the system path. A stopped,
 *   suspended or expired bot is not served; its work waits, unclaimed, until it is active
 *   again (the outbox relay's rule). There is NO fallback to the installation's tenant: an
 *   empty list serves nobody. Each service's write path still reads `ScopeActivityReader`
 *   inside its own transaction, so a stop that commits mid-pass is refused there.
 * - the owner's own bot (the installation tenant) is served first on every pass — the
 *   "double turn / front of the queue" PR-2 gives it — and every other bot in a rotation
 *   that starts where the previous pass stopped.
 * - a pass stops starting new tenants once it has run `budgetMs` (the owner's bot and at
 *   least one other bot are always served, so the rotation always advances). The tenants it did not reach are the first ones served next pass, so a
 *   bot with a long backlog makes the pass longer for one tenant at a time, never starves
 *   another, and the loop's own stall tolerance still holds (budget + one tenant's bound).
 * - every tenant's body is the loop's own bounded batch (its per-pass limit), in that
 *   tenant's scope, so one bot's queue is never another bot's batch.
 * - one tenant's failure is logged and the pass goes on to the next tenant. The pass as a
 *   whole THROWS — so the loop records no progress and the worker's readiness goes stale —
 *   only when the owner's own bot failed or every tenant served failed: a systemic fault
 *   (the database down) is still visible, and one hosted bot's broken gateway cannot make
 *   the owner's worker unhealthy.
 */

/**
 * How many tenants' whole bodies one pass may run even after its budget is spent: the owner's
 * bot and the one other bot every pass serves so the rotation advances. A loop whose
 * freshness is sized from ONE tenant's pass bound must allow this many of them (Codex P2 on
 * #418): two slow, backlogged tenants are a pass of twice the bound, still making progress.
 */
export const TENANT_PASS_MANDATORY_BODIES = 2;

export interface TenantPassReport {
  /** Tenants whose body ran (whether it succeeded or not). */
  readonly served: number;
  readonly failed: number;
  /** Active tenants this pass did not serve within its time and dispatch limits. */
  readonly deferred: number;
}

export interface TenantPass {
  readonly kind: 'tenant-pass';
  each(
    body: (scope: TenantContext) => Promise<void>,
    dispatch?: TenantPassDispatch,
  ): Promise<TenantPassReport>;
}

interface TenantPassDispatch {
  /** Bound starts when the body hands work off to a pool and returns immediately. */
  readonly availableSlots: number;
  readonly runningTenants: ReadonlySet<TenantId>;
  /** Rotate periodically through tenants without ranked work for their background checks. */
  readonly idleTurnDue?: (tenantId: TenantId) => boolean;
}

/** What a per-tenant loop's `scope` option accepts. */
export type LoopTenantScope = (() => TenantContext | null) | TenantPass;

function isTenantPass(source: LoopTenantScope): source is TenantPass {
  return typeof source === 'object' && source !== null && source.kind === 'tenant-pass';
}

const REPORTED = Symbol('nexa.tenant-pass.reported');

/**
 * A tenant's failure its loop has ALREADY logged — and paced, as the FX loop's back-off
 * does. Thrown from a loop's body, it counts as that tenant's failure exactly like any
 * other error (the pass throws when it is the owner's bot or every bot), but the fan-out
 * does not log it again on every tick.
 */
export function reportedTenantFailure(message: string): Error {
  const error = new Error(message);
  error.name = 'ReportedTenantFailure';
  Object.defineProperty(error, REPORTED, { value: true });
  return error;
}

export function isReportedTenantFailure(error: unknown): boolean {
  return error instanceof Error && (error as unknown as Record<symbol, unknown>)[REPORTED] === true;
}

/**
 * Runs `body` once per tenant of `source`. The one call a loop's tick makes in place of
 * `const scope = this.options.scope(); if (scope === null) return; …body…`.
 */
export async function forEachLoopTenant(
  source: LoopTenantScope,
  body: (scope: TenantContext) => Promise<void>,
  dispatch?: TenantPassDispatch,
): Promise<TenantPassReport> {
  if (isTenantPass(source)) return source.each(body, dispatch);
  const scope = source();
  if (scope === null) return { served: 0, failed: 0, deferred: 0 };
  await body(scope);
  return { served: 1, failed: 0, deferred: 0 };
}

export interface TenantFanOutDeps {
  /** The ACTIVE tenants, read on the system path. */
  readonly activeTenants: () => Promise<readonly TenantId[]>;
  /**
   * EVERY tenant, whatever its status, for a pass with `tenants: 'all'`: work that must
   * happen even for a stopped bot because it only DELETES what was promised to be deleted
   * (the gift-card plaintext export purge). Absent, such a pass serves the active ones.
   */
  readonly allTenants?: () => Promise<readonly TenantId[]>;
  /** The installation's own tenant; null before provisioning (then nobody is served). */
  readonly installationTenantId: () => TenantId | null;
  readonly now: () => number;
  readonly logger: { error(context: Record<string, unknown>, message: string): void };
  /** How long one read of the active tenants is reused across loops. */
  readonly cacheMs?: number;
}

/** One read of `tenants` serves every loop that ticks within this window. */
export const ACTIVE_TENANTS_CACHE_MS = 1_000;

export class TenantFanOut {
  private cached: { readonly at: number; readonly ids: Promise<readonly TenantId[]> } | null = null;

  constructor(private readonly deps: TenantFanOutDeps) {}

  /**
   * A pass for the loop `name`, which stops starting tenants after `budgetMs`.
   *
   * `noTenant: 'throw'` keeps the readiness of a loop that has always reported a missing
   * installation tenant as NOT ready (the provisioner): the pass throws instead of being a
   * healthy pass that served nobody. The default, `'idle'`, is the latter.
   */
  pass(
    name: string,
    options: {
      readonly budgetMs: number;
      readonly noTenant?: 'idle' | 'throw';
      readonly tenants?: 'active' | 'all';
      /** Rotate every active tenant, including the installation, within the same budget. */
      readonly rotateInstallation?: boolean;
      readonly prioritizeDue?: (active: readonly TenantId[]) => Promise<readonly TenantId[]>;
      /** Bounded independent tenant work, currently used only by the assistant. */
      readonly parallelism?: number;
    },
  ): TenantPass {
    const parallelism = options.parallelism ?? 1;
    if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 8) {
      throw new RangeError('Invalid tenant pass parallelism.');
    }
    let cursor = 0;
    let idleCursor = 0;
    let nextPassPrioritizesDue = true;
    return {
      kind: 'tenant-pass',
      each: async (body, dispatch) => {
        const primary = this.deps.installationTenantId();
        if (primary === null) {
          if (options.noTenant === 'throw') {
            throw new Error(`this installation has no tenant yet; ${name} has nothing to serve`);
          }
          return { served: 0, failed: 0, deferred: 0 };
        }
        const active =
          options.tenants === 'all' && this.deps.allTenants !== undefined
            ? await this.deps.allTenants()
            : await this.active();
        const rotateInstallation = options.rotateInstallation === true;
        const rotation = [...new Set(active)]
          .filter((id) => rotateInstallation || id !== primary)
          .sort();
        const start = rotation.length === 0 ? 0 : cursor % rotation.length;
        const ordinaryOrder = [
          ...(!rotateInstallation && active.includes(primary) ? [primary] : []),
          ...rotation.slice(start),
          ...rotation.slice(0, start),
        ];
        const eligible =
          dispatch === undefined
            ? ordinaryOrder
            : ordinaryOrder.filter((id) => !dispatch.runningTenants.has(id));
        if (eligible.length === 0 && dispatch !== undefined) {
          return { served: 0, failed: 0, deferred: ordinaryOrder.length };
        }
        const ordinaryTenants = new Set(eligible);
        const startedAt = this.deps.now();
        // Pooled fills are small: consult the due order even when only one lane
        // opens. An overdue background turn still runs under sustained demand.
        const rank =
          dispatch !== undefined || nextPassPrioritizesDue ? options.prioritizeDue : undefined;
        nextPassPrioritizesDue = !nextPassPrioritizesDue;
        const priority = await rank?.(eligible).catch((error: unknown) => {
          this.deps.logger.error(
            { loop: name, err: String(loggableError(error)) },
            'background pass could not prioritize due work',
          );
          return undefined;
        });
        const ranked = new Set(priority?.filter((id) => ordinaryTenants.has(id)));
        const idleTurnDue = priority === undefined ? undefined : dispatch?.idleTurnDue;
        const idleStart = rotation.length === 0 ? 0 : idleCursor % rotation.length;
        const idleOrder =
          idleTurnDue === undefined
            ? eligible
            : [
                ...(!rotateInstallation && ordinaryTenants.has(primary) ? [primary] : []),
                ...rotation.slice(idleStart),
                ...rotation.slice(0, idleStart),
              ];
        const idle = idleOrder.filter(
          (id) => ordinaryTenants.has(id) && !ranked.has(id) && (idleTurnDue?.(id) ?? true),
        );
        const order =
          idleTurnDue === undefined
            ? [...ranked, ...idle]
            : [...idle.slice(0, 1), ...ranked, ...idle.slice(1)];
        const limit = Math.min(dispatch?.availableSlots ?? order.length, order.length);
        let served = 0;
        let failed = 0;
        let primaryFailed = false;
        let firstError: unknown = undefined;
        let servedOthers = 0;
        const serve = async () => {
          while (served < limit) {
            const tenantId = order[served]!;
            // The budget is checked only once ONE other bot has been served too, so an owner's
            // pass that outlasts the budget cannot starve every hosted bot: the rotation still
            // advances by at least one bot per pass.
            if (
              (rotateInstallation ? served : servedOthers) > 0 &&
              this.deps.now() - startedAt >= options.budgetMs
            )
              break;
            served += 1;
            if (tenantId !== primary) servedOthers += 1;
            try {
              await body({ tenantId, botInstanceId: null });
            } catch (error: unknown) {
              failed += 1;
              if (tenantId === primary) primaryFailed = true;
              firstError ??= error;
              // An unreadable stored secret is reported once, by `UnreadableSecretReporter`
              // (one log line, one Web Admin alert per kind), never once per tenant per tick.
              if (!isReportedTenantFailure(error) && !isUnreadableSecretError(error)) {
                this.deps.logger.error(
                  { loop: name, tenantId, err: String(loggableError(error)) },
                  'background pass failed for one tenant; the others are still served',
                );
              }
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(parallelism, order.length) }, serve));
        // The next pass starts with the first bot this one did not reach.
        if (rotation.length > 0) {
          if (dispatch === undefined) {
            if (ranked.size === 0) {
              cursor = (start + (rotateInstallation ? served : servedOthers)) % rotation.length;
            }
          } else if ((rotateInstallation ? served : servedOthers) > 0) {
            cursor = (rotation.indexOf(order[served - 1]!) + 1) % rotation.length;
            // Advance idle rotation from an idle dispatch so a frequently
            // ranked tenant cannot reset it.
            if (idleTurnDue !== undefined) {
              const last = order.slice(0, served).findLast((id) => !ranked.has(id));
              if (last !== undefined) idleCursor = (rotation.indexOf(last) + 1) % rotation.length;
            }
          }
        }
        if (served > 0 && (primaryFailed || failed === served)) throw firstError;
        return { served, failed, deferred: ordinaryOrder.length - served };
      },
    };
  }

  private active(): Promise<readonly TenantId[]> {
    const now = this.deps.now();
    const window = this.deps.cacheMs ?? ACTIVE_TENANTS_CACHE_MS;
    if (this.cached === null || now - this.cached.at >= window || now < this.cached.at) {
      const ids = this.deps.activeTenants();
      // A failed read is not reused.
      ids.catch(() => {
        if (this.cached?.ids === ids) this.cached = null;
      });
      this.cached = { at: now, ids };
    }
    return this.cached.ids;
  }
}
