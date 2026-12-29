import {
  gatewayCustomerFeeMinor,
  type CostFx,
  type CurrencyCode,
  type FxQuote,
  type FutureCostRules,
  type GatewayCostRates,
  type TenantContext,
} from '@nexa/contracts';
import type {
  DrizzleUnitOfWork,
  TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { FxService } from '../../fx/application/fx.service.js';
import {
  amountFor,
  convert,
  futureEstimate,
  measures,
  statusOf,
  trafficEstimateRate,
} from '../domain/cost.js';
import type { CostedOrder, CostLineRecord, CostRepository } from './ports.js';

export type OrderCostCapture = Pick<CostCaptureService, 'orderSettled'>;

/** The one stored rate there is: the tenant's USDT quote, unless it is off, absent or too old. */
export async function costQuote(
  fx: Pick<FxService, 'quoteFor'>,
  scope: TenantContext,
  now: Date,
  tx: TransactionScope,
): Promise<FxQuote | null> {
  const answer = await fx.quoteFor(scope, 'USDT', now, tx);
  return answer.kind === 'QUOTE' ? answer.quote : null;
}

/**
 * Copies the costs in force onto an order in the transaction that settles it.
 *
 * Both settlement paths call it — the VPN one in `PaymentService` and the digital one in
 * `DigitalStarsLifecycle` — and an order settles through exactly one of them, once; the snapshot's
 * key makes a second copy impossible anyway. A free trial enters separately, only when
 * provisioned. Neither imported orders nor service attachments are eligible.
 *
 * It never stands between a customer and what they paid for: it runs in a savepoint, and a failure
 * leaves the order without a snapshot, which reads as unknown.
 */
export class CostCaptureService {
  constructor(
    private readonly deps: {
      readonly repository: CostRepository;
      readonly fx: Pick<FxService, 'quoteFor'>;
      readonly uow: Pick<DrizzleUnitOfWork, 'runNested'>;
      readonly logger: { error(bindings: object, message: string): void };
      readonly futureRules: (
        scope: TenantContext,
        tx: TransactionScope,
      ) => Promise<FutureCostRules>;
      readonly feeRates?: (scope: TenantContext, tx: TransactionScope) => Promise<GatewayCostRates>;
      readonly giftCurrency?: (scope: TenantContext, tx: TransactionScope) => Promise<CurrencyCode>;
    },
  ) {}

  orderSettled(scope: TenantContext, orderId: string, now: Date, tx: TransactionScope) {
    return this.capture(scope, orderId, now, tx, 'SALE');
  }

  trialDelivered(scope: TenantContext, orderId: string, now: Date, tx: TransactionScope) {
    return this.capture(scope, orderId, now, tx, 'TRIAL');
  }

  private async capture(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
    kind: 'SALE' | 'TRIAL',
  ): Promise<void> {
    try {
      await this.deps.uow.runNested(scope, tx, async (nested) => {
        const order = await this.deps.repository.orderForCapture(scope, orderId, kind, nested);
        if (order === null) return;
        const rules =
          order.purpose === 'DIGITAL_PRODUCT' ? null : await this.deps.futureRules(scope, nested);
        if (kind === 'TRIAL' && !rules?.trial) return;
        const lines = await this.linesOf(scope, order, now, nested, rules);
        await this.deps.repository.insertSnapshot(
          scope,
          orderId,
          {
            status: statusOf(lines.filter((line) => line.component !== 'PAYMENT_FEE')) as
              'UNKNOWN' | 'PARTIAL' | 'RECORDED',
            capturedAt: now,
            lines,
          },
          nested,
        );
      });
    } catch (error) {
      this.deps.logger.error(
        { err: error, tenantId: scope.tenantId, orderId },
        'The cost of a settled order could not be recorded; it stays unknown',
      );
    }
  }

  async trafficGift(
    scope: TenantContext,
    gift: {
      orderId: string;
      operationId: string;
      productId: string | null;
      panelId: string;
      trafficBytes: bigint;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const currencyFor = this.deps.giftCurrency;
    if (currencyFor === undefined) return;
    try {
      await this.deps.uow.runNested(scope, tx, async (nested) => {
        if (!(await this.deps.repository.nativeGiftOrder(scope, gift.orderId, nested))) return;
        const currency = await currencyFor(scope, nested);
        const rules = (await this.deps.repository.rulesInForce(scope, gift, now, nested)).filter(
          (rule) => rule.basis === 'PER_GB',
        );
        const applied = rules.filter(
          (rule) =>
            rule.subject === 'PRODUCT' ||
            !rules.some(
              (other) => other.subject === 'PRODUCT' && other.component === rule.component,
            ),
        );
        const quote =
          applied.some((rule) => rule.currency === 'USDT') && currency !== 'USDT'
            ? await costQuote(this.deps.fx, scope, now, nested)
            : null;
        let total: bigint | null = applied.length === 0 ? null : 0n;
        if (applied.length === 0) {
          const settings = await this.deps.futureRules(scope, nested);
          const rate = trafficEstimateRate(settings);
          if (settings.gift && rate !== null) {
            const amount = amountFor('PER_GB', rate, {
              trafficBytes: gift.trafficBytes,
              days: null,
            });
            total = amount === null ? null : convert(amount, 'IRT', currency, null).amount;
          }
        }
        const fxByRule: Record<string, CostFx> = {};
        for (const rule of applied) {
          const amount =
            rule.amount === null
              ? null
              : amountFor(rule.basis, rule.amount, { trafficBytes: gift.trafficBytes, days: null });
          const converted =
            amount === null ? null : convert(amount, rule.currency, currency, quote);
          if (converted?.fx != null) fxByRule[rule.id] = converted.fx;
          total = total !== null && converted?.amount != null ? total + converted.amount : null;
        }
        await this.deps.repository.insertTrafficGift(
          scope,
          {
            operationId: gift.operationId,
            completedAt: now,
            trafficBytes: gift.trafficBytes,
            currency,
            amount: total,
            ruleIds: applied.map((rule) => rule.id),
            fxByRule,
          },
          nested,
        );
      });
    } catch (error) {
      this.deps.logger.error(
        { err: error, tenantId: scope.tenantId, operationId: gift.operationId },
        'A traffic gift cost could not be recorded',
      );
    }
  }

  private async linesOf(
    scope: TenantContext,
    order: CostedOrder,
    now: Date,
    tx: TransactionScope,
    settings: FutureCostRules | null,
  ): Promise<CostLineRecord[]> {
    let quote: FxQuote | null | undefined;
    const inOrderCurrency = async (amount: bigint | null, from: CurrencyCode) => {
      if (amount === null) return { converted: null, fx: null };
      if (from === 'USDT' && quote === undefined)
        quote = await costQuote(this.deps.fx, scope, now, tx);
      const { amount: converted, fx } = convert(amount, from, order.currency, quote ?? null);
      return { converted, fx };
    };
    const lines: CostLineRecord[] = [];
    for (const { quantity, unitCost } of order.digitalLines) {
      if (unitCost === null) continue;
      const amount = unitCost.amount * BigInt(quantity);
      lines.push({
        component: 'PROCUREMENT',
        source: 'DIGITAL_VARIANT',
        ruleId: null,
        basis: 'PER_UNIT',
        unitAmount: unitCost.amount,
        currency: unitCost.currency,
        amount,
        ...(await inOrderCurrency(amount, unitCost.currency)),
      });
    }
    const rules = (await this.deps.repository.rulesInForce(scope, order, now, tx)).filter(
      ({ basis }) =>
        order.purpose === 'TRIAL' ? basis === 'PER_GB' : measures(basis, order.purpose),
    );
    for (const rule of rules) {
      // The product's own statement stands in place of its panel's, withdrawn or not.
      const own = rules.some(
        (other) => other.component === rule.component && other.subject === 'PRODUCT',
      );
      if (rule.amount === null || (rule.subject === 'PANEL' && own)) continue;
      const amount = amountFor(rule.basis, rule.amount, order);
      lines.push({
        component: rule.component,
        source: 'RULE',
        ruleId: rule.id,
        basis: rule.basis,
        unitAmount: rule.amount,
        currency: rule.currency,
        amount,
        ...(await inOrderCurrency(amount, rule.currency)),
      });
    }
    // Even an explicit withdrawal takes precedence over a tenant-wide fallback.
    const estimate =
      rules.length === 0 && settings !== null ? futureEstimate(order.purpose, settings) : null;
    if (estimate !== null) {
      const amount = amountFor(estimate.basis, estimate.amount, order);
      const currency = estimate.basis === 'PER_ORDER' ? order.currency : 'IRT';
      lines.push({
        component: 'PROVIDER',
        source: 'TRAFFIC_SETTING',
        ruleId: null,
        basis: estimate.basis,
        unitAmount: estimate.amount,
        currency,
        amount,
        ...(await inOrderCurrency(amount, currency)),
      });
    }
    if (order.purpose === 'TRIAL') return lines;
    const rates = await this.deps.feeRates?.(scope, tx);
    if (rates !== undefined && Object.keys(rates).length > 0) {
      const payment = await this.deps.repository.feePayment(scope, order.id, tx);
      const rate = payment?.provider == null ? undefined : rates[payment.provider];
      if (payment !== null && rate !== undefined) {
        const amount = gatewayCustomerFeeMinor(
          rate.basis === 'INITIAL' ? payment.initial : payment.final,
          rate.basisPoints,
        );
        lines.push({
          component: 'PAYMENT_FEE',
          source: 'GATEWAY_SETTING',
          ruleId: null,
          basis: rate.basis === 'INITIAL' ? 'PERCENT_INITIAL' : 'PERCENT_FINAL',
          unitAmount: BigInt(rate.basisPoints),
          currency: payment.currency,
          amount,
          ...(await inOrderCurrency(amount, payment.currency)),
        });
      }
    }
    return lines;
  }
}
