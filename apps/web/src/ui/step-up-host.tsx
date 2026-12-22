import { useEffect, useRef, useState } from 'react';
import { IDENTITY_ERROR_CODES, type StepUp } from '@nexa/contracts';
import { t } from '../i18n/web.fa';
import { mountStepUpPrompt } from '../step-up';
import { Banner, Button, Field, Input, Modal, SecretInput } from './kit';

interface Asking {
  readonly refused: string | null;
  readonly answer: (value: StepUp | null) => void;
}

/** Six digits is the authenticator's code; anything else is one of the backup codes. */
export function stepUpOf(password: string, code: string): StepUp {
  const typed = code.replace(/\s+/gu, '');
  if (typed === '') return { password };
  return /^[0-9]{6}$/u.test(typed) ? { password, code: typed } : { password, backupCode: typed };
}

/**
 * W16: the dialog behind `withStepUp`. One question at a time; closing it answers "no", and
 * the command that asked is reported as not done.
 */
export function StepUpHost() {
  const [asking, setAsking] = useState<Asking | null>(null);
  const waiting = useRef<Asking | null>(null);
  useEffect(() => {
    const unmount = mountStepUpPrompt(
      (refused) =>
        new Promise((resolve) => {
          waiting.current?.answer(null);
          const next = { refused, answer: resolve };
          waiting.current = next;
          setAsking(next);
        }),
    );
    return () => {
      unmount();
      waiting.current?.answer(null);
      waiting.current = null;
    };
  }, []);
  if (asking === null) return null;
  const finish = (value: StepUp | null) => {
    waiting.current = null;
    setAsking(null);
    asking.answer(value);
  };
  return <StepUpDialog refused={asking.refused} onAnswer={finish} />;
}

function StepUpDialog({
  refused,
  onAnswer,
}: {
  refused: string | null;
  onAnswer: (value: StepUp | null) => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <Modal open onClose={() => onAnswer(null)} title={t('web.admin_step_up_title')}>
      <form
        className="stack"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          // A portal's events bubble through React, and the page below may be a form too.
          event.stopPropagation();
          if (password !== '') onAnswer(stepUpOf(password, code));
        }}
      >
        <p>{t('web.step_up_dialog_hint')}</p>
        {refused !== null && (
          <Banner tone="danger">
            {t(
              refused === IDENTITY_ERROR_CODES.AUTH_STEP_UP_FACTOR_REQUIRED
                ? 'web.step_up_factor_required'
                : 'web.step_up_failed',
            )}
          </Banner>
        )}
        <Field label={t('web.admin_step_up_password')} htmlFor="step-up-password">
          <SecretInput
            id="step-up-password"
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </Field>
        <Field
          label={t('web.admin_step_up_code')}
          hint={t('web.step_up_dialog_code_hint')}
          htmlFor="step-up-code"
        >
          <Input
            id="step-up-code"
            dir="ltr"
            autoComplete="one-time-code"
            maxLength={64}
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
        </Field>
        <div className="btn-group">
          <button type="submit" className="btn primary" disabled={password === ''}>
            {t('web.step_up_dialog_confirm')}
          </button>
          <Button onClick={() => onAnswer(null)}>{t('web.account_cancel')}</Button>
        </div>
      </form>
    </Modal>
  );
}
