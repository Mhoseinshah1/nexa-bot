import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, completeSecondFactor, signIn } from './api/client';
import { THEME_MODES } from './appearance/controls';
import { changeAppearance, useAppearance } from './appearance/store';
import { formatNumber } from './format';
import { t, type WebKey } from './i18n/web.fa';
import { forgetRememberedQueries } from './router';
import {
  currentSignInWait,
  secondsLeft,
  signInWaitKey,
  startSignInWait,
  type SignInWait,
} from './sign-in-wait';
import { Icon } from './ui/icons';
import { latinDigits } from './ui/jalali';

/** Why the sign-in screen is showing, when somebody was signed in here a moment ago. */
export type SessionEnd = 'expired' | 'elsewhere' | null;

type Step = 'password' | 'code' | 'backup' | 'recover' | 'wait' | 'expired';

const TITLES: Readonly<Record<Step, WebKey>> = {
  password: 'web.si_title',
  code: 'web.second_factor_title',
  backup: 'web.second_factor_backup_label',
  recover: 'web.si_recover_title',
  wait: 'web.si_wait_title',
  expired: 'web.si_expired_title',
};

const RESET_COMMAND = 'botctl admin reset-password USERNAME';

/**
 * The sign-in screen: password, then a second factor when the account has one.
 *
 * What the operator types lives in this component's memory alone — never in storage, a URL or a
 * log. The server keeps the policy (how many attempts, how long the wait); this screen shows it.
 * An empty or malformed field is refused HERE and sends nothing, so it costs no attempt.
 */
