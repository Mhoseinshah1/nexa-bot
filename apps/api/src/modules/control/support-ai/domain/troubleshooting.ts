import { adviceKey } from './advice-key.js';
import { UNLIMITED_TRAFFIC_BYTES, type SupportTroubleshootingEvidence } from '@nexa/contracts';
import {
  knowledgePlatformInText,
  matchingErrorSignature,
  type KnowledgeRankInput,
} from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';
import {
  serviceDisplayStatus,
  type ServiceStatusFacts,
} from '../../../commerce/provisioning/domain/service-display-status.js';

type EpisodeSymptom = NonNullable<SupportTroubleshootingEvidence['symptom']>;
type EpisodeNetwork = NonNullable<SupportTroubleshootingEvidence['network']>;

const symptomTerms = {
  NO_CONNECT: /(?:وصل نمیش(?:ه|ود)|اتصال برقرار نمیشود|cannot connect|can’t connect)/u,
  NO_TRAFFIC: /(?:وصل میش(?:ه|ود) ولی اینترنت ندارم|connected but no internet)/u,
  ONE_DESTINATION: /(?:بعضی سایتها باز نمیش(?:ه|ود)|only some sites)/u,
  SLOW: /(?:سرعت (?:کم|پایین)|خیلی کند|very slow|slow connection)/u,
  DISCONNECTS: /(?:مدام قطع|مرتب قطع|قطع و وصل|باز(?:م| هم) قطع میش(?:ه|ود)|keeps disconnecting)/u,
  IMPORT_FAILED: /(?:وارد نمیش(?:ه|ود)|اضافه نمیش(?:ه|ود)|cannot import|import failed)/u,
  APP_ERROR: /(?:خطای برنامه|ارور برنامه|app error)/u,
} satisfies Partial<Record<EpisodeSymptom, RegExp>>;

const networkTerms = {
  CELLULAR: /(?:دیتای موبایل|اینترنت همراه|mobile data|cellular)/u,
  WIFI: /(?:وای[ -]?فای|wi[ -]?fi)/u,
  WIRED: /(?:کابل شبکه|اترنت|ethernet)/u,
} satisfies Record<EpisodeNetwork, RegExp>;

