import { randomUUID } from 'node:crypto';
import {
  money,
  type ActorContext,
  type BotInstanceId,
  type TemplateKey,
  type TemplateValues,
  type TenantContext,
} from '@nexa/contracts';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type {
  WheelAward,
  WheelConfigRecord,
  WheelCopy,
  WheelServiceOption,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import { WHEEL_TEST_SERVICE_ID } from '../../../modules/commerce/lucky-wheel/application/lucky-wheel-test-adapter.js';
import type { BotRuntime } from '../bot-runtime.js';
import type { BotCommand } from './intents.js';
import { privateChatIdOf } from './intent-of.js';
import { wheelActionOf, wheelCallbackData, type WheelAction } from './lucky-wheel-callback.js';
import type { BotTurnResult, PendingReply } from './replies.js';

const pageSize = 8;
const rowsPerMessage = 12;
const num = new Intl.NumberFormat('fa-IR');
const percent = new Intl.NumberFormat('fa-IR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  style: 'percent',
});
const denied = () => reply('error.permission_denied');

function reply(
  key: TemplateKey,
  values: TemplateValues = {},
  buttons: readonly CustomerButton[] = [],
): PendingReply {
  return { key, values, buttons, orderId: null };
}

function button(key: TemplateKey, action: WheelAction, row: number): CustomerButton {
  return { label: { kind: 'TEMPLATE', key }, data: wheelCallbackData(action), row };
}

function menuAction(test: boolean): WheelAction {
  return { test, action: 'MENU', odds: test };
}

async function details(
  copy: WheelCopy,
  award: Pick<WheelAward, 'prize' | 'planSnapshot'>,
): Promise<string> {
  const { prize, planSnapshot } = award;
  switch (prize.kind) {
    case 'WALLET':
      return copy.money(money(BigInt(prize.amountMinor), prize.currency));
    case 'POINTS':
      return copy.render('bot.wheel.points', { points: num.format(prize.points) });
    case 'TIME':
      return copy.days(prize.days);
    case 'VOLUME':
      return copy.bytes(BigInt(prize.volumeBytes));
    case 'VOLUME_TIME':
      return copy.render('bot.wheel.plan_details', {
        volume: copy.bytes(BigInt(prize.volumeBytes)),
        days: copy.days(prize.days),
      });
    case 'NONE':
      return copy.render('bot.wheel.no_prize');
    default:
      return planSnapshot === null
        ? ''
        : copy.render('bot.wheel.plan_details', {
            volume: copy.bytes(BigInt(planSnapshot.trafficBytes)),
            days: copy.days(planSnapshot.durationDays),
          });
  }
}

function statusOf(award: WheelAward, services: readonly WheelServiceOption[]): TemplateKey {
  switch (award.status) {
    case 'AWAITING_SERVICE':
      return services.length === 0 ? 'bot.wheel.no_service' : 'bot.wheel.choose_service';
    case 'DELIVERING':
      return 'bot.wheel.delivering';
    case 'DELIVERED':
      return award.prize.kind === 'NONE' ? 'bot.wheel.no_prize' : 'bot.wheel.delivered';
    case 'NEEDS_ATTENTION':
      return 'bot.wheel.needs_attention';
  }
}

