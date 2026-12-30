import { z } from 'zod';
import {
  COMMERCE_ERROR_CODES,
  DIGITAL_RESERVATION_MINUTES_MAX,
  MAX_MONEY_AMOUNT_MINOR,
  PLATFORM_ERROR_CODES,
  errors,
  money,
  type ActorContext,
  type DigitalCatalogEntity,
  type DigitalFormField,
  type IdGenerator,
  type IdempotencyStore,
  type Money,
  type SalesChannel,
  type SecretCipher,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { PAYMENT_PLACE_PERMISSION } from '../../payments/application/payment.service.js';
import { refuseImpersonatedSecretWrite } from '../../../platform/identity/application/impersonation.js';
import {
  assertWalletNotNegative,
  type WalletBalanceReader,
} from '../../wallet/application/negative-balance-gate.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import {
  digitalCheckoutPlan,
  planUsesStock,
} from '../../digital-fulfillment/domain/checkout-plan.js';
import {
  classifyInputs,
  invalidOrder,
  type CheckoutInput,
} from '../domain/digital-checkout-input.js';
import type { FxQuote } from '@nexa/contracts';
import {
  digitalSaleTerms,
  needsDigitalRate,
  type DigitalSaleTerms,
} from '../domain/digital-sale-terms.js';

const integer = z.number().int().min(1).max(2147483647);
export const digitalOrderConfirmSchema = z.strictObject({
  variantId: z.uuid(),
  expectedRevision: integer,
  quantity: z.number().int().min(1).max(100_000),
  expectedForm: z.strictObject({ id: z.uuid(), version: integer }).nullable(),
  termsTextHash: z.string().regex(/^[a-f0-9]{64}$/u),
  inputs: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u),
      z.union([z.string().max(1000), z.number(), z.boolean()]),
    )
    .refine((value) => Object.keys(value).length <= 30),
  idempotencyKey: z.string().min(8).max(256),
});

export interface DigitalOrderConfirmation {
  readonly orderId: string;
  readonly lineId: string;
  /** The Stars attempt opened with the order; null on the web, where a method is chosen next. */
  readonly paymentId: string | null;
  readonly expiresAt: string;
  readonly starsAmount: string | null;
}

export type DigitalCheckoutChannel = SalesChannel;
export type CheckoutVariant = Extract<DigitalCatalogEntity, { revision: number }>;

