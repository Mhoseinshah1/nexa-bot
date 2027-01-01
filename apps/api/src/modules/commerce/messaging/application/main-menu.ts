import { renderMenu } from '../../../control/menu-reads.js';
import {
  RESELLER_PANEL_MENU_LABEL,
  RESELLER_REQUEST_MENU_COMMAND,
  DEFAULT_EXPLICIT_MAIN_MENU,
  MAIN_MENU_BUTTONS,
  botButtonVisibleTo,
  buttonEmojiLabel,
  customMenuIdOfRef,
  customMenuRouteValue,
  customerRowsOf,
  decorativeButtonEmojiSchema,
  explicitMainMenuItems,
  isCustomMenuRef,
  mainMenuButton,
  parseExplicitMainMenu,
  packMainMenuRows,
  resolveMainMenuLayout,
  resolveMainMenuItem,
  removeDecorativeButtonEmoji,
  type AppearanceSlot,
  type BotMenuButton,
  type AnyExplicitMainMenu,
  type CustomMenuRef,
  type DirectButtonIcon,
  type CustomMenuVisibleById,
  type FeatureFlagKey,
  type MainMenuButtonId,
  type MainMenuButtonStyle,
  type MainMenuGate,
  type MainMenuGateOpenById,
  type MainMenuItem,
  type MainMenuLayoutEntry,
  type ScopeContext,
  type SettingKey,
  type TemplateKey,
  type TemplateValues,
} from '@nexa/contracts';

/**
 * Round T: where the customer keyboard is drawn from NOW — the builder's PUBLISHED layout,
 * or the legacy path over `bot.main_menu` (`docs/round-t-button-builder-audit.md` §11.5).
 *
 * - `EXPLICIT`: a layout is published, it parses, and `bot.main_menu` is still at the
 *   version that publish wrote.
 * - `LEGACY`: nothing published (`superseded` and `publishedUnreadable` false — today's path,
 *   byte for byte); or the setting was written behind the published layout by an older
 *   release (`superseded`: the operator's latest act wins); or the published snapshot cannot
 *   be read by this release (`publishedUnreadable`).
 *
 * A draft is never an answer: the runtime reads only what was published.
 */
export type MainMenuSourceAnswer =
  | { readonly kind: 'EXPLICIT'; readonly layout: AnyExplicitMainMenu; readonly revision: number }
  | {
      readonly kind: 'LEGACY';
      readonly superseded: boolean;
      readonly publishedUnreadable: boolean;
    };

/**
 * Everything the keyboard is decided from, read in ONE snapshot: the source answer AND the
 * legacy arrangement (`bot.main_menu`, resolved) from the same statement. `describeFor` and
 * `keyboardFor` compute from it and read the menu state nowhere else; only the gate answers
 * (a feature flag, a panel's trial offer) are read live.
 */
export interface MainMenuSnapshot {
  readonly source: MainMenuSourceAnswer;
  /** `bot.main_menu` as resolved in that snapshot; drawn when `source` is LEGACY. */
  readonly legacy: readonly MainMenuLayoutEntry[];
  /**
   * `bot.main_menu` has no stored row: the value above is the registry default, not something
   * an owner saved. Only then is the default Mirza keyboard (`DEFAULT_EXPLICIT_MAIN_MENU`)
   * drawn in its place; a saved value, whatever it is, keeps the legacy packing. Absent is
   * false: a stand-in that cannot tell does not guess.
   */
  readonly legacyIsDefault?: boolean;
}

export interface MainMenuSource {
  snapshotFor(scope: ScopeContext): Promise<MainMenuSnapshot>;
}

/**
 * One button of the customer keyboard as the bot draws it: the rendered label — which is
 * also exactly the text a tap sends back, so routing is unchanged — its style, and its
 * icon SLOT. The slot is resolved to a custom emoji id per SENDING bot by the transport,
 * never here: eligibility is a property of a bot, not of a tenant. (Retired 2026-10-02,
 * restored by the owner's 2026-10-05 master prompt — `bot-menu-builder.ts` header.)
 */
