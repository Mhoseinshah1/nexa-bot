import type {
  Clock,
  Logger,
  ProviderUsage,
  TenantContext,
  TenantId,
  UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import {
  forEachLoopTenant,
  type LoopTenantScope,
  type TenantPassReport,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';
import type { LegacyInventoryLoad } from '../../../platform/legacy-importer/application/ports.js';
import { configurationFingerprint } from '../../../platform/panels/application/probe-core.js';
import type { PanelRepository } from '../../../platform/panels/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { UsageSnapshotService } from './usage-snapshots.js';

const TICK_MS = 10_000;
const CYCLE_LIMIT_MS = 30 * 60_000;
// A provider page is larger than a write transaction to limit row locks on busy panels.
export const RICKPANEL_USAGE_WRITE_BATCH_SIZE = 250;

export interface RickpanelUsageObservation {
  readonly providerUsername: string;
  readonly usage: ProviderUsage;
  readonly state: string;
}

export interface RickpanelUsageRepository {
  nextPanels(
    scope: TenantContext,
    after: string | null,
    staleBefore: Date,
    tx: TransactionScope,
  ): Promise<string[]>;
  recordPage(
    scope: TenantContext,
    panelId: string,
    revisionAt: Date,
    page: readonly RickpanelUsageObservation[],
    observedAt: Date,
    recordedAt: Date,
    history: boolean,
    tx: TransactionScope,
  ): Promise<number>;
}

export interface RickpanelUsageInventory {
  scan(
    scope: TenantContext,
    panelId: string,
    options: {
      readonly signal: AbortSignal;
      readonly credentialRevision: string;
      readonly beforePage: () => Promise<Date>;
      readonly record: (
        page: readonly RickpanelUsageObservation[],
        observedAt: Date,
      ) => Promise<void>;
    },
  ): Promise<
    | { readonly ok: false; readonly failure: 'NOT_A_RICKPANEL' | 'CREDENTIALS_MISSING' }
    | {
        readonly ok: true;
        readonly load: LegacyInventoryLoad;
        readonly value: {
          readonly outcome: 'COMPLETE' | 'LOGIN_FAILED' | 'PARTIAL' | 'RATE_LIMITED' | 'PAGE_LIMIT';
          readonly pages: number;
          readonly received: number;
          readonly rejected: number;
          readonly expectedCount: number | null;
          readonly status: number | null;
        } | null;
      }
  >;
}

interface RickpanelUsageDeps {
  readonly scope: LoopTenantScope;
  readonly clock: Clock;
  readonly claimCadence: (
    scope: TenantContext,
    panelId: string,
    intervalMs: number,
  ) => Promise<boolean>;
  readonly startCycle: (
    tenantId: TenantId,
    maxDurationMs: number,
  ) => (result: { readonly written: number; readonly complete: boolean }) => Promise<void>;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly scopeActivity: ScopeActivityReader;
  readonly panels: Pick<PanelRepository, 'find'>;
  readonly usage: RickpanelUsageRepository;
  readonly charts: Pick<UsageSnapshotService, 'chartEnabled'>;
  readonly inventory: RickpanelUsageInventory;
  readonly intervalMinutes: (scope: TenantContext) => Promise<number>;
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
      if (!(await this.deps.claimCadence(scope, panelId, interval))) continue;
      await this.sync(scope, panelId, panels.length);
      return;
    }
  }

  private async sync(scope: TenantContext, panelId: string, discovered: number): Promise<void> {
    const { clock, panels, scopeActivity, uow, usage } = this.deps;
    if (scope.tenantId === null) return;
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
    const finishCycle = this.deps.startCycle(scope.tenantId, CYCLE_LIMIT_MS);
    let written = 0;
    let complete = false;
    try {
      const result = await this.deps.inventory.scan(scope, panelId, {
        signal,
        credentialRevision: revision,
        beforePage: async () => {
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
        record: async (page, observedAt) => {
          for (let offset = 0; offset < page.length; offset += RICKPANEL_USAGE_WRITE_BATCH_SIZE) {
            signal.throwIfAborted();
            const batch = page.slice(offset, offset + RICKPANEL_USAGE_WRITE_BATCH_SIZE);
            written += await uow.run(scope, async (tx) => {
              if (!(await scopeActivity.scopeIsActive(scope, tx))) return 0;
              return usage.recordPage(
                scope,
                panelId,
                view.panel.updatedAt,
                batch,
                observedAt,
                clock.now(),
                chart,
                tx,
              );
            });
          }
        },
      });
      complete = result.ok && result.value?.outcome === 'COMPLETE';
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
    } finally {
      await finishCycle({ written, complete });
    }
  }
}
