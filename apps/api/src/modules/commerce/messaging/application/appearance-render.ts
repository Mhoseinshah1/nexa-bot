import {
  APPEARANCE_MARKER_EXPRESSION_SOURCE,
  APPEARANCE_SLOT_FALLBACKS,
  APPEARANCE_SLOTS,
  isAppearanceSlot,
  parseCustomEmojiMarkerBody,
  type AppearanceSlot,
  type ButtonEmojiAppearance,
  type TemplateFormat,
} from '@nexa/contracts';

/**
 * Premium UI — the ONE place an appearance marker becomes something Telegram draws
 * (`docs/premium-ui-audit.md` §4).
 *
 * A rendered body arrives with its `{icon:<slot>}` markers intact: the template renderer
 * substitutes declared `{token}`s and leaves a braced expression with a colon exactly as
 * written. This function turns each marker into the slot's fallback emoji and, where the
 * caller's decoration names a custom emoji for the slot, covers that emoji with a
 * Telegram `custom_emoji` entity — offsets and lengths in UTF-16 code units, which is what
 * the Bot API counts ("Offset in UTF-16 code units to the start of the entity", "Length of
 * the entity in UTF-16 code units") and what a JavaScript string indexes.
 *
 * Two wire encodings, one function, because Telegram has two and a template's format
 * decides which one its body is in (`TemplateDefinition.format`):
 *
 *  - `PLAIN_TEXT`: the text plus `entities`, "which can be specified instead of
 *    parse_mode" (sendMessage, editMessageText, and `caption_entities` for a caption);
 *  - `TELEGRAM_HTML`: the Bot API's own tag, `<tg-emoji emoji-id="…">👍</tg-emoji>`, in
 *    the body Telegram parses, since `parse_mode` and `entities` are alternatives and an
 *    HTML body cannot carry the second. "A valid emoji must be used as the content of the
 *    tg-emoji tag" — the fallback is that content.
 *
 * Both carry the fallback emoji as the covered text, as the docs require: "The emoji will
 * be shown instead of the custom emoji in places where a custom emoji cannot be displayed
 * (e.g., system notifications) or if the message is forwarded by a non-premium user."
 *
 * NEVER hand-build an offset anywhere else. A caller that needs decorated text calls this,
 * once, on the whole rendered body, and then cuts or bounds the RESULT with
 * `entitiesWithin` — never the other way round, because a cut before decoration would move
 * every offset after it.
 *
 * Pure and total: any string in, a string and a list out. An unknown slot stays literal —
 * `validateTemplateBody` refuses it before it is stored, and a guess here would hide that
 * refusal's absence.
 */

/** A `custom_emoji` `MessageEntity`, as the Bot API spells it. */
export interface CustomEmojiEntity {
  readonly type: 'custom_emoji';
  readonly offset: number;
  readonly length: number;
  readonly custom_emoji_id: string;
}

/**
 * What a send may decorate with: the custom emoji id per slot, for exactly the slots that
 * are configured, switched on, AND that the sending bot has proved it may use. An empty
 * map is "fallback only", which is what every bot gets until its test says otherwise.
 */
export interface AppearanceDecoration {
  readonly customEmoji: ReadonlyMap<AppearanceSlot, string>;
  /** When the sending bot's keyboard capability differs from its text capability. */
  readonly keyboard?: Pick<AppearanceDecoration, 'customEmoji' | 'eligible'>;
  /**
   * Phase 2 Item 3: whether the bot this decoration is for may carry custom emoji at all —
   * its appearance test answered `SENT` — even when no slot is configured. What a button
   * icon that is NOT a slot (`bot.inline_button_icons`) is gated by. Absent is read by
   * `mayCarryCustomEmoji`: a decoration with any slot was only ever built for such a bot.
   */
  readonly eligible?: boolean;
  readonly buttonEmoji?: ButtonEmojiAppearance;
}

export const NO_DECORATION: AppearanceDecoration = { customEmoji: new Map(), eligible: false };

export function keyboardAppearance(decoration: AppearanceDecoration): AppearanceDecoration {
  return decoration.keyboard ?? decoration;
}

