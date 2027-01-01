import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionResponse } from '@nexa/contracts';
import { SavedViewsScope, type SavedViewsScopeValue } from './ui/saved-views-menu';
import { sameAccess, watchQueues } from './queue-refresh';
import { finalAnswer, pollSession } from './polling';
import { fetchSession } from './api/client';
import { t } from './i18n/web.fa';
import { forgetRememberedQueries } from './router';
import { watchAppearance } from './appearance/store';
import { Icon } from './ui/icons';
import { StepUpHost } from './ui/step-up-host';
import { ToastProvider } from './ui/kit';
import { onSignOutElsewhere } from './session-end';
import { SignIn, type SessionEnd } from './sign-in';
import { deferredPage } from './deferred-page';

const SignedIn = deferredPage('SignedIn', () => import('./app').then((m) => m.SignedIn));
/**
 * Which of four states the session query is in.
 *
 * A pure function, and separate from the component, because the distinction it
 * makes is a rule rather than a rendering detail: `fetchSession` resolves to
 * `null` ONLY for a 401 — the server saying there is no session — and rejects
 * for everything else. Collapsing those two into "show the sign-in form" told
 * an administrator holding a good cookie that they were signed out, and invited
 * them to open a second session to fix a problem that was never theirs.
 */
export function sessionView(query: {
  isPending: boolean;
  isError: boolean;
  data?: SessionResponse | null | undefined;
  // REQUIRED, though it may be `undefined`. Optional, a caller that forgot it
  // silently got the previous release's rule — data winning over every error —
  // which is the defect this parameter was added to remove.
  error: unknown;
}): 'loading' | 'unavailable' | 'signed-in' | 'signed-out' {
  if (query.isPending) return 'loading';
  // A resolved `null` is the server's own "nobody is signed in", and it stays
  // the answer through any later failure. This is NOT the truthy case below and
  // does not get the same treatment: surrendering a session on a final answer
  // is right because a console that cannot be confirmed lies, and a sign-in
  // form never does. Without this a signed-OUT browser returning to its tab
  // during a deploy was put on the terminal "unavailable" screen — told it
  // might still be signed in, blocked from the form it was using, with no
  // interval and no way back — and on a retryable failure the same path
  // unmounted the form mid-typing and lost the username already in it.
  if (query.data === null) return 'signed-out';
  // Data wins over a RETRYABLE error, and only over a retryable one.
  //
  // The first half is why this exists: `refetchOnReconnect` is on by default,
  // so a laptop waking, a kiosk NIC flap or a Caddy reload fires `online` a
  // moment before the API is reachable, and replacing the signed-in tree with
  // an error paragraph unmounted every open form and lost whatever had been
  // typed into it — for a blip the next poll resolves. A session we DID resolve
  // is the best thing we know while the lookup is merely struggling.
  //
  // The second half is why the first is not enough. `pollSession` STOPS on a
  // final answer — a 403, or a `ZodError` from a tab holding a previous release
  // across a deploy — so on those the shell has learned the lookup is
  // permanently broken and will never ask again. Letting data win there kept a
  // complete, fully drawn console on screen for ever, with nothing to press and
  // nothing said: the exact defect the round before this one was written to
  // remove, reached through the door its own fix opened. The two rules have to
  // agree about which failures are worth waiting through.
  if (query.data && !finalAnswer(query.error)) return 'signed-in';
  if (query.isError) return 'unavailable';
  // Reaching here with `data` truthy needs `isError` false alongside a final
  // `error`, which query-core cannot produce: it sets and clears the two
  // together. `signed-out` rather than `query.data ? … : …` so the unreachable
  // case cannot answer `signed-in` for the state the line above just refused.
  return 'signed-out';
}

/**
 * How often the shell re-resolves its session.
 *
 * The bound on two things: how long an expired or revoked session goes on
 * looking valid, and how long a permission this tab no longer holds goes on
 * being believed. A minute is short enough that neither outlives an operator's
 * attention and long enough to be one request per tab per minute.
 *
 * A FAILING session is asked about on `polling.ts`'s slow lane instead, which
 * is the shorter of the two; this constant governs the healthy cadence.
 */
const SESSION_REFRESH_MS = 60_000;

