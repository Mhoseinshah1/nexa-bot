import type { IncidentMessages } from '../domain/incident-messages.js';
import type { SupportAiDecision } from '@nexa/contracts';
import type { SupportIncidentFact } from './ports.js';
import {
  allowedByRules,
  errorTextIn,
  firstQuestion,
  ruleApplies,
  ruleBriefing,
  sayLines,
  violatedRule,
  type ActiveRule,
  type RuleSubject,
} from '../domain/instruction-rules.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  incidentDecision,
  incidentFilter,
  isFilter,
  unsafeIncidentText,
  type IncidentFilter,
  relevantIncidents,
  type IncidentSnapshot,
} from '../domain/incident-evidence.js';
import {
  userIdSchema,
  SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS,
  SUPPORT_CONTEXT_KNOWLEDGE_ANSWER_CHARS,
  neutralizeClientAppBareLinks,
  normalizeClientAppUrl,
  renderClientAppGuide,
  SUPPORT_CONTEXT_LIMITS,
  SUPPORT_KNOWLEDGE_LIMITS,
  supportContextPayloadSchema,
  supportKnowledgeVersionRefsSchema,
  type SupportKnowledgeRevisionRef,
  type SupportKnowledgeVersionRef as KnowledgeVersion,
  type Clock,
  type PaymentGatewayProvider,
  type Money,
  type SupportContextAddon,
  type SupportContextCatalogueEntry,
  type SupportContextClientApp,
  type SupportContextKnowledge,
  type SupportContextPayload,
  type SupportContextService,
  type TemplateKey,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { CustomerRecord, CustomerRepository } from '../../customers/application/ports.js';
import type { ServiceRecord } from '../../provisioning/application/ports.js';
import { ProvisioningService } from '../../provisioning/application/provisioning.service.js';
import { lastConnectionWire } from '../../provisioning/domain/last-seen.js';
import { serviceDisplayStatus } from '../../provisioning/domain/service-display-status.js';
import { ROUTE_NAME_KEYS } from '../../messaging/application/customer-screens.js';
import type {
  ClientAppRecord,
  ClientAppRepository,
} from '../../../control/client-apps/application/ports.js';
import type { ProvisionedServiceFacts } from '../../../control/client-apps/application/customer-service-facts.js';
import type { SupportFaqRepository } from '../../../control/support/application/ports.js';
import { detectSensitive } from '../../../control/support-knowledge/domain/scrubber.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import {
  DEFAULT_SUPPORT_PRESENTATION,
  accountFacts,
  aliasFor,
  type SupportFactFormatter,
  type SupportPresentation,
  clip,
  clipGuide,
  fitPayload,
  moneyOf,
  remainingTrafficBytes,
} from '../domain/support-context-payload.js';
import {
  selectRelevantKnowledge,
  knowledgeAudience,
  evidenceExcerpt,
  knowledgePlatformCompatible,
  prepareKnowledgeSnapshot,
  safeKnowledgePrefilterTerms,
  type KnowledgeQuery,
} from '../domain/knowledge-relevance.js';
import { KNOWLEDGE_CACHE_TENANT_BYTES, SupportKnowledgeCache } from './support-knowledge-cache.js';
import type { SupportCatalogue, SupportCatalogueReader } from './support-catalogue.js';
import type {
  KnowledgeArticleFact,
  SupportContextReader,
  SupportKnowledgeReader,
  SupportOrderFact,
  SupportPaymentFact,
  SupportServiceCardFact,
} from './ports.js';

export interface SupportContextBuilderDeps {
  readonly incidentMessages: IncidentMessages;
  readonly customers: Pick<CustomerRepository, 'findById'>;
  readonly services: Pick<ProvisioningService, 'supportServicesForCustomer'>;
  readonly reader: SupportContextReader;
  readonly clientApps: Pick<ClientAppRepository, 'list'>;
  /** B6: no longer read — client apps are not filtered by the customer's services. */
  readonly serviceFacts: Pick<ProvisionedServiceFacts, 'factsOf'>;
  readonly faqs: Pick<SupportFaqRepository, 'list'> & {
    activeForContextIds?(
      scope: TenantContext,
      ids: readonly string[],
    ): Promise<readonly SupportFaqFact[]>;
    prefilterForContext?(
      scope: TenantContext,
      terms: readonly string[],
      limit: number,
    ): Promise<readonly SupportFaqFact[]>;
    activeVersionsForContext?(
      scope: TenantContext,
      ids: readonly string[],
      tx?: unknown,
    ): Promise<ReadonlyMap<string, number>>;
  };
  /** TB8: approved, enabled support knowledge (ADR-0035 §1). */
  readonly knowledge: SupportKnowledgeReader;
  readonly settings: Pick<SettingsResolver, 'valueOf'>;
  readonly clock: Clock;
  /** Phase 4 PR-2: the bot's own money, traffic and date formatters, behind the domain's port. */
  readonly format: SupportFactFormatter;
  /**
   * Phase 4 PR-2: the live catalogue, priced at the checkout's boundary for this customer.
   * Absent (a unit test's fake): the payload carries no catalogue and no renewal prices.
   */
  readonly catalogue?: Pick<SupportCatalogueReader, 'forCustomer'>;
  /** Phase 4 PR-2: the tenant's zone and calendar, for `expiresOn`. Absent: Tehran, Jalali. */
  readonly presentation?: {
    presentationFor(scope: TenantContext): Promise<SupportPresentation>;
  };
}

/**
 * What one build produces: the payload a model may read, and — kept on the SERVER — what
 * each alias in it names. A later server-side tool resolves `S2` through `references`,
 * never through anything the model wrote, so a model cannot name a row it was not shown.
 */
