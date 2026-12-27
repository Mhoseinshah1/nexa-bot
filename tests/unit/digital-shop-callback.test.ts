import { describe, expect, it } from 'vitest';
import {
  parseShopCallback,
  shopCallbackData,
  type ShopAction,
} from '../../apps/api/src/surfaces/telegram/runtime/digital-shop-callback';

const id = '0190f8a4-7c1e-7d3a-8b2f-1a2b3c4d5e6f';

describe('digital shop callback data', () => {
  const actions: ShopAction[] = [
    { action: 'HOME' },
    { action: 'LIST', categoryId: null, after: null },
    { action: 'LIST', categoryId: id, after: `100000|${id}` },
    { action: 'PRODUCT', productId: id },
    { action: 'VARIANT', variantId: id, quantity: 100_000 },
    {
      action: 'BUY',
      variantId: id,
      quantity: 100_000,
      revision: 2_147_483_647,
      drawn: 4_102_444_800,
    },
    {
      action: 'BUY',
      variantId: id,
      quantity: 100_000,
      revision: 2_147_483_647,
      drawn: 4_102_444_800,
      offer: 'a12b3456789c',
    },
    { action: 'ORDERS', after: null },
    { action: 'ORDERS', after: `2026-12-24T10:11:12.123456Z|${id}` },
    { action: 'ORDER', orderId: id },
    { action: 'CANCEL_ASK', orderId: id },
    { action: 'CANCEL', orderId: id },
    { action: 'REFUND_ASK', orderId: id },
    { action: 'REFUND', orderId: id, reason: 'mistake' },
    {
      action: 'STARS_WALLET_CONSENT',
      orderId: id,
      providerRefundId: '0190f8a5-c1ab-7d3a-8b2f-1a2b3c4d5e6f',
    },
  ];

  it.each(actions)('reads back what it wrote within Telegram’s 64 bytes: %o', (action) => {
    const data = shopCallbackData(action);
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(parseShopCallback(data)).toEqual(action);
  });

  it.each([
    '',
    'ds',
    'ds:h:1',
    'ds:p:short',
    'ds:v:AZD4pHwefTqLLxorPE1ebw',
    'ds:b:AZD4pHwefTqLLxorPE1ebw:1:1',
    'ds:b:AZD4pHwefTqLLxorPE1ebw:1:1:1:not-a-quote',
    'ds:q:AZD4pHwefTqLLxorPE1ebw:9',
    'ds:f:AZD4pHwefTqLLxorPE1ebw',
    'ds:i:AZD4pHwefTqLLxorPE1ebw:extra',
    'ds:v:AZD4pHwefTqLLxorPE1ebw:-1',
    'wl:m',
  ])('refuses %s', (data) => {
    expect(parseShopCallback(data)).toBeNull();
  });
});
