import type { TenantContext } from '@nexa/contracts';
import { guardedTick } from '../../../../infrastructure/lifecycle/loop-guard.js';
import { LoopProgress } from '../../../../infrastructure/lifecycle/loop-progress.js';
import {
  forEachLoopTenant,
  type LoopTenantScope,
} from '../../../../infrastructure/lifecycle/tenant-pass.js';

export const SUPPORT_OUTCOMES_INTERVAL_MS = 60_000;

export class SupportSessionOutcomeLoop {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly progress = new LoopProgress(SUPPORT_OUTCOMES_INTERVAL_MS);

  constructor(
    private readonly deps: {
      readonly scope: LoopTenantScope;
      readonly now: () => number;
      readonly refresh: (scope: TenantContext) => Promise<void>;
      readonly logger: Parameters<typeof guardedTick>[2];
    },
  ) {}

  isFresh(now: number): boolean {
    return this.progress.isFresh(now);
  }

  start(): void {
    if (this.timer !== null) return;
    this.progress.begin(this.deps.now());
    this.timer = setInterval(
      guardedTick('support-session-outcomes', () => this.tick(), this.deps.logger),
      SUPPORT_OUTCOMES_INTERVAL_MS,
    );
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
    this.progress.end();
  }

  async tick(): Promise<void> {
    if (this.running !== null) return;
    const pass = forEachLoopTenant(this.deps.scope, this.deps.refresh).then(() => {
      this.progress.record(this.deps.now());
    });
    this.running = pass;
    try {
      await pass;
    } finally {
      this.running = null;
    }
  }
}
