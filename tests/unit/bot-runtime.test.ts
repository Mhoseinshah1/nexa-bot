import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMERCIAL_ORDER_PURPOSES,
  CUSTOMER_ARRIVALS,
  CUSTOMER_NAME_MAX_LENGTH,
  ORDER_PURPOSES,
  CUSTOMER_USERNAME_MAX_LENGTH,
  normaliseProfileField,
  profileFactsFrom,
  referralCodeFor,
  providerUsernameFor,
  isNewProviderUsername,
  customerListQuerySchema,
  telegramUserIdSchema,
  type TemplateKey,
  failureOutcome,
  isMutatingOperation,
  debitIsWithinMeans,
  discountAmountMinor,
  clampDiscount,
  normaliseDiscountCode,
  templateDefinition,
  COMMERCE_ERROR_CODES,
  DEVICE_ADDON_MAX_QUANTITY,
  NexaError,
} from '@nexa/contracts';
import {
  MAIN_MENU_BUTTONS,
  MAIN_MENU_ROWS,
  RECEIPT_CAPTION_MAX_LENGTH,
  normalizeReceiptCaption,
} from '@nexa/contracts';
import { INLINE_BUTTONS } from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import {
  CONNECTED_CALLBACK_PREFIX,
  SUPPORT_CALLBACK_DATA,
  TUTORIAL_CALLBACK_DATA,
} from '../../apps/api/src/modules/commerce/provisioning/application/delivery.service';
import {
  BOT_INTENTS,
  CONFIRM_CALLBACK_PREFIX,
  REFUSAL_REPLIES,
  CATALOG_PAGE_CALLBACK_PREFIX,
  CATEGORY_CALLBACK_PREFIX,
  CATALOG_BROWSE_MAX_PAGE,
  parseCatalogPage,
  refusalValuesFor,
  followUpForSettlement,
  settledKeyFor,
  GATEWAY_CHECK_CALLBACK_PREFIX,
  GATEWAY_RECEIPT_CALLBACK_PREFIX,
  GATEWAY_CARD_CHANGE_CALLBACK_PREFIX,
  GATEWAY_PAY_CALLBACK_PREFIX,
  intentOf,
  startPayloadOf,
  MANUAL_PAY_CALLBACK_PREFIX,
  ORDER_CALLBACK_PREFIX,
  privateChatIdOf,
  replyFor,
  SERVICE_CALLBACK_PREFIX,
  SERVICE_RESEND_CALLBACK_PREFIX,
  SERVICE_RESUME_CALLBACK_PREFIX,
  SERVICE_RESUME_CONFIRM_CALLBACK_PREFIX,
  SERVICE_SUSPEND_CALLBACK_PREFIX,
  SERVICE_SUSPEND_CONFIRM_CALLBACK_PREFIX,
  SERVICE_TERMINATE_ASK_CALLBACK_PREFIX,
  SERVICE_ROTATE_ASK_CALLBACK_PREFIX,
  SERVICE_ROTATE_CALLBACK_PREFIX,
  SERVICE_TERMINATE_CALLBACK_PREFIX,
  SERVICE_RENEW_CALLBACK_PREFIX,
  SERVICE_ADD_TRAFFIC_CALLBACK_PREFIX,
  SERVICE_ADD_TIME_CALLBACK_PREFIX,
  SERVICE_BUY_TRAFFIC_CALLBACK_PREFIX,
  SERVICE_BUY_TIME_CALLBACK_PREFIX,
  SERVICE_ADD_DEVICES_CALLBACK_PREFIX,
  SERVICE_BUY_DEVICES_CALLBACK_PREFIX,
  decodeDeviceQuantity,
  encodeDeviceQuantity,
  SERVICE_ACTION_CONFIRM_CALLBACK_PREFIX,
  SERVICE_REFRESH_CALLBACK_PREFIX,
  SERVICE_FILES_CALLBACK_PREFIX,
  SERVICE_TRANSFER_ASK_CALLBACK_PREFIX,
  SERVICE_AUTO_RENEW_ASK_CALLBACK_PREFIX,
  SERVICE_AUTO_RENEW_CONFIRM_CALLBACK_PREFIX,
  SERVICE_AUTO_RENEW_OFF_CALLBACK_PREFIX,
  SERVICE_TRANSFER_CONFIRM_CALLBACK_PREFIX,
  decodeTransferConfirm,
  notificationButtons,
  TRANSFER_CONFIRM_VERSION_MAX,
  transferConfirmData,
  MAIN_MENU_CALLBACK_DATA,
  TUTORIAL_PLATFORM_CALLBACK_PREFIX,
  CLIENT_APP_CALLBACK_PREFIX,
  TOPUP_ROUTE_CALLBACK_PREFIX,
  SERVICES_LIST_PAGE_CALLBACK_PREFIX,
  SERVICES_SEARCH_CALLBACK_DATA,
  REFERRAL_GIFT_CALLBACK_DATA,
  START_CAPTCHA_CALLBACK_PREFIX,
  SERVICE_NOTE_CALLBACK_PREFIX,
  SERVICE_RENEW_QUOTE_CALLBACK_PREFIX,
  SERVICE_RENEW_PLAN_CALLBACK_PREFIX,
  TOPUP_CLOSE_CALLBACK_PREFIX,
  encodeIdPair,
  WALLET_PAY_CALLBACK_PREFIX,
  ADMIN_CREDIT_CALLBACK_PREFIX,
  ADMIN_CREDIT_CONFIRM_CALLBACK_PREFIX,
  ADMIN_CREDIT_CANCEL_CALLBACK_PREFIX,
  RECEIPT_REVIEW_NOTE_MAX,
  creditRefusal,
  reviewNoteOf,
  withdrawalRefusal,
} from '../../apps/api/src/surfaces/telegram/bot-runtime.js';
import { telegramUserIdOf } from '../../apps/api/src/surfaces/telegram/webhook.controller.js';

/**
 * The decisions a Telegram turn makes before any I/O.
 *
 * Every function here is pure and total, which is the reason they exist as functions at
 * all: a reply chosen inside a service could only be tested with a database and a fake
 * Telegram server, and the one branch nobody would write is the one that matters —
 * a blocked customer.
 */
describe('a Telegram turn, decided before any I/O', () => {
  it('reads /start, and keeps reading it when Telegram decorates it', () => {
    expect(intentOf({ message: { text: '/start' } }).intent).toBe('START');
    // A deep link puts a payload after the command. 4F's referral codes arrive this way,
    // so the command must survive one.
    expect(intentOf({ message: { text: '/start ref_ABC123' } }).intent).toBe('START');
    // In a group Telegram sends `/start@thebot`. The bot it names is the bot that got it.
    expect(intentOf({ message: { text: '/start@nexa_bot' } }).intent).toBe('START');
    expect(intentOf({ message: { text: '  /START  ' } }).intent).toBe('START');
  });

  it('routes every main-menu button to the command it stands for', () => {
    /*
     * Real v0.2.0 staging acceptance is why this exists: the bot answered five commands
     * and an ordinary customer still had to type a slash. The keyboard is the fix, and
     * the rule that makes it safe is that a tap is NOT a second handler — it resolves to
     * the slash command and re-enters the branch that already existed.
     *
     * The map is built the way the composition root builds it, from the same two
     * constants, so a label edited in the catalogue without the routing table moving
     * with it fails here.
     */
    const menu = new Map(
      MAIN_MENU_BUTTONS.map((button) => [CATALOGUE_FA[button.label], `/${button.command}`]),
    );

    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.catalog'] } }, menu)).toEqual(
      intentOf({ message: { text: '/catalog' } }),
    );
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.services'] } }, menu)).toEqual(
      intentOf({ message: { text: '/services' } }),
    );
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.wallet'] } }, menu)).toEqual(
      intentOf({ message: { text: '/wallet' } }),
    );
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.help'] } }, menu)).toEqual(
      intentOf({ message: { text: '/help' } }),
    );
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.apps'] } }, menu)).toEqual(
      intentOf({ message: { text: '/apps' } }),
    );
    // R1: the trial and the referral program, each the same path as its (unregistered)
    // command and as the callback that already reached it.
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.trial'] } }, menu)).toEqual({
      intent: 'TRIAL_CLAIM',
      targetId: null,
      callbackQueryId: null,
    });
    expect(intentOf({ message: { text: '/trial' } }).intent).toBe('TRIAL_CLAIM');
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.referral'] } }, menu)).toEqual({
      intent: 'REFERRAL_INVITE',
      targetId: null,
      callbackQueryId: null,
    });
    expect(intentOf({ message: { text: '/referral' } }).intent).toBe('REFERRAL_INVITE');
  });

  it('never lets a menu label shadow a slash command (Codex, PR #111)', () => {
    // A tenant labelled a button `/start`: the command, and its referral deep link, still
    // mean /start — not whatever that button stands for.
    const menu = new Map([
      ['/start', '/wallet'],
      ['/start ref-ABCDEFGH', '/wallet'],
    ]);
    expect(intentOf({ message: { text: '/start' } }, menu).intent).toBe('START');
    expect(intentOf({ message: { text: '/start ref-ABCDEFGH' } }, menu).intent).toBe('START');
    expect(startPayloadOf({ message: { text: '/start ref-ABCDEFGH' } })).toBe('ref-ABCDEFGH');
  });

  it('reads a trial panel choice, and VALIDATES the panel id it carries', () => {
    const panel = '01900000-0000-7000-8000-0000000000b1';
    expect(intentOf({ callback_query: { id: 'q1', data: `tq:${panel}` } })).toEqual({
      intent: 'TRIAL_PANEL',
      targetId: panel,
      callbackQueryId: 'q1',
    });
    expect(intentOf({ callback_query: { id: 'q2', data: 'tq:not-a-uuid' } }).intent).toBe(
      'UNSUPPORTED',
    );
    // `tp:` stays the top-up route's: the two prefixes do not collide.
    expect(intentOf({ callback_query: { id: 'q3', data: `tp:${panel}` } }).intent).not.toBe(
      'TRIAL_PANEL',
    );
  });

  it('answers a menu label it was not given as ordinary text', () => {
    // The map is the whole authority. Without it — a bot with no keyboard configured —
    // the label is ordinary text and takes the path ordinary text takes.
    //
    // That path is `USERNAME_TEXT` since the username step, and the CUSTOMER-visible
    // answer is unchanged: the handler asks the database whether a typing window is
    // open, is told no for every message but one, and returns `bot.unknown_command`.
    // Asserted at the parse layer, which is what this file tests.
    expect(intentOf({ message: { text: CATALOGUE_FA['bot.menu.catalog'] } }).intent).toBe(
      'USERNAME_TEXT',
    );
  });

  it('still answers arbitrary text as an unknown command', () => {
    const menu = new Map(
      MAIN_MENU_BUTTONS.map((button) => [CATALOGUE_FA[button.label], `/${button.command}`]),
    );
    // No fuzzy matching, no prefix matching, no case folding: the menu is a closed set
    // of exact strings and everything else is what it was before the menu existed.
    expect(intentOf({ message: { text: 'سلام' } }, menu).intent).toBe('USERNAME_TEXT');
    expect(intentOf({ message: { text: 'خرید' } }, menu).intent).toBe('USERNAME_TEXT');
    expect(
      intentOf({ message: { text: `${CATALOGUE_FA['bot.menu.catalog']} extra` } }, menu).intent,
    ).toBe('USERNAME_TEXT');

    /*
     * And the text is carried UNTOUCHED, which is the half that matters.
     *
     * `isValidCustomUsername` is asked of the raw input and refuses whitespace rather
     * than trimming it — the owner's rule: nothing is rewritten but ASCII case. A
     * surface that tidied the text here would make that rule unreachable, and the
     * customer would be given a name they did not type.
     */
    expect(intentOf({ message: { text: '  Ali_2026  ' } }, menu).args).toEqual(['  Ali_2026  ']);
  });

  // The title is cited by `docs/phase4j-falsification.md` (F4J-15) and kept as written;
  // WP-A10's apps entry and WP-A7's tickets entry made the set six, which the assertions
  // below pin.
  it('offers exactly the four top-level actions this release can perform', () => {
    /*
     * A keyboard is a PROMISE. The legacy system's menu described a product that did
     * not exist, and `docs/research/` records what that cost; a button answering "not
     * available" would be that defect reproduced deliberately.
     *
     * So the set is pinned against `BOT_COMMANDS` minus `start` — every command the bot
     * answers that is a place a customer can go — and a Phase 7 button cannot be added
     * here without a command to carry it.
     */
    expect(MAIN_MENU_ROWS.map((row) => row.map((button) => button.command))).toEqual([
      ['catalog', 'services'],
      ['wallet', 'help'],
      // R1: the trial (while a panel offers one, F5) and the referral program (its flag).
      ['trial', 'referral'],
      // WP-A10: «📱 دانلود برنامه و آموزش اتصال», which `/apps` answers.
      ['apps'],
      // WP-A7: the ticket desk, on a row of its own.
      ['tickets'],
      // PR-2: «درخواست نمایندگی», behind the reseller_requests flag.
      ['reseller_request'],
    ]);
    expect(MAIN_MENU_BUTTONS.map((button) => button.label)).toEqual([
      'bot.menu.catalog',
      'bot.menu.services',
      'bot.menu.wallet',
      'bot.menu.help',
      'bot.menu.trial',
      'bot.menu.referral',
      'bot.menu.apps',
      'bot.menu.tickets',
      'bot.menu.reseller_request',
      'bot.menu.lucky_wheel',
      'bot.menu.digital_shop',
    ]);
    // The referral button names its flag; the trial button (F5) waits for a panel offering
    // a trial and names no flag; every other button is always drawn.
    expect(
      MAIN_MENU_BUTTONS.filter((button) => button.feature !== null).map((button) => [
        button.id,
        button.feature,
      ]),
    ).toEqual([
      ['referral', 'referrals'],
      ['reseller_request', 'reseller_requests'],
      ['digital_shop', 'virtual_services'],
    ]);
    expect(
      MAIN_MENU_BUTTONS.filter((button) => button.needsTrialOffer).map((button) => button.id),
    ).toEqual(['trial']);
    // And every label renders. A key with no catalogue entry is a blank button.
    for (const button of MAIN_MENU_BUTTONS) {
      expect(CATALOGUE_FA[button.label], `${button.label} has no text`).toBeTruthy();
    }
  });

  it('reads /catalog the same way, and carries no target for it', () => {
    expect(intentOf({ message: { text: '/catalog' } })).toEqual({
      intent: 'CATALOG',
      targetId: null,
      callbackQueryId: null,
    });
    expect(intentOf({ message: { text: '/catalog@nexa_bot' } }).intent).toBe('CATALOG');
  });

  it('routes both the official wheel button and the wheel command to the same intent', () => {
    const label = CATALOGUE_FA['bot.menu.lucky_wheel'];
    const command = intentOf({ message: { text: '/wheel' } });
    expect(command.intent).toBe('LUCKY_WHEEL');
    expect(intentOf({ message: { text: label } }, new Map([[label, '/wheel']]))).toEqual(command);
  });

  it('reads a tapped button, and VALIDATES the id it carries', () => {
    const product = '01900000-0000-7000-8000-0000000000a1';
    expect(intentOf({ callback_query: { id: 'q1', data: `p:${product}` } })).toEqual({
      intent: 'ORDER',
      targetId: product,
      callbackQueryId: 'q1',
    });
    expect(intentOf({ callback_query: { id: 'q2', data: `c:${product}` } })).toEqual({
      intent: 'CONFIRM',
      targetId: product,
      callbackQueryId: 'q2',
    });

    /*
     * `callback_data` is CLIENT-SUPPLIED text and Telegram signs nothing about it, so a
     * modified client can put anything after the prefix. Every one of these becomes
     * UNSUPPORTED — which answers the customer — rather than reaching a service that
     * would cast it into a `uuid` column and answer 500.
     *
     * The callback id SURVIVES the refusal, because the button is still spinning and
     * still has to be stopped.
     */
    for (const data of [
      'p:not-a-uuid',
      'p:',
      `p:${product}; DROP TABLE orders`,
      // A v4 UUID is not a v7 one. Every id this system mints is v7, so accepting
      // another version would be accepting an id this installation cannot have issued.
      'p:9f1b7c2e-4d3a-4b7e-8c1f-2a3b4c5d6e7f',
      'x:whatever',
      '',
    ]) {
      expect(intentOf({ callback_query: { id: 'q3', data } }), data).toEqual({
        intent: 'UNSUPPORTED',
        targetId: null,
        callbackQueryId: 'q3',
      });
    }
  });

  it('treats anything else as unsupported rather than as an error', () => {
    /*
     * TEXT takes the username path; everything that is not text stays `UNSUPPORTED`.
     *
     * The split is the point. Only a message a customer TYPED can be a username, so
     * only text is offered to the window — a message with no text at all has nothing to
     * offer and never reaches the database.
     */
    expect(intentOf({ message: { text: 'hello' } }).intent).toBe('USERNAME_TEXT');
    expect(intentOf({ message: { text: '/startle' } }).intent).toBe('USERNAME_TEXT');
    expect(intentOf({ message: {} }).intent).toBe('UNSUPPORTED');
    expect(intentOf({}).intent).toBe('UNSUPPORTED');
    expect(intentOf(null).intent).toBe('UNSUPPORTED');
    // A photo with a caption is not a command. Reading `caption` as text would make
    // a caption able to drive the bot, which is how the legacy system's Persian
    // caption became an identifier.
    expect(intentOf({ message: { caption: '/start' } }).intent).toBe('UNSUPPORTED');
  });

  it('replies only into a PRIVATE chat', () => {
    expect(privateChatIdOf({ message: { chat: { id: 777, type: 'private' } } })).toBe('777');
    // A group chat id would publish a customer's balance to everyone in the group.
    expect(privateChatIdOf({ message: { chat: { id: -100123, type: 'group' } } })).toBeNull();
    expect(privateChatIdOf({ message: { chat: { id: -100123, type: 'supergroup' } } })).toBeNull();
    expect(privateChatIdOf({ message: { chat: { id: 1, type: 'channel' } } })).toBeNull();
    expect(privateChatIdOf({ message: { chat: { type: 'private' } } })).toBeNull();
    expect(privateChatIdOf({})).toBeNull();

    // A tapped button carries the message it was attached to, and that message carries
    // the chat. Without this a customer who pressed Order would be answered NOWHERE,
    // silently — the invisible failure this codebase exists to remove.
    expect(
      privateChatIdOf({ callback_query: { message: { chat: { id: 777, type: 'private' } } } }),
    ).toBe('777');
    expect(
      privateChatIdOf({ callback_query: { message: { chat: { id: -100123, type: 'group' } } } }),
    ).toBeNull();
  });

  it('answers a BLOCKED customer with the block message whatever they asked for', () => {
    // The branch that would otherwise be forgotten. A blocked customer asking for
    // anything gets the same answer, because every other answer is a service they are
    // not entitled to.
    expect(replyFor('START', 'BLOCKED')).toBe('bot.blocked');
    expect(replyFor('UNSUPPORTED', 'BLOCKED')).toBe('bot.blocked');
  });

  it('greets a new customer differently from a returning one', () => {
    expect(replyFor('START', 'FIRST_SEEN')).toBe('bot.start.welcome');
    expect(replyFor('START', 'RETURNING')).toBe('bot.start.welcome_back');
    // The key Phase 1 already declared. A second key for the same sentence would be a
    // second string to keep in step.
    expect(replyFor('UNSUPPORTED', 'ACTIVE' as never)).toBe('bot.unknown_command');
    expect(replyFor('UNSUPPORTED', 'RETURNING')).toBe('bot.unknown_command');
  });

  it('takes the sender identity strictly, and refuses a bot as a customer', () => {
    expect(telegramUserIdOf({ message: { from: { id: 777001 } } })).toBe('777001');
    // A bot is not a customer: a row for one is a row no human can ever sign in to.
    expect(telegramUserIdOf({ message: { from: { id: 777001, is_bot: true } } })).toBeNull();
    // Identity is never coerced. A string id, a float, a negative and a zero are all
    // "not an id" rather than something to normalise, because a normalised guess at an
    // identity is a wrong row.
    expect(telegramUserIdOf({ message: { from: { id: '777001' } } })).toBeNull();
    expect(telegramUserIdOf({ message: { from: { id: 1.5 } } })).toBeNull();
    expect(telegramUserIdOf({ message: { from: { id: -1 } } })).toBeNull();
    expect(telegramUserIdOf({ message: { from: { id: 0 } } })).toBeNull();
    // A channel post carries no `from`, and inventing a customer for one would key a
    // row on an identity nobody has.
    expect(telegramUserIdOf({ message: {} })).toBeNull();
    expect(telegramUserIdOf(null)).toBeNull();

    /*
     * On a tapped button the human is `callback_query.from`, NOT
     * `callback_query.message.from` — that second one is the BOT that sent the message
     * the button hangs off. Reading it would resolve a customer row for the bot on every
     * single tap.
     */
    expect(telegramUserIdOf({ callback_query: { from: { id: 777002 } } })).toBe('777002');
    expect(
      telegramUserIdOf({
        callback_query: { from: { id: 777002 }, message: { from: { id: 999, is_bot: true } } },
      }),
    ).toBe('777002');
    expect(telegramUserIdOf({ callback_query: { from: { id: 999, is_bot: true } } })).toBeNull();
  });
});