export interface MainMenuKeyboardButton {
  readonly text: string;
  readonly style: MainMenuButtonStyle;
  readonly iconSlot: AppearanceSlot | null;
  readonly directIcon?: DirectButtonIcon;
}

/**
 * A snapshot the CALLER already read: the builder's read passes the one it built its heads
 * from, so the items and live rows it returns describe that state and not a later commit.
 */
export interface MainMenuReadOptions {
  readonly pinned?: MainMenuSnapshot;
  /**
   * R10 D2: the SENDING bot, which decides which custom buttons are drawn (a button may be
   * shown on selected bots only). Absent names no bot — the builder's tenant-wide view —
   * and the bot filter is then ignored; the feature flag and the archive never are.
   */
  readonly botInstanceId?: string;
  readonly resolveAdmin?: () => Promise<boolean>;
  readonly customerChatId?: string;
}

export interface MainMenuRouteHistory {
  readonly labels: readonly {
    readonly label: string;
    readonly target: string;
    readonly since: Date | null;
    readonly until: Date | null;
    readonly templateRevision?: number;
  }[];
  readonly layouts: readonly {
    readonly snapshot: unknown;
    readonly createdAt: Date;
    readonly revision?: number;
  }[];
}

export interface MainMenuLabelOwnership {
  readonly candidate: string;
  readonly target: string;
  readonly ordinaryPrefix: { readonly emoji: string; readonly label: string } | null;
  readonly knownIcons: readonly {
    readonly target: string;
    readonly icon: DirectButtonIcon;
    readonly since: Date | null;
    readonly until: Date | null;
  }[];
  readonly unknownLayoutBefore: Date | null;
}

const menuLabelGraphemes = new Intl.Segmenter('fa', { granularity: 'grapheme' });

function ordinaryPrefixOf(label: string): MainMenuLabelOwnership['ordinaryPrefix'] {
  const first = menuLabelGraphemes.segment(label).containing(0)?.segment;
  const icon = decorativeButtonEmojiSchema.safeParse(first);
  if (!icon.success || label[icon.data.length] !== ' ') return null;
  const underlying = label.slice(icon.data.length + 1).trim();
  return underlying === '' ? null : { emoji: icon.data, label: underlying };
}

function couldHaveRendered(label: string, ownership: MainMenuLabelOwnership): boolean {
  const raw = label.trim();
  const { candidate, ordinaryPrefix } = ownership;
  if (raw === candidate) return true;
  if (ordinaryPrefix?.label === raw && !raw.includes(ordinaryPrefix.emoji)) return true;
  if (!raw.startsWith(candidate) && !raw.endsWith(candidate)) return false;
  const segments = menuLabelGraphemes.segment(raw);
  for (const edge of ['START', 'END'] as const) {
    const emoji = decorativeButtonEmojiSchema.safeParse(
      segments.containing(edge === 'START' ? 0 : raw.length - 1)?.segment,
    );
    if (
      emoji.success &&
      removeDecorativeButtonEmoji(raw, { emoji: emoji.data, edge }).trim() === candidate
    )
      return true;
  }
  return false;
}

