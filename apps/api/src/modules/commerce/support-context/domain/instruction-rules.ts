import type { SupportInstructionKind, SupportInstructionScope } from '@nexa/contracts';
import { answerScope } from './answer-scope.js';
import { normalizePersian } from './persian-text.js';
import { knowledgePlatformInText } from './knowledge-relevance.js';

/**
 * Confirmed support instructions as an answer sees them. Hard rules are enforced here, on
 * what is retrieved and on the finished text, so they hold whatever a model writes. A rule
 * never hides an open question: it can change an answer or send it to a person, not drop it.
 */
export interface ActiveRule {
  readonly id: string;
  readonly version: number;
  readonly kind: SupportInstructionKind;
  readonly body: string;
  readonly terms: readonly string[];
  readonly scope: SupportInstructionScope;
  readonly incidentId: string | null;
  readonly permanent: boolean;
  readonly createdAt: string;
}
export interface RuleSubject {
  /** What the customer wrote in this matter. */
  readonly text: string;
  readonly services: readonly {
    readonly product: string | null;
    readonly panel: string;
    readonly location: string | null;
  }[];
}

const folded = (text: string) =>
  ' ' +
  normalizePersian(text.replace(/[\u200b-\u200f]/gu, ' '))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim() +
  ' ';
const names = (text: string, terms: readonly string[]) => {
  const q = folded(text);
  const tight = q.replace(/\s+/gu, '');
  return terms.some((t) => {
    const term = folded(t);
    return q.includes(term) || (term.length > 7 && tight.includes(term.replace(/\s+/gu, '')));
  });
};

/** The topics a rule may be limited to, read from plain words when no model has run. */
const TOPIC_WORDS: Readonly<Record<string, RegExp>> = {
  SUBSCRIPTION_UPDATE: /(?:^| )(?:ساب|سابم|سابسکریپشن|اشتراک|اشتراکم|لینک|لینکم|sub)(?= |$)/u,
  APP_SETUP: /نصب|راه ?اندازی|برنامه|(?:^| )اپ(?= |$)/u,
  CONNECTION_TROUBLESHOOTING: /وصل|اتصال|قطع|کند|سرعت|کانکت|connect/u,
  PAYMENT_HOWTO: /پرداخت|واریز|درگاه/u,
};

/** Whether a rule speaks about this customer and matter. An unknown dimension is not a match. */
export function ruleApplies(rule: ActiveRule, subject: RuleSubject): boolean {
  const s = rule.scope;
  const q = folded(subject.text);
  const scope = answerScope(subject.text);
  const platform = knowledgePlatformInText(subject.text);
  if (s.networks.length && !scope.networks.some((n) => s.networks.includes(n))) return false;
  if (s.apps.length && !scope.apps.some((n) => s.apps.includes(n))) return false;
  if (s.countries.length && !scope.countries.some((n) => s.countries.includes(n))) return false;
  if (s.platforms.length && !(platform && s.platforms.includes(platform))) return false;
  if (s.topics.length && !s.topics.some((t) => TOPIC_WORDS[t]?.test(q))) return false;
  if (
    s.targets.length &&
    !subject.services.some((own) =>
      s.targets.some(
        ({ kind, ref }) =>
          (kind === 'PRODUCT' && own.product === ref.toLowerCase()) ||
          (kind === 'PANEL' && own.panel === ref.toLowerCase()) ||
          (kind === 'LOCATION' && own.location === ref.toLowerCase()),
      ),
    )
  )
    return false;
  return true;
}

const weight = (r: ActiveRule) =>
  (r.scope.targets.length ? 4 : 0) +
  [r.scope.networks, r.scope.platforms, r.scope.apps, r.scope.countries, r.scope.topics].filter(
    (d) => d.length,
  ).length;
