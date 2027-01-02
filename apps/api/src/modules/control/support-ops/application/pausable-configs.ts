import { SUPPORT_OPS_SETTING_KEYS, isSystemContext, type ScopeContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { DrizzleSupportAiConfigRepository } from '../../support-ai/infrastructure/drizzle-support-ai.repository.js';

type Configs = Pick<DrizzleSupportAiConfigRepository, 'get'>;

/**
 * The store-level pause. While it is on, every automatic path reads the stored configuration
 * as «assist only», so nothing is answered and nothing queued is sent, and the owner's own
 * mode is untouched. It can only ever lower a mode, never raise one.
 */
export function pausableSupportConfigs(
  configs: Configs,
  settings: Pick<SettingsResolver, 'valueOf'>,
): Configs {
  return {
    get: async (scope: ScopeContext, tx?: TransactionScope | unknown, lock?: boolean) => {
      const stored = await configs.get(scope, tx as TransactionScope, lock);
      if (stored.config.mode !== 'AUTO_REPLY_SAFE' || isSystemContext(scope)) return stored;
      const paused = await settings.valueOf<boolean>(
        scope,
        SUPPORT_OPS_SETTING_KEYS.automationPaused,
        tx as TransactionScope,
      );
      return paused
        ? { ...stored, config: { ...stored.config, mode: 'ASSIST_ONLY' as const } }
        : stored;
    },
  };
}