describe('profile metadata, normalised before it is ever stored', () => {
  it('collapses empty and absent to the same null', () => {
    // Two representations of "absent" would mean every query had to know both.
    expect(normaliseProfileField('', 10)).toBeNull();
    expect(normaliseProfileField('   ', 10)).toBeNull();
    expect(normaliseProfileField(undefined, 10)).toBeNull();
    expect(normaliseProfileField(null, 10)).toBeNull();
    expect(normaliseProfileField(42, 10)).toBeNull();
  });

  it('truncates rather than refuses, because this arrives on a path that must answer 200', () => {
    const long = 'ف'.repeat(300);
    expect(normaliseProfileField(long, CUSTOMER_NAME_MAX_LENGTH)).toHaveLength(
      CUSTOMER_NAME_MAX_LENGTH,
    );
    // Refusing would turn a long display name into an update Telegram redelivers for
    // ever.
    expect(normaliseProfileField(long, CUSTOMER_USERNAME_MAX_LENGTH)).toHaveLength(
      CUSTOMER_USERNAME_MAX_LENGTH,
    );
  });

  it('reads a Telegram `from` totally, never throwing', () => {
    expect(profileFactsFrom({ username: ' nexa ', first_name: 'A', language_code: 'fa' })).toEqual({
      username: 'nexa',
      firstName: 'A',
      lastName: null,
      languageCode: 'fa',
    });
    expect(profileFactsFrom(undefined)).toEqual({
      username: null,
      firstName: null,
      lastName: null,
      languageCode: null,
    });
    expect(profileFactsFrom('not an object')).toEqual({
      username: null,
      firstName: null,
      lastName: null,
      languageCode: null,
    });
  });

  it('refuses a Telegram id that is not one, because identity is not normalised', () => {
    expect(telegramUserIdSchema.safeParse('777001').success).toBe(true);
    expect(telegramUserIdSchema.safeParse('0').success).toBe(false);
    expect(telegramUserIdSchema.safeParse('0777').success).toBe(false);
    expect(telegramUserIdSchema.safeParse('-1').success).toBe(false);
    expect(telegramUserIdSchema.safeParse('77 001').success).toBe(false);
    expect(telegramUserIdSchema.safeParse('').success).toBe(false);
  });

  it('sends no copy that promises a flow this head does not have', () => {
    /*
     * The two greetings told every customer to "use the menu to see the services you
     * can buy". There is no menu: `replyFor` answers `/start` and answers everything
     * else with "I did not understand that". So the product's first sentence to a
     * customer instructed them to do the one thing guaranteed to fail.
     *
     * The SET is asserted first, and that is the half with teeth. Checking only the
     * wording would leave the rule behind the moment somebody wires a catalogue send:
     * the new key's copy would be unreviewed and this test would stay green. Pinning
     * the reachable set means adding a send fails here and forces the question.
     */
    // Over the DECLARED vocabularies, not a typed-out list: adding an intent or an
    // arrival without reviewing its copy is exactly the drift this case exists for,
    // and a hand-written list would not notice either.
    const reachable = new Set<TemplateKey>();
    for (const intent of BOT_INTENTS) {
      for (const arrival of CUSTOMER_ARRIVALS) {
        const key = replyFor(intent, arrival);
        if (key !== null) reachable.add(key);
      }
    }
    expect([...reachable].sort()).toEqual([
      'bot.blocked',
      /*
       * `bot.help` joined the set in Phase 4H, and its copy was reviewed against the
       * rule this case exists for: it names four commands and every one of them
       * ANSWERS on this head. `/catalog`, `/services` and `/wallet` are the three the
       * runtime already parsed, and `/help` is itself.
       *
       * It is the fix for the defect measured in `docs/phase4h-audit.md` §9, which is
       * the same shape as the one this test was written about: the greeting named only
       * `/catalog`, so two of the four commands were reachable only by guessing. The
       * old failure was copy promising what did not exist; this was the mirror —
       * something that existed and no copy named.
       */
      'bot.help',
      'bot.start.welcome',
      'bot.start.welcome_back',
      'bot.unknown_command',
    ]);

    /*
     * And the keys the RUNTIME itself can send, which `replyFor` no longer covers.
     *
     * `act` returns catalogue, order and refusal keys directly, so a set derived only
     * from `replyFor` would have gone on passing while four new customer-facing
     * sentences arrived unreviewed — the precise drift the paragraph above warns about,
     * one release later.
     *
     * Read from the SOURCE, because that is the only thing a new send cannot avoid
     * touching. A constant listing them would be a second list to keep in step, and the
     * commit that forgot to update it is the commit this case exists to catch.
     */
    const runtimeSource = [
      'bot-runtime.ts',
      // Spec §7: the client apps section's screens live beside the runtime, routed by it.
      'admin-tutorial-video.ts',
      // R8 A2: the card-to-card invoice's copy buttons, shared by the TonPays and manual screens.
      'card-invoice.ts',
      // The gateway worker also edits customer invoice messages.
      'wizard-invoice-screens.ts',
      // R9: the declarations moved out of `bot-runtime.ts` into `runtime/`.
      ...readdirSync(resolve(import.meta.dirname, '../../apps/api/src/surfaces/telegram/runtime'))
        .filter((file) => file.endsWith('.ts'))
        .map((file) => `runtime/${file}`),
    ]
      .map((file) =>
        readFileSync(
          resolve(import.meta.dirname, '../../apps/api/src/surfaces/telegram', file),
          'utf8',
        ),
      )
      .join('\n');
    const sent = new Set<TemplateKey>();
    for (const [, key] of runtimeSource.matchAll(/'(bot\.[a-z0-9_.]+)'/g)) {
      if (key !== undefined && key in CATALOGUE_FA) sent.add(key as TemplateKey);
    }
    /*
     * Owner spec §6: a button label is named by its REGISTRY key (`inlineLabel('…')`), and
     * the registry names the template — so the label templates a screen draws are read
     * through the registry, and the set below is unchanged by the routing.
     */
    for (const [, key] of runtimeSource.matchAll(/'([a-z_]+(?:\.[a-z_]+)?)'/g)) {
      const label = INLINE_BUTTONS.find((entry) => entry.key === key)?.label ?? null;
      if (label !== null) sent.add(label);
    }
    /*
     * Seven keys joined this list in 4C, and this case is what forced each to be
     * looked at — which is the whole reason it pins the SET rather than the wording.
     * Reviewed, one at a time:
     *
     *   `bot.order.settled`            the payment was confirmed. It used to say the
     *                                  service was being prepared; 4C is the phase that
     *                                  first SENDS this key and prepares nothing, so the
     *                                  shipped copy was corrected with it.
     *   `bot.wallet.balance`           a number the customer owns.
     *   `bot.wallet.insufficient`      the shortfall, which is the figure they can act
     *                                  on. It offers no top-up: there is none to offer.
     *   `bot.payment.manual_instructions`  the amount and the code to quote. The
     *                                  instructions themselves are tenant copy; this
     *                                  installation ships no bank details.
     *   `bot.payment.wallet_button`    a button label.
     *   `bot.payment.manual_button`    a button label.
     *   `bot.payment.unconfigured`     a rail this installation cannot perform, NAMED.
     *                                  Never a simulated success.
     *   `bot.order.not_awaiting_payment`  the ORDER is past paying for — almost always
     *                                  because the customer just paid and tapped the
     *                                  message's still-live button again. It replaced
     *                                  `bot.order.unavailable` here, which says a
     *                                  PRODUCT cannot be bought and so told somebody
     *                                  who had just been debited that their service
     *                                  was unavailable.
     *
     * None of them instructs a customer to do something that can only answer
     * `bot.unknown_command`, and none claims an effect that did not happen.
     *
     * Four more joined in 4E, when a customer could finally see a service at all.
     * Reviewed, one at a time:
     *
     *   `bot.service.list_heading`     introduces the customer's own services. It names
     *                                  no count, because a count interpolated at render
     *                                  goes stale the moment a service expires.
     *   `bot.service.not_found`        ONE answer for a service that is not theirs and
     *                                  one that does not exist, so the bot is not an
     *                                  oracle for guessing ids. It also answers every
     *                                  refusal `redeliver` can produce, and the reason
     *                                  it does is written where it is returned.
     *   `bot.service.list_empty`       the honest answer to owning nothing, and a
     *                                  different KEY from the heading rather than the
     *                                  heading with nothing under it.
     *   `bot.service.detail`           usage and expiry WITH the moment they were read.
     *                                  `syncedAt` is absent until a sync has succeeded,
     *                                  which is why the placeholder is not required: a
     *                                  figure with no asOf is one a customer reads as
     *                                  live.
     *   `bot.service.resend_button`    a button label, and its own key rather than
     *                                  `bot.service.subscription`. That was the first
     *                                  attempt and `validateTemplateValues` refused the
     *                                  send: a label is rendered with no values and
     *                                  that key requires a `subscriptionUrl`. The
     *                                  button carries a service id and no link; the
     *                                  link is sent by `DeliveryService.redeliver`,
     *                                  read from the row.
     *
     * Seven more joined when a customer could act on a service rather than only look
     * at one. Reviewed, one at a time:
     *
     *   `bot.service.suspend_button`   asks for a pause. Drawn only when the service is
     *                                  ACTIVE and the panel declares DISABLE_USER, so
     *                                  it is never offered where it cannot be honoured.
     *   `bot.service.resume_button`    the mirror, from SUSPENDED and ENABLE_USER.
     *   `bot.service.terminate_button` BEGINS ending a service and does not end one: it
     *                                  carries the ask prefix, so no message in this
     *                                  product ends a service on one tap.
     *   `bot.service.terminate_confirm` the question, and it states the consequence —
     *                                  the account on the panel is deleted, and it
     *                                  cannot be undone — rather than asking "are you
     *                                  sure". A question with no consequence in it is
     *                                  the same button with a delay.
     *   `bot.service.terminate_confirm_button`
     *                                  the only callback in this surface that plans a
     *                                  TERMINATE. It reads differently from the button
     *                                  that opened the question, because a customer who
     *                                  cannot tell them apart ends a service by tapping
     *                                  twice in the same place.
     *   `bot.service.action_requested` says the request was RECORDED, not that it is
     *                                  done. The panel is called by the provisioner
     *                                  seconds later and can fail; claiming completion
     *                                  here would be a claim about somebody else's
     *                                  machine made before anything was asked of it.
     *   `bot.service.capability_unsupported`
     *                                  frozen since Phase 4 and first SENT here. It
     *                                  answers a state the action is not legal from, a
     *                                  panel that cannot perform it, and a tenant that
     *                                  has stopped — one sentence for three, because
     *                                  none is the customer's to fix and telling them
     *                                  apart would describe an operator's panel to a
     *                                  customer.
     *
     * Nine more joined in 4F, when a customer could BUY something for a service they
     * already own. Reviewed, one at a time:
     *
     *   `bot.service.renew_button`     opens a quote and buys nothing. Drawn only when
     *                                  the state allows it, the panel declares
     *                                  RENEW_USER, and the plan behind it is still
     *                                  sellable — all three, because a button with only
     *                                  two of them is a button whose tap is a refusal.
     *   `bot.service.add_traffic_button`
     *   `bot.service.add_time_button`  the same, against ADD_VOLUME and ADD_TIME, and
     *                                  additionally requiring a configured package: an
     *                                  action with no configured price is explicitly
     *                                  unavailable rather than free.
     *   `bot.service.addon_choice`     the heading over the packages. The amounts and
     *                                  prices are on the BUTTONS and neither travels in
     *                                  a callback — what comes back is two identifiers.
     *   `bot.service.addon_option`     one package: what it adds, what it costs. The
     *                                  price is a MONEY value, so a customer never
     *                                  reads a bare number whose currency is implied.
     *   `bot.service.add_devices_button`
     *   `bot.service.devices_choice`
     *   `bot.service.devices_option`   WP-A5's extra users: drawn only where the
     *                                  panel's adapter declares and implements
     *                                  DEVICE_LIMIT_ADJUSTMENT and a priced rate has
     *                                  room left; the count on each button is bounded
     *                                  by the server and its price is a MONEY value.
     *   `bot.service.action_quote`     the offer being answered. The number is the one
     *                                  the order was written with and is never re-taken,
     *                                  so nobody is charged a price they did not see.
     *   `bot.service.action_confirm_button`
     *                                  commits to that quote and moves the order to
     *                                  awaiting payment. Its own key rather than the
     *                                  purchase confirmation's, because the two answer
     *                                  different questions.
     *   `bot.service.action_unavailable`
     *                                  one sentence for "nothing is configured", "the
     *                                  plan was withdrawn" and "this panel cannot do
     *                                  it". The customer's next step is the same for
     *                                  all three, and naming which would describe an
     *                                  operator's configuration to a customer.
     *   `bot.service.action_not_allowed`
     *                                  the SERVICE's state refuses it — distinct,
     *                                  because that one IS the customer's to act on.
     *   `bot.service.action_in_progress`
     *                                  the one TRANSIENT refusal: an earlier renewal or
     *                                  top-up for this service has not reached the panel
     *                                  yet, so the next one waits. Its own sentence
     *                                  because "try again in a moment" is the only
     *                                  answer in this group that is true by waiting, and
     *                                  telling somebody that would send them to support
     *                                  over ten seconds.
     *
     *   `bot.payment.cancel_button`  the way out, attached to the message that gave the
     *                                  customer the reference. It names the PAYMENT, not
     *                                  the order, because an order can have had several
     *                                  and a withdrawal names the one being withdrawn.
     *                                  It ASKS; it does not withdraw.
     *   `bot.payment.cancel_confirm`   the question between the two. That message stays
     *   `bot.payment.cancel_confirm_button`
     *                                  in the chat for ever, so a customer who has
     *                                  already transferred the money is otherwise one
     *                                  mis-touch from closing the payment it was
     *                                  against, with no edge back out of CANCELLED.
     *                                  TERMINATE is two taps for the same reason.
     *   `bot.payment.window_too_short` there is not enough of the order's own window
     *                                  left to transfer money inside it. Distinct from
     *                                  `bot.order.expired`: that one has closed, this
     *                                  one is about to, and the remedy is a new order
     *                                  rather than hurrying.
     *   `bot.payment.cancelled`        the withdrawal happened. It does NOT say the order
     *                                  is gone, because it is not: the order stays open
     *                                  until its own deadline so the customer can pay
     *                                  another way.
     *   `bot.payment.not_pending`      the payment has already ended — swept, rejected or
     *                                  withdrawn. Reached by scrolling back to a message
     *                                  that was live when it was sent, which is why it is
     *                                  its own key rather than `bot.order.unavailable`:
     *                                  "not available" reads as a fault in the product.
     *
     * None of them instructs a customer to do something that can only answer
     * `bot.unknown_command` either — `/services` is a real command in `intentOf`, and
     * every callback prefix is parsed.
     */
    /*
     * The customer-facing half. 5T's admin copy is asserted separately below, for the
     * reason stated there: this list is what a CUSTOMER can be sent.
     */
    expect([...sent].filter((key) => !key.startsWith('bot.admin.')).sort()).toEqual([
      /*
       * WP-A10's eleven, the app downloads and connection guides. Reviewed against the same
       * rule: the platform heading and its empty answer, one app's detail (with and without
       * the connection-files note), its three URL buttons, the two ways back and the answer
       * to a tapped app that is gone. None names an app, a store or a link — those are the
       * operator's data, carried as values and as the URL buttons' targets — and none
       * carries a subscription link: the service actions on the detail are the existing
       * `r:` and `sf:` taps.
       */
      'bot.apps.alternative_button',
      'bot.apps.back_button',
      'bot.apps.detail',
      'bot.apps.detail_files',
      'bot.apps.download_button',
      'bot.apps.help_button',
      'bot.apps.not_found',
      'bot.apps.platform',
      'bot.apps.platform_empty',
      'bot.apps.platforms_button',
      'bot.blocked',
      /*
       * WP20: the one answer to the interaction that crosses the anti-spam threshold,
       * in the owner's words. It says the account is blocked, why, and to contact
       * support; it promises no unblock the runtime would perform.
       */
      'bot.blocked.support_button',
      'bot.blocked_spam',
      'bot.blocked_with_reason',
      // Item 12 (C4): a tapped button this installation does not recognise.
      'bot.callback.stale',
      /*
       * R10 D5 (a): the /start captcha. Reviewed: each asks a sum and offers four answers,
       * or says how long to wait before sending /start again. None says the account is
       * blocked (it never is), none claims the action the customer asked for ran, and the
       * one instruction — "send /start again" — is answered on this head.
       */
      'bot.captcha.challenge',
      'bot.captcha.emoji_challenge',
      'bot.captcha.emoji_expired',
      'bot.captcha.emoji_option_button',
      'bot.captcha.emoji_wrong',
      'bot.captcha.expired',
      'bot.captcha.image_challenge',
      'bot.captcha.image_expired',
      'bot.captcha.image_wrong',
      'bot.captcha.locked',
      'bot.captcha.option_button',
      'bot.captcha.refresh_button',
      'bot.captcha.word_challenge',
      'bot.captcha.word_expired',
      'bot.captcha.word_wrong',
      'bot.captcha.wrong',
      'bot.catalog.back_to_categories_button',
      /*
       * V099 «انتخاب سرور در خرید»: the server list's heading and its way back. Reviewed: the
       * heading asks for a choice among the buttons under it, and the back button returns to
       * that list; neither promises a step the runtime does not draw.
       */
      'bot.catalog.back_to_servers_button',
      'bot.catalog.categories_heading',
      'bot.catalog.category_empty',
      'bot.catalog.empty',
      'bot.catalog.heading',
      'bot.catalog.next_page_button',
      // Owner spec §2.2: a button label under a wallet credit, opening the catalogue.
      'bot.catalog.open_button',
      'bot.catalog.previous_page_button',
      'bot.catalog.servers_heading',
      // Package B: the join screen and its check button.
      'bot.channels.check_button',
      'bot.channels.join_private_button',
      'bot.channels.join_required',
      'bot.channels.still_missing',
      /*
       * R10 D2: a tap on an owner-defined main-menu button. Reviewed against this rule:
       *   `bot.custom_button.text` / `.caption`   the owner's own words, sent as plain text.
       *   `bot.custom_button.link`                "press the button below", sent WITH the
       *                                           inline URL button, so it never promises
       *                                           a control that is not there.
       *   `bot.custom_button.open_link_button`    that button's label.
       *   `bot.custom_button.unavailable`         the answer to a stale or switched-off
       *                                           button; it names /start, which answers.
       */
      'bot.custom_button.caption',
      'bot.custom_button.link',
      'bot.custom_button.open_link_button',
      'bot.custom_button.text',
      'bot.custom_button.unavailable',
      // Package D: the custom-service flow, from the catalogue button to its refusals.
      'bot.custom_service.ask_days',
      'bot.custom_service.ask_volume',
      // R12 F3: «بازگشت به مکان‌ها» under the volume and days questions; re-opens the location list (`ik:`) and names no pre-invoice that does not exist yet.
      'bot.custom_service.back_button',
      'bot.custom_service.button',
      'bot.custom_service.days_unpriced',
      'bot.custom_service.invalid_days',
      'bot.custom_service.invalid_volume',
      'bot.custom_service.locations',
      'bot.custom_service.not_extendable',
      'bot.custom_service.terms_changed',
      'bot.custom_service.unavailable',
      'bot.custom_service.volume_unpriced',
      'bot.discount.ask',
      'bot.discount.enter_button',
      'bot.discount.expired',
      'bot.discount.inactive',
      'bot.discount.ineligible',
      'bot.discount.limit',
      'bot.discount.minimum',
      'bot.discount.no_longer_valid',
      'bot.discount.product',
      'bot.discount.purpose',
      'bot.discount.rejected',
      'bot.discount.remove_button',
      'bot.discount.total',
      'bot.faq.page',
      'bot.help',
      /*
       * Round N close (§D), reviewed: the two answers to the promotional opt-out and the
       * two buttons that carry it. Each names only what THIS head does — /stop stops
       * MARKETING broadcasts, the button on the reply and the support screen turns them
       * back on — and promises no flow beyond that.
       */
      'bot.marketing.opt_in_button',
      'bot.marketing.opt_out_button',
      'bot.marketing.opted_in',
      'bot.marketing.opted_out',
      /*
       * Spec §9, reviewed: the answer while the installation does not let customers stop
       * promotions. It says the choice is not available here and that account messages
       * still arrive; it offers no button that could change anything.
       */
      'bot.marketing.unavailable',
      'bot.menu.main_button',
      // The shortcut promises an action only when its authenticated launch button exists.
      'bot.menu.miniapp_button',
      'bot.menu.miniapp_open',
      'bot.menu.miniapp_unavailable',
      // WP-A10: an app's detail points a customer with several services at their list.
      'bot.menu.services',
      'bot.order.awaiting_payment',
      'bot.order.cancel_button',
      'bot.order.cancel_confirm',
      'bot.order.cancel_confirm_button',
      'bot.order.cancelled',
      /*
       * R11 A11: an ended order's own message, edited into its end state, and its two buttons.
       * Reviewed: each keeps only the order's summary, promises nothing this head does not do —
       * «🔁 سفارش دوباره» opens a read-only list of plans (`ro:`, `cu:` or `co:`, all parsed) and
       * «🏠 منوی اصلی» is `mm:` — and none says money was or was not taken.
       */
      'bot.order.cancelled_screen',
      'bot.order.expired',
      'bot.order.expired_screen',
      // R12 F3: «بازگشت به پیش‌فاکتور» (`ib:`) re-draws the order’s current screen and closes the text window; pays nothing.
      'bot.order.input_back_button',
      // R12 F3: «انصراف» (`iz:`) closes the text window and answers the main menu; moves nothing.
      'bot.order.input_cancel_button',
      'bot.order.main_menu_button',
      'bot.order.not_awaiting_payment',
      // R12 F3 (OQ-R11-A11-04): a pay tap on an order past its deadline whose payment is still live. Reviewed: says only that the payment is being checked, tells the customer NOT to pay again and that the result comes in the bot — all true on this head (the sweep keeps such an order; the notification lane answers when the review ends). Offers a status button and the main menu; promises no outcome.
      'bot.order.payment_in_review',
      // R12 F3: «وضعیت پرداخت» (`os:`) draws the live payment’s own screen or repeats the review sentence; creates and pays nothing.
      'bot.order.payment_status_button',
      'bot.order.reorder_button',
      'bot.order.settled',
      'bot.order.terms_changed',
      'bot.order.transfer_under_review',
      'bot.order.unavailable',
      'bot.payment.amount_above_maximum',
      'bot.payment.amount_below_minimum',
      'bot.payment.cancel_button',
      'bot.payment.cancel_confirm',
      'bot.payment.cancel_confirm_button',
      'bot.payment.cancelled',
      /*
       * CentralPay: the «💳 پرداخت با CentralPay» URL button and the needs-review sentence
       * for a verify that did not match. Neither names a card or says paid.
       */
      'bot.payment.centralpay_pay_button',
      'bot.payment.centralpay_review_unresolved',
      'bot.payment.checkout_in_progress',
      'bot.payment.copy_card_button',
      // R6 item 2: «📋 کپی مبلغ دقیق» on a TonPays card invoice; R8 A2: «📋 کپی مبلغ (ریال)»
      // on the manual card-to-card invoice too. v0.8.2 hotfix: and on the TonPays remainder,
      // whose «💵 کپی مبلغ» (`bot.payment.copy_amount_button`, no longer drawn) copied Toman.
      'bot.payment.copy_transfer_amount_button',
      /*
       * Package A: `bot.payment.gateway_button` is gone from the runtime — every external
       * route now draws its own named button (`bot.wallet.topup_method_button`), so Stars
       * and TonPays are two choices rather than whichever came first.
       */
      /*
       * Package FX: a route priced by the central exchange rate, with no usable rate
       * right now. Reviewed: it asks the customer to try again shortly or pay another
       * way — both of which this head answers — and names no source and no figure.
       */
      'bot.payment.fx_unavailable',
      /*
       * TonPays Telegram (`docs/tonpays-telegram-gateway-audit.md` §8): the card invoice,
       * the receipt and card-change states, the review screens and their buttons. Reviewed:
       * each promises only what this head does — the worker sends the receipt and the card
       * change, the review is TonPays', and none of them ever says paid.
       */
      /*
       * TonPays Telegram, Round 6: cancel, underpayment, overpayment (refund card) and
       * receipt-empty screens. Reviewed: the worker performs every provider call (cancel,
       * refund card, remainder receipt) and none of these says paid.
       */
      /*
       * Round 11 A8: a create the provider refused for its rate limit on every retry. Reviewed:
       * it says no invoice was made and nothing was charged, and its retry opens a new attempt.
       */
      'bot.payment.gateway_busy',
      /*
       * R11 A8, reviewed: a cancel tap on an invoice Nexa already knows was cancelled. It says
       * only that, and invites a new payment — which this head offers (the order's method
       * selector or the top-up). Nothing is sent to the provider when it is shown.
       */
      'bot.payment.gateway_cancel_already_cancelled',
      'bot.payment.gateway_cancel_button',
      'bot.payment.gateway_cancel_confirm',
      'bot.payment.gateway_cancel_confirm_button',
      // R12 F3 item 10: TonPays rate-limited the cancel. Reviewed: says the cancel was NOT processed, the invoice is NOT cancelled, the cancel button may be tapped again later, a receipt should be sent if money was paid, and not to pay again. Claims no automatic retry (none exists for this state).
      'bot.payment.gateway_cancel_rate_limited',
      // R12 F3 lead review: the same where the cancel button is gone. Reviewed: no «tap cancel again» sentence; not cancelled, send the receipt if paid, do not pay again.
      'bot.payment.gateway_cancel_rate_limited_closed',
      'bot.payment.gateway_cancel_requested',
      'bot.payment.gateway_cancel_unknown',
      'bot.payment.gateway_cancelled',
      'bot.payment.gateway_card_changing',
      'bot.payment.gateway_card_check_button',
      'bot.payment.gateway_card_invoice',
      'bot.payment.gateway_card_missing',
      'bot.payment.gateway_card_overpaid',
      'bot.payment.gateway_card_overpaid_pending',
      'bot.payment.gateway_card_receipt_empty',
      'bot.payment.gateway_card_receipt_invoice',
      'bot.payment.gateway_card_receipt_refused',
      'bot.payment.gateway_card_receipt_sent',
      'bot.payment.gateway_card_rejected',
      'bot.payment.gateway_card_unconfirmed',
      'bot.payment.gateway_card_underpaid',
      'bot.payment.gateway_card_underpaid_receipt_sent',
      'bot.payment.gateway_card_underpaid_unavailable',
      'bot.payment.gateway_change_card_button',
      'bot.payment.gateway_check_button',
      'bot.payment.gateway_closed',
      'bot.payment.gateway_confirmed',
      'bot.payment.gateway_failed',
      'bot.payment.gateway_in_review',
      'bot.payment.gateway_invoice',
      /*
       * WP18. The invoice screens when the route charges the customer a fee: the same
       * facts as `gateway_invoice` plus the principal, the fee and the payable, each a
       * figure the attempt snapshotted. Neither promises a flow the head does not have.
       */
      'bot.payment.gateway_invoice_order_fee',
      'bot.payment.gateway_invoice_topup_fee',
      // R5A item 4: the invoice message of a payment whose late approval went to the wallet.
      'bot.payment.gateway_late_credited_screen',
      /*
       * F3 (round N): the gateway reported the invoice created without a link that can be
       * opened. Says only that, that nothing was recorded as paid, and that the customer may
       * start again — which opens a new attempt; it promises no link that is coming.
       */
      'bot.payment.gateway_no_link',
      'bot.payment.gateway_not_pending',
      'bot.payment.gateway_open_invoice_button',
      'bot.payment.gateway_pay_button',
      'bot.payment.gateway_preparing',
      'bot.payment.gateway_receipt_already_sent',
      'bot.payment.gateway_receipt_button',
      'bot.payment.gateway_receipt_photo_only',
      'bot.payment.gateway_receipt_prompt',
      'bot.payment.gateway_receipt_queued',
      'bot.payment.gateway_receipt_too_large',
      'bot.payment.gateway_refund_already_open',
      'bot.payment.gateway_refund_card_button',
      'bot.payment.gateway_refund_card_invalid',
      'bot.payment.gateway_refund_card_prompt',
      'bot.payment.gateway_refund_card_refused',
      'bot.payment.gateway_refund_holder_refused',
      'bot.payment.gateway_refund_not_allowed',
      'bot.payment.gateway_refund_requested',
      'bot.payment.gateway_refund_unknown',
      'bot.payment.gateway_remainder_receipt_button',
      'bot.payment.gateway_review_unresolved',
      'bot.payment.gateway_unavailable',
      'bot.payment.gateway_unknown',
      'bot.payment.manual_button',
      'bot.payment.manual_instructions',
      'bot.payment.not_pending',
      /*
       * NOWPayments: the «💳 پرداخت با ارز دیجیتال» URL button, coins confirming on chain, and
       * the needs-review sentence. None names a coin, a crypto figure or says paid.
       */
      'bot.payment.nowpayments_in_review',
      'bot.payment.nowpayments_pay_button',
      'bot.payment.nowpayments_review_unresolved',
      'bot.payment.open_invoice_notice',
      // R11 B7: a route for verified numbers only, refused with the verify button under it.
      'bot.payment.phone_required',
      'bot.payment.receipt_expired',
      'bot.payment.receipt_limit',
      'bot.payment.receipt_not_expected',
      'bot.payment.receipt_prompt',
      'bot.payment.receipt_received',
      'bot.payment.received_for_review',
      // R12 F3: «پرداخت دوباره» under a rejected / expired payment: opens the payment methods (`pm:`) or the top-up menu (`o:`); the tap re-decides whether the order may still be paid.
      'bot.payment.retry_button',
      /*
       * Rialit (`docs/rialit-gateway-audit.md`): the two create refusals (the payable outside
       * Rialit's range, refused before any call; a misconfiguration — both sides charging a fee
       * — whose link was never shown) and the needs-review sentence. Reviewed: each says
       * nothing was charged or settled, and none ever says paid.
       */
      'bot.payment.rialit_amount_out_of_range',
      'bot.payment.rialit_misconfigured',
      'bot.payment.rialit_review_unresolved',
      'bot.payment.sent_button',
      /*
       * Package A: the Telegram Stars summaries — principal, fee, payable and the Stars the
       * invoice asks for, each from the attempt's snapshot. The invoice itself is a
       * Telegram message; none of them links anywhere.
       */
      'bot.payment.stars_invoice_order',
      'bot.payment.stars_invoice_order_fee',
      'bot.payment.stars_invoice_topup',
      'bot.payment.stars_invoice_topup_fee',
      'bot.payment.switch_card_button',
      'bot.payment.switch_card_cooldown',
      'bot.payment.switch_card_refused',
      /*
       * TetraPay (`docs/tetrapay-gateway-audit.md`): the needs-review sentence for a paid answer
       * that did not match, and the two create refusals (the daily limit; an amount outside the
       * provider's range). Reviewed: each says nothing was charged or settled and offers another
       * way - and none ever says paid.
       */
      'bot.payment.tetrapay_amount_out_of_range',
      'bot.payment.tetrapay_daily_limit',
      'bot.payment.tetrapay_review_unresolved',
      'bot.payment.tonpays_bot_pay_button',
      // V2 custom invoices expose bound transfer instructions. Refund notices track the
      // separate overpayment and only its confirmed payout says the excess was returned.
      'bot.payment.tonpays_v2_card_invoice',
      'bot.payment.tonpays_v2_invoice_replaced',
      'bot.payment.tonpays_v2_partial_review',
      'bot.payment.tonpays_v2_receipt_options',
      'bot.payment.tonpays_v2_receipt_options_button',
      'bot.payment.tonpays_v2_receipt_prompt',
      'bot.payment.tonpays_v2_refund_cancelled',
      'bot.payment.tonpays_v2_refund_card_prompt',
      'bot.payment.tonpays_v2_refund_destination_due',
      'bot.payment.tonpays_v2_refund_page_button',
      'bot.payment.tonpays_v2_refund_paid',
      'bot.payment.tonpays_v2_refund_pending',
      'bot.payment.tonpays_v2_refund_rejected',
      // The payer verifies on the provider's page first; neither text says anything was paid.
      'bot.payment.tonpays_v2_supplemental_receipt_button',
      'bot.payment.tonpays_v2_verification_blocked',
      'bot.payment.tonpays_v2_verify',
      'bot.payment.tonpays_v2_verify_button',
      'bot.payment.tonpays_v2_waiting_for_evidence',
      'bot.payment.tonpays_v2_withdraw_button',
      'bot.payment.tonpays_v2_withdraw_confirm',
      'bot.payment.tonpays_v2_withdraw_continue_button',
      // Beside the bot's link: which place each one opens, for the same invoice.
      'bot.payment.tonpays_web_pay_button',
      'bot.payment.transfer_instructions',
      'bot.payment.transfer_under_review',
      'bot.payment.unconfigured',
      'bot.payment.wallet_button',
      'bot.payment.window_too_short',
      'bot.payment.withdraw_under_review',
      /*
       * R11 B7: the own-contact phone verification. None of them shows more than the last four
       * digits of a number, and none promises a payment.
       */
      'bot.phone.cancelled',
      // NEXA v095 PR-4 C: a route that needs a verified number; nothing was charged.
      'bot.phone.gateway_required',
      'bot.phone.invalid',
      // NEXA v095 PR-4 B: only +98 numbers; nothing was stored.
      'bot.phone.iran_only',
      // NEXA v099: the stored, not-accepted number; nothing verified, support reachable.
      'bot.phone.not_accepted',
      'bot.phone.not_own',
      'bot.phone.prompt',
      // NEXA v095 PR-4 A: the bot-wide mandatory gate.
      'bot.phone.required',
      'bot.phone.unavailable',
      'bot.phone.verified',
      'bot.phone.verify_button',
      // `bot.referral.button` left in F5: the wallet no longer draws a referral button.
      'bot.referral.gift_button',
      'bot.referral.gift_claimed',
      /*
       * R10 D5 (b): the claim's answer when the referrer's daily cap left a share unpaid.
       * Reviewed: it says the share waits and is claimable from tomorrow, which the claim
       * does — the side stays unstamped and the next day's claim pays it.
       */
      'bot.referral.gift_daily_cap',
      'bot.referral.gift_disabled',
      'bot.referral.gift_nothing',
      'bot.referral.share_button',
      'bot.referral.unconfigured',
      /*
       * Round 11 B6, reviewed: the customer's reminder switch. Each names only what this head
       * does — the expiry and volume reminders stop or resume — and promises no flow beyond it.
       */
      'bot.reminders.opt_in_button',
      'bot.reminders.opt_out_button',
      'bot.reminders.opted_in',
      'bot.reminders.opted_out',
      'bot.reminders.unavailable',
      'bot.request_unavailable',
      'bot.reseller_request.already_reseller',
      'bot.reseller_request.answer_invalid',
      'bot.reseller_request.button_back',
      'bot.reseller_request.button_edit',
      'bot.reseller_request.button_reply',
      'bot.reseller_request.button_send',
      'bot.reseller_request.button_skip',
      'bot.reseller_request.button_start',
      'bot.reseller_request.cooldown',
      'bot.reseller_request.intro',
      'bot.reseller_request.question',
      'bot.reseller_request.question_optional',
      'bot.reseller_request.reply_prompt',
      'bot.reseller_request.reply_sent',
      'bot.reseller_request.status_conversing',
      'bot.reseller_request.status_pending',
      'bot.reseller_request.submitted',
      'bot.reseller_request.summary',
      // No standing now: no login, no second application, and support is the way on.
      'bot.reseller_request.suspended',
      'bot.reseller_request.thread_closed',
      'bot.reseller_request.unavailable',
      // PR-4: «ورود به پنل وب» — the button, the one-time link and its URL button, and the two
      // answers when no link is issued. Reviewed: the link message promises ten minutes and
      // one use, which `ResellerWebAccessService.issueLink` / `exchange` enforce.
      // The active reseller's own page: it welcomes and promises a one-use login, nothing else.
      'bot.reseller_web.home',
      'bot.reseller_web.link',
      'bot.reseller_web.link_button',
      'bot.reseller_web.link_rate_limited',
      'bot.reseller_web.open_button',
      'bot.reseller_web.renew_button',
      'bot.reseller_web.unavailable',
      'bot.service.action_in_progress',
      'bot.service.action_not_allowed',
      'bot.service.action_requested',
      'bot.service.action_unavailable',
      'bot.service.add_devices_button',
      // R5C-1 item 4: drawn now (the service card's own «⏳ خرید زمان اضافه»), under the same
      // conditions as the extra-traffic button beside it.
      'bot.service.add_time_button',
      'bot.service.add_traffic_button',
      'bot.service.addon_ask_time',
      'bot.service.addon_ask_traffic',
      'bot.service.addon_both_button',
      'bot.service.addon_choice',
      'bot.service.addon_custom_button',
      'bot.service.addon_invalid_time',
      'bot.service.addon_invalid_traffic',
      'bot.service.addon_option',
      // R5C-1 item 4: what the payment message of a wallet-paid package says until the receipt
      // replaces it. It claims only that the package is being applied, never that it was.
      'bot.service.addon_paid',
      /*
       * Round 10, D1: «تمدید خودکار». Reviewed: the ON button and the question ASK and record
       * nothing — the question names the most it will charge and that a short wallet is told
       * once and charged nothing; only the confirm button records the consent; OFF acts at
       * once; the two toasts say what changed; one sentence answers every refusal.
       */
      'bot.service.auto_renew_ask',
      'bot.service.auto_renew_confirm_button',
      'bot.service.auto_renew_disable_button',
      'bot.service.auto_renew_disabled',
      'bot.service.auto_renew_enable_button',
      'bot.service.auto_renew_enabled',
      'bot.service.auto_renew_unavailable',
      // R3 item 9: a button label; it puts the service card back in the same message.
      'bot.service.back_to_card_button',
      'bot.service.back_to_list_button',
      'bot.service.back_to_menu_button',
      // RickPanel restrictions: status labels, explicit category changes and refresh-only navigation.
      'bot.service.blocks_allowed',
      'bot.service.blocks_back',
      'bot.service.blocks_back_alert',
      'bot.service.blocks_blocked',
      'bot.service.blocks_busy',
      'bot.service.blocks_button',
      'bot.service.blocks_cancel',
      'bot.service.blocks_changed',
      'bot.service.blocks_cooldown_alert',
      'bot.service.blocks_discard_locked',
      'bot.service.blocks_inherited',
      'bot.service.blocks_inherited_alert',
      'bot.service.blocks_refresh',
      'bot.service.blocks_save',
      'bot.service.blocks_screen',
      'bot.service.blocks_unavailable',
      'bot.service.capability_unsupported',
      /*
       * WP-A6: the location change. Its copy was reviewed against this case's rule: the
       * request's answer promises an outcome message, which the notification lane sends for
       * every customer-requested operation, and the confirmation promises new connection
       * details only IF they change — which the delivery lane sends when a move rotates the
       * link. Neither promises the link survives.
       */
      'bot.service.change_location_button',
      'bot.service.connected_ack',
      'bot.service.devices_choice',
      'bot.service.devices_option',
      // Package E: the connection-files button and its three answers.
      'bot.service.files_button',
      // R11 A4: «دریافت فایل‌های جدید» on a files-only panel — its button, ask, confirm, cooldown.
      'bot.service.files_new_ask',
      'bot.service.files_new_button',
      'bot.service.files_new_confirm_button',
      'bot.service.files_new_cooldown',
      'bot.service.files_partial',
      'bot.service.files_rate_limited',
      'bot.service.files_unavailable',
      'bot.service.link_button',
      'bot.service.list',
      'bot.service.list_empty',
      'bot.service.list_item_button',
      'bot.service.location_choice',
      'bot.service.location_confirm_button',
      'bot.service.location_confirm_free',
      'bot.service.location_cooldown',
      'bot.service.location_limit',
      'bot.service.location_option',
      'bot.service.location_option_free',
      'bot.service.location_requested',
      'bot.service.location_same',
      'bot.service.next_page_button',
      'bot.service.not_found',
      'bot.service.note_button',
      'bot.service.note_cleared',
      'bot.service.note_invalid',
      'bot.service.note_prompt',
      'bot.service.note_saved',
      // Codex review of #116: a request whose operation had ended is drawn with its notice.
      'bot.service.notice_action_failed',
      'bot.service.page_button',
      /*
       * Track 3 §1: the answer to opening a card whose account the panel said, twice, it
       * does not have. It claims nothing was done to the service — nothing was — and sends
       * the customer to support, which `sp:` opens on this head.
       */
      'bot.service.panel_missing',
      'bot.service.prev_page_button',
      'bot.service.provisioning',
      'bot.service.refresh_button',
      /*
       * R3 item 7: the notice on the refresh button when the panel could not be read. It
       * claims nothing happened and asks only for a later retry of a READ.
       */
      'bot.service.refresh_failed',
      'bot.service.refresh_requested',
      'bot.service.refresh_too_soon',
      'bot.service.refund_request_ask',
      'bot.service.refund_request_button',
      'bot.service.refund_request_confirm_button',
      'bot.service.refund_request_pending',
      'bot.service.refund_request_reason_invalid',
      'bot.service.refund_request_reason_prompt',
      'bot.service.refund_request_registered',
      'bot.service.refund_request_unavailable',
      'bot.service.renew_button',
      'bot.service.renew_choose',
      /*
       * Owner rule 2026-10-18: an imported service's renewal lists its panel's current plans,
       * and says in this sentence when the panel sells none — never an error.
       */
      'bot.service.renew_no_plan',
      'bot.service.renew_option_button',
      /*
       * R2 (item 11): a wallet-paid renewal's payment message is CLOSED into this sentence
       * (no buttons) — it says the renewal is on its way, not "order paid" — and the renewal
       * result that follows from the notification lane carries the one details button. Both
       * name a step this head takes: `SERVICE_RENEWED` is announced for every RENEW that
       * succeeds, and `s:` opens the service card.
       */
      'bot.service.renew_paid',
      'bot.service.renew_unavailable',
      'bot.service.renewed_details_button',
      'bot.service.resume_button',
      // B8: the switch asks first, in both directions; only the confirm acts.
      'bot.service.resume_confirm',
      'bot.service.resume_confirm_button',
      'bot.service.rotate_ask',
      'bot.service.rotate_button',
      'bot.service.rotate_confirm_button',
      'bot.service.rotate_cooldown',
      'bot.service.search_button',
      'bot.service.search_invalid',
      'bot.service.search_label_button',
      'bot.service.search_none',
      'bot.service.search_prompt',
      'bot.service.search_results',
      // Track 3 §1: the support button on `bot.service.panel_missing` (`sp:`).
      'bot.service.support_button',
      'bot.service.suspend_button',
      'bot.service.suspend_confirm',
      'bot.service.suspend_confirm_button',
      'bot.service.toggle_cancel_button',
      /*
       * Package F: a customer hands a service to another customer. Reviewed, one at a time:
       * the button and the prompt ASK and move nothing; the confirmation names what moves
       * and says the note is cleared; only its button transfers; `transfer_done` is said
       * once the transfer committed, and again to a repeated tap of the same transfer; the
       * three recipient refusals each ask for the id again, and unknown and blocked are ONE
       * sentence; `transfer_unavailable` is one sentence for every reason about the service.
       * `transfer_details_button` is the recipient notification's button, drawn by
       * `notificationButtons` for the lane — `transfer_received` itself is the lane's.
       */
      'bot.service.transfer_button',
      'bot.service.transfer_confirm',
      'bot.service.transfer_confirm_button',
      'bot.service.transfer_details_button',
      'bot.service.transfer_done',
      'bot.service.transfer_prompt',
      'bot.service.transfer_recipient_invalid',
      'bot.service.transfer_recipient_self',
      'bot.service.transfer_recipient_unavailable',
      'bot.service.transfer_unavailable',
      /*
       * `bot.service.terminate_button`, `terminate_confirm` and `terminate_confirm_button`
       * LEFT this set in WP15 G1: a customer can no longer terminate, and a stale tap is
       * answered `bot.service.capability_unsupported`. The keys stay in the catalogue —
       * removing one is a contract change of its own — and nothing here sends them.
       */
      'bot.service.tutorial_button',
      // RickPanel connection words: the button, the words, and the two honest «not now» answers.
      'bot.service.words',
      'bot.service.words_button',
      'bot.service.words_unavailable',
      'bot.service.words_unavailable_link',
      /*
       * The digital shop. Reviewed against this case's rule: it promises an invoice in this chat
       * (the Stars lane sends one for every open attempt), the Mini App for a form and for what was
       * bought (both buttons open it), and a message when an order is ready (the order lane's own).
       */
      'bot.shop.add_button',
      'bot.shop.buy_button',
      'bot.shop.by_hand',
      'bot.shop.cancel_ask',
      'bot.shop.cancel_button',
      'bot.shop.cancel_confirm_button',
      'bot.shop.category',
      'bot.shop.changed',
      'bot.shop.closed',
      'bot.shop.detail_duration',
      'bot.shop.detail_region',
      'bot.shop.detail_value',
      'bot.shop.detail_warranty',
      'bot.shop.empty',
      'bot.shop.fewer_button',
      'bot.shop.fill_form_button',
      'bot.shop.home',
      'bot.shop.home_button',
      'bot.shop.instant',
      'bot.shop.item_button',
      'bot.shop.missing',
      'bot.shop.more_button',
      'bot.shop.no_orders',
      'bot.shop.note_pay',
      'bot.shop.note_period',
      'bot.shop.note_period_ended',
      'bot.shop.note_period_pending',
      'bot.shop.note_receive',
      'bot.shop.note_refund_asked',
      'bot.shop.note_refund_declined',
      'bot.shop.note_stars_wallet_consented',
      'bot.shop.note_stars_wallet_offer',
      'bot.shop.note_wait',
      'bot.shop.note_warranty',
      'bot.shop.note_warranty_open',
      'bot.shop.note_web',
      'bot.shop.order',
      'bot.shop.order_button',
      'bot.shop.orders',
      'bot.shop.orders_button',
      'bot.shop.out_of_stock',
      'bot.shop.price_stars',
      'bot.shop.product',
      'bot.shop.receive_button',
      'bot.shop.refresh_button',
      'bot.shop.refund_ask',
      'bot.shop.refund_button',
      'bot.shop.sold_out_button',
      'bot.shop.stars_wallet_consent_button',
      'bot.shop.state_awaiting',
      'bot.shop.state_cancelled',
      'bot.shop.state_delivered',
      'bot.shop.state_expired',
      'bot.shop.state_paid',
      'bot.shop.state_partial',
      'bot.shop.state_preparing',
      'bot.shop.state_refunded',
      'bot.shop.state_refunding',
      'bot.shop.variant',
      'bot.shop.warranty_ask',
      'bot.shop.warranty_button',
      'bot.shop.warranty_opened',
      'bot.start.welcome',
      'bot.start.welcome_back',
      'bot.support.contact',
      'bot.support.contact_button',
      /*
       * WP-A7: the ticket desk. The list, the chooser, the two prompts and their
       * refusals, the conversation view, the close question, and the reply's buttons —
       * every one reached by a button or a window this head draws.
       */
      'bot.support.tickets_button',
      'bot.support.unconfigured',
      // Program §6: the terms gate's screen, its stale-button answer, the acceptance and
      // the accept button — all drawn by `termsGatedAct`.
      'bot.terms.accept_button',
      'bot.terms.accepted',
      'bot.terms.required',
      'bot.terms.updated',
      'bot.ticket.already_closed',
      'bot.ticket.attachment_too_large',
      'bot.ticket.attachment_type_refused',
      'bot.ticket.back_button',
      'bot.ticket.category_button',
      'bot.ticket.choose_category',
      'bot.ticket.close_ask',
      'bot.ticket.close_button',
      'bot.ticket.close_confirm_button',
      'bot.ticket.closed',
      'bot.ticket.created',
      'bot.ticket.list',
      'bot.ticket.list_empty',
      'bot.ticket.list_item_button',
      'bot.ticket.message_invalid',
      'bot.ticket.message_limit',
      'bot.ticket.message_prompt',
      'bot.ticket.new_button',
      'bot.ticket.no_categories',
      'bot.ticket.not_found',
      'bot.ticket.open_limit',
      'bot.ticket.reopen_button',
      'bot.ticket.reply_button',
      'bot.ticket.reply_prompt',
      'bot.ticket.reply_sent',
      'bot.ticket.view',
      'bot.ticket.view_button',
      // `bot.trial.button` left in F5: the catalogue no longer draws a trial button.
      // R1: the panel choice, when more than one panel offers a trial.
      'bot.trial.choose_panel',
      'bot.trial.issued',
      'bot.trial.panel_button',
      'bot.trial.unavailable',
      'bot.tutorial.android',
      'bot.tutorial.android_button',
      'bot.tutorial.choose',
      'bot.tutorial.ios',
      'bot.tutorial.ios_button',
      'bot.tutorial.linux',
      'bot.tutorial.linux_button',
      'bot.tutorial.macos',
      'bot.tutorial.macos_button',
      // WP-A10: «🧩 سایر», drawn only while an app the customer may see is filed there.
      'bot.tutorial.other_button',
      'bot.tutorial.windows',
      'bot.tutorial.windows_button',
      'bot.unknown_command',
      'bot.username.automatic_button',
      'bot.username.choose',
      'bot.username.custom_button',
      'bot.username.exhausted',
      'bot.username.instructions',
      'bot.username.invalid',
      'bot.username.mode_unavailable',
      'bot.username.stale',
      'bot.username.taken',
      'bot.username.unavailable',
      // R10 D4: gift cards — the wallet button, the ask, and the three answers.
      'bot.wallet.gift_card_ask',
      'bot.wallet.gift_card_button',
      'bot.wallet.gift_card_ineligible',
      'bot.wallet.gift_card_invalid',
      'bot.wallet.gift_card_limit',
      'bot.wallet.gift_card_own',
      'bot.wallet.gift_card_rate_limited',
      'bot.wallet.gift_card_redeemed',
      'bot.wallet.gift_card_rejected',
      'bot.wallet.gift_card_unavailable',
      // `bot.wallet.history_button` left in NEXA v095 PR-4 F: the wallet page draws no «تراکنش‌ها».
      'bot.wallet.insufficient',
      'bot.wallet.negative_balance',
      // Owner spec §2.2: a button label under a wallet credit, opening the wallet screen.
      'bot.wallet.open_button',
      'bot.wallet.topup_above_maximum',
      'bot.wallet.topup_amount_invalid',
      'bot.wallet.topup_amount_prompt',
      'bot.wallet.topup_below_minimum',
      'bot.wallet.topup_button',
      'bot.wallet.topup_close_button',
      'bot.wallet.topup_closed',
      'bot.wallet.topup_expired',
      'bot.wallet.topup_method_button',
      'bot.wallet.topup_method_gift_button',
      'bot.wallet.topup_method_prompt',
      'bot.wallet.topup_none_available',
      'bot.wallet.topup_refused',
      'bot.wallet.topup_unavailable',
      /*
       * The wheel's screens, reviewed: a turning wheel says the result is recorded, which it is
       * before the animation starts; a reward is called added only from DELIVERED; an unanswered
       * delivery is called safe because the award row stays; "closed" and "being followed up" are
       * an operator's own decision and queue.
       */
      'bot.wheel.back_button',
      'bot.wheel.choose_button',
      'bot.wheel.choose_service',
      'bot.wheel.claim',
      'bot.wheel.closed',
      'bot.wheel.confirm_button',
      'bot.wheel.confirm_service',
      'bot.wheel.delivered',
      'bot.wheel.delivering',
      'bot.wheel.disabled',
      'bot.wheel.forfeit_button',
      'bot.wheel.forfeited',
      'bot.wheel.ineligible',
      'bot.wheel.leave_warning',
      'bot.wheel.left',
      'bot.wheel.menu',
      'bot.wheel.needs_attention',
      'bot.wheel.next_button',
      'bot.wheel.no_prize',
      'bot.wheel.no_service',
      'bot.wheel.odds',
      'bot.wheel.odds_button',
      'bot.wheel.odds_quota',
      'bot.wheel.other_service_button',
      'bot.wheel.page',
      'bot.wheel.paused',
      'bot.wheel.plan_details',
      'bot.wheel.points',
      'bot.wheel.points_won',
      'bot.wheel.previous_button',
      'bot.wheel.progress_queued',
      'bot.wheel.progress_uncertain',
      'bot.wheel.progress_working',
      'bot.wheel.ready',
      'bot.wheel.result',
      'bot.wheel.show_result_button',
      'bot.wheel.spin_button',
      'bot.wheel.spinning',
      'bot.wheel.table_changed',
      'bot.wheel.target_plan',
      'bot.wheel.target_points',
      'bot.wheel.target_service',
      'bot.wheel.target_wallet',
      'bot.wheel.test_button',
      'bot.wheel.test_mode',
      'bot.wheel.unpublished',
      'bot.wheel.wait',
    ]);

    /*
     * 5T's nineteen and 6A's seventeen, kept as their own assertion rather than merged
     * into the list above — because they are ADMIN-facing, and the rule this case
     * enforces is about what a CUSTOMER is promised. Merging them would quietly widen
     * a customer-copy review into "any text the runtime sends".
     *
     * Reviewed against the same rule anyway: none of them instructs anybody to do
     * something this head cannot do. The ones that name commands print `/link`,
     * `/role` and `/service`, which `intentOf` parses — and
     * `telegram-command-menu.test.ts` is what proves all three are parsed and
     * deliberately unregistered.
     *
     * `bot.menu.admin` and `bot.admin.receipt_awaiting` are NOT here and must not be:
     * the first is a keyboard label the messenger draws from the shared constant, and
     * the second is the notification lane's, sent by the dispatcher.
     */
    const adminKeys = [...sent].filter((key) => key.startsWith('bot.admin.')).sort();
    expect(adminKeys).toEqual([
      /*
       * WP1's seven, the administrator roster. Reviewed against the same rule and
       * against one more that matters most here: not one of them carries credential
       * material. `bot.admin.admin_detail` renders a username, a display name, a
       * status, role keys and a numeric Telegram id, and there is no key in this
       * group for a password, a hash, a session, an IP or a user agent — a reset is
       * the Web Admin's and a session listing stays there, because this message is
       * forwardable for ever.
       */
      'bot.admin.admin_detail',
      'bot.admin.admin_disable_button',
      'bot.admin.admin_enable_button',
      'bot.admin.admin_gone',
      'bot.admin.admin_status_changed',
      'bot.admin.admins_back_button',
      'bot.admin.admins_none',
      /*
       * Spec §7's client apps section, reviewed: the list, one app with and without a
       * video, the prompt and its cancel, the delete ask-then-act pair, and the answers.
       * None carries the video or its reference — an app is named by the operator's own
       * name and icon, carried as a value — and the stale answer stores nothing.
       */
      'bot.admin.app_back_button',
      'bot.admin.app_detail_no_video',
      'bot.admin.app_detail_video',
      'bot.admin.app_not_found',
      'bot.admin.app_video_cancel_button',
      'bot.admin.app_video_cancelled',
      'bot.admin.app_video_delete_ask',
      'bot.admin.app_video_delete_button',
      'bot.admin.app_video_delete_confirm_button',
      'bot.admin.app_video_deleted',
      'bot.admin.app_video_prompt',
      'bot.admin.app_video_saved',
      'bot.admin.app_video_set_button',
      'bot.admin.app_video_stale',
      'bot.admin.approve_button',
      'bot.admin.approved',
      'bot.admin.apps_back_button',
      'bot.admin.apps_button',
      'bot.admin.apps_empty',
      'bot.admin.apps_section',
      // Confirm and select are served only by the authenticated assistant callbacks.
      'bot.admin.assistant',
      'bot.admin.assistant_button',
      'bot.admin.assistant_cancel',
      'bot.admin.assistant_confirm',
      /*
       * WP10 follow-up's twelve, Block User from the receipt. Reviewed against the same rule:
       * every one names a step the runtime routes (`xa:`…`xd:` and the reason capture), and
       * none carries a price, a link or a credential — the reason is operator text shown back
       * only to the administrator who typed it.
       */
      'bot.admin.block_already',
      'bot.admin.block_ask',
      'bot.admin.block_button',
      'bot.admin.block_cancel_button',
      'bot.admin.block_cancelled',
      'bot.admin.block_confirm',
      'bot.admin.block_confirm_button',
      'bot.admin.block_expired',
      'bot.admin.block_reason_invalid',
      'bot.admin.block_reason_prompt',
      'bot.admin.block_yes_button',
      'bot.admin.blocked_from_receipt',
      /*
       * WP5's twenty-eight, the categories section (the twenty-seven here and
       * `bot.admin.product_gone` further down). Reviewed against the same rule: the
       * commands they name — `/category_new`, `/category_rename`, `/category_emoji` — are
       * parsed by `intentOf` and deliberately unregistered, which
       * `telegram-command-menu.test.ts` asserts. None of them carries a price, a panel
       * or anything a customer bought: a category is a name, two flags and a count.
       */
      'bot.admin.categories_back_button',
      'bot.admin.categories_button',
      'bot.admin.categories_next_button',
      'bot.admin.categories_none',
      'bot.admin.categories_previous_button',
      'bot.admin.categories_section',
      'bot.admin.category_activate_button',
      'bot.admin.category_deactivate_button',
      'bot.admin.category_delete_ask',
      'bot.admin.category_delete_button',
      'bot.admin.category_delete_confirm_button',
      'bot.admin.category_deleted',
      'bot.admin.category_detail',
      'bot.admin.category_down_button',
      'bot.admin.category_gone',
      'bot.admin.category_hide_button',
      'bot.admin.category_moved',
      'bot.admin.category_not_empty',
      'bot.admin.category_pick',
      'bot.admin.category_pick_none',
      'bot.admin.category_products',
      'bot.admin.category_products_button',
      'bot.admin.category_products_more_button',
      'bot.admin.category_products_none',
      'bot.admin.category_show_button',
      'bot.admin.category_up_button',
      'bot.admin.category_usage',
      /*
       * Payment File 02 §12's eleven, the credit-to-wallet disposition. Reviewed against
       * the same rule: the button is drawn only for BOTH keys the credit charges, the
       * prompt reads one message from one administrator for five minutes, and nothing
       * moves until `credit_confirm` has stated the exact amount and been confirmed.
       */
      'bot.admin.credit_amount_invalid',
      'bot.admin.credit_amount_prompt',
      'bot.admin.credit_button',
      'bot.admin.credit_cancel_button',
      'bot.admin.credit_cancelled',
      'bot.admin.credit_confirm',
      'bot.admin.credit_confirm_button',
      'bot.admin.credit_currency',
      'bot.admin.credit_expired',
      'bot.admin.credit_no_receipt',
      'bot.admin.credited',
      /*
       * WP2's eleven, the customers section. Reviewed against the same rule, and
       * against the one that matters most for a screen about a PERSON: not one of
       * them carries anything the customer bought. No wallet balance, no order, no
       * service, no subscription reference, no provider username — each of those is a
       * different permission, and this message is as forwardable as the rest.
       *
       * `bot.admin.customers_section` names `/customer <telegram id>`, which
       * `intentOf` parses and `telegram-command-menu.test.ts` proves is deliberately
       * unregistered — the same standing the three commands above it have.
       *
       * `bot.admin.customer_gone` is ONE answer for unknown, malformed, another
       * tenant's and not-matched, so an administrator cannot use this surface to
       * discover whether an id names anybody here.
       */
      /*
       * WP10G (closing OQ-WP10F-03): the customers section's block is ask → the typed
       * reason → a restating confirm, and its unblock asks first. Each step has one
       * sentence, reviewed: every one names a state this head produces, and the
       * "expired"/"cancelled" ones say nothing was blocked.
       */
      'bot.admin.customer_block_already',
      'bot.admin.customer_block_ask',
      'bot.admin.customer_block_button',
      'bot.admin.customer_block_cancelled',
      'bot.admin.customer_block_confirm',
      'bot.admin.customer_block_expired',
      'bot.admin.customer_block_reason_prompt',
      'bot.admin.customer_detail',
      'bot.admin.customer_gone',
      'bot.admin.customer_status_changed',
      'bot.admin.customer_unblock_ask',
      'bot.admin.customer_unblock_button',
      'bot.admin.customer_unblock_confirm_button',
      'bot.admin.customer_usage',
      'bot.admin.customers_back_button',
      'bot.admin.customers_button',
      'bot.admin.customers_more_button',
      'bot.admin.customers_none',
      'bot.admin.customers_section',
      'bot.admin.description_capture_denied',
      'bot.admin.description_capture_done',
      'bot.admin.description_capture_expired',
      'bot.admin.description_capture_rejected',
      'bot.admin.linked',
      'bot.admin.panel',
      /*
       * 6B's nineteen, the panels section. Reviewed against the same rule, and one
       * property matters more here than "does it promise a flow": none of these
       * carries a credential, a base URL, a masked stand-in for either, or a
       * provider's response body. `bot.admin.panel_detail` renders the failure KIND
       * from the frozen taxonomy and never the text a provider returned, and no key
       * in this group offers to create or rotate a credential — that is the Web
       * Admin's, and `BotRuntimeDeps.panelAdmin` cannot reach it.
       *
       * `bot.admin.panel_not_validated` is the only refusal here with its own
       * sentence, because it is the only one an administrator can resolve without
       * leaving the screen: the Test button is on it.
       */
      'bot.admin.panel_archive_ask',
      'bot.admin.panel_archive_button',
      'bot.admin.panel_archive_confirm_button',
      'bot.admin.panel_archived',
      'bot.admin.panel_detail',
      'bot.admin.panel_disable_button',
      'bot.admin.panel_disabled',
      'bot.admin.panel_enable_button',
      'bot.admin.panel_enabled',
      'bot.admin.panel_gone',
      'bot.admin.panel_not_validated',
      'bot.admin.panel_test_button',
      'bot.admin.panel_test_replayed',
      'bot.admin.panel_tested',
      'bot.admin.panel_unavailable',
      'bot.admin.panel_username_usage',
      'bot.admin.panels_button',
      'bot.admin.panels_more_button',
      'bot.admin.panels_none',
      'bot.admin.panels_section',
      'bot.admin.product_gone',
      'bot.admin.receipt',
      // WP10 follow-up §5: a stale button is told which way the receipt was decided.
      'bot.admin.receipt_already_approved',
      'bot.admin.receipt_already_credited',
      'bot.admin.receipt_already_rejected',
      'bot.admin.receipt_gone',
      'bot.admin.receipts_button',
      'bot.admin.receipts_list',
      'bot.admin.receipts_none',
      /*
       * WP19: the review card of a customer's service refund request and its two
       * captures. Reviewed against this case's rule: approval names the amount and
       * says the account is deleted before anything is credited (`confirm`,
       * `executing`), never that money has moved; a stale or forged tap is told the
       * request is closed, expired or cannot be executed, and decides nothing.
       */
      'bot.admin.refund_request_amount_invalid',
      'bot.admin.refund_request_amount_prompt',
      'bot.admin.refund_request_approve_button',
      'bot.admin.refund_request_cancel_button',
      'bot.admin.refund_request_cancelled',
      'bot.admin.refund_request_closed',
      'bot.admin.refund_request_confirm',
      'bot.admin.refund_request_confirm_button',
      'bot.admin.refund_request_executing',
      'bot.admin.refund_request_expired',
      'bot.admin.refund_request_not_executable',
      'bot.admin.refund_request_reject_button',
      'bot.admin.refund_request_reject_invalid',
      'bot.admin.refund_request_reject_prompt',
      'bot.admin.refund_request_rejected',
      'bot.admin.refund_request_service_button',
      'bot.admin.refund_request_user_button',
      'bot.admin.refused',
      'bot.admin.reject_button',
      /*
       * File 01 §7 (the owner's correction to WP10): the rejection's mandatory reason — the
       * prompt, its refusal, the restating confirmation and the outcomes. The reason is
       * operator text shown back to the administrator who typed it, and then to the customer.
       */
      'bot.admin.reject_cancel_button',
      'bot.admin.reject_cancelled',
      'bot.admin.reject_confirm',
      'bot.admin.reject_confirm_button',
      'bot.admin.reject_expired',
      'bot.admin.reject_reason_invalid',
      'bot.admin.reject_reason_prompt',
      'bot.admin.rejected',
      /*
       * The reminder settings section (Phase 6C). Ten keys, each reviewed against this
       * case's rule — none of them instructs an administrator to do something this head
       * cannot do, and the one that comes closest says the opposite: the section states
       * that turning a reminder family off is done in the Web Admin, because all three
       * flags are TENANT_WIDE and ADR-0010 wants a typed confirmation there.
       *
       * What this list pins is the SET of keys the runtime source names, not the set it
       * was observed sending — `sent` is scraped from the file. Adding a key here is
       * therefore a review checkpoint rather than a reachability proof, which is
       * exactly what the surrounding comment says it is for.
       */
      'bot.admin.reminder_choose',
      'bot.admin.reminder_expiry_first_button',
      'bot.admin.reminder_expiry_second_button',
      'bot.admin.reminder_refused',
      'bot.admin.reminder_saved',
      'bot.admin.reminder_usage_final_button',
      'bot.admin.reminder_usage_first_button',
      'bot.admin.reminder_usage_second_button',
      'bot.admin.reminders_button',
      'bot.admin.reminders_section',
      'bot.admin.reseller_request.already_reseller',
      'bot.admin.reseller_request.button_cancel',
      'bot.admin.reseller_request.button_confirm',
      'bot.admin.reseller_request.button_reject_plain',
      'bot.admin.reseller_request.cancelled',
      'bot.admin.reseller_request.closed',
      'bot.admin.reseller_request.confirm',
      'bot.admin.reseller_request.done_approved',
      'bot.admin.reseller_request.done_message',
      'bot.admin.reseller_request.done_rejected',
      'bot.admin.reseller_request.message_prompt',
      'bot.admin.reseller_request.reject_prompt',
      'bot.admin.reseller_request.start_bot',
      'bot.admin.reseller_request.tiers',
      /*
       * F1 (round N): the receipt review message's complete final record, and the notice a
       * tap on an already-finalised review message is answered with. Reviewed against the
       * same rule: the record restates facts of a decision already committed, and each
       * notice names the recorded disposition and offers nothing to do again.
       */
      'bot.admin.review_final',
      // Codex review of #113: the bounded caption of a record too long for one; the record follows.
      'bot.admin.review_final_short',
      'bot.admin.review_repeat_approved',
      'bot.admin.review_repeat_blocked',
      'bot.admin.review_repeat_credited',
      'bot.admin.review_repeat_gone',
      'bot.admin.review_repeat_rejected',
      'bot.admin.revoke_button',
      'bot.admin.revoked',
      // W16: `/role` changes nothing; it says where roles are changed, which exists.
      'bot.admin.role_web_only',
      'bot.admin.section',
      'bot.admin.section_button',
      'bot.admin.service',
      /*
       * The disambiguation screen (the Codex round on this branch). It carries no
       * action and no identity: one button per match, each opening the ordinary
       * detail. The detail is where the panel and the customer are named, and where
       * the seven action buttons live — a screen that has not established WHICH
       * service the operator means must not offer to end one.
       */
      'bot.admin.service_ambiguous',
      'bot.admin.service_customer_button',
      'bot.admin.service_gone',
      'bot.admin.service_planned',
      'bot.admin.service_reconcile_button',
      'bot.admin.service_resend_button',
      'bot.admin.service_resent',
      'bot.admin.service_resume_button',
      'bot.admin.service_retry_button',
      // RickPanel rotation: a button, the question it asks, and the confirmation. None
      // carries a link, old or new; the customer receives the new one from delivery.
      'bot.admin.service_rotate_link_ask',
      'bot.admin.service_rotate_link_button',
      'bot.admin.service_rotate_link_confirm_button',
      'bot.admin.service_suspend_button',
      'bot.admin.service_sync_button',
      'bot.admin.service_terminate_ask',
      'bot.admin.service_terminate_button',
      'bot.admin.service_terminate_confirm_button',
      'bot.admin.service_unavailable',
      /*
       * WP3's seven, the browsable half of the services section and the two things a
       * service screen was missing. Reviewed against the same rule, and against the
       * one that matters most for a screen about somebody's ACCOUNT: none of them
       * carries a subscription URL, a subscription ref or a provider client id. What
       * the browse list prints is the provider username, which is the handle an
       * operator types into the panel and is not a credential — the queue above it has
       * printed exactly that since 6A.
       *
       * `bot.admin.service_customer_button` links to `bot.admin.customer_detail`,
       * already in this list, so the two screens together still carry nothing the
       * customer bought beyond the one service the administrator was already looking
       * at.
       *
       * `bot.admin.service_usage` names `/service <username or id>`, which `intentOf`
       * parses and `telegram-command-menu.test.ts` proves is deliberately unregistered
       * — the same standing `/customer`, `/link` and `/role` have.
       */
      'bot.admin.service_usage',
      'bot.admin.services_back_button',
      'bot.admin.services_browse',
      'bot.admin.services_browse_button',
      'bot.admin.services_browse_none',
      'bot.admin.services_button',
      'bot.admin.services_more_button',
      'bot.admin.services_none',
      'bot.admin.services_section',
      'bot.admin.usage',
      'bot.admin.username_automatic_button',
      'bot.admin.username_button',
      'bot.admin.username_custom_button',
      'bot.admin.username_refused',
      'bot.admin.username_section',
      'bot.admin.username_strategy_prefix_random',
      'bot.admin.username_strategy_random',
      'bot.admin.username_strategy_telegram_id_random',
    ]);

    /*
     * `منو` is "menu". The greetings pointed customers at one that does not exist.
     *
     * The sharper form of that rule is the loop below: every `/command` this product
     * writes to a customer must be a command `intentOf` actually recognises. That is
     * the defect generalised — the original copy did not fail because of the WORD
     * "menu", it failed because it instructed somebody to do something that could only
     * answer `bot.unknown_command`. A word list cannot notice `/orders` or `/support`
     * arriving in tenant-facing copy next release; this can.
     *
     * A deliberate non-rule: these bodies DO name amounts, and `bot.order.summary`
     * says "amount payable". That is a label on a number the customer is being shown,
     * not an instruction to pay, and a test that banned the word would be a test whose
     * exception list eventually covered every case it was meant to check.
     */
    /*
     * The word rule stops at the buttons that GO to the menu. Since the Telegram
     * bootstrap the main menu exists as a persistent keyboard, and the customer UX
     * completion's approved defaults name it on the back buttons; a body that still
     * points at a menu in PROSE (a greeting saying "use the menu") is the original
     * defect and stays refused.
     */
    const menuButtons: ReadonlySet<TemplateKey> = new Set<TemplateKey>([
      'bot.menu.main_button',
      'bot.service.back_to_menu_button',
      // R11 A11: the owner's «🏠 منوی اصلی» under an ended order — a button that goes to it (`mm:`).
      'bot.order.main_menu_button',
      // R6 item 3: the owner's welcome points at the persistent bottom menu AND names its
      // real buttons («🛒 خرید اشتراک», «🧪 سرویس تست»), which is the menu that exists — not
      // the prose "use the menu" this rule refuses. Pinned to this one key.
      'bot.start.welcome',
      // B1: the unknown-text answer points at the menu BUTTONS and the main menu follows it at
      // once («❌ پیام شما شناسایی نشد. لطفاً از دکمه‌های منو استفاده کنید.»): the menu exists.
      'bot.unknown_command',
      // R10 D2: a stale or switched-off owner button points at the menu that exists: «/start»
      // redraws the persistent keyboard (and /start is answered, which the loop below checks).
      // Pinned to this one key.
      'bot.custom_button.unavailable',
      // R11 B7: the contact keyboard's cancel label — a button that brings the main menu back.
      'bot.phone.cancel_button',
    ]);
    for (const key of new Set([...reachable, ...sent])) {
      const body = CATALOGUE_FA[key];
      expect(body, `${key} has no body`).toBeTypeOf('string');
      if (!menuButtons.has(key)) {
        expect(body, `${key} points the customer at a menu that does not exist`).not.toContain(
          'منو',
        );
      }
      for (const [, command] of body.matchAll(/(?:^|\s)(\/[a-z_]+)/g)) {
        expect(
          intentOf({ message: { text: command } }).intent,
          `${key} tells the customer to send ${command}, which this bot does not answer`,
        ).not.toBe('UNSUPPORTED');
      }
    }
  });

  it('refuses the same ids in the OPERATOR search, not only at the webhook', () => {
    /*
     * One definition of what a Telegram id is, used on both sides.
     *
     * The list query took `z.string().max(32)`, so `?telegramUserId=12ab` was
     * accepted, matched nothing and returned an empty page — which says "no such
     * customer" when the truth is "that is not an id". It also made a comment in
     * `users.tsx` false, because that comment justified client-side validation by
     * the server's 400.
     */
    expect(customerListQuerySchema.safeParse({ telegramUserId: '5551234567' }).success).toBe(true);
    for (const malformed of ['12ab', '0', '0777', '-1', '55 512', '', ' 5551234567']) {
      expect(
        customerListQuerySchema.safeParse({ telegramUserId: malformed }).success,
        `accepted ${JSON.stringify(malformed)} as a Telegram id`,
      ).toBe(false);
    }
    // A USERNAME search stays a bounded free string: a half-remembered username is
    // what an operator actually has, and refusing one would remove the feature.
    expect(customerListQuerySchema.safeParse({ username: 'al' }).success).toBe(true);
  });

  it('gives the customer entity ONE name in the frozen contract', () => {
    /*
     * `UserId` is canonical and `CustomerId` must not exist.
     *
     * A type alias is invisible to every other test in this suite — it compiles,
     * nothing imports it, and the duplicate vocabulary it creates is exactly what
     * `customer.ts` argues against three lines above where the alias was. Read from
     * the SOURCE, because a removed export leaves no runtime trace to assert on.
     */
    const source = readFileSync(
      resolve(import.meta.dirname, '../../packages/contracts/src/customer.ts'),
      'utf8',
    );
    // Anchored to column zero, so the sentence IN the replacement comment that
    // quotes the removed declaration is not mistaken for the declaration.
    expect(source).not.toMatch(/^export type CustomerId\b/m);
    expect(source).not.toMatch(/^export (?:const|interface|class) CustomerId\b/m);
    // And the barrel does not re-export it under any spelling.
    const barrel = readFileSync(
      resolve(import.meta.dirname, '../../packages/contracts/src/index.ts'),
      'utf8',
    );
    expect(barrel).not.toMatch(/\bCustomerId\b/);
  });
});

