import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH,
  BACKUP_ARCHIVE_PASSWORD_MIN_LENGTH,
  type BackupStatusResponse,
} from '@nexa/contracts';
import { ApiError, setBackupArchivePassword } from '../api/client';
import { useSubmissionKey } from '../submission-key';
import { t } from '../i18n/web.fa';
import { Badge, Banner, SecretInput } from '../ui/kit';
import { formatTimestamp } from '../format';
import { Icon } from '../ui/icons';
import { errorText } from '../error-text';
import { ErrorRef } from '../ui/technical-details';
import { StepUpCodeField } from './step-up-code-field';

/**
 * «رمز فایل بکاپ» — Round 4 PR-E, E4.
 *
 * The owner sets the password every backup archive is sealed with from the next run on: a
 * 7-Zip archive (AES-256, encrypted headers) that opens in 7-Zip on Windows with this
 * password alone. Typed twice, behind the account password (and the two-step code when it
 * is on), and NEVER shown again — the card says only whether one is set and since when.
 *
 * Every secret field is cleared whatever the answer: a password in a form field outlives
 * the reason it was typed for.
 */
export function BackupPasswordCard({
  status,
  mayEdit,
}: {
  status: BackupStatusResponse;
  mayEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [code, setCode] = useState('');
  const [done, setDone] = useState(false);
  const submissionKey = useSubmissionKey();

  const setter = useMutation({
    mutationFn: (input: {
      password: string;
      confirmation: string;
      accountPassword: string;
      code: string;
    }) =>
      setBackupArchivePassword({
        // The fingerprint names the command, never the secret it carries.
        idempotencyKey: submissionKey.current({ action: 'backup-archive-password' }),
        password: input.password,
        confirmation: input.confirmation,
        accountPassword: input.accountPassword,
        ...(input.code.trim() === '' ? {} : { code: input.code.replace(/\s+/g, '') }),
      }),
    onSuccess: () => {
      submissionKey.settle();
      setDone(true);
      void queryClient.invalidateQueries({ queryKey: ['backup-status'] });
    },
    onError: (error) => {
      if (error instanceof ApiError) submissionKey.settle();
    },
    onSettled: () => {
      setPassword('');
      setAgain('');
      setAccountPassword('');
      setCode('');
    },
  });

  const { configured, setAt } = status.archivePassword;
  const length = [...password].length;
  const short = password !== '' && length < BACKUP_ARCHIVE_PASSWORD_MIN_LENGTH;
  const mismatch = again !== '' && again !== password;
  const ready =
    accountPassword !== '' &&
    length >= BACKUP_ARCHIVE_PASSWORD_MIN_LENGTH &&
    length <= BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH &&
    again === password;

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    setDone(false);
    setter.mutate({ password, confirmation: again, accountPassword, code });
  };

  return (
    <div className="bk-password">
      <div className="bk-pass-summary">
        <Badge tone={configured ? 'ok' : 'neutral'}>
          {configured ? t('web.backup_password_set') : t('web.backup_password_unset')}
        </Badge>
        {setAt !== null && (
          <span>
            {t('web.backup_password_set_at')} <bdi dir="ltr">{formatTimestamp(setAt)}</bdi>
          </span>
        )}
        <span>
          {configured ? t('web.backup_password_hint_set') : t('web.backup_password_hint_unset')}
        </span>
      </div>

      {!mayEdit ? (
        <Banner tone="neutral">{t('web.backup_password_owner_only')}</Banner>
      ) : (
        <form onSubmit={onSubmit} autoComplete="off">
          <div className="bk-pass-grid">
            <section className="bk-control">
              <h3>
                <Icon name="lock" size={16} />
                {t('web.backup_password_section_file')}
              </h3>
              <label className="field">
                <span className="field-label">{t('web.backup_password_new')}</span>
                <SecretInput
                  maxLength={BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH}
                  value={password}
                  onChange={(event) => setPassword(event.currentTarget.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">{t('web.backup_password_again')}</span>
                <SecretInput
                  maxLength={BACKUP_ARCHIVE_PASSWORD_MAX_LENGTH}
                  value={again}
                  onChange={(event) => setAgain(event.currentTarget.value)}
                />
              </label>
              <p className="muted small">{t('web.backup_password_change_note')}</p>
              {short && <Banner tone="warn">{t('web.backup_password_short')}</Banner>}
              {mismatch && <Banner tone="warn">{t('web.backup_password_mismatch')}</Banner>}
            </section>
            <section className="bk-control">
              <h3>
                <Icon name="shield" size={16} />
                {t('web.backup_password_section_owner')}
              </h3>
              <label className="field">
                <span className="field-label">{t('web.step_up_account_password')}</span>
                <SecretInput
                  value={accountPassword}
                  onChange={(event) => setAccountPassword(event.currentTarget.value)}
                />
              </label>
              <StepUpCodeField value={code} onChange={setCode} />
            </section>
          </div>
          <div className="bk-pass-footer">
            <Banner tone="warn">{t('web.backup_password_warning')}</Banner>
            <button type="submit" className="btn primary" disabled={!ready || setter.isPending}>
              <Icon name="key" />
              {setter.isPending ? t('web.backup_password_saving') : t('web.backup_password_save')}
            </button>
          </div>
          {done && <Banner tone="ok">{t('web.backup_password_saved')}</Banner>}
          {setter.error !== null && (
            <Banner tone="danger">
              {setter.error instanceof ApiError &&
              setter.error.code === 'backup.archive_password_reauthentication_failed'
                ? t('web.backup_password_reauth_failed')
                : errorText(setter.error)}
              <ErrorRef error={setter.error} />
            </Banner>
          )}
        </form>
      )}
    </div>
  );
}
