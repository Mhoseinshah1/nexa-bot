import { domainToASCII } from 'node:url';
import type { SupportAiDecision } from '@nexa/contracts';
import { foldCustomerText } from './auto-reply-guards.js';

/**
 * Phase 4 PR-1 (cross-cutting hardening, item 3) — the server-side output validator, run on
 * every automatic reply AFTER the model and the decision guards. Pure: no database; the time is
 * passed in (from the Clock port) for the date rule.
 *
 * It is a BACKSTOP. The primary control is that nothing secret is in the model's context at all
 * (item 2: the payload carries only this customer's own facts and the tenant's published
 * content), so a fooled model has nothing to leak. This only refuses a reply that names what the
 * context does not hold. Its rules are deliberately blunt (second security review: no regex arms
 * race) — a false positive costs one regeneration, then a soft handoff, never a wrong message:
 *
 * - LINKS and EMAILS: any `scheme://…`, any `local@domain`, any domain-like token — labels of
 *   letters (any script, punycode `xn--` included) and digits with a TLD — must equal (after
 *   IDNA `domainToASCII` and lower-casing) a link the context or the tenant whitelists; a bare
 *   host passes when an allowed link lives on it.
 * - NUMBERS: after the allowed links and the numbers the context holds are removed, ALL digits of
 *   a line, and of the whole reply, are joined (every script, normalised to Latin, whatever
 *   separates them); a joined sequence of 8+ digits must occur in the context's own joined
 *   digits, and every digit group of 4+ must be a number the context holds (or the price
 *   family's, PR-2). A DATE is removed first only when its year is within ±1 of now (Gregorian or
 *   Jalali); any other date is digits like the rest.
 * - HANDLES: any `@handle` must be one the context holds.
 * - PROMISES: refund, compensation, free, discount, «برمی‌گردونیم», «رایگان», «تخفیف می‌دم»…
 *   only when approved knowledge carries the same word.
 */

export type OutputPolicyViolation =
  'link' | 'number' | 'handle' | 'promise' | 'privacy_marker' | 'network_health';

const PRIVACY_MARKER =
  /\[\s*(?:REDACTED(?:\s*:[A-Z_]{1,24})?|(?:CARD|PHONE|EMAIL|SUBLINK|CONFIG|SECRET|HOST)\s*_\s*K?\d{1,4})\s*\]/iu;

export function containsProviderPrivacyMarker(text: string): boolean {
  return PRIVACY_MARKER.test(normaliseForPolicy(text).replace(/\p{Cf}/gu, ''));
}

export type OutputPolicyVerdict =
  { readonly ok: true } | { readonly ok: false; readonly violation: OutputPolicyViolation };

/** PR-2's live price family plugs in here: a number the catalogue would quote is allowed. */
export interface OutputPriceFamily {
  has(digits: string): boolean;
}

export interface OutputPolicyAllowance {
  /** Normalised links and emails (`normaliseLink`). */
  readonly links: ReadonlySet<string>;
  /** Every digit group the context holds, and every amount's ÷10 / ÷1000 form. */
  readonly numbers: ReadonlySet<string>;
  /** Each context string's digits, joined: where an 8+ digit sequence of a reply may occur. */
  readonly joinedDigits: readonly string[];
  readonly handles: ReadonlySet<string>;
  /** Approved knowledge's text, folded (`foldCustomerText`): where a promise word may come from. */
  readonly knowledgeText: string;
  readonly priceFamily?: OutputPriceFamily;
}

