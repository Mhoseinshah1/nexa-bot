import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SignIn } from '../../apps/web/src/sign-in';
import {
  currentSignInWait,
  parseSignInWait,
  secondsLeft,
  signInWaitKey,
  startSignInWait,
} from '../../apps/web/src/sign-in-wait';
import { App } from '../../apps/web/src/app';
import { t } from '../../apps/web/src/i18n/web.fa';
import { stubApi } from './harness';

/** The sign-in screen (R11): field errors, second step, the server's wait, and nothing stored. */
const KEY = signInWaitKey(window.location.host);
const SECRET = 'correct-horse-battery';

const refused = (code: string, details?: Record<string, unknown>, status = 401) => ({
  status,
  body: {
    error: {
      kind: 'UNAUTHENTICATED',
      code,
      message: 'no',
      correlationId: 'c',
      ...(details && { details }),
    },
  },
});
const mount = (props: Parameters<typeof SignIn>[0] = {}) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SignIn {...props} />
    </QueryClientProvider>,
  );
const fill = () => {
  fireEvent.change(screen.getByLabelText(t('web.username')), { target: { value: 'owner' } });
  fireEvent.change(screen.getByLabelText(t('web.password')), { target: { value: SECRET } });
};
const send = () => fireEvent.click(screen.getByRole('button', { name: t('web.sign_in') }));

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  act(() => localStorage.clear());
  // The page's own copy of a deadline is forgotten once it has passed.
  currentSignInWait(Date.now() + 86_400_000);
});

describe('the password step', () => {
  it('refuses empty fields without an attempt and focuses the first one', () => {
    const fetched = stubApi([{ url: '/auth/login', ...refused('auth.invalid_credentials') }]);
    mount();
    send();
    const username = screen.getByLabelText(t('web.username'));
    expect(document.activeElement).toBe(username);
    expect(username).toHaveAttribute('aria-invalid', 'true');
    expect(username).toHaveAccessibleDescription(t('web.si_username_missing'));
    fireEvent.change(username, { target: { value: 'owner' } });
    send();
    expect(document.activeElement).toBe(screen.getByLabelText(t('web.password')));
    expect(fetched.calls).toEqual([]);
  });

  it('can be filled by a password manager and shows the password on request', () => {
    mount();
    const password = screen.getByLabelText(t('web.password'));
    expect(screen.getByLabelText(t('web.username'))).toHaveAttribute('autocomplete', 'username');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: t('web.si_password_show') }));
    expect(password).toHaveAttribute('type', 'text');
  });

  it('keeps neither the user name nor the password in storage or the address', async () => {
    stubApi([
      { url: '/auth/login', ...refused('auth.rate_limited', { retryAfterSeconds: 30 }, 429) },
    ]);
    mount();
    fill();
    send();
    await screen.findByText(t('web.si_wait_title'));
    const kept = JSON.stringify({ ...localStorage, ...sessionStorage }) + window.location.href;
    expect(kept).not.toContain(SECRET);
    expect(kept).not.toContain('owner');
    expect(Object.keys(JSON.parse(localStorage.getItem(KEY) ?? '{}')).sort()).toEqual([
      'seconds',
      'until',
    ]);
  });
});

