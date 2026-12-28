import {
  gatewayCustomerFeeMinor,
  type CostFx,
  type CurrencyCode,
  type FxQuote,
  type GatewayCostRates,
  type TenantContext,
} from '@nexa/contracts';
import type {
  DrizzleUnitOfWork,
  TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { FxService } from '../../fx/application/fx.service.js';
import { amountFor, convert, measures, statusOf } from '../domain/cost.js';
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
 * key makes a second copy impossible anyway. A trial, a prize, a top-up, an adopted or an attached
 * service never reaches either call, so none of them is ever given a cost of sale.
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
      readonly feeRates?: (scope: TenantContext, tx: TransactionScope) => Promise<GatewayCostRates>;
      readonly giftCurrency?: (scope: TenantContext, tx: TransactionScope) => Promise<CurrencyCode>;
    },
  ) {}

  async orderSettled(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    try {
      await this.deps.uow.runNested(scope, tx, async (nested) => {
        const order = await this.deps.repository.soldOrder(scope, orderId, nested);
        if (order === null) return;
        const lines = await this.linesOf(scope, order, now, nested);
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
    gift: { operationId: string; productId: string | null; panelId: string; trafficBytes: bigint },
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const currencyFor = this.deps.giftCurrency;
    if (currencyFor === undefined) return;
    try {
      await this.deps.uow.runNested(scope, tx, async (nested) => {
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
      ({ basis }) => measures(basis, order.purpose),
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
