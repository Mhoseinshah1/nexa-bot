import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BUTTON_EMOJI_APPEARANCE_SETTING_KEY,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  buttonEmojiAppearanceSchema,
  type ButtonEmojiAppearance,
  type ButtonEmojiOverride,
  type InlineButtonKey,
} from '@nexa/contracts';
import { fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Card, ErrorRef, StateSwitch, useUnsavedChanges } from '../ui/kit';
import { ButtonEmojiFields } from './button-emoji-fields';
import { messageFor } from './settings';

function useButtonEmojiAppearance(enabled = true) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled });
  const row = settings.data?.settings.find(
    ({ key }) => key === BUTTON_EMOJI_APPEARANCE_SETTING_KEY,
  );
  const value = buttonEmojiAppearanceSchema.safeParse(row?.value);
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const save = useMutation({
    mutationFn: (command: { value: ButtonEmojiAppearance; expectedVersion: number | null }) =>
      saveSetting({
        ...command,
        key: BUTTON_EMOJI_APPEARANCE_SETTING_KEY,
        idempotencyKey: submission.current(command),
      }),
    onSuccess: (result) => {
      submission.settle();
      client.setQueryData<Awaited<ReturnType<typeof fetchSettings>>>(['settings'], (before) =>
        before === undefined
          ? before
          : {
              ...before,
              settings: before.settings.map((setting) =>
                setting.key === result.setting.key ? result.setting : setting,
              ),
            },
      );
    },
    onError: (error) => submission.settleOn(error),
    onSettled: () => client.invalidateQueries({ queryKey: ['settings'] }),
  });
  return {
    settings,
    value: value.success ? value.data : DEFAULT_BUTTON_EMOJI_APPEARANCE,
    editable: row !== undefined && !row.storedValueInvalid && !save.isPending && value.success,
    storedValueInvalid: row?.storedValueInvalid === true,
    save: (
      next: ButtonEmojiAppearance,
      expectedVersion = row?.version ?? null,
      done?: () => void,
    ) =>
      save.mutate(
        { value: next, expectedVersion },
        done === undefined ? undefined : { onSuccess: done },
      ),
    version: row?.version ?? null,
    error: save.error,
    saved: save.isSuccess,
  };
}

export function AppearanceModeCard({ mayEdit }: { readonly mayEdit: boolean }) {
  const current = useButtonEmojiAppearance();
  return (
    <Card title={t('web.appearance_mode_title')} hint={t('web.appearance_mode_hint')}>
      <StateSwitch query={current.settings}>
        {current.storedValueInvalid && <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>}
        {(['text', 'keyboard'] as const).map((surface) => (
          <label key={surface} className="radio">
            <input
              type="checkbox"
              checked={current.value[surface]}
              disabled={!mayEdit || !current.editable}
              onChange={(event) =>
                current.save({ ...current.value, [surface]: event.target.checked })
              }
            />
            {t(surface === 'text' ? 'web.appearance_mode_text' : 'web.appearance_mode_keyboard')}
          </label>
        ))}
        <SaveResult error={current.error} saved={current.saved} />
      </StateSwitch>
    </Card>
  );
}

function SaveResult({ error, saved }: { readonly error: unknown; readonly saved: boolean }) {
  if (error !== null) {
    return (
      <Banner tone="danger">
        {messageFor(error)} <ErrorRef error={error} />
      </Banner>
    );
  }
  return saved ? (
    <p className="small" role="status">
      {t('web.appearance_override_saved')}
    </p>
  ) : null;
}

export function ButtonEmojiOverrideEditor({
  target,
  label,
  mayEdit,
  allowCleanup,
}: {
  readonly target: { readonly inline: InlineButtonKey } | { readonly category: string };
  readonly label: string;
  readonly mayEdit: boolean;
  readonly allowCleanup: boolean;
}) {
  const current = useButtonEmojiAppearance(false);
  const [basis, setBasis] = useState<{ version: number | null } | null>(null);
  const stale = basis !== null && basis.version !== current.version;
  useUnsavedChanges(stale);
  const override =
    'inline' in target
      ? current.value.inline[target.inline]
      : current.value.categories[target.category];
  const editable = mayEdit && current.editable && !stale;
  // Capture the version when the editor opens. A local draft must never be applied over
  // changes to the same setting fetched while the administrator is typing.
  const setOverride = (
    next: ButtonEmojiOverride | undefined,
    expectedVersion = current.version,
  ) => {
    if ('inline' in target) {
      const inline = { ...current.value.inline };
      if (next === undefined) delete inline[target.inline];
      else inline[target.inline] = next;
      current.save({ ...current.value, inline }, expectedVersion, () => setBasis(null));
    } else {
      const categories = { ...current.value.categories };
      if (next === undefined) delete categories[target.category];
      else categories[target.category] = next;
      current.save({ ...current.value, categories }, expectedVersion, () => setBasis(null));
    }
  };
  return (
    <div className="stack">
      {current.storedValueInvalid && <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>}
      {stale && (
        <Banner tone="warn">
          {t('web.changed_elsewhere')}{' '}
          <Button type="button" size="sm" onClick={() => setBasis(null)}>
            {t('web.reload_value')}
          </Button>
        </Banner>
      )}
      <div className="bc-chips">
        <Button
          type="button"
          size="sm"
          disabled={!editable || override === undefined}
          onClick={() => setOverride(undefined)}
        >
          {t('web.payment_appearance_inherit')}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!editable || override?.mode === 'HIDDEN'}
          onClick={() => setOverride({ mode: 'HIDDEN' })}
        >
          {t('web.ib_icon_none')}
        </Button>
      </div>
      <ButtonEmojiFields
        key={`${'inline' in target ? target.inline : target.category}:${String(basis === null ? current.version : basis.version)}`}
        value={override?.mode === 'CUSTOM' ? override.icon : undefined}
        label={label}
        editable={editable}
        allowCleanup={allowCleanup}
        onEdit={() => setBasis((before) => before ?? { version: current.version })}
        onChange={(icon) => setOverride(icon === undefined ? undefined : { mode: 'CUSTOM', icon })}
      />
      <SaveResult error={current.error} saved={current.saved} />
    </div>
  );
}