export function SignIn({ ended = null, onIntent }: { ended?: SessionEnd; onIntent?: () => void }) {
  const client = useQueryClient();
  const [wait, setWait] = useState<SignInWait | null>(() => currentSignInWait());
  const [step, setStep] = useState<Step>(
    wait !== null ? 'wait' : ended === 'expired' ? 'expired' : 'password',
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [code, setCode] = useState('');
  const [problems, setProblems] = useState<{ username?: string; password?: string; code?: string }>(
    {},
  );
  const [message, setMessage] = useState<string | null>(null);
  const usernameField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const current = useRef(step);
  current.current = step;

  const go = (next: Step, say: string | null = null) => {
    moved.current = true;
    setStep(next);
    setMessage(say);
    setProblems({});
    setCode('');
    setShown(false);
  };
  // A new step says its name; a code step goes straight to its one field.
  useEffect(() => {
    if (!moved.current) return;
    (step === 'code' || step === 'backup' ? codeField : title).current?.focus({
      preventScroll: true,
    });
  }, [step]);

  // The same wait, begun in another tab.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== signInWaitKey(window.location.host) || event.newValue === null) return;
      // The wait may be another account's: it never takes a code step away from this one.
      if (current.current !== 'password' && current.current !== 'wait') return;
      const running = currentSignInWait();
      if (running === null) return;
      setWait(running);
      setPassword('');
      go('wait');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  /** The server refused for coming too often: true when it did, and the wait is on screen. */
  const refusedForNow = (error: unknown): boolean => {
    if (!(error instanceof ApiError) || error.code !== 'auth.rate_limited') return false;
    setPassword('');
    setWait(startSignInWait(error.details?.['retryAfterSeconds']));
    go('wait');
    return true;
  };

  const enter = async () => {
    /*
     * Everything the PREVIOUS session cached is dropped before this one reads
     * anything.
     *
     * The console is a single-page app and a session can end without anyone
     * signing out: the cookie expires, the shell falls back to this screen, and
     * someone else signs in — on the shared operations machine that the sign-out
     * path below exists for. Every query key in this app is tenant-independent,
     * so without this the first frame of `/users` renders the previous tenant's
     * customer names, usernames and Telegram ids, and `staleTime` plus "keep the
     * previous data through a failed refetch" can hold them there.
     *
     * Dropped HERE rather than by adding a tenant to ~40 query keys: the keys are
     * correct as cache identities and the thing that changed is WHO is asking, so
     * the boundary is the session change. `removeQueries` and not `clear`, so the
     * session query this invalidate is about survives to be re-read.
     */
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
    // The breadcrumbs' remembered list filters belong to the session that typed them.
    forgetRememberedQueries();
    await client.invalidateQueries({ queryKey: ['session'] });
  };

  const attempt = useMutation({
    // NEVER retried, whatever the global default is. Sign-in carries no
    // idempotency key and creates a session on every success, so an automatic
    // second attempt spends two of the throttle's allowance for one rejected
    // password, and a success whose response was lost leaves a live session
    // whose token the browser never received.
    retry: false,
    mutationFn: (typed: { username: string; password: string }) =>
      signIn(typed.username, typed.password),
    onSuccess: async (outcome) => {
      setPassword('');
      // Phase D2: the challenge itself is an httpOnly cookie this page cannot read; all the
      // page holds is that a code is owed.
      if ('secondFactorRequired' in outcome) go('code');
      else await enter();
    },
    onError: (error: unknown) => {
      if (refusedForNow(error)) return;
      setMessage(messageFor(error));
      passwordField.current?.focus();
      passwordField.current?.select();
    },
  });

  const second = useMutation({
    // Never retried either: every attempt is a counted guess.
    retry: false,
    mutationFn: (proof: { code: string } | { backupCode: string }) => completeSecondFactor(proof),
    onSuccess: async () => {
      setCode('');
      await enter();
    },
    onError: (error: unknown) => {
      if (refusedForNow(error)) return;
      setCode('');
      // A spent or expired challenge cannot be retried: back to the password.
      if (error instanceof ApiError && error.code === 'auth.challenge_invalid') {
        go('password', t('web.second_factor_expired'));
        return;
      }
      setMessage(secondFactorMessage(error));
      codeField.current?.focus();
    },
  });
  const busy = attempt.isPending || second.isPending;

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // Read from the fields: a password manager may fill them without a React change event.
    const typed = {
      username: usernameField.current?.value ?? username,
      password: passwordField.current?.value ?? password,
    };
    const missing = {
      ...(typed.username.trim() === '' ? { username: t('web.si_username_missing') } : {}),
      ...(typed.password === '' ? { password: t('web.si_password_missing') } : {}),
    };
    setMessage(null);
    setProblems(missing);
    if ('username' in missing) usernameField.current?.focus();
    else if ('password' in missing) passwordField.current?.focus();
    else attempt.mutate(typed);
  };

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const typed = latinDigits(codeField.current?.value ?? code).trim();
    const digits = typed.replace(/\s+/gu, '');
    const problem =
      step === 'code'
        ? digits === ''
          ? t('web.si_code_missing')
          : /^\d{6}$/u.test(digits)
            ? undefined
            : t('web.si_code_shape')
        : typed === ''
          ? t('web.si_backup_missing')
          : typed.length < 8
            ? t('web.si_backup_shape')
            : undefined;
    setMessage(null);
    if (problem !== undefined) {
      setProblems({ code: problem });
      codeField.current?.focus();
      return;
    }
    setProblems({});
    second.mutate(step === 'code' ? { code: digits } : { backupCode: typed });
  };

  const alert =
    message === null ? null : (
      <p className="si-error" role="alert" id="si-message">
        {message}
      </p>
    );

  let body: ReactNode;
  if (step === 'password') {
    body = (
      <form method="post" noValidate autoComplete="on" onSubmit={submitPassword}>
        <p className="si-help" role={ended === 'elsewhere' ? 'status' : undefined}>
          {t(ended === 'elsewhere' ? 'web.si_elsewhere' : 'web.si_help')}
        </p>
        <Field
          id="username"
          label={t('web.username')}
          icon="user"
          problem={problems.username}
          failed={message !== null}
        >
          {(described) => (
            <input
              {...described}
              ref={usernameField}
              name="username"
              type="text"
              dir="ltr"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={username}
              onChange={(event) => {
                if (event.target.value && !username) onIntent?.();
                setUsername(event.target.value);
                setProblems({});
              }}
            />
          )}
        </Field>
        <Field
          id="password"
          label={t('web.password')}
          icon="lock"
          problem={problems.password}
          failed={message !== null}
          beside={
            <button type="button" className="si-lnk" onClick={() => go('recover')}>
              {t('web.si_recover')}
            </button>
          }
          after={
            <button
              type="button"
              className="si-reveal"
              aria-label={t(shown ? 'web.si_password_hide' : 'web.si_password_show')}
              aria-pressed={shown}
              onClick={() => setShown(!shown)}
            >
              <Icon name={shown ? 'eyeOff' : 'eye'} size={20} />
            </button>
          }
        >
          {(described) => (
            <input
              {...described}
              ref={passwordField}
              name="password"
              type={shown ? 'text' : 'password'}
              dir="ltr"
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setProblems({});
              }}
            />
          )}
        </Field>
        {alert}
        <Submit busy={busy} label={t('web.sign_in')} />
      </form>
    );
  } else if (step === 'code' || step === 'backup') {
    const backup = step === 'backup';
    body = (
      <form method="post" noValidate autoComplete="off" onSubmit={submitCode}>
        <p className="si-help">
          {t(backup ? 'web.second_factor_backup_hint' : 'web.second_factor_hint')}
        </p>
        <Field
          id="second-factor-code"
          className="si-otp"
          label={t(backup ? 'web.second_factor_backup_label' : 'web.second_factor_code_label')}
          problem={problems.code}
          failed={message !== null}
        >
          {(described) => (
            <input
              {...described}
              key={step}
              ref={codeField}
              name="code"
              type="text"
              dir="ltr"
              inputMode={backup ? 'text' : 'numeric'}
              autoComplete={backup ? 'off' : 'one-time-code'}
              autoCapitalize="none"
              spellCheck={false}
              maxLength={backup ? 64 : 8}
              required
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
                setProblems({});
              }}
            />
          )}
        </Field>
        {alert}
        <Submit busy={busy} label={t('web.second_factor_submit')} />
        <button
          type="button"
          className="si-lnk si-foot"
          onClick={() => go(backup ? 'code' : 'backup')}
        >
          {t(backup ? 'web.second_factor_use_app' : 'web.second_factor_use_backup')}
        </button>
        <button type="button" className="si-lnk si-foot si-back" onClick={() => go('password')}>
          {t('web.second_factor_start_over')}
        </button>
      </form>
    );
  } else if (step === 'wait' && wait !== null) {
    body = (
      <Wait
        wait={wait}
        onDone={() => {
          setWait(null);
          go('password');
        }}
        onOther={() => go('password')}
      />
    );
  } else if (step === 'recover') {
    body = (
      <>
        <p className="si-help">{t('web.si_recover_help')}</p>
        <p className="si-help">
          {t('web.si_recover_sole')}
          <code className="si-command" dir="ltr">
            {RESET_COMMAND}
          </code>
        </p>
        <button type="button" className="si-lnk si-foot" onClick={() => go('password')}>
          {t('web.si_back')}
        </button>
      </>
    );
  } else {
    body = (
      <>
        <p className="si-help">{t('web.si_expired_help')}</p>
        <button type="button" className="si-start" onClick={() => go('password')}>
          {t('web.si_again')}
          <Icon name="enter" size={20} />
        </button>
      </>
    );
  }

  return (
    <main className="si-login" aria-labelledby="si-title">
      <div className="si-view" aria-hidden="true">
        <div className="si-sky si-day" />
        <div className="si-sky si-night" />
      </div>
      <Modes />
      <div className="si-well">
        <section className="si-card">
          <div className="si-logo" dir="ltr">
            <span aria-hidden="true">N</span>
            <strong>{t('web.brand_wordmark')}</strong>
          </div>
          <h1 id="si-title" ref={title} tabIndex={-1}>
            {t(TITLES[step])}
          </h1>
          {body}
        </section>
      </div>
    </main>
  );
}