export interface SupportContextBuild {
  readonly payload: SupportContextPayload;
  /** Existing scoped records give the paid boundary exact values to remove from free text. */
  readonly protectedValues?: () => readonly string[];
  /** Recheck the knowledge actually sent, with locks when in the final reply transaction. */
  readonly incidentSnapshot?: IncidentSnapshot;
  readonly incidentReply?: SupportAiDecision;
  readonly care?: SupportCare;
  readonly knowledgeStillCurrent?: (tx?: unknown) => Promise<boolean>;
  readonly knowledgeVersions?: readonly KnowledgeVersion[];
  readonly knowledgeArticleRevisions?: readonly (SupportKnowledgeRevisionRef | null)[];
  /**
   * D2 telemetry: how many knowledge entries (approved articles and live FAQ entries, a built
   * FAQ counted once) this tenant had to choose from. `payload.knowledge.length` is how many
   * were sent.
   */
  readonly knowledgeAvailable: number;
  readonly references: {
    readonly services: ReadonlyMap<string, string>;
    readonly orders: ReadonlyMap<string, string>;
    readonly payments: ReadonlyMap<string, string>;
    /** Phase 4 PR-3: `C…` → product id, for a BUY deep link into the plan's category. */
    readonly catalogue: ReadonlyMap<string, string>;
  };
}

/** What confirmed records decide before any model is asked. */
export interface SupportCare {
  /** The matched subscription does not serve for its own reason. */
  readonly account: 'EXPIRED' | 'EXHAUSTED' | null;
  /** An open incident past its review time: this matter goes to a person now. */
  readonly overdue: {
    readonly incidentId: string;
    readonly version: number;
    readonly payment: boolean;
    /** What staff still need and the customer has not said. */
    readonly missing: readonly ('APP' | 'ERROR' | 'NETWORK')[];
  } | null;
  /** The incident the reply speaks about, for recording who was told. */
  readonly notice: {
    readonly incidentId: string;
    readonly version: number;
    readonly resolved: boolean;
  } | null;
  readonly rules: readonly string[];
  readonly briefing: readonly string[];
  askFirst(ownLines: readonly string[]): ActiveRule | null;
  violates(reply: string): boolean;
}

/**
 * TB3 — the support context for one conversation (ADR-0034 §4, ADR-0035).
 *
 * READ-ONLY and deterministic: it writes nothing (in particular it never calls
 * `SupportScreenReader.screenFor`, whose first read SEEDS the FAQ), and its answer depends
 * only on the rows and the clock. It takes the tenant from `scope` and the customer from
 * the caller — the conversation row's resolved `customer_id`, never anything a model or a
 * message supplied.
 *
 * `customerId` null, or a customer this tenant does not have: PUBLIC support only —
 * client apps (unfiltered), knowledge (approved articles, then the FAQ) and the support accounts. No account fact, and
 * no incident (incidents reach a customer through their services).
 *
 * A BLOCKED customer still gets their context, flagged `customerBlocked`: whether to answer
 * is the AI policy's decision (TB5), not this reader's.
 *
 * Every account fact comes from a customer-scoped reader that puts the tenant and the
 * customer in its WHERE: `supportServicesForCustomer` (the `pageForCustomer` predicate,
 * which hides a service refunded away at the customer's request, with non-terminated
 * services first) and `SupportContextReader`. No operator service is used — the agent
 * acts as `SYSTEM_JOB`, which holds no operator permission, and borrowing one would be the
 * actor-type bypass this codebase refuses.
 *
 * The result is parsed by the contract's strict schema before it is returned, so a fact
 * outside the allowlist fails the build rather than reaching a model.
 */
export class SupportContextBuilder {
  private readonly knowledgeCache: SupportKnowledgeCache<
    NonNullable<ReturnType<typeof prepareContextKnowledge>>
  >;

  get incidentMessages() {
    return this.deps.incidentMessages;
  }

  constructor(private readonly deps: SupportContextBuilderDeps) {
    this.knowledgeCache = new SupportKnowledgeCache(deps.clock);
  }

