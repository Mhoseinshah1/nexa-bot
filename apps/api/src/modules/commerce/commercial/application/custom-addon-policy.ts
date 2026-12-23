import {
  BYTES_PER_GB,
  COMBINED_ADDON_FLAG,
  COMMERCE_ERROR_CODES,
  MAX_MONEY_AMOUNT_MINOR,
  MAX_TRAFFIC_BYTES,
  PRICING_PRECEDENCE,
  addonQuantityAllowed,
  errors,
  money,
  policyMaxDays,
  policyMaxTrafficBytes,
  withAddonQuantityCap,
  zero,
  type AddonQuantityRule,
  type AddonRateKind,
  type Money,
  type PriceQuoteStep,
  type SalesCurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import type { FeatureFlagResolver } from '../../../control/features/application/feature-flags.service.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { PanelPolicyGate } from '../../../platform/panels/application/panel-policy.js';
import type {
  AddonRateRecord,
  AddonRateRepository,
} from '../../catalog/application/addon-rate.service.js';
import type { OrderTotalsRecord } from '../../orders/application/ports.js';
import type { ServiceRecord } from '../../provisioning/application/ports.js';

export type CustomAddonKind = 'ADD_TRAFFIC' | 'ADD_TIME' | 'ADD_TRAFFIC_TIME';

/** What the customer named: whole GB, whole days, or both. Never a price. */
export interface CustomAddonQuantity {
  readonly trafficGb?: number | undefined;
  readonly days?: number | undefined;
}

export interface CustomAddonChoice extends AddonQuantityRule {
  readonly rate: AddonRateRecord;
  readonly unitPrice: Money;
}
/** What may be chosen for one service now. Both only for `ADD_TRAFFIC_TIME`. */
export interface CustomAddonOffer {
  readonly traffic: CustomAddonChoice | null;
  readonly time: CustomAddonChoice | null;
}

export interface CustomAddonLine {
  readonly rate: AddonRateRecord;
  readonly quantity: number;
}
export interface CustomAddonPurchase {
  readonly traffic: CustomAddonLine | null;
  readonly time: CustomAddonLine | null;
  readonly trafficBytes: bigint;
  readonly durationDays: number;
  readonly title: string;
}

type Service = Pick<ServiceRecord, 'panelId' | 'productId' | 'trafficLimitBytes' | 'expiresAt'>;

export const ADDON_TRAFFIC_STEP_LABEL = 'Extra traffic: GB × price per GB';
export const ADDON_TIME_STEP_LABEL = 'Extra time: days × price per day';

/**
 * W01, W02: the one evaluator of what a customer may name for a service, asked by the button, the
 * typed answer, the quote and its confirmation.
 *
 * The rate comes off the owner's row, the bounds off that row, the panel's own cap and what the
 * service can still hold. Nothing here has a default: no active rate means nothing is offered.
 */
export class CustomAddonPolicy {
  constructor(
    private readonly deps: {
      readonly rates: Pick<AddonRateRepository, 'rateFor'>;
      readonly panelPolicy: PanelPolicyGate;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly features: Pick<FeatureFlagResolver, 'isEnabled'>;
    },
  ) {}

  async offer(
    scope: TenantContext,
    service: Service,
    kind: CustomAddonKind,
    tx?: unknown,
  ): Promise<CustomAddonOffer | null> {
    if (
      kind === 'ADD_TRAFFIC_TIME' &&
      !(await this.deps.features.isEnabled(scope, COMBINED_ADDON_FLAG))
    ) {
      return null;
    }
    const currency = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    const policy = await this.deps.panelPolicy.forPanel(scope, service.panelId, tx);
    const choice = async (rateKind: AddonRateKind, caps: readonly number[]) => {
      const rate = await this.deps.rates.rateFor(scope, rateKind, service, currency, tx);
      if (rate === null) return null;
      const rule = withAddonQuantityCap(rate, Math.min(...caps));
      return rule === null
        ? null
        : { min: rule.min, max: rule.max, step: rule.step, rate, unitPrice: priceOf(rate) };
    };
    const panelBytes = policyMaxTrafficBytes(policy);
    const traffic =
      kind === 'ADD_TIME' || service.trafficLimitBytes === 0n
        ? null
        : await choice('TRAFFIC', [
            Number((MAX_TRAFFIC_BYTES - service.trafficLimitBytes) / BYTES_PER_GB),
            ...(panelBytes === null ? [] : [Number(panelBytes / BYTES_PER_GB)]),
          ]);
    const panelDays = policyMaxDays(policy);
    const time =
      kind === 'ADD_TRAFFIC' || service.expiresAt === null
        ? null
        : await choice('TIME', [panelDays ?? Number.MAX_SAFE_INTEGER]);
    const complete =
      (kind === 'ADD_TIME' || traffic !== null) && (kind === 'ADD_TRAFFIC' || time !== null);
    return complete ? { traffic, time } : null;
  }

  /** The named amounts against the offer as it is now, or a refusal that says which is wrong. */
  async choose(
    scope: TenantContext,
    service: Service,
    kind: CustomAddonKind,
    quantity: CustomAddonQuantity,
    tx?: unknown,
  ): Promise<CustomAddonPurchase> {
    const wants = { traffic: kind !== 'ADD_TIME', time: kind !== 'ADD_TRAFFIC' };
    if (
      (quantity.trafficGb !== undefined) !== wants.traffic ||
      (quantity.days !== undefined) !== wants.time
    ) {
      throw invalid('That purchase needs exactly the amounts it is for.', 'AMOUNT_MISSING');
    }
    const offer = await this.offer(scope, service, kind, tx);
    if (offer === null) throw unavailable();
    const line = (choice: CustomAddonChoice | null, asked: number | undefined, field: string) => {
      if (choice === null || asked === undefined) return null;
      if (!addonQuantityAllowed(choice, asked)) {
        throw invalid('That amount is not one this service can be sold.', 'AMOUNT_INVALID', field);
      }
      return { rate: choice.rate, quantity: asked };
    };
    const traffic = line(offer.traffic, quantity.trafficGb, 'trafficGb');
    const time = line(offer.time, quantity.days, 'days');
    if (subtotalOf([traffic, time]) > MAX_MONEY_AMOUNT_MINOR) throw unavailable();
    return {
      traffic,
      time,
      trafficBytes: BigInt(traffic?.quantity ?? 0) * BYTES_PER_GB,
      durationDays: time?.quantity ?? 0,
      title: [traffic, time].flatMap((one) => (one === null ? [] : [one.rate.title])).join(' + '),
    };
  }

  /**
   * Confirmation: what was quoted must still be what this service is sold by. The quote itself is
   * honoured — a new price or bound does not reach it — but a rate withdrawn, replaced or switched
   * off since is no longer an offer to accept.
   */
  async assertStillOffered(
    scope: TenantContext,
    service: Service,
    action: {
      readonly kind: CustomAddonKind;
      readonly trafficRateId: string | null;
      readonly timeRateId: string | null;
      readonly purchasedTrafficBytes: bigint;
      readonly purchasedDurationDays: number;
    },
    tx?: unknown,
  ): Promise<void> {
    const offer = await this.offer(scope, service, action.kind, tx);
    const stands = (choice: CustomAddonChoice | null, rateId: string | null, bought: number) =>
      rateId === null || (choice?.rate.id === rateId && bought <= choice.max);
    if (
      offer === null ||
      !stands(
        offer.traffic,
        action.trafficRateId,
        Number(action.purchasedTrafficBytes / BYTES_PER_GB),
      ) ||
      !stands(offer.time, action.timeRateId, action.purchasedDurationDays)
    ) {
      throw unavailable();
    }
  }
}

function priceOf(rate: AddonRateRecord): Money {
  return money(rate.unitPrice, rate.currency);
}

function subtotalOf(lines: readonly (CustomAddonLine | null)[]): bigint {
  return lines.reduce(
    (sum, line) => sum + (line === null ? 0n : line.rate.unitPrice * BigInt(line.quantity)),
    0n,
  );
}

/** One step per rate, so the trace names each rule that fired and what it alone came to. */
export function quoteCustomAddon(
  { traffic, time }: Pick<CustomAddonPurchase, 'traffic' | 'time'>,
  quotedAt: Date,
): OrderTotalsRecord {
  const currency = (traffic ?? time)?.rate.currency;
  const precedence = PRICING_PRECEDENCE.find(({ step }) => step === 'CUSTOM_SERVICE_FORMULA');
  if (currency === undefined || precedence === undefined) {
    throw new Error('A custom add-on is priced from at least one rate and its precedence step.');
  }
  const trace: PriceQuoteStep[] = [];
  let running = 0n;
  for (const [line, ruleLabel] of [
    [traffic, ADDON_TRAFFIC_STEP_LABEL],
    [time, ADDON_TIME_STEP_LABEL],
  ] as const) {
    if (line === null) continue;
    const before = running;
    running += line.rate.unitPrice * BigInt(line.quantity);
    trace.push({
      step: 'CUSTOM_SERVICE_FORMULA',
      effect: precedence.effect,
      ruleId: line.rate.id,
      ruleLabel,
      amountBefore: money(before, currency),
      amountAfter: money(running, currency),
    });
  }
  const total = money(running, currency);
  return {
    subtotal: total,
    discount: zero(currency),
    total,
    currency,
    quote: {
      productId: null,
      quotedAt: quotedAt.toISOString(),
      currency,
      finalAmount: total,
      trace,
    },
  };
}

function unavailable() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE,
    'That amount cannot be added to this service right now.',
  );
}

function invalid(message: string, reason: string, field?: string) {
  return errors.validation(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, message, {
    reason,
    ...(field === undefined ? {} : { field }),
  });
}