async function menu(
  copy: WheelCopy,
  config: WheelConfigRecord,
  action: Extract<WheelAction, { action: 'MENU' }>,
  options: { canTest: boolean; availableInMs: number; points: string | null },
): Promise<PendingReply> {
  const { test, odds } = action;
  const { availableInMs, canTest, points } = options;
  const enabled = config.publishedVersion !== null && (test || config.enabled);
  const minutes = Math.ceil(availableInMs / 60_000);
  const status = await (config.publishedVersion === null
    ? copy.render('bot.wheel.unpublished')
    : !enabled
      ? copy.render('bot.wheel.disabled')
      : availableInMs > 0
        ? copy.render('bot.wheel.wait', {
            hours: num.format(Math.floor(minutes / 60)),
            minutes: num.format(minutes % 60),
          })
        : copy.render('bot.wheel.ready'));
  const buttons: CustomerButton[] = [];
  const showOdds = config.publishedVersion !== null && (test || odds || config.showPrizePreview);
  if (showOdds && enabled && availableInMs === 0 && config.publishedVersion !== null) {
    buttons.push(
      button(
        'bot.wheel.spin_button',
        {
          test,
          action: 'SPIN',
          version: config.publishedVersion,
          token: randomUUID(),
        },
        buttons.length,
      ),
    );
  }
  if (!showOdds && config.publishedVersion !== null) {
    buttons.push(
      button('bot.wheel.odds_button', { test, action: 'MENU', odds: true }, buttons.length),
    );
  }
  buttons.push(
    button('bot.wheel.history_button', { test, action: 'HISTORY', page: 0 }, buttons.length),
  );
  if (!test && canTest)
    buttons.push(button('bot.wheel.test_button', menuAction(true), buttons.length));

  const main = reply(
    test ? 'bot.wheel.test_menu' : 'bot.wheel.menu',
    {
      status,
      ...(test
        ? {}
        : {
            points:
              points === null
                ? ''
                : await copy.render('bot.wheel.points', { points: num.format(BigInt(points)) }),
          }),
    },
    buttons,
  );
  if (!showOdds) return main;

  const lead: NonNullable<PendingReply['lead']>[number][] = [];
  for (let offset = 0; offset < config.published.length; offset += rowsPerMessage) {
    const rows = (
      await Promise.all(
        config.published
          .slice(offset, offset + rowsPerMessage)
          .map(
            async (prize) =>
              `${prize.title} · ${percent.format(prize.chanceBps / 10_000)}${
                prize.kind === 'NONE'
                  ? ''
                  : ` · ${await details(copy, { prize, planSnapshot: config.publishedPlans[prize.id] ?? null })}`
              }`,
          ),
      )
    ).join('\n');
    lead.push({ kind: 'TEXT', key: 'bot.wheel.odds', values: { rows } });
  }
  return { ...main, lead };
}

function history(awards: readonly WheelAward[], test: boolean, page: number): PendingReply {
  const buttons: CustomerButton[] = awards.slice(0, pageSize).map((award, row) => ({
    row,
    label: { kind: 'TEXT', text: award.prize.title },
    data: wheelCallbackData({ test, action: 'AWARD', awardId: award.id, page: 0 }),
  }));
  if (page > 0)
    buttons.push(
      button(
        'bot.wheel.previous_button',
        { test, action: 'HISTORY', page: page - 1 },
        buttons.length,
      ),
    );
  if (awards.length > pageSize)
    buttons.push(
      button('bot.wheel.next_button', { test, action: 'HISTORY', page: page + 1 }, buttons.length),
    );
  buttons.push(button('bot.wheel.back_button', menuAction(test), buttons.length));
  return reply(
    awards.length === 0
      ? 'bot.wheel.empty_history'
      : test
        ? 'bot.wheel.test_history'
        : 'bot.wheel.history',
    {},
    buttons,
  );
}

async function awardReply(
  copy: WheelCopy,
  award: WheelAward,
  services: readonly WheelServiceOption[],
  test: boolean,
  page: number,
  ineligible: boolean,
): Promise<PendingReply> {
  const buttons: CustomerButton[] = [];
  const from = page * pageSize;
  for (const service of services.slice(from, from + pageSize)) {
    buttons.push({
      label: { kind: 'TEXT', text: service.title },
      row: buttons.length,
      data: wheelCallbackData({ test, action: 'SELECT', awardId: award.id, serviceId: service.id }),
    });
  }
  if (page > 0)
    buttons.push(
      button(
        'bot.wheel.previous_button',
        {
          test,
          action: 'AWARD',
          awardId: award.id,
          page: page - 1,
        },
        buttons.length,
      ),
    );
  if (services.length > from + pageSize)
    buttons.push(
      button(
        'bot.wheel.next_button',
        {
          test,
          action: 'AWARD',
          awardId: award.id,
          page: page + 1,
        },
        buttons.length,
      ),
    );
  buttons.push(
    button('bot.wheel.history_button', { test, action: 'HISTORY', page: 0 }, buttons.length),
  );
  buttons.push(button('bot.wheel.back_button', menuAction(test), buttons.length));
  return reply(
    test ? 'bot.wheel.test_result' : 'bot.wheel.result',
    {
      title: award.prize.title,
      details: award.prize.kind === 'NONE' ? '' : await details(copy, award),
      status: await copy.render(ineligible ? 'bot.wheel.ineligible' : statusOf(award, services)),
    },
    buttons,
  );
}

type TurnInput = { readonly actor: ActorContext; readonly telegramUserId: string };

