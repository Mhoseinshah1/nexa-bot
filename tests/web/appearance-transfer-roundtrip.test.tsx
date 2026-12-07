import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APPEARANCE_BACKUP_JSON_MAX_BYTES,
  CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES,
  customEmojiMarker,
  explicitFromLegacy,
  settingListResponseSchema,
  templateViewSchema,
} from '@nexa/contracts';
import {
  exportAppearance,
  parseAppearanceBackup,
  previewAppearanceRestore,
  type AppearanceTransferSource,
} from '../../apps/web/src/pages/appearance-transfer-model';
import { builderView, draftView } from './bot-buttons-builder-fixture';
import { setting } from './harness';

const ID = '5368324170671202286';
const MARKER = customEmojiMarker(ID, '⚡');
const EMPTY: AppearanceTransferSource = {
  categoryIds: new Set<string>(),
  menu: undefined,
  settings: [],
  slots: [],
  templates: [],
};

function message(body: string, defaultBody: string) {
  return templateViewSchema.parse({
    key: 'bot.start.welcome',
    locale: 'fa',
    description: 'welcome',
    format: 'PLAIN_TEXT',
    placeholders: [],
    maxLength: 4096,
    body,
    defaultBody,
    overrideBody: body,
    source: 'TENANT',
    overrideSuppressed: false,
    version: 3,
    revision: 4,
    updatedAt: null,
    updatedByAdminId: null,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('portable appearance backup round trips', () => {
  it('refuses to serialize a default substituted for an unreadable stored setting', async () => {
    const source = {
      ...EMPTY,
      settings: settingListResponseSchema.parse({
        settings: [
          setting({
            key: 'bot.custom_emoji_library',
            value: [],
            storedValueInvalid: true,
            version: 2,
          }),
        ],
      }).settings,
    };
    await expect(exportAppearance(source)).rejects.toThrow('Unreadable stored appearance setting');
  });
  it.each([
    ['  سلام‌ شما', `${MARKER}   سلام‌ شما`],
    ['🚀 سلام‌ شما', `${MARKER} سلام‌ شما`],
    ['سلام‌ شما 🚀', `سلام‌ شما ${MARKER}`],
  ])('restores a bulk insertion or exact edge cleanup onto %s', async (plain, decorated) => {
    vi.stubGlobal('crypto', webcrypto);
    const source = message(decorated, plain);
    const exported = parseAppearanceBackup(
      JSON.stringify(await exportAppearance({ ...EMPTY, templates: [source] })),
    );
    expect(JSON.stringify(exported)).not.toContain('سلام‌ شما');
    const destination = { ...message(plain, plain), version: 5, revision: 9 };
    const approved = await previewAppearanceRestore(
      { ...EMPTY, templates: [destination] },
      exported,
    );
    expect(approved[0]?.write).toMatchObject({
      kind: 'message',
      command: { body: decorated, expectedVersion: 5, expectedRevision: 9 },
    });
    expect(
      await previewAppearanceRestore(
        {
          ...EMPTY,
          templates: [{ ...destination, body: `${plain}!` }],
        },
        exported,
      ),
    ).toEqual([{ id: source.key, issue: 'conflict' }]);
  });

  it('exports the live legacy arrangement even while an unpublished draft exists', async () => {
    const legacy = [{ button: 'help', enabled: true }] as const;
    const source: AppearanceTransferSource = {
      ...EMPTY,
      menu: builderView({ draft: draftView({ version: 2 }) }),
      settings: settingListResponseSchema.parse({
        settings: [setting({ key: 'bot.main_menu', version: 7, value: legacy })],
      }).settings,
    };
    const exported = await exportAppearance(source);
    expect(exported.main).toEqual(explicitFromLegacy(legacy));
    expect(exported.main).not.toEqual(source.menu?.draft.layout);
    expect(await previewAppearanceRestore(source, exported)).toContainEqual({
      id: 'main-menu',
      issue: 'conflict',
    });
  });

  it('keeps dense valid templates and separates backup limits from the emoji library limit', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const template = message(`${MARKER.repeat(100)}سلام`, 'سلام');
    const exported = await exportAppearance({ ...EMPTY, templates: [template] });
    expect(exported.messages[0]?.markers).toHaveLength(100);

    const body = JSON.stringify(exported);
    expect(parseAppearanceBackup(body.padEnd(CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES + 1))).toEqual(
      exported,
    );
    expect(() => parseAppearanceBackup(body.padEnd(APPEARANCE_BACKUP_JSON_MAX_BYTES + 1))).toThrow(
      RangeError,
    );
  });

  it('rejects credential-shaped library metadata instead of silently omitting the library', async () => {
    const entries = [{ id: ID, fallback: '⚡', name: `123456789:${'A'.repeat(35)}` }];
    const key = 'bot.custom_emoji_library';
    const source = {
      ...EMPTY,
      settings: settingListResponseSchema.parse({
        settings: [setting({ key, version: 1, value: entries })],
      }).settings,
    };
    await expect(exportAppearance(source)).rejects.toThrow();
    expect(() =>
      parseAppearanceBackup(
        JSON.stringify({
          format: 'nexa.appearance',
          version: 1,
          settings: { [key]: entries },
          slots: [],
          messages: [],
        }),
      ),
    ).toThrow();
  });
});