  async build(
    scope: TenantContext,
    customerId: string | null,
    /**
     * D2/A8: what the knowledge is chosen by — the customer's latest words, or the weighted
     * query of `knowledgeQueryFor` (their words, the last intent and topic, the knowledge cited
     * before, an open troubleshooting episode).
     */
    options: {
      readonly query?: KnowledgeQuery | null;
      readonly question?: string;
      readonly previewArticles?: readonly KnowledgeArticleFact[];
      readonly assist?: boolean;
    } = {},
  ): Promise<SupportContextBuild> {
    const now = this.deps.clock.now();
    const [selected, accounts, appRows, customer] = await Promise.all([
      this.loadKnowledge(
        scope,
        options.query ?? '',
        options.previewArticles,
        options.assist === true,
      ),
      this.deps.settings.valueOf<readonly string[]>(scope, 'support.accounts'),
      this.deps.clientApps.list(scope, { status: 'ENABLED' }),
      customerId === null ? null : this.deps.customers.findById(scope, customerId as UserId),
    ]);
    // By position, after the selection: `K1` is the most relevant entry the model reads. The
    // byte budget drops from the tail, so a surviving entry keeps its alias.
    const said =
      (options.question ?? '') +
      '\n' +
      (typeof options.query === 'string'
        ? options.query
        : (options.query ?? []).map((part) => part.text).join('\n'));
    // A rule is applied to what may be read before it is applied to what may be said.
    const permitted = (rules: readonly ActiveRule[], services: RuleSubject['services']) => {
      const kept = selected.entries.flatMap((entry, index) =>
        allowedByRules(entry, rules, { text: said, services }) ? [index] : [],
      );
      return {
        knowledge: kept.map((at, index): SupportContextKnowledge => ({
          alias: aliasFor('K', index),
          ...selected.entries[at]!,
        })),
        versions: kept.map((at) => selected.versions[at] ?? null),
      };
    };
    const supportAccounts = boundedSupportAccounts(accounts);

    if (customer === null) {
      const rules = (await this.deps.reader.activeRules?.(scope, now)) ?? [];
      const { knowledge, versions } = permitted(rules, []);
      const catalogue = await this.catalogueFor(scope, null, [], now);
      return this.finish(
        {
          generatedAt: now.toISOString(),
          customer: null,
          services: [],
          orders: [],
          payments: [],
          clientApps: clientAppsFor(appRows, selected.builtAppIds),
          incidents: [],
          knowledge,
          ...catalogueEntries(catalogue, this.deps.format),
          supportAccounts,
          flags: {
            hasUnderReviewPayment: false,
            hasUnreconciledService: false,
            identityLinked: false,
            customerBlocked: false,
          },
        },
        {
          services: [],
          orders: [],
          payments: [],
          catalogue: catalogue.plans.map((plan) => plan.productId),
        },
        selected.available,
        scope,
        versions,
        options.assist === true,
        [],
        {
          snapshot: this.publicSnapshot(scope, rules),
          care: careOf({ rules, subject: { text: said, services: [] } }),
        },
      );
    }

    // Phase 4 PR-1: the account-review flags look back SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS only.
    const reviewSince = new Date(now.getTime() - SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS * 86_400_000);
    const [services, orders, payments, evidence, anyUnreconciled] = await Promise.all([
      this.deps.services.supportServicesForCustomer(
        scope,
        customer.id,
        SUPPORT_CONTEXT_LIMITS.services,
      ),
      this.deps.reader.recentOrders(scope, customer.id, SUPPORT_CONTEXT_LIMITS.orders),
      this.deps.reader.recentPayments(
        scope,
        customer.id,
        SUPPORT_CONTEXT_LIMITS.payments,
        reviewSince,
      ),
      this.readIncidents(
        scope,
        customer.id,
        now,
        options.question ??
          (typeof options.query === 'string' ? options.query : (options.query?.[0]?.text ?? '')),
      ),
      // L4: over ALL of the customer's services, not the page shown — the recent ones only.
      this.deps.reader.anyUnreconciledService(scope, customer.id, reviewSince),
    ]);
    const { knowledge, versions } = permitted(evidence.rules, evidence.services);
    const [cards, catalogue, presentation] = await Promise.all([
      services.length === 0
        ? Promise.resolve([] as readonly SupportServiceCardFact[])
        : this.deps.reader.serviceCardFacts(
            scope,
            customer.id,
            services.map((service) => ({
              orderId: service.orderId,
              productId: service.productId,
            })),
          ),
      this.catalogueFor(scope, customer.id, services, now),
      this.deps.presentation?.presentationFor(scope) ??
        Promise.resolve(DEFAULT_SUPPORT_PRESENTATION),
    ]);

    const serviceEntries = services.map((service, index) =>
      serviceEntry(service, cards[index] ?? null, index, now, {
        presentation,
        renewalPrice: catalogue.renewals.get(service.id) ?? null,
        format: this.deps.format,
      }),
    );
    const orderFacts = orders.slice(0, SUPPORT_CONTEXT_LIMITS.orders);
    const paymentFacts = payments.items.slice(0, SUPPORT_CONTEXT_LIMITS.payments);
    return this.finish(
      {
        generatedAt: now.toISOString(),
        customer: customerEntry(customer),
        services: serviceEntries,
        orders: orderFacts.map((order, index) => orderEntry(order, index, this.deps.format)),
        payments: paymentFacts.map((payment, index) =>
          paymentEntry(payment, index, this.deps.format),
        ),
        clientApps: clientAppsFor(appRows, selected.builtAppIds),
        incidents: evidence.incidents
          .slice(0, SUPPORT_CONTEXT_LIMITS.incidents)
          .map((incident) => ({
            customerMessage: clip(incident.customerMessage, 2000),
            startedAt: incident.startedAt.toISOString(),
            ...(incident.resolvedAt ? { resolvedAt: incident.resolvedAt.toISOString() } : {}),
            scheduledEndAt: incident.scheduledEndAt?.toISOString() ?? null,
          })),
        knowledge,
        ...catalogueEntries(catalogue, this.deps.format),
        supportAccounts,
        flags: {
          hasUnderReviewPayment: payments.anyUnderReview,
          // Phase 4 PR-1: a recent unreconciled service only; a service the reply is about is
          // judged by its own `unreconciled` entry (the decision guard reads the citation).
          hasUnreconciledService: anyUnreconciled,
          identityLinked: true,
          customerBlocked: customer.status === 'BLOCKED',
        },
      },
      {
        services: services.map((service) => service.id),
        orders: orderFacts.map((order) => order.id),
        payments: paymentFacts.map((payment) => payment.id),
        catalogue: catalogue.plans.map((plan) => plan.productId),
      },
      selected.available,
      scope,
      versions,
      options.assist === true,
      redactionValues(customer, services, payments.protectedValues?.()),
      evidence,
    );
  }

