import type { IncidentMessages } from './incident-messages.js';
import {
  assistantAudienceSchema,
  PAYMENT_GATEWAY_PROVIDERS,
  isPublicCode,
  type IncidentTarget,
  type SupportAiDecision,
} from '@nexa/contracts';
import { answerScope } from './answer-scope.js';
import { normalizePersian } from './persian-text.js';
import { knowledgePlatformInText } from './knowledge-relevance.js';
import type { ActiveRule } from './instruction-rules.js';

export interface IncidentEvidence {
  readonly id: string;
  readonly version: number;
  readonly targets: readonly IncidentTarget[];
  readonly audience: unknown;
  readonly message: string;
  readonly start: string;
  readonly end: string | null;
  readonly resolved: string | null;
  readonly updated: string;
}
export interface OwnedService {
  readonly id: string;
  readonly panel: string;
  readonly product: string | null;
  readonly location: string | null;
  readonly label: string;
  /** Tenant/customer-bound selector, never the service login itself. */
  readonly selector?: string;
  /** What the service's own current card says. Stale usage never makes one exhausted. */
  readonly account?: 'EXPIRED' | 'EXHAUSTED' | null;
  /** Its window closed and it no longer serves. Considered only when nothing else is live. */
  readonly ended?: boolean;
}
export interface IncidentInputs {
  readonly incidents: readonly IncidentEvidence[];
  readonly services: readonly OwnedService[];
  readonly gateways: readonly { provider: string; code: string; order: string | null }[];
  /** Confirmed instructions in force now, read in the same statement as the incidents. */
  readonly rules?: readonly ActiveRule[];
}
export interface IncidentSnapshot {
  readonly customerId: string | null;
  readonly digest: string;
  readonly filter?: IncidentFilter;
}
export const RECENT_RESOLUTION_MS = 24 * 3600_000;

function matchesService(targets: readonly IncidentTarget[], service: OwnedService) {
  return (
    targets.length === 0 ||
    targets.some(
      ({ kind, ref }) =>
        (kind === 'LOCATION' && service.location === ref.toLowerCase()) ||
        (kind === 'PRODUCT' && service.product === ref.toLowerCase()) ||
        (kind === 'PANEL' && service.panel === ref.toLowerCase()),
    )
  );
}
function serviceRegions(label: string) {
  const regions = answerScope(label).countries;
  return regions.length
    ? regions
    : label
        .split(/[^A-Za-z]+/u)
        .filter((s) => s.length === 2)
        .map((s) => s.toUpperCase());
}
const overlaps = (expected: readonly string[], actual: readonly string[]) =>
  !expected.length || actual.some((x) => expected.includes(x));