describe('the derivations Phase 4 depends on being stable', () => {
  it('pins the PRE-CONTRACT derivation, which nothing may mint from any more', () => {
    /*
     * Not a rule this product still follows — the opposite. A name is now chosen or
     * drawn under `service-username.ts`, canonicalised and reserved before the money
     * moves, and the four-to-twenty contract rejects the thirty-four characters below.
     *
     * This pins the OLD shape because several proofs are written as "what we mint is
     * not this", and a mutation that restores the derivation has to have something to
     * restore. `tests/unit/provider-ref.test.ts` names it as its mutation target.
     *
     * The rationale this comment used to carry — "deterministic, so a reconcile can ask
     * for this exact name" — was true and beside the point: a name STORED before the
     * provider call is askable-for just as well, and can exist before the service does.
     */
    const id = '01900000-0000-7000-8000-0000000000c1';
    expect(providerUsernameFor(id)).toBe('nx019000000000700080000000000000c1');
    expect(providerUsernameFor(id)).toBe(providerUsernameFor(id));
    expect(providerUsernameFor(id)).toMatch(/^nx[0-9a-f]{32}$/);
    expect(() => providerUsernameFor('not-a-uuid')).toThrow();
    // And the contract refuses it, which is the half that matters now: thirty-four
    // characters is outside four-to-twenty, so this shape can never be minted again.
    expect(isNewProviderUsername(providerUsernameFor(id))).toBe(false);
  });

  it('derives a referral code from the LAST 64 bits, so same-millisecond joiners differ', () => {
    // A UUIDv7 leads with a timestamp. Codes derived from the front would share a prefix
    // for everyone who joined the same millisecond, and look to a customer as though they
    // had been given somebody else's code.
    const a = referralCodeFor('01900000-0000-7000-8000-00000000000a');
    const b = referralCodeFor('01900000-0000-7000-8000-00000000000b');
    expect(a).not.toBe(b);
    expect(a).toHaveLength(8);
    // No ambiguous glyphs: this string is retyped by humans out of a chat.
    expect(a).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
    expect(referralCodeFor('01900000-0000-7000-8000-00000000000a')).toBe(a);
  });
});

