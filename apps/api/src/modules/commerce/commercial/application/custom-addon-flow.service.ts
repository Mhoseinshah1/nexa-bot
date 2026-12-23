import {
  BYTES_PER_GB,
  CUSTOM_SERVICE_VOLUME_UNITS_PER_GB,
  addonQuantityAllowed,
  parseAddonQuantity,
  type ActorContext,
  type BotInstanceId,
  type CustomerCapturePurpose,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { CustomerCaptureRecord } from '../../customers/application/customer-capture-ports.js';
import type { CustomerCaptureService } from '../../customers/application/customer-capture.service.js';
import type { OrderRecord } from '../../orders/application/ports.js';
import type { CommercialActionService } from './commercial-action.service.js';
import type { CustomAddonChoice, CustomAddonKind } from './custom-addon-policy.js';

/** What a window asks for, and which purchase it is a step of. */
const WINDOWS = {
  SERVICE_ADDON_TRAFFIC: { kind: 'ADD_TRAFFIC', asks: 'traffic' },
  SERVICE_ADDON_TIME: { kind: 'ADD_TIME', asks: 'time' },
  SERVICE_ADDON_BOTH_TRAFFIC: { kind: 'ADD_TRAFFIC_TIME', asks: 'traffic' },
  SERVICE_ADDON_BOTH_TIME: { kind: 'ADD_TRAFFIC_TIME', asks: 'time' },
} as const satisfies Partial<
  Record<CustomerCapturePurpose, { kind: CustomAddonKind; asks: 'traffic' | 'time' }>
>;
export type CustomAddonWindow = keyof typeof WINDOWS;
const FIRST: Readonly<Record<CustomAddonKind, CustomAddonWindow>> = {
  ADD_TRAFFIC: 'SERVICE_ADDON_TRAFFIC',
  ADD_TIME: 'SERVICE_ADDON_TIME',
  ADD_TRAFFIC_TIME: 'SERVICE_ADDON_BOTH_TRAFFIC',
};

export function isCustomAddonWindow(purpose: string): purpose is CustomAddonWindow {
  return purpose in WINDOWS;
}

export type CustomAddonStep =
  | {
      readonly outcome: 'ASK';
      readonly asks: 'traffic' | 'time';
      readonly choice: CustomAddonChoice;
      /** Set when the figure just typed was not one that may be chosen. */
      readonly invalid: boolean;
      /** The traffic the first step of a combined purchase read. */
      readonly trafficBytes: bigint | null;
    }
  | { readonly outcome: 'DRAFTED'; readonly order: OrderRecord }
  | { readonly outcome: 'UNAVAILABLE' };

/**
 * W01, W02: the amount a customer types for one service.
 *
 * Each window is bound to the shop, the bot, the customer and the service, is read once, and is
 * past answering after ten minutes. The offer is asked again at every step, and the draft decides
 * everything once more in its own transaction. Every idempotency key comes from the window that
 * read the figure, so a redelivered message gets the same next question or the same draft.
 */
export class CustomAddonFlowService {
  constructor(
    private readonly deps: {
      readonly commercial: Pick<CommercialActionService, 'offer' | 'draft'>;
      readonly captures: Pick<CustomerCaptureService, 'open'>;
    },
  ) {}

  begin(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly botInstanceId: BotInstanceId;
      readonly customerId: UserId;
      readonly serviceId: string;
      readonly kind: CustomAddonKind;
    },
  ): Promise<CustomAddonStep> {
    return this.ask(scope, actor, { ...input, window: FIRST[input.kind], trafficGb: null });
  }

  /** The text one of the four windows just read. */
  async record(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly capture: CustomerCaptureRecord;
      readonly text: string;
      readonly botInstanceId: BotInstanceId;
    },
  ): Promise<CustomAddonStep> {
    const { capture, text, botInstanceId } = input;
    if (!isCustomAddonWindow(capture.purpose) || capture.subjectId === null) {
      return { outcome: 'UNAVAILABLE' };
    }
    const { kind, asks } = WINDOWS[capture.purpose];
    const { customerId, subjectId: serviceId } = capture;
    const trafficGb =
      capture.customVolumeUnits === null
        ? null
        : Number(capture.customVolumeUnits / CUSTOM_SERVICE_VOLUME_UNITS_PER_GB);
    const next = { botInstanceId, customerId, serviceId, kind };
    const choice = await this.choiceFor(scope, actor, next, asks);
    if (choice === null) return { outcome: 'UNAVAILABLE' };
    const quantity = parseAddonQuantity(text);
    if (quantity === null || !addonQuantityAllowed(choice, quantity)) {
      return this.ask(scope, actor, {
        ...next,
        idempotencyKey: `custom-addon-again:${capture.id}`,
        window: capture.purpose,
        trafficGb,
        invalid: true,
      });
    }
    if (capture.purpose === 'SERVICE_ADDON_BOTH_TRAFFIC') {
      return this.ask(scope, actor, {
        ...next,
        idempotencyKey: `custom-addon-time:${capture.id}`,
        window: 'SERVICE_ADDON_BOTH_TIME',
        trafficGb: quantity,
      });
    }
    const custom =
      asks === 'traffic'
        ? { trafficGb: quantity }
        : { days: quantity, ...(trafficGb === null ? {} : { trafficGb }) };
    const { order } = await this.deps.commercial.draft(scope, actor, customerId, {
      serviceId,
      kind,
      custom,
      idempotencyKey: `custom-addon-draft:${capture.id}`,
    });
    return { outcome: 'DRAFTED', order };
  }

  private async choiceFor(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly customerId: UserId;
      readonly serviceId: string;
      readonly kind: CustomAddonKind;
    },
    asks: 'traffic' | 'time',
  ): Promise<CustomAddonChoice | null> {
    const offer = await this.deps.commercial.offer(
      scope,
      actor,
      input.customerId,
      input.serviceId,
      input.kind,
    );
    return offer.custom?.[asks] ?? null;
  }

  private async ask(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly idempotencyKey: string;
      readonly botInstanceId: BotInstanceId;
      readonly customerId: UserId;
      readonly serviceId: string;
      readonly kind: CustomAddonKind;
      readonly window: CustomAddonWindow;
      readonly trafficGb: number | null;
      readonly invalid?: true;
    },
  ): Promise<CustomAddonStep> {
    const { asks } = WINDOWS[input.window];
    const choice = await this.choiceFor(scope, actor, input, asks);
    if (choice === null) return { outcome: 'UNAVAILABLE' };
    await this.deps.captures.open(scope, actor, {
      idempotencyKey: input.idempotencyKey,
      botInstanceId: input.botInstanceId,
      customerId: input.customerId,
      purpose: input.window,
      subjectId: input.serviceId,
      ...(input.trafficGb === null
        ? {}
        : { customVolumeUnits: BigInt(input.trafficGb) * CUSTOM_SERVICE_VOLUME_UNITS_PER_GB }),
    });
    return {
      outcome: 'ASK',
      asks,
      choice,
      invalid: input.invalid === true,
      trafficBytes: input.trafficGb === null ? null : BigInt(input.trafficGb) * BYTES_PER_GB,
    };
  }
}
