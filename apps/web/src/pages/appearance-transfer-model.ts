import {
  APPEARANCE_BACKUP_JSON_MAX_BYTES,
  APPEARANCE_BACKUP_MAX_MESSAGE_MARKERS,
  APPEARANCE_MARKER_EXPRESSION_SOURCE,
  APPEARANCE_SLOT_FALLBACKS,
  appearancePackageSchema,
  appearancePackageSettings,
  appearancePlainText,
  buttonEmojiAppearanceSchema,
  decorativeButtonEmojiSchema,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  DEFAULT_EXPLICIT_MAIN_MENU,
  explicitFromLegacy,
  explicitMainMenusEqual,
  isAppearanceSlot,
  isCustomMenuRef,
  isTemplateKey,
  mainMenuLayoutSchema,
  normalizeExplicitMainMenu,
  parseCustomEmojiMarkerBody,
  removeDecorativeButtonEmoji,
  templateAllowsDirectCustomEmoji,
  templateDefinition,
  validateTemplateBody,
  type AppearanceMessagePatch,
  type AppearanceBaseAdjustment,
  type AppearancePackage,
  type AppearancePackageSetting,
  type AppearanceSlotView,
  type BotMenuBuilderResponse,
  type SettingListResponse,
  type TemplateViewResponse,
} from '@nexa/contracts';
import { saveAppearanceSlot, saveBotMenuDraft, saveSetting, saveTemplate } from '../api/client';

type SettingRow = SettingListResponse['settings'][number];

export type AppearanceWrite =
  | {
      kind: 'setting';
      key: AppearancePackageSetting;
      value: unknown;
      expectedVersion: number | null;
    }
  | { kind: 'slot'; command: Omit<Parameters<typeof saveAppearanceSlot>[0], 'idempotencyKey'> }
  | { kind: 'main'; command: Omit<Parameters<typeof saveBotMenuDraft>[0], 'idempotencyKey'> }
  | { kind: 'message'; command: Omit<Parameters<typeof saveTemplate>[0], 'idempotencyKey'> };
export interface AppearanceChange {
  readonly id: string;
  readonly before?: string;
  readonly after?: string;
  readonly ordinary?: string;
  readonly write?: AppearanceWrite;
  readonly issue?: 'missing' | 'conflict' | 'invalid' | 'unchanged';
}

export function writeAppearance(
  change: AppearanceWrite,
  idempotencyKey: string,
  appearanceReviewSession: string,
): Promise<unknown> {
  const preconditions = { idempotencyKey, appearanceReviewSession };
  switch (change.kind) {
    case 'setting': {
      const { kind: _, ...command } = change;
      return saveSetting({ ...command, ...preconditions });
    }
    case 'slot':
      return saveAppearanceSlot({ ...change.command, ...preconditions });
    case 'main':
      return saveBotMenuDraft({ ...change.command, ...preconditions });
    case 'message':
      return saveTemplate({ ...change.command, ...preconditions });
  }
}

function messageMarkers(body: string) {
  let base = '';
  let end = 0;
  const markers: AppearanceMessagePatch['markers'] = [];
  for (const match of body.matchAll(new RegExp(APPEARANCE_MARKER_EXPRESSION_SOURCE, 'g'))) {
    base += body.slice(end, match.index);
    markers.push({ offset: base.length, marker: match[1] ?? '' });
    end = match.index + match[0].length;
  }
  return { base: base + body.slice(end), markers };
}

async function digest(text: string): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function adjustMessageBase(base: string, adjustment: AppearanceBaseAdjustment): string {
  return adjustment.kind === 'LEADING_SEPARATOR'
    ? ` ${base}`
    : removeDecorativeButtonEmoji(base, adjustment.cleanup);
}

function isMarkerAtAdjustedEdge(
  markers: AppearanceMessagePatch['markers'],
  adjusted: string,
  adjustment: AppearanceBaseAdjustment,
): boolean {
  return adjustment.kind === 'LEADING_SEPARATOR' || adjustment.cleanup.edge === 'START'
    ? markers[0]?.offset === 0
    : markers.at(-1)?.offset === adjusted.length;
}

