import { z } from 'zod';
import { MENU_APPEARANCE_SLOTS, type MenuAppearanceSlot } from './menu-appearance.js';
import type { TemplateKey } from './templates.js';

/**
 * Every command this bot answers, with the description Telegram shows beside it.
 *
 * ONE list, used twice: `setMyCommands` registers it with Telegram so the commands
 * appear in the client's own menu, and `/help` renders it. Two lists would be two
 * things to keep in step, and the failure would be silent in the direction that matters
 * — a command registered and undocumented, or documented and unregistered.
 *
 * `docs/phase4h-audit.md` §9 measured why this exists: the bot answered four commands,
 * registered none of them with Telegram, drew no keyboard, and `bot.start.welcome`
 * named only `/catalog`. So `/wallet` and `/services` were reachable only by a customer
 * who guessed them.
 *
 * The descriptions are TEMPLATE KEYS, not strings, because they are customer-facing text
 * and `nexa-conventions` admits no literal in a surface. Telegram caps a command
 * description at 256 characters and the command itself at 32; both are far above what
 * any entry here uses, and the catalogue's own length checks apply to the rendered text.
 */
export const BOT_COMMANDS = [
  { command: 'start', description: 'bot.command.start' },
  { command: 'catalog', description: 'bot.command.catalog' },
  { command: 'services', description: 'bot.command.services' },
  { command: 'wallet', description: 'bot.command.wallet' },
  { command: 'help', description: 'bot.command.help' },
  { command: 'miniapp', description: 'bot.command.miniapp' },
  /*
   * Telegram requires a bot that sells digital goods for Stars to answer `/paysupport`
   * (Package A). It is the existing support screen, not a second channel.
   */
  { command: 'paysupport', description: 'bot.command.paysupport' },
  /*
   * WP-A10: «📱 دانلود برنامه و آموزش اتصال». The connection guide that was reachable only
   * from the delivery card's «📚 مشاهده آموزش استفاده», now with the tenant's recommended
   * apps and their download links — the same screen, not a second guide.
   */
  { command: 'apps', description: 'bot.command.apps' },
  /*
   * WP-A7: the customer's support tickets. `/paysupport` stays the support screen Telegram
   * requires, and that screen links here.
   */
  { command: 'tickets', description: 'bot.command.tickets' },
  /*
   * Round N close (§D): the promotional opt-out. `/stop` is the command Telegram users
   * already know for "stop messaging me"; it stops MARKETING broadcasts and nothing else —
   * a payment, service or support notice is a fact about their own account and still
   * arrives. Opting back in is the button on the reply and on the support screen.
   */
  { command: 'stop', description: 'bot.command.stop' },
] as const;

export type BotCommandName = (typeof BOT_COMMANDS)[number]['command'];

/**
 * Round P (COMMAND-MENU): `BOT_COMMANDS` IS the customer scope. It is the list the
 * command-sync lane sends to `setMyCommands` for every bot instance, rendered through the
 * tenant's own `bot.command.*` texts, and nothing else is ever sent: no admin command, no
 * button-only command (`/trial`, `/referral`), no command the runtime does not answer.
 *
 * The management panel's commands, named here so "never registered" is a rule two tests
 * can hold — one that this list and `BOT_COMMANDS` are disjoint, and one that every admin
 * command the runtime parses is in this list. Telegram's command list is per BOT, not per
 * user: registering any of these would advertise the panel's existence to every customer
 * of every tenant (`ADMIN_MENU_COMMAND` below records the same rule for `/admin`).
 */
export const ADMIN_ONLY_COMMANDS = [
  'admin',
  'link',
  'role',
  'service',
  'customer',
  'category_new',
  'category_rename',
  'category_emoji',
  'panel_prefix',
  'panel_template',
] as const;
export type AdminOnlyCommand = (typeof ADMIN_ONLY_COMMANDS)[number];

/**
 * R1: the two main-menu commands that are NOT registered with `setMyCommands`.
 *
 * Both are features a tenant may not be offering (no panel with a trial since F5; the
 * `referrals` flag off), and Telegram's command list is per BOT: registering `/trial`
 * would advertise a trial to every customer of a tenant that offers none. So they are reachable by their main-menu button, and by
 * typing them, exactly as `/admin` is — and a turn that resolves one answers from the
 * feature's own state, never from the button having been drawn.
 */
