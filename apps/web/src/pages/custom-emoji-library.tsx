import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
  CUSTOM_EMOJI_LIBRARY_LIMIT,
  CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES,
  APPEARANCE_PREVIEW_BATCH,
  customEmojiLibraryEntrySchema,
  customEmojiLibrarySchema,
  customEmojiLibraryPackageSchema,
  parsePastedButtonEmoji,
  parsePastedEmojiLibrary,
  type CustomEmojiLibraryEntry,
  type SettingListResponse,
} from '@nexa/contracts';
import { fetchEmojiPreviews, fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { FilePicker } from '../ui/file-picker';
import { Banner, Button, Card, Disclosure, ErrorRef, Field, Ltr, StateSwitch } from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { messageFor } from './settings';
import { EmojiLibraryUsage } from './emoji-library-usage';

const EMPTY_ENTRY: CustomEmojiLibraryEntry = { id: '', name: '', fallback: '' };

export function downloadAppearanceJson(name: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function libraryRow(settings: SettingListResponse | undefined) {
  return settings?.settings.find(({ key }) => key === CUSTOM_EMOJI_LIBRARY_SETTING_KEY);
}

// All pickers on a page share the query snapshot. Release the parsed copy with that
// snapshot, including on tenant change, rather than revalidating 500 rows per keystroke.
const parsedLibraries = new WeakMap<object, readonly CustomEmojiLibraryEntry[]>();
export function emojiLibraryEntries(settings: SettingListResponse | undefined) {
  const value = libraryRow(settings)?.value;
  if (!Array.isArray(value)) return [];
  const cached = parsedLibraries.get(value);
  if (cached !== undefined) return cached;
  const parsed = customEmojiLibrarySchema.safeParse(value);
  const entries = parsed.success ? parsed.data : [];
  parsedLibraries.set(value, entries);
  return entries;
}

export function EmojiLibraryOptions({
  id,
  entries,
}: {
  readonly id: string;
  readonly entries: readonly CustomEmojiLibraryEntry[];
}) {
  return (
    <datalist id={id}>
      {entries.map((entry) => (
        <option key={entry.id} value={entry.id} label={`${entry.fallback} ${entry.name}`} />
      ))}
    </datalist>
  );
}

export function EmojiLibraryPicker({
  entries,
  onSelect,
  onOpen,
}: {
  readonly entries: readonly CustomEmojiLibraryEntry[];
  readonly onSelect: (entry: CustomEmojiLibraryEntry) => void;
  readonly onOpen?: () => void;
}) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const preview = useMutation({ mutationFn: fetchEmojiPreviews });
  if (entries.length === 0 && onOpen === undefined) return null;
  const query = search.trim().toLocaleLowerCase('fa');
  const matches = open
    ? entries
        .filter(({ id, name, fallback, category, tags }) =>
          `${name} ${fallback} ${id} ${category ?? ''} ${tags?.join(' ') ?? ''}`
            .toLocaleLowerCase('fa')
            .includes(query),
        )
        .slice(0, 12)
    : [];
  return (
    <Disclosure
      summary={t('web.emoji_library_title')}
      size="sm"
      onToggle={(expanded) => {
        setOpen(expanded);
        if (expanded) onOpen?.();
      }}
    >
      <input
        type="search"
        dir="rtl"
        aria-label={t('web.emoji_library_search')}
        placeholder={t('web.emoji_library_search')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      {matches.length > 0 && (
        <Button
          type="button"
          size="sm"
          disabled={preview.isPending}
          onClick={() =>
            preview.mutate(matches.slice(0, APPEARANCE_PREVIEW_BATCH).map(({ id }) => id))
          }
        >
          {t('web.emoji_library_load_images')}
        </Button>
      )}
      <div className="bc-chips">
        {matches.map((entry) => {
          const thumbnail = preview.data?.previews.find(({ id }) => id === entry.id);
          return (
            <Button type="button" size="sm" key={entry.id} onClick={() => onSelect(entry)}>
              {thumbnail === undefined ? (
                entry.fallback
              ) : (
                <img
                  width={20}
                  height={20}
                  alt={entry.fallback}
                  src={`data:${thumbnail.mimeType};base64,${thumbnail.contentBase64}`}
                />
              )}{' '}
              {entry.name}
            </Button>
          );
        })}
        {matches.length === 0 && (
          <span className="muted small">{t('web.emoji_library_empty')}</span>
        )}
      </div>
    </Disclosure>
  );
}

export function CustomEmojiLibrary({
  mayEdit,
  mayViewTemplates = false,
  mayViewBroadcasts = false,
  mayViewCategories = false,
}: {
  readonly mayEdit: boolean;
  readonly mayViewTemplates?: boolean;
  readonly mayViewBroadcasts?: boolean;
  readonly mayViewCategories?: boolean;
}) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const row = libraryRow(settings.data);
  const entries = emojiLibraryEntries(settings.data);
  const [draft, setDraft] = useState(EMPTY_ENTRY);
  const [basis, setBasis] = useState<number | null>(null);
  const [batch, setBatch] = useState('');
  const [review, setReview] = useState<{
    value: CustomEmojiLibraryEntry[];
    expectedVersion: number | null;
    duplicates: number;
  } | null>(null);
  const [badBatch, setBadBatch] = useState(false);
  const [exportBlocked, setExportBlocked] = useState(false);
  const setEntry = (next: CustomEmojiLibraryEntry) => {
    if (!Object.values(draft).some(Boolean)) setBasis(row?.version ?? null);
    setDraft(next);
  };
  const entry = customEmojiLibraryEntrySchema.safeParse({
    id: draft.id.trim(),
    name: draft.name,
    fallback: draft.fallback,
    ...(draft.category?.trim() ? { category: draft.category } : {}),
    ...(draft.tags?.some((tag) => tag.trim() !== '')
      ? { tags: draft.tags.filter((tag) => tag.trim() !== '') }
      : {}),
  });
  const canSaveEntry =
    entry.success &&
    !row?.storedValueInvalid &&
    (entries.length < CUSTOM_EMOJI_LIBRARY_LIMIT || entries.some(({ id }) => id === entry.data.id));
  const client = useQueryClient();
  const submission = useSubmissionKey();
  useUnsavedChanges(
    mayEdit && (Object.values(draft).some(Boolean) || batch !== '' || review !== null),
  );

  const save = useMutation({
    mutationFn: (command: { value: CustomEmojiLibraryEntry[]; expectedVersion: number | null }) =>
      saveSetting({
        ...command,
        key: CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
        idempotencyKey: submission.current(command),
      }),
    onSuccess: async (_result, command) => {
      submission.settle();
      await Promise.all([
        client.invalidateQueries({ queryKey: ['settings'] }),
        client.invalidateQueries({ queryKey: ['appearance'] }),
      ]);
      if (command.value.some(({ id }) => id === draft.id.trim())) setDraft(EMPTY_ENTRY);
    },
    onError: (error) => submission.settleOn(error),
  });
  const reviewBatch = (text: string) => {
    setReview(null);
    setBadBatch(false);
    let imported: CustomEmojiLibraryEntry[] | null = null;
    if (new Blob([text]).size <= CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES) {
      try {
        const parsed = customEmojiLibraryPackageSchema.safeParse(JSON.parse(text));
        if (parsed.success) imported = parsed.data.entries;
      } catch {
        imported = parsePastedEmojiLibrary(text);
      }
    }
    if (imported === null || row === undefined || row.storedValueInvalid) {
      setBadBatch(true);
      return;
    }
    const existing = new Set(entries.map(({ id }) => id));
    const fresh = imported.filter(({ id }) => !existing.has(id));
    if (entries.length + fresh.length > CUSTOM_EMOJI_LIBRARY_LIMIT) {
      setBadBatch(true);
      return;
    }
    setReview({
      value: fresh,
      expectedVersion: row.version,
      duplicates: imported.length - fresh.length,
    });
  };

  return (
    <Card title={t('web.emoji_library_title')} hint={t('web.emoji_library_hint')}>
      <StateSwitch query={settings}>
        <EmojiLibraryOptions id="appearance-custom-emoji-library" entries={entries} />
        {row?.storedValueInvalid && <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>}
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)} <ErrorRef error={save.error} />
          </Banner>
        )}
        {mayEdit ? (
          <EmojiLibraryPicker entries={entries} onSelect={setEntry} />
        ) : entries.length > 0 ? (
          <ul>
            {entries.map(({ id: customEmojiId, fallback, name }) => (
              <li key={customEmojiId}>
                {fallback} {name} <Ltr>{customEmojiId}</Ltr>
              </li>
            ))}
          </ul>
        ) : null}
        {mayEdit && row !== undefined && (
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSaveEntry && entry.success && !save.isPending) {
                save.mutate({
                  value: [...entries.filter(({ id }) => id !== entry.data.id), entry.data],
                  expectedVersion: basis,
                });
              }
            }}
          >
            <Field label={t('web.emoji_library_name')} htmlFor="emoji-library-name">
              <input
                id="emoji-library-name"
                maxLength={64}
                value={draft.name}
                disabled={save.isPending}
                onChange={(event) => setEntry({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label={t('web.bc_custom_emoji_id')} htmlFor="emoji-library-id">
              <input
                id="emoji-library-id"
                dir="ltr"
                inputMode="numeric"
                maxLength={96}
                value={draft.id}
                disabled={save.isPending}
                onChange={(event) => {
                  const pasted = parsePastedButtonEmoji(event.target.value);
                  setEntry(
                    pasted === null
                      ? { ...draft, id: event.target.value }
                      : { ...draft, ...pasted },
                  );
                }}
              />
            </Field>
            <Field label={t('web.bc_emoji_fallback')} htmlFor="emoji-library-fallback">
              <input
                id="emoji-library-fallback"
                maxLength={4}
                value={draft.fallback}
                disabled={save.isPending}
                onChange={(event) => setEntry({ ...draft, fallback: event.target.value })}
              />
            </Field>
            <Field label={t('web.appearance_emoji_category')} htmlFor="emoji-library-category">
              <input
                id="emoji-library-category"
                maxLength={32}
                value={draft.category ?? ''}
                onChange={(event) => setEntry({ ...draft, category: event.target.value })}
              />
            </Field>
            <Field label={t('web.appearance_emoji_tags')} htmlFor="emoji-library-tags">
              <input
                id="emoji-library-tags"
                maxLength={199}
                value={draft.tags?.join('\u060c') ?? ''}
                onChange={(event) =>
                  setEntry({ ...draft, tags: event.target.value.split(/[\u060c,]/u) })
                }
              />
            </Field>
            <Button type="submit" disabled={!canSaveEntry || save.isPending}>
              {t('web.emoji_library_save')}
            </Button>
            {entries.some(({ id }) => id === draft.id.trim()) && (
              <Button
                type="button"
                variant="ghost"
                disabled={row.storedValueInvalid || save.isPending}
                onClick={() =>
                  save.mutate(
                    {
                      value: entries.filter(({ id }) => id !== draft.id.trim()),
                      expectedVersion: basis,
                    },
                    { onSuccess: () => setDraft(EMPTY_ENTRY) },
                  )
                }
              >
                {t('web.emoji_library_remove')}
              </Button>
            )}
            {entries.some(({ id }) => id === draft.id.trim()) && (
              <span className="muted small">{t('web.appearance_emoji_remove_note')}</span>
            )}
          </form>
        )}
        {row !== undefined && (
          <Button
            type="button"
            size="sm"
            disabled={row.storedValueInvalid}
            onClick={() => {
              const pack = customEmojiLibraryPackageSchema.safeParse({
                format: 'nexa.emoji-library',
                version: 1,
                entries,
              });
              setExportBlocked(!pack.success);
              if (pack.success) downloadAppearanceJson('nexa-emoji-library.json', pack.data);
            }}
          >
            {t('web.sk_export_json')}
          </Button>
        )}
        {exportBlocked && <Banner tone="warn">{t('web.emoji_library_export_private')}</Banner>}
        {draft.id !== '' && (
          <EmojiLibraryUsage
            key={draft.id}
            mayViewBroadcasts={mayViewBroadcasts}
            mayViewCategories={mayViewCategories}
            id={draft.id}
            settings={settings.data}
            mayViewTemplates={mayViewTemplates}
          />
        )}
        {mayEdit && row !== undefined && (
          <Disclosure size="sm" summary={t('web.appearance_emoji_batch')}>
            <textarea
              dir="ltr"
              aria-label={t('web.appearance_emoji_batch')}
              placeholder={t('web.appearance_emoji_batch_paste')}
              maxLength={CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES}
              value={batch}
              onChange={(event) => {
                setBatch(event.target.value);
                setReview(null);
              }}
            />
            <FilePicker
              accept=".json,application/json"
              label={t('web.sk_import_json')}
              disabled={save.isPending}
              onFiles={([file]) => {
                if (file === undefined) return;
                setReview(null);
                if (file.size > CUSTOM_EMOJI_LIBRARY_JSON_MAX_BYTES) setBadBatch(true);
                else
                  void file.text().then(
                    (text) => {
                      setBatch(text);
                      reviewBatch(text);
                    },
                    () => setBadBatch(true),
                  );
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={batch.trim() === '' || save.isPending}
              onClick={() => reviewBatch(batch)}
            >
              {t('web.appearance_emoji_import_preview')}
            </Button>
            {badBatch && <Banner tone="warn">{t('web.appearance_emoji_import_error')}</Banner>}
            {review !== null && (
              <>
                <p className="small">
                  {t('web.appearance_emoji_import_preview')} · {review.value.length} ·{' '}
                  {t('web.appearance_skipped')}: {review.duplicates}
                </p>
                <ul>
                  {review.value.map(({ id: emojiId, fallback, name }) => (
                    <li key={emojiId}>
                      {fallback} {name} <Ltr>{emojiId}</Ltr>
                    </li>
                  ))}
                </ul>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    review.value.length === 0 ||
                    save.isPending ||
                    review.expectedVersion !== row.version
                  }
                  onClick={() =>
                    save.mutate(
                      {
                        value: [...entries, ...review.value],
                        expectedVersion: review.expectedVersion,
                      },
                      {
                        onSuccess: () => {
                          setReview(null);
                          setBatch('');
                        },
                      },
                    )
                  }
                >
                  {t('web.emoji_library_save')}
                </Button>
              </>
            )}
          </Disclosure>
        )}
      </StateSwitch>
    </Card>
  );
}
