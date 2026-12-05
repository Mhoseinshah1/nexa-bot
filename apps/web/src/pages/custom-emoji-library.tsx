import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
  APPEARANCE_PREVIEW_BATCH,
  customEmojiLibraryEntrySchema,
  customEmojiLibrarySchema,
  type CustomEmojiLibraryEntry,
  type SettingListResponse,
} from '@nexa/contracts';
import { fetchEmojiPreviews, fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Card, Disclosure, ErrorRef, Field, Ltr, StateSwitch } from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { messageFor } from './settings';

const EMPTY_ENTRY = { id: '', name: '', fallback: '' };

function libraryRow(settings: SettingListResponse | undefined) {
  return settings?.settings.find(({ key }) => key === CUSTOM_EMOJI_LIBRARY_SETTING_KEY);
}

export function emojiLibraryEntries(settings: SettingListResponse | undefined) {
  const parsed = customEmojiLibrarySchema.safeParse(libraryRow(settings)?.value);
  return parsed.success ? parsed.data : [];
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
  const preview = useMutation({ mutationFn: fetchEmojiPreviews });
  if (entries.length === 0 && onOpen === undefined) return null;
  const query = search.trim().toLocaleLowerCase('fa');
  const matches = entries.filter(({ id, name, fallback }) =>
    `${name} ${fallback} ${id}`.toLocaleLowerCase('fa').includes(query),
  );
  return (
    <Disclosure
      summary={t('web.emoji_library_title')}
      size="sm"
      onToggle={(open) => {
        if (open) onOpen?.();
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
        {matches.slice(0, 12).map((entry) => {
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

export function CustomEmojiLibrary({ mayEdit }: { readonly mayEdit: boolean }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const row = libraryRow(settings.data);
  const entries = emojiLibraryEntries(settings.data);
  const [draft, setDraft] = useState(EMPTY_ENTRY);
  const entry = customEmojiLibraryEntrySchema.safeParse({ ...draft, id: draft.id.trim() });
  const proposed = entry.success
    ? customEmojiLibrarySchema.safeParse([
        ...entries.filter(({ id }) => id !== entry.data.id),
        entry.data,
      ])
    : null;
  const client = useQueryClient();
  const submission = useSubmissionKey();
  useUnsavedChanges(mayEdit && Object.values(draft).some(Boolean));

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

  return (
    <Card title={t('web.emoji_library_title')} hint={t('web.emoji_library_hint')}>
      <StateSwitch query={settings}>
        <EmojiLibraryOptions id="appearance-custom-emoji-library" entries={entries} />
        {save.isError && (
          <Banner tone="danger">
            {messageFor(save.error)} <ErrorRef error={save.error} />
          </Banner>
        )}
        {mayEdit ? (
          <EmojiLibraryPicker entries={entries} onSelect={setDraft} />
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
              if (proposed?.success && !save.isPending) {
                save.mutate({ value: proposed.data, expectedVersion: row.version });
              }
            }}
          >
            <Field label={t('web.emoji_library_name')} htmlFor="emoji-library-name">
              <input
                id="emoji-library-name"
                maxLength={64}
                value={draft.name}
                disabled={save.isPending}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label={t('web.bc_custom_emoji_id')} htmlFor="emoji-library-id">
              <input
                id="emoji-library-id"
                dir="ltr"
                inputMode="numeric"
                maxLength={32}
                value={draft.id}
                disabled={save.isPending}
                onChange={(event) => setDraft({ ...draft, id: event.target.value })}
              />
            </Field>
            <Field label={t('web.bc_emoji_fallback')} htmlFor="emoji-library-fallback">
              <input
                id="emoji-library-fallback"
                maxLength={4}
                value={draft.fallback}
                disabled={save.isPending}
                onChange={(event) => setDraft({ ...draft, fallback: event.target.value })}
              />
            </Field>
            <Button type="submit" disabled={!proposed?.success || save.isPending}>
              {t('web.emoji_library_save')}
            </Button>
            {entries.some(({ id }) => id === draft.id.trim()) && (
              <Button
                type="button"
                variant="ghost"
                disabled={save.isPending}
                onClick={() =>
                  save.mutate(
                    {
                      value: entries.filter(({ id }) => id !== draft.id.trim()),
                      expectedVersion: row.version,
                    },
                    { onSuccess: () => setDraft(EMPTY_ENTRY) },
                  )
                }
              >
                {t('web.emoji_library_remove')}
              </Button>
            )}
          </form>
        )}
      </StateSwitch>
    </Card>
  );
}