export const TRIAL_MENU_COMMAND = 'trial';
export const REFERRAL_MENU_COMMAND = 'referral';
/**
 * PR-2 (owner batch 1): «👨‍💻 درخواست نمایندگی». Like the two above it is button-only and not
 * registered with `setMyCommands` — a tenant that does not offer reseller requests (the
 * `reseller_requests` flag, off by default) must not advertise one in the client's menu.
 */
export const RESELLER_REQUEST_MENU_COMMAND = 'reseller_request';
export const LUCKY_WHEEL_MENU_COMMAND = 'wheel';
export const VIRTUAL_CATALOG_MENU_COMMAND = 'virtual_catalog';
export const VIRTUAL_ORDERS_MENU_COMMAND = 'virtual_orders';

export const BOT_BUTTON_AUDIENCES = ['ALL', 'ADMINS_ONLY'] as const;
export const botButtonAudienceSchema = z.enum(BOT_BUTTON_AUDIENCES);
export type BotButtonAudience = z.infer<typeof botButtonAudienceSchema>;

export function botButtonVisibleTo(audience: BotButtonAudience, isAdmin: boolean): boolean {
  return audience === 'ALL' || isAdmin;
}

/**
 * Round P: what a main-menu item may DO — the closed set of real actions. Exactly the
 * commands the declared buttons stand for; a stored entry names its target explicitly so
 * the configuration is self-describing, and the schema refuses a target that is not the
 * button's declared one. There is no way to make a button open something else, and no
 * way to store an arbitrary callback payload: the keyboard carries text, the text is
 * matched to one of these, and the command's own branch decides.
 */
export const LEGACY_MAIN_MENU_TARGETS = [
  'catalog',
  'services',
  'wallet',
  'help',
  TRIAL_MENU_COMMAND,
  REFERRAL_MENU_COMMAND,
  'apps',
  'tickets',
  RESELLER_REQUEST_MENU_COMMAND,
] as const satisfies readonly MainMenuCommand[];
export const MAIN_MENU_TARGETS = [
  ...LEGACY_MAIN_MENU_TARGETS,
  LUCKY_WHEEL_MENU_COMMAND,
  VIRTUAL_CATALOG_MENU_COMMAND,
  VIRTUAL_ORDERS_MENU_COMMAND,
] as const;
export type MainMenuTarget = (typeof MAIN_MENU_TARGETS)[number];

/** Registered commands and menu commands handled privately. */
export type MainMenuCommand =
  | BotCommandName
  | typeof TRIAL_MENU_COMMAND
  | typeof REFERRAL_MENU_COMMAND
  | typeof RESELLER_REQUEST_MENU_COMMAND
  | typeof LUCKY_WHEEL_MENU_COMMAND
  | typeof VIRTUAL_CATALOG_MENU_COMMAND
  | typeof VIRTUAL_ORDERS_MENU_COMMAND;

/**
 * The stable identity of each main-menu button (R1, «دکمه‌های ربات»).
 *
 * The legacy setting keeps its original registry. The explicit builder may add more items
 * while retaining a compatible projection for a previous release.
 */
export const LEGACY_MAIN_MENU_BUTTON_IDS = [
  'catalog',
  'services',
  'wallet',
  'help',
  'trial',
  'referral',
  'apps',
  'tickets',
  'reseller_request',
] as const;
export const MAIN_MENU_BUTTON_IDS = [
  ...LEGACY_MAIN_MENU_BUTTON_IDS,
  'lucky_wheel',
  'virtual_catalog',
  'virtual_orders',
] as const;
export type MainMenuButtonId = (typeof MAIN_MENU_BUTTON_IDS)[number];
export type LegacyMainMenuButtonId = (typeof LEGACY_MAIN_MENU_BUTTON_IDS)[number];

export function isLegacyMainMenuButton(id: MainMenuButtonId): id is LegacyMainMenuButtonId {
  return LEGACY_MAIN_MENU_BUTTON_IDS.some((legacyId) => legacyId === id);
}