  private async loadKnowledge(
    scope: TenantContext,
    query: KnowledgeQuery,
    preview: readonly KnowledgeArticleFact[] | undefined,
    assist: boolean,
  ) {
    const { knowledge, faqs, settings } = this.deps;
    if (
      preview !== undefined ||
      assist ||
      knowledge.generationForContext === undefined ||
      knowledge.activeForContextIds === undefined ||
      knowledge.prefilterForContext === undefined ||
      faqs.activeForContextIds === undefined ||
      faqs.prefilterForContext === undefined ||
      !(await settings.valueOf<boolean>(scope, 'support.knowledge.cache_enabled'))
    ) {
      const [articles, questions] = await Promise.all([
        assist && knowledge.activeForAssist !== undefined
          ? knowledge.activeForAssist(scope, SUPPORT_KNOWLEDGE_LIMITS.articles)
          : knowledge.activeForContext(scope, SUPPORT_KNOWLEDGE_LIMITS.articles),
        faqs.list(scope, { status: 'ACTIVE' }),
      ]);
      return selectKnowledge(
        preview === undefined ? articles : [...preview, ...articles],
        questions,
        query,
        assist ? this.deps.clock.now() : undefined,
      );
    }

    const generationOf = knowledge.generationForContext.bind(knowledge);
    const snapshot = await this.knowledgeCache.read(
      scope.tenantId,
      () => generationOf(scope),
      async () => {
        const [articles, questions] = await Promise.all([
          knowledge.activeForContext(scope, SUPPORT_KNOWLEDGE_LIMITS.articles),
          faqs.list(scope, { status: 'ACTIVE' }),
        ]);
        return prepareContextKnowledge(articles, questions);
      },
    );
    if (snapshot === null) {
      const terms = safeKnowledgePrefilterTerms(query);
      const [articles, questions] = await Promise.all([
        knowledge.prefilterForContext(scope, terms, 80),
        faqs.prefilterForContext(scope, terms, 20),
      ]);
      return selectKnowledge(articles, questions, query);
    }

    const chosen = withRelatedKnowledge(
      snapshot.entries,
      snapshot.rank(query, SUPPORT_CONTEXT_LIMITS.knowledge),
      query,
    );
    const versions = chosen.flatMap(({ version }) => (version === null ? [] : [version]));
    const [articles, questions] = await Promise.all([
      knowledge.activeForContextIds(
        scope,
        versions.filter((entry) => entry.source === 'KNOWLEDGE').map(({ id }) => id),
      ),
      faqs.activeForContextIds(
        scope,
        versions.filter((entry) => entry.source === 'FAQ').map(({ id }) => id),
      ),
    ]);
    const fresh = new Map(
      knowledgeCandidates(articles, questions).flatMap((candidate) =>
        candidate.version === null
          ? []
          : [[knowledgeVersionKey(candidate.version), candidate] as const],
      ),
    );
    const hydrated = versions.flatMap((version) => {
      const row = fresh.get(knowledgeVersionKey(version));
      return row === undefined ? [] : [row];
    });
    return knowledgeSelection(hydrated, snapshot.entries.length, query);
  }

  /** Learning needs the scoped redaction inputs without loading knowledge or pricing. */
  async protectedValuesForCustomer(
    scope: TenantContext,
    customerId: string | null,
  ): Promise<readonly string[]> {
    const accounts = boundedSupportAccounts(
      await this.deps.settings.valueOf<readonly string[]>(scope, 'support.accounts'),
    ).flatMap((handle) => [handle, handle.replace(/^@/u, '')]);
    if (customerId === null) return accounts;
    const userId = customerId as UserId;
    const [customer, services, payments] = await Promise.all([
      this.deps.customers.findById(scope, userId),
      this.deps.services.supportServicesForCustomer(scope, userId, SUPPORT_CONTEXT_LIMITS.services),
      this.deps.reader.recentPayments(scope, userId, SUPPORT_CONTEXT_LIMITS.payments),
    ]);
    return customer === null
      ? accounts
      : [...accounts, ...redactionValues(customer, services, payments.protectedValues?.())];
  }

  /** Phase 4 PR-2: the live catalogue, or an empty one without a reader. */
  private async catalogueFor(
    scope: TenantContext,
    customerId: string | null,
    services: readonly ServiceRecord[],
    now: Date,
  ): Promise<SupportCatalogue> {
    if (this.deps.catalogue === undefined) {
      return { plans: [], addons: [], renewals: new Map() };
    }
    return this.deps.catalogue.forCustomer(
      scope,
      customerId,
      services.map((service) => ({
        id: service.id,
        productId: service.productId,
        source: service.source,
      })),
      now,
    );
  }

  private finish(
    payload: SupportContextPayload,
    ids: {
      readonly services: readonly string[];
      readonly orders: readonly string[];
      readonly payments: readonly string[];
      readonly catalogue: readonly string[];
    },
    knowledgeAvailable: number,
    scope: TenantContext,
    versions: readonly (SelectedKnowledgeVersion | null)[],
    assist: boolean,
    protectedValues: readonly string[] = [],
    evidence?: { snapshot?: IncidentSnapshot; reply?: SupportAiDecision; care?: SupportCare },
  ): SupportContextBuild {
    // Strict: a key outside the allowlist, or a value outside its bound, fails HERE.
    const parsed = supportContextPayloadSchema.parse(fitPayload(payload));
    /*
     * Only the aliases that SURVIVED the byte budget are resolvable: an alias the model was
     * never shown must not name a row a later tool could act on.
     */
    const selectedVersions = versions.slice(0, parsed.knowledge.length);
    const verifiedVersions = supportKnowledgeVersionRefsSchema.safeParse(
      selectedVersions.map((row) =>
        row === null
          ? null
          : {
              source: row.source,
              id: row.id,
              version: row.version,
            },
      ),
    );
    return {
      payload: parsed,
      ...(evidence?.snapshot ? { incidentSnapshot: evidence.snapshot } : {}),
      ...(evidence?.reply ? { incidentReply: evidence.reply } : {}),
      ...(evidence?.care ? { care: evidence.care } : {}),
      knowledgeAvailable,
      ...(protectedValues.length === 0 ? {} : { protectedValues: () => protectedValues }),
      ...(verifiedVersions.success ? { knowledgeVersions: verifiedVersions.data } : {}),
      ...(verifiedVersions.success
        ? {
            knowledgeArticleRevisions: selectedVersions.map((row) =>
              row?.source === 'KNOWLEDGE' && row.revision !== undefined
                ? { source: 'KNOWLEDGE' as const, id: row.id, revision: row.revision }
                : null,
            ),
          }
        : {}),
      knowledgeStillCurrent: async (tx) =>
        verifiedVersions.success &&
        (!evidence?.snapshot ||
          (await this.queuedIncidentsStillCurrent(
            scope,
            evidence.snapshot,
            evidence.snapshot.customerId,
            tx,
          ))) &&
        this.knowledgeStillCurrent(scope, verifiedVersions.data, tx, assist),
      references: {
        services: survivingReferences('S', ids.services, parsed.services),
        orders: survivingReferences('O', ids.orders, parsed.orders),
        payments: survivingReferences('P', ids.payments, parsed.payments),
        catalogue: survivingReferences('C', ids.catalogue, parsed.catalogue),
      },
    };
  }