describe('the second step', () => {
  it.each(['123456', '۱۲۳۴۵۶', '١٢٣ ٤٥٦'])('sends %s as Latin digits', async (typed) => {
    const fetched = stubApi([
      {
        url: '/auth/login',
        body: { secondFactorRequired: true, expiresAt: '2030-01-01T00:00:00Z' },
      },
      { url: '/auth/second-factor', ...refused('auth.second_factor_invalid') },
    ]);
    mount();
    fill();
    send();
    const code = await screen.findByLabelText(t('web.second_factor_code_label'));
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    const before = fetched.calls.length;
    fireEvent.submit(code.closest('form') as HTMLFormElement);
    expect(code).toHaveAccessibleDescription(t('web.si_code_missing'));
    expect(fetched.calls.length).toBe(before);
    fireEvent.change(code, { target: { value: typed } });
    fireEvent.submit(code.closest('form') as HTMLFormElement);
    await waitFor(() => expect(fetched.calls.length).toBe(before + 1));
    expect(fetched.calls.at(-1)?.body).toEqual({ code: '123456' });
    await screen.findByRole('alert');
    expect(code).toHaveValue('');
  });

  it('is not ended by a lock another tab was given', async () => {
    stubApi([
      {
        url: '/auth/login',
        body: { secondFactorRequired: true, expiresAt: '2030-01-01T00:00:00Z' },
      },
    ]);
    mount();
    fill();
    send();
    const code = await screen.findByLabelText(t('web.second_factor_code_label'));
    fireEvent.change(code, { target: { value: '123' } });
    const newValue = JSON.stringify({ until: Date.now() + 30_000, seconds: 30 });
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue }));
    });
    expect(screen.getByLabelText(t('web.second_factor_code_label'))).toHaveValue('123');
    expect(screen.queryByText(t('web.si_wait_title'))).toBeNull();
  });

  it('takes a backup code instead', async () => {
    const fetched = stubApi([
      {
        url: '/auth/login',
        body: { secondFactorRequired: true, expiresAt: '2030-01-01T00:00:00Z' },
      },
      { url: '/auth/second-factor', ...refused('auth.second_factor_invalid') },
    ]);
    mount();
    fill();
    send();
    fireEvent.click(await screen.findByRole('button', { name: t('web.second_factor_use_backup') }));
    const field = screen.getByRole('textbox', { name: t('web.second_factor_backup_label') });
    fireEvent.change(field, { target: { value: 'ABCD-EFGH-۱۲' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await waitFor(() => expect(fetched.calls.at(-1)?.body).toEqual({ backupCode: 'ABCD-EFGH-12' }));
    await screen.findByRole('alert');
  });
});

describe('the wait after too many attempts', () => {
  it('counts from the answer, not from when the page was opened', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const opened = Date.parse('2026-12-31T10:00:00Z');
    vi.setSystemTime(opened);
    stubApi([
      { url: '/auth/login', ...refused('auth.rate_limited', { retryAfterSeconds: 30 }, 429) },
    ]);
    mount();
    // The page has been open for forty seconds, longer than the wait itself.
    act(() => {
      vi.advanceTimersByTime(40_000);
    });
    fill();
    send();
    const timer = await screen.findByRole('timer');
    expect(timer).toHaveTextContent('۳۰ ثانیه');
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(timer).toHaveTextContent('۱۸ ثانیه');
    act(() => {
      vi.advanceTimersByTime(18_250);
    });
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByLabelText(t('web.username'))).toBeInTheDocument();
  });

  it('is not lengthened by a reload, a second tab or the same answer read again', () => {
    const at = Date.parse('2026-12-31T10:00:00Z');
    const first = startSignInWait(30, at);
    expect(currentSignInWait(at + 10_000)).toEqual(first);
    expect(secondsLeft(currentSignInWait(at + 10_000)!, at + 10_000)).toBe(20);
    expect(startSignInWait(21, at + 10_000).until).toBe(first.until);
    // A clock set back shows no more than the server asked for.
    expect(secondsLeft(first, at - 3_600_000)).toBe(30);
    expect(currentSignInWait(at + 30_000)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('starts again from the server’s figure when the clock is set back', () => {
    const at = Date.now();
    startSignInWait(30, at);
    const back = at - 3_600_000;
    expect(secondsLeft(currentSignInWait(back)!, back)).toBe(30);
    expect(secondsLeft(currentSignInWait(back + 10_000)!, back + 10_000)).toBe(20);
    expect(currentSignInWait(back + 30_000)).toBeNull();
  });

  it('ignores a damaged record', () => {
    for (const raw of ['{', 'null', '{"until":"x","seconds":3}', '{"until":1,"seconds":-1}'])
      expect(parseSignInWait(raw)).toBeNull();
  });
});

describe('how a session ended', () => {
  it('says that a session ran out, and that another tab signed out', () => {
    const first = mount({ ended: 'expired' });
    expect(screen.getByRole('heading', { name: t('web.si_expired_title') })).toBeInTheDocument();
    first.unmount();
    mount({ ended: 'elsewhere' });
    expect(screen.getByRole('status')).toHaveTextContent(t('web.si_elsewhere'));
  });

  it('asks the server before believing that another tab signed out', async () => {
    const session = {
      url: '/auth/session',
      body: {
        admin: {
          id: '01a05e35-c9ad-7e93-bef3-1ed9b55292c8',
          username: 'sara',
          displayName: 'سارا احمدی',
          status: 'ACTIVE',
          telegramUserId: null,
          roleKeys: ['operator'],
          createdAt: '2026-01-01T00:00:00.000Z',
          lastLoginAt: null,
        },
        permissions: [],
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    };
    const fetched = stubApi([session]);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <App />
      </QueryClientProvider>,
    );
    await screen.findByRole('navigation', { name: t('web.nav_label') });
    const asked = () => fetched.calls.filter((call) => call.url.includes('/auth/session')).length;
    const before = asked();
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: `nexa.signed-out:${window.location.host}`,
          newValue: '1',
        }),
      );
    });
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
    // The server still knows this session, so the console stays.
    expect(screen.queryByLabelText(t('web.username'))).toBeNull();
  });
});
