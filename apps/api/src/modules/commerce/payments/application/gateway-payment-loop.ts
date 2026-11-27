import type { TetraPayService } from './tetrapay.service.js';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import type { GatewayPaymentService } from './gateway-payment.service.js';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import {
  TENANT_PASS_MANDATORY_BODIES,
  forEachLoopTenant,
  type LoopTenantScope,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';

/**
 * How often the gateway lane runs (WP11A §5.7).
 *
 * Three seconds, because the customer is waiting for the first answer: they chose the
 * gateway and were told the invoice is being prepared. A pass that finds nothing is two
 * indexed lookups against partial indexes built for exactly these queries; a pass that
 * finds work is bounded by its batch sizes and by the tenant's per-minute call budget,
 * which is what actually protects the provider.
 */
export const GATEWAY_PAYMENT_INTERVAL_MS = 3_000;

/**
 * How many intervals of silence the lane's readiness tolerates: the longest a pass that
 * is still making bounded progress may take, in intervals, plus the usual three.
 *
 * NOT the interval alone. A pass makes its provider calls one after another — up to a
 * create batch and an inquiry batch of them, each allowed its full timeout — so an
 * ordinary slow provider can hold one pass far past three intervals. Freshness measured
 * from the interval would call that lane stalled, stop the worker's heartbeat and fail a
 * rollout; measured from the pass bound, it still catches a pass that never returns.
 */
export function gatewayLoopSlackIntervals(intervalMs: number, passBoundMs: number): number {
  // Phase 6A PR-6: `passBoundMs` is ONE tenant's bound, and a pass may run the owner's and
  // one other bot's whole bodies (`TENANT_PASS_MANDATORY_BODIES`) before its budget stops it.
  return Math.ceil((TENANT_PASS_MANDATORY_BODIES * passBoundMs) / intervalMs) + 3;
}

/**
 * The timer that drives the external-gateway lane, and the readiness it earns.
 *
 * Its OWN FILE for the reason `PaymentExpiryLoop` gives (`worker-health-coverage.test.ts`
 * marks every class in a file containing `isFresh` as freshness-bearing). It runs in the
 * WORKER: the calls it makes are to a payment provider, outside every transaction, and
 * never while a customer's Telegram request waits.
 *
 * Progress is recorded when a pass COMPLETES, including one that did nothing; a pass
 * that threw records nothing, and neither does one that returned with a lane that threw
 * (`laneFailures`), so a lane whose every pass fails goes stale and the worker's
 * readiness says so. Per tenant since Phase 6A PR-6: the owner's bot's lane failing, or
 * every bot's, is what holds progress back (`TenantFanOut`).
 */
export class GatewayPaymentLoop {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly progress: LoopProgress;

  constructor(
    private readonly lane: GatewayPaymentService,
    private readonly options: {
      /** Phase 6A PR-6: every active tenant's pass (`TenantFanOut`), or one fixed scope. */
      readonly scope: LoopTenantScope;
      readonly intervalMs: number;
      readonly sandbox?: Pick<TetraPayService, 'runOnce'>;
      /**
       * The longest one bounded pass may take: its calls times their timeout. With a
       * `TenantFanOut` pass it is ONE tenant's bound: the fan-out stops starting tenants
       * after its budget (one interval) but always serves the owner's and one other bot, so a
       * pass is at most two of this bound (or budget + one), inside
       * the `gatewayLoopSlackIntervals` tolerance (two bounds + three intervals).
       */
      readonly passBoundMs: number;
      readonly now: () => number;
      readonly logger: {
        info: (context: Record<string, unknown>, message: string) => void;
        error: (context: Record<string, unknown>, message: string) => void;
      };
    },
  ) {
    this.progress = new LoopProgress(
      options.intervalMs,
      gatewayLoopSlackIntervals(options.intervalMs, options.passBoundMs),
    );
  }

  isFresh(nowMs: number): boolean {
    return this.progress.isFresh(nowMs);
  }

  start(): void {
    if (this.timer !== null) return;
    this.progress.begin(this.options.now());
    this.timer = setInterval(
      guardedTick('gateway-payments', () => this.tick(), this.options.logger),
      this.options.intervalMs,
    );
    this.timer.unref?.();
  }

  /** Stops the timer and waits for a pass in flight, so its records are not cut off. */
  async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.running) await new Promise((resolve) => setTimeout(resolve, 10));
    this.progress.end();
  }

  /** One pass. Re-entrancy is refused rather than queued. Public so a test can drive it. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Once per tenant (Phase 6A PR-6); no tenant yet is a healthy pass that did nothing.
      await forEachLoopTenant(this.options.scope, async (scope) => {
        const report = await this.lane.runOnce(scope);
        try {
          await this.options.sandbox?.runOnce(scope);
        } catch (error: unknown) {
          this.options.logger.error(
            { tenantId: scope.tenantId, error: error instanceof Error ? error.name : 'unknown' },
            'TetraPay Sandbox reconciliation failed',
          );
        }
        if (
          report.created + report.createFailed + report.createUnknown + report.inquired > 0 ||
          report.budgetExhausted ||
          // FIX10 BUG-1: a pass that isolated a failing row says so, with the count.
          report.rowFailures > 0 ||
          report.laneFailures > 0 ||
          // FIX10 R1: rows given back for want of lease, or taken over by another replica.
          report.leaseReleased + report.leaseLost > 0
        ) {
          this.options.logger.info({ tenantId: scope.tenantId, ...report }, 'gateway payment pass');
        }
        /*
         * FIX10 (Codex #268 A): a pass in which a LANE threw is not progress, even though it
         * returned. The other lanes ran — the sweeps above all — but the failed lane did
         * nothing, and a lane that throws on every pass (its claim, say) must go stale like a
         * pass that throws, or readiness stays fresh over a queue nobody is working. A row's
         * failure is different: it was isolated and backed off, and the lane around it did
         * its work, so that pass still counts.
         *
         * Phase 6A PR-6: so a lane failure is this TENANT's failure. Thrown, it is judged by
         * the fan-out's rule — the owner's bot, or every bot, failing records no progress;
         * one hosted bot's broken lane is logged and the others' passes still count.
         */
        if (report.laneFailures > 0) {
          // A plain Error, not a class: a class here would be read as freshness-bearing.
          const failed = new Error(`${report.laneFailures} gateway lane(s) failed this pass`);
          failed.name = 'GatewayLaneFailed';
          throw failed;
        }
      });
      this.progress.record(this.options.now());
    } catch (error: unknown) {
      this.options.logger.error(
        { error: error instanceof Error ? error.name : 'unknown' },
        'gateway payment pass failed',
      );
    } finally {
      this.running = false;
    }
  }
}