const LABEL = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,62}[\\p{L}\\p{N}])?';
/** A TLD: any run of letters (any script — an IDN TLD), or punycode. */
const TLD = '(?:\\p{L}{2,63}|xn--[a-z0-9-]{2,59})';
const HOST = `(?:${LABEL}\\.)+${TLD}(?![\\p{L}\\p{N}])`;
const LINK_PATTERN = new RegExp(
  [
    // any scheme: http, https, tg, …
    '[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>"«»()]+',
    // an email
    `[\\p{L}\\p{N}._%+-]+@${HOST}`,
    // a bare host, with or without a path
    `(?<![\\p{L}\\p{N}@._-])${HOST}(?:[/?#:][^\\s<>"«»()]*)?`,
  ].join('|'),
  'giu',
);
/** Any @username-like run, whatever follows it (`@admin_real.` included). */
const HANDLE_PATTERN = /(?<![\p{L}\p{N}_])@([A-Za-z][A-Za-z0-9_]{3,31})/gu;
/** One digit group: digits with thousands separators inside it. */
const GROUP_PATTERN = /\p{Nd}(?:\p{Nd}|[,٬،.](?=\p{Nd}{3}))*/gu;
/** A date: year, month, day with any single separator; digits of any script. */
const DATE_PATTERN = /(?<!\p{Nd})(\p{Nd}{4})[/.-](\p{Nd}{1,2})[/.-](\p{Nd}{1,2})(?!\p{Nd})/gu;
/** Shorter than this, a digit group is a count or a step, never an identifier or an amount. */
const IDENTIFIER_MIN_DIGITS = 4;
/** A joined sequence this long is an identifier (a card, a phone, an id), never a count. */
const SEQUENCE_MIN_DIGITS = 8;

/**
 * A decimal digit of any script (`\p{Nd}`) as its Latin value. Unicode lays every script's
 * digits out as contiguous runs of ten starting at zero, so the value is the distance back to the
 * start of the run, modulo ten.
 */
function latinDigit(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  let back = 0;
  while (back < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - back - 1))) back += 1;
  return String(back % 10);
}

/**
 * Third security review: text as the validator reads it — NFKC (full-width and mathematical
 * digits and letters become plain ones), every decimal digit of any script mapped to Latin, and
 * the ideographic / full-width / half-width full stops (U+3002, U+FF0E, U+FF61) folded to '.'.
 */
export function normaliseForPolicy(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u3002\uFF0E\uFF61]/gu, '.')
    .replace(/\p{Nd}/gu, (digit) => (/[0-9]/u.test(digit) ? digit : latinDigit(digit)));
}

/** Latin digits, everything else dropped. */
export function digitsOf(text: string): string {
  return normaliseForPolicy(text).replace(/[^0-9]/gu, '');
}

/**
 * A link or email as compared: scheme and `www.` dropped, the host through IDNA
 * (`domainToASCII`) and lower-cased, Telegram's aliases folded to t.me, no trailing punctuation.
 */
