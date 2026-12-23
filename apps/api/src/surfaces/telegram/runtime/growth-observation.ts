import type { ObservedFunnelStage, TenantContext } from '@nexa/contracts';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type { BotRuntime } from '../bot-runtime.js';
import type { BotCommand, BotIntent } from './intents.js';
import { startPayloadOf } from './intent-of.js';

/** The taps that show what is sold, and the one that chooses a plan (it makes the draft). */
const STAGES: Partial<Record<BotIntent, ObservedFunnelStage>> = {
  CATALOG: 'PRODUCT_VIEW',
  CATALOG_PAGE: 'PRODUCT_VIEW',
  CATEGORY: 'PRODUCT_VIEW',
  SERVER_LIST: 'PRODUCT_VIEW',
  SERVER_CATEGORIES: 'PRODUCT_VIEW',
  SERVER_CATEGORY: 'PRODUCT_VIEW',
  ORDER: 'PLAN_SELECTED',
};

/** W09, W11: noted beside the turn. It answers nothing and cannot fail it. */
export async function observeGrowth(
  rt: BotRuntime,
  scope: TenantContext,
  customer: CustomerRecord,
  command: BotCommand,
  input: {
    readonly botInstanceId: string;
    readonly idempotencyKey: string;
    readonly update: unknown;
  },
): Promise<void> {
  if (command.intent === 'START') {
    await rt.deps.growth?.entered(scope, {
      customerId: customer.id,
      botInstanceId: input.botInstanceId,
      surface: 'TELEGRAM',
      eventKey: input.idempotencyKey,
      startPayload: startPayloadOf(input.update),
    });
    return;
  }
  const stage = STAGES[command.intent];
  if (stage !== undefined) await rt.deps.growth?.reached(scope, customer.id, stage, 'TELEGRAM');
}