export function App() {
  const client = useQueryClient();
  const generation = useRef(0);
  const session = useQuery({
    queryKey: ['session'],
    queryFn: async () => {
      const previous = client.getQueryData<SessionResponse | null>(['session']);
      const next = await fetchSession();
      if (
        previous &&
        client.getQueryData(['session']) === previous &&
        (!next || !sameAccess(previous, next))
      ) {
        client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
        forgetRememberedQueries();
        generation.current += 1;
      }
      return next;
    },
    retry: false,
    // The shell keeps up with its own session. See `pollSession`: without an
    // interval the "session unavailable" screen below was terminal for an
    // unattended tab — its Retry button being the very rationalisation this
    // branch established is false wherever nobody is present to press it — and
    // an expired session left a complete admin console on screen for ever.
    refetchInterval: pollSession(SESSION_REFRESH_MS),
    // ON, against the global default, and only here. `refetchInterval` does not
    // run while a tab is hidden (`refetchIntervalInBackground` is `false` by
    // default), so the interval alone covers the wall display and NOT the case
    // this was written for: an operator who leaves the tab open behind another
    // one. Without this they come back to the dead console, click something,
    // and are told to sign in again up to a minute later. Scoped to the session
    // because it is the one query whose answer can have changed while nobody
    // was looking; the pages have their own intervals and re-fetch on mount.
    refetchOnWindowFocus: true,
  });
  const view = sessionView(session);

  // R11: the console keeps up with the look chosen in another tab and with the system's theme.
  useEffect(() => watchAppearance(), []);
  /*
   * R11: whether somebody was signed in on THIS page, and how that ended. An explicit sign-out
   * here goes to the plain form; a session that ended by itself, or in another tab, says so.
   */
  const wasIn = useRef(false);
  const endedBy = useRef<SessionEnd>(null);
  if (view === 'signed-in') {
    wasIn.current = true;
    endedBy.current = 'expired';
  }
  useEffect(() => {
    if (view === 'signed-in' && session.data) return watchQueues(client, session.data);
    return undefined;
  }, [client, view, session.data]);
  useEffect(
    () =>
      onSignOutElsewhere(() => {
        if (!wasIn.current) return;
        endedBy.current = 'elsewhere';
        // Asked, not assumed: the server says whether this tab still has a session.
        void client.invalidateQueries({ queryKey: ['session'] });
      }),
    [client],
  );

  if (view === 'loading')
    return (
      <main className="shell screen" aria-busy="true">
        <p className="screen-loading">{t('web.loading')}</p>
      </main>
    );

  // A failed LOOKUP is not a signed-out state. `fetchSession` returns null only
  // for a 401, which is the server saying "no session"; anything else — a
  // database outage, a proxy 503, a dropped connection — rejects. Rendering the
  // sign-in form for those told an administrator holding a perfectly good
  // cookie that they were logged out, and invited them to open a second
  // session to fix a problem that was never theirs.
  if (view === 'unavailable') {
    /*
     * The THIRD error card, and the one that gates every other screen.
     *
     * `errorCopy` was introduced to stop two sites giving one screen two
     * diagnoses of one failure, and it was wired into the two that draw a
     * `StateSwitch`-shaped card. This one draws its own, and was left saying
     * the connection could not be established — with a live Retry — for
     * answers the server returned correctly. The headline case is a `ZodError`
     * on the SUCCESS path: a tab holding a previous release across a deploy
     * gets a 200 it cannot parse, and `pollSession` has STOPPED, so nothing
     * will ever ask again. Measured before this: copy blaming the connection
     * after a 200, and a Retry button whose press issued two more requests
     * (`main.tsx` retries once) that could not answer differently.
     *
     * `finalAnswer` rather than `errorCopy` because a 403 here is not "you may
     * not see this section" — it is the session lookup itself being refused,
     * and `refused()`'s copy would be a worse lie than the one being removed.
     * The rule is the same rule; only the vocabulary is the shell's.
     */
    const settled = finalAnswer(session.error);
    return (
      <main className="shell screen">
        <div className="screen-card">
          <Brand />
          <p className={settled ? 'danger' : 'warn'}>
            {settled ? t('web.rejected') : t('web.session_unavailable')}
          </p>
          {settled ? (
            <p className="muted small">{t('web.rejected_hint')}</p>
          ) : (
            <button type="button" className="btn" onClick={() => void session.refetch()}>
              <Icon name="refresh" />
              {t('web.retry')}
            </button>
          )}
        </div>
      </main>
    );
  }

  // From `view`, not from `session.data` again.
  //
  // Reading the data directly here left one ARM of `sessionView` unconsumed:
  // changing `signed-in` to `signed-out` — the arm that decides whether a
  // session survives a stale error — killed nothing, 239 of 239 web tests
  // green, because `App` acted on `loading` and `unavailable` and took the
  // console straight from `data`. With this line the same change kills seven.
  //
  // (Not "the function could return `signed-out` in every case and nothing
  // would notice": muting all four arms destroys `loading` and `unavailable`
  // too and always failed. The narrow claim is the true one, and it is the one
  // that matters — a rule expressed in an arm nobody reads is a rule that will
  // be edited in good faith and have no effect.)
  return (
    <ToastProvider>
      {view === 'signed-in' && session.data ? (
        <SavedViewsScope.Provider
          key={generation.current}
          value={savedViewsScopeOf(session.data.admin.id, window.location.host)}
        >
          <StepUpHost />
          <SignedIn
            permissions={session.data.permissions}
            admin={session.data.admin}
            impersonation={session.data.impersonation ?? null}
            onLeave={() => {
              endedBy.current = null;
              wasIn.current = false;
            }}
          />
        </SavedViewsScope.Provider>
      ) : (
        <SignIn onIntent={SignedIn.preload} ended={endedBy.current} />
      )}
    </ToastProvider>
  );
}

/** The product mark and name, as the sidebar draws them. */
function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        N
      </span>
      <span className="brand-text">
        <h1 className="strong">{t('web.title')}</h1>
        <span className="subtitle">{t('web.subtitle')}</span>
      </span>
    </div>
  );
}

/**
 * The saved-filters scope (W1.4): one administrator on one installation. The
 * session carries no tenant id, and one installation serves one primary tenant
 * from one host, so the host is the installation's scope. Memoised by value so a
 * session poll does not hand the menus a new object every minute.
 */
const savedViewsScopes = new Map<string, SavedViewsScopeValue>();
function savedViewsScopeOf(adminId: string, scope: string): SavedViewsScopeValue {
  const key = `${scope}\u0000${adminId}`;
  const known = savedViewsScopes.get(key);
  if (known !== undefined) return known;
  const value = { scope, adminId };
  savedViewsScopes.set(key, value);
  return value;
}