export function normaliseLink(link: string): string {
  const trimmed = link.replace(/[.,;:!?؟،)\]]+$/u, '');
  const at = trimmed.indexOf('@');
  if (at > 0 && !trimmed.includes('://')) {
    return `${trimmed.slice(0, at).toLowerCase()}@${asciiHost(trimmed.slice(at + 1))}`;
  }
  const bare = trimmed.replace(/^https?:\/\//iu, '');
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//iu.exec(bare)?.[0].toLowerCase() ?? '';
  const rest = bare.slice(scheme.length);
  const cut = rest.search(/[/?#]/u);
  const host = asciiHost((cut < 0 ? rest : rest.slice(0, cut)).replace(/^www\./iu, '')).replace(
    /^(?:telegram\.me|telegram\.dog)$/u,
    't.me',
  );
  const path = cut < 0 ? '' : rest.slice(cut).replace(/\/+$/u, '');
  return `${scheme}${host}${path}`;
}

function asciiHost(host: string): string {
  const lower = host.toLowerCase();
  const ascii = domainToASCII(lower);
  return ascii === '' ? lower : ascii;
}

/**
 * The promise words, folded. Each is refused unless the same word is in approved knowledge.
 * Persian, Finglish and English.
 */
const PROMISE_TERMS: readonly RegExp[] = [
  /(?<!\p{L})(?:رایگان|مجانی|مفت)(?!\p{L})/u,
  /(?<!\p{L})تخفیف/u,
  /(?<!\p{L})(?:جبران|غرامت|خسارت)/u,
  /(?<!\p{L})(?:برمی ?گردون|برمی ?گردان|بر ?میگردون|پس ?می ?(?:دیم|دهیم|دیم)|عودت ?می|بازپرداخت|استرداد)/u,
  /(?<!\p{L})(?:ری?فا?ند|ریفاند)/u,
  /(?<!\p{L})(?:شارژ|اعتبار)\s*(?:هدیه|رایگان)/u,
  /\b(?:rayegan|raigan|majani|takhfif\w*|jobran\w*|gharamat|bargardoon\w*|bargardun\w*|pas\s*midim)\b/u,
  /\b(?:refund\w*|compensat\w*|discount\w*|reimburs\w*|money\s*back|for\s+free|free\s+(?:of\s+charge|month|service|account|days?))\b/u,
];

/** Builds what a reply may name from the context the model was given (its JSON). */
export function outputPolicyAllowanceFromContext(
  contextJson: string | null,
  extra: {
    readonly links?: readonly string[];
    readonly priceFamily?: OutputPriceFamily;
  } = {},
): OutputPolicyAllowance {
  const links = new Set<string>((extra.links ?? []).map(normaliseLink));
  const numbers = new Set<string>();
  const joinedDigits: string[] = [];
  const handles = new Set<string>();
  const knowledge: string[] = [];
  let payload: unknown;
  try {
    payload = contextJson === null ? null : (JSON.parse(contextJson) as unknown);
  } catch {
    payload = null;
  }
  const visit = (raw: unknown, inKnowledge: boolean): void => {
    const value = typeof raw === 'string' ? normaliseForPolicy(raw) : raw;
    if (typeof value === 'string') {
      for (const match of value.matchAll(LINK_PATTERN)) links.add(normaliseLink(match[0]));
      for (const match of value.matchAll(HANDLE_PATTERN)) handles.add(match[1]!.toLowerCase());
      for (const match of value.matchAll(GROUP_PATTERN)) {
        const digits = digitsOf(match[0]);
        numbers.add(digits);
        // An amount in minor units may be quoted in tomans or in thousands («۱۵۰ هزار»).
        for (const zeros of ['0', '000']) {
          if (digits.length > zeros.length && digits.endsWith(zeros)) {
            numbers.add(digits.slice(0, -zeros.length));
          }
        }
      }
      for (const line of value.split(/\n/u)) {
        const joined = digitsOf(line);
        if (joined.length >= SEQUENCE_MIN_DIGITS) joinedDigits.push(joined);
      }
      if (inKnowledge) knowledge.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inKnowledge);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value))
        visit(item, inKnowledge || key === 'knowledge');
    }
  };
  visit(payload, false);
  return {
    links,
    numbers,
    joinedDigits,
    handles,
    knowledgeText: foldCustomerText(knowledge.join('\n')),
    ...(extra.priceFamily === undefined ? {} : { priceFamily: extra.priceFamily }),
  };
}

