import {
  APPEARANCE_MARKER_EXPRESSION_SOURCE,
  appearancePackageSchema,
  appearancePackageSettings,
  appearancePlainText,
  buttonEmojiAppearanceSchema,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  explicitMainMenusEqual,
  isCustomMenuRef,
  isTemplateKey,
  normalizeExplicitMainMenu,
  templateAllowsDirectCustomEmoji,
  templateDefinition,
  validateTemplateBody,
  type AppearanceMessagePatch,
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

export function writeAppearance(change: AppearanceWrite, idempotencyKey: string): Promise<unknown> {
  switch (change.kind) {
    case 'setting': {
      const { kind: _, ...command } = change;
      return saveSetting({ ...command, idempotencyKey });
    }
    case 'slot':
      return saveAppearanceSlot({ ...change.command, idempotencyKey });
    case 'main':
      return saveBotMenuDraft({ ...change.command, idempotencyKey });
    case 'message':
      return saveTemplate({ ...change.command, idempotencyKey });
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

export async function exportMessagePatch(
  template: TemplateViewResponse,
): Promise<AppearanceMessagePatch | null> {
  if (!templateAllowsDirectCustomEmoji(template.key) || template.overrideSuppressed) return null;
  const { base, markers } = messageMarkers(template.body);
  if (markers.length === 0 || markers.length > 64) return null;
  return { key: template.key, baseSha256: await digest(base), markers };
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
  const { base } = messageMarkers(template.body);
  if ((await digest(base)) !== patch.baseSha256) return { id: patch.key, issue: 'conflict' };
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

export async function exportAppearance(
  source: AppearanceTransferSource,
): Promise<AppearancePackage> {
  const settings = Object.fromEntries(
    source.settings.flatMap((row) => {
      if (!Object.hasOwn(appearancePackageSettings, row.key) || row.storedValueInvalid) return [];
      const parsed = appearancePackageSettings[row.key as AppearancePackageSetting].safeParse(
        row.value,
      );
      return parsed.success ? [[row.key, parsed.data]] : [];
    }),
  );
  const messages = (await Promise.all(source.templates.map(exportMessagePatch))).filter(
    (patch) => patch !== null,
  );
  const main =
    source.menu?.published?.layout ??
    (source.menu?.draft.version === null ? source.menu.draft.layout : undefined);
  return appearancePackageSchema.parse({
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
    main,
    messages,
  });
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
