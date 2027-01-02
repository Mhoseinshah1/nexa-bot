import {
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  errors,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type Logger,
  type OperationalEventRecorder,
  type PermissionKey,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  decisionOutputTokens,
  parseSupportDecision,
} from '../../../control/support-ai/domain/decision.js';
import {
  checkOutputPolicy,
  outputPolicyAllowanceFromContext,
} from '../../../control/support-ai/domain/output-policy.js';
import {
  supportSystemPrompt,
  transcriptMessages,
} from '../../../control/support-ai/domain/prompt.js';
import type { SupportTranscriptLine } from '../../../control/support-ai/domain/transcript.js';
import type { SupportAiChain } from '../../../control/support-ai/application/support-ai-chain.js';
import type { SupportContextSource } from '../../../control/support-ai/application/support-assist.service.js';
import type { SupportToolPreparer } from '../../../control/support-ai/application/support-tool-preparer.js';
import type { DrizzleSupportAiConfigRepository } from '../../../control/support-ai/infrastructure/drizzle-support-ai.repository.js';
import { runAuthorizedMutation } from '../../../platform/access/application/authorized-mutation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type {
  DrizzleRickpanelSupportRepository,
  RickpanelDraftRow,
  RickpanelMessageRow,
} from '../infrastructure/drizzle-rickpanel-support.repository.js';
import { RICKPANEL_SUPPORT_ERRORS, newestRead } from './rickpanel-desk.service.js';

const ASSIST = 'support_ai.assist' satisfies PermissionKey;
const LEASE_MS = 90_000;

/**
 * «پیش‌نویس»: the same knowledge, rules, incidents and output checks as an automatic answer,
 * written for a person to read, change and send. It is asked for on the page, written in the
 * assistant process, and has no way to send anything.
 */
export class RickpanelDraftService {
  constructor(
    private readonly deps: {
      readonly repository: DrizzleRickpanelSupportRepository;
      readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
      readonly context: SupportContextSource;
      readonly chain: () => Pick<SupportAiChain, 'generate'>;
      readonly preparer: Pick<
        SupportToolPreparer,
        'prepareTroubleshootingReply' | 'prepareIncidentReply'
      >;
      readonly guard: PermissionGuard;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly audit: AuditWriter;
      readonly opsLog: OperationalEventRecorder;
      readonly sessions: SessionRepository;
      readonly scopeActivity: ScopeActivityReader;
      readonly clock: Clock;
      readonly logger: Pick<Logger, 'warn'>;
    },
  ) {}

  async request(scope: TenantContext, actor: ActorContext, id: string): Promise<void> {
    const entity = {
      action: 'rickpanel_support.draft',
      entityType: 'RickpanelTicket',
      entityId: id,
    };
    await runAuthorizedMutation(this.deps, scope, actor, ASSIST, entity, async (tx) => {
      const ticket = await this.deps.repository.ticket(scope, id, tx);
      if (ticket === null)
        throw errors.notFound(RICKPANEL_SUPPORT_ERRORS.NOT_FOUND, 'No such RickPanel ticket.');
      const [config, { config: ai }, messages] = [
        await this.deps.repository.config(scope, ticket.panelId, tx),
        await this.deps.configs.get(scope, tx),
        await this.deps.repository.messages(scope, id, tx),
      ];
      const newest = newestRead(messages);
      if (
        config?.assistEnabled !== true ||
        ai.mode === 'OFF' ||
        newest?.sender !== 'CUSTOMER' ||
        !(await this.deps.scopeActivity.scopeIsActive(scope, tx))
      )
        throw errors.conflict(
          RICKPANEL_SUPPORT_ERRORS.OFF,
          'There is nothing to draft here, or drafting is off.',
        );
      await this.deps.repository.requestDraft(
        scope,
        {
          ticketId: id,
          sourceMessageId: newest.id,
          adminId: actor.id as string,
          now: this.deps.clock.now(),
        },
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        { ...entity, before: null, after: { sourceMessageId: newest.id }, result: 'SUCCESS' },
        tx,
      );
    });
  }