export async function liveTurn(
  rt: BotRuntime,
  scope: TenantContext,
  input: TurnInput,
  customer: CustomerRecord,
  update: unknown,
): Promise<PendingReply> {
  const wheel = rt.deps.luckyWheel;
  const copy = rt.deps.luckyWheelCopy?.(scope);
  if (wheel === undefined || copy === undefined) return denied();
  const action = wheelActionOf(update) ?? { test: false, action: 'MENU', odds: false };
  if (action.test) return denied();
  const live = { ...input, customerId: customer.id };
  if (action.action === 'MENU') {
    const screen = await wheel.screen(scope, live);
    return screen === null ? denied() : menu(copy, screen.config, action, screen);
  }
  if (action.action === 'HISTORY') {
    const awards = await wheel.liveHistory(scope, live, action.page);
    return awards === null ? denied() : history(awards, false, action.page);
  }
  if (action.action === 'AWARD') {
    const result = await wheel.liveAward(scope, live, action.awardId);
    return result === null
      ? denied()
      : awardReply(copy, result.award, result.services, false, action.page, false);
  }
  const result =
    action.action === 'SPIN'
      ? await wheel.spin(scope, live, action.version, action.token)
      : await wheel.select(scope, live, action.awardId, action.serviceId);
  if (!('award' in result)) return refusedResult(result.outcome, false);
  const screen = await wheel.liveAward(scope, live, result.award.id);
  if (screen === null) return denied();
  return awardReply(copy, screen.award, screen.services, false, 0, result.outcome === 'INELIGIBLE');
}

function refusedResult(outcome: 'DENIED' | 'DISABLED' | 'TABLE_CHANGED', test: boolean) {
  if (outcome === 'DENIED') return denied();
  return reply(outcome === 'DISABLED' ? 'bot.wheel.disabled' : 'bot.wheel.table_changed', {}, [
    button('bot.wheel.back_button', menuAction(test), 0),
  ]);
}

async function testReply(
  rt: BotRuntime,
  scope: TenantContext,
  input: TurnInput,
  action: WheelAction,
): Promise<PendingReply> {
  const wheel = rt.deps.luckyWheel;
  const copy = rt.deps.luckyWheelCopy?.(scope);
  if (wheel === undefined || copy === undefined) return denied();
  if (action.action === 'MENU') {
    const config = await wheel.testScreen(scope, input);
    return config === null
      ? denied()
      : menu(copy, config, action, { canTest: true, availableInMs: 0, points: null });
  }
  if (action.action === 'HISTORY') {
    const awards = await wheel.testHistory(scope, input, action.page);
    return awards === null ? denied() : history(awards, true, action.page);
  }
  const result =
    action.action === 'SPIN'
      ? await wheel.spinTest(scope, input, action.version, action.token)
      : action.action === 'SELECT'
        ? await wheel.selectTest(scope, input, action.awardId, action.serviceId)
        : await wheel.testAward(scope, input, action.awardId);
  if (result === null) return denied();
  if (!('award' in result)) return refusedResult(result.outcome, true);
  const services =
    result.award.status === 'AWAITING_SERVICE'
      ? [{ id: WHEEL_TEST_SERVICE_ID, title: await copy.render('bot.wheel.test_service') }]
      : [];
  return awardReply(
    copy,
    result.award,
    services,
    true,
    0,
    'outcome' in result && result.outcome === 'INELIGIBLE',
  );
}

/** Enter before customer resolution so staff tests cannot create or update customer records. */
export async function isolatedTestTurn(
  rt: BotRuntime,
  scope: TenantContext,
  command: BotCommand,
  input: TurnInput & { botInstanceId: BotInstanceId; update: unknown },
  action: WheelAction,
): Promise<BotTurnResult> {
  const base = { intent: 'LUCKY_WHEEL', arrival: null, customerId: null, orderId: null } as const;
  const chatId = privateChatIdOf(input.update);
  if (chatId === null) return { ...base, replyKey: null, sent: 'NOT_ATTEMPTED' };
  const rendered = await testReply(rt, scope, input, action);
  if (rendered.key === null) return { ...base, replyKey: null, sent: 'NOT_ATTEMPTED' };
  for (const lead of rendered.lead ?? []) {
    if (lead.kind !== 'TEXT') continue;
    const sent = await rt.deps.messenger.send(scope, {
      chatId,
      templateKey: lead.key,
      values: lead.values,
      botInstanceId: input.botInstanceId,
    });
    if (sent.outcome !== 'DELIVERED') {
      await rt.stopSpinner(scope, command, input.botInstanceId);
      return { ...base, replyKey: lead.key, sent: sent.outcome };
    }
  }
  const sent = await rt.deps.messenger.send(scope, {
    chatId,
    templateKey: rendered.key,
    values: rendered.values,
    botInstanceId: input.botInstanceId,
    buttons: rendered.buttons,
  });
  await rt.stopSpinner(scope, command, input.botInstanceId);
  return { ...base, replyKey: rendered.key, sent: sent.outcome };
}