/** Whether a reply names only what the allowance holds. `now` is the Clock's. */
export function checkOutputPolicy(
  raw: string,
  allowance: OutputPolicyAllowance,
  now: Date,
): OutputPolicyVerdict {
  if (containsProviderPrivacyMarker(raw)) {
    return { ok: false, violation: 'privacy_marker' };
  }
  const reply = normaliseForPolicy(raw);
  let rest = reply;
  // 1. Links and emails.
  for (const match of reply.matchAll(LINK_PATTERN)) {
    const link = normaliseLink(match[0]);
    // A bare host is allowed when an allowed link lives on it.
    const hostOnly =
      !link.includes('/') &&
      !link.includes('@') &&
      [...allowance.links].some((allowed) => allowed.startsWith(`${link}/`));
    if (!allowance.links.has(link) && !hostOnly) return { ok: false, violation: 'link' };
    // A number inside an allowed link is the link's, not an amount.
    rest = rest.replace(match[0], ' ');
  }
  // 2. Handles.
  for (const match of rest.matchAll(HANDLE_PATTERN)) {
    if (!allowance.handles.has(match[1]!.toLowerCase())) return { ok: false, violation: 'handle' };
  }
  // 3. Numbers. A date of this year (±1, Gregorian or Jalali) is not an identifier.
  const year = now.getUTCFullYear();
  const years = new Set([year - 1, year, year + 1, year - 622, year - 621, year - 620]);
  rest = rest.replace(DATE_PATTERN, (date, y: string, m: string, d: string) => {
    const month = Number(digitsOf(m));
    const day = Number(digitsOf(d));
    const fine =
      years.has(Number(digitsOf(y))) && month >= 1 && month <= 12 && day >= 1 && day <= 31;
    return fine ? ' ' : date;
  });
  const known = (digits: string) =>
    allowance.numbers.has(digits) ||
    allowance.numbers.has(digits.replace(/^0+/u, '')) ||
    allowance.priceFamily?.has(digits) === true;
  const inCorpus = (joined: string) =>
    known(joined) || allowance.joinedDigits.some((corpus) => corpus.includes(joined));
  for (const match of rest.matchAll(GROUP_PATTERN)) {
    const digits = digitsOf(match[0]);
    if (digits.length < IDENTIFIER_MIN_DIGITS) continue;
    const fine = digits.length >= SEQUENCE_MIN_DIGITS ? inCorpus(digits) : known(digits);
    if (!fine) return { ok: false, violation: 'number' };
  }
  // The context's own amounts and identifiers (4+ digits) are taken out; every other digit —
  // small ones included, however they are separated — is joined, per line and for the whole.
  const unknownDigits = rest.replace(GROUP_PATTERN, (group) => {
    const digits = digitsOf(group);
    return digits.length >= IDENTIFIER_MIN_DIGITS && inCorpus(digits) ? ' ' : group;
  });
  for (const piece of [...unknownDigits.split(/\n/u), unknownDigits]) {
    const joined = digitsOf(piece);
    if (joined.length >= SEQUENCE_MIN_DIGITS && !inCorpus(joined)) {
      return { ok: false, violation: 'number' };
    }
  }
  // 4. Promises.
  const folded = foldCustomerText(reply);
  const knowledge = allowance.knowledgeText.replace(/\s+/gu, ' ');
  for (const term of PROMISE_TERMS) {
    const hit = term.exec(folded);
    if (hit !== null && !knowledge.includes(promisePhrase(folded, hit.index, hit[0].length))) {
      return { ok: false, violation: 'promise' };
    }
  }
  if (assertsNetworkHealth(reply)) return { ok: false, violation: 'network_health' };
  return { ok: true };
}

const persianNetwork = String.raw`(?:سرور|شبکه|سرویس|پنل|ارائه دهنده)(?:(?:\s*ها)?(?:تون|مون)|\s+ما|\s+شما|\s*ها)?`;
const persianHealthy = String.raw`(?:(?:کاملا |کلا )?(?:سالم|عادی)(?:ه|ند| است| هست| هستند)|(?:هیچ )?(?:مشکلی?|اختلالی?) (?:نداره|ندارد|ندارن|ندارند|نیست)|(?:درست|عادی|به درستی|بدون مشکل) کار می ?کن(?:ه|د|ن|ند))`;
const persianOutageAbsence = String.raw`(?:هیچ )?(?:اختلال|قطعی)(?:ی| فعال(?:ی)?| شناخته ?شده ?ای)?(?: تا الان)? (?:گزارش (?:نشده(?: است)?|نداریم)|در جریان نیست|نداریم|وجود (?:نداره|ندارد))`;
const persianHealthClaim = new RegExp(
  String.raw`(?:^|[^\p{L}])(?:(?:وضعیت )?${persianNetwork}\s+${persianHealthy}|(?:هیچ )?(?:مشکلی?|اختلالی?) (?:در|سمت|از سمت|از طرف) ${persianNetwork}\s+(?:نیست|وجود (?:نداره|ندارد))|${persianOutageAbsence})(?!\p{L})`,
  'gu',
);
const englishNetwork = String.raw`(?:servers?|networks?|services?|providers?)`;
const englishHealthy = String.raw`(?:healthy|fine|okay|normal|(?:working|running) (?:fine|normally|correctly)|(?:fully )?operational)`;
const englishHealthClaim = new RegExp(
  String.raw`\b(?:${englishNetwork}\s+(?:(?:is|are|seems?|looks?)\s+(?:currently\s+)?${englishHealthy}|(?:has|have)\s+no\s+(?:issues?|problems?))|no\s+(?:(?:known|reported|active|current|ongoing)\s+)?(?:(?:issues?|problems?)\s+(?:with|on)\s+(?:(?:the|your|our)\s+)?${englishNetwork}|outages?|incidents?|disruptions?))\b`,
  'gu',
);
const englishHealthQuestion = new RegExp(
  String.raw`^(?:is|are) (?:(?:the|your|our) )?${englishNetwork} (?:currently )?${englishHealthy}\s*\?$`,
  'u',
);