  private async readIncidents(
    scope: TenantContext,
    customerId: UserId,
    now: Date,
    question: string,
  ): Promise<{
    incidents: readonly SupportIncidentFact[];
    rules: readonly ActiveRule[];
    services: RuleSubject['services'];
    snapshot?: IncidentSnapshot;
    reply?: SupportAiDecision;
    care?: SupportCare;
  }> {
    if (!this.deps.reader.incidentEvidence)
      return {
        rules: [],
        services: [],
        incidents: await this.deps.reader.activeIncidentNotices(
          scope,
          customerId,
          SUPPORT_CONTEXT_LIMITS.incidents,
        ),
      };
    const input = await this.deps.reader.incidentEvidence(scope, customerId, now);
    const filter = incidentFilter(question, (name) =>
      hashRequest({ tenantId: scope.tenantId, customerId, name }),
    );
    const selection = relevantIncidents(input, filter, now, SUPPORT_CONTEXT_LIMITS.incidents);
    const rules = input.rules ?? [];
    const subject: RuleSubject = { text: question, services: input.services };
    const current = selection.facts[0];
    const linked =
      current && !current.resolved && !selection.isPayment
        ? rules.filter(
            (r) => r.kind === 'SAY' && r.incidentId === current.id && ruleApplies(r, subject),
          )
        : [];
    const lines = [...new Set([...linked.map((r) => r.body), ...sayLines(rules, subject)])].filter(
      (line) => !unsafeIncidentText(line) && !current?.message.includes(line),
    );
    const reply = incidentDecision(this.incidentMessages, selection, question, lines.slice(0, 3));
    const safe =
      reply &&
      !detectSensitive(reply.replyText).length &&
      (selection.facts[0]?.resolved != null || !unsafeIncidentText(reply.replyText));
    return {
      rules,
      services: input.services,
      snapshot: this.snapshot(scope, customerId, filter, selection, rules),
      ...(safe ? { reply } : {}),
      care: careOf({ rules, subject, selection }),
      incidents: selection.facts
        .filter(
          (i) =>
            i.resolved || (!unsafeIncidentText(i.message) && !detectSensitive(i.message).length),
        )
        .map((i) => ({
          startedAt: new Date(i.start),
          scheduledEndAt: i.end ? new Date(i.end) : null,
          customerMessage: i.resolved
            ? 'اختلال قبلی رفع شده است.'
            : selection.isPayment
              ? this.incidentMessages.GATEWAY_PUBLIC_NOTICE
              : i.message,
          ...(i.resolved ? { resolvedAt: new Date(i.resolved) } : {}),
        })),
    };
  }

  private snapshot(
    scope: TenantContext,
    customerId: UserId,
    filter: IncidentFilter,
    selection: ReturnType<typeof relevantIncidents>,
    rules: readonly ActiveRule[] = [],
  ): IncidentSnapshot {
    return {
      customerId,
      filter,
      digest: hashRequest({
        tenant: scope.tenantId,
        customerId,
        filter,
        selection,
        // A rule added, replaced, withdrawn or expired makes a waiting reply stale.
        ...ruleVersions(rules),
      }),
    };
  }

  private publicSnapshot(scope: TenantContext, rules: readonly ActiveRule[]): IncidentSnapshot {
    return {
      customerId: null,
      digest: hashRequest({ tenant: scope.tenantId, customerId: null, ...ruleVersions(rules) }),
    };
  }

  async incidentSnapshotFor(scope: TenantContext, customerId: string | null, question: string) {
    if (!customerId)
      return this.publicSnapshot(
        scope,
        (await this.deps.reader.activeRules?.(scope, this.deps.clock.now())) ?? [],
      );
    return (
      await this.readIncidents(
        scope,
        userIdSchema.parse(customerId),
        this.deps.clock.now(),
        question,
      )
    ).snapshot;
  }

  async queuedIncidentsStillCurrent(
    scope: TenantContext,
    stored: unknown,
    customerId: string | null,
    tx?: unknown,
  ): Promise<boolean> {
    if (
      !stored ||
      typeof stored !== 'object' ||
      !('customerId' in stored) ||
      stored.customerId !== customerId ||
      !('digest' in stored)
    )
      return false;
    if (customerId === null)
      return (
        stored.digest ===
        this.publicSnapshot(
          scope,
          (await this.deps.reader.activeRules?.(scope, this.deps.clock.now(), tx)) ?? [],
        ).digest
      );
    if (!this.deps.reader.incidentEvidence || !('filter' in stored) || !isFilter(stored.filter))
      return false;
    const input = await this.deps.reader.incidentEvidence(
      scope,
      customerId as UserId,
      this.deps.clock.now(),
      tx,
    );
    return (
      stored.digest ===
      this.snapshot(
        scope,
        customerId as UserId,
        stored.filter,
        relevantIncidents(
          input,
          stored.filter,
          this.deps.clock.now(),
          SUPPORT_CONTEXT_LIMITS.incidents,
        ),
        input.rules ?? [],
      ).digest
    );
  }

  async queuedKnowledgeStillCurrent(
    scope: TenantContext,
    stored: unknown,
    tx: unknown,
  ): Promise<boolean> {
    if (stored === null || stored === undefined) return true;
    const parsed = supportKnowledgeVersionRefsSchema.safeParse(stored);
    return parsed.success && this.knowledgeStillCurrent(scope, parsed.data, tx);
  }

