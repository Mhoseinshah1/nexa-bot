import type { ActorContext, BotInstanceId, TenantContext } from '@nexa/contracts';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type { LuckyWheelService } from '../../../modules/commerce/lucky-wheel/application/lucky-wheel.service.js';
import type {
  WheelAward,
  WheelConfigRecord,
  WheelCopy,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import type { BotRuntime } from '../bot-runtime.js';
import type { BotCommand } from './intents.js';
import { privateChatIdOf } from './intent-of.js';
import { wheelActionOf, type WheelAction } from './lucky-wheel-callback.js';
import { deliverWheel, type WheelReply } from './lucky-wheel-screen.js';
import {
  awardScreen,
  chooseScreen,
  confirmScreen,
  leaveScreen,
  menuScreen,
  noticeScreen,
  turningScreen,
  type AwardFacts,
  type MenuFacts,
} from './lucky-wheel-view.js';
import type { BotTurnResult, PendingReply } from './replies.js';

/** Not a wheel screen: it goes out as a message of its own and leaves the wheel as it is. */
const DENIED = { key: 'error.permission_denied', values: {}, buttons: [], orderId: null } as const;
type Turn = WheelReply | typeof DENIED;
const isWheel = (reply: Turn): reply is WheelReply => 'wheel' in reply;
type TurnInput = { readonly actor: ActorContext; readonly telegramUserId: string };

/**
 * A spin's reply: the recorded result, and in front of it the turning wheel when this tap is the
 * one that spun. The award was committed — and a wallet or points reward already paid — before
 * anything here runs, so no animation can change it, repeat it or lose it.
 */
async function spinReply(
  config: Pick<WheelConfigRecord, 'animationMs'>,
  award: WheelAward,
  replayed: boolean,
  test: boolean,
  result: (fresh: boolean) => Promise<Turn>,
): Promise<Turn> {
  const reply = await result(true);
  if (!isWheel(reply)) return reply;
  if (replayed) return { ...reply, wheel: { ...reply.wheel, replayed: true } };
  return {
    ...reply,
    wheel: {
      ...reply.wheel,
      spin: {
        ms: config.animationMs,
        turning: turningScreen(award.id, test),
        reveal: async () => {
          const later = await result(true);
          return isWheel(later) ? later : reply;
        },
      },
    },
  };
}

/** The same screens over either side: what a customer's tap does, or what a simulated one would. */
interface WheelSide {
  readonly test: boolean;
  readonly facts: (awardId: string) => Promise<AwardFacts | null>;
  readonly menu: () => Promise<{
    readonly config: WheelConfigRecord;
    readonly unclaimed: WheelAward | null;
    readonly menu: MenuFacts;
  } | null>;
  readonly spin: (version: number, token: string) => ReturnType<LuckyWheelService['spin']>;
  readonly select: (awardId: string, serviceId: string) => ReturnType<LuckyWheelService['select']>;
  readonly forfeit: (awardId: string) => ReturnType<LuckyWheelService['forfeit']>;
}

async function wheelTurn(
  copy: WheelCopy,
  now: Date,
  side: WheelSide,
  action: WheelAction,
): Promise<Turn> {
  const { test } = side;
  const award = async (awardId: string, fresh = false): Promise<Turn> => {
    const facts = await side.facts(awardId);
    return facts === null ? DENIED : awardScreen(copy, facts, { test, fresh });
  };
  /** The list; or, once the reward waits for no choice, how it stands. */
  const choose = async (awardId: string, page: number, ineligible = false): Promise<Turn> => {
    const facts = await side.facts(awardId);
    if (facts === null) return DENIED;
    return facts.award.status === 'AWAITING_SERVICE'
      ? chooseScreen(copy, facts, { test, page, now, ineligible })
      : awardScreen(copy, facts, { test });
  };
  const menu = async (asked: Extract<WheelAction, { action: 'MENU' }>): Promise<Turn> => {
    const facts = await side.menu();
    if (facts === null) return DENIED;
    return facts.unclaimed === null
      ? menuScreen(copy, facts.config, { ...asked, test }, facts.menu)
      : award(facts.unclaimed.id);
  };
  const home = { test, action: 'MENU', odds: false } as const;

  switch (action.action) {
    case 'MENU':
      return menu(action);
    case 'AWARD':
      return award(action.awardId);
    case 'CHOOSE':
      return choose(action.awardId, action.page);
    case 'LEAVE': {
      const facts = await side.facts(action.awardId);
      if (facts === null) return DENIED;
      return facts.award.status === 'AWAITING_SERVICE'
        ? leaveScreen(copy, facts.award, test)
        : menu(home);
    }
    case 'FORFEIT': {
      const result = await side.forfeit(action.awardId);
      if (!('award' in result)) return DENIED;
      // Claimed in the meantime: it is not lost, and the screen says where it is.
      return result.outcome === 'KEPT' ? award(result.award.id) : menu(home);
    }
    case 'PICK': {
      const facts = await side.facts(action.awardId);
      if (facts === null) return DENIED;
      const service = facts.services.find(({ id }) => id === action.serviceId);
      return service === undefined
        ? choose(action.awardId, 0, true)
        : confirmScreen(copy, facts.award, service, test, now);
    }
    case 'SELECT': {
      const result = await side.select(action.awardId, action.serviceId);
      if (!('award' in result)) return DENIED;
      return choose(result.award.id, 0, true);
    }
    case 'SPIN': {
      const result = await side.spin(action.version, action.token);
      if (!('award' in result)) return refused(result.outcome, test);
      if (result.outcome === 'UNCLAIMED') return award(result.award.id);
      const facts = await side.menu();
      if (facts === null) return DENIED;
      // Not this customer's turn yet: the wheel itself says when it is.
      if (result.outcome === 'WAIT') return menuScreen(copy, facts.config, home, facts.menu);
      return spinReply(facts.config, result.award, result.replayed === true, test, (fresh) =>
        award(result.award.id, fresh),
      );
    }
  }
}

export async function liveTurn(
  rt: BotRuntime,
  scope: TenantContext,
  input: TurnInput,
  customer: CustomerRecord,
  update: unknown,
): Promise<PendingReply> {
  const wheel = rt.deps.luckyWheel;
  const copy = rt.deps.luckyWheelCopy?.(scope);
  if (wheel === undefined || copy === undefined) return DENIED;
  const action = wheelActionOf(update) ?? { test: false, action: 'MENU', odds: false };
  if (action.test) return DENIED;
  const live = { ...input, customerId: customer.id };
  return wheelTurn(
    copy,
    rt.deps.clock.now(),
    {
      test: false,
      facts: (awardId) => wheel.liveAward(scope, live, awardId),
      menu: async () => {
        const facts = await wheel.screen(scope, live);
        return facts === null
          ? null
          : { config: facts.config, unclaimed: facts.unclaimed, menu: facts };
      },
      spin: (version, token) => wheel.spin(scope, live, version, token),
      select: (awardId, serviceId) => wheel.select(scope, live, awardId, serviceId),
      forfeit: (awardId) => wheel.forfeit(scope, live, awardId),
    },
    action,
  );
}

const REFUSED = {
  DISABLED: 'bot.wheel.disabled',
  PAUSED: 'bot.wheel.paused',
  TABLE_CHANGED: 'bot.wheel.table_changed',
} as const;

function refused(outcome: 'DENIED' | keyof typeof REFUSED, test: boolean): Turn {
  return outcome === 'DENIED' ? DENIED : noticeScreen(REFUSED[outcome], test);
}

/**
 * An administrator's simulated run: the customer's own screens and words, over the simulation's own
 * records. `isolatedTestTurn` says that it is one, in a message beside them.
 */
async function testReply(
  rt: BotRuntime,
  scope: TenantContext,
  input: TurnInput,
  action: WheelAction,
): Promise<Turn> {
  const wheel = rt.deps.luckyWheel;
  const copy = rt.deps.luckyWheelCopy?.(scope);
  if (wheel === undefined || copy === undefined) return DENIED;
  return wheelTurn(
    copy,
    rt.deps.clock.now(),
    {
      test: true,
      facts: (awardId) => wheel.testAward(scope, input, awardId),
      menu: async () => {
        const facts = await wheel.testScreen(scope, input);
        return facts === null
          ? null
          : {
              ...facts,
              menu: { canTest: true, availableInMs: 0, points: null, paused: false },
            };
      },
      spin: (version, token) => wheel.spinTest(scope, input, version, token),
      select: (awardId, serviceId) => wheel.selectTest(scope, input, awardId, serviceId),
      forfeit: (awardId) => wheel.forfeitTest(scope, input, awardId),
    },
    action,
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
  const reply = await testReply(rt, scope, input, action);
  if (isWheel(reply) && action.action === 'MENU' && action.entering === true) {
    // Said outside the wheel, whose own screens are exactly the customer's.
    await rt.deps.messenger.send(scope, {
      chatId,
      templateKey: 'bot.wheel.test_mode',
      values: {},
      botInstanceId: input.botInstanceId,
    });
  }
  const { key, sent } = isWheel(reply)
    ? await deliverWheel(rt.deps, rt.wheelReveals, scope, input, reply)
    : {
        key: reply.key,
        sent: (
          await rt.deps.messenger.send(scope, {
            chatId,
            templateKey: reply.key,
            values: reply.values,
            botInstanceId: input.botInstanceId,
          })
        ).outcome,
      };
  await rt.stopSpinner(scope, command, input.botInstanceId);
  return { ...base, replyKey: key, sent };
}
