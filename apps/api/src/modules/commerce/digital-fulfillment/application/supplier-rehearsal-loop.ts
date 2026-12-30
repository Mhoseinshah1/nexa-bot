import type { Clock, CorrelationId } from '@nexa/contracts';
import {
  guardedTick,
  type LoopGuardLogger,
} from '../../../../infrastructure/lifecycle/loop-guard.js';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import {
  forEachLoopTenant,
  type LoopTenantScope,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';
import { SUPPLIER_JOB, type SupplierRehearsalService } from './supplier-rehearsal.service.js';

export const REHEARSAL_INTERVAL_MS = 60_000;
export class SupplierRehearsalLoop {
  private readonly progress = new LoopProgress(REHEARSAL_INTERVAL_MS);
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;
  constructor(
    private readonly service: Pick<SupplierRehearsalService, 'tick'>,
    private readonly options: {
      scope: LoopTenantScope;
      clock: Clock;
      correlationId: () => CorrelationId;
      logger: LoopGuardLogger;
    },
  ) {}
  isFresh(at: number) {
    return this.progress.isFresh(at);
  }
  start() {
    if (this.timer) return;
    this.progress.begin(this.options.clock.now().getTime());
    this.timer = setInterval(
      guardedTick(SUPPLIER_JOB, () => this.tick(), this.options.logger),
      REHEARSAL_INTERVAL_MS,
    );
    this.timer.unref();
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.active?.catch(() => undefined);
    this.progress.end();
  }
  async tick() {
    if (this.active) return;
    const { scope, clock, correlationId } = this.options;
    this.active = forEachLoopTenant(scope, async (tenant) => {
      for (let i = 0; i < 4; i++) {
        if (!(await this.service.tick(tenant, correlationId()))) break;
      }
    }).then(() => this.progress.record(clock.now().getTime()));
    try {
      await this.active;
    } finally {
      this.active = null;
    }
  }
}