  private async knowledgeStillCurrent(
    scope: TenantContext,
    versions: readonly (KnowledgeVersion | null)[],
    tx?: unknown,
    assist = false,
  ): Promise<boolean> {
    const articles: KnowledgeVersion[] = [];
    const faqs: KnowledgeVersion[] = [];
    for (const version of versions) {
      if (version === null) return false;
      (version.source === 'KNOWLEDGE' ? articles : faqs).push(version);
    }
    // Keep source and row lock order stable across replies.
    if (articles.length > 0) {
      const current = await this.deps.knowledge.activeVersionsForContext?.(
        scope,
        articles.map(({ id }) => id),
        tx,
        assist,
      );
      if (!articles.every(({ id, version }) => current?.get(id) === version)) return false;
    }
    if (faqs.length > 0) {
      const current = await this.deps.faqs.activeVersionsForContext?.(
        scope,
        faqs.map(({ id }) => id),
        tx,
      );
      if (!faqs.every(({ id, version }) => current?.get(id) === version)) return false;
    }
    return true;
  }
}

const ruleVersions = (rules: readonly ActiveRule[]) =>
  rules.length ? { rules: rules.map((r) => `${r.id}:${String(r.version)}`).sort() } : {};

function careOf(input: {
  readonly rules: readonly ActiveRule[];
  readonly subject: RuleSubject;
  readonly selection?: ReturnType<typeof relevantIncidents>;
}): SupportCare {
  const { rules, subject, selection } = input;
  const late = selection?.overdue[0];
  const known = incidentFilter(subject.text).scope;
  const fact = selection?.facts[0];
  return {
    account: selection?.account ?? null,
    overdue: late
      ? {
          incidentId: late.id,
          version: late.version,
          payment: selection?.isPayment === true,
          missing: [
            ...(known.apps.length ? [] : (['APP'] as const)),
            ...(errorTextIn(subject.text) ? [] : (['ERROR'] as const)),
            ...(known.networks.length ? [] : (['NETWORK'] as const)),
          ],
        }
      : null,
    notice: fact
      ? { incidentId: fact.id, version: fact.version, resolved: fact.resolved !== null }
      : null,
    rules: rules.filter((r) => ruleApplies(r, subject)).map((r) => r.id),
    briefing: ruleBriefing(rules, subject),
    askFirst: (ownLines) => firstQuestion(rules, subject, ownLines),
    violates: (reply) => violatedRule(reply, rules, subject) !== null,
  };
}

function boundedSupportAccounts(accounts: readonly string[]): string[] {
  return accounts.slice(0, 10).map((handle) => clip(handle, 64));
}

function redactionValues(
  customer: CustomerRecord,
  services: readonly ServiceRecord[],
  paymentValues: readonly string[] = [],
): readonly string[] {
  return [
    customer.phoneNumber,
    customer.username,
    customer.firstName,
    customer.lastName,
    ...paymentValues,
    ...services.flatMap((service) => [
      service.providerUsername,
      service.subscriptionUrl,
      service.subscriptionRef,
      service.providerClientId,
      service.providerUserId,
    ]),
  ].filter((value): value is string => typeof value === 'string' && value.trim() !== '');
}

function survivingReferences(
  prefix: 'S' | 'O' | 'P' | 'C',
  ids: readonly string[],
  shown: readonly { readonly alias: string }[],
): ReadonlyMap<string, string> {
  const aliases = new Set(shown.map((entry) => entry.alias));
  return new Map(
    ids
      .map((id, index) => [aliasFor(prefix, index), id] as const)
      .filter(([alias]) => aliases.has(alias)),
  );
}

interface SupportFaqFact {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly version?: number;
}

type SelectedKnowledgeVersion = KnowledgeVersion & { readonly revision?: number };

/**
 * D2 — the knowledge a request carries: every approved article and every live FAQ entry (an FAQ
 * entry the build brought into knowledge is read as that reviewed article, once — TB9), ranked
 * by relevance to `query`, the most relevant `SUPPORT_CONTEXT_LIMITS.knowledge` (8). A8: only
 * entries the query matched — an entry scoring zero is never sent, so a question nothing
 * matches carries no knowledge at all. Ties keep the reader's order: reviewed articles newest
 * first, then the FAQ.
 *
 * `builtAppIds`: the client apps whose guide a SELECTED article already carries (a NEXA_BUILD
 * `CLIENT_APP` article), so the app's own entry goes without its guide and the same text is not
 * sent twice. Selection only — aliases, if any, are assigned to the result afterwards.
 */
export function selectKnowledge(
  articles: readonly KnowledgeArticleFact[],
  faqRows: readonly SupportFaqFact[],
  query: KnowledgeQuery,
  reviewAt?: Date,
) {
  const candidates = knowledgeCandidates(articles, faqRows, reviewAt);
  const matched = selectRelevantKnowledge(candidates, query, SUPPORT_CONTEXT_LIMITS.knowledge);
  return knowledgeSelection(
    withRelatedKnowledge(candidates, matched, query),
    candidates.length,
    query,
  );
}

