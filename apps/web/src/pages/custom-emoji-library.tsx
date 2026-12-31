import { formatNumber } from '../format';
import { foldText } from '../ui/search-text';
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
import {
  Banner,
  Button,
  Card,
  Drawer,
  useToast,
  Disclosure,
  ErrorRef,
  Field,
  Ltr,
  StateSwitch,
} from '../ui/kit';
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

/** Drawn at once; the search narrows a longer library, and the count beside it is the whole. */
const LIBRARY_SHOWN = 60;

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
  const [query, search] = useState('');
  const [target, setTarget] = useState<CustomEmojiLibraryEntry | null>(null);
  const [question, ask] = useState<'' | 'discard' | 'remove'>('');
  const notify = useToast();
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
    mayEdit &&
      ((target !== null && JSON.stringify(target) !== JSON.stringify(draft)) ||
        batch !== '' ||
        review !== null),
  );

  const save = useMutation({
    mutationFn: (command: { value: CustomEmojiLibraryEntry[]; expectedVersion: number | null }) =>
      saveSetting({
        ...command,
        key: CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
        idempotencyKey: submission.current(command),
      }),
    onSuccess: async (_result) => {
      submission.settle();
      await Promise.all([
        client.invalidateQueries({ queryKey: ['settings'] }),
        client.invalidateQueries({ queryKey: ['appearance'] }),
      ]);
      setDraft(EMPTY_ENTRY);
      setTarget(null);
      ask('');
      search('');
      notify({ tone: 'ok', message: t('web.emoji_library_saved') });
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

  // Asked for only when pressed, for the entries on screen: each is a read from Telegram.
  const thumbnails = useMutation({ mutationFn: fetchEmojiPreviews });
  const thumbnailOf = (one: CustomEmojiLibraryEntry) => {
    const image = thumbnails.data?.previews.find(({ id }) => id === one.id);
    return image === undefined ? (
      one.fallback
    ) : (
      <img
        width={20}
        height={20}
        alt={one.fallback}
        src={`data:${image.mimeType};base64,${image.contentBase64}`}
      />
    );
  };
  /** Telegram's own number for the emoji, which the operator copied from it: no record's id. */
  const emojiNumber = draft.id;
  const dirty = target !== null && JSON.stringify(target) !== JSON.stringify(draft);
  const duplicate = target?.id === '' && entries.some((e) => e.id === draft.id.trim());
  const form = row && (
    <form
      className="ba-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSaveEntry && entry.success && !save.isPending && !duplicate) {
          save.mutate({
            value: target?.id
              ? entries.map((e) => (e.id === target.id ? entry.data : e))
              : [...entries.filter(({ id }) => id !== entry.data.id), entry.data],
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
          readOnly={!!target?.id}
          dir="ltr"
          inputMode="numeric"
          maxLength={96}
          value={draft.id}
          disabled={save.isPending}
          onChange={(event) => {
            const pasted = parsePastedButtonEmoji(event.target.value);
            setEntry(
              pasted === null ? { ...draft, id: event.target.value } : { ...draft, ...pasted },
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
          onChange={(event) => setEntry({ ...draft, tags: event.target.value.split(/[\u060c,]/u) })}
        />
      </Field>
      {duplicate && <span className="warn small">{t('web.emoji_library_duplicate')}</span>}
      {!entry.success && draft.id && draft.name && draft.fallback && (
        <span className="warn small">{t('web.emoji_library_check_fields')}</span>
      )}
      <Button
        type="submit"
        variant={'primary'}
        disabled={!canSaveEntry || save.isPending || duplicate || !dirty || !!question}
      >
        {t('web.emoji_library_save')}
      </Button>
    </form>
  );
  const usage = (
    <>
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
    </>
  );
  const start = (x: CustomEmojiLibraryEntry) => {
    setBasis(row?.version ?? null);
    setDraft(x);
    setTarget(x);
    ask('');
    save.reset();
  };
  const finish = () => {
    setDraft(EMPTY_ENTRY);
    setTarget(null);
    ask('');
    save.reset();
  };
  const close = () => {
    if (save.isPending) return;
    if (dirty) ask('discard');
    else finish();
  };
  const visible = entries.filter((e) =>
    foldText([e.name, e.category, e.id, e.fallback, ...(e.tags || [])].join(' ')).includes(
      foldText(query),
    ),
  );
  return (
    <Card
      className="ba-library"
      title={t('web.emoji_library_title')}
      actions={
        mayEdit && row ? (
          <Button type="button" size="sm" icon="plus" onClick={() => start(EMPTY_ENTRY)}>
            {t('web.word_add')}
          </Button>
        ) : undefined
      }
    >
      <StateSwitch query={settings}>
        <EmojiLibraryOptions id="appearance-custom-emoji-library" entries={entries} />
        {row?.storedValueInvalid && <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>}
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)} <ErrorRef error={save.error} />
          </Banner>
        )}
        <div className="ba-library-grid">
          <div className="ba-find">
            <input
              value={query}
              type="search"
              dir="rtl"
              placeholder={t('web.emoji_library_search_hint')}
              aria-label={t('web.emoji_library_search')}
              className="input sm"
              onChange={(e) => search(e.target.value)}
            />
            <small>
              {formatNumber(visible.length)} {t('web.word_items')}
            </small>
          </div>
          {visible.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={thumbnails.isPending}
              onClick={() =>
                thumbnails.mutate(visible.slice(0, APPEARANCE_PREVIEW_BATCH).map(({ id }) => id))
              }
            >
              {t('web.emoji_library_load_images')}
            </Button>
          )}
          {visible.length > LIBRARY_SHOWN && (
            <p className="muted small">
              {t('web.emoji_library_first').replace('{n}', formatNumber(LIBRARY_SHOWN))}
            </p>
          )}
          {visible.length ? (
            <div className="ba-library-list">
              {visible.slice(0, LIBRARY_SHOWN).map((e) => (
                <button
                  type="button"
                  key={e.id}
                  title={e.name + ' · ' + e.id}
                  aria-label={e.name}
                  onClick={() => start(e)}
                >
                  <b>{thumbnailOf(e)}</b>
                  <span>{e.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted small">
              {query ? t('web.emoji_library_none') : t('web.emoji_library_has_none')}
            </p>
          )}
          <Drawer
            open={target !== null}
            title={
              target?.id
                ? mayEdit
                  ? t('web.emoji_library_edit')
                  : t('web.emoji_library_details')
                : t('web.emoji_library_add')
            }
            onClose={close}
            foot={
              question ? (
                <div className="ba-confirm">
                  <strong>
                    {question === 'discard'
                      ? t('web.discard_draft_question')
                      : t('web.emoji_library_remove_question')}
                  </strong>
                  <button type="button" className="btn sm" onClick={() => ask('')}>
                    {t('web.word_cancel')}
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={save.isPending}
                    onClick={() => {
                      if (question === 'discard') finish();
                      else
                        save.mutate({
                          value: entries.filter((e) => e.id !== target?.id),
                          expectedVersion: basis,
                        });
                    }}
                  >
                    {question === 'discard'
                      ? t('web.emoji_library_close_unsaved')
                      : t('web.emoji_library_remove')}
                  </button>
                </div>
              ) : (
                <div className="ba-confirm">
                  <button type="button" className="btn sm ghost" onClick={close}>
                    {t('web.close')}
                  </button>
                  {mayEdit && !!target?.id && (
                    <button
                      type="button"
                      className="btn sm danger"
                      disabled={save.isPending || row?.storedValueInvalid}
                      onClick={() => ask('remove')}
                    >
                      {t('web.emoji_library_remove')}
                    </button>
                  )}
                </div>
              )
            }
          >
            <div className="ba-editor">
              <div className="ba-emoji-head">
                <b>{draft.fallback || '✦'}</b>
                <div>
                  <strong>{draft.name || t('web.emoji_library_new')}</strong>
                  <small>
                    {draft.category || t('web.emoji_library_no_group')}{' '}
                    {emojiNumber && <bdi dir="ltr">{emojiNumber}</bdi>}
                  </small>
                </div>
              </div>
              {mayEdit && form}
              {save.isError && (
                <Banner tone="danger">
                  {messageFor(save.error)} <ErrorRef error={save.error} />
                </Banner>
              )}
              {usage}
            </div>
          </Drawer>
        </div>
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
                  {t('web.appearance_emoji_import_preview')} · {formatNumber(review.value.length)} ·{' '}
                  {t('web.appearance_skipped')}: {formatNumber(review.duplicates)}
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