/** More specific first, then a rule tied to an open incident, then the newest confirmed one. */
export function orderRules(rules: readonly ActiveRule[]): ActiveRule[] {
  return [...rules].sort(
    (a, b) =>
      weight(b) - weight(a) ||
      Number(b.incidentId !== null) - Number(a.incidentId !== null) ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

interface GuideText {
  readonly question: string;
  readonly answer: string;
}
/**
 * Removes approved articles a hard «پیشنهاد نده» rule contradicts. «برای ویندوز» removes the
 * Windows guide and leaves the Android one, whatever spelling of the name either uses.
 */
export function allowedByRules(
  entry: GuideText,
  rules: readonly ActiveRule[],
  customerText: string,
): boolean {
  return !rules.some((rule) => {
    if (rule.kind !== 'AVOID') return false;
    const text = entry.question + ' ' + entry.answer;
    if (!names(text, rule.terms)) return false;
    if (!rule.scope.platforms.length) return ruleScopeOpen(rule, customerText);
    const about = knowledgePlatformInText(text);
    if (about) return rule.scope.platforms.includes(about);
    const customer = knowledgePlatformInText(customerText);
    return customer !== undefined && rule.scope.platforms.includes(customer);
  });
}
function ruleScopeOpen(rule: ActiveRule, customerText: string): boolean {
  const scope = answerScope(customerText);
  return (
    (!rule.scope.networks.length || scope.networks.some((n) => rule.scope.networks.includes(n))) &&
    (!rule.scope.countries.length || scope.countries.some((n) => rule.scope.countries.includes(n)))
  );
}

/** The finished reply is checked again: a rule is a fact about what may be sent, not a hint. */
export function violatedRule(
  reply: string,
  rules: readonly ActiveRule[],
  customerText: string,
): ActiveRule | null {
  return (
    rules.find((rule) => {
      if (rule.kind !== 'AVOID' || !names(reply, rule.terms)) return false;
      if (!rule.scope.platforms.length) return ruleScopeOpen(rule, customerText);
      const named = knowledgePlatformInText(reply) ?? knowledgePlatformInText(customerText);
      return named !== undefined && rule.scope.platforms.includes(named);
    }) ?? null
  );
}

/** What a question asks about, and whether the customer already said it. */
export function alreadyAnswered(question: string, customerText: string): boolean {
  const q = folded(question);
  const scope = answerScope(customerText);
  if (/برنامه|(?: )اپ(?= )|نرم ?افزار/u.test(q)) return scope.apps.length > 0;
  if (/اپراتور|شبکه|اینترنت/u.test(q)) return scope.networks.length > 0;
  if (/سیستم ?عامل|گوشی|دستگاه|ویندوز/u.test(q))
    return knowledgePlatformInText(customerText) !== undefined;
  if (/خطا|ارور/u.test(q)) return errorTextIn(customerText);
  return false;
}
export const errorTextIn = (text: string) =>
  /خطا|ارور|error|timeout|تایم ?اوت|failed|handshake|unable|eof|reset/iu.test(
    normalizePersian(text),
  );

/** The one question a confirmed rule asks before any guidance, or null when it is known. */
export function firstQuestion(
  rules: readonly ActiveRule[],
  subject: RuleSubject,
  ownLines: readonly string[],
): ActiveRule | null {
  return (
    orderRules(rules).find(
      (rule) =>
        rule.kind === 'ASK_FIRST' &&
        ruleApplies(rule, subject) &&
        !alreadyAnswered(rule.body, subject.text) &&
        !ownLines.some((line) => folded(line).includes(folded(rule.body))),
    ) ?? null
  );
}

/** The sentences confirmed for this matter, most specific first and without repetition. */
export function sayLines(rules: readonly ActiveRule[], subject: RuleSubject): string[] {
  return [
    ...new Set(
      orderRules(rules)
        .filter((r) => r.kind === 'SAY' && r.incidentId === null && ruleApplies(r, subject))
        .map((r) => r.body),
    ),
  ].slice(0, 2);
}

/** Lines for the model. Preferences are labelled soft; nothing here is a fact to quote. */
export function ruleBriefing(rules: readonly ActiveRule[], subject: RuleSubject): string[] {
  return orderRules(rules)
    .filter((r) => r.kind === 'AVOID' || ruleApplies(r, subject))
    .slice(0, 12)
    .map((r) => {
      const where = [
        ...r.scope.platforms,
        ...r.scope.networks,
        ...r.scope.apps,
        ...r.scope.topics,
      ].join(', ');
      const hard = r.kind === 'PREFER' || r.kind === 'STYLE' ? 'PREFERENCE' : 'MUST';
      return `${hard} ${r.kind}${where ? ` (${where})` : ''}: ${r.body}`;
    });
}
