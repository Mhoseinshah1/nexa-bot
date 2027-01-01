import {
  RECOVERY_KINDS,
  type Clock,
  type SalesChannel,
  type UnitOfWork,
  type CustomerNotificationKind,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import { RECOVERY_NOTIFICATIONS, recoveryKindOf, type GrowthRepository } from './ports.js';

/** Customers told per kind and pass; the rest wait for the next one. */
export const RECOVERY_SWEEP_LIMIT = 100;
export const RECOVERY_SWEEP_INTERVAL_MS = 5 * 60_000;
export const GROWTH_PURGE_INTERVAL_MS = 60 * 60_000;
const PURGE_LIMIT = 5_000;

/**
 * W10: finds the purchases worth a reminder and queues one message about each on the ordinary
 * customer notification lane.
 *
 * It sends nothing itself. The lane keeps its own rules: one message per kind and order for ever,
 * quiet hours, the owner's emergency pause, the per-minute ceiling, and never a second send after
 * an unclear one. Whether the message is still due is asked again before each attempt (`holds`),
 * by the same rule that found it.
 */
export class PurchaseRecoveryService {
  constructor(
    private readonly deps: {
      readonly repository: Pick<GrowthRepository, 'settings' | 'recoverable' | 'purge'>;
      readonly notifier: Pick<CustomerNotifier, 'notify'>;
      readonly scopeActivity: ScopeActivityReader;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly clock: Clock;
      readonly digitalAudience: (
        scope: TenantContext,
        tx: TransactionScope,
      ) => Promise<'PUBLIC' | readonly string[]>;
      readonly digitalOfferAvailable: (
        scope: TenantContext,
        channel: SalesChannel,
        variantId: string,
        customerId: string,
      ) => Promise<boolean>;
      readonly digitalAllowed?: (
        scope: TenantContext,
        customerId: string,
        tx?: TransactionScope,
      ) => Promise<boolean>;
    },
  ) {}

  async runOnce(scope: TenantContext): Promise<number> {
    // A negative read only postpones newly enabled work until the next pass.
    // The full query still rechecks the tenant, current rules and eligibility
    // inside the protected transaction. Digital channels are independent of VPN.
    const settings = await this.deps.repository.settings(scope);
    if (!settings.recoveryEnabled) return 0;
    let queued = 0;
    for (const kind of RECOVERY_KINDS) {
      if (
        !settings.rules.some(
          (rule) =>
            rule.kind === kind &&
            (rule.enabled || rule.digitalBot || rule.digitalMiniApp || rule.digitalWeb),
        )
      )
        continue;
      queued += await this.deps.uow.run(scope, async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 0;
        const now = this.deps.clock.now();
        const due = await this.deps.repository.recoverable(scope, kind, now, RECOVERY_SWEEP_LIMIT, {
          digitalAudience: await this.deps.digitalAudience(scope, tx),
          tx,
        });
        let told = 0;
        for (const { orderId, customerId, digital } of due) {
          if (digital && !(await this.deps.digitalAllowed?.(scope, customerId, tx))) continue;
          const type = RECOVERY_NOTIFICATIONS[kind];
          if (await this.deps.notifier.notify(scope, customerId, type, orderId, now, tx)) told += 1;
        }
        return told;
      });
    }
    return queued;
  }

  /** Whether a queued message may still be sent. False drops it; it is never queued again. */
  async holds(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    orderId: string,
    now: Date,
  ): Promise<boolean> {
    const recovery = recoveryKindOf(kind);
    if (recovery === null) return false;
    const [match] = await this.deps.repository.recoverable(scope, recovery, now, 1, { orderId });
    if (!match) return false;
    if (!match.digital) return true;
    if (recovery === 'SELECTION' || recovery === 'EXPIRED') {
      // Only a new purchase needs a current offer. Look up this one send,
      // never the entire sweep, under the customer's original shop and bot.
      const offer = match.offer;
      if (!offer || (scope.botInstanceId !== null && scope.botInstanceId !== offer.botInstanceId))
        return false;
      return this.deps.digitalOfferAvailable(
        { ...scope, botInstanceId: offer.botInstanceId },
        offer.channel,
        offer.variantId,
        match.customerId,
      );
    }
    return (await this.deps.digitalAllowed?.(scope, match.customerId)) === true;
  }

  purge(scope: TenantContext): Promise<number> {
    return this.deps.uow.run(scope, (tx) =>
      this.deps.repository.purge(scope, this.deps.clock.now(), PURGE_LIMIT, tx),
    );
  }
}