/**
 * Whether a decoration's bot may carry custom emoji — a raw-id button icon included. Only
 * the reader's `decorationFor` decides it (`isCustomEmojiEligible`, a recorded `SENT`);
 * `NO_DECORATION` never may.
 */
export function mayCarryCustomEmoji(decoration: AppearanceDecoration): boolean {
  return decoration.eligible ?? decoration.customEmoji.size > 0;
}

export interface DecoratedText {
  readonly text: string;
  /** Empty for an HTML body: its custom emoji are `<tg-emoji>` tags inside `text`. */
  readonly entities: readonly CustomEmojiEntity[];
  /** How many markers became a CUSTOM emoji (an entity, or a tag). */
  readonly decorated: number;
}

const MARKER = new RegExp(APPEARANCE_MARKER_EXPRESSION_SOURCE, 'g');

export function decorateAppearance(
  rendered: string,
  format: TemplateFormat,
  decoration: AppearanceDecoration,
): DecoratedText {
  let text = '';
  let decorated = 0;
  const entities: CustomEmojiEntity[] = [];
  let last = 0;
  for (const match of rendered.matchAll(MARKER)) {
    const slot = match[1] as string;
    text += rendered.slice(last, match.index);
    last = match.index + match[0].length;
    if (!isAppearanceSlot(slot)) {
      /*
       * A custom emoji an administrator typed into a text (a product description captured from
       * Telegram): `{icon:<id>:<fallback>}`. Drawn as the SAME entity or tag a slot's custom
       * emoji is — for a bot that may carry custom emoji — and as the covered fallback emoji
       * for every other bot, so «ایموجی پریمیوم» off, an ineligible bot and a plain fallback
       * all read the emoji the administrator saw. Anything else is literal.
       */
      const typed = parseCustomEmojiMarkerBody(slot);
      if (typed === null) {
        // Not a slot this release knows: literal, exactly as the renderer left it.
        text += match[0];
        continue;
      }
      if (!mayCarryCustomEmoji(decoration)) {
        text += typed.fallback;
        continue;
      }
      decorated += 1;
      if (format === 'TELEGRAM_HTML') {
        text += `<tg-emoji emoji-id="${typed.id}">${typed.fallback}</tg-emoji>`;
        continue;
      }
      entities.push({
        type: 'custom_emoji',
        offset: text.length,
        length: typed.fallback.length,
        custom_emoji_id: typed.id,
      });
      text += typed.fallback;
      continue;
    }
    const fallback = APPEARANCE_SLOT_FALLBACKS[slot];
    const customEmojiId = decoration.customEmoji.get(slot);
    if (customEmojiId === undefined) {
      text += fallback;
      continue;
    }
    decorated += 1;
    if (format === 'TELEGRAM_HTML') {
      // The id is digits only (`CUSTOM_EMOJI_ID_PATTERN`) and the fallback is an emoji:
      // neither can carry a character Telegram's HTML mode would read as markup.
      text += `<tg-emoji emoji-id="${customEmojiId}">${fallback}</tg-emoji>`;
      continue;
    }
    // The offset is where the fallback STARTS in the output so far, and the length is the
    // fallback's own — `text.length` counts UTF-16 code units, and so does Telegram.
    entities.push({
      type: 'custom_emoji',
      offset: text.length,
      length: fallback.length,
      custom_emoji_id: customEmojiId,
    });
    text += fallback;
  }
  text += rendered.slice(last);
  return { text, entities, decorated };
}

/** The rendered body with every marker as its fallback emoji and nothing decorated. */
export function appearanceFallbackText(rendered: string): string {
  return decorateAppearance(rendered, 'PLAIN_TEXT', NO_DECORATION).text;
}

/**
 * The `<tg-emoji>` tags THIS renderer wrote, undone: each becomes its content again. For
 * the one retry a refused decorated HTML send is allowed — the same text Telegram was
 * given, minus the decoration, and nothing else touched.
 */
export function undoHtmlDecoration(html: string): string {
  return html.replace(/<tg-emoji emoji-id="[0-9]{1,32}">([^<]*)<\/tg-emoji>/g, '$1');
}

