import { IDENTITY_ERROR_CODES, type StepUp } from '@nexa/contracts';

/**
 * W16: the one place the Web Admin answers "confirm your own password".
 *
 * A sensitive command is sent as it always was. When the server answers that it needs a
 * step-up, the host mounted by the shell asks for it and the SAME command goes again, with its
 * own idempotency key, carrying the answer. No page knows about it, so a new sensitive route
 * needs no change here, and nothing here decides what is sensitive.
 *
 * The password lives in this call's memory only: never in a query key, storage or the URL.
 */
export type StepUpPrompt = (refused: string | null) => Promise<StepUp | null>;

let prompt: StepUpPrompt | null = null;

/** Mounted by `StepUpHost`; returns the unmount. */
export function mountStepUpPrompt(next: StepUpPrompt): () => void {
  prompt = next;
  return () => {
    if (prompt === next) prompt = null;
  };
}

const REFUSED: readonly string[] = [
  IDENTITY_ERROR_CODES.AUTH_STEP_UP_FAILED,
  IDENTITY_ERROR_CODES.AUTH_STEP_UP_FACTOR_REQUIRED,
];

function codeOf(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : null;
}

export async function withStepUp<T>(send: (stepUp: StepUp | null) => Promise<T>): Promise<T> {
  let failure: unknown;
  try {
    return await send(null);
  } catch (error) {
    if (codeOf(error) !== IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED) throw error;
    failure = error;
  }
  for (;;) {
    const refused = codeOf(failure);
    const answer =
      prompt === null
        ? null
        : await prompt(refused !== null && REFUSED.includes(refused) ? refused : null);
    // Closed without an answer: nothing was done, and the page says why.
    if (answer === null) throw failure;
    try {
      return await send(answer);
    } catch (error) {
      if (!REFUSED.includes(codeOf(error) ?? '')) throw error;
      failure = error;
    }
  }
}