// Keep only bounded, normalized selectors in the private job, never the customer's text.
// The same filter is used again even when there were no incidents at generation time.
export function incidentFilter(question: string, privateSelector?: (name: string) => string) {
  const query = normalizePersian(question);
  const words = query.split(/[^a-z0-9_]+/u).map((w) => w.toUpperCase());
  const providers = PAYMENT_GATEWAY_PROVIDERS.filter((g) => words.includes(g));
  const alias = /ناو ?پیمنت|now payments/u.test(query)
    ? 'NOWPAYMENTS'
    : /تون ?پیز|تن ?پیز|ton pays/u.test(query)
      ? 'TONPAYS'
      : /کارت به کارت|واریز دستی/u.test(query)
        ? 'MANUAL_TRANSFER'
        : /استارز|telegram stars/u.test(query)
          ? 'TELEGRAM_STARS'
          : /تترا ?پی/u.test(query)
            ? 'TETRAPAY'
            : /ریالیت/u.test(query)
              ? 'RIALIT'
              : /سنترال ?پی/u.test(query)
                ? 'CENTRALPAY'
                : null;
  const requested = [...new Set([...providers, ...(alias ? [alias] : [])])];
  const names = [
    ...query.matchAll(
      /(?:^|\s)(?:سرویس|service)(?: من)?(?: است)?[ :]+([a-z0-9][a-z0-9._-]{2,63})(?=$|[\s،؟?])/gu,
    ),
  ]
    .map((m) => m[1]!)
    .filter((name) => !answerScope(name).countries.length);
  const codes = words.filter(
    (w) => isPublicCode(w) && !requested.includes(w) && !names.includes(w.toLowerCase()),
  );
  const payment = /درگاه|پرداخت|فاکتور|gateway|pardakht/u.test(query) || requested.length > 0;
  return {
    scope: answerScope(question),
    platform: knowledgePlatformInText(query) ?? null,
    payment,
    requested,
    codes: payment ? codes.slice(0, 2) : [],
    service: !names.length
      ? null
      : names.length === 1 && privateSelector
        ? privateSelector(names[0]!)
        : 'ambiguous',
    connection:
      !query.trim() ||
      /اتصال|وصل|قطع|اختلال|مشکل شبکه|سرور|کانکت|کندی|اینترنت|کار نمیکن|connect|vasl|ghat|server/u.test(
        query,
      ),
  };
}
export type IncidentFilter = ReturnType<typeof incidentFilter>;
export function isFilter(o: unknown): o is IncidentFilter {
  if (!o || typeof o !== 'object') return false;
  const f = o as IncidentFilter;
  return (
    typeof f.connection === 'boolean' &&
    typeof f.payment === 'boolean' &&
    (f.service === null || typeof f.service === 'string') &&
    [f.scope?.countries, f.scope?.apps, f.scope?.networks, f.codes, f.requested].every(
      (a) => Array.isArray(a) && a.length <= 32 && a.every((v) => typeof v === 'string'),
    )
  );
}
export function unsafeIncidentText(text: string) {
  const folded = normalizePersian(text);
  // An incident proves the state of a service. It never proves a personal financial event.
  if (
    /(?:پرداخت|تراکنش|واریز|مبلغ|تسویه|بازپرداخت|شارژ|کیف پول|سفارش|وجه|فاکتور).{0,55}(?:موفق|تایید|انجام شد|ثبت شد|واریز|کسر شد|برگشت|عودت|دریافت شد|تسویه شد|شارژ شد)|(?:تایید|موفقیت|تسویه|عودت|واریز).{0,24}(?:پرداخت|فاکتور|تراکنش|مبلغ|سفارش|کیف پول)|(?:واریز|پرداخت|انتقال) (?:کنید|کنین|بزنید)|(?:payment|refund|deposit).{0,30}(?:successful|approved|received|confirmed|settled)/iu.test(
      folded,
    )
  )
    return true;
  return /https?:|@|رمز|کد ورود|شماره کارت|تضمین|حتما|قطعا|[0-9]+\s*(دقیقه|ساعت)|(?:تا |ظرف |حداکثر |بعد از ).{0,26}(?:دقیقه|ساعت|امشب|فردا|لحظات|زودی)|(?:برطرف|رفع|حل|وصل|برقرار|درست|عادی)\s*(?:شد|گردید|می ?ش|است|هست)|سالم|بدون مشکل|restored|resolved|online|\d+\s*(?:min|hour)/iu.test(
    normalizePersian(text),
  );
}
// ask() assigns the clarification inside a closure. The public result must also
// describe that branch when the initial null is narrowed by control-flow analysis.
type Clarification = keyof IncidentMessages['INCIDENT_QUESTIONS'];
interface IncidentSelection {
  readonly facts: readonly IncidentEvidence[];
  readonly clarify: Clarification | null;
  readonly pending: readonly Pick<IncidentEvidence, 'id' | 'version'>[];
  readonly isPayment: boolean;
  /** An open incident past its review time that this request matches. A person decides. */
  readonly overdue: readonly Pick<IncidentEvidence, 'id' | 'version'>[];
  /** The one matched service does not serve for its own reason, explained before any outage. */
  readonly account: 'EXPIRED' | 'EXHAUSTED' | null;
  readonly subjects: IncidentInputs['services'] | IncidentInputs['gateways'];
}