function knowledgeCandidates(
  articles: readonly KnowledgeArticleFact[],
  faqRows: readonly SupportFaqFact[],
  reviewAt?: Date,
) {
  return [
    ...articles.map((row) => ({
      audience: knowledgeAudience(row),
      title: row.title,
      body: row.body,
      tags: row.tags,
      portableMetadata: row.portableMetadata,
      reference: row.portableMetadata?.reference ?? row.externalRef,
      entry: {
        source: 'KNOWLEDGE',
        question: clip(row.title, 512),
        answer: clip(row.body, SUPPORT_CONTEXT_KNOWLEDGE_ANSWER_CHARS),
        ...(reviewAt !== undefined && isKnowledgeReviewDue(row, reviewAt)
          ? { reviewDue: true as const }
          : {}),
      } satisfies Omit<SupportContextKnowledge, 'alias'>,
      appId: row.sourceType === 'CLIENT_APP' ? row.sourceKey : null,
      version:
        row.id === undefined || row.version === undefined
          ? null
          : ({
              source: 'KNOWLEDGE',
              id: row.id,
              version: row.version,
              ...(row.revision === undefined ? {} : { revision: row.revision }),
            } satisfies SelectedKnowledgeVersion),
    })),
    ...faqRows
      .filter(
        (row) =>
          !articles.some((article) => article.sourceType === 'FAQ' && article.sourceKey === row.id),
      )
      .map((row) => ({
        audience: knowledgeAudience({ title: row.question }),
        title: row.question,
        body: row.answer,
        tags: [] as readonly string[],
        portableMetadata: undefined,
        reference: undefined,
        entry: {
          source: 'FAQ',
          question: clip(row.question, 512),
          answer: clip(row.answer, SUPPORT_CONTEXT_KNOWLEDGE_ANSWER_CHARS),
        } satisfies Omit<SupportContextKnowledge, 'alias'>,
        appId: null,
        version:
          row.version === undefined
            ? null
            : ({ source: 'FAQ', id: row.id, version: row.version } satisfies KnowledgeVersion),
      })),
  ];
}

type KnowledgeCandidate = ReturnType<typeof knowledgeCandidates>[number];
type KnowledgeCandidateMetadata = Pick<
  KnowledgeCandidate,
  'audience' | 'appId' | 'reference' | 'portableMetadata' | 'version'
>;

function prepareContextKnowledge(
  articles: readonly KnowledgeArticleFact[],
  faqRows: readonly SupportFaqFact[],
) {
  const candidates = knowledgeCandidates(articles, faqRows);
  if (
    candidates.some(({ title, body, tags, portableMetadata }) => {
      const source = [title, body, ...tags, JSON.stringify(portableMetadata ?? {})].join('\n');
      return (
        detectSensitive(source).length > 0 ||
        /\b(?=[a-z\d_-]{16,}\b)(?=[a-z\d_-]*\d)[a-z][a-z\d_-]*\b/iu.test(source)
      );
    })
  )
    return null;
  const prepared = prepareKnowledgeSnapshot(
    candidates,
    ({ audience, appId, reference, portableMetadata, version }): KnowledgeCandidateMetadata => ({
      audience,
      appId,
      reference,
      portableMetadata,
      version,
    }),
    KNOWLEDGE_CACHE_TENANT_BYTES,
  );
  const validUntil = Math.min(
    ...articles.map((article) => article.reviewDueAt?.getTime() ?? Infinity),
  );
  return prepared === null ? null : { ...prepared, validUntil };
}

function knowledgeVersionKey(version: KnowledgeVersion): string {
  return `${version.source}:${version.id}:${version.version}`;
}

function isKnowledgeReviewDue(article: KnowledgeArticleFact, now: Date): boolean {
  return (
    article.reviewDueAt != null &&
    (article.reviewedRevision !== article.revision ||
      article.reviewDueAt.getTime() <= now.getTime())
  );
}

function withRelatedKnowledge<T extends KnowledgeCandidateMetadata>(
  candidates: readonly T[],
  matched: readonly T[],
  query: KnowledgeQuery,
): readonly T[] {
  const withRelated = [...matched];
  if (matched.length > 0) {
    const related = new Set(
      matched.flatMap((candidate) => candidate.portableMetadata?.related ?? []),
    );
    for (const candidate of candidates) {
      if (withRelated.length >= Math.min(SUPPORT_CONTEXT_LIMITS.knowledge, matched.length + 2))
        break;
      if (
        candidate.reference !== undefined &&
        related.has(candidate.reference) &&
        !withRelated.includes(candidate) &&
        knowledgePlatformCompatible(candidate, query)
      ) {
        withRelated.push(candidate);
      }
    }
  }
  return withRelated;
}

function knowledgeSelection(
  candidates: readonly KnowledgeCandidate[],
  available: number,
  query: KnowledgeQuery,
) {
  return {
    entries: candidates.map(({ entry, body }) =>
      body.length <= SUPPORT_CONTEXT_KNOWLEDGE_ANSWER_CHARS
        ? entry
        : {
            ...entry,
            answer: evidenceExcerpt(body, query, SUPPORT_CONTEXT_KNOWLEDGE_ANSWER_CHARS),
          },
    ),
    versions: candidates.map((candidate) => candidate.version),
    builtAppIds: new Set(
      candidates.flatMap((candidate) => (candidate.appId === null ? [] : [candidate.appId])),
    ),
    available,
  };
}

/** The customer, minus everything the allowlist leaves out (phone, Telegram id, block reason). */
function customerEntry(customer: CustomerRecord): SupportContextPayload['customer'] {
  return {
    status: customer.status,
    username: customer.username === null ? null : clip(customer.username, 64),
    firstName: customer.firstName === null ? null : clip(customer.firstName, 256),
    languageCode: customer.languageCode === null ? null : clip(customer.languageCode, 16),
    lastSeenAt: customer.lastSeenAt.toISOString(),
  };
}

/**
 * One service as its owner's card shows it (`bot-runtime.ts` `serviceCardScreen`): the order
 * line's title, the service's own location label or else the product's, the status derived
 * by `serviceDisplayStatus`. Never the subscription URL — only whether it can be re-sent
 * (`ProvisioningService.isDeliverable`) — and never the panel, the provider ids or the note.
 */