export interface MainMenuDeps {
  readonly activeResellerFor?: (scope: ScopeContext, chatId: string) => Promise<boolean>;
  /**
   * Round T: the published-layout source. Absent means the legacy path only — what a
   * stand-in without the builder draws; the container always wires it.
   */
  readonly source?: MainMenuSource;
  readonly miniAppShortcutFor?: (
    scope: ScopeContext,
    botInstanceId: string,
  ) => Promise<string | null>;
  readonly settings: {
    valueOf<T>(scope: ScopeContext, key: SettingKey, tx?: unknown): Promise<T>;
  };
  readonly features: {
    isEnabled(scope: ScopeContext, key: FeatureFlagKey, tx?: unknown): Promise<boolean>;
  };
  /**
   * F5: whether at least one panel offers a trial NOW — `trialOffersFor`, the answer the
   * claim and the operator's overview share. The trial button's only gate: the `trials`
   * flag is retired and each panel's own trial is the switch.
   */
  readonly trials: {
    anyOffered(scope: ScopeContext): Promise<boolean>;
  };
  /**
   * R10 D2: the owner's custom buttons. Absent in a stand-in, which draws none. `visibleFor`
   * is the server's per-bot answer (flag, archive, bot) with each button's label;
   * `routeLabels` lists every label that may still be tapped, active buttons first.
   */
  readonly customButtons?: {
    visibleFor(
      scope: ScopeContext,
      botInstanceId: string | null,
    ): Promise<ReadonlyMap<CustomMenuRef, string>>;
    routeLabels(scope: ScopeContext): Promise<
      readonly {
        readonly id: string;
        readonly label: string;
        readonly since?: Date;
        readonly version?: number;
      }[]
    >;
  };
  /** The tenant's own rendering — the resolver every customer message goes through. */
  readonly templates: {
    render(scope: ScopeContext, key: TemplateKey, values: TemplateValues): Promise<string>;
  };
  readonly historyFor?: (scope: ScopeContext, candidate?: string) => Promise<MainMenuRouteHistory>;
  readonly hasConflictingLabelOwner?: (
    scope: ScopeContext,
    ownership: MainMenuLabelOwnership,
  ) => Promise<boolean>;
}

/** One resolved item and the keyboard's decision about it. */
export interface DescribedMainMenuItem {
  readonly item: MainMenuItem;
  readonly button: BotMenuButton;
  /** What, besides the operator's switch, can hide it. */
  readonly gate: MainMenuGate | null;
  /** Whether that gate is open; null when there is no gate or the item is off (not asked). */
  readonly gateOpen: boolean | null;
  /** Whether the keyboard draws it now. */
  readonly shown: boolean;
}

/**
 * The customer main menu, as THIS tenant has it (R1, «دکمه‌های ربات»).
 *
 * One object with two readers, so the keyboard that is drawn and the table a tap is
 * matched against cannot disagree:
 *
 * - `rowsFor` is what `TelegramCustomerMessenger` draws: the operator's arrangement
 *   (`bot.main_menu`), without the buttons they switched off, without a button whose
 *   feature is off and — since F5 — without the trial button while no panel offers a
 *   trial, labelled by the tenant's own templates, two to a row — or, once the tenant has
 *   published a layout in the button builder (round T), in the operator's own rows, with
 *   styles and icon slots (`keyboardFor`). The runtime reads only what was PUBLISHED.
 * - `routesFor` is what the runtime matches a tap against: every declared button's label
 *   as the tenant renders it now, whatever is switched on — so a keyboard already sitting
 *   in a chat still routes after a button is hidden, and a renamed button routes under
 *   its new name. The shared default labels stay in the runtime's static table beside it,
 *   so a keyboard drawn before a rename keeps working too.
 *
 * Routing a hidden button is not authority: a tap is text, and the turn it resolves to
 * answers from the feature's own state.
 */
export class MainMenuLayout {
  constructor(private readonly deps: MainMenuDeps) {}

  /**
   * Every item of the arrangement, in order, with the ONE decision about each: whether it
   * is drawn — switched on, its feature (if any) on, and, for the trial button, a panel
   * offering a trial. Each gate is read once, and only when an item that needs it is
   * switched on. `buttonsFor` is the drawn subset; the Web Admin's table (round P) reads
   * the whole list, so it shows the same answer the keyboard gives and never a second one.
   */
  async describeFor(
    scope: ScopeContext,
    options: {
      /**
       * Read a gate for an item the operator switched OFF too. The keyboard never needs
       * that (an off item is not drawn, so its gate is not asked — the trial offer dials the
       * panel repositories on every reply); the Web Admin does, so its preview of an item
       * about to be switched on says what the keyboard will do, not "unknown" (Codex #6).
       */
      readonly gatesForHidden?: boolean;
    } & MainMenuReadOptions = {},
  ): Promise<readonly DescribedMainMenuItem[]> {
    return (await this.decide(scope, options)).described;
  }