describe('the financial rules, as integer arithmetic', () => {
  it('never uses a float, and rounds a percentage in the customer’s favour', () => {
    // 33% of 1000 is 330; of 1001 it is 330.33, rounded UP to 331, so the customer pays
    // 670 — at most the 67% they were promised. This line used to pin 330, and its comment
    // called truncation the customer's favour; it is the tenant's: a smaller discount is a
    // larger bill. `docs/wp8-pricing-audit.md` P5 records the correction.
    expect(discountAmountMinor('PERCENTAGE', 1000n, 33n)).toBe(330n);
    expect(discountAmountMinor('PERCENTAGE', 1001n, 33n)).toBe(331n);
    expect(1001n - discountAmountMinor('PERCENTAGE', 1001n, 33n)).toBeLessThanOrEqual(
      (1001n * 67n) / 100n,
    );
    expect(discountAmountMinor('PERCENTAGE', 1000n, 100n)).toBe(1000n);
    expect(discountAmountMinor('FIXED_AMOUNT', 1000n, 250n)).toBe(250n);
    expect(discountAmountMinor('PERCENTAGE', 0n, 50n)).toBe(0n);
    expect(discountAmountMinor('PERCENTAGE', 1000n, 0n)).toBe(0n);
  });

  it('clamps a discount one unit below the subtotal, so no commercial total reaches zero', () => {
    // Payment File 02 §14 (D4): a total of 0 confirmed and could not be settled, so the
    // clamp leaves one payable minor unit — and a promo code still cannot mint a credit.
    expect(clampDiscount(1000n, 1500n)).toBe(999n);
    expect(clampDiscount(1000n, 1000n)).toBe(999n);
    expect(clampDiscount(1000n, 999n)).toBe(999n);
    expect(clampDiscount(1000n, 400n)).toBe(400n);
    expect(clampDiscount(1000n, -5n)).toBe(0n);
    // Nothing to take off a subtotal of one, or of nothing.
    expect(clampDiscount(1n, 1n)).toBe(0n);
    expect(clampDiscount(0n, 5n)).toBe(0n);
  });

  it('refuses an overdraft unless a credit limit was configured, and zero is the default', () => {
    // The owner's rule: a credit feature defaults to NO credit.
    expect(debitIsWithinMeans(1000n, 1000n, 0n)).toBe(true);
    expect(debitIsWithinMeans(1000n, 1001n, 0n)).toBe(false);
    // A limit is an allowance BELOW zero, stored positive, so no comparison is a double
    // negative.
    expect(debitIsWithinMeans(0n, 500n, 500n)).toBe(true);
    expect(debitIsWithinMeans(0n, 501n, 500n)).toBe(false);
    // A negative limit is treated as none rather than as unlimited credit.
    expect(debitIsWithinMeans(0n, 1n, -100n)).toBe(false);
    // A zero or negative debit is not a debit.
    expect(debitIsWithinMeans(1000n, 0n, 0n)).toBe(false);
  });

  it('normalises a discount code so case cannot split a redemption counter', () => {
    expect(normaliseDiscountCode(' summer ')).toBe('SUMMER');
    expect(normaliseDiscountCode('SuMmEr')).toBe('SUMMER');
  });
});

