import { randomUUID } from 'node:crypto';
import {
  money,
  type InlineButtonKey,
  type TemplateKey,
  type TemplateValues,
  type TenantMediaPurpose,
} from '@nexa/contracts';
import { inlineLabel } from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import { isPlanPrize } from '../../../modules/commerce/lucky-wheel/domain/draw.js';
import { hasLimits } from '../../../modules/commerce/lucky-wheel/domain/economics.js';
import type {
  WheelAward,
  WheelConfigRecord,
  WheelCopy,
  WheelDeliveryPhase,
  WheelServiceOption,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import { wheelCallbackData, type WheelAction } from './lucky-wheel-callback.js';
import type { WheelPresentation, WheelReply } from './lucky-wheel-screen.js';
import { serviceListButton } from './service-card-flow.js';

/** What the customer reads on the wheel's one message. Decides nothing and writes nothing. */

const DAY_MS = 86_400_000;
const SERVICES_PER_PAGE = 8;
/** An odds page also has to fit under a picture, whose caption holds 1024 characters. */
const ODDS_ROWS = 12;
const ODDS_CHARS = 640;
const num = new Intl.NumberFormat('fa-IR');
const percent = new Intl.NumberFormat('fa-IR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  style: 'percent',
});

function screen(
  key: TemplateKey,
  values: TemplateValues,
  buttons: readonly CustomerButton[],
  wheel: WheelPresentation = { art: [] },
): WheelReply {
  return { key, values, buttons, orderId: null, wheel };
}

/** Buttons in rows of their own, in the order they are added. */
function keyboard() {
  const buttons: CustomerButton[] = [];
  return {
    buttons,
    add(key: InlineButtonKey, action: WheelAction) {
      buttons.push({ ...inlineLabel(key), data: wheelCallbackData(action), row: buttons.length });
    },
    /** The service's own row in the customer's service list, which here chooses it. */
    addService(service: WheelServiceOption, now: Date, action: WheelAction) {
      buttons.push({
        ...serviceListButton(service.listed, now),
        data: wheelCallbackData(action),
        row: buttons.length,
      });
    },
  };
}

const home = (test: boolean): WheelAction => ({ test, action: 'MENU', odds: false });

export function noticeScreen(key: TemplateKey, test: boolean): WheelReply {
  const keys = keyboard();
  keys.add('wheel.back', home(test));
  return screen(key, {}, keys.buttons);
}

export async function rewardText(
  copy: WheelCopy,
  { prize, planSnapshot }: Pick<WheelAward, 'prize' | 'planSnapshot'>,
): Promise<string> {
  switch (prize.kind) {
    case 'WALLET':
      return copy.money(money(BigInt(prize.amountMinor), prize.currency));
    case 'POINTS':
      return copy.render('bot.wheel.points_won', { points: num.format(prize.points) });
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
      return '';
    default:
      return planSnapshot === null
        ? ''
        : copy.render('bot.wheel.plan_details', {
            volume: copy.bytes(BigInt(planSnapshot.trafficBytes)),
            days: copy.days(planSnapshot.durationDays),
          });
  }
}

