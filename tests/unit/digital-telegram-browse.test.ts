import { describe, expect, it, vi } from 'vitest';
import { money, type BotInstanceId, type TenantId } from '@nexa/contracts';
import type { BotRuntime } from '../../apps/api/src/surfaces/telegram/bot-runtime';
import {
  browseList,
  browseOrders,
  browseRecord,
  parseDigitalBrowse,
} from '../../apps/api/src/surfaces/telegram/runtime/digital-browse-callback';
import { digitalBrowse } from '../../apps/api/src/surfaces/telegram/runtime/digital-browse-flow';
import { intentOf } from '../../apps/api/src/surfaces/telegram/runtime/intent-of';

const first = '018f1140-740a-7000-8000-000000000001';
const second = '018f1140-740a-7000-8000-000000000002';
const scope = { tenantId: first as TenantId, botInstanceId: second as BotInstanceId };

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
});