function serviceEntry(
  service: ServiceRecord,
  card: SupportServiceCardFact | null,
  index: number,
  now: Date,
  extra: {
    readonly presentation: SupportPresentation;
    readonly renewalPrice: Money | null;
    readonly format: SupportFactFormatter;
  },
): SupportContextService {
  return {
    alias: aliasFor('S', index),
    label: clip(service.providerUsername, 128),
    productTitle: card === null || card.title === null ? null : clip(card.title, 256),
    // WP-A6: where the service has moved to, when it has; the product's label otherwise.
    locationLabel: clipOrNull(service.locationLabel ?? card?.productLocationLabel ?? null, 256),
    state: service.state,
    displayStatus: serviceDisplayStatus({
      state: service.state,
      expiresAt: service.expiresAt,
      trafficLimitBytes: service.trafficLimitBytes,
      trafficUsedBytes: service.trafficUsedBytes,
      usageSyncedAt: service.usageSyncedAt,
      now,
    }),
    isTrial: service.isTrial,
    expiresAt: service.expiresAt?.toISOString() ?? null,
    trafficLimitBytes: service.trafficLimitBytes.toString(),
    trafficUsedBytes: service.trafficUsedBytes.toString(),
    remainingTrafficBytes: remainingTrafficBytes(service),
    usageSyncedAt: service.usageSyncedAt?.toISOString() ?? null,
    lastConnection: lastConnectionWire(service),
    ...(service.lastSeenState === 'AT' &&
    service.lastSeenAt !== null &&
    extra.format.connectionAge !== undefined
      ? { lastConnectionAge: extra.format.connectionAge(service.lastSeenAt, now) }
      : {}),
    deviceLimit: service.deviceLimit,
    hasSubscriptionLink: ProvisioningService.isDeliverable(service),
    unreconciled: service.state === 'UNRECONCILED',
    ...accountFacts(service, now, extra.presentation, extra.format),
    renewalPrice:
      extra.renewalPrice === null
        ? null
        : moneyOf(extra.renewalPrice.amountMinor, extra.renewalPrice.currency, extra.format),
  };
}

/** Phase 4 PR-2: the catalogue and packages as the payload carries them (C1.. by position). */
function catalogueEntries(
  catalogue: SupportCatalogue,
  format: SupportFactFormatter,
): {
  readonly catalogue: SupportContextCatalogueEntry[];
  readonly addons: SupportContextAddon[];
} {
  const priced = (value: Money) => moneyOf(value.amountMinor, value.currency, format);
  return {
    catalogue: catalogue.plans.slice(0, SUPPORT_CONTEXT_LIMITS.catalogue).map((plan, index) => ({
      alias: aliasFor('C', index),
      title: clip(plan.title, 256),
      duration: clip(plan.duration, 64),
      traffic: clip(plan.traffic, 64),
      deviceLimit: plan.deviceLimit,
      locations: plan.locations === null ? null : clip(plan.locations, 512),
      price: priced(plan.price),
      renewalPrice: plan.renewalPrice === null ? null : priced(plan.renewalPrice),
      personalDiscountPercent: plan.personalDiscountPercent,
    })),
    addons: catalogue.addons.slice(0, SUPPORT_CONTEXT_LIMITS.addons).map((addon) => ({
      kind: addon.kind,
      title: clip(addon.title, 256),
      price: priced(addon.price),
    })),
  };
}

function clipOrNull(value: string | null, max: number): string | null {
  return value === null ? null : clip(value, max);
}

function orderEntry(
  order: SupportOrderFact,
  index: number,
  format: SupportFactFormatter,
): SupportContextPayload['orders'][0] {
  return {
    alias: aliasFor('O', index),
    state: order.state,
    purpose: order.purpose,
    title: clip(order.title, 256),
    total: moneyOf(order.totalMinor, order.currency, format),
    createdAt: order.createdAt.toISOString(),
    settledAt: order.settledAt?.toISOString() ?? null,
    expiresAt: order.expiresAt?.toISOString() ?? null,
  };
}

function paymentEntry(
  payment: SupportPaymentFact,
  index: number,
  format: SupportFactFormatter,
): SupportContextPayload['payments'][0] {
  return {
    alias: aliasFor('P', index),
    amount: moneyOf(payment.amountMinor, payment.currency, format),
    method: payment.method,
    routeLabelKey: routeLabelKeyOf(payment),
    state: payment.state,
    underReview: payment.underReview,
    createdAt: payment.createdAt.toISOString(),
    confirmedAt: payment.confirmedAt?.toISOString() ?? null,
  };
}

/** The route's name as the customer's checkout named it (`ROUTE_NAME_KEYS`); none for a wallet. */
function routeLabelKeyOf(payment: SupportPaymentFact): TemplateKey | null {
  const route: PaymentGatewayProvider | null =
    payment.gatewayProvider ?? (payment.method === 'MANUAL_TRANSFER' ? 'MANUAL_TRANSFER' : null);
  return route === null ? null : ROUTE_NAME_KEYS[route];
}

/**
 * The enabled apps, in the operator's order, rendered the way the customer's detail screen
 * renders them. B6: an app applies to every service, so the customer's services no longer
 * filter it (the customer screen's own rule).
 */
function clientAppsFor(
  rows: readonly ClientAppRecord[],
  /** D2: apps whose guide a selected knowledge article already carries: sent without it. */
  builtAppIds: ReadonlySet<string> = new Set(),
): SupportContextClientApp[] {
  return rows
    .filter((row) => row.status === 'ENABLED')
    .slice(0, SUPPORT_CONTEXT_LIMITS.clientApps)
    .map((row) => ({
      platform: row.platform,
      name: clip(neutralizeClientAppBareLinks(row.name), 128),
      // B6: an app has no short description any more; the field stays in the payload, empty.
      description: '',
      guide: builtAppIds.has(row.id) ? '' : clipGuide(renderClientAppGuide(row.guide)),
      helpUrl: row.helpUrl === null ? null : normalizeClientAppUrl(row.helpUrl),
      officialUrl: normalizeClientAppUrl(row.officialUrl),
    }));
}