/** "3 days" under a prize already titled "3 days free" says nothing new. */
function repeats(prize: WheelAward['prize'], details: string): boolean {
  const plain = (text: string) =>
    text
      .normalize('NFKC')
      .replace(/[\u06f0-\u06f9]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
      .replace(/[\s\u200c\u200e\u200f\u066c,]/gu, '');
  return plain(prize.title).includes(plain(details));
}

/** The amount, unless there is none or the title already says it. */
async function amountBeside(
  copy: WheelCopy,
  award: Pick<WheelAward, 'prize' | 'planSnapshot'>,
): Promise<string | null> {
  const details = await rewardText(copy, award);
  return details === '' || repeats(award.prize, details) ? null : details;
}

/** The published table, every row of it, as pages of text. */
export async function oddsPages(copy: WheelCopy, config: WheelConfigRecord): Promise<string[]> {
  const pages: string[] = [];
  let rows: string[] = [];
  let length = 0;
  for (const prize of config.published) {
    const details = await amountBeside(copy, {
      prize,
      planSnapshot: config.publishedPlans[prize.id] ?? null,
    });
    const row = [
      prize.title,
      percent.format(prize.chanceBps / 10_000),
      ...(details === null ? [] : [details]),
    ].join(' · ');
    if (rows.length === ODDS_ROWS || (rows.length > 0 && length + row.length > ODDS_CHARS)) {
      pages.push(rows.join('\n'));
      rows = [];
      length = 0;
    }
    rows.push(row);
    length += row.length + 1;
  }
  if (rows.length > 0) pages.push(rows.join('\n'));
  return pages;
}

export interface MenuFacts {
  readonly canTest: boolean;
  readonly availableInMs: number;
  readonly points: string | null;
  /** A prize of the table cannot be given just now, so the wheel takes no spin. */
  readonly paused: boolean;
}

/** The wheel's own page, or one page of its odds. */
export async function menuScreen(
  copy: WheelCopy,
  config: WheelConfigRecord,
  action: Extract<WheelAction, { action: 'MENU' }>,
  { canTest, availableInMs, points, paused }: MenuFacts,
): Promise<WheelReply> {
  const { test } = action;
  const version = config.publishedVersion;
  const pages = version === null ? [] : await oddsPages(copy, config);
  const maySpin = version !== null && (test || config.enabled) && availableInMs === 0 && !paused;
  const keys = keyboard();
  const spin = () => {
    if (maySpin) keys.add('wheel.spin', { test, action: 'SPIN', version, token: randomUUID() });
  };

  if (action.odds && pages.length > 0) {
    // A page of a table published since then is its last page, not an error.
    const page = Math.min(action.page ?? 0, pages.length - 1);
    spin();
    if (page > 0) keys.add('wheel.previous', { ...action, page: page - 1 });
    if (page < pages.length - 1) keys.add('wheel.next', { ...action, page: page + 1 });
    keys.add('wheel.back', home(test));
    return screen(
      'bot.wheel.odds',
      {
        rows: pages[page] ?? '',
        ...(config.budget !== null || config.published.some(hasLimits)
          ? { note: await copy.render('bot.wheel.odds_quota') }
          : {}),
        ...(pages.length === 1
          ? {}
          : {
              page: await copy.render('bot.wheel.page', {
                page: page + 1,
                pages: pages.length,
              }),
            }),
      },
      keys.buttons,
      { art: ['WHEEL_ODDS', 'WHEEL_HOME'] },
    );
  }

  /*
   * The odds are shown before a spin is offered, as they always were: either here, when they are
   * switched on for this page and fit on it whole, or on their own page, where the button is.
   */
  const preview = config.showPrizePreview && pages.length === 1 ? pages[0] : undefined;
  if (preview !== undefined) spin();
  if (version !== null) keys.add('wheel.odds', { test, action: 'MENU', odds: true });
  if (!test && canTest) {
    keys.add('wheel.test', { test: true, action: 'MENU', odds: false, entering: true });
  }

  const minutes = Math.ceil(availableInMs / 60_000);
  const status =
    version === null
      ? await copy.render('bot.wheel.unpublished')
      : !test && !config.enabled
        ? await copy.render('bot.wheel.disabled')
        : availableInMs > 0
          ? await copy.render('bot.wheel.wait', {
              hours: num.format(Math.floor(minutes / 60)),
              minutes: num.format(minutes % 60),
            })
          : await copy.render(paused ? 'bot.wheel.paused' : 'bot.wheel.ready');
  return screen(
    'bot.wheel.menu',
    {
      status,
      ...(points === null
        ? {}
        : {
            points: await copy.render('bot.wheel.points', { points: num.format(BigInt(points)) }),
          }),
      ...(preview === undefined
        ? {}
        : { preview: await copy.render('bot.wheel.odds', { rows: preview }) }),
    },
    keys.buttons,
    { art: ['WHEEL_HOME'] },
  );
}

/** Its name, the days and the traffic left: enough to tell one's own services apart. */
export async function serviceLabel(
  copy: WheelCopy,
  service: WheelServiceOption,
  now: Date,
): Promise<string> {
  const left = [
    ...(service.expiresAt === null
      ? []
      : [
          copy.days(Math.max(0, Math.ceil((service.expiresAt.getTime() - now.getTime()) / DAY_MS))),
        ]),
    ...(service.trafficLeftBytes === null ? [] : [copy.bytes(service.trafficLeftBytes)]),
  ];
  return [
    service.title,
    ...(await Promise.all(left.map((amount) => copy.render('bot.wheel.left', { amount })))),
  ].join(' · ');
}

export interface AwardFacts {
  readonly award: WheelAward;
  /** Where this reward can go now; empty unless it waits for that choice. */
  readonly services: readonly WheelServiceOption[];
  /** Where it went, or is going. */
  readonly service: WheelServiceOption | null;
  readonly phase: WheelDeliveryPhase | null;
}

const PHASE = {
  QUEUED: 'bot.wheel.progress_queued',
  WORKING: 'bot.wheel.progress_working',
  UNCERTAIN: 'bot.wheel.progress_uncertain',
} as const satisfies Record<WheelDeliveryPhase, TemplateKey>;

async function statusText(copy: WheelCopy, facts: AwardFacts, reward: string): Promise<string> {
  const { award, service } = facts;
  switch (award.status) {
    case 'AWAITING_SERVICE':
      return facts.services.length === 0
        ? copy.render('bot.wheel.no_service')
        : copy.render('bot.wheel.claim', { reward });
    case 'FORFEITED':
      return copy.render('bot.wheel.forfeited');
    case 'DELIVERING':
      return copy.render('bot.wheel.delivering', {
        progress: await copy.render(PHASE[facts.phase ?? 'WORKING']),
      });
    case 'NEEDS_ATTENTION':
      return copy.render(
        award.resolution === 'CLOSED'
          ? 'bot.wheel.closed'
          : award.resolution === 'DELIVERED_BY_HAND'
            ? 'bot.wheel.delivered'
            : 'bot.wheel.needs_attention',
      );
    case 'DELIVERED':
      if (award.prize.kind === 'NONE') return copy.render('bot.wheel.no_prize');
      return copy.render('bot.wheel.delivered', {
        target: await (award.prize.kind === 'WALLET'
          ? copy.render('bot.wheel.target_wallet')
          : award.prize.kind === 'POINTS'
            ? copy.render('bot.wheel.target_points')
            : isPlanPrize(award.prize)
              ? copy.render('bot.wheel.target_plan')
              : copy.render(
                  'bot.wheel.target_service',
                  service === null ? {} : { service: service.title },
                )),
      });
  }
}

function resultArt(kind: WheelAward['prize']['kind']): readonly TenantMediaPurpose[] {
  switch (kind) {
    case 'NONE':
      return ['WHEEL_NO_WIN'];
    case 'WALLET':
    case 'POINTS':
    case 'VOLUME':
    case 'TIME':
    case 'VOLUME_TIME':
      return [`WHEEL_WIN_${kind}`, 'WHEEL_WIN'];
    default:
      return ['WHEEL_WIN_PLAN', 'WHEEL_WIN'];
  }
}

/** One recorded result: what it is, where it stands, and what can be done about it. */
export async function awardScreen(
  copy: WheelCopy,
  facts: AwardFacts,
  options: {
    readonly test: boolean;
    /** Straight from a spin: «just now» needs no date. */
    readonly fresh?: boolean;
  },
): Promise<WheelReply> {
  const { award } = facts;
  const { test } = options;
  const keys = keyboard();
  if (award.status === 'AWAITING_SERVICE') {
    // An unclaimed reward has two ways on, and returning is the one that costs it.
    keys.add('wheel.choose', { test, action: 'CHOOSE', awardId: award.id, page: 0 });
    keys.add('wheel.back', { test, action: 'LEAVE', awardId: award.id });
  } else {
    if (award.status === 'DELIVERING') {
      keys.add('wheel.show_result', { test, action: 'AWARD', awardId: award.id });
    }
    keys.add('wheel.back', home(test));
  }

  const reward = await rewardText(copy, award);
  const details = await amountBeside(copy, award);
  const status = await statusText(copy, facts, reward === '' ? award.prize.title : reward);
  return screen(
    'bot.wheel.result',
    {
      title: award.prize.title,
      // The amount is said once: in its own line, or in the sentence that asks what to do with it.
      ...(details === null || status.includes(details) ? {} : { details }),
      status,
      ...(options.fresh === true ? {} : { at: award.createdAt }),
    },
    keys.buttons,
    { art: resultArt(award.prize.kind), builtin: 'STILL' },
  );
}

/** Where the reward can go, drawn as the customer's own service list draws the same services. */
export async function chooseScreen(
  copy: WheelCopy,
  { award, services }: AwardFacts,
  options: {
    readonly test: boolean;
    readonly page: number;
    readonly now: Date;
    /** The service just chosen stopped being eligible; the rest are offered again. */
    readonly ineligible?: boolean;
  },
): Promise<WheelReply> {
  const { test, now } = options;
  const keys = keyboard();
  const last = Math.max(0, Math.ceil(services.length / SERVICES_PER_PAGE) - 1);
  const page = Math.min(options.page, last);
  const from = page * SERVICES_PER_PAGE;
  for (const service of services.slice(from, from + SERVICES_PER_PAGE)) {
    keys.addService(service, now, {
      test,
      action: 'PICK',
      awardId: award.id,
      serviceId: service.id,
    });
  }
  const turn = (to: number): WheelAction => ({
    test,
    action: 'CHOOSE',
    awardId: award.id,
    page: to,
  });
  if (page > 0) keys.add('wheel.previous', turn(page - 1));
  if (page < last) keys.add('wheel.next', turn(page + 1));
  keys.add('wheel.back', { test, action: 'LEAVE', awardId: award.id });
  const status =
    services.length === 0
      ? await copy.render('bot.wheel.no_service')
      : await copy.render('bot.wheel.choose_service', { reward: await rewardText(copy, award) });
  return screen(
    'bot.wheel.result',
    {
      title: award.prize.title,
      status:
        options.ineligible === true
          ? `${await copy.render('bot.wheel.ineligible')}\n${status}`
          : status,
    },
    keys.buttons,
  );
}

/** What returning to the wheel costs, before it costs it. */
export async function leaveScreen(
  copy: WheelCopy,
  award: WheelAward,
  test: boolean,
): Promise<WheelReply> {
  const keys = keyboard();
  keys.add('wheel.choose', { test, action: 'CHOOSE', awardId: award.id, page: 0 });
  keys.add('wheel.forfeit', { test, action: 'FORFEIT', awardId: award.id });
  return screen('bot.wheel.leave_warning', { reward: await rewardText(copy, award) }, keys.buttons);
}

/** The last look before a reward is given to a service, which cannot be taken back. */
export async function confirmScreen(
  copy: WheelCopy,
  award: WheelAward,
  service: WheelServiceOption,
  test: boolean,
  now: Date,
): Promise<WheelReply> {
  const keys = keyboard();
  keys.add('wheel.confirm', {
    test,
    action: 'SELECT',
    awardId: award.id,
    serviceId: service.id,
  });
  keys.add('wheel.other_service', { test, action: 'CHOOSE', awardId: award.id, page: 0 });
  return screen(
    'bot.wheel.confirm_service',
    { reward: await rewardText(copy, award), service: await serviceLabel(copy, service, now) },
    keys.buttons,
  );
}

/** The turning wheel. Its one button shows the result that is already recorded. */
export function turningScreen(awardId: string, test: boolean): WheelReply {
  const keys = keyboard();
  keys.add('wheel.show_result', { test, action: 'AWARD', awardId });
  return screen('bot.wheel.spinning', {}, keys.buttons, {
    art: ['WHEEL_SPIN'],
    builtin: 'SPIN',
  });
}
