import {
  COMMERCE_ERROR_CODES,
  MAX_ORDER_QUANTITY,
  ORDER_MACHINE,
  isNexaError,
  money,
  nextState,
  productIdSchema,
  uuidV7Schema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type LuckyWheelPlanSnapshot,
  type LuckyWheelPrize,
  type OrderId,
  type PanelId,
  type ProductId,
  type SalesCurrencyCode,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type {
  DrizzleUnitOfWork,
  TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { readWalletCurrency } from '../../../control/settings/application/signup-gift-terms.guard.js';
import type { ProductRepository } from '../../catalog/application/ports.js';
import { quoteWheelPrize } from '../../orders/application/order-pricing.js';
import type { OrderRecord, OrderRepository } from '../../orders/application/ports.js';
import { isFreeWheelPrize } from '../../orders/application/undeliverable-order-refunder.js';
import type {
  OperationRecord,
  OperationRepository,
  PanelOperabilityReader,
  ServiceRecord,
  ServiceRepository,
} from '../../provisioning/application/ports.js';
import {
  OPERATION_LEGAL_FROM,
  RECONCILE_ROUNDS,
} from '../../provisioning/application/provision-executor.js';
import {
  operationHasEnded,
  type ProvisioningService,
} from '../../provisioning/application/provisioning.service.js';
import type { OrderUsernameLane } from '../../provisioning/application/username-lane.js';
import { addonDeliveryProblem } from '../../provisioning/domain/service-addons.js';
import type { WalletRepository } from '../../wallet/application/ports.js';
import type {
  LiveWheelAward,
  WheelDeliveryPhase,
  WheelFulfillment,
  WheelServiceOption,
} from './ports.js';

type ServiceComponent = 'ADD_TRAFFIC' | 'ADD_TIME';
type ServicePrize = Extract<LuckyWheelPrize, { kind: 'VOLUME' | 'TIME' | 'VOLUME_TIME' }>;

type FulfillmentStatus = 'DELIVERED' | 'DELIVERING' | 'NEEDS_ATTENTION' | 'AWAITING_SERVICE';

interface AwardDelivery {
  readonly awardId: string;
  readonly customerId: UserId;
  readonly prize: LuckyWheelPrize;
  readonly planSnapshot: LuckyWheelPlanSnapshot | null;
  readonly serviceId: string | null;
  /** Planned operation row IDs in delivery sequence. Saved under the same award lock. */
  readonly operationIds: readonly string[];
  readonly replaceRefused?: true;
}

interface DeliveryProgress {
  readonly status: FulfillmentStatus;
  readonly operationIds: readonly string[];
  readonly reason: string | null;
}

export interface LuckyWheelFulfillmentDeps {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly settings: SettingsResolver;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly audit: AuditWriter;
  readonly uow: Pick<DrizzleUnitOfWork, 'runNested'>;
  readonly wallet: Pick<WalletRepository, 'lockCustomer' | 'append'>;
  readonly products: Pick<ProductRepository, 'findById'>;
  readonly orders: Pick<OrderRepository, 'create' | 'findById' | 'transition'>;
  readonly usernames: Pick<OrderUsernameLane, 'modesFor' | 'require'>;
  readonly services: Pick<
    ServiceRepository,
    'findById' | 'findByOrderId' | 'pageForCustomer' | 'lockLifecycle' | 'hasActiveRefundRequest'
  >;
  readonly operations: Pick<
    OperationRepository,
    'findById' | 'findOpenCommercial' | 'terminationUndecided' | 'listRecentForService'
  >;
  readonly panels: PanelOperabilityReader;
  readonly provisioning: Pick<
    ProvisioningService,
    'prepareCommercialAction' | 'planGrant' | 'prepareFulfilment' | 'planForSettledOrder'
  >;
}

const UNAVAILABLE_USERNAME_CODES: readonly string[] = [
  COMMERCE_ERROR_CODES.SERVICE_USERNAME_REQUIRED,
  COMMERCE_ERROR_CODES.SERVICE_USERNAME_MODE_UNAVAILABLE,
  COMMERCE_ERROR_CODES.SERVICE_USERNAME_TAKEN,
  COMMERCE_ERROR_CODES.SERVICE_USERNAME_UNGENERATABLE,
  COMMERCE_ERROR_CODES.SERVICE_USERNAME_EXHAUSTED,
];

class PlanUnavailable extends Error {}

function isServicePrize(prize: LuckyWheelPrize): prize is ServicePrize {
  return prize.kind === 'VOLUME' || prize.kind === 'TIME' || prize.kind === 'VOLUME_TIME';
}

function components(prize: ServicePrize): readonly ServiceComponent[] {
  switch (prize.kind) {
    case 'VOLUME':
      return ['ADD_TRAFFIC'];
    case 'TIME':
      return ['ADD_TIME'];
    case 'VOLUME_TIME':
      return ['ADD_TRAFFIC', 'ADD_TIME'];
  }
}

function trafficOf(prize: ServicePrize): bigint {
  return 'volumeBytes' in prize ? BigInt(prize.volumeBytes) : 0n;
}

function serviceOption(service: ServiceRecord): WheelServiceOption {
  const left = service.trafficLimitBytes - service.trafficUsedBytes;
  return {
    id: service.id,
    title: service.providerUsername,
    expiresAt: service.expiresAt,
    trafficLeftBytes: service.trafficLimitBytes === 0n ? null : left < 0n ? 0n : left,
    listed: service,
  };
}

function progress(
  status: FulfillmentStatus,
  operationIds: readonly string[],
  reason: string | null = null,
): DeliveryProgress {
  return { status, operationIds, reason };
}

/** Live prize adapter. Its caller owns the authorized live award lock and persists progress in `tx`. */
export class LuckyWheelFulfillment implements WheelFulfillment {
  constructor(private readonly deps: LuckyWheelFulfillmentDeps) {}

  async snapshotPlan(
    scope: TenantContext,
    productId: string,
    tx: TransactionScope,
  ): Promise<LuckyWheelPlanSnapshot | null> {
    const parsed = productIdSchema.safeParse(productId);
    if (!parsed.success) return null;
    const product = await this.deps.products.findById(scope, parsed.data, tx);
    if (product === null || product.status !== 'ACTIVE' || product.panelId === null) return null;
    const modes = await this.deps.usernames.modesFor(scope, product.panelId, tx);
    if (!modes.includes('AUTOMATIC')) return null;
    return {
      productId: product.id,
      panelId: product.panelId,
      title: product.title,
      durationDays: product.specification.durationDays,
      trafficBytes: product.specification.trafficBytes.toString(),
      deviceLimit: product.specification.deviceLimit,
    };
  }

  async releaseRefusal(scope: TenantContext, award: LiveWheelAward, tx: TransactionScope) {
    if (award.status === 'DELIVERED') return 'PART_DELIVERED';
    if (isServicePrize(award.prize)) {
      for (const id of award.operationIds) {
        const operation = await this.deps.operations.findById(scope, id, tx);
        if (operation === null) return 'STILL_OPEN';
        if (operation.state === 'SUCCEEDED') return 'PART_DELIVERED';
        if (!operationHasEnded(operation)) return 'STILL_OPEN';
      }
      return null;
    }
    const orderId = award.id as OrderId;
    const order = await this.deps.orders.findById(scope, orderId, tx);
    if (order === null || order.state === 'REFUNDED') return null;
    const service = await this.deps.services.findByOrderId(scope, orderId, tx);
    // A service that was never confirmed can still be found on the panel and handed over later.
    if (service === null || service.state === 'TERMINATED') {
      return service?.subscriptionUrl == null ? null : 'PART_DELIVERED';
    }
    return service.subscriptionUrl == null ? 'STILL_OPEN' : 'PART_DELIVERED';
  }

  async eligibleServices(
    scope: TenantContext,
    customerId: UserId,
    prize: LuckyWheelPrize,
  ): Promise<readonly WheelServiceOption[]> {
    if (!isServicePrize(prize)) return [];
    const eligible: WheelServiceOption[] = [];
    const size = 50;
    for (let number = 1; ; number += 1) {
      const page = await this.deps.services.pageForCustomer(scope, customerId, { number, size });
      for (const service of page.items) {
        if (await this.canOfferService(scope, service, prize)) {
          eligible.push(serviceOption(service));
        }
      }
      if (number * size >= page.count || page.items.length < size) return eligible;
    }
  }

  async ownService(scope: TenantContext, customerId: UserId, serviceId: string) {
    const service = await this.deps.services.findById(scope, serviceId);
    return service?.customerId === customerId ? serviceOption(service) : null;
  }

  async deliveryPhase(scope: TenantContext, award: LiveWheelAward): Promise<WheelDeliveryPhase> {
    const last = award.operationIds.at(-1);
    if (last === undefined) return 'QUEUED';
    if (award.planSnapshot !== null) {
      const service = await this.deps.services.findByOrderId(scope, award.id as OrderId);
      if (service?.state === 'UNRECONCILED') return 'UNCERTAIN';
    }
    const operation = await this.deps.operations.findById(scope, last);
    switch (operation?.state) {
      case 'PLANNED':
        return operation.attempts === 0 ? 'QUEUED' : 'WORKING';
      case 'UNKNOWN':
        return 'UNCERTAIN';
      default:
        return 'WORKING';
    }
  }

  private async canOfferService(
    scope: TenantContext,
    service: ServiceRecord,
    prize: ServicePrize,
  ): Promise<boolean> {
    if (service.isTrial) return false;
    for (const kind of components(prize)) {
      if (
        !OPERATION_LEGAL_FROM[kind].includes(service.state) ||
        addonDeliveryProblem(service, kind, trafficOf(prize)) !== null ||
        !(await this.deps.panels.operability(scope, service.panelId, kind)).ok
      ) {
        return false;
      }
    }
    return (
      (await this.deps.operations.findOpenCommercial(scope, service.id)) === null &&
      !(await this.deps.operations.terminationUndecided(scope, service.id)) &&
      !(await this.deps.services.hasActiveRefundRequest(scope, service.id))
    );
  }

  async serviceRefusal(
    scope: TenantContext,
    customerId: UserId,
    prize: LuckyWheelPrize,
    serviceId: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    if (!isServicePrize(prize) || !uuidV7Schema.safeParse(serviceId).success) {
      return 'SERVICE_UNAVAILABLE';
    }
    // Avoid locking arbitrary rows for malformed, missing or foreign service choices.
    const service = await this.deps.services.findById(scope, serviceId, tx);
    if (service?.customerId !== customerId) return 'SERVICE_UNAVAILABLE';
    await this.deps.services.lockLifecycle(scope, serviceId, tx);
    const current = await this.deps.services.findById(scope, serviceId, tx);
    if (current?.customerId !== customerId) return 'SERVICE_UNAVAILABLE';
    for (const kind of components(prize)) {
      const result = await this.deps.provisioning.prepareCommercialAction(
        scope,
        { serviceId, kind, customerId, purchasedTrafficBytes: trafficOf(prize) },
        tx,
        'REFUND',
      );
      if (result.outcome === 'UNFULFILLABLE') return result.reason;
    }
    return null;
  }

  async advance(
    scope: TenantContext,
    actor: ActorContext,
    input: AwardDelivery,
    tx: TransactionScope,
  ): Promise<DeliveryProgress> {
    const { prize, operationIds } = input;
    switch (prize.kind) {
      case 'NONE':
        return progress('DELIVERED', operationIds);
      case 'POINTS':
        throw new Error('Club points are delivered by the wheel points ledger.');
      case 'WALLET':
        return this.creditWallet(scope, actor, input, prize, tx);
      case 'VOLUME':
      case 'TIME':
      case 'VOLUME_TIME':
        return this.deliverServicePrize(scope, actor, input, prize, tx);
      case 'INTRO_PLAN':
      case 'SPECIAL_PLAN':
      case 'MONTHLY_PLAN':
        return this.deliverPlan(scope, actor, input, tx);
    }
  }

  private async creditWallet(
    scope: TenantContext,
    actor: ActorContext,
    input: AwardDelivery,
    prize: Extract<LuckyWheelPrize, { kind: 'WALLET' }>,
    tx: TransactionScope,
  ): Promise<DeliveryProgress> {
    if (!(await this.deps.wallet.lockCustomer(scope, input.customerId, tx))) {
      return progress('NEEDS_ATTENTION', input.operationIds, 'CUSTOMER_NOT_FOUND');
    }
    if ((await readWalletCurrency(this.deps.settings, scope, tx)) !== prize.currency) {
      return progress('NEEDS_ATTENTION', input.operationIds, 'CURRENCY_MISMATCH');
    }
    const { entry, inserted } = await this.deps.wallet.append(
      scope,
      {
        id: this.deps.ids.uuid(),
        customerId: input.customerId,
        direction: 'CREDIT',
        reason: 'LUCK_WHEEL_WIN',
        amount: money(BigInt(prize.amountMinor), prize.currency),
        reference: `lucky-wheel:${input.awardId}`,
        now: this.deps.clock.now(),
      },
      tx,
    );
    if (inserted) {
      await this.deps.outbox.write(tx, actor, {
        eventType: 'WalletEntryRecorded',
        aggregateType: 'Wallet',
        aggregateId: entry.customerId,
        payload: {
          customerId: entry.customerId,
          entryId: entry.id,
          direction: entry.direction,
          reason: entry.reason,
          amountMinor: entry.amount.amountMinor.toString(),
          currency: entry.amount.currency,
        },
      });
    }
    return progress('DELIVERED', input.operationIds);
  }

  private async deliverServicePrize(
    scope: TenantContext,
    actor: ActorContext,
    input: AwardDelivery,
    prize: ServicePrize,
    tx: TransactionScope,
  ): Promise<DeliveryProgress> {
    const { serviceId } = input;
    let { operationIds } = input;
    if (serviceId === null) return progress('AWAITING_SERVICE', operationIds);
    const sequence = components(prize);
    // A key per attempt, derived from the attempt it follows: asked twice, it plans once.
    let grantKey = `lucky-wheel:${input.awardId}`;
    const previousId = operationIds.at(-1);
    if (previousId !== undefined) {
      const previous = await this.deps.operations.findById(scope, previousId, tx);
      if (
        previous?.serviceId !== serviceId ||
        previous.type !== sequence[operationIds.length - 1]
      ) {
        return progress('NEEDS_ATTENTION', operationIds, 'OPERATION_UNAVAILABLE');
      }
      if (
        input.replaceRefused === true &&
        previous.state === 'FAILED' &&
        operationHasEnded(previous)
      ) {
        // FAILED is the panel's definite refusal (`OPERATION_STATES`): nothing was given, so the
        // same component may be asked for again. UNKNOWN and ABANDONED never reach here.
        operationIds = operationIds.slice(0, -1);
        grantKey = `${grantKey}:after:${previous.id}`;
      } else if (previous.state !== 'SUCCEEDED')
        return this.operationProgress(previous, operationIds);
    } else {
      const refusal = await this.serviceRefusal(scope, input.customerId, prize, serviceId, tx);
      if (refusal !== null) return progress('AWAITING_SERVICE', operationIds, refusal);
    }
    const next = sequence[operationIds.length];
    if (next === undefined) return progress('DELIVERED', operationIds);
    const planned = await this.deps.provisioning.planGrant(
      scope,
      actor,
      {
        serviceId,
        customerId: input.customerId,
        kind: next,
        trafficBytes: next === 'ADD_TRAFFIC' ? trafficOf(prize) : 0n,
        durationDays: next === 'ADD_TIME' && 'days' in prize ? prize.days : 0,
        grantKey,
      },
      this.deps.clock.now(),
      tx,
    );
    if (planned.outcome === 'PLANNED') {
      return progress('DELIVERING', [...operationIds, planned.operation.id]);
    }
    if (operationIds !== input.operationIds) {
      // The refused operation remains the retry anchor until its replacement is planned.
      return progress('NEEDS_ATTENTION', input.operationIds, planned.reason);
    }
    if (
      planned.reason === 'ACTION_IN_PROGRESS' ||
      (operationIds.length > 0 &&
        ['PANEL_DISABLED', 'REFUND_REQUESTED', 'TERMINATION_PENDING'].includes(planned.reason))
    ) {
      return progress('DELIVERING', operationIds, planned.reason);
    }
    return progress(
      operationIds.length === 0 ? 'AWAITING_SERVICE' : 'NEEDS_ATTENTION',
      operationIds,
      planned.reason,
    );
  }

  private operationProgress(
    operation: OperationRecord,
    operationIds: readonly string[],
  ): DeliveryProgress {
    return operationHasEnded(operation)
      ? progress('NEEDS_ATTENTION', operationIds, 'OPERATION_FAILED')
      : progress('DELIVERING', operationIds);
  }

  private async deliverPlan(
    scope: TenantContext,
    actor: ActorContext,
    input: AwardDelivery,
    tx: TransactionScope,
  ): Promise<DeliveryProgress> {
    const { operationIds, planSnapshot } = input;
    if (planSnapshot === null) return progress('NEEDS_ATTENTION', operationIds, 'PLAN_UNAVAILABLE');
    // The award UUID is reused as the order ID in a separate table, so retries have one order.
    const orderId = input.awardId as OrderId;
    const order = await this.deps.orders.findById(scope, orderId, tx);
    if (order !== null) {
      if (order.customerId !== input.customerId || order.purpose !== 'WHEEL_PRIZE') {
        return progress('NEEDS_ATTENTION', operationIds, 'ORDER_UNAVAILABLE');
      }
      if (order.state === 'REFUNDED') {
        return progress('NEEDS_ATTENTION', operationIds, 'PLAN_NOT_DELIVERED');
      }
      const service = await this.deps.services.findByOrderId(scope, orderId, tx);
      if (service?.subscriptionUrl != null) return progress('DELIVERED', operationIds);
      if (service === null || service.state === 'TERMINATED' || service.state === 'ACTIVE') {
        return progress('NEEDS_ATTENTION', operationIds, 'PLAN_NOT_DELIVERED');
      }
      if (
        service.state === 'UNRECONCILED' &&
        (await this.reconciliationExhausted(scope, service.id, tx))
      ) {
        return progress('NEEDS_ATTENTION', operationIds, 'PLAN_OUTCOME_UNKNOWN');
      }
      return progress('DELIVERING', operationIds);
    }
    try {
      // Roll back the draft order, name hold and any capacity decision if the plan cannot start.
      const operation = await this.deps.uow.runNested(scope, tx, (nested) =>
        this.planFreeOrder(scope, actor, input, planSnapshot, orderId, nested),
      );
      return progress('DELIVERING', [operation.id]);
    } catch (error) {
      if (
        error instanceof PlanUnavailable ||
        (isNexaError(error) && UNAVAILABLE_USERNAME_CODES.includes(error.code))
      ) {
        return progress('NEEDS_ATTENTION', operationIds, 'PLAN_UNAVAILABLE');
      }
      throw error;
    }
  }

  private async reconciliationExhausted(
    scope: TenantContext,
    serviceId: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const history = await this.deps.operations.listRecentForService(
      scope,
      serviceId,
      RECONCILE_ROUNDS + 1,
      tx,
    );
    const create = history.find((operation) => operation.type === 'PROVISION');
    const reconcile = history.find((operation) => operation.type === 'RECONCILE');
    return (
      create?.state === 'UNKNOWN' &&
      create.verificationAttempts >= RECONCILE_ROUNDS &&
      reconcile?.state === 'FAILED' &&
      reconcile.nextAttemptAt === null &&
      reconcile.createdAt >= create.createdAt
    );
  }

  private async planFreeOrder(
    scope: TenantContext,
    actor: ActorContext,
    input: AwardDelivery,
    plan: LuckyWheelPlanSnapshot,
    orderId: OrderId,
    tx: TransactionScope,
  ): Promise<OperationRecord> {
    if (!(await this.deps.wallet.lockCustomer(scope, input.customerId, tx))) {
      throw new PlanUnavailable();
    }
    const product = await this.deps.products.findById(scope, plan.productId as ProductId, tx);
    if (product === null) throw new PlanUnavailable();
    const now = this.deps.clock.now();
    const currency = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    const expiresAt = new Date(now.getTime() + 60_000);
    const draft = await this.deps.orders.create(
      scope,
      {
        id: orderId,
        customerId: input.customerId,
        sourceSurface: actor.surface,
        purpose: 'WHEEL_PRIZE',
        line: {
          productId: plan.productId as ProductId,
          panelId: plan.panelId as PanelId,
          title: plan.title,
          category: null,
          specification: {
            durationDays: plan.durationDays,
            trafficBytes: BigInt(plan.trafficBytes),
            deviceLimit: plan.deviceLimit,
          },
          unitPrice: money(0n, currency),
          quantity: MAX_ORDER_QUANTITY,
        },
        totals: quoteWheelPrize(plan.productId as ProductId, currency, now),
        expiresAt,
        now,
      },
      tx,
    );
    if (!isFreeWheelPrize(draft)) throw new Error(`Wheel prize order ${orderId} carries a price.`);
    await this.deps.usernames.require(
      scope,
      { orderId, customerId: input.customerId, panelId: plan.panelId, expiresAt },
      tx,
    );
    const to = nextState(ORDER_MACHINE, 'DRAFT', 'GRANT');
    if (to === null) throw new Error('ORDER_MACHINE no longer allows GRANT from DRAFT.');
    const moved = await this.deps.orders.transition(
      scope,
      orderId,
      'DRAFT',
      to,
      { confirmedAt: now, settledAt: now },
      now,
      tx,
    );
    if (!moved) throw new Error(`Wheel prize order ${orderId} left its own draft.`);
    const granted: OrderRecord = { ...draft, state: to, confirmedAt: now, settledAt: now };
    const decision = await this.deps.provisioning.prepareFulfilment(scope, granted, tx, 'REFUND');
    if (decision.outcome !== 'FULFILLABLE') throw new PlanUnavailable();
    const { operation, service } = await this.deps.provisioning.planForSettledOrder(
      scope,
      actor,
      granted,
      now,
      tx,
    );
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'lucky_wheel.plan_prize',
        entityType: 'Order',
        entityId: orderId,
        before: null,
        after: { awardId: input.awardId, serviceId: service.id, state: to },
        result: 'SUCCESS',
      },
      tx,
    );
    return operation;
  }
}