describe('a provider failure is classified by what it means, not how it feels', () => {
  it('calls a TIMEOUT on a mutation UNKNOWN, not failed', () => {
    // The one that costs a customer a duplicate account if it is classified by feel: a
    // timed-out create may have been received and processed.
    expect(failureOutcome('TIMEOUT', true)).toBe('UNKNOWN');
    expect(failureOutcome('PROVIDER_ERROR', true)).toBe('UNKNOWN');
  });

  it('calls a failure that certainly never arrived FAILED, so it is safe to replay', () => {
    expect(failureOutcome('UNREACHABLE', true)).toBe('FAILED');
    expect(failureOutcome('TLS_FAILED', true)).toBe('FAILED');
    expect(failureOutcome('BLOCKED_TARGET', true)).toBe('FAILED');
    expect(failureOutcome('AUTHENTICATION_FAILED', true)).toBe('FAILED');
    expect(failureOutcome('AUTHENTICATION_REQUIRES_INTERACTION', true)).toBe('FAILED');
    // The panel said explicitly that it did not process this one.
    expect(failureOutcome('RATE_LIMITED', true)).toBe('FAILED');
  });

  it('calls every READ failure FAILED, because a read that did not answer changed nothing', () => {
    expect(failureOutcome('TIMEOUT', false)).toBe('FAILED');
    expect(failureOutcome('PROVIDER_ERROR', false)).toBe('FAILED');
    expect(isMutatingOperation('SYNC_USAGE')).toBe(false);
    expect(isMutatingOperation('RECONCILE')).toBe(false);
    expect(isMutatingOperation('PROVISION')).toBe(true);
    expect(isMutatingOperation('TERMINATE')).toBe(true);
  });
});