export function relevantIncidents(
  input: IncidentInputs,
  question: string | IncidentFilter,
  now: Date,
  limit: number,
): IncidentSelection {
  const filter = typeof question === 'string' ? incidentFilter(question) : question;
  const {
    scope,
    platform,
    payment: isPayment,
    connection: isConnection,
    requested,
    codes,
  } = filter;
  const live = input.services.filter((s) => s.ended !== true);
  const owned = filter.service
    ? input.services.filter((s) => s.selector === filter.service)
    : live.length
      ? live
      : input.services;
  const serviceSet =
    filter.service && owned.length !== 1
      ? []
      : owned.filter((s) => overlaps(scope.countries, serviceRegions(s.label)));
  const eligible = input.gateways.filter(
    (g) =>
      (!requested.length || requested.includes(g.provider)) &&
      (!codes.length || (codes.length === 1 && (g.code === codes[0] || g.order === codes[0]))),
  );
  const routes = [...new Set(eligible.map((g) => g.provider))];
  let clarify: Clarification | null = null;
  const facts: IncidentEvidence[] = [];
  const pending: Pick<IncidentEvidence, 'id' | 'version'>[] = [];
  const overdue: Pick<IncidentEvidence, 'id' | 'version'>[] = [];
  let account: 'EXPIRED' | 'EXHAUSTED' | null = null;
  // The reader orders active notices before resolutions. A pending question about a
  // current incident takes precedence over any older recovery for the same service.
  const ask = (row: IncidentEvidence, question: Clarification) => {
    if (!clarify) clarify = question;
    if (!row.resolved) pending.push({ id: row.id, version: row.version });
  };
  for (const row of input.incidents) {
    const resolved = row.resolved !== null;
    if (resolved && (pending.length || facts[0]?.resolved === null)) continue;
    if (
      resolved &&
      ((!isConnection && !isPayment) ||
        Date.parse(row.resolved!) <= now.getTime() - RECENT_RESOLUTION_MS)
    )
      continue;
    const parsed = assistantAudienceSchema.safeParse(row.audience);
    if (row.audience != null && !parsed.success) continue;
    const audience = parsed.data;
    const expires = audience
      ? Date.parse(audience.reviewAt)
      : Date.parse(row.updated) + RECENT_RESOLUTION_MS;
    if (
      audience &&
      ((scope.apps.length && !overlaps(audience.apps, scope.apps)) ||
        (scope.networks.length && !overlaps(audience.networks, scope.networks)) ||
        (audience.platform && platform && platform !== audience.platform))
    )
      continue;
    let clarification: Clarification | null = null;
    const hasGateway = row.targets.some((t) => t.kind === 'GATEWAY');
    if (isPayment) {
      if (!hasGateway || !row.targets.some((t) => t.kind === 'GATEWAY' && routes.includes(t.ref)))
        continue;
      if (routes.length !== 1 || requested.length > 1) {
        clarification = 'gateway';
      }
    } else {
      if (!isConnection) continue;
      const matching = serviceSet.filter(
        (s) =>
          matchesService(row.targets, s) &&
          overlaps(audience?.countries ?? [], serviceRegions(s.label)),
      );
      if (!matching.length) continue;
      if (serviceSet.length !== matching.length || scope.countries.length > 1) {
        clarification = 'service';
      }
      // An expired or used-up subscription explains itself, and no outage text replaces that.
      // Two subscriptions in different states are a question, never a guess.
      const ended = matching.filter((s) => s.account != null);
      if (!clarification && ended.length) {
        if (ended.length === matching.length) {
          account = ended[0]!.account!;
          break;
        }
        clarification = 'service';
      }
    }
    // An overdue active incident is still open. Neither its old claim nor the
    // resolution of a preceding incident is evidence of the current status.
    if (!resolved && expires <= now.getTime()) {
      if (clarification) ask(row, clarification);
      else {
        pending.push({ id: row.id, version: row.version });
        overdue.push({ id: row.id, version: row.version });
      }
      continue;
    }
    if (clarification) {
      ask(row, clarification);
      continue;
    }
    if (audience) {
      if (audience.networks.length && !scope.networks.length) {
        ask(row, 'network');
        continue;
      }
      if (audience.apps.length && !scope.apps.length) {
        ask(row, 'app');
        continue;
      }
      if (audience.platform && !platform) {
        ask(row, 'os');
        continue;
      }
    }
    facts.push(row);
    if (facts.length >= limit) break;
  }
  return {
    facts: account ? [] : facts,
    clarify: facts.length || account ? null : clarify,
    pending,
    isPayment,
    // A current, in-date notice answers the customer. Only without one is a person needed.
    overdue: facts.length || account ? [] : overdue,
    account,
    subjects: facts.length || clarify || account ? (isPayment ? eligible : serviceSet) : [],
  };
}

// Only server-selected text is eligible for a live notice. A resolution never asserts that
// the individual account is working, or reuses the superseded outage wording.
export function incidentDecision(
  messages: IncidentMessages,
  selection: ReturnType<typeof relevantIncidents>,
  question: string,
  /** Confirmed sentences of this incident, and of rules that fit this customer. */
  lines: readonly string[] = [],
): SupportAiDecision | undefined {
  const current = selection.facts[0];
  const resolved = current?.resolved != null;
  if (!question || (!current && !selection.clarify)) return undefined;
  const text = selection.clarify
    ? messages.INCIDENT_QUESTIONS[selection.clarify]
    : resolved
      ? selection.isPayment
        ? messages.GATEWAY_RECOVERY
        : messages.RECOVERY_MESSAGES.error
      : selection.isPayment
        ? messages.GATEWAY_PUBLIC_NOTICE
        : [current!.message, ...lines].join(' ');
  return {
    decision: selection.clarify ? 'ASK_CLARIFYING_QUESTION' : 'REPLY',
    replyText: text,
    topic: selection.isPayment ? 'PAYMENT_HOWTO' : 'CONNECTION_TROUBLESHOOTING',
    confidence: 'HIGH',
    factRefs: [],
    knowledgeRefs: [],
    ticketAction: 'NONE',
    summary: 'بررسی وضعیت مرتبط با پرسش مشتری',
    intent: 'پیگیری وضعیت',
  };
}
