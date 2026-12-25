import { describe, expect, it, vi } from 'vitest';
import {
  digitalVariantSchema,
  money,
  type ActorContext,
  type BotInstanceId,
  type TenantId,
} from '@nexa/contracts';
import {
  digitalTelegramOffer,
  type DigitalTelegramOffer,
} from '../../apps/api/src/modules/commerce/digital-catalog/application/digital-telegram-checkout';
import type { BotRuntime } from '../../apps/api/src/surfaces/telegram/bot-runtime';
import {
  browseDelivery,
  browseList,
  browseOrders,
  browseRecord,
  parseDigitalBrowse,
} from '../../apps/api/src/surfaces/telegram/runtime/digital-browse-callback';
import { digitalBrowse } from '../../apps/api/src/surfaces/telegram/runtime/digital-browse-flow';
import { digitalCheckout } from '../../apps/api/src/surfaces/telegram/runtime/digital-checkout-flow';
import type { PendingReply } from '../../apps/api/src/surfaces/telegram/runtime/replies';
import { intentOf } from '../../apps/api/src/surfaces/telegram/runtime/intent-of';

const first = '018f1140-740a-7000-8000-000000000001';
const second = '018f1140-740a-7000-8000-000000000002';
const scope = { tenantId: first as TenantId, botInstanceId: second as BotInstanceId };

function checkoutFixture() {
  const field = {
    key: 'region',
    titleFa: 'منطقه آزمایشی',
    titleEn: null,
    helpFa: null,
    helpEn: null,
    kind: 'REGION',
    classification: 'PUBLIC_IDENTIFIER',
    required: true,
    requiresWhen: null,
    options: [{ value: 'sample', titleFa: 'نمونه', titleEn: null }],
    playerId: null,
  } as const;
  const offer: DigitalTelegramOffer = {
    id: first,
    revision: 3,
    title: 'گونه آزمایشی',
    quantity: 1,
    min: 1,
    max: 2,
    total: money(200n, 'IRT'),
    starsAmount: '5',
    terms: 'شرایط آزمایشی',
    termsHash: 'a'.repeat(64),
    form: { id: second, version: 4 },
    fields: [
      { ...field, options: [...field.options] },
      {
        ...field,
        key: 'accept',
        kind: 'ACKNOWLEDGMENT',
        options: [],
        requiresWhen: { key: 'region', equals: 'sample' },
      },
    ],
  };
  const record = new Map<string, string>();
  const store = {
    read: (key: string) => Promise.resolve(record.get(key) ?? null),
    swap: async (key: string, previous: string | null, next: string | null) => {
      if ((record.get(key) ?? null) !== previous) return false;
      if (next === null) record.delete(key);
      else record.set(key, next);
      return true;
    },
  };
  const checkout = {
    offer: vi.fn().mockResolvedValue(offer),
    confirm: vi.fn().mockResolvedValue({ orderId: second }),
  };
  const rt = {
    deps: { digitalTelegramCheckout: checkout, restrictionDrafts: store },
  } as unknown as BotRuntime;
  const actor = {
    type: 'SYSTEM_JOB',
    id: 'telegram-update:synthetic',
    surface: 'WORKER',
  } as ActorContext;
  const update = {
    botInstanceId: scope.botInstanceId,
    update: { callback_query: { message: { message_id: 14, chat: { id: 8, type: 'private' } } } },
  };
  function tap(reply: PendingReply, action: string) {
    const data = reply.buttons.find((one) => 'data' in one && one.data.endsWith(`:${action}`));
    const target = data !== undefined && 'data' in data ? parseDigitalBrowse(data.data) : null;
    if (target?.kind !== 'checkout-turn') throw new Error('Expected checkout button');
    return target;
  }
  const run = (target: Parameters<typeof digitalCheckout>[4], owner: string = first) =>
    digitalCheckout(rt, scope, actor, owner, target, update);
  return { run, checkout, tap, offer };
}

