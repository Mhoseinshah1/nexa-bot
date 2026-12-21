import {
  RESELLER_WEB_CALLBACK,
  type ActorContext,
  type BotInstanceId,
  type TenantContext,
} from '@nexa/contracts';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { BotRuntime } from '../bot-runtime.js';
import { inlineLabel } from '../../../modules/commerce/messaging/application/inline-buttons.js';
import { MAIN_MENU_CALLBACK_DATA } from './callbacks.js';
import { mainMenuButton } from './keyboards.js';
import { inPlace, type PendingReply } from './replies.js';

/**
 * PR-4 «ورود به پنل وب»: the reseller panel's way in from the bot.
 *
 * `openButton` is drawn on the reseller section's own page (`panelHome`) and the wallet summary, only while the `reseller_web_panel` flag is on
 * and the customer is an ACTIVE reseller — read when the screen is drawn. The tap is decided
 * again on the server (`ResellerWebAccessService.issueLink`): a link is issued only if every
 * rule still holds, and the message carries it as a URL button, never as text in a log.
 */
export async function openButton(
  rt: BotRuntime,
  scope: TenantContext,
  customer: CustomerRecord,
): Promise<CustomerButton[]> {
  const access = rt.deps.resellerWeb;
  if (access === undefined) return [];
  if (!(await access.offered(scope, customer.id))) return [];
  return [{ ...inlineLabel('reseller_web.open'), data: RESELLER_WEB_CALLBACK }];
}

/**
 * The reseller section of an ACTIVE reseller, or null for anybody else: their welcome, and the way
 * into the panel while it is open. The login itself is only ever the tap's (`issueLink`): drawing
 * this screen creates no link.
 */
export async function panelHome(
  rt: BotRuntime,
  scope: TenantContext,
  customer: CustomerRecord,
): Promise<PendingReply | null> {
  const active = await rt.deps.resellerWeb?.isActiveReseller(scope, customer.id);
  if (active !== true) return null;
  const open = await openButton(rt, scope, customer);
  return open.length > 0
    ? {
        key: 'bot.reseller_web.home',
        values: {},
        buttons: [...open, mainMenuButton()],
        orderId: null,
      }
    : // The panel is switched off for this installation; the standing is not.
      { key: 'bot.reseller_request.already_reseller', values: {}, buttons: [], orderId: null };
}

/**
 * Whether the tapped message is the panel's own — nothing on it but the login and the way back —
 * so it can become the link, or a fresh one. The wallet summary carries the same login button
 * beside its own actions, and keeps them: there the link is a message of its own.
 */
function isPanelMessage(update: unknown): boolean {
  const keyboard = (
    update as {
      callback_query?: {
        message?: {
          reply_markup?: { inline_keyboard?: { callback_data?: unknown; url?: unknown }[][] };
        };
      };
    } | null
  )?.callback_query?.message?.reply_markup?.inline_keyboard;
  return (
    keyboard !== undefined &&
    keyboard
      .flat()
      .every(
        ({ callback_data: data, url }) =>
          url !== undefined || data === RESELLER_WEB_CALLBACK || data === MAIN_MENU_CALLBACK_DATA,
      )
  );
}

/** The tap: a fresh one-time link, or the reason there is none. */
export async function issueLink(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  botInstanceId: BotInstanceId,
  update?: unknown,
): Promise<PendingReply> {
  const placed = isPanelMessage(update) ? inPlace : (reply: PendingReply) => reply;
  const access = rt.deps.resellerWeb;
  const outcome =
    access === undefined
      ? ({ kind: 'UNAVAILABLE' } as const)
      : await access.issueLink(scope, actor, { customerId: customer.id, botInstanceId });
  if (outcome.kind === 'ISSUED') {
    return placed({
      key: 'bot.reseller_web.link',
      values: { minutes: outcome.minutes },
      buttons: [
        { ...inlineLabel('reseller_web.link'), url: outcome.url },
        { ...inlineLabel('reseller_web.renew'), data: RESELLER_WEB_CALLBACK },
        mainMenuButton(),
      ],
      orderId: null,
    });
  }
  return placed({
    key:
      outcome.kind === 'RATE_LIMITED'
        ? 'bot.reseller_web.link_rate_limited'
        : 'bot.reseller_web.unavailable',
    values: {},
    buttons: [mainMenuButton()],
    orderId: null,
  });
}
