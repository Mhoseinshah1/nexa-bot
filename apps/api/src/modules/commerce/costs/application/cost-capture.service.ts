import type { CurrencyCode, FxQuote, TenantContext } from '@nexa/contracts';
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
          { status: statusOf(lines) as 'UNKNOWN' | 'PARTIAL' | 'RECORDED', capturedAt: now, lines },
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
    return lines;
  }
}