describe('a callback prefix decides what happens, so no prefix may shadow another', () => {
  /*
   * `intentOf` tests prefixes in a fixed order and returns on the first match, so a
   * prefix that is a prefix of another routes every tap for the longer one to whichever
   * branch comes first. The comment beside the resend/service pair already says this;
   * here it is checked, because the consequence is no longer "the customer gets the
   * wrong screen".
   *
   * `t:` opens a question and `k:` ends a service. If one ever shadowed the other, one
   * of them would silently stop happening — and the direction that matters is that a
   * tap meaning "ask me first" must never be able to arrive as "do it".
   */
  const PREFIXES: Readonly<Record<string, string>> = {
    ORDER: ORDER_CALLBACK_PREFIX,
    CONFIRM: CONFIRM_CALLBACK_PREFIX,
    PAY_WALLET: WALLET_PAY_CALLBACK_PREFIX,
    PAY_MANUAL: MANUAL_PAY_CALLBACK_PREFIX,
    PAY_GATEWAY: GATEWAY_PAY_CALLBACK_PREFIX,
    // WP11A: `gc:` begins with `g` like `g:`, and the shadowing case below is what proves it safe.
    GATEWAY_CHECK: GATEWAY_CHECK_CALLBACK_PREFIX,
    // TonPays Telegram: `gr:` and `gk:`, `g` then a letter like `gc:`; proven safe below.
    GATEWAY_RECEIPT: GATEWAY_RECEIPT_CALLBACK_PREFIX,
    GATEWAY_CARD_CHANGE: GATEWAY_CARD_CHANGE_CALLBACK_PREFIX,
    SERVICE: SERVICE_CALLBACK_PREFIX,
    SERVICE_RESEND: SERVICE_RESEND_CALLBACK_PREFIX,
    SERVICE_SUSPEND: SERVICE_SUSPEND_CALLBACK_PREFIX,
    SERVICE_RESUME: SERVICE_RESUME_CALLBACK_PREFIX,
    // B8: `uq:` / `eq:` begin with `u` / `e` like the switch's own; the shadowing case proves it safe.
    SERVICE_SUSPEND_CONFIRM: SERVICE_SUSPEND_CONFIRM_CALLBACK_PREFIX,
    SERVICE_RESUME_CONFIRM: SERVICE_RESUME_CONFIRM_CALLBACK_PREFIX,
    SERVICE_TERMINATE_ASK: SERVICE_TERMINATE_ASK_CALLBACK_PREFIX,
    SERVICE_TERMINATE: SERVICE_TERMINATE_CALLBACK_PREFIX,
    SERVICE_ROTATE_ASK: SERVICE_ROTATE_ASK_CALLBACK_PREFIX,
    SERVICE_ROTATE: SERVICE_ROTATE_CALLBACK_PREFIX,
    SERVICE_RENEW: SERVICE_RENEW_CALLBACK_PREFIX,
    SERVICE_ADD_TRAFFIC: SERVICE_ADD_TRAFFIC_CALLBACK_PREFIX,
    SERVICE_ADD_TIME: SERVICE_ADD_TIME_CALLBACK_PREFIX,
    // WP-A5: `dv:` begins with `d` like `d:`, `dc:` and `dx:`; the shadowing case proves it safe.
    SERVICE_ADD_DEVICES: SERVICE_ADD_DEVICES_CALLBACK_PREFIX,
    SERVICE_ACTION_CONFIRM: SERVICE_ACTION_CONFIRM_CALLBACK_PREFIX,
    // The customer UX completion's id-carrying routes.
    SERVICE_REFRESH: SERVICE_REFRESH_CALLBACK_PREFIX,
    SERVICE_FILES: SERVICE_FILES_CALLBACK_PREFIX,
    // Package F: `ta:` begins with `t` like `t:`, `to:` and `tp:`; the shadowing case proves it safe.
    SERVICE_TRANSFER_ASK: SERVICE_TRANSFER_ASK_CALLBACK_PREFIX,
    // Round 10, D1: `ar:`, `ay:` and `an:` begin with `a` like `a:` and `ac:`; proven safe below.
    SERVICE_AUTO_RENEW_ASK: SERVICE_AUTO_RENEW_ASK_CALLBACK_PREFIX,
    SERVICE_AUTO_RENEW_CONFIRM: SERVICE_AUTO_RENEW_CONFIRM_CALLBACK_PREFIX,
    SERVICE_AUTO_RENEW_OFF: SERVICE_AUTO_RENEW_OFF_CALLBACK_PREFIX,
    SERVICE_NOTE: SERVICE_NOTE_CALLBACK_PREFIX,
    SERVICE_RENEW_QUOTE: SERVICE_RENEW_QUOTE_CALLBACK_PREFIX,
    TOPUP_CLOSE: TOPUP_CLOSE_CALLBACK_PREFIX,
    SERVICE_CONNECTED: CONNECTED_CALLBACK_PREFIX,
    // WP-A10: `ca:` begins with `c` like `c:`, `cg:` and `ck:`; the shadowing case proves it safe.
    CLIENT_APP: CLIENT_APP_CALLBACK_PREFIX,
  };

  /*
   * The two that carry an id PAIR rather than one id.
   *
   * Separate because their payload is 43 base64url characters and not a uuid, so the
   * routing case below has to build them differently — but the SHADOWING rule is over
   * every prefix this runtime knows, so `ALL_PREFIXES` is the union and it is what the
   * distinctness and never-terminate cases iterate.
   *
   * Phase 4F added six prefixes and this map named none of them for a while: the
   * shadowing case, whose whole purpose is that a carelessly chosen prefix fails here
   * rather than by ending a customer's service, was checking eleven of seventeen.
   */
  const PAIR_PREFIXES: Readonly<Record<string, string>> = {
    SERVICE_BUY_TRAFFIC: SERVICE_BUY_TRAFFIC_CALLBACK_PREFIX,
    SERVICE_BUY_TIME: SERVICE_BUY_TIME_CALLBACK_PREFIX,
    // Owner rule 2026-10-18: `rq:` begins with `r` like `rs:` and `rg:`; the shadowing case
    // proves it safe. A service and the panel plan the customer chose.
    SERVICE_RENEW_PLAN: SERVICE_RENEW_PLAN_CALLBACK_PREFIX,
  };

  /*
   * The two catalogue prefixes (WP5), and the only TWO-character ones.
   *
   * Every single character was taken, so `cg:` and `ck:` begin with `c` — the same
   * letter as confirm's `c:`. The shadowing case below is what proves that is safe:
   * `c:` is `c` then a colon and these are `c` then a letter, so neither begins the
   * other. Registered here rather than trusted, because a careless third one — `c:x`,
   * say — would route a page turn to "confirm this order" with nothing else noticing.
   */
  const PAGE_PREFIXES: Readonly<Record<string, string>> = {
    CATALOG_PAGE: CATALOG_PAGE_CALLBACK_PREFIX,
    CATEGORY: CATEGORY_CALLBACK_PREFIX,
  };

  /** The customer UX completion's routes that carry no uuid: a page, an enum, a pair of them, or nothing. */
  const OTHER_PREFIXES: Readonly<Record<string, string>> = {
    MAIN_MENU: MAIN_MENU_CALLBACK_DATA,
    TUTORIAL: TUTORIAL_CALLBACK_DATA,
    TUTORIAL_PLATFORM: TUTORIAL_PLATFORM_CALLBACK_PREFIX,
    SUPPORT: SUPPORT_CALLBACK_DATA,
    TOPUP_ROUTE: TOPUP_ROUTE_CALLBACK_PREFIX,
    SERVICES_LIST_PAGE: SERVICES_LIST_PAGE_CALLBACK_PREFIX,
    SERVICES_SEARCH: SERVICES_SEARCH_CALLBACK_DATA,
    REFERRAL_GIFT: REFERRAL_GIFT_CALLBACK_DATA,
    // R10 D5: `hc:` begins with `h` like add-time's `h:`; the shadowing case proves it safe.
    CAPTCHA_ANSWER: START_CAPTCHA_CALLBACK_PREFIX,
    // Package F: a service and a recipient's numeric id, not a uuid alone.
    SERVICE_TRANSFER_CONFIRM: SERVICE_TRANSFER_CONFIRM_CALLBACK_PREFIX,
    // WP-A5: a service-and-rate pair and a bounded count.
    SERVICE_BUY_DEVICES: SERVICE_BUY_DEVICES_CALLBACK_PREFIX,
  };

  const ALL_PREFIXES: Readonly<Record<string, string>> = {
    ...PREFIXES,
    ...PAIR_PREFIXES,
    ...PAGE_PREFIXES,
    ...OTHER_PREFIXES,
  };

  it('gives every prefix a distinct string that no other prefix begins with', () => {
    const values = Object.values(ALL_PREFIXES);
    expect(new Set(values).size, 'two intents share a prefix').toBe(values.length);
    for (const one of values) {
      for (const other of values) {
        if (one === other) continue;
        expect(other.startsWith(one), `${other} is shadowed by ${one}`).toBe(false);
      }
    }
  });

  describe('the two catalogue callbacks', () => {
    /*
     * A page number and, for `ck:`, a category id — and nothing else survives the
     * boundary. `callback_data` is whatever the client sent; these cases are the ways a
     * modified client could try to turn a page turn into something else.
     */
    const category = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
    const tap = (data: string) => intentOf({ callback_query: { id: 'cbq', data } });

    it('routes a category-list page and carries the page through', () => {
      expect(tap(`${CATALOG_PAGE_CALLBACK_PREFIX}0`)).toMatchObject({
        intent: 'CATALOG_PAGE',
        page: 0,
      });
      expect(tap(`${CATALOG_PAGE_CALLBACK_PREFIX}7`)).toMatchObject({
        intent: 'CATALOG_PAGE',
        page: 7,
      });
    });

    it('routes a category page with BOTH its id and its page', () => {
      expect(tap(`${CATEGORY_CALLBACK_PREFIX}${category}.3`)).toMatchObject({
        intent: 'CATEGORY',
        targetId: category,
        page: 3,
      });
    });

    it.each([
      ['a negative page', '-1'],
      ['a leading zero', '01'],
      ['an exponent', '1e2'],
      ['a hex literal', '0x10'],
      ['whitespace', ' 1'],
      ['a fraction', '1.5'],
      ['nothing at all', ''],
      ['a page past the bound', String(CATALOG_BROWSE_MAX_PAGE + 1)],
    ])('refuses %s as a page', (_label, raw) => {
      /*
       * `Number` would accept most of these — `' 1'` is 1, `'1e2'` is 100, `'0x10'` is
       * 16 — which is why the parser is a digits-only pattern and not a cast. A page
       * that reached the query as something other than what the button said would be
       * a list position the customer never saw.
       */
      expect(parseCatalogPage(raw)).toBeNull();
      expect(tap(`${CATALOG_PAGE_CALLBACK_PREFIX}${raw}`).intent).toBe('UNSUPPORTED');
    });

    it('accepts exactly the bound and nothing above it', () => {
      expect(parseCatalogPage(String(CATALOG_BROWSE_MAX_PAGE))).toBe(CATALOG_BROWSE_MAX_PAGE);
    });

    it.each([
      ['a malformed id', `not-a-uuid.0`],
      ['no page', `${category}`],
      ['an extra segment', `${category}.0.1`],
      ['a bad page', `${category}.x`],
    ])('refuses a category callback with %s', (_label, payload) => {
      expect(tap(`${CATEGORY_CALLBACK_PREFIX}${payload}`).intent).toBe('UNSUPPORTED');
    });

    it('fits the largest category callback in 64 bytes', () => {
      // Two for the prefix's letters, one colon, 36 for the id, a dot and three digits.
      const largest = `${CATEGORY_CALLBACK_PREFIX}${category}.${CATALOG_BROWSE_MAX_PAGE}`;
      expect(Buffer.byteLength(largest, 'utf8')).toBeLessThanOrEqual(64);
    });
  });

  it('routes each prefix to its own intent, and carries the id through unchanged', () => {
    // A real uuid, because `callbackCommand` validates the payload rather than casting
    // it: `callback_data` is whatever the client sent, and a malformed id is answered
    // rather than turned into a 500 at the column.
    const id = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
    for (const [intent, prefix] of Object.entries(PREFIXES)) {
      const command = intentOf({
        callback_query: { id: 'cbq', data: `${prefix}${id}` },
      });
      expect(command.intent, `${prefix} must route to ${intent}`).toBe(intent);
      expect(command.targetId).toBe(id);
    }
  });

  it('carries BOTH ids through the pair-carrying prefixes, and fits in 64 bytes', () => {
    /*
     * The service and the package are two different things and neither can be inferred
     * from the other, so both have to survive the round trip intact — a pair read half
     * way would buy a package for a service nobody named.
     *
     * The length is asserted because it is the reason the encoding is raw base64url at
     * all: two uuids spell 73 characters and `callback_data` holds 64. Two for the
     * prefix and 43 for the pair is 45, and a change that pushed it over would be
     * rejected by Telegram at send time rather than here.
     */
    const service = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
    const addon = '0191f4a0-9e77-7d18-8c03-2b9d4e5a1f60';
    for (const [intent, prefix] of Object.entries(PAIR_PREFIXES)) {
      const data = `${prefix}${encodeIdPair(service, addon)}`;
      expect(Buffer.byteLength(data, 'utf8'), `${prefix} payload`).toBeLessThanOrEqual(64);
      const command = intentOf({ callback_query: { id: 'cbq', data } });
      expect(command.intent, `${prefix} must route to ${intent}`).toBe(intent);
      expect(command.targetId).toBe(service);
      expect(command.secondaryId).toBe(addon);
    }
  });

  it('answers a malformed pair rather than casting it at a column', () => {
    // Not a 500 and not a half-read. The payload is whatever the client sent.
    for (const prefix of Object.values(PAIR_PREFIXES)) {
      for (const payload of ['', 'short', 'x'.repeat(43), '='.repeat(43)]) {
        expect(
          intentOf({ callback_query: { id: 'c', data: `${prefix}${payload}` } }).intent,
          `${prefix}${payload}`,
        ).toBe('UNSUPPORTED');
      }
    }
  });

  describe('the extra-users quantity (WP-A5)', () => {
    const service = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
    const addon = '0191f4a0-9e77-7d18-8c03-2b9d4e5a1f60';
    const tap = (data: string) => intentOf({ callback_query: { id: 'cbq', data } });

    it('carries the service, the rate and the count, inside 64 bytes', () => {
      const data = encodeDeviceQuantity(service, addon, DEVICE_ADDON_MAX_QUANTITY);
      expect(Buffer.byteLength(data, 'utf8')).toBeLessThanOrEqual(64);
      const command = tap(data);
      expect(command.intent).toBe('SERVICE_BUY_DEVICES');
      expect(command.targetId).toBe(service);
      expect(command.secondaryId).toBe(addon);
      expect(command.quantity).toBe(DEVICE_ADDON_MAX_QUANTITY);
    });

    /*
     * The count is a CHOICE the server bounds again, and the boundary still refuses every
     * shape a modified client could send in its place: zero, a sign, a leading zero, a
     * fraction, a count past the add-on maximum, a second dot, or no count at all.
     */
    it('refuses every count that is not a bounded whole number', () => {
      const pair = encodeDeviceQuantity(service, addon, 1).slice(0, -2);
      for (const count of ['0', '-1', '+1', '01', '1.5', '1e1', '', 'x', '999']) {
        expect(tap(`${pair}.${count}`).intent, count).toBe('UNSUPPORTED');
      }
      expect(tap(`${pair}.${String(DEVICE_ADDON_MAX_QUANTITY + 1)}`).intent).toBe('UNSUPPORTED');
      expect(tap(`${pair}.1.2`).intent).toBe('UNSUPPORTED');
      expect(tap(pair).intent).toBe('UNSUPPORTED');
      expect(decodeDeviceQuantity(`${SERVICE_BUY_DEVICES_CALLBACK_PREFIX}short.1`)).toBeNull();
    });
  });

  describe('the transfer confirmation (Package F)', () => {
    const service = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
    const tap = (data: string) => intentOf({ callback_query: { id: 'cbq', data } });

    it('carries the service, the recipient id and the ownership version, inside 64 bytes', () => {
      // The longest id `telegramUserIdSchema` admits: nineteen digits; the largest version.
      const longest = '9'.repeat(19);
      const data = transferConfirmData(service, longest, TRANSFER_CONFIRM_VERSION_MAX);
      expect(data).toBe(`tc:${service}.${longest}.zzzz`);
      expect(Buffer.byteLength(data ?? '', 'utf8')).toBe(64);
      expect(tap(data ?? '')).toMatchObject({
        intent: 'SERVICE_TRANSFER_CONFIRM',
        targetId: service,
        secondaryId: longest,
        ownershipVersion: TRANSFER_CONFIRM_VERSION_MAX,
      });
      expect(decodeTransferConfirm(data ?? '')).toEqual({
        serviceId: service,
        recipientTelegramUserId: longest,
        ownershipVersion: TRANSFER_CONFIRM_VERSION_MAX,
      });
    });

    it('round-trips every version shape, and draws nothing past the largest one', () => {
      for (const version of [0, 1, 35, 36, 1295, 1296, TRANSFER_CONFIRM_VERSION_MAX]) {
        const data = transferConfirmData(service, '42', version);
        expect(decodeTransferConfirm(data ?? '')?.ownershipVersion, String(version)).toBe(version);
      }
      expect(transferConfirmData(service, '42', TRANSFER_CONFIRM_VERSION_MAX + 1)).toBeNull();
      expect(transferConfirmData(service, '42', -1)).toBeNull();
      expect(transferConfirmData(service, '42', 1.5)).toBeNull();
    });

    it.each([
      ['no recipient', `tc:${service}`],
      ['an empty recipient', `tc:${service}.`],
      ['no version, as a confirmation drawn before versions were carried', `tc:${service}.123`],
      ['an empty version', `tc:${service}.123.`],
      ['a fourth part', `tc:${service}.123.4.5`],
      ['a version with a leading zero', `tc:${service}.123.01`],
      ['an upper-case version', `tc:${service}.123.A`],
      ['a five-digit version', `tc:${service}.123.10000`],
      ['a negative version', `tc:${service}.123.-1`],
      ['a leading zero', `tc:${service}.0123.0`],
      ['a negative id', `tc:${service}.-5.0`],
      ['twenty digits', `tc:${service}.${'1'.repeat(20)}.0`],
      ['a service that is no uuid', 'tc:not-a-uuid.123.0'],
      ['Persian digits, which only the typed id accepts', `tc:${service}.۱۲۳.0`],
    ])('answers %s as UNSUPPORTED, never a half-read', (_label, data) => {
      expect(tap(data).intent).toBe('UNSUPPORTED');
      expect(decodeTransferConfirm(data)).toBeNull();
    });

    it('routes the ask to its own intent, which moves nothing', () => {
      expect(tap(`${SERVICE_TRANSFER_ASK_CALLBACK_PREFIX}${service}`)).toMatchObject({
        intent: 'SERVICE_TRANSFER_ASK',
        targetId: service,
      });
    });

    it("gives the recipient's notification ONE button, opening that service", () => {
      expect(notificationButtons('SERVICE_TRANSFER_RECEIVED', { serviceId: service })).toEqual([
        {
          label: { kind: 'TEMPLATE', key: 'bot.service.transfer_details_button' },
          inline: 'service.transfer_details',
          data: `s:${service}`,
        },
      ]);
      // Every other kind carries no keyboard at all.
      expect(notificationButtons('SERVICE_ACTION_SUCCEEDED', { serviceId: service })).toEqual([]);
      expect(
        notificationButtons('SERVICE_REFUND_REQUEST_APPROVED', { serviceId: service }),
      ).toEqual([]);
    });
  });

  it('never routes anything but the confirmation button to SERVICE_TERMINATE', () => {
    /*
     * The destructive intent, checked from the other direction: every OTHER prefix, and
     * a payload with no prefix at all, must produce something that is not
     * SERVICE_TERMINATE. A future prefix chosen carelessly — `k` followed by something,
     * say — fails here rather than by ending a customer's service.
     */
    for (const [intent, prefix] of Object.entries(ALL_PREFIXES)) {
      if (intent === 'SERVICE_TERMINATE') continue;
      expect(
        intentOf({
          callback_query: { id: 'c', data: `${prefix}0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa` },
        }).intent,
      ).not.toBe('SERVICE_TERMINATE');
    }
    expect(intentOf({ callback_query: { id: 'c', data: 'nonsense' } }).intent).toBe('UNSUPPORTED');
  });
});