async function compatibleMessageBases(
  template: TemplateViewResponse,
  base: string,
  markers: AppearanceMessagePatch['markers'],
) {
  const candidates = new Map<string, AppearanceBaseAdjustment>();
  const offer = (plain: string, adjustment: AppearanceBaseAdjustment) => {
    if (
      plain !== base &&
      isMarkerAtAdjustedEdge(markers, base, adjustment) &&
      adjustMessageBase(plain, adjustment) === base
    )
      candidates.set(plain, adjustment);
  };
  // A bulk insertion prepends one ASCII separator. Reproducing it still requires the
  // target's entire untouched plain body to match the separately exported fingerprint.
  if (base.startsWith(' ')) offer(base.slice(1), { kind: 'LEADING_SEPARATOR' });
  const ordinaryDefault = appearancePlainText(template.defaultBody);
  for (const edge of ['START', 'END'] as const) {
    const marker = edge === 'START' ? markers[0] : markers.at(-1);
    if (marker === undefined) continue;
    const { marker: name } = marker;
    const fallback = isAppearanceSlot(name)
      ? APPEARANCE_SLOT_FALLBACKS[name]
      : parseCustomEmojiMarkerBody(name)?.fallback;
    const transfer = decorativeButtonEmojiSchema.safeParse(fallback);
    if (transfer.success) {
      const emoji = transfer.data;
      offer(edge === 'START' ? emoji + base : base + emoji, {
        kind: 'EDGE_EMOJI',
        cleanup: { emoji, edge },
      });
    }
    // When cleanup replaced the default's edge emoji with a different fallback, the
    // only additional acceptable target is that exact original body. Export the one
    // glyph to remove and a fingerprint, never the default text itself.
    const taken = ordinaryDefault.length - base.length;
    if (taken <= 0) continue;
    const original = decorativeButtonEmojiSchema.safeParse(
      edge === 'START' ? ordinaryDefault.slice(0, taken) : ordinaryDefault.slice(-taken),
    );
    if (original.success) {
      offer(ordinaryDefault, { kind: 'EDGE_EMOJI', cleanup: { emoji: original.data, edge } });
    }
  }
  return Promise.all(
    [...candidates].map(async ([plain, adjustment]) => ({
      baseSha256: await digest(plain),
      adjustment,
    })),
  );
}

export async function exportMessagePatch(
  template: TemplateViewResponse,
): Promise<AppearanceMessagePatch | null> {
  if (!templateAllowsDirectCustomEmoji(template.key) || template.overrideSuppressed) return null;
  const { base, markers } = messageMarkers(template.body);
  if (markers.length === 0) return null;
  if (markers.length > APPEARANCE_BACKUP_MAX_MESSAGE_MARKERS) throw new RangeError();
  const [baseSha256, compatibleBases] = await Promise.all([
    digest(base),
    compatibleMessageBases(template, base, markers),
  ]);
  return {
    key: template.key,
    baseSha256,
    markers,
    ...(compatibleBases.length === 0 ? {} : { compatibleBases }),
  };
}

function validMessageChange(template: TemplateViewResponse, body: string): AppearanceChange {
  const { key } = template;
  if (template.overrideSuppressed) return { id: key, issue: 'conflict' };
  if (
    !isTemplateKey(key) ||
    !templateAllowsDirectCustomEmoji(key) ||
    validateTemplateBody(templateDefinition(key), body).length > 0
  ) {
    return { id: key, issue: 'invalid' };
  }
  if (body === template.body) return { id: key, issue: 'unchanged' };
  return {
    id: key,
    before: template.body,
    after: body,
    ordinary: appearancePlainText(body),
    write: {
      kind: 'message',
      command: {
        key,
        body,
        expectedVersion: template.version,
        expectedRevision: template.revision,
      },
    },
  };
}

export { validMessageChange as reviewAppearanceMessage };

