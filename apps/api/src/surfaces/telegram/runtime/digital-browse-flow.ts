import type { OrderState, TemplateKey, TenantContext } from '@nexa/contracts';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { DigitalPage } from '../../../modules/commerce/digital-catalog/application/digital-telegram-reader.js';
import type { BotRuntime } from '../bot-runtime.js';
import {
  browseList,
  browseOrders,
  browseRecord,
  type DigitalBrowseTarget,
} from './digital-browse-callback.js';
import { mainMenuButton } from './keyboards.js';
import type { PendingReply } from './replies.js';

const root = browseList('c', null, null);
const labels: Readonly<Record<OrderState, TemplateKey>> = {
  DRAFT: 'bot.virtual.status_other',
  AWAITING_PAYMENT: 'bot.virtual.status_pending',
  PAID: 'bot.virtual.status_paid',
  CANCELLED: 'bot.virtual.status_cancelled',
  EXPIRED: 'bot.virtual.status_expired',
  REFUNDED: 'bot.virtual.status_refunded',
};

function navigation(key: TemplateKey, data: string): CustomerButton {
  return { label: { kind: 'TEMPLATE', key }, data };
}

function screen(key: TemplateKey, buttons: readonly CustomerButton[] = []): PendingReply {
  return { key, values: {}, buttons: [...buttons, mainMenuButton()], orderId: null, edit: true };
}

function list<T extends { title: string }>(
  key: TemplateKey,
  data: DigitalPage<T>,
  callback: (row: T) => string,
  next: (id: string) => string,
  tail: readonly CustomerButton[],
) {
  const buttons: CustomerButton[] = data.items.map((row) => ({
    label: { kind: 'TEXT', text: row.title },
    data: callback(row),
  }));
  if (data.next !== null) buttons.push(navigation('bot.catalog.next_page_button', next(data.next)));
  return screen(data.items.length === 0 ? 'bot.virtual.empty' : key, [...buttons, ...tail]);
}

export async function digitalBrowse(
  rt: BotRuntime,
  scope: TenantContext,
  customerId: string,
  target: DigitalBrowseTarget,
): Promise<PendingReply> {
  const reader = rt.deps.digitalTelegramReader;
  if (reader === undefined || scope.botInstanceId === null) return screen('bot.virtual.closed');
  const catalogue = target.kind !== 'orders' && target.kind !== 'order';
  if (catalogue && !(await reader.enabled(scope))) return screen('bot.virtual.closed');

  const home = navigation('bot.menu.virtual_catalog', root);
  switch (target.kind) {
    case 'categories': {
      const parent = target.parent;
      const data = await reader.categories(scope, parent, target.after);
      const tail =
        parent === null
          ? []
          : [navigation('bot.virtual.products', browseList('p', parent, null)), home];
      return list(
        'bot.virtual.catalog',
        data,
        (row) => browseList('c', row.id, null),
        (id) => browseList('c', parent, id),
        tail,
      );
    }
    case 'products': {
      const parent = target.parent;
      if (parent === null) return screen('bot.virtual.stale', [home]);
      return list(
        'bot.virtual.products',
        await reader.products(scope, parent, target.after),
        (row) => browseList('v', row.id, null),
        (id) => browseList('p', parent, id),
        [home],
      );
    }
    case 'variants': {
      const parent = target.parent;
      if (parent === null) return screen('bot.virtual.stale', [home]);
      return list(
        'bot.virtual.variants',
        await reader.variants(scope, parent, target.after),
        (row) => browseRecord('i', row.id, row.revision),
        (id) => browseList('v', parent, id),
        [home],
      );
    }
    case 'variant': {
      // A stale revision never authorizes or previews old terms; the current row supplies the screen.
      const current = await reader.variant(scope, target.id);
      if (current === null) return screen('bot.virtual.stale', [home]);
      return {
        ...screen('bot.virtual.variant', [home]),
        values: { title: current.title, price: current.price },
      };
    }
    case 'orders':
      return list(
        'bot.virtual.orders',
        await reader.orders(scope, customerId, target.after),
        (row) => browseRecord('o', row.id, row.revision),
        browseOrders,
        target.after === null ? [] : [navigation('bot.menu.virtual_orders', browseOrders())],
      );
    case 'order': {
      const back = navigation('bot.menu.virtual_orders', browseOrders());
      const current = await reader.order(scope, customerId, target.id);
      if (current === null) return screen('bot.virtual.stale', [back]);
      const statusKey =
        current.state === 'PAID' && current.fulfillment === 'DELIVERED'
          ? 'bot.order.digital_delivered'
          : current.state === 'PAID' && current.fulfillment === 'REFUND_REQUESTED'
            ? 'bot.virtual.status_refund_requested'
            : labels[current.state];
      const status = await rt.deps.digitalBrowseText?.(scope, statusKey);
      if (status === undefined) return screen('bot.virtual.stale', [back]);
      return {
        ...screen('bot.virtual.order', [back]),
        values: {
          title: current.title,
          quantity: String(current.quantity),
          price: current.total,
          status,
        },
      };
    }
  }
}