describe('what follows a settlement', () => {
  /*
   * The rule that decides whether `bot.service.provisioning` is sent after
   * `bot.order.settled`, tested as a pure function.
   *
   * It is a function rather than an inline ternary because of what happened when it was
   * one: no test in this repository settles a RENEW over Telegram, so removing the
   * purpose check — telling every paying customer their service was being created —
   * left the whole suite green. A rule that can only be reached through a webhook is a
   * rule the suite cannot distinguish from its absence.
   */
  it('R5C-1: a wallet-paid package says it is being applied, on the message the receipt will replace', () => {
    expect(settledKeyFor('ADD_TRAFFIC')).toBe('bot.service.addon_paid');
    expect(settledKeyFor('ADD_TIME')).toBe('bot.service.addon_paid');
    expect(settledKeyFor('RENEW')).toBe('bot.service.renew_paid');
    expect(settledKeyFor('NEW_SERVICE')).toBe('bot.order.settled');
    expect(settledKeyFor('ADD_DEVICES')).toBe('bot.order.settled');
  });

  it('promises a service only for the purposes that create one by a payment', () => {
    expect(followUpForSettlement('NEW_SERVICE')).toEqual({
      followUpKey: 'bot.service.provisioning',
    });
    // Package D: a custom service is paid for and provisioned exactly as a purchase is.
    expect(followUpForSettlement('CUSTOM_SERVICE')).toEqual({
      followUpKey: 'bot.service.provisioning',
    });
  });

  it('says nothing further about a purpose that changes a service that exists', () => {
    /*
     * A renewal settles and CHANGES a service the customer already has. Telling them it
     * is being created describes something that is not happening, and they would then
     * wait for a link that is never coming — because they already have it.
     *
     * Every commercial purpose, from the frozen list, so a fourth one added later is
     * covered by this case rather than needing a new one.
     */
    for (const purpose of COMMERCIAL_ORDER_PURPOSES) {
      expect(followUpForSettlement(purpose), `${purpose} must promise nothing`).toEqual({});
    }
  });

  it('says nothing after a trial, which is never settled by a payment', () => {
    /*
     * WP6-A. A trial reaches PAID through `GRANT`, not through settlement, so this
     * follow-up is never reached for one — and its claim already answered
     * `bot.trial.issued`. Promising provisioning a second time would be two sentences
     * for one fact.
     */
    expect(followUpForSettlement('TRIAL')).toEqual({});
    expect(followUpForSettlement('WHEEL_PRIZE')).toEqual({});
  });

  it('covers every purpose the contract declares', () => {
    /*
     * The three cases above between them must exhaust `ORDER_PURPOSES`. Without this a
     * purpose added to the contract would be silently untested by all of them.
     */
    expect(
      [
        ...COMMERCIAL_ORDER_PURPOSES,
        'NEW_SERVICE',
        'TRIAL',
        'WHEEL_PRIZE',
        'CUSTOM_SERVICE',
      ].sort(),
    ).toEqual([...ORDER_PURPOSES].sort());
  });
});