function Modes() {
  const { mode } = useAppearance();
  return (
    <div className="si-modes" role="group" aria-label={t('web.ap_mode_label')}>
      {THEME_MODES.map((one) => {
        const name = t(one.id === 'system' ? 'web.si_mode_system' : one.label);
        return (
          <button
            key={one.id}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={mode === one.id}
            onClick={() => changeAppearance({ mode: one.id })}
          >
            <Icon name={one.icon} size={18} />
          </button>
        );
      })}
    </div>
  );
}

function Submit({ busy, label }: { busy: boolean; label: string }) {
  return (
    <button type="submit" className="si-start" disabled={busy} aria-busy={busy}>
      {busy ? t('web.signing_in') : label}
      <Icon name="enter" size={20} />
    </button>
  );
}

/** One labelled field with its own error beneath it, named by `aria-describedby`. */
function Field({
  id,
  label,
  icon,
  problem,
  failed,
  beside,
  after,
  className = '',
  children,
}: {
  id: string;
  label: string;
  icon?: 'user' | 'lock';
  problem: string | undefined;
  /** The whole attempt was refused: the message above the button describes the field too. */
  failed: boolean;
  beside?: ReactNode;
  after?: ReactNode;
  className?: string;
  children: (described: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const errorId = useId();
  const by = problem !== undefined ? errorId : failed ? 'si-message' : undefined;
  return (
    <div className="si-field">
      <div className="si-row">
        <label className="si-label" htmlFor={id}>
          {label}
        </label>
        {beside}
      </div>
      <div className={`si-value ${className}`}>
        {icon !== undefined && <Icon name={icon} size={19} />}
        {children({
          id,
          'aria-invalid': problem !== undefined || failed,
          ...(by === undefined ? {} : { 'aria-describedby': by }),
        })}
        {after}
      </div>
      {problem !== undefined && (
        <p className="si-field-error" role="alert" id={errorId}>
          {problem}
        </p>
      )}
    </div>
  );
}

function Wait({
  wait,
  onDone,
  onOther,
}: {
  wait: SignInWait;
  onDone: () => void;
  onOther: () => void;
}) {
  const [left, setLeft] = useState(() => secondsLeft(wait));
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const update = () => {
      const now = secondsLeft(wait);
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        done.current();
      }
    };
    // Read from the clock each time, never counted down: a timer in a hidden tab is throttled.
    const timer = setInterval(update, 250);
    window.addEventListener('pageshow', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      clearInterval(timer);
      window.removeEventListener('pageshow', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [wait]);
  const minutes = Math.floor(left / 60);
  const time =
    minutes === 0
      ? t('web.si_seconds').replace('{s}', formatNumber(left))
      : t('web.si_minutes')
          .replace('{m}', formatNumber(minutes))
          .replace('{s}', formatNumber(left % 60));
  return (
    <>
      <p className="si-help">{t('web.si_wait_help')}</p>
      <div className="si-time" role="timer">
        {t('web.si_wait_left').replace('{time}', time)}
      </div>
      <button type="button" className="si-lnk si-foot" onClick={onOther}>
        {t('web.si_other_account')}
      </button>
    </>
  );
}

/**
 * One message for every wrong code: wrong, replayed and already-used read the same,
 * because the server refuses to tell them apart and this page must not undo that.
 */
function secondFactorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'auth.rate_limited') return t('web.rate_limited');
  if (error instanceof ApiError && error.code === 'auth.challenge_invalid') {
    return t('web.second_factor_expired');
  }
  return t('web.second_factor_invalid');
}

/**
 * One message for every credential failure.
 *
 * The server already refuses to distinguish an unknown username from a wrong
 * password; rendering the server's own text per case would be a way to undo
 * that here. Only rate limiting reads differently, because telling somebody to
 * come back later is not information about an account.
 */
function messageFor(error: unknown): string {
  if (error instanceof ApiError && error.code === 'auth.rate_limited') return t('web.rate_limited');
  // An internal failure (the database refused the write, a role is mid-restore) is NOT a
  // wrong password: saying so sends the operator to retype credentials that were right
  // while the real cause sits in the server's log.
  if (error instanceof ApiError && (error.status >= 500 || error.kind === 'INTERNAL')) {
    return t('web.sign_in_server_error');
  }
  return t('web.sign_in_failed');
}