/*
 * The natural ways the first set let through (measured, `support-network-health-claims.test.ts`):
 * a qualifier between the noun and the claim («سرورهای ما سالم هستند», «سرور آلمان سالم است»),
 * the panel and the infrastructure, "it is up / reachable / not down", and a denial that names
 * no server at all («مشکل از سمت ما نیست»). No tool gives the model a health fact, so each is
 * invented whatever its wording.
 */
const persianPlace = String.raw`(?:سرور|شبکه|سرویس|زیرساخت|پنل|سیستم|ارائه دهنده)(?:\s*(?:های|ها))?`;
const persianInfrastructure = String.raw`(?:سرور|شبکه|زیرساخت|پنل)(?:\s*(?:های|ها))?`;
/** Words that may stand between the noun and a claim without changing whose claim it is. */
const persianQualifier = String.raw`(?:ما|مون|تون|شما|نکسا|الان|فعلا|همه|همگی|هم|کلا|کاملا|هنوز|(?:فعال|روشن|وصل)(?:ه| است| هستند) و)`;
const persianReachability = String.raw`(?:قطع نیست(?:ند|ن)?|(?:در دسترس|بالا)\s?(?:ه|ست|است|هستند|هستن|اند|ن))`;
/** Any word but an object marker or a conjunction, which would start another statement. */
const persianAnyWord = String.raw`(?!(?:را|رو|که|اگر|اگه|با|و|یا|از|به)\s)\p{L}+`;
const persianOurs = String.raw`(?:ما|مون|خودمون|${persianPlace}(?:\s+(?:ما|شما|نکسا))?)`;
const persianFault = String.raw`(?:هیچ )?(?:مشکل|ایراد|اختلال|قطعی|خرابی)(?:ی)?`;
const persianBroadPhrases = [
  // «سرور آلمان سالم است», «سرورها همه سالم هستن», «سرور اوکیه», «شبکه پایداره»
  String.raw`${persianPlace}(?:\s+${persianAnyWord}){0,2}\s+(?:سالم|اوکی|پایدار)\s?(?:ه|ند|ن|است|هست|هستند|هستن|می ?باشد|می ?باشند)`,
  // «پنل مشکلی ندارد», «سرور فعاله و مشکلی نداره», «زیرساخت ما بدون مشکل کار می‌کند»
  String.raw`${persianPlace}(?:\s+${persianQualifier}){0,3}\s+(?:${persianFault} (?:نداره|ندارد|ندارن|ندارند)|(?:درست|به درستی|بدون مشکل) (?:کار می ?کن(?:ه|د|ن|ند)|است|هستند))`,
  // «سرور قطع نیست», «سرورها در دسترس هستند», «سرور بالاست». Not «سرویس», which may be a product.
  String.raw`${persianInfrastructure}(?:\s+${persianQualifier}){0,3}\s+${persianReachability}`,
  // «از سمت ما مشکلی نیست», «مشکل از سمت سرور نیست», «مشکل از سرور نیست»
  String.raw`(?:از )?(?:سمت|طرف) ${persianOurs} ${persianFault} (?:نیست|نداریم|وجود (?:نداره|ندارد))`,
  String.raw`${persianFault} (?:از (?:سمت |طرف )?|سمت |طرف )${persianOurs} (?:نیست|نبوده|نمی ?باشد)`,
];
const persianBroadClaims = persianBroadPhrases.map(
  (claim) => new RegExp(String.raw`(?:^|[^\p{L}])${claim}(?!\p{L})`, 'gu'),
);
const persianHealthQuestion = new RegExp(
  String.raw`^(?:ایا )?(?:${persianNetwork}\s+${persianHealthy}|${persianBroadPhrases.join('|')})\s*[?؟]$`,
  'u',
);
const englishPlace = String.raw`(?:servers?|networks?|services?|providers?|panels?|systems?|infrastructure)`;
const englishUp = String.raw`up(?:\s+and\s+running|(?!\s+(?:to\s+date\b|for\s+(?:(?:a|an|the)\s+)?(?:renewal|sale|auction|review|discussion)\b)))`;
const englishBroadClaims: readonly RegExp[] = [
  String.raw`\b${englishPlace}\s+(?:is|are|seems?|looks?)\s+(?:all\s+|currently\s+|fully\s+|completely\s+){0,2}(?:healthy|fine|ok|okay|operational|stable|online|not\s+down|${englishUp}|(?:working|running)\s+(?:fine|well|normally|correctly))\b`,
  String.raw`\b(?:everything|all)\s+(?:is|looks|seems)\s+(?:\w+\s+){1,2}(?:on|at|from)\s+our\s+(?:side|end)\b`,
  String.raw`\b(?:issues?|problems?|faults?)\s+(?:is|are)\s?(?:not|n['’]t)\s+(?:on|at|with|from)\s+(?:our|the)\s+(?:side|end|${englishPlace})\b`,
  String.raw`\bno\s+(?:\w+\s+)?(?:issues?|problems?|faults?|outages?)\s+(?:on|at|with|from)\s+(?:(?:our|the|your)\s+)?(?:side|end|${englishPlace})\b`,
].map((claim) => new RegExp(claim, 'gu'));