/**
 * The entities that lie WHOLLY inside `[start, end)` of the text they were computed on,
 * re-based on `start`. A custom emoji entity is never clipped: it must cover exactly one
 * emoji, and half of one is not that. So a part cut through an emoji (the code-point cut
 * of a very long line can land between `⚠` and its variation selector) drops the entity
 * and keeps the text, which is never wrong — only undecorated.
 */
export function entitiesWithin(
  entities: readonly CustomEmojiEntity[],
  start: number,
  end: number,
): CustomEmojiEntity[] {
  const inside: CustomEmojiEntity[] = [];
  for (const entity of entities) {
    if (entity.offset >= start && entity.offset + entity.length <= end) {
      inside.push({ ...entity, offset: entity.offset - start });
    }
  }
  return inside;
}

/**
 * The markers of a body replaced by one atomic stand-in each, so the SPLITTER can cut the
 * body without cutting a marker — and so a length measured on the masked text is never
 * less than the visible text Telegram counts (Codex, PR #121, finding 2).
 *
 * Each stand-in is one code point of the supplementary private-use plane, two UTF-16 code
 * units. `splitMessageBody` never cuts inside a surrogate pair. Longer fallbacks reserve
 * their extra visible units separately. The
 * HTML tags a decoration writes are NOT counted — Telegram's limit is "characters after
 * entities parsing" — and cannot be cut, because the part is decorated only after it is
 * cut (`restore`, then `decorateAppearance`).
 *
 * A literal private-use character already in the body is never assigned to a marker.
 */
export function maskAppearanceMarkers(rendered: string): {
  readonly masked: string;
  readonly extraUnits: number;
  /** The markers of one masked part put back, in the order they were masked. */
  readonly restore: (part: string) => string;
} {
  if (!rendered.includes('{icon:'))
    return { masked: rendered, extraUnits: 0, restore: (part) => part };
  const occupied = new Set(rendered.match(MASK) ?? []);
  const markers = new Map<string, string>();
  let next = MASK_BASE;
  let extraUnits = 0;
  const masked = rendered.replace(
    new RegExp(APPEARANCE_MARKER_EXPRESSION_SOURCE, 'g'),
    (match, name: string) => {
      const fallback = isAppearanceSlot(name)
        ? APPEARANCE_SLOT_FALLBACKS[name]
        : parseCustomEmojiMarkerBody(name)?.fallback;
      if (fallback === undefined) return match;
      let stand = String.fromCodePoint(next++);
      while (occupied.has(stand)) stand = String.fromCodePoint(next++);
      extraUnits += Math.max(0, fallback.length - stand.length);
      markers.set(stand, match);
      return stand;
    },
  );
  return {
    masked,
    extraUnits,
    restore: (part) => part.replace(MASK, (stand) => markers.get(stand) ?? stand),
  };
}

/** Plane 15 private use: U+F0000 … U+FFFFD, each a surrogate pair in UTF-16. */
const MASK_BASE = 0xf0000;
const MASK = /[\uDB80-\uDBBF][\uDC00-\uDFFF]/g;

const leadingSlots = new Map(
  APPEARANCE_SLOTS.map((slot) => [APPEARANCE_SLOT_FALLBACKS[slot], slot] as const).reverse(),
);

/** A configured glyph may replace an identical leading fallback without adding a second icon. */
export function leadingAppearance(text: string, decoration: AppearanceDecoration) {
  const end = text.indexOf(' ');
  if (end <= 0 || end === text.length - 1) return null;
  const slot = leadingSlots.get(text.slice(0, end));
  if (slot === undefined) return null;
  const id = decoration.customEmoji.get(slot);
  return id === undefined ? null : { id, slot, remaining: text.slice(end + 1) };
}

/** Decorate literal text without interpreting markers or changing the original characters. */
export function decorateLeadingIcons(
  text: string,
  decoration: AppearanceDecoration,
): DecoratedText {
  const entities: CustomEmojiEntity[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const icon = leadingAppearance(line, decoration);
    if (icon !== null) {
      entities.push({
        type: 'custom_emoji',
        custom_emoji_id: icon.id,
        offset,
        length: line.length - icon.remaining.length - 1,
      });
    }
    offset += line.length + 1;
  }
  return { text, entities, decorated: entities.length };
}