/**
 * Every refusal the bot can answer with must be RENDERABLE with the values it sends.
 *
 * This is the rule behind two defects on this branch, and it is the rule rather than
 * either instance because both were invisible in exactly the same way. The resolver
 * validates values against the template's declaration; a missing required token refuses
 * the whole render; and the webhook must swallow a reply failure, because a non-200
 * makes Telegram redeliver the update for ever. So the customer is told NOTHING, the
 * durable write has already committed, and no test that checks which KEY a handler
 * returns can see it.
 */
describe('a refusal the customer can actually be told', () => {
  it('supplies every required token for every refusal key', () => {
    const missing: string[] = [];
    for (const key of new Set(Object.values(REFUSAL_REPLIES))) {
      const supplied = refusalValuesFor(key);
      for (const placeholder of templateDefinition(key).placeholders) {
        if (placeholder.required && supplied[placeholder.token] === undefined) {
          missing.push(`${key} needs {${placeholder.token}}`);
        }
      }
    }
    expect(missing, 'a refusal that cannot render tells the customer nothing').toStrictEqual([]);
  });

  // The instance that proved the rule: `{limit}` carries the cap so the constant and the
  // Persian sentence cannot disagree, which is exactly why it must be supplied.
  it('carries the receipt cap into the limit refusal', () => {
    expect(refusalValuesFor('bot.payment.receipt_limit' as TemplateKey)).toStrictEqual({
      limit: 5,
    });
  });
});

/**
 * Which `PhotoSize` becomes the receipt.
 *
 * Telegram documents `file_size` as OPTIONAL on a photo size, so a ranking that mixes
 * bytes and pixels compares 5 KB against 1920 and picks the thumbnail — the operator
 * then opens a receipt they cannot read, which is a failure nothing else reports.
 */
describe('the customer’s caption on a receipt (D3)', () => {
  const sent = (message: Record<string, unknown>) =>
    intentOf({ message: { message_id: 9, chat: { id: 5, type: 'private' }, ...message } }).file;
  const photo = [{ file_id: 'full', file_unique_id: 'u-full', width: 800, height: 600 }];

  it('carries a photo’s or a document’s caption, trimmed, and none as null', () => {
    expect(sent({ photo, caption: '  از کارت همسرم  ' })?.caption).toBe('از کارت همسرم');
    expect(
      sent({ document: { file_id: 'd', file_unique_id: 'u-d' }, caption: 'رسید' })?.caption,
    ).toBe('رسید');
    expect(sent({ photo })?.caption).toBeNull();
    expect(sent({ photo, caption: '   ' })?.caption).toBeNull();
    expect(sent({ photo, caption: 42 })?.caption).toBeNull();
  });

  it('bounds it to 1024 characters, counted as the database counts them', () => {
    // A code point outside the BMP is TWO UTF-16 units; slicing units could split it.
    const long = '😀'.repeat(1_500);
    const caption = sent({ photo, caption: long })?.caption ?? '';
    expect(Array.from(caption)).toHaveLength(RECEIPT_CAPTION_MAX_LENGTH);
    expect(caption).toBe('😀'.repeat(RECEIPT_CAPTION_MAX_LENGTH));
    expect(normalizeReceiptCaption('x'.repeat(RECEIPT_CAPTION_MAX_LENGTH))).toHaveLength(
      RECEIPT_CAPTION_MAX_LENGTH,
    );
  });
});

describe('choosing a photo size', () => {
  const photo = (over: Record<string, unknown>) => ({
    message: {
      message_id: 9,
      chat: { id: 5, type: 'private' },
      photo: over['photo'],
    },
  });
  const chosen = (sizes: readonly unknown[]): string | null =>
    intentOf(photo({ photo: sizes })).file?.fileId ?? null;

  it('prefers the larger image when only the thumbnail declares its size', () => {
    expect(
      chosen([
        { file_id: 'thumb', file_unique_id: 'u-thumb', width: 90, height: 60, file_size: 5_000 },
        { file_id: 'full', file_unique_id: 'u-full', width: 1_920, height: 1_280 },
      ]),
    ).toBe('full');
  });

  it('breaks a tie between equal dimensions by declared size', () => {
    expect(
      chosen([
        { file_id: 'small', file_unique_id: 'u-s', width: 800, height: 600, file_size: 40_000 },
        { file_id: 'big', file_unique_id: 'u-b', width: 800, height: 600, file_size: 90_000 },
      ]),
    ).toBe('big');
  });

  it('does not let a wide, short crop outrank a taller image', () => {
    expect(
      chosen([
        { file_id: 'wide', file_unique_id: 'u-w', width: 1_200, height: 100 },
        { file_id: 'tall', file_unique_id: 'u-t', width: 900, height: 900 },
      ]),
    ).toBe('tall');
  });

  it('still chooses a size that declared no dimensions at all, rather than nothing', () => {
    expect(chosen([{ file_id: 'bare', file_unique_id: 'u-bare' }])).toBe('bare');
  });
});

describe('the Telegram Admin categories section, at the boundary', () => {
  /*
   * WP5. Every payload is client-supplied `callback_data`, so these are the ways a
   * modified client could try to turn one tap into another — above all an ASK into the
   * DELETE, and a page turn into a write.
   */
  const category = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
  const product = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51bb';
  const tap = (data: string) => intentOf({ callback_query: { id: 'cbq', data } });
  const typed = (text: string) => intentOf({ message: { text } });

  it('routes each of the nine category codes to its own intent, and no other', () => {
    const expected: Record<string, string> = {
      v: 'ADMIN_CATEGORY',
      a: 'ADMIN_CATEGORY_ACTIVATE',
      d: 'ADMIN_CATEGORY_DEACTIVATE',
      s: 'ADMIN_CATEGORY_SHOW',
      h: 'ADMIN_CATEGORY_HIDE',
      u: 'ADMIN_CATEGORY_UP',
      w: 'ADMIN_CATEGORY_DOWN',
      x: 'ADMIN_CATEGORY_DELETE_ASK',
      X: 'ADMIN_CATEGORY_DELETE',
    };
    for (const [code, intent] of Object.entries(expected)) {
      expect(tap(`kb:${code}:${category}`), `kb:${code}`).toMatchObject({
        intent,
        targetId: category,
      });
    }
  });

  it.each([
    ['an unknown code', `kb:q:${category}`],
    ['a missing id', 'kb:v:'],
    ['a v4 id', 'kb:v:0191f4a0-2d3c-4c2b-9a41-6f2b0c7e51aa'],
    ['a trailing segment', `kb:X:${category}:extra`],
    ['a page that is not a number', 'ka:one'],
    ['a page with a leading zero', 'ka:01'],
    ['a garbled product-list position', 'kc:not-a-token'],
    ['a picker with no page', `kd:${product}`],
    ['a picker with a v4 product', 'kd:0191f4a0-2d3c-4c2b-9a41-6f2b0c7e51aa.0'],
    ['a move with a truncated pair', `ke:${encodeIdPair(product, category).slice(1)}`],
  ])('refuses %s as UNSUPPORTED', (_label, data) => {
    expect(tap(data).intent).toBe('UNSUPPORTED');
  });

  it('carries a list page, a picker page and a product-list start through', () => {
    expect(tap('ka:3')).toMatchObject({ intent: 'ADMIN_CATEGORIES', page: 3 });
    expect(tap(`kd:${product}.2`)).toMatchObject({
      intent: 'ADMIN_CATEGORY_PICK',
      targetId: product,
      page: 2,
    });
    expect(tap('kc:')).toMatchObject({ intent: 'ADMIN_CATEGORY_PRODUCTS', cursor: null });
  });

  it('decodes a move into BOTH ids, product first, and fits it inside 64 bytes', () => {
    const data = `ke:${encodeIdPair(product, category)}`;
    expect(Buffer.byteLength(data, 'utf8')).toBeLessThanOrEqual(64);
    expect(tap(data)).toMatchObject({
      intent: 'ADMIN_CATEGORY_ASSIGN',
      targetId: product,
      secondaryId: category,
    });
  });

  it('carries a command argument untouched, spaces included, for the service to judge', () => {
    expect(typed('/category_new پلن های ویژه')).toMatchObject({
      intent: 'ADMIN_CATEGORY_NEW',
      args: ['پلن', 'های', 'ویژه'],
    });
    expect(typed(`/category_rename ${category} نام تازه`)).toMatchObject({
      intent: 'ADMIN_CATEGORY_RENAME',
      args: [category, 'نام', 'تازه'],
    });
    expect(typed(`/category_emoji ${category} -`)).toMatchObject({
      intent: 'ADMIN_CATEGORY_EMOJI',
      args: [category, '-'],
    });
  });

  it('lets no exported callback prefix begin another, across every section', async () => {
    /*
     * The registry above covers the customer prefixes by name. This one reads EVERY
     * exported `*_CALLBACK_PREFIX` from the module, so a new section cannot add a prefix
     * that shadows an old one without failing here — which matters more now that the
     * categories section is the first ADMIN one with two-character prefixes, `ka:` to
     * `ke:`, beside the one-character `k:` that TERMINATES a customer's service.
     *
     * One documented exception: `H:b:` is the services section's browse page and is a
     * sub-code of `H:` BY DESIGN — `H:` is matched by equality, so it never reaches a
     * `startsWith`. It is named here so that exception cannot grow silently.
     */
    const runtime = await import('../../apps/api/src/surfaces/telegram/bot-runtime.js');
    const prefixes = Object.entries(runtime)
      .filter(([name, value]) => name.endsWith('_CALLBACK_PREFIX') && typeof value === 'string')
      .map(([name, value]) => [name, value as string] as const)
      .filter(([name]) => name !== 'ADMIN_SERVICES_BROWSE_PAGE_CALLBACK_PREFIX');
    expect(prefixes.length, 'the export scan found almost nothing').toBeGreaterThan(50);
    for (const [name, one] of prefixes) {
      for (const [otherName, other] of prefixes) {
        if (name === otherName) continue;
        expect(one, `${name} and ${otherName} are the same prefix`).not.toBe(other);
        expect(
          other.startsWith(one),
          `${otherName} (${other}) is shadowed by ${name} (${one})`,
        ).toBe(false);
      }
    }
  });
});

/**
 * Payment File 02 §12 in Telegram, at the boundary: the three credit-to-wallet callbacks,
 * the reviewer's caption note, and the sentences a refused credit and a refused withdrawal
 * are answered with.
 */
describe('the credit-to-wallet disposition, at the boundary', () => {
  const payment = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51aa';
  const capture = '0191f4a0-2d3c-7c2b-9a41-6f2b0c7e51cc';
  const tap = (data: string) => intentOf({ callback_query: { id: 'cbq', data } });

  it('routes the open, the confirm and the cancel to their own intents, each naming one id', () => {
    expect(tap(`${ADMIN_CREDIT_CALLBACK_PREFIX}${payment}`)).toMatchObject({
      intent: 'ADMIN_CREDIT',
      targetId: payment,
    });
    expect(tap(`${ADMIN_CREDIT_CONFIRM_CALLBACK_PREFIX}${capture}`)).toMatchObject({
      intent: 'ADMIN_CREDIT_CONFIRM',
      targetId: capture,
    });
    expect(tap(`${ADMIN_CREDIT_CANCEL_CALLBACK_PREFIX}${capture}`)).toMatchObject({
      intent: 'ADMIN_CREDIT_CANCEL',
      targetId: capture,
    });
    // The customer's own wallet payment is untouched by the two-character prefixes.
    expect(tap(`${WALLET_PAY_CALLBACK_PREFIX}${payment}`).intent).toBe('PAY_WALLET');
  });

  it.each([
    ['a v4 id', `wb:0191f4a0-2d3c-4c2b-9a41-6f2b0c7e51cc`],
    ['no id', 'wb:'],
    ['an amount smuggled beside the capture', `wb:${capture}.250000`],
    ['an amount in place of the payment', 'wa:250000'],
  ])('refuses %s as UNSUPPORTED', (_label, data) => {
    expect(tap(data).intent).toBe('UNSUPPORTED');
  });

  it('fits every credit callback inside Telegram’s 64 bytes', () => {
    for (const data of [
      `${ADMIN_CREDIT_CALLBACK_PREFIX}${payment}`,
      `${ADMIN_CREDIT_CONFIRM_CALLBACK_PREFIX}${capture}`,
      `${ADMIN_CREDIT_CANCEL_CALLBACK_PREFIX}${capture}`,
    ]) {
      expect(Buffer.byteLength(data, 'utf8')).toBeLessThanOrEqual(64);
    }
  });

  it('reads a typed amount as ordinary text, which only a waiting capture may claim', () => {
    expect(intentOf({ message: { text: '۲۵۰٬۰۰۰' } })).toMatchObject({
      intent: 'USERNAME_TEXT',
      args: ['۲۵۰٬۰۰۰'],
    });
    // A command typed while a capture is open is still the command.
    expect(intentOf({ message: { text: '/start' } }).intent).toBe('START');
  });

  it('carries the customer’s note into the caption bounded, and a dash for none', () => {
    expect(reviewNoteOf(null)).toBe('—');
    expect(reviewNoteOf('   ')).toBe('—');
    expect(reviewNoteOf('از کارت همسرم')).toBe('از کارت همسرم');
    const long = '😀'.repeat(RECEIPT_REVIEW_NOTE_MAX + 10);
    const note = reviewNoteOf(long);
    expect(Array.from(note)).toHaveLength(RECEIPT_REVIEW_NOTE_MAX);
    expect(note.endsWith('…')).toBe(true);
  });

  const nexa = (code: string, details: Record<string, unknown> = {}) =>
    new NexaError({ kind: 'CONFLICT', code, message: 'x', details });

  it('answers the credit’s refusals about the payment, and rethrows everything else', () => {
    expect(creditRefusal(nexa(COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID)).key).toBe(
      'bot.admin.receipt_gone',
    );
    expect(
      creditRefusal(
        nexa(COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID, { disposition: 'CREDITED_TO_WALLET' }),
      ).key,
    ).toBe('bot.admin.receipt_gone');
    expect(
      creditRefusal(nexa(COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID, { reason: 'NO_RECEIPT' })).key,
    ).toBe('bot.admin.credit_no_receipt');
    expect(creditRefusal(nexa(COMMERCE_ERROR_CODES.WALLET_CURRENCY_UNSUPPORTED)).key).toBe(
      'bot.admin.credit_currency',
    );
    expect(creditRefusal(nexa(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND)).key).toBe(
      'bot.admin.receipt_gone',
    );
    // A permission denial is not a fact about the payment: `adminTurn` answers it as the
    // one refusal, and this must not pre-empt it.
    const denied = new NexaError({
      kind: 'PERMISSION_DENIED',
      code: 'platform.permission_denied',
      message: 'no',
    });
    expect(() => creditRefusal(denied)).toThrow(denied);
  });

  it('answers a refused withdrawal of a receipted transfer about the PAYMENT', () => {
    expect(withdrawalRefusal(nexa(COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW)).key).toBe(
      'bot.payment.withdraw_under_review',
    );
    // The shared table's order sentence speaks of cancelling an order — which a wallet
    // top-up has not got — and so is not the answer here.
    expect(REFUSAL_REPLIES[COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW]).toBe(
      'bot.order.transfer_under_review',
    );
    // Every other refusal still goes through the shared table.
    expect(withdrawalRefusal(nexa(COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE)).key).toBe(
      REFUSAL_REPLIES[COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE],
    );
  });
});