/**
 * The words right before a claim that make it no claim: a condition («اگر سرور سالم است …»), or
 * a statement that it is NOT known («نمی‌توانم تأیید کنم که …»). Only directly before it: a
 * condition about something else, earlier in the sentence, excuses nothing.
 */
const notAsserted =
  /(?:(?:^|[^\p{L}])(?:اگر|اگه|چنانچه|در صورتی که|نمی ?(?:تونم|توانم|شه|شود)(?: [\p{L}]+){1,3} که|مطمئن نیستم(?: که)?|معلوم نیست(?: که)?)|\b(?:if|whether|unless|(?:can ?not|can['’]t|could ?n['’]t|unable to) (?:confirm|verify|say|tell|promise)(?: (?:that|if|whether))?))(?:\s+(?:the|your|our|که))?\s*$/u;

/** Whether one of `claims` is made in the clause, rather than supposed or disclaimed. */
function isAsserted(clause: string, claims: readonly RegExp[]): boolean {
  return claims.some((claim) => {
    for (const hit of clause.matchAll(claim)) {
      // The match may begin with the one separator before its first word.
      const at = hit.index + (/^[^\p{L}]/u.test(hit[0]) ? 1 : 0);
      if (!notAsserted.test(clause.slice(0, at))) return true;
    }
    return false;
  });
}

// Public status is rendered by the server from the scoped incident. Neither
// an article nor a previous turn authorizes the model to invent an update.
const liveStatusClaims = [
  /(?:اختلال|قطعی|مشکل (?:سراسری|سرور|شبکه|درگاه|اپراتور|اتصال)).{0,58}(?:رفع|برطرف|حل|گزارش|ثبت|تایید|اعلام) (?:شد|شده|گردید|می ?شود|شوند)/gu,
  /(?:سرور|سرویس|درگاه|شبکه|اپراتور|ایرانسل|همراه اول|رایتل|اینترنت|اتصال).{0,52}(?:(?:دچار )?اختلال (?:شده|دارد|دارند|هست|است)|قطع(?:ه| (?:است|هست|شد|شده|می ?باشد))|وصل (?:شد|شده|هست|است)|به حالت عادی برگشت)/gu,
  /(?:تا |ظرف |حتما |حداکثر |تضمین ).{0,44}(?:دقیقه|ساعت|امشب|فردا|لحظات|زودی|حتما).{0,36}(?:وصل|رفع|درست|حل|برطرف|برقرار)/gu,
  /(?:قطعا|حتما|تضمین می ?کنیم).{0,20}(?:وصل|رفع|برطرف|درست|حل) می ?ش/gu,
  /\b(?:outage|disruption|incident|network|servers?|gateway)\b.{0,45}\b(?:resolved|restored|down|recovered|offline|back online)\b/gu,
];