  /**
   * The one decision behind `describeFor` and `keyboardFor`: the source read ONCE, every
   * item described against it. On an explicit layout the items are its compatibility
   * projection resolved — placed buttons row-major with their own switch, then the unplaced
   * ones off — so the Web Admin's table and the gate reads mean what they always meant.
   */
  private async decide(
    scope: ScopeContext,
    options: { readonly gatesForHidden?: boolean } & MainMenuReadOptions,
  ): Promise<{
    readonly source: MainMenuSourceAnswer;
    readonly described: readonly DescribedMainMenuItem[];
    readonly isAdmin: boolean;
    readonly isActiveReseller: boolean;
  }> {
    const ask = (enabled: boolean) => enabled || options.gatesForHidden === true;
    const snapshot = options.pinned ?? (await this.snapshotFor(scope));
    /*
     * NEXA-OWNER-BATCH-1 PR-1: nothing published and nothing saved in `bot.main_menu` - the
     * default keyboard, Mirza's rows and styles, drawn through the same explicit path (so the
     * same gates apply). Any saved value keeps its own packing, and the reported `source` of the
     * builder's read stays the snapshot's (this is the keyboard's decision only).
     */
    const source: MainMenuSourceAnswer =
      snapshot.source.kind === 'LEGACY' && snapshot.legacyIsDefault === true
        ? { kind: 'EXPLICIT', layout: DEFAULT_EXPLICIT_MAIN_MENU, revision: 0 }
        : snapshot.source;
    const items =
      source.kind === 'EXPLICIT'
        ? explicitMainMenuItems(source.layout)
        : [
            ...resolveMainMenuLayout(snapshot.legacy),
            // The legacy setting cannot name these, so it cannot have switched one on.
            resolveMainMenuItem({ button: 'lucky_wheel', enabled: false }),
            resolveMainMenuItem({ button: 'digital_shop', enabled: false }),
          ];
    const restricted =
      items.some((item) => item.enabled && item.audience === 'ADMINS_ONLY') ||
      (source.kind === 'EXPLICIT' &&
        source.layout.v === 2 &&
        source.layout.customButtons.some(
          (config) => config.enabled && config.audience === 'ADMINS_ONLY',
        ));
    const isAdmin = restricted ? ((await options.resolveAdmin?.()) ?? false) : false;
    const isActiveReseller =
      options.customerChatId !== undefined &&
      items.some((item) => item.button === 'reseller_request' && item.enabled) &&
      ((await this.deps.activeResellerFor?.(scope, options.customerChatId)) ?? false);
    const flags = new Map<FeatureFlagKey, boolean>();
    let trialOffered: boolean | undefined;
    const described: DescribedMainMenuItem[] = [];
    for (const item of items) {
      const button = mainMenuButton(item.button);
      const gate: MainMenuGate | null = button.needsTrialOffer
        ? 'TRIAL_OFFER'
        : button.feature !== null
          ? 'FEATURE'
          : null;
      let gateOpen: boolean | null = null;
      if (ask(item.enabled) && button.needsTrialOffer) {
        trialOffered ??= await this.deps.trials.anyOffered(scope);
        gateOpen = trialOffered;
      }
      if (ask(item.enabled) && button.feature !== null) {
        let on = flags.get(button.feature);
        if (on === undefined) {
          on = await this.deps.features.isEnabled(scope, button.feature);
          flags.set(button.feature, on);
        }
        gateOpen = on;
        if (!gateOpen && isActiveReseller && button.id === 'reseller_request') {
          gateOpen = await this.deps.features.isEnabled(scope, 'reseller_web_panel');
        }
      }
      described.push({
        item,
        button,
        gate,
        gateOpen,
        shown:
          item.enabled &&
          botButtonVisibleTo(item.audience, isAdmin) &&
          (gate === null || gateOpen === true),
      });
    }
    return { source, described, isAdmin, isActiveReseller };
  }

