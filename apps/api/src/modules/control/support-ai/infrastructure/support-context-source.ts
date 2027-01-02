import {
  errors,
  isSystemContext,
  money,
  type ScopeContext,
  type SupportContextPayment,
  type TemplateKey,
  type TenantContext,
} from '@nexa/contracts';
import { CATALOGUE_FA, PAYMENT_METHOD_NAMES_FA, formatMoney } from '@nexa/i18n';
import { incidentQuestion, followIncident } from '../domain/incident-followup.js';

import type { SupportContextBuilder } from '../../../commerce/support-context/application/support-context.builder.js';
import type { KnowledgeArticleFact } from '../../../commerce/support-context/application/ports.js';
import type { KnowledgeQuery } from '../../../commerce/support-context/domain/knowledge-relevance.js';
import type { SupportContextSource } from '../application/support-assist.service.js';
import {
  KNOWLEDGE_QUERY_PRIOR_JOBS,
  knowledgeQueryFor,
  type PriorDecisionFact,
} from '../domain/knowledge-query.js';
import type { SupportTranscriptLine } from '../domain/transcript.js';
import { livePriceFamily } from '../domain/price-family.js';

/** A8: the conversation's latest decided jobs, newest first (`priorDecisions`). */
export interface PriorDecisionReader {
  priorDecisions(
    scope: ScopeContext,
    conversationId: string,
    limit: number,
  ): Promise<readonly PriorDecisionFact[]>;
}

/**
 * TB5 — the Assist service's view of the TB3 support context.
 *
 * The model reads the allowlisted payload as JSON. The operator, beside the draft, reads a
 * short label per alias the draft cited — the service's own username, an order's title, a
 * payment's method and amount — never a row id: the id map (`references`) stays inside TB3.
 */
export class TbSupportContextSource implements SupportContextSource {
  constructor(
    private readonly builder: Pick<SupportContextBuilder, 'build' | 'incidentMessages'>,
    /** A8: the earlier decisions the knowledge query reads. Without it, none are read. */
    private readonly prior: PriorDecisionReader | null = null,
  ) {}

  async build(
    scope: ScopeContext,
    customerId: string | null,
    options: {
      readonly query?: string | null;
      readonly previewArticles?: readonly KnowledgeArticleFact[];
      readonly conversationId?: string;
      readonly assist?: boolean;
      readonly transcript?: readonly SupportTranscriptLine[];
    } = {},
  ) {
    const { incidentMessages } = this.builder;
    const {
      payload,
      knowledgeAvailable,
      references,
      protectedValues,
      incidentSnapshot,
      incidentReply,
      care,
      knowledgeStillCurrent,
      knowledgeVersions,
      knowledgeArticleRevisions,
    } = await this.builder.build(tenantOf(scope), customerId, {
      query: await this.queryFor(scope, options),
      question: incidentQuestion(incidentMessages, options.transcript, options.query ?? ''),
      ...(options.assist === true ? { assist: true } : {}),
      ...(options.previewArticles === undefined
        ? {}
        : { previewArticles: options.previewArticles }),
    });
    const aliases = new Map<string, string>();
    for (const service of payload.services) aliases.set(service.alias, service.label);
    for (const order of payload.orders) aliases.set(order.alias, order.title);
    for (const payment of payload.payments) {
      aliases.set(payment.alias, paymentLabel(payment));
    }
    // Phase 4 PR-2: a catalogue plan is a fact a price reply cites (`C1`), labelled by title.
    for (const plan of payload.catalogue) aliases.set(plan.alias, plan.title);
    // Knowledge is cited apart from the facts (`knowledgeRefs`), and labelled by its question.
    const knowledgeAliases = new Map<string, string>(
      payload.knowledge.map((entry) => [entry.alias, entry.question]),
    );
    const knowledgeRevisionsByAlias = new Map(
      payload.knowledge.flatMap(({ alias }, index) => {
        const revision = knowledgeArticleRevisions?.[index];
        return revision == null ? [] : [[alias, revision] as const];
      }),
    );
    const notice = followIncident(incidentMessages, incidentReply, options.transcript);
    return {
      json: JSON.stringify(payload),
      ...(incidentSnapshot ? { incidentSnapshot } : {}),
      ...(care ? { care } : {}),
      ...(notice
        ? {
            incidentReply: notice,
            incidentTemplate: incidentMessages.incidentMessageKey(notice.replyText) ?? null,
          }
        : {}),
      ...(protectedValues === undefined ? {} : { protectedValues }),
      aliases,
      knowledgeAliases,
      ...(knowledgeArticleRevisions === undefined
        ? {}
        : {
            knowledgeRevisionsByAlias,
            knowledgeArticleRevisions: [...knowledgeRevisionsByAlias.values()],
          }),
      ...(payload.knowledge.some((entry) => entry.reviewDue === true)
        ? { includesReviewDueKnowledge: true }
        : {}),
      ...(knowledgeStillCurrent === undefined ? {} : { knowledgeStillCurrent }),
      ...(knowledgeVersions === undefined ? {} : { knowledgeVersions }),
      unreconciledAliases: new Set(
        payload.services.filter((service) => service.unreconciled).map((service) => service.alias),
      ),
      linked: payload.flags.identityLinked,
      flags: payload.flags,
      // D2 telemetry: what the budget left of the selected knowledge, and the candidates.
      knowledge: { sent: payload.knowledge.length, available: knowledgeAvailable },
      // Phase 4 PR-2: the amounts a reply may quote — what survived the byte budget, only.
      priceFamily: livePriceFamily(payload),
      // Phase 4 PR-3: what each alias names, kept on the server — the ONLY way a tool's target
      // becomes a row (cross-cutting item 1). Never part of the JSON the model reads.
      references: { services: references.services, catalogue: references.catalogue },
    };
  }

  /**
   * A8 — the weighted knowledge query, built from the transcript and the conversation's latest
   * decided jobs (one bounded, tenant-scoped read); the plain `query` when no transcript is
   * given.
   */
  private async queryFor(
    scope: ScopeContext,
    options: {
      readonly query?: string | null;
      readonly conversationId?: string;
      readonly transcript?: readonly SupportTranscriptLine[];
    },
  ): Promise<KnowledgeQuery | null> {
    if (options.transcript === undefined) return options.query ?? null;
    const prior =
      this.prior === null || options.conversationId === undefined
        ? []
        : await this.prior.priorDecisions(
            scope,
            options.conversationId,
            KNOWLEDGE_QUERY_PRIOR_JOBS,
          );
    return knowledgeQueryFor(options.transcript, prior);
  }
}

/**
 * L2 — a payment as the operator reads it beside a draft: the route's Persian name as the
 * customer's checkout showed it (or the method's, for a wallet payment) and the amount through
 * the one money formatter, in major units with its currency — never `MANUAL_TRANSFER 1500000 IRT`.
 */
export function paymentLabel(
  payment: Pick<SupportContextPayment, 'method' | 'routeLabelKey' | 'amount'>,
): string {
  const route =
    payment.routeLabelKey === null
      ? undefined
      : (CATALOGUE_FA as Readonly<Record<string, string>>)[payment.routeLabelKey as TemplateKey];
  const name = route ?? PAYMENT_METHOD_NAMES_FA[payment.method];
  const amount = formatMoney(money(BigInt(payment.amount.amountMinor), payment.amount.currency));
  return `${name} ${amount}`;
}

function tenantOf(scope: ScopeContext): TenantContext {
  if (isSystemContext(scope)) {
    throw errors.internal('support_ai.scope', 'The support context needs a tenant scope.');
  }
  return scope;
}