describe('digital Telegram browse', () => {
  it('routes button-only aliases and round-trips bounded keysets, record versions, and scope keys', () => {
    const catalog = intentOf({ message: { text: '/virtual_catalog' } });
    expect(catalog).toMatchObject({
      intent: 'DIGITAL_BROWSE',
      digital: { kind: 'categories', parent: null, after: null },
    });
    expect(intentOf({ message: { text: '/virtual_orders' } })).toMatchObject({
      intent: 'DIGITAL_BROWSE',
      digital: { kind: 'orders' },
    });
    for (const [prefix, kind] of [
      ['c', 'categories'],
      ['p', 'products'],
      ['v', 'variants'],
    ] as const) {
      const cursor = browseList(prefix, first, second);
      expect(Buffer.byteLength(cursor)).toBeLessThanOrEqual(64);
      expect(parseDigitalBrowse(cursor)).toEqual({ kind, parent: first, after: second });
    }
    expect(parseDigitalBrowse(browseOrders(first))).toEqual({ kind: 'orders', after: first });
    expect(parseDigitalBrowse(browseDelivery('d', first, null))).toEqual({
      kind: 'deliveries',
      orderId: first,
      after: null,
    });
    expect(parseDigitalBrowse(browseDelivery('d', first, second))).toEqual({
      kind: 'deliveries',
      orderId: first,
      after: second,
    });
    const reveal = browseDelivery('r', first, second);
    expect(Buffer.byteLength(reveal)).toBeLessThanOrEqual(64);
    expect(parseDigitalBrowse(reveal)).toEqual({
      kind: 'reveal',
      orderId: first,
      allocationId: second,
    });
    expect(parseDigitalBrowse(browseRecord('o', first, 2147483647))).toEqual({
      kind: 'order',
      id: first,
      revision: 2147483647,
    });
    for (const bad of [
      `d9:o:${first}:0`,
      `d9:i:${first}:2147483648`,
      'd9:v:invalid',
      'd9:p:',
      `d9:r:${first}`,
      `${reveal}:extra`,
      'd9:h:' + 'a'.repeat(65),
    ]) {
      expect(intentOf({ callback_query: { id: 'fixture', data: bad } })).toMatchObject({
        intent: 'UNSUPPORTED',
      });
    }
  });

  it('checks the flag after every old catalog tap and never needs it for owned history', async () => {
    const reader = {
      enabled: vi.fn().mockResolvedValue(false),
      variant: vi.fn(),
      orders: vi.fn().mockResolvedValue({ items: [], next: null }),
      order: vi.fn().mockResolvedValue(null),
    };
    const rt = { deps: { digitalTelegramReader: reader } } as unknown as BotRuntime;
    expect(
      await digitalBrowse(rt, scope, first, { kind: 'variant', id: second, revision: 1 }),
    ).toMatchObject({ key: 'bot.virtual.closed', edit: true });
    expect(reader.enabled).toHaveBeenCalledWith(scope);
    expect(reader.variant).not.toHaveBeenCalled();
    await digitalBrowse(rt, scope, first, { kind: 'orders', after: null });
    expect(reader.orders).toHaveBeenCalledWith(scope, first, null);
    expect(reader.enabled).toHaveBeenCalledTimes(1);
    expect(
      await digitalBrowse(rt, scope, first, { kind: 'order', id: second, revision: 1 }),
    ).toMatchObject({ key: 'bot.virtual.stale', edit: true });
    expect(reader.order).toHaveBeenCalledWith(scope, first, second);
  });

  it('redraws a stale item from its current facts without a checkout action', async () => {
    const price = money(200n, 'IRT');
    const rt = {
      deps: {
        digitalTelegramReader: {
          enabled: async () => true,
          variant: async () => ({ id: first, title: 'گونه آزمایشی', revision: 2, price }),
        },
      },
    } as unknown as BotRuntime;
    const reply = await digitalBrowse(rt, scope, second, {
      kind: 'variant',
      id: first,
      revision: 1,
    });
    expect(reply).toMatchObject({
      key: 'bot.virtual.variant',
      values: { title: 'گونه آزمایشی', price },
      edit: true,
    });
    expect(reply.buttons).toHaveLength(2);
    expect(reply.buttons[0]).toMatchObject({ data: browseList('c', null, null) });
  });

  it('distinguishes confirmed delivery and paid orders requiring financial review in owned history', async () => {
    const total = money(900n, 'IRT');
    const order = vi
      .fn()
      .mockResolvedValueOnce({
        id: first,
        title: 'کالای آزمایشی',
        revision: 1730000000000,
        quantity: 3,
        total,
        state: 'PAID',
        fulfillment: 'DELIVERED',
      })
      .mockResolvedValueOnce({
        id: first,
        title: 'کالای آزمایشی',
        revision: 1730000000001,
        quantity: 3,
        total,
        state: 'PAID',
        fulfillment: 'REFUND_REQUESTED',
      });
    const enabled = vi.fn().mockResolvedValue(false);
    const digitalBrowseText = vi.fn(async (_scope: unknown, key: string) => key);
    const rt = {
      deps: { digitalTelegramReader: { order, enabled }, digitalBrowseText },
    } as unknown as BotRuntime;
    const target = { kind: 'order', id: first, revision: 1730000000000 } as const;
    const delivered = await digitalBrowse(rt, scope, second, target);
    const financialReview = await digitalBrowse(rt, scope, second, target);
    expect(delivered).toMatchObject({
      values: { price: total, quantity: '3', status: 'bot.order.digital_delivered' },
    });
    expect(financialReview).toMatchObject({
      values: { price: total, quantity: '3', status: 'bot.virtual.status_refund_requested' },
    });
    expect(order).toHaveBeenNthCalledWith(1, scope, second, first);
    expect(order).toHaveBeenNthCalledWith(2, scope, second, first);
    expect(enabled).not.toHaveBeenCalled();
  });

  it('requires public conditional choices and explicit acceptance before queueing one owned invoice', async () => {
    const { run, checkout, tap } = checkoutFixture();
    const region = await run({ kind: 'checkout-start', id: first, revision: 3 });
    expect(region).toMatchObject({ key: 'bot.virtual.checkout_field' });
    const acknowledgment = await run(tap(region, 'opt0'));
    expect(acknowledgment).toMatchObject({ key: 'bot.virtual.checkout_field' });
    const preview = await run(tap(acknowledgment, 'ack'));
    expect(preview).toMatchObject({
      key: 'bot.virtual.checkout_preview',
      values: { stars: '5', terms: 'شرایط آزمایشی' },
    });
    expect(checkout.confirm).not.toHaveBeenCalled();

    const buy = tap(preview, 'buy');
    expect(await run(buy, second)).toMatchObject({ key: 'bot.virtual.checkout_unavailable' });
    expect(checkout.confirm).not.toHaveBeenCalled();
    expect(await run(buy)).toMatchObject({
      key: 'bot.virtual.checkout_requested',
      orderId: second,
    });
    expect(await run(buy)).toMatchObject({
      key: 'bot.virtual.checkout_requested',
      orderId: second,
    });
    expect(checkout.confirm).toHaveBeenCalledExactlyOnceWith(
      scope,
      expect.objectContaining({ type: 'SYSTEM_JOB', surface: 'TELEGRAM' }),
      first,
      expect.objectContaining({
        variantId: first,
        expectedRevision: 3,
        expectedForm: { id: second, version: 4 },
        inputs: { region: 'sample', accept: true },
        termsTextHash: 'a'.repeat(64),
      }),
    );
  });

  it('retains the same sealed confirmation when its response is unknown and sales close', async () => {
    const { run, checkout, tap } = checkoutFixture();
    const region = await run({ kind: 'checkout-start', id: first, revision: 3 });
    const acknowledgment = await run(tap(region, 'opt0'));
    const preview = await run(tap(acknowledgment, 'ack'));
    const buy = tap(preview, 'buy');
    checkout.confirm.mockRejectedValueOnce(new Error('synthetic response interrupted'));
    expect(await run(buy)).toMatchObject({ key: 'bot.virtual.checkout_pending' });
    checkout.offer.mockResolvedValue(null);
    expect(await run(buy)).toMatchObject({
      key: 'bot.virtual.checkout_requested',
      orderId: second,
    });
    expect(checkout.confirm).toHaveBeenCalledTimes(2);
    expect(checkout.confirm.mock.calls[0]?.[3]).toEqual(checkout.confirm.mock.calls[1]?.[3]);
  });

  it('refuses a first confirmation when the offer closes or no longer matches the preview', async () => {
    const { run, checkout, tap, offer } = checkoutFixture();
    const region = await run({ kind: 'checkout-start', id: first, revision: 3 });
    const acknowledgment = await run(tap(region, 'opt0'));
    const preview = await run(tap(acknowledgment, 'ack'));
    const buy = tap(preview, 'buy');
    checkout.offer
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...offer, starsAmount: '6' });
    expect(await run(buy)).toMatchObject({ key: 'bot.virtual.checkout_unavailable' });
    expect(await run(buy)).toMatchObject({ key: 'bot.virtual.checkout_unavailable' });
    expect(checkout.confirm).not.toHaveBeenCalled();
  });

  it('prices a typed inventory variant and excludes personal or freely typed fields', () => {
    const { offer } = checkoutFixture();
    const at = new Date('2026-01-01T00:00:00Z');
    const variant = digitalVariantSchema.parse({
      id: first,
      productId: second,
      titleFa: offer.title,
      titleEn: null,
      durationDays: null,
      denomination: null,
      region: null,
      minQuantity: 1,
      maxQuantity: 3,
      price: { amountMinor: '200', currency: 'IRT' },
      fixedStars: '5',
      cost: null,
      form: offer.form,
      availability: { startsAt: null, endsAt: null },
      purchaseLimits: { perCustomer: null },
      policy: { termsFa: offer.terms, warrantyDays: null },
      fulfillmentPlan: {
        strategy: 'INVENTORY',
        revealAfter: 'ALLOCATION',
        steps: [{ kind: 'ALLOCATE_INVENTORY' }],
      },
      createdAt: at.toISOString(),
      status: 'PUBLISHED',
      publishable: true,
      revision: 3,
    });
    expect(digitalTelegramOffer(variant, offer.fields, at, 3)).toMatchObject({
      quantity: 3,
      total: money(600n, 'IRT'),
      starsAmount: '15',
      form: offer.form,
    });
    const privateFields = offer.fields.map((field) => ({
      ...field,
      classification: 'PERSONAL' as const,
    }));
    const textFields = offer.fields.map((field) => ({ ...field, kind: 'SHORT_TEXT' as const }));
    expect(digitalTelegramOffer(variant, privateFields, at, 1)).toBeNull();
    expect(digitalTelegramOffer(variant, textFields, at, 1)).toBeNull();
    expect(digitalTelegramOffer(variant, offer.fields, at, 4)).toBeNull();
  });
});