  /** One queued draft of this store. */
  async pass(scope: TenantContext): Promise<boolean> {
    const now = this.deps.clock.now();
    const draft = await this.deps.uow.run(scope, async (tx) =>
      (await this.deps.scopeActivity.scopeIsActive(scope, tx))
        ? this.deps.repository.claimDraft(scope, now, new Date(now.getTime() + LEASE_MS), tx)
        : null,
    );
    if (draft === null) return false;
    let result: { readonly body: string } | { readonly failure: string };
    try {
      result = await this.write(scope, draft);
    } catch (error) {
      this.deps.logger.warn(
        { err: error instanceof Error ? error.name : 'unknown' },
        'A RickPanel draft failed',
      );
      result = { failure: 'INTERNAL' };
    }
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return;
      const current = await this.deps.repository.ticket(scope, draft.rickpanelTicketId, tx);
      if (
        current === null ||
        !(await this.deps.repository.config(scope, current.panelId, tx))?.assistEnabled ||
        (await this.deps.configs.get(scope, tx)).config.mode === 'OFF'
      )
        result = { failure: 'OFF' };
      await this.deps.repository.settleDraft(
        scope,
        draft,
        'body' in result
          ? { state: 'READY', body: result.body, failureCode: null, now: this.deps.clock.now() }
          : {
              state: 'FAILED',
              body: null,
              failureCode: result.failure,
              now: this.deps.clock.now(),
            },
        tx,
      );
    });
    return true;
  }

  private async write(
    scope: TenantContext,
    draft: RickpanelDraftRow,
  ): Promise<{ readonly body: string } | { readonly failure: string }> {
    const ticket = await this.deps.repository.ticket(scope, draft.rickpanelTicketId);
    const { config } = await this.deps.configs.get(scope);
    if (
      ticket === null ||
      config.mode === 'OFF' ||
      !(await this.deps.repository.config(scope, ticket.panelId))?.assistEnabled
    )
      return { failure: 'OFF' };
    const messages = (await this.deps.repository.messages(scope, ticket.id)).slice(-60);
    if (newestRead(messages)?.id !== draft.sourceMessageId) return { failure: 'OUT_OF_DATE' };
    const transcript = messages.map(line);
    // Facts of an account are read only for a verified owner.
    const customerId = ticket.identity === 'VERIFIED' ? ticket.customerId : null;
    const context = await this.deps.context.build(scope, customerId, { transcript, assist: true });
    const { care } = context;
    if (care?.account) {
      const prepared = await this.deps.preparer.prepareTroubleshootingReply(
        scope,
        care.account,
        null,
        true,
      );
      if (prepared !== null) return { body: prepared.decision.replyText };
    }
    if (context.incidentReply) {
      const prepared = await this.deps.preparer.prepareIncidentReply(
        scope,
        context.incidentReply,
        context.incidentTemplate,
      );
      if (prepared) return { body: prepared.replyText };
    }
    const turns = transcriptMessages(
      transcript.map((entry) => ({
        origin: entry.origin,
        author: entry.author,
        text: entry.text,
        kind: entry.kind,
        image: null,
      })),
      { attachImages: false },
    );
    if (turns.length === 0) return { failure: 'NOTHING_TO_READ' };
    const parse = (output: unknown) =>
      parseSupportDecision(output, { maxReplyChars: null, mode: 'ASSIST' });
    const result = await this.deps.chain().generate(scope, {
      ...(context.protectedValues === undefined
        ? {}
        : { protectedValues: context.protectedValues }),
      operation: 'ASSIST_DRAFT',
      conversationId: null,
      recheckAutoJob: (authorize) =>
        this.deps.uow.run(scope, async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'INACTIVE';
          const current = await this.deps.repository.draft(scope, ticket.id, tx);
          if (
            current?.state !== 'QUEUED' ||
            current.requestedAt.getTime() !== draft.requestedAt.getTime() ||
            current.claimedUntil === null ||
            current.claimedUntil <= this.deps.clock.now() ||
            !(await this.deps.repository.config(scope, ticket.panelId, tx))?.assistEnabled
          )
            return 'GONE';
          return (await authorize?.(tx)) ?? null;
        }),
      validate: (output) => {
        const parsed = parse(output);
        return parsed.ok ? null : parsed.failure;
      },
      request: {
        system: supportSystemPrompt({
          businessToneInstructions: config.toneInstructions,
          maxReplyChars: config.maxOutputChars,
          contextJson: context.json,
          identityLinked: context.linked,
          ...(care?.briefing === undefined ? {} : { instructions: care.briefing }),
        }),
        messages: turns,
        jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
        schemaName: 'support_decision',
        maxOutputTokens: decisionOutputTokens(config.maxOutputChars),
      },
    });
    if (result.outcome.outcome !== 'OK') return { failure: 'AI_UNAVAILABLE' };
    const parsed = parse(result.outcome.output);
    if (!parsed.ok) return { failure: 'AI_OUTPUT_INVALID' };
    const body = parsed.decision.replyText.trim();
    if (
      body === '' ||
      care?.violates(body) === true ||
      !checkOutputPolicy(
        body,
        outputPolicyAllowanceFromContext(context.json, {
          links: [],
          ...(context.priceFamily === undefined ? {} : { priceFamily: context.priceFamily }),
        }),
        this.deps.clock.now(),
      ).ok
    )
      return { failure: 'OUTPUT_POLICY' };
    return { body };
  }
}

/** A file is named only as a file. Its name and its bytes never go to a provider. */
function line(message: RickpanelMessageRow): SupportTranscriptLine {
  return {
    id: message.id,
    origin:
      message.sender === 'CUSTOMER'
        ? 'INBOUND'
        : message.sender === 'ASSISTANT'
          ? 'OWN_ECHO'
          : 'HUMAN',
    author:
      message.sender === 'CUSTOMER'
        ? 'CUSTOMER'
        : message.sender === 'ASSISTANT'
          ? 'AI_AUTO'
          : 'STAFF',
    kind: 'TEXT',
    text: message.body === '' ? null : message.body,
    sentAt: message.createdAt,
  };
}
