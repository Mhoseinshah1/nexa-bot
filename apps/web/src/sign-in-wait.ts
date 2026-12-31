/**
 * How long the sign-in form waits after the server refused an attempt for coming too often.
 *
 * The SERVER decides: this only shows the time it answered with (`retryAfterSeconds`). The
 * deadline is kept for this browser so that a reload or a second tab goes on counting to the
 * same moment instead of starting again. What is kept is a time and nothing else — no user name,
 * no password.
 *
 * Measured on the device's clock from the moment of the answer, so an open page, a sleeping
 * laptop and a throttled timer all read the right figure; a clock set back starts the server's
 * own figure again and never shows more.
 */
export interface SignInWait {
  /** When the next attempt may be made, in ms of the device's clock. */
  readonly until: number;
  /** What the server asked for, the most that is ever shown. */
  readonly seconds: number;
}

/** One answer rounded up to a second is the same deadline as the last one. */
const SAME_DEADLINE_MS = 2_000;
const LONGEST_SECONDS = 24 * 60 * 60;

export const signInWaitKey = (host: string): string => `nexa.signin.wait:${host}`;

let inPage: SignInWait | null = null;

export function secondsLeft(wait: SignInWait, now: number = Date.now()): number {
  return Math.max(0, Math.min(wait.seconds, Math.ceil((wait.until - now) / 1000)));
}

export function parseSignInWait(raw: string | null): SignInWait | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof SignInWait, unknown>> | null;
    const until = value?.until;
    const seconds = value?.seconds;
    if (typeof until !== 'number' || typeof seconds !== 'number') return null;
    if (!Number.isFinite(until) || !(seconds > 0) || seconds > LONGEST_SECONDS) return null;
    return { until, seconds };
  } catch {
    return null;
  }
}

/** The wait still running, if any. A finished one is forgotten. */
export function currentSignInWait(now: number = Date.now()): SignInWait | null {
  const key = signInWaitKey(window.location.host);
  let stored: SignInWait | null = inPage;
  try {
    stored = parseSignInWait(window.localStorage.getItem(key)) ?? inPage;
  } catch {
    // Storage is off: the page's own copy is all there is.
  }
  if (stored !== null && stored.until - now > stored.seconds * 1000) {
    // The clock went back: the most that can be left is what the server asked for, from now.
    stored = { until: now + stored.seconds * 1000, seconds: stored.seconds };
    keep(stored);
  }
  if (stored !== null && secondsLeft(stored, now) > 0) return stored;
  forgetSignInWait();
  return null;
}

/** The server refused: remembers its deadline. The same refusal read twice never moves it. */
export function startSignInWait(retryAfterSeconds: unknown, now: number = Date.now()): SignInWait {
  const asked =
    typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds)
      ? Math.min(LONGEST_SECONDS, Math.max(1, Math.ceil(retryAfterSeconds)))
      : 1;
  const next: SignInWait = { until: now + asked * 1000, seconds: asked };
  const running = currentSignInWait(now);
  const kept =
    running !== null && Math.abs(running.until - next.until) < SAME_DEADLINE_MS ? running : next;
  keep(kept);
  return kept;
}

function keep(wait: SignInWait): void {
  inPage = wait;
  try {
    window.localStorage.setItem(signInWaitKey(window.location.host), JSON.stringify(wait));
  } catch {
    // The deadline then holds for this page only; the server still holds it for everyone.
  }
}

export function forgetSignInWait(): void {
  inPage = null;
  try {
    window.localStorage.removeItem(signInWaitKey(window.location.host));
  } catch {
    // Nothing was stored.
  }
}
