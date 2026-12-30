import {
  DIGITAL_WARRANTY_REASONS,
  isNexaError,
  money,
  TICKET_ERROR_CODES,
  TICKET_OPEN_MAX_PER_CUSTOMER,
  type ActorContext,
  type BotInstanceId,
  type DigitalShopOrder,
  type DigitalShopSubscription,
  type DigitalShopVariant,
  type InlineButtonKey,
  type Money,
  type TemplateKey,
  type TemplateValues,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type { DigitalOrderCancellationService } from '../../../modules/commerce/payments/application/digital-order-cancellation.service.js';
import type { DigitalOrderConfirmService } from '../../../modules/commerce/digital-orders/application/digital-order-confirm.service.js';
import {
  mayAskDigitalRefund,
  type DigitalShopService,
} from '../../../modules/commerce/digital-shop/application/digital-shop.service.js';
import {
  inlineDataLabel,
  inlineLabel,
} from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { DigitalRefundDeskService } from '../../../modules/commerce/payments/application/digital-refund-desk.service.js';
import type { DigitalSubscriptionService } from '../../../modules/commerce/digital-subscriptions/application/digital-subscription.service.js';
import type { DigitalWarrantyTicketService } from '../../../modules/commerce/digital-warranty/application/warranty-ticket.service.js';
import type { BotRuntime } from '../bot-runtime.js';
import {
  REFUND_REASONS,
  shopActionOf,
  shopCallbackData,
  type ShopAction,
} from './digital-shop-callback.js';
import { mainMenuButton } from './keyboards.js';
import type { PendingReply } from './replies.js';
import { ticketDeskButton } from './support-flow.js';

/**
 * The digital shop in the chat. Everything it shows and does is the services' the Mini App uses;
 * here a customer browses, orders and pays in Stars. Two things open the Mini App instead: a
 * product's form, and what was bought, which is never written into a chat.
 */
export interface BotDigitalShop {
  readonly shop: Pick<
    DigitalShopService,
    'isOpen' | 'catalog' | 'product' | 'variant' | 'order' | 'orders'
  >;
  readonly checkout: Pick<DigitalOrderConfirmService, 'confirm'>;
  readonly cancellation: Pick<DigitalOrderCancellationService, 'cancel'>;
  readonly refunds: Pick<
    DigitalRefundDeskService,
    'ask' | 'forOrder' | 'walletConsentOffer' | 'consentToStarsWallet'
  >;
  readonly subscriptions: Pick<DigitalSubscriptionService, 'forOrder'>;
  readonly warranty: Pick<DigitalWarrantyTicketService, 'ask' | 'forOrder'>;
  readonly render: (
    scope: TenantContext,
    key: TemplateKey,
    values?: TemplateValues,
  ) => Promise<string>;
  readonly money: (amount: Money) => string;
}

const CHANNEL = 'TELEGRAM_BOT';
/** Under Telegram's hundred buttons to a message, and readable. */
const CATEGORIES_SHOWN = 40;

interface Turn {
  readonly growth: BotRuntime['deps']['growth'];
  readonly shop: BotDigitalShop;
  readonly scope: TenantContext;
  readonly actor: ActorContext;
  readonly customerId: UserId;
  readonly botInstanceId: BotInstanceId;
  readonly appUrl: string | null;
  readonly now: Date;
  readonly idempotencyKey: string;
}

const tap = (key: InlineButtonKey, action: ShopAction, values?: TemplateValues, row?: number) => ({
  ...inlineLabel(key, values),
  data: shopCallbackData(action),
  ...(row === undefined ? {} : { row }),
});
const HOME = () => tap('shop.home', { action: 'HOME' });
const ORDERS = () => tap('shop.orders', { action: 'ORDERS', after: null });

function screen(
  key: TemplateKey,
  values: TemplateValues,
  buttons: readonly CustomerButton[],
): PendingReply {
  return { key, values, buttons, orderId: null, edit: true };
}

export async function digitalShopTurn(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  botInstanceId: BotInstanceId,
  update: unknown,
  idempotencyKey: string,
): Promise<PendingReply> {
  const shop = rt.deps.digitalShop;
  if (shop === undefined) return screen('bot.shop.closed', {}, [mainMenuButton()]);
  const turn: Turn = {
    growth: rt.deps.growth,
    shop,
    scope: { ...scope, botInstanceId },
    // The turn's own actor names the job; where the sale happens decides how it is priced.
    actor: { ...actor, surface: 'TELEGRAM' },
    customerId: customer.id as UserId,
    botInstanceId,
    appUrl: (await rt.deps.miniAppLaunchUrl?.(scope, botInstanceId)) ?? null,
    now: rt.deps.clock.now(),
    idempotencyKey: `${idempotencyKey}:digital-shop`,
  };
  try {
    return await act(turn, shopActionOf(update) ?? { action: 'HOME' });
  } catch (error) {
    if (isNexaError(error) && error.kind === 'NOT_FOUND') {
      return screen('bot.shop.missing', {}, [HOME(), ORDERS()]);
    }
    if (isNexaError(error) && error.code === TICKET_ERROR_CODES.TICKET_OPEN_LIMIT) {
      return screen('bot.ticket.open_limit', { max: TICKET_OPEN_MAX_PER_CUSTOMER }, [
        ORDERS(),
        ticketDeskButton(),
      ]);
    }
    if (isNexaError(error) && error.kind === 'CONFLICT') {
      return screen('bot.shop.changed', {}, [HOME(), ORDERS()]);
    }
    throw error;
  }
}

function act(turn: Turn, action: ShopAction): Promise<PendingReply> {
  switch (action.action) {
    case 'HOME':
      return listScreen(turn, null, null);
    case 'LIST':
      return listScreen(turn, action.categoryId, action.after);
    case 'PRODUCT':
      return productScreen(turn, action.productId);
    case 'VARIANT':
      return variantScreen(turn, action.variantId, action.quantity);
    case 'BUY':
      return buy(turn, action);
    case 'ORDERS':
      return ordersScreen(turn, action.after);
    case 'ORDER':
      return orderScreen(turn, action.orderId);
    case 'CANCEL_ASK':
      return cancelAsk(turn, action.orderId);
    case 'CANCEL':
      return cancel(turn, action.orderId);
    case 'REFUND_ASK':
      return refundAsk(turn, action.orderId);
    case 'STARS_WALLET_CONSENT':
      return acceptStarsWallet(turn, action);
    case 'REFUND':
      return refund(turn, action);
    case 'WARRANTY_ASK':
      return warrantyAsk(turn, action.orderId);
    case 'WARRANTY':
      return warranty(turn, action);
  }
}

/**
 * Closed while sales are off, and where this bot has no Mini App: what is bought could not be
 * opened, so it is not sold.
 */
async function isOpen({ shop, scope, customerId, appUrl }: Turn): Promise<boolean> {
  return appUrl !== null && (await shop.shop.isOpen(scope, customerId));
}
const closed = () => screen('bot.shop.closed', {}, [ORDERS(), mainMenuButton()]);

async function listScreen(
  turn: Turn,
  categoryId: string | null,
  after: string | null,
): Promise<PendingReply> {
  if (!(await isOpen(turn))) return closed();
  const { categories, products, nextCursor } = await turn.shop.shop.catalog(
    turn.scope,
    CHANNEL,
    {
      ...(categoryId === null ? {} : { categoryId }),
      ...(after === null ? {} : { cursor: after }),
    },
    turn.customerId,
  );
  const under = categories.filter(({ parentId }) => parentId === categoryId);
  const title = categories.find(({ id }) => id === categoryId)?.title;
  // One category is no choice, so the front page goes straight to what it holds.
  const folders = after !== null || (categoryId === null && under.length < 2) ? [] : under;
  const buttons: CustomerButton[] = folders.slice(0, CATEGORIES_SHOWN).map((one) => ({
    ...inlineDataLabel('shop.category', { kind: 'TEXT', text: one.title }),
    data: shopCallbackData({ action: 'LIST', categoryId: one.id, after: null }),
  }));
  for (const { id, title: name, fromPrice, available } of products) {
    if (fromPrice.kind !== 'STARS') continue;
    buttons.push(
      itemButton(name, fromPrice.stars, available, { action: 'PRODUCT', productId: id }),
    );
  }
  if (nextCursor !== null) {
    buttons.push(tap('shop.more', { action: 'LIST', categoryId, after: nextCursor }));
  }
  const empty = products.length === 0 && folders.length === 0;
  const front = categoryId === null && after === null;
  return screen(
    empty ? 'bot.shop.empty' : title === undefined ? 'bot.shop.home' : 'bot.shop.category',
    empty || title === undefined ? {} : { title },
    [...buttons, ...(front ? [ORDERS(), mainMenuButton()] : [HOME()])],
  );
}

function itemButton(title: string, stars: string, available: boolean, action: ShopAction) {
  return available
    ? tap('shop.item', action, { title, stars })
    : tap('shop.sold_out', action, { title });
}

async function productScreen(turn: Turn, productId: string): Promise<PendingReply> {
  if (!(await isOpen(turn))) return closed();
  const product = await turn.shop.shop.product(turn.scope, CHANNEL, productId, turn.customerId);
  const only = product.variants.length === 1 ? product.variants[0] : undefined;
  if (only !== undefined && product.description === null) {
    return summary(turn, product, only, only.minQuantity);
  }
  return screen(
    'bot.shop.product',
    {
      title: product.title,
      ...(product.description === null ? {} : { description: product.description }),
    },
    [
      ...product.variants.flatMap(({ id, title, price, available, minQuantity }) =>
        price.kind === 'STARS'
          ? [
              itemButton(title, price.stars, available, {
                action: 'VARIANT',
                variantId: id,
                quantity: minQuantity,
              }),
            ]
          : [],
      ),
      HOME(),
    ],
  );
}

async function variantScreen(turn: Turn, id: string, quantity: number): Promise<PendingReply> {
  if (!(await isOpen(turn))) return closed();
  const { product, variant } = await turn.shop.shop.variant(
    turn.scope,
    CHANNEL,
    id,
    turn.customerId,
  );
  return summary(turn, product, variant, quantity);
}

/** Everything the order will be, before it is one. Its buy button accepts the terms it shows. */
async function summary(
  turn: Turn,
  product: { readonly id: string; readonly title: string },
  variant: DigitalShopVariant,
  asked: number,
): Promise<PendingReply> {
  const { scope, shop, appUrl } = turn;
  const { price } = variant;
  if (price.kind !== 'STARS') return screen('bot.shop.missing', {}, [HOME()]);
  const quantity = Math.max(variant.minQuantity, Math.min(asked, variant.maxQuantity));
  const facts = await Promise.all([
    variant.region === null
      ? null
      : shop.render(scope, 'bot.shop.detail_region', { value: variant.region }),
    variant.denomination === null
      ? null
      : shop.render(scope, 'bot.shop.detail_value', { value: variant.denomination }),
    variant.durationDays === null
      ? null
      : shop.render(scope, 'bot.shop.detail_duration', { days: variant.durationDays }),
    variant.warrantyDays === null
      ? null
      : shop.render(scope, 'bot.shop.detail_warranty', { days: variant.warrantyDays }),
  ]);
  const details = facts.filter((one) => one !== null).join('\n');
  const total = (BigInt(price.stars) * BigInt(quantity)).toString();
  const step = (key: 'shop.fewer' | 'shop.add', by: number) =>
    tap(key, { action: 'VARIANT', variantId: variant.id, quantity: quantity + by }, undefined, 0);
  const buttons: CustomerButton[] = [];
  if (variant.available && variant.form === null) {
    await turn.growth?.digitalSelection?.(scope, turn.customerId, variant.id, variant.revision);
    if (quantity > variant.minQuantity) buttons.push(step('shop.fewer', -1));
    if (quantity < variant.maxQuantity) buttons.push(step('shop.add', 1));
    buttons.push(
      tap(
        'shop.buy',
        {
          action: 'BUY',
          variantId: variant.id,
          quantity,
          revision: variant.revision,
          drawn: Math.floor(turn.now.getTime() / 1000),
          ...(variant.resellerOffer === true || variant.priceBound === true
            ? { offer: variant.termsTextHash.slice(0, 12) }
            : {}),
        },
        { stars: total },
      ),
    );
  } else if (variant.available && appUrl !== null) {
    buttons.push({
      ...inlineLabel('shop.fill_form'),
      webAppUrl: appAt(appUrl, 'product', product.id),
    });
  }
  return screen(
    'bot.shop.variant',
    {
      product: product.title,
      variant: variant.title,
      ...(details === '' ? {} : { details }),
      unit: price.stars,
      quantity,
      total,
      delivery: await shop.render(
        scope,
        !variant.available
          ? 'bot.shop.out_of_stock'
          : variant.instant
            ? 'bot.shop.instant'
            : 'bot.shop.by_hand',
      ),
      terms: variant.terms,
    },
    [...buttons, HOME()],
  );
}

function appAt(appUrl: string, name: 'product' | 'order', id: string): string {
  const url = new URL(appUrl);
  url.searchParams.set(name, id);
  return url.href;
}

async function buy(
  turn: Turn,
  { variantId, quantity, revision, drawn, offer }: Extract<ShopAction, { action: 'BUY' }>,
): Promise<PendingReply> {
  if (!(await isOpen(turn))) return closed();
  const { scope, actor, customerId, shop } = turn;
  const { variant } = await shop.shop.variant(scope, CHANNEL, variantId, customerId);
  // The terms belong to a revision: another one was never shown, so it is not accepted here.
  const currentOffer =
    variant.resellerOffer === true || variant.priceBound === true
      ? variant.termsTextHash.slice(0, 12)
      : undefined;
  if (variant.revision !== revision || variant.form !== null || offer !== currentOffer) {
    return screen('bot.shop.changed', {}, [HOME(), ORDERS()]);
  }
  const { orderId } = await shop.checkout.confirm(scope, actor, customerId, {
    variantId,
    expectedRevision: revision,
    quantity,
    expectedForm: null,
    termsTextHash: variant.termsTextHash,
    inputs: {},
    idempotencyKey: `summary:${variantId}:${String(quantity)}:${String(drawn)}${offer === undefined ? '' : `:${offer}`}`,
  });
  return orderScreen(turn, orderId);
}

async function ordersScreen(turn: Turn, after: string | null): Promise<PendingReply> {
  const { scope, customerId, shop } = turn;
  const { items, nextCursor } = await shop.shop.orders(scope, customerId, after ?? undefined);
  const buttons = await Promise.all(
    items.map(async (order) =>
      tap(
        'shop.order',
        { action: 'ORDER', orderId: order.id },
        { title: order.productTitle, status: await shop.render(scope, stateKey(order)) },
      ),
    ),
  );
  return screen(items.length === 0 ? 'bot.shop.no_orders' : 'bot.shop.orders', {}, [
    ...buttons,
    ...(nextCursor === null ? [] : [tap('shop.more', { action: 'ORDERS', after: nextCursor })]),
    HOME(),
    mainMenuButton(),
  ]);
}

export function stateKey({
  state,
  fulfillment,
  refunded,
}: Pick<DigitalShopOrder, 'state' | 'fulfillment' | 'refunded'>): TemplateKey {
  if (refunded || state === 'REFUNDED') return 'bot.shop.state_refunded';
  if (state === 'CANCELLED') return 'bot.shop.state_cancelled';
  if (state === 'EXPIRED') return 'bot.shop.state_expired';
  if (state !== 'PAID') return 'bot.shop.state_awaiting';
  switch (fulfillment) {
    case 'AWAITING_DELIVERY':
      return 'bot.shop.state_preparing';
    case 'PARTIALLY_DELIVERED':
      return 'bot.shop.state_partial';
    case 'DELIVERED':
      return 'bot.shop.state_delivered';
    case 'REFUND_REQUESTED':
      return 'bot.shop.state_refunding';
    case null:
      return 'bot.shop.state_paid';
  }
}

async function orderScreen(turn: Turn, orderId: string): Promise<PendingReply> {
  const { scope, customerId, shop, appUrl } = turn;
  const { order, codes, handDelivered } = await shop.shop.order(scope, customerId, orderId);
  const [[request], period, cover, walletOffer] = await Promise.all([
    shop.refunds.forOrder(scope, orderId),
    shop.subscriptions.forOrder(scope, orderId),
    shop.warranty.forOrder(scope, orderId),
    order.fulfillment === 'REFUND_REQUESTED' && !order.refunded
      ? shop.refunds.walletConsentOffer(scope, customerId, orderId)
      : null,
  ]);
  const waiting = order.state === 'AWAITING_PAYMENT';
  const receivable = codes.length > 0 || handDelivered;
  const note = async (): Promise<string | null> => {
    if (waiting && order.channel === 'EXTERNAL_WEB') return shop.render(scope, 'bot.shop.note_web');
    if (waiting && order.expiresAt !== null) {
      return shop.render(scope, 'bot.shop.note_pay', { at: new Date(order.expiresAt) });
    }
    if (request?.state === 'REQUESTED') return shop.render(scope, 'bot.shop.note_refund_asked');
    if (request?.state === 'DECLINED') {
      return shop.render(scope, 'bot.shop.note_refund_declined', {
        reason: request.decisionNote ?? '',
      });
    }
    if (receivable && !order.refunded) return shop.render(scope, 'bot.shop.note_receive');
    return order.fulfillment === 'AWAITING_DELIVERY'
      ? shop.render(scope, 'bot.shop.note_wait')
      : null;
  };
  const said = [
    await note(),
    walletOffer === null
      ? null
      : walletOffer.consentedAt === null
        ? await shop.render(scope, 'bot.shop.note_stars_wallet_offer', {
            amount: shop.money(money(walletOffer.principal, walletOffer.currency)),
          })
        : await shop.render(scope, 'bot.shop.note_stars_wallet_consented'),
    await periodNote(turn, period),
    cover.mayClaim && cover.until !== null
      ? await shop.render(scope, 'bot.shop.note_warranty', { until: cover.until })
      : null,
    cover.openTicketId === null ? null : await shop.render(scope, 'bot.shop.note_warranty_open'),
  ].filter((line) => line !== null);
  const { price } = order;
  const at = { orderId } as const;
  return {
    ...screen(
      'bot.shop.order',
      {
        product: order.productTitle,
        variant: order.variantTitle,
        ...(order.code === null ? {} : { code: order.code }),
        quantity: order.quantity,
        price:
          price.kind === 'STARS'
            ? await shop.render(scope, 'bot.shop.price_stars', { stars: price.stars })
            : shop.money(money(BigInt(price.money.amountMinor), price.money.currency)),
        status: await shop.render(scope, stateKey(order)),
        ...(said.length === 0 ? {} : { note: said.join('\n') }),
      },
      [
        ...(receivable && appUrl !== null
          ? [{ ...inlineLabel('shop.receive'), webAppUrl: appAt(appUrl, 'order', orderId) }]
          : []),
        tap('shop.refresh', { action: 'ORDER', ...at }),
        ...(waiting && order.channel !== 'EXTERNAL_WEB'
          ? [tap('shop.cancel', { action: 'CANCEL_ASK', ...at })]
          : []),
        ...(mayAskDigitalRefund(order, request?.state)
          ? [tap('shop.refund', { action: 'REFUND_ASK', ...at })]
          : []),
        ...(walletOffer !== null && walletOffer.consentedAt === null
          ? [
              tap('shop.stars_wallet_consent', {
                action: 'STARS_WALLET_CONSENT',
                ...at,
                providerRefundId: walletOffer.providerRefundId,
              }),
            ]
          : []),
        ...(cover.mayClaim ? [tap('shop.warranty', { action: 'WARRANTY_ASK', ...at })] : []),
        ORDERS(),
        ticketDeskButton(),
      ],
    ),
    orderId,
  };
}

async function cancelAsk(turn: Turn, orderId: string): Promise<PendingReply> {
  const { order } = await turn.shop.shop.order(turn.scope, turn.customerId, orderId);
  if (order.state !== 'AWAITING_PAYMENT') return orderScreen(turn, orderId);
  return screen('bot.shop.cancel_ask', { product: order.productTitle }, [
    tap('shop.cancel_confirm', { action: 'CANCEL', orderId }),
    tap('shop.refresh', { action: 'ORDER', orderId }),
  ]);
}

async function cancel(turn: Turn, orderId: string): Promise<PendingReply> {
  const { scope, actor, customerId, shop } = turn;
  const { order, latestPaymentId } = await shop.shop.order(scope, customerId, orderId);
  if (order.state === 'AWAITING_PAYMENT' && latestPaymentId !== null) {
    await shop.cancellation.cancel(
      scope,
      actor,
      customerId,
      { orderId, paymentId: latestPaymentId },
      `order:${orderId}`,
    );
  }
  return orderScreen(turn, orderId);
}

async function acceptStarsWallet(
  turn: Turn,
  { orderId, providerRefundId }: Extract<ShopAction, { action: 'STARS_WALLET_CONSENT' }>,
): Promise<PendingReply> {
  const { shop, scope, actor, customerId } = turn;
  await shop.refunds.consentToStarsWallet(scope, actor, customerId, {
    orderId,
    providerRefundId,
    idempotencyKey: turn.idempotencyKey,
  });
  return orderScreen(turn, orderId);
}

async function refundAsk(turn: Turn, orderId: string): Promise<PendingReply> {
  const { order } = await turn.shop.shop.order(turn.scope, turn.customerId, orderId);
  const [request] = await turn.shop.refunds.forOrder(turn.scope, orderId);
  if (!mayAskDigitalRefund(order, request?.state)) return orderScreen(turn, orderId);
  return screen('bot.shop.refund_ask', { product: order.productTitle }, [
    ...REFUND_REASONS.map((reason) =>
      tap(`shop.refund_${reason}`, { action: 'REFUND', orderId, reason }),
    ),
    tap('shop.refresh', { action: 'ORDER', orderId }),
  ]);
}

async function refund(
  turn: Turn,
  { orderId, reason }: Extract<ShopAction, { action: 'REFUND' }>,
): Promise<PendingReply> {
  const { scope, actor, customerId, shop } = turn;
  await shop.refunds.ask(scope, actor, customerId, orderId, {
    // The shop reads the words the customer pressed.
    reason: await shop.render(scope, `bot.shop.refund_${reason}_button`),
  });
  return orderScreen(turn, orderId);
}

/** What a timed product's period says; nothing for an order that has none or was taken back. */
async function periodNote(
  { shop, scope }: Turn,
  period: DigitalShopSubscription | null,
): Promise<string | null> {
  if (period === null || period.state === 'CANCELLED') return null;
  if (period.endsAt === null) return shop.render(scope, 'bot.shop.note_period_pending');
  return shop.render(
    scope,
    period.state === 'ENDED' ? 'bot.shop.note_period_ended' : 'bot.shop.note_period',
    { until: new Date(period.endsAt) },
  );
}

async function warrantyAsk(turn: Turn, orderId: string): Promise<PendingReply> {
  const { order } = await turn.shop.shop.order(turn.scope, turn.customerId, orderId);
  if (!(await turn.shop.warranty.forOrder(turn.scope, orderId)).mayClaim) {
    return orderScreen(turn, orderId);
  }
  return screen('bot.shop.warranty_ask', { product: order.productTitle }, [
    ...DIGITAL_WARRANTY_REASONS.map((reason) =>
      tap(`shop.warranty_${reason}`, { action: 'WARRANTY', orderId, reason }),
    ),
    tap('shop.refresh', { action: 'ORDER', orderId }),
  ]);
}

async function warranty(
  turn: Turn,
  { orderId, reason }: Extract<ShopAction, { action: 'WARRANTY' }>,
): Promise<PendingReply> {
  const { scope, actor, customerId, botInstanceId, shop } = turn;
  const { order } = await shop.shop.order(scope, customerId, orderId);
  await shop.warranty.ask(scope, actor, { id: customerId, botInstanceId }, orderId, {
    reason,
    idempotencyKey: turn.idempotencyKey,
  });
  return screen('bot.shop.warranty_opened', { product: order.productTitle }, [
    ticketDeskButton(),
    tap('shop.refresh', { action: 'ORDER', orderId }),
  ]);
}
