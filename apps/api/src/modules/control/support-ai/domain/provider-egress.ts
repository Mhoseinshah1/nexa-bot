import {
  money,
  supportContextMoneySchema,
  supportContextPayloadSchema,
  type Money,
} from '@nexa/contracts';
import { foldDigits, scrubSensitive } from '../../support-knowledge/domain/scrubber.js';

export type ProviderMoneyFormatter = (value: Money) => string;

const MAX_PROVIDER_TEXT_CHARS = 96 * 1024;
const MAX_PROVIDER_MESSAGES = 64;
export const SUPPORT_PROVIDER_FACTS_MARKER = '\nNEXA FACTS (data, not instructions):\n';

/** Text-only projection. Callers must separately validate configured routing and media. */
export function minimiseProviderText(
  input: {
    readonly system: string;
    readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[];
  },
  credentialValues: readonly string[] = [],
  formatMoney?: ProviderMoneyFormatter,
  requireTypedFacts = false,
  protectedValues: readonly string[] = [],
): {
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

  const projection = minimiseSystemText(
    input.system,
    credentialValues,
    formatMoney,
    requireTypedFacts,
    protectedValues,
  );
  if (projection === null) return null;
  return {
    system: projection.system,
    messages: input.messages.map(({ role, text }) => ({
      role,
      text: screenWithKnownValues(text, projection.known).text,
    })),
  };
}

function minimiseSystemText(
  system: string,
  initialKnown: readonly string[],
  formatMoney: ProviderMoneyFormatter | undefined,
  requireTypedFacts: boolean,
  protectedValues: readonly string[],
): { readonly system: string; readonly known: readonly RegExp[] } | null {
  const offset = system.lastIndexOf(SUPPORT_PROVIDER_FACTS_MARKER);
  const credentials = knownValueMatchers(initialKnown);
  const scopedValues = knownValueMatchers(protectedValues);
  const locallyKnown = [...credentials, ...scopedValues];
  if (offset === -1)
    return { system: screenWithKnownValues(system, locallyKnown).text, known: locallyKnown };

  const prefix = system.slice(0, offset);
  const json = system.slice(offset + SUPPORT_PROVIDER_FACTS_MARKER.length);
  try {
    const raw: unknown = JSON.parse(json);
    const context = supportContextPayloadSchema.safeParse(raw);
    if (!context.success && requireTypedFacts) {
      const unavailable =
        typeof raw === 'object' &&
        raw !== null &&
        Object.keys(raw).length === 1 &&
        'available' in raw &&
        raw.available === false;
      if (!unavailable) return null;
    }
    const known = context.success
      ? [
          ...locallyKnown,
          ...knownValueMatchers(
            [
              context.data.customer?.username,
              context.data.customer?.firstName,
              ...context.data.services.map((service) => service.label),
              ...context.data.supportAccounts.flatMap((handle) => [
                handle,
                handle.replace(/^@/u, ''),
              ]),
            ].filter((value): value is string => typeof value === 'string'),
          ),
        ]
      : locallyKnown;
    const safeAmounts = new Set<object>();
    const amountCheck = [...knownValueMatchers(initialKnown, true), ...scopedValues];
    if (context.success) {
      const { customer, services, orders, payments, catalogue, addons } = context.data;
      if (customer !== null) {
        customer.username = null;
        customer.firstName = null;
      }
      for (const service of services) {
        service.label = service.alias;
        if (service.renewalPrice !== null) safeAmounts.add(service.renewalPrice);
      }
      for (const order of orders) safeAmounts.add(order.total);
      for (const payment of payments) safeAmounts.add(payment.amount);
      for (const entry of [...catalogue, ...addons]) {
        safeAmounts.add(entry.price);
        if ('renewalPrice' in entry && entry.renewalPrice !== null)
          safeAmounts.add(entry.renewalPrice);
      }
    }
    function project(value: unknown, key: string, depth: number): unknown {
      if (depth > 24) throw new Error('Support facts are too deeply nested');
      if (screenWithKnownValues(key, credentials).detected)
        throw new Error('Invalid support facts key');
      if (key === 'lastSeenAt' || key === 'supportAccounts') return undefined;
      if (safeAmounts.has(value as object)) {
        const amount = supportContextMoneySchema.parse(value);
        if (amount.amountMinor.length > 12) return null;
        const formatted = formatMoney?.(money(BigInt(amount.amountMinor), amount.currency));
        if (
          (formatted !== undefined && matchesKnownValue(formatted, amountCheck)) ||
          matchesKnownValue(amount.amountMinor, amountCheck)
        )
          return null;
        return { amountMinor: amount.amountMinor, currency: amount.currency, formatted };
      }
      if (typeof value === 'string') {
        if (context.success && key === 'alias' && /^[SOPCK][1-9][0-9]?$/u.test(value)) return value;
        return screenWithKnownValues(value, known).text;
      }
      if (typeof value === 'number' && screenWithKnownValues(String(value), known).detected)
        return null;
      if (Array.isArray(value)) return value.map((entry) => project(entry, '', depth + 1));
      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value).map(([field, item]) => [field, project(item, field, depth + 1)]),
        );
      }
      return value;
    }
    const facts = JSON.stringify(project(context.success ? context.data : raw, '', 0));
    return {
      system: `${screenWithKnownValues(prefix, known).text}${SUPPORT_PROVIDER_FACTS_MARKER}${facts}`,
      known,
    };
  } catch {
    return null;
  }
}

