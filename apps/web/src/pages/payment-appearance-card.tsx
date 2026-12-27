import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_EMOJI_ID_PATTERN,
  INLINE_BUTTON_STYLES,
  inlineButtonIconOf,
  inlineButtonIconsSchema,
  inlineButtonStyleOf,
  inlineButtonStylesSchema,
  paymentMethodAppearancesSchema,
  parsePastedButtonEmoji,
  type InlineButtonStyle,
  type PaymentMethodAppearances,
  type PaymentMethodIdentity,
} from '@nexa/contracts';
import { fetchSettings, saveSetting } from '../api/client';
import { errorText } from '../error-text';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Card, ErrorRef, Field, Input, Select, StateSwitch } from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { asciiDigits } from './bot-buttons/inline-buttons';
import {
  EmojiLibraryOptions,
  EmojiLibraryPicker,
  emojiLibraryEntries,
} from './custom-emoji-library';
import { currentEmojiAppearance } from './appearance-transfer-model';

const settingKey = 'bot.payment_method_appearance';
const styleNames = {
  default: 'web.bb_style_default',
  primary: 'web.bb_style_primary',
  success: 'web.bb_style_success',
  danger: 'web.bb_style_danger',
} as const;

type Draft = {
  buttonStyle: InlineButtonStyle | '';
  iconMode: 'inherit' | 'none' | 'custom';
  icon: string;
  version: number | null;
};