  /** One read of the menu state: the source's snapshot, or the legacy setting for a stand-in. */
  private async snapshotFor(scope: ScopeContext): Promise<MainMenuSnapshot> {
    if (this.deps.source !== undefined) return this.deps.source.snapshotFor(scope);
    return {
      source: { kind: 'LEGACY', superseded: false, publishedUnreadable: false },
      legacy: await this.deps.settings.valueOf<readonly MainMenuLayoutEntry[]>(
        scope,
        'bot.main_menu',
      ),
    };
  }

  /** The buttons drawn, in order. */
  async buttonsFor(scope: ScopeContext): Promise<readonly BotMenuButton[]> {
    return (await this.describeFor(scope))
      .filter((described) => described.shown)
      .map((described) => described.button);
  }

  /**
   * The keyboard's rows as structured buttons (round T): what is drawn, row by row, with
   * each button's style and icon slot.
   *
   * - LEGACY: the shown buttons packed two to a row (a wide one alone) — exactly the rows
   *   `rowsFor` drew before round T — every style `default`, no icon.
   * - EXPLICIT: `customerRowsOf` over the published layout with THIS evaluator's gate
   *   answers — the operator's rows, nothing reflowed, an emptied row dropped.
   *
   * Never empty: both schemas keep one ungated button on.
   */
  async keyboardFor(
    scope: ScopeContext,
    options: MainMenuReadOptions = {},
  ): Promise<MainMenuKeyboardButton[][]> {
    return renderMenu(scope, () => this.renderKeyboard(scope, options));
  }

  private async renderKeyboard(
    scope: ScopeContext,
    options: MainMenuReadOptions,
  ): Promise<MainMenuKeyboardButton[][]> {
    const rows = await this.layoutKeyboard(scope, options);
    if (options.botInstanceId === undefined) return rows;
    const shortcut = await this.deps.miniAppShortcutFor?.(scope, options.botInstanceId);
    return shortcut == null ||
      rows.some((row) => row.some((button) => button.text.trim() === shortcut))
      ? rows
      : [...rows, [{ text: shortcut, style: 'default', iconSlot: null }]];
  }

  private async layoutKeyboard(
    scope: ScopeContext,
    options: MainMenuReadOptions,
  ): Promise<MainMenuKeyboardButton[][]> {
    const { source, described, isAdmin, isActiveReseller } = await this.decide(scope, options);
    const label = (button: BotMenuButton) =>
      this.deps.templates.render(
        scope,
        isActiveReseller && button.id === 'reseller_request'
          ? RESELLER_PANEL_MENU_LABEL
          : button.label,
        {},
      );
    if (source.kind === 'EXPLICIT') {
      const gateOpenById: Partial<Record<MainMenuButtonId, boolean | null>> = {};
      for (const one of described) gateOpenById[one.item.button] = one.gateOpen;
      /*
       * A custom button is asked about only when the layout places one, and only then is
       * the table read. Anything the server does not answer `visible` is not drawn.
       */
      const customLabels: ReadonlyMap<CustomMenuRef, string> =
        source.layout.v === 2 && this.deps.customButtons !== undefined
          ? await this.deps.customButtons.visibleFor(scope, options.botInstanceId ?? null)
          : new Map();
      const customVisibleById: Record<string, boolean> = {};
      for (const ref of customLabels.keys()) customVisibleById[ref] = true;
      const rows = customerRowsOf(
        source.layout,
        gateOpenById as MainMenuGateOpenById,
        customVisibleById as CustomMenuVisibleById,
        isAdmin,
      );
      return Promise.all(
        rows.map((row) =>
          Promise.all(
            row.map(async (one) => ({
              text: isCustomMenuRef(one.button)
                ? (customLabels.get(one.button) ?? '')
                : await label(mainMenuButton(one.button)),
              style: one.style,
              iconSlot: one.iconSlot,
              ...(one.directIcon === undefined ? {} : { directIcon: one.directIcon }),
            })),
          ),
        ),
      );
    }
    const buttons = described.filter((one) => one.shown).map((one) => one.button);
    const labelled = await Promise.all(
      buttons.map(async (button) => ({
        wide: button.wide,
        text: await label(button),
        style: button.defaultStyle ?? ('default' as const),
      })),
    );
    return packMainMenuRows(labelled).map((row) =>
      row.map((button) => ({ text: button.text, style: button.style, iconSlot: null })),
    );
  }