/** One button on the persistent main menu: a label, and the command it stands for. */
export interface BotMenuButton {
  readonly id: MainMenuButtonId;
  /**
   * The label the customer sees AND the text a tap sends back — rendered through the
   * tenant's own templates since R1, and routed from the same rendering (see
   * `MAIN_MENU_ROWS`).
   */
  readonly label: TemplateKey;
  /** The command this button is exactly equivalent to. Not a second handler. */
  readonly command: MainMenuTarget;
  /** Drawn on a row of its own: its label is long, and it is a place of its own. */
  readonly wide: boolean;
  /**
   * The feature flag that must be ON for the button to be drawn, or null.
   *
   * A keyboard is a promise, so a button for a feature a tenant has switched off is not
   * drawn at all — whatever the bot-buttons page says.
   */
  readonly feature: 'referrals' | 'reseller_requests' | 'virtual_services' | null;
  /**
   * F5: drawn only while at least one panel offers a trial NOW — `trialOffersFor`, the one
   * answer the claim, the overview and this keyboard share. The trial has no flag since
   * F5: each panel's own trial is the switch, so "no panel offers one" is what hides it.
   * The tap still answers from the claim, never from the button having been drawn.
   */
  readonly needsTrialOffer: boolean;
  /**
   * Round P: the semantic appearance slot the screen this button opens is decorated with,
   * by default. An operator may point an item at another slot (`appearanceSlot` on the
   * stored entry); null there means this one. A string reference into the PREMIUM-UI
   * package's catalogue (`MENU_APPEARANCE_SLOTS`), never an emoji or a fragment of markup.
   */
  readonly appearanceSlot: MenuAppearanceSlot;
  /**
   * The style the button has until the owner chooses one (`default` = no style). Absent
   * means `default`. PR-2: «درخواست نمایندگی» is `danger` out of the box.
   */
  readonly defaultStyle?: 'default' | 'primary' | 'success' | 'danger';
  /** Exclude this button from the shipped keyboard until an operator places it. */
  readonly defaultEnabled?: false;
  readonly defaultAudience?: BotButtonAudience;
}

/**
 * Whether something other than the operator's own switch can hide this button — a flag, or
 * no panel offering a trial. The layout rule "one button nothing else can hide stays on"
 * and the fallback keyboard both ask it, so they cannot disagree about which buttons count.
 */
export function mainMenuButtonIsGated(button: BotMenuButton): boolean {
  return button.feature !== null || button.needsTrialOffer;
}

/**
 * The persistent main menu, row by row.
 *
 * Real v0.2.0 staging acceptance exposed the gap this closes: the bot answered five
 * commands and registered them with `setMyCommands`, and an ordinary customer still had
 * to know to type a slash. `setMyCommands` stays — it is the client's own menu and the
 * fallback — and this is the keyboard sitting under the chat.
 *
 * ## Why each button names a COMMAND rather than an intent
 *
 * The equivalence is the point. A button must reach the same application flow as its
 * slash command, and the cheapest way to guarantee that is to have no second route at
 * all: the surface turns a tapped label back into `/catalog`, `/services`, `/wallet` or
 * `/help` and lets the EXISTING branch decide. There is no parallel dispatch table to
 * drift, and `BotCommandName` is already the closed set of what this bot answers.
 *
 * The referral button is drawn only while its flag is on, and the trial button only while a
 * panel offers a trial (F5). The wheel starts in the builder's Available pool.
 *
 * ## Labels are the tenant's, and so are the routes (R1)
 *
 * Until R1 the keyboard was drawn from the SHARED catalogue, because a label a tenant
 * could rename was a route a tenant could break — and the tenant's `bot.menu.*` overrides
 * were accepted by the texts screen and then ignored. Now the keyboard's labels are
 * rendered through the tenant's templates AND the route table a tap is matched against is
 * built from the SAME rendering, so a renamed button still routes; the shared defaults
 * stay in the route table too, so a keyboard already sitting in a chat keeps working after
 * a rename. The order and the on/off switches are `bot.main_menu`.
 *
 * The keyboard also carries NO identifiers and therefore no authority. Every contextual
 * action — a product, a payment, a service, a confirmation — stays on `callback_data`
 * with its validated id and its ownership check. This is navigation and nothing else.
 */
