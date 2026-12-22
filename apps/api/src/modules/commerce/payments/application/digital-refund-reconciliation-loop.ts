import {
  DIGITAL_REFUND_RECONCILIATION_JOB,
  systemJobActor,
  type CorrelationId,
  type TenantContext,
} from '@nexa/contracts';
import {
  guardedTick,
  type LoopGuardLogger,
} from '../../../../infrastructure/lifecycle/loop-guard.js';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import {
  forEachLoopTenant,
  TENANT_PASS_MANDATORY_BODIES,
  type LoopTenantScope,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';
import type { DigitalRefundAttemptExecution } from './digital-refund-attempt.js';

export { DIGITAL_REFUND_RECONCILIATION_JOB };
export const DIGITAL_REFUND_RECONCILIATION_INTERVAL_MS = 60_000;
export const DIGITAL_REFUND_RECONCILIATION_BATCH = 4;
const MAX_INQUIRY_MS = 15_000;

interface DueRefund {
  readonly refundId: string;
  readonly state: 'PLANNED' | 'IN_FLIGHT' | 'UNKNOWN';
}

/** A bounded read-only provider lane, independent of the public storefront switch. */
export class DigitalRefundReconciliationLoop {
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;
  private readonly progress: LoopProgress;

  constructor(
    private readonly service: Pick<DigitalRefundAttemptExecution, 'reconcileDue'>,
    private readonly options: {
      readonly scope: LoopTenantScope;
      readonly now: () => Date;
      readonly correlationId: () => CorrelationId;
      readonly findDue: (
        scope: TenantContext,
        at: Date,
        limit: number,
      ) => Promise<readonly DueRefund[]>;
      readonly logger: LoopGuardLogger;
    },
  ) {
    const interval = DIGITAL_REFUND_RECONCILIATION_INTERVAL_MS;
    const boundedPass =
      TENANT_PASS_MANDATORY_BODIES * DIGITAL_REFUND_RECONCILIATION_BATCH * MAX_INQUIRY_MS;
    this.progress = new LoopProgress(interval, Math.ceil(boundedPass / interval) + 3);
  }

  isFresh(now: number): boolean {
    return this.progress.isFresh(now);
  }

  start(): void {
    if (this.timer !== null) return;
    this.progress.begin(this.options.now().getTime());
    const guarded = guardedTick(
      DIGITAL_REFUND_RECONCILIATION_JOB,
      () => this.tick(),
      this.options.logger,
    );
    this.timer = setInterval(guarded, DIGITAL_REFUND_RECONCILIATION_INTERVAL_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    // The guarded tick records failures; shutdown must still finish after a failed pass.
    await this.active?.catch(() => undefined);
    this.progress.end();
  }

  async tick(): Promise<void> {
    if (this.active !== null) return;
    this.active = this.reconcileTenants();
    try {
      await this.active;
    } finally {
      this.active = null;
    }
  }

  private async reconcileTenants(): Promise<void> {
    await forEachLoopTenant(this.options.scope, async (scope) => {
      const due = await this.options.findDue(
        scope,
        this.options.now(),
        DIGITAL_REFUND_RECONCILIATION_BATCH,
      );
      for (const { refundId, state } of due) {
        if (state === 'PLANNED') continue;
        const actor = systemJobActor(
          DIGITAL_REFUND_RECONCILIATION_JOB,
          this.options.correlationId(),
        );
        await this.service.reconcileDue(scope, actor, refundId);
      }
    });
    this.progress.record(this.options.now().getTime());
  }
}
