import {
  ADDON_QUANTITY_STEP,
  type ActorContext,
  type BotInstanceId,
  type TenantContext,
} from '@nexa/contracts';
import type { CustomAddonStep } from '../../../modules/commerce/commercial/application/custom-addon-flow.service.js';
import type {
  CustomAddonKind,
  CustomAddonOffer,
} from '../../../modules/commerce/commercial/application/custom-addon-policy.js';
import type { CustomerCaptureRecord } from '../../../modules/commerce/customers/application/customer-capture-ports.js';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import { inlineLabel } from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { BotRuntime } from '../bot-runtime.js';
import {
  INPUT_CANCEL_CALLBACK_DATA,
  SERVICE_NAME_BOTH_CALLBACK_PREFIX,
  SERVICE_NAME_TIME_CALLBACK_PREFIX,
  SERVICE_NAME_TRAFFIC_CALLBACK_PREFIX,
} from './callbacks.js';
import { preinvoice } from './purchase-flow.js';
import { refusal } from './refusals.js';
import type { PendingReply } from './replies.js';
import { backToServiceButton, ownedService } from './service-card-flow.js';

const PREFIX: Readonly<Record<CustomAddonKind, string>> = {
  ADD_TRAFFIC: SERVICE_NAME_TRAFFIC_CALLBACK_PREFIX,
  ADD_TIME: SERVICE_NAME_TIME_CALLBACK_PREFIX,
  ADD_TRAFFIC_TIME: SERVICE_NAME_BOTH_CALLBACK_PREFIX,
};
const KIND_OF = {
  SERVICE_NAME_TRAFFIC: 'ADD_TRAFFIC',
  SERVICE_NAME_TIME: 'ADD_TIME',
  SERVICE_NAME_BOTH: 'ADD_TRAFFIC_TIME',
} as const satisfies Record<string, CustomAddonKind>;

export function customAddonKindOf(intent: string): CustomAddonKind | null {
  return intent in KIND_OF ? KIND_OF[intent as keyof typeof KIND_OF] : null;
}

/** Under the packages: an amount of one's own, and both at once where that is sold. */
export async function customAddonButtons(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  serviceId: string,
  kind: 'ADD_TRAFFIC' | 'ADD_TIME',
  own: CustomAddonOffer | null | undefined,
): Promise<readonly CustomerButton[]> {
  const buttons: CustomerButton[] = [];
  if (own != null) {
    buttons.push({ ...inlineLabel('service.addon_custom'), data: `${PREFIX[kind]}${serviceId}` });
  }
  const service = await ownedService(rt, scope, customer, serviceId);
  if (
    service !== null &&
    (await rt.deps.commercial.availableFor(scope, actor, service)).includes('ADD_TRAFFIC_TIME')
  ) {
    buttons.push({
      ...inlineLabel('service.addon_both'),
      data: `${PREFIX.ADD_TRAFFIC_TIME}${serviceId}`,
    });
  }
  return buttons;
}

/** The tap that asks for an amount. */
export async function beginCustomAddon(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  serviceId: string,
  kind: CustomAddonKind,
  input: { readonly idempotencyKey: string; readonly botInstanceId: BotInstanceId },
): Promise<PendingReply> {
  return answer(rt, scope, actor, customer, serviceId, async (flow) =>
    flow.begin(scope, actor, {
      idempotencyKey: `${input.idempotencyKey}:custom-addon`,
      botInstanceId: input.botInstanceId,
      customerId: customer.id,
      serviceId,
      kind,
    }),
  );
}

/** The amount, typed. */
export async function customAddonFigure(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  capture: CustomerCaptureRecord,
  text: string,
  input: { readonly botInstanceId: BotInstanceId },
): Promise<PendingReply> {
  const serviceId = capture.customerId === customer.id ? capture.subjectId : null;
  if (serviceId === null) return unavailable();
  return answer(rt, scope, actor, customer, serviceId, async (flow) =>
    flow.record(scope, actor, { capture, text, botInstanceId: input.botInstanceId }),
  );
}

async function answer(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  serviceId: string,
  step: (flow: NonNullable<BotRuntime['deps']['customAddons']>) => Promise<CustomAddonStep>,
): Promise<PendingReply> {
  const flow = rt.deps.customAddons;
  if (flow === undefined) return unavailable();
  try {
    const service = await ownedService(rt, scope, customer, serviceId);
    if (service === null) {
      return { key: 'bot.service.not_found', values: {}, buttons: [], orderId: null };
    }
    const result = await step(flow);
    if (result.outcome === 'UNAVAILABLE') return unavailable();
    if (result.outcome === 'DRAFTED') {
      // The same pre-invoice and payment buttons as a package: one payment path.
      return await preinvoice(rt, scope, actor, result.order, customer, service.providerUsername);
    }
    const { asks, choice, invalid, trafficBytes } = result;
    const key =
      asks === 'traffic'
        ? invalid
          ? 'bot.service.addon_invalid_traffic'
          : 'bot.service.addon_ask_traffic'
        : invalid
          ? 'bot.service.addon_invalid_time'
          : 'bot.service.addon_ask_time';
    return {
      key,
      values: {
        min: choice.min,
        max: choice.max,
        step: ADDON_QUANTITY_STEP,
        unitPrice: choice.unitPrice,
        ...(asks === 'time' && !invalid && trafficBytes !== null ? { trafficBytes } : {}),
      },
      buttons: [
        { ...backToServiceButton(serviceId), row: 0 },
        { ...inlineLabel('order.input_cancel'), data: INPUT_CANCEL_CALLBACK_DATA, row: 0 },
      ],
      orderId: null,
    };
  } catch (error) {
    return refusal(error);
  }
}

function unavailable(): PendingReply {
  return { key: 'bot.service.action_unavailable', values: {}, buttons: [], orderId: null };
}
