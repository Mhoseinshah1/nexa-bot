import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDENTITY_ERROR_CODES, type EffectivePermissionsResponse } from '@nexa/contracts';
import { setPermissionOverride } from '../../apps/web/src/api/client';
import { OverrideDialog } from '../../apps/web/src/pages/permission-overrides';
import { StepUpHost, stepUpOf } from '../../apps/web/src/ui/step-up-host';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage } from './harness';

const ANSWER: EffectivePermissionsResponse = {
  adminId: 'a1',
  active: true,
  roles: [],
  rolePermissions: [],
  overrides: [],
  effective: [],
};

/** Answers each POST in turn and keeps the bodies. */
function server(...answers: readonly (string | null)[]) {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      const code = answers[bodies.length] ?? null;
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const body =
        code === null
          ? ANSWER
          : { error: { kind: 'VALIDATION', code, message: 'x', correlationId: 'c' } };
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: code === null ? 200 : 400 }),
      );
    }),
  );
  return bodies;
}

const command = {
  adminId: 'a1',
  permissionKey: 'orders.view',
  effect: 'DENY' as const,
  reason: 'x',
  expiresAt: null,
  idempotencyKey: 'key-12345',
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(new RegExp(label, 'u')), { target: { value } });
const confirm = () => fireEvent.click(screen.getByText(t('web.step_up_dialog_confirm')));

describe('W16: the step-up prompt', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks once, then sends the same command with the answer; a wrong password asks again', async () => {
    const bodies = server(
      IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED,
      IDENTITY_ERROR_CODES.AUTH_STEP_UP_FAILED,
    );
    renderPage(<StepUpHost />);
    const result = setPermissionOverride(command);
    await screen.findByText(t('web.step_up_dialog_hint'));
    type(t('web.admin_step_up_password'), 'first');
    confirm();
    await screen.findByText(t('web.step_up_failed'));
    type(t('web.admin_step_up_password'), 'second');
    type(t('web.admin_step_up_code'), '123 456');
    confirm();
    await expect(result).resolves.toEqual(ANSWER);
    expect(bodies.map(({ stepUp }) => stepUp)).toEqual([
      undefined,
      { password: 'first' },
      { password: 'second', code: '123456' },
    ]);
    expect(new Set(bodies.map(({ idempotencyKey }) => idempotencyKey))).toEqual(
      new Set(['key-12345']),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closed without an answer, reports the command as not done', async () => {
    const bodies = server(IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED);
    renderPage(<StepUpHost />);
    const result = setPermissionOverride(command);
    const refused = expect(result).rejects.toMatchObject({
      code: IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED,
    });
    await screen.findByRole('dialog');
    act(() => fireEvent.click(screen.getByText(t('web.account_cancel'))));
    await refused;
    expect(bodies).toHaveLength(1);
  });

  it('reads six digits as the code and anything else as a backup code', () => {
    expect(stepUpOf('p', '')).toEqual({ password: 'p' });
    expect(stepUpOf('p', '123456')).toEqual({ password: 'p', code: '123456' });
    expect(stepUpOf('p', 'ABCD-EFGH')).toEqual({ password: 'p', backupCode: 'ABCD-EFGH' });
  });
});

describe('W16: the override editor', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('collects confirmation when the server detects an affected critical permission', async () => {
    const bodies = server(IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED);
    const onClose = vi.fn();
    renderPage(
      <OverrideDialog
        target={{ id: 'a1', username: 'helper' }}
        removing="gift_cards.view"
        onClose={onClose}
        messageOf={String}
      />,
    );
    const remove = screen.getByText(t('web.rbac_override_remove'));
    type(t('web.admin_reason_label'), 'دلیل');
    fireEvent.click(remove);
    const confirmation = await screen.findByLabelText(
      t('web.rbac_override_confirm_field').replace('{username}', 'helper'),
    );
    expect(remove).toBeDisabled();
    fireEvent.change(confirmation, { target: { value: 'helper' } });
    fireEvent.click(remove);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies.map(({ confirmation }) => confirmation)).toEqual([undefined, 'helper']);
  });

  it('needs a reason, and the username typed for a critical permission', async () => {
    const bodies = server();
    const onClose = vi.fn();
    renderPage(
      <OverrideDialog
        target={{ id: 'a1', username: 'helper' }}
        removing={null}
        onClose={onClose}
        messageOf={String}
      />,
    );
    const save = screen.getByText(t('web.rbac_override_save'));
    type(t('web.rbac_override_permission'), 'users.wallet.debit');
    type(t('web.admin_reason_label'), 'دلیل');
    expect(save).toBeDisabled();
    fireEvent.change(document.getElementById('override-confirmation')!, {
      target: { value: 'helper' },
    });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({
      permissionKey: 'users.wallet.debit',
      effect: 'DENY',
      reason: 'دلیل',
      expiresAt: null,
      confirmation: 'helper',
    });
  });
});