export const MAIN_MENU_BUTTONS: readonly BotMenuButton[] = [
  {
    id: 'catalog',
    label: 'bot.menu.catalog',
    command: 'catalog',
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'purchase',
  },
  {
    id: 'services',
    label: 'bot.menu.services',
    command: 'services',
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'service',
  },
  {
    id: 'wallet',
    label: 'bot.menu.wallet',
    command: 'wallet',
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'wallet',
  },
  {
    id: 'help',
    label: 'bot.menu.help',
    command: 'help',
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'support',
  },
  /*
   * R1: «🧪 دریافت سرویس تست» and «👥 زیرمجموعه‌گیری», side by side. The referral button is
   * behind its flag; the trial button, since F5, behind a panel offering a trial.
   */
  {
    id: 'trial',
    label: 'bot.menu.trial',
    command: TRIAL_MENU_COMMAND,
    wide: false,
    feature: null,
    needsTrialOffer: true,
    appearanceSlot: 'trial',
  },
  {
    id: 'referral',
    label: 'bot.menu.referral',
    command: REFERRAL_MENU_COMMAND,
    wide: false,
    feature: 'referrals',
    needsTrialOffer: false,
    appearanceSlot: 'referral',
  },
  // WP-A10: a row of its own — the label is long, and it is a place, like the four above.
  {
    id: 'apps',
    label: 'bot.menu.apps',
    command: 'apps',
    wide: true,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'link',
  },
  // WP-A7: the ticket desk, on a row of its own.
  {
    id: 'tickets',
    label: 'bot.menu.tickets',
    command: 'tickets',
    wide: true,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'support',
  },
  // PR-2: after the support entries, before the administrator's own row (appended per turn).
  {
    id: 'reseller_request',
    label: 'bot.menu.reseller_request',
    command: RESELLER_REQUEST_MENU_COMMAND,
    wide: false,
    feature: 'reseller_requests',
    needsTrialOffer: false,
    appearanceSlot: 'support',
    defaultStyle: 'danger',
  },
  {
    id: 'virtual_catalog',
    label: 'bot.menu.virtual_catalog',
    command: VIRTUAL_CATALOG_MENU_COMMAND,
    wide: false,
    feature: 'virtual_services',
    needsTrialOffer: false,
    appearanceSlot: 'purchase',
    defaultEnabled: false,
  },
  {
    id: 'virtual_orders',
    label: 'bot.menu.virtual_orders',
    command: VIRTUAL_ORDERS_MENU_COMMAND,
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'service',
    defaultEnabled: false,
  },
  {
    id: 'lucky_wheel',
    label: 'bot.menu.lucky_wheel',
    command: LUCKY_WHEEL_MENU_COMMAND,
    wide: false,
    feature: null,
    needsTrialOffer: false,
    appearanceSlot: 'support',
    defaultStyle: 'primary',
    defaultEnabled: false,
    defaultAudience: 'ADMINS_ONLY',
  },
];

/**
 * The labels the main-menu buttons had BEFORE the Mirza-style defaults (NEXA-OWNER-BATCH-1,
 * PR-1), by button. A reply keyboard already sitting in a customer's chat still shows them, and
 * a tap is only text, so the shared route table keeps routing them: the older-defaults rule
 * (`docs/adr/0036-custom-main-menu-buttons.md`). Append when a default changes again; never
 * remove one, a keyboard in a chat has no expiry.
 */
export const REPLACED_MAIN_MENU_LABELS: readonly {
  readonly button: MainMenuButtonId;
  readonly label: string;
}[] = [
  { button: 'catalog', label: '🛒 خرید اشتراک' },
  { button: 'services', label: '📱 سرویس\u200cهای من' },
  { button: 'wallet', label: '💰 کیف پول' },
  { button: 'trial', label: '🧪 دریافت سرویس تست' },
  { button: 'referral', label: '👥 زیرمجموعه\u200cگیری' },
  { button: 'apps', label: '📱 دانلود برنامه و آموزش اتصال' },
  { button: 'help', label: '💬 پشتیبانی' },
];

