import type { ScopeContext, TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingChangeGuard } from '../../../control/settings/application/settings.service.js';
import { SALES_CURRENCY_KEY } from '../../payments/application/sales-currency-change.guard.js';
import type { WheelStore } from './ports.js';

/** Match the config lock order of publication, activation and live draws. */
export class LuckyWheelCurrencyGuard implements SettingChangeGuard {
  readonly key = SALES_CURRENCY_KEY;

  constructor(
    private readonly store: Pick<WheelStore, 'initializeConfig' | 'config' | 'hasWalletDueOutside'>,
  ) {}

  async refuseChange(
    scope: ScopeContext,
    change: { readonly from: unknown; readonly to: unknown },
    tx: TransactionScope,
  ): Promise<string | null> {
    if (typeof change.to !== 'string' || change.from === change.to) return null;
    const tenant = scope as TenantContext;
    // The row must exist even when the first publication races the first currency change.
    await this.store.initializeConfig(tenant, tx);
    const config = await this.store.config(tenant, tx, 'update');
    if (config?.enabled && config.budget !== null && config.budget.currency !== change.to) {
      return 'Stop the wheel or remove its budget before changing the store currency.';
    }
    if (
      config?.enabled &&
      config.published.some((prize) => prize.kind === 'WALLET' && prize.currency !== change.to)
    ) {
      return 'Stop the wheel or replace its published wallet prizes before changing the store currency.';
    }
    if (await this.store.hasWalletDueOutside(tenant, change.to, tx)) {
      return 'Deliver the outstanding wheel wallet prizes before changing the store currency.';
    }
    return null;
  }
}
