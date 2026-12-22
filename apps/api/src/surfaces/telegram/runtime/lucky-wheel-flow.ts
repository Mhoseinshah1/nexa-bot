import type { ActorContext, BotInstanceId, TenantContext } from '@nexa/contracts';
import type { CustomerRecord } from '../../../modules/commerce/customers/application/ports.js';
import type {
  TestWheelAward,
  WheelAward,
  WheelConfigRecord,
  WheelCopy,
  WheelServiceOption,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import { WHEEL_TEST_SERVICES } from '../../../modules/commerce/lucky-wheel/application/lucky-wheel-test-adapter.js';
import type { BotRuntime } from '../bot-runtime.js';
import type { BotCommand } from './intents.js';
import { privateChatIdOf } from './intent-of.js';
import { wheelActionOf, type WheelAction } from './lucky-wheel-callback.js';
import { deliverWheel, type WheelReply } from './lucky-wheel-screen.js';
import {
  awardScreen,
  confirmScreen,
  menuScreen,
  noticeScreen,
  prizesScreen,
  spinsScreen,
  turningScreen,
  type AwardFacts,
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
  const now = () => rt.deps.clock.now();
  const award = async (
    awardId: string,
    options: { page?: number; fresh?: boolean; ineligible?: boolean } = {},
  ): Promise<Turn> => {
    const facts = await wheel.liveAward(scope, live, awardId);
    return facts === null
      ? DENIED
      : awardScreen(copy, facts, { page: 0, ...options, test: false, now: now() });
  };

  switch (action.action) {
    case 'MENU': {
      const facts = await wheel.screen(scope, live);
      return facts === null ? DENIED : menuScreen(copy, facts.config, action, facts);
    }
    case 'HISTORY':
    case 'SPINS': {
      const won = action.action === 'HISTORY';
      const awards = await wheel.liveHistory(scope, live, action.page, won);
      if (awards === null) return DENIED;
      return (won ? prizesScreen : spinsScreen)(copy, awards, false, action.page);
    }
    case 'AWARD':
      return award(action.awardId, { page: action.page });
    case 'PICK': {
      const facts = await wheel.liveAward(scope, live, action.awardId);
      if (facts === null) return DENIED;
      const service = facts.services.find(({ id }) => id === action.serviceId);
      return service === undefined
        ? awardScreen(copy, facts, {
            test: false,
            page: 0,
            now: now(),
            ineligible: facts.award.status === 'AWAITING_SERVICE',
          })
        : confirmScreen(copy, facts.award, service, false, now());
    }
    case 'SELECT': {
      const result = await wheel.select(scope, live, action.awardId, action.serviceId);
      return 'award' in result
        ? award(result.award.id, { ineligible: result.outcome === 'INELIGIBLE' })
        : DENIED;
    }
    case 'SPIN': {
      const result = await wheel.spin(scope, live, action.version, action.token);
      if (!('award' in result)) return refused(result.outcome, false);
      const facts = await wheel.screen(scope, live);
      if (facts === null) return DENIED;
      // Not this customer's turn yet: the wheel itself says when it is.
      if (result.outcome === 'WAIT') {
        return menuScreen(copy, facts.config, { test: false, action: 'MENU', odds: false }, facts);
      }
      return spinReply(facts.config, result.award, result.replayed === true, false, (fresh) =>
        award(result.award.id, { fresh }),
      );
    }
  }
}

function refused(outcome: 'DENIED' | 'DISABLED' | 'TABLE_CHANGED', test: boolean): Turn {
  if (outcome === 'DENIED') return DENIED;
  return noticeScreen(
    outcome === 'DISABLED' ? 'bot.wheel.disabled' : 'bot.wheel.table_changed',
    test,
  );
}

/** Synthetic services, named so that nobody can take one for a real one. */
async function testServices(copy: WheelCopy, now: Date): Promise<WheelServiceOption[]> {
  return Promise.all(
    WHEEL_TEST_SERVICES.map(async ({ id, daysLeft, trafficLeftBytes }, index) => ({
      id,
      title: await copy.render('bot.wheel.test_service', { number: index + 1 }),
      expiresAt: new Date(now.getTime() + daysLeft * 86_400_000),
      trafficLeftBytes,
    })),
  );
}

async function testReply(
  rt: BotRuntime,
  scope: TenantContext,
  input: TurnInput,
  action: WheelAction,
): Promise<Turn> {
  const wheel = rt.deps.luckyWheel;
  const copy = rt.deps.luckyWheelCopy?.(scope);
  if (wheel === undefined || copy === undefined) return DENIED;
  const now = rt.deps.clock.now();
  const factsOf = async (award: TestWheelAward | WheelAward): Promise<AwardFacts> => {
    const services = await testServices(copy, now);
    return {
      award,
      services: award.status === 'AWAITING_SERVICE' ? services : [],
      service: services.find(({ id }) => id === award.serviceId) ?? null,
      phase: null,
    };
  };
  const award = async (
    recorded: WheelAward,
    options: { page?: number; fresh?: boolean; ineligible?: boolean } = {},
  ) => awardScreen(copy, await factsOf(recorded), { page: 0, ...options, test: true, now });

  switch (action.action) {
    case 'MENU': {
      const config = await wheel.testScreen(scope, input);
      return config === null
        ? DENIED
        : menuScreen(copy, config, action, { canTest: true, availableInMs: 0, points: null });
    }
    case 'HISTORY':
    case 'SPINS': {
      const won = action.action === 'HISTORY';
      const awards = await wheel.testHistory(scope, input, action.page, won);
      if (awards === null) return DENIED;
      return (won ? prizesScreen : spinsScreen)(copy, awards, true, action.page);
    }
    case 'AWARD': {
      const found = await wheel.testAward(scope, input, action.awardId);
      return found === null ? DENIED : award(found.award, { page: action.page });
    }
    case 'PICK': {
      const found = await wheel.testAward(scope, input, action.awardId);
      if (found === null) return DENIED;
      const { services } = await factsOf(found.award);
      const service = services.find(({ id }) => id === action.serviceId);
      return service === undefined
        ? award(found.award, { ineligible: found.award.status === 'AWAITING_SERVICE' })
        : confirmScreen(copy, found.award, service, true, now);
    }
    case 'SELECT': {
      const result = await wheel.selectTest(scope, input, action.awardId, action.serviceId);
      return 'award' in result
        ? award(result.award, { ineligible: result.outcome === 'INELIGIBLE' })
        : DENIED;
    }
    case 'SPIN': {
      const result = await wheel.spinTest(scope, input, action.version, action.token);
      if (!('award' in result)) return refused(result.outcome, true);
      const config = await wheel.testScreen(scope, input);
      if (config === null) return DENIED;
      return spinReply(config, result.award, result.replayed === true, true, (fresh) =>
        award(result.award, { fresh }),
      );
    }
  }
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
