import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
  customEmojiLibraryEntrySchema,
  customEmojiLibrarySchema,
  type CustomEmojiLibraryEntry,
  type SettingListResponse,
} from '@nexa/contracts';
import { fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Card, ErrorRef, Field, Ltr, StateSwitch } from '../ui/kit';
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
        {entries.length > 0 && (
          <ul>
            {entries.map(({ id: customEmojiId, fallback, name }) => (
              <li key={customEmojiId}>
                {fallback} {name} <Ltr>{customEmojiId}</Ltr>{' '}
                {mayEdit && row !== undefined && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({
                        value: entries.filter(({ id }) => id !== customEmojiId),
                        expectedVersion: row.version,
                      })
                    }
                  >
                    {t('web.emoji_library_remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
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
          </form>
        )}
      </StateSwitch>
    </Card>
  );
}