/** A positive, explicit service designation. It identifies a local lookup, never a provider fact. */
export function namedTroubleshootingService(text: string): string | null {
  if (text.length > 200) return null;
  const normalized = normalizePersian(text).replace(/\s+/gu, ' ').trim();
  if (/[؟?«»“”"]|(?<![\p{L}\p{N}_])(?:اگه|اگر|فرض|if|unless)(?![\p{L}\p{N}_])/u.test(normalized))
    return null;
  const match =
    /^(?:(?:نام|شناسه) سرویس(?: من)?(?: است)?[ :]+(?<standalone>[a-z0-9][a-z0-9._-]{2,63})|سرویس (?<symptomTarget>[a-z0-9][a-z0-9._-]{2,63}) (?<symptom>.+))$/u.exec(
      normalized,
    );
  const target = match?.groups?.standalone ?? match?.groups?.symptomTarget;
  if (target === undefined) return null;
  // A trailing period in a standalone designation could be sentence punctuation or a Mirza name.
  if (match?.groups?.standalone !== undefined) return target.endsWith('.') ? null : target;
  const symptom = match?.groups?.symptom;
  return symptom !== undefined &&
    !/(?<![\p{L}\p{N}_])(?:سرویس|نیست|نه|بجز|به جز|نمیخواهم|نمیخوام|not|wrong service)(?![\p{L}\p{N}_])/u.test(
      symptom,
    ) &&
    Object.values(symptomTerms).some((term) => term.test(symptom))
    ? target
    : null;
}

/** An explicit service designation is resolved locally, even when live diagnostics are off. */
export function privateTroubleshootingDesignations(
  transcript: readonly { readonly origin: string; readonly text: string | null }[],
): string[] {
  return transcript.flatMap(({ origin, text }) => {
    if (origin !== 'INBOUND' || text === null) return [];
    const name = namedTroubleshootingService(text) ?? withdrawnTroubleshootingService(text);
    return name === null ? [] : [name];
  });
}

export function withdrawnTroubleshootingService(text: string): string | null {
  if (text.length > 200) return null;
  const normalized = normalizePersian(text).replace(/\s+/gu, ' ').trim();
  if (/[؟?«»“”"]/u.test(normalized)) return null;
  return (
    /^سرویس (?<target>[a-z0-9][a-z0-9._-]{2,63}) (?:مورد نظر من نیست|منظورم نیست|مال من نیست)(?=$|\s|[،؛.!])/u.exec(
      normalized,
    )?.groups?.target ?? null
  );
}

/** An explicit unresolved target cannot turn into a selection when the catalogue changes. */
export function hasUnresolvedTroubleshootingTarget(
  evidence: SupportTroubleshootingEvidence,
): boolean {
  return (
    evidence.ownedServiceChoices === 'NONE' && evidence.shadowAssessment?.next === 'CHOOSE_SERVICE'
  );
}

/** Projects only bounded structured observations. Approved errors are local references. */
export function observeTroubleshootingTurn(
  prior: SupportTroubleshootingEvidence,
  input: {
    readonly latestCustomerText: string;
    readonly customerAt?: Date;
    /** Supplied only when the channel proves the answer follows this particular delivered step. */
    readonly expectedStep?: Pick<
      NonNullable<SupportTroubleshootingEvidence['steps']>[number],
      'articleId' | 'revision' | 'number' | 'recordedAt'
    >;
    readonly clientApps: readonly { readonly id: string; readonly displayName: string }[];
    readonly approvedArticles: readonly (Pick<KnowledgeRankInput, 'portableMetadata'> & {
      readonly id: string;
      readonly revision: number;
    })[];
  },
): SupportTroubleshootingEvidence {
  if (input.latestCustomerText.length > 1_500) return prior;
  const text = normalizePersian(input.latestCustomerText).replace(/\s+/gu, ' ').trim();
  // A comparison, quoted manual text or question is not positive evidence about this device.
  if (/[؟?«»“”"]|^(?:can|could|do|does|is|are|why|how|ایا)(?!\p{L})/u.test(text)) return prior;
  const explicitlyNegated = /(?<!\p{L})(?:نه|نیست|not|don['’]t|doesn['’]t|isn['’]t)(?!\p{L})/u.test(
    text,
  );
  const platform = explicitlyNegated ? undefined : knowledgePlatformInText(text);
  const network = explicitlyNegated ? undefined : uniqueMatch(networkTerms, text);
  const symptom = explicitlyNegated ? undefined : uniqueMatch(symptomTerms, text);
  const namedApps = explicitlyNegated
    ? []
    : input.clientApps.filter(({ displayName }) => {
        const name = normalizePersian(displayName).replace(/\s+/gu, ' ').trim();
        if (name.length < 3 || name.length > 120) return false;
        const literal = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        return new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, 'u').test(text);
      });
  const app = namedApps.length === 1 ? namedApps[0] : undefined;
  const changedPlatform =
    platform !== undefined && prior.platform !== undefined && prior.platform !== platform;
  const existing = changedPlatform ? {} : prior;
  const errorReferences = [...(existing.errorReferences ?? [])];
  for (const article of input.approvedArticles) {
    if (errorReferences.length >= 8) break;
    const signature = matchingErrorSignature(article, text);
    if (signature === undefined) continue;
    const ordinal = article.portableMetadata?.errorSignatures?.indexOf(signature) ?? -1;
    if (ordinal < 0 || ordinal > 7) continue;
    if (
      !errorReferences.some(
        (entry) =>
          entry.articleId === article.id &&
          entry.ordinal === ordinal &&
          entry.revision === article.revision,
      )
    )
      errorReferences.push({ articleId: article.id, ordinal, revision: article.revision });
  }
  const confirmedApp = app?.id ?? existing.clientAppId;
  const steps = observedStepResult(existing.steps, input.customerAt, text, input.expectedStep);
  return {
    ...existing,
    ...(platform === undefined ? {} : { platform }),
    ...(network === undefined ? {} : { network }),
    ...(symptom === undefined ? {} : { symptom }),
    ...(confirmedApp === undefined ? {} : { clientAppId: confirmedApp }),
    ...(errorReferences.length === 0 ? {} : { errorReferences }),
    ...(steps === undefined ? {} : { steps }),
  };
}

type ObservedStep = NonNullable<SupportTroubleshootingEvidence['steps']>[number];

/** An adjacent delivered message must uniquely match a step in the current approved revision. */
export function deliveredTroubleshootingStep(
  advice: { readonly text: string; readonly at: Date; readonly author: ObservedStep['author'] },
  articles: Parameters<typeof observeTroubleshootingTurn>[1]['approvedArticles'],
): ObservedStep | null {
  const fold = (text: string) => normalizePersian(text).replace(/\s+/gu, ' ').trim();
  if (advice.text.length > 600) return null;
  const text = fold(advice.text);
  if (text.length < 12) return null;
  let match: ObservedStep | null = null;
  for (const article of articles) {
    for (const step of article.portableMetadata?.steps ?? []) {
      if (text !== fold(step.text)) continue;
      if (match !== null) return null;
      match = {
        articleId: article.id,
        revision: article.revision,
        number: step.no,
        author: advice.author,
        result: 'UNKNOWN',
        recordedAt: advice.at.toISOString(),
      };
    }
  }
  return match;
}

function observedStepResult(
  steps: SupportTroubleshootingEvidence['steps'],
  customerAt: Date | undefined,
  text: string,
  expected: Parameters<typeof observeTroubleshootingTurn>[1]['expectedStep'],
): SupportTroubleshootingEvidence['steps'] {
  if (steps === undefined) return steps;
  const last = steps.at(-1);
  if (
    last === undefined ||
    last.result !== 'UNKNOWN' ||
    expected === undefined ||
    expected.articleId !== last.articleId ||
    expected.revision !== last.revision ||
    expected.number !== last.number ||
    expected.recordedAt !== last.recordedAt ||
    customerAt === undefined ||
    !(customerAt.getTime() > Date.parse(last.recordedAt))
  )
    return steps;
  const result = recordedTroubleshootingStepResult(text);
  return result === null ? steps : [...steps.slice(0, -1), { ...last, result }];
}

/** A customer's direct answer to previously delivered advice. No sentiment inference. */
export function recordedTroubleshootingStepResult(text: string): 'FAILED' | 'WORKED' | null {
  if (text.length > 1500) return null;
  const response = normalizePersian(text)
    .replace(/\s+/gu, ' ')
    .replace(/[.!]+$/u, '')
    .trim();
  if (
    /^(?:نشد|درست نشد|وصل نشد|هنوز وصل نمی ?ش(?:ه|ود|م)|باز(?:م| هم) قطع میش(?:ه|ود)|(?:هنوزم?|بازم|باز هم) قطع(?:ه| است)?|مشکل پابرجا(?:ست| است)|(?:bazam|hanuz|hanooz) (?:ghat[e3]?|qat[e3]?))$/u.test(
      response,
    )
  )
    return 'FAILED';
  return /^(?:شد|(?:الان |مال من )?(?:درست|حل) شد|وصل شد|کار کرد)$/u.test(response)
    ? 'WORKED'
    : null;
}

/** Match only sufficiently specific advice the records show the customer tried. */
export function repeatsFailedAdvice(proposed: string, previous: string): boolean {
  if (proposed.length > 1_500 || previous.length > 1_500) return false;
  const prior = adviceKey(previous);
  return prior.length >= 12 && adviceKey(proposed) === prior;
}

function uniqueMatch<Key extends string>(catalogue: Record<Key, RegExp>, text: string) {
  const matches = (Object.keys(catalogue) as Key[]).filter((key) => catalogue[key].test(text));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Only account facts are derived here. Reachability and health require separate evidence. */
export function troubleshootingAccount(
  service: ServiceStatusFacts & { readonly missingOnPanelAt?: Date | null },
  maximumUsageAgeMs: number,
):
  | 'CURRENT_ACCOUNT'
  | 'UNKNOWN_USAGE'
  | 'MISSING_ON_PANEL'
  | Exclude<ReturnType<typeof serviceDisplayStatus>, 'ACTIVE'> {
  // A later provisioning observation can mark the service missing without
  // clearing the last usage counters. The stored absence wins.
  if (service.missingOnPanelAt != null) return 'MISSING_ON_PANEL';
  const staleUsage =
    service.trafficLimitBytes !== UNLIMITED_TRAFFIC_BYTES &&
    !troubleshootingUsageIsFresh(service.usageSyncedAt, service.now, maximumUsageAgeMs);
  const status = serviceDisplayStatus(staleUsage ? { ...service, usageSyncedAt: null } : service);
  if (status !== 'ACTIVE') return status;
  return staleUsage ? 'UNKNOWN_USAGE' : 'CURRENT_ACCOUNT';
}

export function troubleshootingUsageIsFresh(
  sampledAt: Date | null,
  now: Date,
  maximumUsageAgeMs: number,
): boolean {
  if (sampledAt === null || !Number.isFinite(maximumUsageAgeMs) || maximumUsageAgeMs <= 0)
    return false;
  const age = now.getTime() - sampledAt.getTime();
  return Number.isFinite(age) && age >= 0 && age <= maximumUsageAgeMs;
}

/** Ask one missing item. Current account facts never become a network-health assertion. */
export function nextTroubleshootingQuestion(input: {
  readonly linked: boolean;
  readonly needsServiceChoice: boolean;
  readonly evidence: SupportTroubleshootingEvidence;
  readonly visionEnabled: boolean;
}):
  | 'LINK_ACCOUNT'
  | 'CHOOSE_SERVICE'
  | 'PLATFORM'
  | 'APP'
  | 'SYMPTOM'
  | 'ERROR_TEXT'
  | 'SCREENSHOT'
  | null {
  if (!input.linked) return 'LINK_ACCOUNT';
  if (input.needsServiceChoice) return 'CHOOSE_SERVICE';
  const evidence = input.evidence;
  if (evidence.platform === undefined) return 'PLATFORM';
  if (evidence.clientAppId === undefined) return 'APP';
  if (evidence.symptom === undefined) return 'SYMPTOM';
  if (
    evidence.evidenceAsked !== undefined ||
    evidence.errorReferences?.some((entry) => entry.revision !== undefined) === true
  )
    return null;
  return input.visionEnabled &&
    (evidence.symptom === 'APP_ERROR' || evidence.symptom === 'IMPORT_FAILED')
    ? 'SCREENSHOT'
    : 'ERROR_TEXT';
}