async function restoreMessage(
  template: TemplateViewResponse | undefined,
  patch: AppearanceMessagePatch,
): Promise<AppearanceChange> {
  if (template === undefined) return { id: patch.key, issue: 'missing' };
  let { base } = messageMarkers(template.body);
  const baseSha256 = await digest(base);
  if (baseSha256 !== patch.baseSha256) {
    const match = patch.compatibleBases?.find((candidate) => candidate.baseSha256 === baseSha256);
    if (match === undefined) return { id: patch.key, issue: 'conflict' };
    const adjusted = adjustMessageBase(base, match.adjustment);
    if (
      !isMarkerAtAdjustedEdge(patch.markers, adjusted, match.adjustment) ||
      (await digest(adjusted)) !== patch.baseSha256
    )
      return { id: patch.key, issue: 'conflict' };
    base = adjusted;
  }
  let start = 0;
  let body = '';
  for (const { offset, marker } of patch.markers) {
    if (offset > base.length || /^[\uDC00-\uDFFF]/u.test(base.slice(offset, offset + 1))) {
      return { id: patch.key, issue: 'invalid' };
    }
    body += base.slice(start, offset) + `{icon:${marker}}`;
    start = offset;
  }
  return validMessageChange(template, body + base.slice(start));
}

export interface AppearanceTransferSource {
  readonly settings: readonly SettingRow[];
  readonly slots: readonly AppearanceSlotView[];
  readonly menu: BotMenuBuilderResponse | undefined;
  readonly categoryIds: ReadonlySet<string>;
  readonly templates: readonly TemplateViewResponse[];
}

export function currentEmojiAppearance(settings: readonly SettingRow[]) {
  const value = buttonEmojiAppearanceSchema.safeParse(
    settings.find(({ key }) => key === 'bot.button_emoji_appearance')?.value,
  );
  return value.success ? value.data : DEFAULT_BUTTON_EMOJI_APPEARANCE;
}

function currentMenuForBackup(source: AppearanceTransferSource): AppearancePackage['main'] {
  const menu = source.menu;
  if (menu === undefined) return undefined;
  if (menu.source === 'EXPLICIT' && menu.published?.layout != null) return menu.published.layout;
  if (menu.draft.version === null) return menu.draft.layout;
  if (menu.settingVersion === null) return DEFAULT_EXPLICIT_MAIN_MENU;
  const row = source.settings.find(({ key }) => key === 'bot.main_menu');
  if (row === undefined || row.version !== menu.settingVersion || row.storedValueInvalid)
    throw new Error('The active main-menu layout could not be read at the requested version.');
  return explicitFromLegacy(mainMenuLayoutSchema.parse(row.value));
}

function assertAppearanceBackupSize(text: string): void {
  if (
    text.length > APPEARANCE_BACKUP_JSON_MAX_BYTES ||
    new TextEncoder().encode(text).byteLength > APPEARANCE_BACKUP_JSON_MAX_BYTES
  )
    throw new RangeError();
}

export function parseAppearanceBackup(text: string): AppearancePackage {
  assertAppearanceBackupSize(text);
  return appearancePackageSchema.parse(JSON.parse(text));
}

export async function exportAppearance(
  source: AppearanceTransferSource,
): Promise<AppearancePackage> {
  const settings = Object.fromEntries(
    source.settings.flatMap((row) => {
      if (!Object.hasOwn(appearancePackageSettings, row.key)) return [];
      if (row.storedValueInvalid) throw new Error('Unreadable stored appearance setting.');
      return [
        [row.key, appearancePackageSettings[row.key as AppearancePackageSetting].parse(row.value)],
      ];
    }),
  );
  const messages = (await Promise.all(source.templates.map(exportMessagePatch))).filter(
    (patch) => patch !== null,
  );
  const document = appearancePackageSchema.parse({
    format: 'nexa.appearance',
    version: 1,
    settings,
    slots: source.slots
      .filter(({ version }) => version !== null)
      .map(({ slot, customEmojiId, enabled }) => ({
        slot,
        customEmojiId,
        enabled,
      })),
    main: currentMenuForBackup(source),
    messages,
  });
  assertAppearanceBackupSize(JSON.stringify(document));
  return document;
}

