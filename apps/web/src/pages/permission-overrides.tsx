import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  criticalPermissionChanges,
  IDENTITY_ERROR_CODES,
  PERMISSIONS,
  type EffectivePermissionsResponse,
  type PermissionOverrideEffect,
} from '@nexa/contracts';
import { ApiError, removePermissionOverride, setPermissionOverride } from '../api/client';
import { t } from '../i18n/web.fa';
import { PERMISSION_LABELS } from '../rbac-labels';
import { useSubmissionKey } from '../submission-key';
import { DateField } from '../ui/date-field';
import { Banner, Button, Field, Input, Modal, Select, useToast } from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { fromLocalInput } from './incidents';

/** One administrator, as this editor needs to name them. */
export interface OverrideTarget {
  readonly id: string;
  readonly username: string;
}

/**
 * W16: adding or removing one administrator's exception to their roles.
 *
 * The server decides everything: who may, that nobody confers what they do not hold, that an
 * owner takes no exception, and when an expired one stops. This form collects the reason and
 * the typed confirmation it will be asked for. `messageOf` is the roles page's own wording.
 */
export function OverrideDialog({
  target,
  removing,
  onClose,
  messageOf,
}: {
  target: OverrideTarget;
  /** The permission whose exception is being removed, or null to add one. */
  removing: string | null;
  onClose: () => void;
  messageOf: (error: unknown) => string;
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [permissionKey, setPermissionKey] = useState(removing ?? '');
  const [effect, setEffect] = useState<PermissionOverrideEffect>('DENY');
  const [reason, setReason] = useState('');
  const [expiry, setExpiry] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [confirmationRequiredFor, setConfirmationRequiredFor] = useState<string | null>(null);
  const critical =
    confirmationRequiredFor === permissionKey ||
    criticalPermissionChanges([], [permissionKey]).length > 0;

  const save = useMutation({
    mutationFn: (): Promise<EffectivePermissionsResponse> => {
      const common = {
        adminId: target.id,
        permissionKey,
        reason: reason.trim(),
        ...(critical ? { confirmation: confirmation.trim() } : {}),
      };
      if (removing !== null) {
        return removePermissionOverride({ ...common, idempotencyKey: submission.current(common) });
      }
      const body = { ...common, effect, expiresAt: fromLocalInput(expiry) };
      return setPermissionOverride({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: (answer) => {
      submission.settle();
      queries.setQueryData(['effective-permissions', target.id], answer);
      notify({
        tone: 'ok',
        message: t(removing === null ? 'web.rbac_override_saved' : 'web.rbac_override_removed'),
      });
      onClose();
    },
    onError: (error) => {
      submission.settleOn(error);
      if (
        error instanceof ApiError &&
        error.code === IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED
      ) {
        setConfirmationRequiredFor(permissionKey);
      }
    },
  });

  const ready =
    permissionKey !== '' &&
    reason.trim() !== '' &&
    (!critical || confirmation.trim() === target.username);
  return (
    <Modal
      open
      onClose={onClose}
      title={t(removing === null ? 'web.rbac_override_add' : 'web.rbac_override_remove_title')}
    >
      <div className="stack">
        <p className="muted small">{t('web.rbac_override_hint')}</p>
        <Field label={t('web.rbac_override_permission')} htmlFor="override-permission">
          <Select
            id="override-permission"
            value={permissionKey}
            disabled={removing !== null || save.isPending}
            onChange={(event) => setPermissionKey(event.target.value)}
          >
            <option value="">{t('web.rbac_override_choose')}</option>
            {PERMISSIONS.map(({ key }) => (
              <option key={key} value={key}>
                {t(PERMISSION_LABELS[key])} ({key})
              </option>
            ))}
          </Select>
        </Field>
        {removing === null && (
          <>
            <Field label={t('web.rbac_override_effect')} htmlFor="override-effect">
              <Select
                id="override-effect"
                value={effect}
                onChange={(event) => setEffect(event.target.value as PermissionOverrideEffect)}
              >
                <option value="DENY">{t('web.rbac_override_deny')}</option>
                <option value="GRANT">{t('web.rbac_override_grant')}</option>
              </Select>
            </Field>
            <Field label={t('web.rbac_override_expiry_field')} htmlFor="override-expiry">
              <DateField id="override-expiry" mode="datetime" value={expiry} onChange={setExpiry} />
            </Field>
          </>
        )}
        <Field label={t('web.admin_reason_label')} htmlFor="override-reason">
          <Input
            id="override-reason"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {critical && (
          <Field
            label={t('web.rbac_override_confirm_field').replace('{username}', target.username)}
            htmlFor="override-confirmation"
          >
            <Input
              id="override-confirmation"
              dir="ltr"
              autoComplete="off"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </Field>
        )}
        {save.isError && (
          <Banner tone="danger">
            {messageOf(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )}
        <div className="btn-group">
          <button
            type="button"
            className="btn primary"
            disabled={!ready || save.isPending}
            onClick={() => save.mutate()}
          >
            {t(removing === null ? 'web.rbac_override_save' : 'web.rbac_override_remove')}
          </button>
          <Button onClick={onClose}>{t('web.account_cancel')}</Button>
        </div>
      </div>
    </Modal>
  );
}