export function PaymentAppearanceCard({
  method,
  name,
  mayEdit,
}: {
  method: PaymentMethodIdentity;
  name: string;
  mayEdit: boolean;
}) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const emojiLibrary = emojiLibraryEntries(settings.data);
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const rows = settings.data?.settings ?? [];
  const row = rows.find(({ key }) => key === settingKey);
  const parsed = paymentMethodAppearancesSchema.safeParse(row?.value ?? {});
  const stored = parsed.success ? parsed.data : {};
  const methodValue = stored[method];
  const configuredIcon = methodValue?.customEmojiId;
  const baseline: Draft = {
    buttonStyle: methodValue?.buttonStyle ?? '',
    iconMode:
      configuredIcon === undefined ? 'inherit' : configuredIcon === null ? 'none' : 'custom',
    icon: configuredIcon ?? '',
    version: row?.version ?? null,
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = draft ?? baseline;
  const stale = draft !== null && draft.version !== baseline.version;
  const dirty =
    draft !== null &&
    (stale ||
      row?.storedValueInvalid === true ||
      draft.buttonStyle !== baseline.buttonStyle ||
      draft.iconMode !== baseline.iconMode ||
      draft.icon !== baseline.icon);
  const iconValid = current.iconMode !== 'custom' || CUSTOM_EMOJI_ID_PATTERN.test(current.icon);
  const edit = (patch: Partial<Draft>) =>
    setDraft((before) => ({ ...(before ?? baseline), ...patch }));
  useUnsavedChanges(dirty);

  const save = useMutation({
    mutationFn: (command: {
      key: string;
      value: PaymentMethodAppearances;
      expectedVersion: number | null;
    }) => saveSetting({ ...command, idempotencyKey: submission.current(command) }),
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
      setDraft(null);
    },
    onError: (error) => submission.settleOn(error),
    onSettled: () => client.invalidateQueries({ queryKey: ['settings'] }),
  });

  const sharedKey = method === 'WALLET' ? 'payment.wallet' : 'payment.route';
  const sharedStyles = inlineButtonStylesSchema.safeParse(
    rows.find(({ key }) => key === 'bot.inline_buttons')?.value,
  );
  const sharedIcons = inlineButtonIconsSchema.safeParse(
    rows.find(({ key }) => key === 'bot.inline_button_icons')?.value,
  );
  const sharedOverride = currentEmojiAppearance(rows).inline[sharedKey];
  const previewStyle =
    current.buttonStyle ||
    inlineButtonStyleOf(sharedKey, sharedStyles.success ? sharedStyles.data : {});
  const previewIcon =
    current.iconMode === 'inherit'
      ? sharedOverride === undefined
        ? inlineButtonIconOf(sharedKey, sharedIcons.success ? sharedIcons.data : {}) !== null
        : sharedOverride.mode === 'CUSTOM'
      : current.iconMode === 'custom' && iconValid;
  const editable = mayEdit && row !== undefined && !save.isPending;

  return (
    <Card className="pm-appearance" title={t('web.payment_appearance_title')}>
      <StateSwitch query={settings} denied={false}>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editable || !dirty || stale || !iconValid) return;
            const value = { ...stored };
            const override = {
              ...(current.buttonStyle === '' ? {} : { buttonStyle: current.buttonStyle }),
              ...(current.iconMode === 'inherit'
                ? {}
                : { customEmojiId: current.iconMode === 'none' ? null : current.icon }),
            };
            if (Object.keys(override).length === 0) delete value[method];
            else value[method] = override;
            save.mutate({ key: settingKey, value, expectedVersion: current.version });
          }}
        >
          <div className="bx-prev">
            <span className="pm-preview-label">{t('web.payment_appearance_preview_label')}</span>
            <span className={`menu-preview-key ib-preview bx-bigkey bb-style-${previewStyle}`}>
              {previewIcon && (
                <span
                  className="bb-icon-mark"
                  title={t('web.ib_icon_mark_title')}
                  aria-hidden="true"
                >
                  ✦
                </span>
              )}
              {name}
            </span>
          </div>
          <Field label={t('web.ib_style')} htmlFor="payment-appearance-style">
            <Select
              id="payment-appearance-style"
              value={current.buttonStyle}
              disabled={!editable}
              onChange={(event) => {
                const value = INLINE_BUTTON_STYLES.find((style) => style === event.target.value);
                edit({ buttonStyle: value ?? '' });
              }}
            >
              <option value="">{t('web.payment_appearance_inherit')}</option>
              {INLINE_BUTTON_STYLES.map((style) => (
                <option key={style} value={style}>
                  {t(styleNames[style])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('web.ib_icon')} htmlFor="payment-appearance-icon-mode">
            <Select
              id="payment-appearance-icon-mode"
              value={current.iconMode}
              disabled={!editable}
              onChange={(event) => {
                const value = event.target.value;
                if (value === 'inherit' || value === 'none' || value === 'custom')
                  edit({ iconMode: value });
              }}
            >
              <option value="inherit">{t('web.payment_appearance_inherit')}</option>
              <option value="none">{t('web.ib_icon_none')}</option>
              <option value="custom">{t('web.payment_appearance_custom_icon')}</option>
            </Select>
          </Field>
          {current.iconMode === 'custom' && (
            <Field
              label={t('web.payment_appearance_custom_icon')}
              htmlFor="payment-appearance-icon"
              {...(iconValid ? {} : { error: t('web.ib_icon_invalid') })}
            >
              <Input
                id="payment-appearance-icon"
                dir="ltr"
                inputMode="numeric"
                list={emojiLibrary.length > 0 ? `payment-emoji-library-${method}` : undefined}
                value={current.icon}
                disabled={!editable}
                onChange={(event) =>
                  edit({
                    icon:
                      parsePastedButtonEmoji(event.target.value)?.id ??
                      asciiDigits(event.target.value).trim(),
                  })
                }
              />
              <EmojiLibraryOptions id={`payment-emoji-library-${method}`} entries={emojiLibrary} />
              <EmojiLibraryPicker
                entries={emojiLibrary}
                onSelect={(entry) => edit({ icon: entry.id })}
              />
            </Field>
          )}
          {row?.storedValueInvalid === true && (
            <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>
          )}
          {stale && (
            <Banner tone="warn">
              {t('web.changed_elsewhere')}{' '}
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setDraft(null);
                  save.reset();
                }}
              >
                {t('web.reload_value')}
              </button>
            </Banner>
          )}
          {save.isError && (
            <Banner tone="danger">
              {errorText(save.error)} <ErrorRef error={save.error} />
            </Banner>
          )}
          {save.isSuccess && !dirty && <p role="status">{t('web.saved')}</p>}
          {mayEdit && (
            <div className="form-actions">
              <button
                type="submit"
                className="btn primary"
                disabled={!editable || !dirty || stale || !iconValid}
              >
                {t('web.save')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!editable || stale}
                onClick={() => edit({ buttonStyle: '', iconMode: 'inherit', icon: '' })}
              >
                {t('web.payment_appearance_reset')}
              </button>
            </div>
          )}
        </form>
      </StateSwitch>
    </Card>
  );
}