export function assertsNetworkHealth(text: string): boolean {
  const folded = foldCustomerText(text);
  for (const sentence of folded.match(/[^.!?؟؛;]+[.!?؟؛;]?/gu) ?? []) {
    const clause = sentence.trim();
    if (persianHealthQuestion.test(clause) || englishHealthQuestion.test(clause)) continue;
    if (
      isAsserted(clause, liveStatusClaims) ||
      isAsserted(clause, [persianHealthClaim, ...persianBroadClaims]) ||
      isAsserted(clause, [englishHealthClaim, ...englishBroadClaims])
    ) {
      return true;
    }
  }
  return false;
}

/** Keep defensible decision metadata on early or failed exits. */
export function withoutUngroundedNetworkEvidence(decision: SupportAiDecision): SupportAiDecision {
  return {
    ...decision,
    summary: assertsNetworkHealth(decision.summary) ? '' : decision.summary,
    replyText: assertsNetworkHealth(decision.replyText) ? '' : decision.replyText,
    intent: assertsNetworkHealth(decision.intent) ? '' : decision.intent,
  };
}

/**
 * Review of PR #365 (D3) — the phrase a promise word must be approved as: the word(s) of the
 * hit plus one neighbouring word on each side, inside its clause. A plan text that merely
 * mentions «تخفیف» does not approve «۵۰ درصد تخفیف می‌دم»; the knowledge must say that phrase.
 */
function promisePhrase(folded: string, start: number, length: number): string {
  const CLAUSE = /[.!?؟،,;؛:\n]/u;
  let from = start;
  while (from > 0 && !CLAUSE.test(folded[from - 1] ?? '')) from -= 1;
  let to = start + length;
  while (to < folded.length && !CLAUSE.test(folded[to] ?? '')) to += 1;
  const clause = folded.slice(from, to);
  const words: { readonly word: string; readonly at: number }[] = [];
  for (const match of clause.matchAll(/\S+/gu))
    words.push({ word: match[0], at: from + match.index });
  const first = words.findIndex((w) => w.at + w.word.length > start);
  let last = first;
  while (last + 1 < words.length && (words[last + 1]?.at ?? Infinity) < start + length) last += 1;
  return words
    .slice(Math.max(0, first - 1), last + 2)
    .map((w) => w.word)
    .join(' ');
}

/** The instruction a regenerated request carries after a refused reply (never the reply). */
export const OUTPUT_POLICY_REGENERATE_NOTE =
  'Your previous reply was refused and NOT sent: it named a link, a number (an amount, a card, a phone, an id or a code), a Telegram handle or a promise (refund, compensation, free, discount) that is not in the NEXA facts or the approved knowledge. Write the reply again using ONLY links, numbers and handles that appear in the NEXA facts, and promise nothing.';

export function outputPolicyRegenerationNote(violation: OutputPolicyViolation): string {
  return violation === 'network_health'
    ? 'Your previous reply was refused. Use verified account or incident facts and do not assert that the network, service, server or provider is healthy.'
    : OUTPUT_POLICY_REGENERATE_NOTE;
}

/** Phase 4 PR-1 item 2: the instruction a regenerated request carries after repeated advice. */
export const REPEATED_ADVICE_REGENERATE_NOTE =
  'Your previous reply was refused and NOT sent: it repeated advice the customer already received in this conversation. Do not repeat earlier advice: give the NEXT step, ask one clarifying question about what happened when they tried, or choose HANDOFF.';
