import type { Clock, Logger, TenantContext, UnitOfWork } from '@nexa/contracts';
import type { Redis } from 'ioredis';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import {
  forEachLoopTenant,
  type LoopTenantScope,
  type TenantPassReport,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';
import type { RickpanelInventorySource } from '../../../platform/legacy-importer/infrastructure/rickpanel-inventory-source.js';
import { configurationFingerprint } from '../../../platform/panels/application/probe-core.js';
import type { PanelRepository } from '../../../platform/panels/application/ports.js';
import { walkRickpanelUsage } from '../../../platform/providers/infrastructure/rickpanel-inventory.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DrizzleRickpanelUsageRepository } from '../infrastructure/drizzle-rickpanel-usage.repository.js';
import type { UsageSnapshotService } from './usage-snapshots.js';

const TICK_MS = 10_000;
const CYCLE_LIMIT_MS = 30 * 60_000;

interface RickpanelUsageDeps {
  readonly scope: LoopTenantScope;
  readonly clock: Clock;
  readonly redis: Pick<Redis, 'set'>;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly panels: Pick<PanelRepository, 'find'>;
  readonly usage: Pick<DrizzleRickpanelUsageRepository, 'nextPanels' | 'recordPage'>;
  readonly charts: Pick<UsageSnapshotService, 'chartEnabled'>;
  readonly inventory: (signal: AbortSignal) => Pick<RickpanelInventorySource, 'withReadSession'>;
  readonly intervalMinutes: (scope: TenantContext) => Promise<number>;
  readonly pageSize: number;
  readonly logger: Pick<Logger, 'info' | 'error'>;
}

/** The paid-operation drain never waits for a large inventory walk. */
export class RickpanelUsageLoop {
  private readonly shutdown = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private task: Promise<TenantPassReport> | null = null;
  private readonly panelCursor = new Map<string, string>();

  constructor(private readonly deps: RickpanelUsageDeps) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(
      guardedTick('rickpanel_usage', () => this.tick(), this.deps.logger),
      TICK_MS,
    );
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.shutdown.abort();
    await this.task?.catch(() => undefined);
  }

  async tick(): Promise<void> {
    if (this.task !== null || this.shutdown.signal.aborted) return;
    this.task = forEachLoopTenant(this.deps.scope, (scope) => this.scan(scope));
    try {
      await this.task;
    } finally {
      this.task = null;
    }
  }

  private async scan(scope: TenantContext): Promise<void> {
    if (scope.tenantId === null || this.shutdown.signal.aborted) return;
    const tenantId = scope.tenantId;
    const interval = (await this.deps.intervalMinutes(scope)) * 60_000;
    const staleBefore = new Date(this.deps.clock.now().getTime() - interval);
    const panels = await this.deps.uow.run(scope, (tx) =>
      this.deps.usage.nextPanels(scope, this.panelCursor.get(tenantId) ?? null, staleBefore, tx),
    );
    if (panels.length === 0) {
      this.panelCursor.delete(tenantId);
      return;
    }
    for (const panelId of panels) {
      if (this.shutdown.signal.aborted) return;
      this.panelCursor.set(tenantId, panelId);
      // The distributed cadence claim prevents duplicate cycles. The existing PostgreSQL
      // read gate also serializes bulk with migration inventory on the same panel origin.
      const claimed = await this.deps.redis.set(
        `nexa:rickpanel-usage:v1:${tenantId}:${panelId}`,
        'scheduled',
        'PX',
        interval,
        'NX',
      );
      if (claimed !== 'OK') continue;
      await this.sync(scope, panelId, panels.length);
      return;
    }
  }

  private async sync(scope: TenantContext, panelId: string, discovered: number): Promise<void> {
    const { clock, panels, scopeActivity, uow, usage } = this.deps;
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(CYCLE_LIMIT_MS)]);
    const view = await panels.find(scope, panelId);
    if (
      view === null ||
      view.panel.status !== 'ACTIVE' ||
      view.panel.providerType !== 'rickpanel' ||
      !(await scopeActivity.scopeIsActive(scope))
    )
      return;

    const chart = await this.deps.charts.chartEnabled(scope);
    const startedAt = clock.now().getTime();
    const revision = configurationFingerprint(view);
    let written = 0;
    try {
      const result = await this.deps
        .inventory(signal)
        .withReadSession(scope, panelId, async ({ target, http }) => {
          if (target.authenticationScope?.credentialRevision !== revision) return null;
          return walkRickpanelUsage(
            target,
            http,
            this.deps.pageSize,
            async () => {
              signal.throwIfAborted();
              const current = await panels.find(scope, panelId);
              if (
                current === null ||
                configurationFingerprint(current) !== revision ||
                !(await scopeActivity.scopeIsActive(scope))
              ) {
                throw new Error('Panel configuration changed during usage synchronization');
              }
              return clock.now();
            },
            async (page, observedAt) => {
              signal.throwIfAborted();
              written += await uow.run(scope, async (tx) => {
                if (!(await scopeActivity.scopeIsActive(scope, tx))) return 0;
                const now = clock.now();
                return usage.recordPage(
                  scope,
                  panelId,
                  view.panel.updatedAt,
                  page,
                  observedAt,
                  now,
                  chart,
                  tx,
                );
              });
            },
          );
        });
      this.deps.logger.info(
        {
          panelId,
          discovered,
          written,
          durationMs: clock.now().getTime() - startedAt,
          ...(result.ok
            ? { ...result.load, ...(result.value ?? { outcome: 'CONFIGURATION_CHANGED' }) }
            : { outcome: result.failure }),
        },
        'RickPanel background usage synchronization',
      );
    } catch {
      if (this.shutdown.signal.aborted) return;
      // Provider bodies, URLs and database error messages are never diagnostic fields.
      this.deps.logger.error(
        {
          panelId,
          discovered,
          written,
          durationMs: clock.now().getTime() - startedAt,
          outcome: signal.aborted ? 'CYCLE_TIMEOUT' : 'INTERRUPTED',
        },
        'RickPanel background usage synchronization interrupted',
      );
    }
  }
}
