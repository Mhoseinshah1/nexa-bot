import { scrubSensitive } from '../../support-knowledge/domain/scrubber.js';

const MAX_PROVIDER_TEXT_CHARS = 96 * 1024;
const MAX_PROVIDER_MESSAGES = 64;

/** Text-only projection. Callers must separately validate configured routing and media. */
export function minimiseProviderText(input: {
  readonly system: string;
  readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[];
}): {
  readonly system: string;
  readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[];
} | null {
  if (
    input.messages.length > MAX_PROVIDER_MESSAGES ||
    input.messages.reduce((total, message) => total + message.text.length, input.system.length) >
      MAX_PROVIDER_TEXT_CHARS
  ) {
    return null;
  }

  return {
    system: minimise(input.system),
    messages: input.messages.map(({ role, text }) => ({ role, text: minimise(text) })),
  };
}

function minimise(text: string): string {
  const normalized = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    // A JSON-encoded prompt may contain an escaped slash within a URL or proxy configuration.
    .replace(/\\\//gu, '/')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[REDACTED:SECRET]');
  return scrubSensitive(normalized).text;
}