export function reviewAppearanceSetting(
  source: AppearanceTransferSource,
  key: AppearancePackageSetting,
  value: unknown,
): AppearanceChange {
  const existing = source.settings.find((setting) => setting.key === key);
  if (existing === undefined) return { id: key, issue: 'missing' };
  if (existing.storedValueInvalid) return { id: key, issue: 'conflict' };
  const candidate = appearancePackageSettings[key].safeParse(value);
  if (!candidate.success) return { id: key, issue: 'invalid' };
  const old = JSON.stringify(existing.value);
  const next = JSON.stringify(candidate.data);
  if (old === next) return { id: key, issue: 'unchanged' };
  return {
    id: key,
    before: old,
    after: next,
    write: {
      kind: 'setting',
      key,
      value: candidate.data,
      expectedVersion: existing.version,
    },
  };
}

export function reviewAppearanceMain(
  source: AppearanceTransferSource,
  layout: NonNullable<AppearancePackage['main']>,
): AppearanceChange {
  const id = 'main-menu';
  const menu = source.menu;
  if (menu === undefined) return { id, issue: 'missing' };
  if (
    menu.draft.storedValueInvalid ||
    menu.draft.legacyChangedSinceDraft ||
    (menu.draft.version !== null && menu.draft.differsFromPublished)
  ) {
    return { id, issue: 'conflict' };
  }
  const available = new Set(
    menu.customButtons.filter(({ archivedAt }) => archivedAt === null).map(({ ref }) => ref),
  );
  if (layout.rows.flat().some((ref) => isCustomMenuRef(ref) && !available.has(ref)))
    return { id, issue: 'missing' };
  const next = normalizeExplicitMainMenu(layout);
  if (explicitMainMenusEqual(menu.draft.layout, next)) return { id, issue: 'unchanged' };
  return {
    id,
    before: JSON.stringify(menu.draft.layout),
    after: JSON.stringify(next),
    write: {
      kind: 'main',
      command: {
        layout: next,
        expectedDraftVersion: menu.draft.version,
        legacyBaselineVersion: menu.draft.legacyBaselineVersion,
      },
    },
  };
}

export async function previewAppearanceRestore(
  source: AppearanceTransferSource,
  document: AppearancePackage,
): Promise<AppearanceChange[]> {
  const changes = Object.entries(document.settings).map(([name, value]): AppearanceChange => {
    const key = name as AppearancePackageSetting;
    const categories =
      key === 'bot.button_emoji_appearance'
        ? Object.keys(buttonEmojiAppearanceSchema.parse(value).categories)
        : key === 'bot.category_icons' || key === 'bot.category_colors'
          ? Object.keys(value ?? {})
          : [];
    if (categories.some((id) => !source.categoryIds.has(id))) return { id: key, issue: 'missing' };
    return reviewAppearanceSetting(source, key, value);
  });
  for (const slot of document.slots) {
    const current = source.slots.find((item) => item.slot === slot.slot);
    const id = `slot:${slot.slot}`;
    if (current === undefined) changes.push({ id, issue: 'missing' });
    else if (current.customEmojiId === slot.customEmojiId && current.enabled === slot.enabled) {
      changes.push({ id, issue: 'unchanged' });
    } else {
      changes.push({
        id,
        before: current.customEmojiId ?? current.fallback,
        after: slot.customEmojiId ?? current.fallback,
        write: { kind: 'slot', command: { ...slot, expectedVersion: current.version } },
      });
    }
  }
  if (document.main !== undefined) changes.push(reviewAppearanceMain(source, document.main));
  const templates = new Map(source.templates.map((template) => [template.key, template]));
  changes.push(
    ...(await Promise.all(
      document.messages.map((patch) => restoreMessage(templates.get(patch.key), patch)),
    )),
  );
  return changes;
}