/** The declared button for an id. Total over `MAIN_MENU_BUTTON_IDS`. */
export function mainMenuButton(id: MainMenuButtonId): BotMenuButton {
  const found = MAIN_MENU_BUTTONS.find((button) => button.id === id);
  if (found === undefined) throw new Error(`main-menu button ${id} is not declared`);
  return found;
}

/**
 * Buttons, in order, packed into rows: two to a row, and a `wide` one alone.
 *
 * The one layout rule, so the default keyboard and a reordered one are drawn the same way
 * and an operator reordering buttons never has to think about rows.
 */
export function packMainMenuRows<T extends Pick<BotMenuButton, 'wide'>>(
  buttons: readonly T[],
): T[][] {
  const rows: T[][] = [];
  let open: T[] | null = null;
  for (const button of buttons) {
    if (button.wide) {
      rows.push([button]);
      open = null;
      continue;
    }
    if (open !== null && open.length < 2) {
      open.push(button);
      if (open.length === 2) open = null;
      continue;
    }
    open = [button];
    rows.push(open);
  }
  return rows;
}

/** The default keyboard, in registry order. */
export const MAIN_MENU_ROWS: readonly (readonly BotMenuButton[])[] = packMainMenuRows(
  MAIN_MENU_BUTTONS.filter((button) => button.defaultEnabled !== false),
);

/** The declared target of a button id. Total over `MAIN_MENU_BUTTON_IDS`. */
export function mainMenuTargetOf(id: MainMenuButtonId): MainMenuTarget {
  return mainMenuButton(id).command;
}

export function mainMenuAudienceOf(
  id: MainMenuButtonId,
  audience?: BotButtonAudience,
): BotButtonAudience {
  return audience ?? mainMenuButton(id).defaultAudience ?? 'ALL';
}

/**
 * The operator's arrangement of the main menu (R1, `bot.main_menu`): the buttons in the
 * order they are drawn, each switched on or off.
 *
 * An id at most once. Missing legacy buttons are appended in registry order using their
 * default visibility. The explicit builder controls the placement of new buttons.
 *
 * At least one button with no gate must be on: every gated button can be hidden by its
 * flag or, for the trial, by no panel offering one (`mainMenuButtonIsGated`), and a
 * keyboard with no buttons at all is one Telegram refuses — which would take every reply
 * that carries it down with it.
 */
export const mainMenuLayoutEntrySchema = z
  .object({
    button: z.enum(LEGACY_MAIN_MENU_BUTTON_IDS),
    enabled: z.boolean(),
    /**
     * Round P: the item's action, from `LEGACY_MAIN_MENU_TARGETS`. Optional in the STORED value
     * because R1 stored entries without it (migration 0142); `resolveMainMenuLayout` fills
     * the declared one. When present it must BE the declared one — refused below.
     */
    target: z.enum(LEGACY_MAIN_MENU_TARGETS).optional(),
    /** Round P: an appearance slot for the item's screen; null or absent is the button's default. */
    appearanceSlot: z.enum(MENU_APPEARANCE_SLOTS).nullable().optional(),
  })
  .strict()
  .refine(
    (entry) => entry.target === undefined || entry.target === mainMenuTargetOf(entry.button),
    {
      message: 'A button opens the action it is declared for, and no other.',
    },
  );
export type MainMenuLayoutEntry = z.infer<typeof mainMenuLayoutEntrySchema>;

/**
 * One item of the main menu, RESOLVED: every field present. What `resolveMainMenuLayout`
 * answers, and what the keyboard, the route table and the Web Admin's table are built from.
 * `order` is the position in the resolved list, zero-based.
 */
export interface MainMenuItem {
  readonly button: MainMenuButtonId;
  readonly enabled: boolean;
  readonly audience: BotButtonAudience;
  readonly target: MainMenuTarget;
  /** The stored slot, or the button's default when none was stored. */
  readonly appearanceSlot: MenuAppearanceSlot;
  /** Whether the slot above was chosen by the operator rather than defaulted. */
  readonly appearanceSlotOverridden: boolean;
}

