import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  buttonEmojiLabel,
  directButtonIconSchema,
  parsePastedButtonEmoji,
  type DirectButtonIcon,
} from '@nexa/contracts';
import { fetchSettings } from '../api/client';
import { t } from '../i18n/web.fa';
import { Button, Disclosure, Field } from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { EmojiLibraryPicker, emojiLibraryEntries } from './custom-emoji-library';

export function ButtonEmojiFields({
  value,
  label,
  editable,
  allowCleanup,
  onEdit,
  onChange,
}: {
  readonly value: DirectButtonIcon | undefined;
  readonly label: string;
  readonly editable: boolean;
  readonly allowCleanup: boolean;
  readonly onEdit?: () => void;
  readonly onChange: (value: DirectButtonIcon | undefined) => void;
}) {
  const base = useId();
  const [id, setId] = useState(value?.id ?? '');
  const [fallback, setFallback] = useState(value?.fallback ?? '');
  const [emoji, setEmoji] = useState(value?.cleanup?.emoji ?? '');
  const [edge, setEdge] = useState(value?.cleanup?.edge ?? 'START');
  const [showLibrary, setShowLibrary] = useState(false);
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    enabled: showLibrary,
  });
  const parsed = directButtonIconSchema.safeParse({
    id: id.trim(),
    fallback: fallback.trim(),
    ...(allowCleanup && emoji !== '' ? { cleanup: { emoji, edge } } : {}),
  });
  const dirty =
    id !== (value?.id ?? '') ||
    fallback !== (value?.fallback ?? '') ||
    emoji !== (value?.cleanup?.emoji ?? '') ||
    (emoji !== '' && edge !== (value?.cleanup?.edge ?? 'START'));
  useUnsavedChanges(editable && dirty);
  return (
    <Disclosure size="sm" summary={t('web.appearance_direct_button_icon')}>
      <fieldset className="bb-fieldset" disabled={!editable}>
        <Field label={t('web.bc_custom_emoji_id')} htmlFor={`${base}-id`}>
          <input
            id={`${base}-id`}
            dir="ltr"
            maxLength={96}
            value={id}
            onChange={(event) => {
              onEdit?.();
              const pasted = parsePastedButtonEmoji(event.target.value);
              setId(pasted?.id ?? event.target.value);
              if (pasted !== null) setFallback(pasted.fallback);
            }}
          />
        </Field>
        <Field label={t('web.bc_emoji_fallback')} htmlFor={`${base}-fallback`}>
          <input
            id={`${base}-fallback`}
            value={fallback}
            maxLength={24}
            onChange={(event) => {
              onEdit?.();
              setFallback(event.target.value);
            }}
          />
        </Field>
        <EmojiLibraryPicker
          entries={emojiLibraryEntries(settings.data)}
          onOpen={() => setShowLibrary(true)}
          onSelect={(entry) => {
            onEdit?.();
            setId(entry.id);
            setFallback(entry.fallback);
          }}
        />
        {allowCleanup && (
          <Field label={t('web.appearance_cleanup_emoji')} htmlFor={`${base}-cleanup`}>
            <input
              id={`${base}-cleanup`}
              value={emoji}
              maxLength={24}
              onChange={(event) => {
                onEdit?.();
                setEmoji(event.target.value);
              }}
            />
            <select
              aria-label={t('web.appearance_cleanup_emoji')}
              value={edge}
              onChange={(event) => {
                onEdit?.();
                setEdge(event.target.value === 'END' ? 'END' : 'START');
              }}
            >
              <option value="START">{t('web.appearance_cleanup_start')}</option>
              <option value="END">{t('web.appearance_cleanup_end')}</option>
            </select>
          </Field>
        )}
        {parsed.success ? (
          <dl className="kv">
            <dt>{t('web.appearance_premium_preview')}</dt>
            <dd>
              {parsed.data.fallback} {buttonEmojiLabel(label, parsed.data, true)}
            </dd>
            <dt>{t('web.appearance_ordinary_preview')}</dt>
            <dd>{buttonEmojiLabel(label, parsed.data, false)}</dd>
          </dl>
        ) : (
          dirty && (
            <p className="muted small" role="status">
              {t('web.appearance_emoji_invalid')}
            </p>
          )
        )}
        <div className="bc-chips">
          <Button
            type="button"
            size="sm"
            disabled={!dirty || !parsed.success}
            onClick={() => {
              if (parsed.success) onChange(parsed.data);
            }}
          >
            {t('web.appearance_direct_apply')}
          </Button>
          {value !== undefined && (
            <Button type="button" size="sm" variant="ghost" onClick={() => onChange(undefined)}>
              {t('web.appearance_direct_inherit')}
            </Button>
          )}
        </div>
      </fieldset>
    </Disclosure>
  );
}