  /**
   * The keyboard's rows as rendered labels — the TEXT-ONLY view of `keyboardFor`. The
   * messenger draws `keyboardFor` itself (styles and icons, round T, T2); this serves the
   * views that show text only: the operator's `/bot-menu` read (`BotMenuService`) and the
   * builder's `live` rows. Byte for byte the rows the transport drew before round T on the
   * legacy path.
   */
  async rowsFor(scope: ScopeContext, options: MainMenuReadOptions = {}): Promise<string[][]> {
    return (await this.keyboardFor(scope, options)).map((row) => row.map((button) => button.text));
  }

  /** Current and historical labels for the published keyboard. Ambiguous text routes nowhere. */
  async routesFor(
    scope: ScopeContext,
    candidate?: string,
    sharedTarget?: string,
  ): Promise<ReadonlyMap<string, string>> {
    return renderMenu(scope, () => this.readRoutes(scope, candidate, sharedTarget));
  }

  private async readRoutes(
    scope: ScopeContext,
    candidate?: string,
    sharedTarget?: string,
  ): Promise<ReadonlyMap<string, string>> {
    // Rendered together: one round of lookups for the whole table, not eight in a row.
    const [labels, snapshot, history, customs, resellerPanelLabel] = await Promise.all([
      Promise.all(
        MAIN_MENU_BUTTONS.map(async (button) =>
          (await this.deps.templates.render(scope, button.label, {})).trim(),
        ),
      ),
      this.deps.historyFor === undefined ? this.snapshotFor(scope) : null,
      this.deps.historyFor?.(scope, candidate) ?? { labels: [], layouts: [] },
      this.deps.customButtons?.routeLabels(scope) ?? [],
      this.deps.templates.render(scope, RESELLER_PANEL_MENU_LABEL, {}),
    ]);
    const { labels: previousLabels, layouts: previousLayouts } = history;
    const routes = new Map<string, string>();
    const currentLabels: { label: string; target: string; since: Date | null }[] = [];
    const add = (raw: string, value: string) => {
      const label = raw.trim();
      if (label === '' || label.startsWith('/') || (candidate !== undefined && label !== candidate))
        return;
      const prior = routes.get(label);
      routes.set(label, prior === undefined || prior === value ? value : '');
    };
    type Period = { since: Date | null; until: Date | null };
    const icons = new Map<string, (Period & { icon: DirectButtonIcon })[]>();
    const rememberIcon = (value: string, icon: DirectButtonIcon | undefined, period: Period) => {
      if (icon === undefined) return;
      const known = icons.get(value);
      if (known === undefined) icons.set(value, [{ ...period, icon }]);
      else known.push({ ...period, icon });
    };
    const addVariants = (label: string, value: string, period: Period) => {
      add(label, value);
      if (label === '') return;
      for (const { icon, since, until } of icons.get(value) ?? []) {
        if (
          (since !== null && period.until !== null && since >= period.until) ||
          (until !== null && period.since !== null && until <= period.since)
        )
          continue;
        add(buttonEmojiLabel(label, icon, true), value);
        add(buttonEmojiLabel(label, icon, false), value);
      }
    };
    const layouts = previousLayouts.flatMap(({ snapshot: raw, createdAt }, index) => {
      const parsed = parseExplicitMainMenu(raw);
      return parsed.success
        ? [
            {
              layout: parsed.data,
              since: createdAt,
              until: previousLayouts[index - 1]?.createdAt ?? null,
            },
          ]
        : [];
    });
    if (previousLayouts.length === 0 && snapshot?.source.kind === 'EXPLICIT') {
      layouts.push({ layout: snapshot.source.layout, since: new Date(0), until: null });
    }
    for (const { layout, since, until } of layouts) {
      for (const entry of layout.buttons) {
        rememberIcon(`/${mainMenuButton(entry.button).command}`, entry.directIcon, {
          since,
          until,
        });
      }
      if (layout.v === 2) {
        for (const entry of layout.customButtons) {
          const id = customMenuIdOfRef(entry.ref);
          if (id !== null)
            rememberIcon(customMenuRouteValue(id), entry.directIcon, { since, until });
        }
      }
    }
    MAIN_MENU_BUTTONS.forEach((button, index) => {
      const target = `/${button.command}`;
      const currentLabel = labels[index] ?? '';
      const since = previousLabels.reduce<Date | null>((latest, item) => {
        if (item.target !== target) return latest;
        const boundary = item.until ?? (item.label.trim() === currentLabel ? item.since : null);
        return boundary !== null && (latest === null || boundary > latest) ? boundary : latest;
      }, null);
      currentLabels.push({ label: currentLabel, target, since });
      addVariants(currentLabel, target, { since, until: null });
    });
    const resellerTarget = `/${RESELLER_REQUEST_MENU_COMMAND}`;
    currentLabels.push({ label: resellerPanelLabel, target: resellerTarget, since: null });
    addVariants(resellerPanelLabel, resellerTarget, { since: null, until: null });
    /*
     * The value for a custom label is `mb:<id>`. Archived buttons still resolve to their own
     * action, where the normal availability check explains why they can no longer be opened.
     */
    for (const button of customs) {
      const target = customMenuRouteValue(button.id);
      const renamed = previousLabels.find(
        (route) => route.target === target && route.until === null && route.label === button.label,
      );
      const since = renamed?.since ?? button.since ?? null;
      currentLabels.push({ label: button.label, target, since });
      addVariants(button.label, target, {
        since,
        until: null,
      });
    }
    for (const route of previousLabels) {
      addVariants(route.label, route.target, route);
    }
    if (candidate === undefined || this.deps.hasConflictingLabelOwner === undefined) return routes;
    const current = routes.get(candidate);
    // The surface already refuses disagreement with the shared defaults.
    if (current !== undefined && sharedTarget !== undefined && current !== sharedTarget)
      return routes;
    const target = current ?? sharedTarget;
    if (target === undefined || target === '') return routes;
    const oldestLayout = previousLayouts.at(-1);
    const unknownLayoutBefore =
      previousLayouts.length >= 8 && (oldestLayout?.revision ?? 2) > 1
        ? (oldestLayout?.createdAt ?? null)
        : null;
    const ownership = {
      candidate,
      target,
      ordinaryPrefix: ordinaryPrefixOf(candidate),
      knownIcons: [...icons].flatMap(([target, configs]) =>
        configs.map((config) => ({ target, ...config })),
      ),
      unknownLayoutBefore,
    };
    const labelsMayBeIncomplete =
      previousLabels.some((item) => (item.templateRevision ?? 0) > 8) ||
      customs.some((item) => (item.version ?? 0) > 9) ||
      customs.length > 128;
    if (unknownLayoutBefore === null && !labelsMayBeIncomplete) return routes;
    if (
      (unknownLayoutBefore !== null &&
        currentLabels.some(
          (item) =>
            item.target !== target &&
            (item.since === null || item.since < unknownLayoutBefore) &&
            couldHaveRendered(item.label, ownership),
        )) ||
      (await this.deps.hasConflictingLabelOwner(scope, ownership))
    )
      routes.set(candidate, '');
    return routes;
  }
}