export const mainMenuLayoutSchema = z
  .array(mainMenuLayoutEntrySchema)
  .max(LEGACY_MAIN_MENU_BUTTON_IDS.length)
  .refine((entries) => new Set(entries.map((entry) => entry.button)).size === entries.length, {
    message: 'Each button may appear once.',
  })
  /*
   * Round P: each TARGET at most once. With `target` pinned to the button's declared
   * action this follows from the rule above, and it is stated on its own so a later
   * release that lets two buttons name one target cannot draw two buttons that do the
   * same thing without a schema change somebody reviewed.
   */
  .refine(
    (entries) =>
      new Set(entries.map((entry) => entry.target ?? mainMenuTargetOf(entry.button))).size ===
      entries.length,
    { message: 'Each action may have one button.' },
  )
  .refine(
    (entries) =>
      resolveMainMenuLayout(entries).some(
        (entry) => entry.enabled && !mainMenuButtonIsGated(mainMenuButton(entry.button)),
      ),
    { message: 'At least one button that nothing else can hide must stay on.' },
  );

/** The defaults representable by the legacy schema. New buttons are placed by the builder. */
export const DEFAULT_MAIN_MENU_LAYOUT: readonly MainMenuLayoutEntry[] =
  LEGACY_MAIN_MENU_BUTTON_IDS.map((id) =>
    mainMenuLayoutEntrySchema.parse({
      button: id,
      enabled: true,
      target: mainMenuTargetOf(id),
      appearanceSlot: null,
    }),
  );

/**
 * A stored arrangement, followed by any missing legacy entries in registry order.
 */
export function resolveMainMenuLayout(
  stored: readonly MainMenuLayoutEntry[],
): readonly MainMenuItem[] {
  const named = new Set(stored.map((entry) => entry.button));
  return [...stored, ...DEFAULT_MAIN_MENU_LAYOUT.filter((entry) => !named.has(entry.button))].map(
    resolveMainMenuItem,
  );
}

export function resolveMainMenuItem(entry: {
  readonly button: MainMenuButtonId;
  readonly enabled: boolean;
  readonly audience?: BotButtonAudience | undefined;
  readonly appearanceSlot?: MenuAppearanceSlot | null | undefined;
}): MainMenuItem {
  const button = mainMenuButton(entry.button);
  const slot = entry.appearanceSlot ?? null;
  return {
    button: entry.button,
    enabled: entry.enabled,
    audience: mainMenuAudienceOf(entry.button, entry.audience),
    target: button.command,
    appearanceSlot: slot ?? button.appearanceSlot,
    appearanceSlotOverridden: slot !== null && slot !== button.appearanceSlot,
  };
}

/** A legacy button as stored by the compatibility projection. */
export function mainMenuEntryOf(item: MainMenuItem): MainMenuLayoutEntry {
  return mainMenuLayoutEntrySchema.parse({
    button: item.button,
    enabled: item.enabled && item.audience === 'ALL',
    target: item.target,
    appearanceSlot: item.appearanceSlotOverridden ? item.appearanceSlot : null,
  });
}

/**
 * The management panel's entry, and why it is not in `MAIN_MENU_ROWS`.
 *
 * Phase 5T. The rows above are what EVERY customer sees, and this is drawn only for a
 * Telegram account bound to an ACTIVE administrator who holds at least one of the
 * panel's own permissions — so it is a separate constant appended per turn rather than
 * a fifth entry somebody could render unconditionally by accident.
 *
 * Its command is deliberately absent from `BOT_COMMANDS`. That list is what
 * `setMyCommands` registers with Telegram, and Telegram's command list is per BOT, not
 * per user: registering `/admin` would advertise the panel's existence to every customer
 * of every tenant. A customer who types it anyway is answered exactly as they are for
 * any other unknown command, by the same fallback, because the runtime resolves the
 * binding before it decides anything and an absent binding is not a different reply.
 *
 * Drawing the button is NOT the authorization. Every action inside the panel re-checks
 * its permission server-side, which is the rule `docs/conventions.md` states as "never
 * by not drawing a button".
 */
export const ADMIN_MENU_COMMAND = 'admin';

/** The label, and the command a tap on it stands for. Same shape as a menu button. */
export const ADMIN_MENU_BUTTON = {
  label: 'bot.menu.admin',
  command: ADMIN_MENU_COMMAND,
} as const satisfies { readonly label: TemplateKey; readonly command: string };