export interface DigitalCheckoutOrder {
  readonly orderId: string;
  readonly lineId: string;
  readonly botInstanceId: string;
  readonly customerId: string;
  readonly channel: DigitalCheckoutChannel;
  readonly variant: CheckoutVariant;
  readonly resellerTierId: string | null;
  readonly buyerResellerTier: { readonly id: string; readonly name: string } | null;
  readonly productTitle: string;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly total: Money;
  /** Null: not payable in Stars, which exist only inside Telegram. */
  readonly starsAmount: bigint | null;
  readonly fxSnapshot: Readonly<Record<string, unknown>> | null;
  readonly termsTextHash: string;
  readonly publicIdentifiers: Readonly<Record<string, CheckoutInput>>;
  readonly privateInputs: ReturnType<SecretCipher['encrypt']> | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface DigitalOrderConfirmRepository {
  buyer(
    scope: TenantContext,
    customerId: string,
    botInstanceId: string,
    tx: TransactionScope,
  ): Promise<{ readonly firstSeenAt: Date; readonly confirmedPayments: number } | null>;
  variant(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<{ readonly variant: CheckoutVariant; readonly productTitle: string } | null>;
  form(
    scope: TenantContext,
    form: { id: string; version: number },
    tx: TransactionScope,
  ): Promise<readonly DigitalFormField[] | null>;
  committedQuantity(
    scope: TenantContext,
    customerId: string,
    variantId: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<number>;
  insert(scope: TenantContext, order: DigitalCheckoutOrder, tx: TransactionScope): Promise<void>;
}

export interface DigitalOrderConfirmDeps extends AuthorizedMutationDeps {
  readonly repository: DigitalOrderConfirmRepository;
  readonly ids: IdGenerator;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly cipher: SecretCipher;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly wallet: WalletBalanceReader;
  readonly digitalRate?: (
    scope: TenantContext,
    when: Date,
    tx: TransactionScope,
  ) => Promise<FxQuote | null>;
  readonly recordStaleUse?: (
    scope: TenantContext,
    quote: FxQuote,
    tx: TransactionScope,
  ) => Promise<void>;
  readonly resellerTier: (
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ) => Promise<DigitalCheckoutOrder['buyerResellerTier']>;
  readonly enabled: (
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly reservationPolicy: (
    scope: TenantContext,
    tx: TransactionScope,
  ) => Promise<{ readonly minutes: number; readonly marginMs: number }>;
  readonly reserve: (
    scope: TenantContext,
    claim: {
      orderId: string;
      lineId: string;
      variantId: string;
      quantity: number;
      now: Date;
      until: Date;
      sellableThrough: Date;
    },
    tx: TransactionScope,
  ) => Promise<boolean>;
  readonly openAttempt: (
    scope: TenantContext,
    order: DigitalCheckoutOrder,
    tx: TransactionScope,
  ) => Promise<string>;
  readonly starsEligible: (
    scope: TenantContext,
    channel: DigitalCheckoutChannel,
    facts: {
      customerId: UserId;
      amount: Money;
      accountAgeDays: number;
      confirmedPayments: number;
    },
    tx: TransactionScope,
  ) => Promise<boolean>;
  /**
   * On the shop's web address: how long the longest of the methods this buyer may use gives them
   * to pay, which holds the stock. Null when none is offered, so no order is placed.
   */
  readonly webPaymentMinutes: (
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
    tx: TransactionScope,
  ) => Promise<number | null>;
  readonly quoteStars?: (
    scope: TenantContext,
    total: Money,
    at: Date,
    tx: TransactionScope,
  ) => Promise<{
    readonly starsAmount: bigint;
    readonly fxSnapshot: Readonly<Record<string, unknown>>;
  } | null>;
}

const action = 'digital_order.confirm';
const denial = { action, entityType: 'Order', entityId: null };
const dayMs = 86_400_000;
const maxStars = BigInt(Number.MAX_SAFE_INTEGER); // Telegram's JSON invoice amount must be an exact integer.

export function digitalTermsTextHash(terms: string, sale?: DigitalSaleTerms): string {
  // Bind the public price and the exact rate revision, never procurement details.
  if (sale?.pricing || sale?.minQuantity) {
    const { pricing, comparison: _comparison, ...published } = sale;
    return hashRequest({ terms, published, quoteId: pricing?.rate?.quoteId ?? null });
  }
  if (sale?.tierId == null) return hashRequest(terms);
  const { comparison: _comparison, ...binding } = sale;
  return hashRequest({ terms, sale: binding });
}

function conflict() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Digital checkout terms or eligibility changed.',
  );
}

class DeniedDigitalCheckout extends Error {}

export class DigitalOrderConfirmService {
  constructor(private readonly deps: DigitalOrderConfirmDeps) {}

  async confirm(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    input: unknown,
    /** The request adapter's own finding, from the session: never a field of the request. */
    outsideTelegram = false,
  ): Promise<DigitalOrderConfirmation> {
    refuseImpersonatedSecretWrite(actor, 'digital_order.input');
    try {
      if (
        actor.type !== 'SYSTEM_JOB' ||
        actor.id === null ||
        scope.botInstanceId === null ||
        (actor.surface !== 'TELEGRAM' && actor.surface !== 'MINI_APP') ||
        !z.uuid().safeParse(customerId).success ||
        !z.uuid().safeParse(scope.botInstanceId).success
      ) {
        throw new DeniedDigitalCheckout();
      }
      try {
        await this.deps.guard.check(scope, actor, PAYMENT_PLACE_PERMISSION);
      } catch (error) {
        await recordMutationDenial(
          this.deps,
          scope,
          actor,
          PAYMENT_PLACE_PERMISSION,
          denial,
          error,
        );
        throw error;
      }
      // As in the existing Mini App checkout, the request adapter supplies the verified
      // buyer ID and scoped bot while a trusted job principal holds maintenance.run.
      const botInstanceId = scope.botInstanceId;
      const namespace = actor.surface;
      const channel: DigitalCheckoutChannel = outsideTelegram
        ? 'EXTERNAL_WEB'
        : namespace === 'TELEGRAM'
          ? 'TELEGRAM_BOT'
          : 'TELEGRAM_MINIAPP';
      return await runAuthorizedMutation(
        this.deps,
        scope,
        actor,
        PAYMENT_PLACE_PERMISSION,
        denial,
        async (tx) => {
          const buyer = await this.deps.repository.buyer(scope, customerId, botInstanceId, tx);
          if (buyer === null) throw new DeniedDigitalCheckout();
          const parsed = digitalOrderConfirmSchema.safeParse(input);
          if (!parsed.success) throw invalidOrder();
          const { idempotencyKey, ...command } = parsed.data;
          const key = `digital-order.confirm:${botInstanceId}:${customerId}:${idempotencyKey}`;
          const requestHash = hashRequest(command);
          const replay = await this.deps.idempotency.find<DigitalOrderConfirmation>(
            scope,
            namespace,
            key,
            requestHash,
            tx,
          );
          if (replay !== null) return replay.result;
          if (
            !(await this.deps.scopeActivity.scopeIsActive(scope, tx)) ||
            !(await this.deps.enabled(scope, customerId, tx))
          )
            throw conflict();

          const selection = await this.deps.repository.variant(scope, command.variantId, tx);
          if (selection === null) throw conflict();
          const { variant, productTitle } = selection;
          const { quantity } = command;
          const plan = digitalCheckoutPlan(variant.fulfillmentPlan);
          const buyerResellerTier = await this.deps.resellerTier(scope, customerId, tx);
          const tierId =
            variant.policy.resellerOffers == null ? null : (buyerResellerTier?.id ?? null);
          const now = this.deps.clock.now();
          const rate = needsDigitalRate(variant, tierId)
            ? ((await this.deps.digitalRate?.(scope, now, tx)) ?? null)
            : null;
          const sale = digitalSaleTerms(variant, tierId, now, rate);
          if (
            sale === null ||
            (!outsideTelegram && sale.tierId !== null && sale.fixedStars === null)
          ) {
            throw conflict();
          }
          const termsTextHash = digitalTermsTextHash(variant.policy.termsFa, sale);
          if (
            variant.status !== 'PUBLISHED' ||
            !variant.publishable ||
            variant.revision !== command.expectedRevision ||
            plan === null ||
            quantity < (sale.minQuantity ?? variant.minQuantity) ||
            quantity > variant.maxQuantity ||
            termsTextHash !== command.termsTextHash ||
            variant.form?.id !== command.expectedForm?.id ||
            variant.form?.version !== command.expectedForm?.version
          )
            throw conflict();
          const selectedForm = variant.form;
          const fields =
            selectedForm === null ? [] : await this.deps.repository.form(scope, selectedForm, tx);
          if (fields === null) throw conflict();
          const { publicIdentifiers, privateInputs } = classifyInputs(
            fields,
            command.inputs,
            quantity,
          );
          const perCustomer = variant.purchaseLimits.perCustomer;
          if (
            perCustomer !== null &&
            (await this.deps.repository.committedQuantity(scope, customerId, variant.id, now, tx)) +
              quantity >
              perCustomer
          ) {
            throw conflict();
          }
          const { startsAt, endsAt } = variant.availability;
          if (
            (startsAt !== null && now.getTime() < Date.parse(startsAt)) ||
            (endsAt !== null && now.getTime() >= Date.parse(endsAt))
          )
            throw conflict();
          const unitPrice = money(BigInt(sale.price.amountMinor), sale.price.currency);
          const totalMinor = unitPrice.amountMinor * BigInt(quantity);
          if (totalMinor <= 0n || totalMinor > MAX_MONEY_AMOUNT_MINOR) throw conflict();
          const total = money(totalMinor, unitPrice.currency);
          await assertWalletNotNegative(
            this.deps.wallet,
            scope,
            customerId as UserId,
            total.currency,
            tx,
          );
          const webMinutes = outsideTelegram
            ? await this.deps.webPaymentMinutes(scope, customerId as UserId, total, tx)
            : null;
          if (outsideTelegram && webMinutes === null) throw conflict();
          if (
            !outsideTelegram &&
            !(await this.deps.starsEligible(
              scope,
              channel,
              {
                customerId: customerId as UserId,
                amount: total,
                accountAgeDays: Math.max(
                  0,
                  Math.floor((now.getTime() - buyer.firstSeenAt.getTime()) / dayMs),
                ),
                confirmedPayments: buyer.confirmedPayments,
              },
              tx,
            ))
          )
            throw conflict();
          const quote = outsideTelegram
            ? { starsAmount: null, fxSnapshot: null }
            : sale.fixedStars === null
              ? await this.deps.quoteStars?.(scope, total, now, tx)
              : { starsAmount: BigInt(sale.fixedStars) * BigInt(quantity), fxSnapshot: null };
          if (
            quote == null ||
            (quote.starsAmount !== null &&
              (quote.starsAmount <= 0n || quote.starsAmount > maxStars))
          )
            throw conflict();

          const policy = await this.deps.reservationPolicy(scope, tx);
          const { marginMs } = policy;
          const minutes =
            webMinutes === null
              ? policy.minutes
              : Math.min(webMinutes, DIGITAL_RESERVATION_MINUTES_MAX);
          if (
            !Number.isSafeInteger(minutes) ||
            minutes < 1 ||
            minutes > DIGITAL_RESERVATION_MINUTES_MAX ||
            !Number.isSafeInteger(marginMs) ||
            marginMs < 0 ||
            marginMs > dayMs
          )
            throw conflict();
          const expiresAt = new Date(now.getTime() + minutes * 60_000);
          const orderId = this.deps.ids.uuid();
          const lineId = this.deps.ids.uuid();
          const encrypted =
            Object.keys(privateInputs).length === 0
              ? null
              : this.deps.cipher.encrypt(JSON.stringify(privateInputs), {
                  purpose: 'digital_order.input',
                  tenantId: scope.tenantId,
                  entityId: lineId,
                });
          const order: DigitalCheckoutOrder = {
            orderId,
            lineId,
            botInstanceId,
            customerId,
            channel,
            variant,
            resellerTierId: sale.tierId,
            buyerResellerTier,
            productTitle,
            quantity,
            unitPrice,
            total,
            starsAmount: quote.starsAmount,
            fxSnapshot: sale.pricing
              ? {
                  ...quote.fxSnapshot,
                  digital: {
                    ...sale.pricing,
                    ...(sale.pricing.rule?.amount === null
                      ? { procurementCost: variant.cost }
                      : {}),
                    unitPrice: sale.price,
                    tierId: sale.tierId,
                    minQuantity: sale.minQuantity ?? variant.minQuantity,
                    confirmedAt: now.toISOString(),
                  },
                }
              : quote.fxSnapshot,
            termsTextHash,
            publicIdentifiers,
            privateInputs: encrypted,
            createdAt: now,
            expiresAt,
          };
          if (rate && sale.pricing?.rate?.state === 'STALE_ALLOWED')
            await this.deps.recordStaleUse?.(scope, rate, tx);
          await this.deps.repository.insert(scope, order, tx);
          if (
            planUsesStock(plan) &&
            !(await this.deps.reserve(
              scope,
              {
                orderId,
                lineId,
                variantId: variant.id,
                quantity,
                now,
                until: expiresAt,
                sellableThrough: new Date(expiresAt.getTime() + marginMs),
              },
              tx,
            ))
          )
            throw conflict();

          const paymentId = outsideTelegram ? null : await this.deps.openAttempt(scope, order, tx);
          const result = {
            orderId,
            lineId,
            paymentId,
            expiresAt: expiresAt.toISOString(),
            starsAmount: quote.starsAmount?.toString() ?? null,
          };
          await this.deps.audit.record(
            scope,
            actor,
            {
              action,
              entityType: 'Order',
              entityId: orderId,
              before: null,
              after: {
                state: 'AWAITING_PAYMENT',
                businessDomain: 'DIGITAL',
                customerId,
                quantity,
                variantId: variant.id,
              },
              result: 'SUCCESS',
            },
            tx,
          );
          await this.deps.outbox.write(tx, actor, {
            eventType: 'DigitalOrderConfirmed',
            aggregateType: 'Order',
            aggregateId: orderId,
            payload: { orderId },
          });
          await rememberOnce(this.deps.idempotency, scope, namespace, key, requestHash, result, tx);
          return result;
        },
      );
    } catch (error) {
      if (!(error instanceof DeniedDigitalCheckout)) throw error;
      await this.deps.audit.record(scope, actor, {
        action,
        entityType: 'Order',
        entityId: null,
        before: null,
        after: null,
        result: 'DENIED',
      });
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Digital checkout is not authorized.',
      );
    }
  }
}