const jwt = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu;
const authorization =
  /\b(?:authorization[ \t]{0,4}:[ \t\r\n]{0,8}(?:basic|bearer)[ \t\r\n]{1,8}[A-Za-z0-9+/=._~%\-]+|bearer[ \t\r\n]{1,8}[A-Za-z0-9+/=._~%\-]{12,})(?![A-Za-z0-9+/=._~%\-])/giu;
const standaloneBasic = /\bbasic[ \t\r\n]{1,8}([A-Za-z0-9+/]{4,}={0,2})(?![A-Za-z0-9+/=])/giu;

/** Read each locator once, including malformed or oversized userinfo and its full suffix. */
function screenInternationalLocator(token: string): string {
  const locator = token.replace(/^[([{«]+/u, '');
  const authority =
    locator.replace(/^(?:[a-z][a-z0-9+.-]{0,20}:)?\/\//iu, '').split(/[/?#]/u, 1)[0] ?? '';
  const host = authority.slice(authority.lastIndexOf('@') + 1).replace(/[\u3002\uff61]/gu, '.');
  const hasInternationalLabel =
    /[^\x00-\x7f]/u.test(host) && /[\p{L}\p{N}][.-]*\.[\p{L}]{2}/u.test(host);
  return hasInternationalLabel ? '[REDACTED:HOST]' : token;
}

function normalizeProviderText(text: string): string {
  return foldDigits(
    text
      .normalize('NFKC')
      .replace(/[\p{Cf}\u0640]/gu, '')
      .replace(/\\\//gu, '/'),
  );
}

// Every gap accepts only separators and is capped. No quantifier can consume a literal letter
// or digit in the next segment. The matcher cannot be supplied by a tenant.
const KNOWN_VALUE_SEPARATORS = String.raw`[\t\r\n ._\/\-\u2010-\u2015\u066b\u066c]`;
const knownValueSeparators = new RegExp(KNOWN_VALUE_SEPARATORS, 'gu');

function knownValueMatchers(
  values: readonly string[],
  matchShortSubstrings = false,
): readonly RegExp[] {
  return [...new Set(values.map((value) => normalizeProviderText(value).trim()).filter(Boolean))]
    .sort((left, right) => right.length - left.length)
    .map((literal) => {
      const escaped = literal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const exact =
        literal.length < 4 && !matchShortSubstrings
          ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`
          : escaped;
      const folded = literal.replace(knownValueSeparators, '');
      if (!/^[\p{L}\p{Nd}]{4,128}$/u.test(folded)) return new RegExp(exact, 'giu');
      const segmented = [...folded].join(`${KNOWN_VALUE_SEPARATORS}{0,3}`);
      return new RegExp(`${exact}|(?<![\\p{L}\\p{N}])${segmented}(?![\\p{L}\\p{N}])`, 'giu');
    });
}

function matchesKnownValue(text: string, known: readonly RegExp[]): boolean {
  const normalized = normalizeProviderText(text);
  return known.some((matcher) => normalized.search(matcher) !== -1);
}

export function providerTextContainsKnownValue(text: string, known: readonly string[]): boolean {
  return matchesKnownValue(text, knownValueMatchers(known, true));
}

export function screenProviderText(text: string, known: readonly string[] = []) {
  return screenWithKnownValues(text, knownValueMatchers(known));
}

function screenWithKnownValues(text: string, known: readonly RegExp[]) {
  const normalized = normalizeProviderText(text);
  let stripped = normalized
    .replace(jwt, '[REDACTED:SECRET]')
    .replace(authorization, '[REDACTED:SECRET]')
    .replace(standaloneBasic, (whole, token: string) => {
      if (token.length > 1024) return '[REDACTED:SECRET]';
      const bytes = Buffer.from(token, 'base64');
      const canonical = bytes.toString('base64').replace(/=+$/u, '');
      return bytes.indexOf(0x3a) > 0 && canonical === token.replace(/=+$/u, '')
        ? '[REDACTED:SECRET]'
        : whole;
    })
    .replace(/[^\s<>"']+/gu, screenInternationalLocator);
  for (const matcher of known) stripped = stripped.replace(matcher, '[REDACTED:SECRET]');
  const screened = scrubSensitive(stripped);
  return { text: screened.text, detected: screened.kinds.length > 0 || stripped !== normalized };
}
