import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import {
  SUPPORT_AI_LINK_SENT_CODE,
  SUPPORT_AI_SAFE_TOPICS,
  SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
  SUPPORT_AI_TOOL_CALL_LIMIT,
  TICKET_REPLY_LEXICON_VERSION,
  TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
  supportAiCallbackData,
  systemJobActor,
  type ActorContext,
  type BotInstanceId,
  type BusinessBotRight,
  type BusinessOutboundButtons,
  type CorrelationId,
  type SupportAiConfigInput,
  type SupportAiOutcome,
  type UserId,
} from '@nexa/contracts';
import { SupportTroubleshootingObserver } from '../../apps/api/src/modules/control/support-ai/application/support-troubleshooting-observer';
import { validateImageNotes } from '../../apps/api/src/modules/control/support-ai/domain/image-notes';
import type { SupportAiMessage } from '../../apps/api/src/modules/control/support-ai/application/ports';
import { CAPABILITY_TEST_PNG_BASE64 } from '../../apps/api/src/modules/control/support-ai/application/capability-test';
import { DrizzleSupportAiImageNoteRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-image-note.repository';
import { DrizzleSupportTroubleshootingRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-troubleshooting.repository';
import { AssistantLoop } from '../../apps/api/src/modules/control/support-ai/application/assistant-loop';
import {
  SupportAutoEnqueuer,
  SupportAutoReplyService,
} from '../../apps/api/src/modules/control/support-ai/application/support-auto-reply.service';
import { SupportAiCallbackService } from '../../apps/api/src/modules/control/support-ai/application/support-ai-callback.service';
import type { AutoContextFlags } from '../../apps/api/src/modules/control/support-ai/domain/auto-reply-guards';
import { DrizzleSupportAiTicketRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-ticket.repository';
import { DrizzleSupportAiJobRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-job.repository';
import {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiRunRecorder,
} from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai.repository';
import { DrizzleSupportAnalyticsReader } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-analytics.reader';
import { refreshSupportSessionOutcomes } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-session-outcomes';
import { readScheduledSupportSessionOutcomes } from '../../apps/api/src/modules/control/support-ai/infrastructure/read-support-session-outcomes';
import {
  DrizzleSupportAiToolReader,
  SettingsSupportAiToolSettings,
} from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-tools.reader';
import { BusinessOutboundService } from '../../apps/api/src/modules/commerce/business-chats/application/business-outbound.service';
import type { BusinessSendOutcome } from '../../apps/api/src/modules/commerce/business-chats/application/business-transport';
import type { ParsedBusinessMessage } from '../../apps/api/src/modules/commerce/business-chats/domain/telegram-business';
import { DrizzleBusinessConnectionRepository } from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-connection.repository';
import {
  DrizzleBusinessConversationRepository,
  DrizzleBusinessEscalationRepository,
  DrizzleBusinessMessageRepository,
  DrizzleBusinessOutboundRepository,
} from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository';
import { SAME_ISSUE_RETURN_RULE } from '../../apps/api/src/modules/commerce/tickets/application/same-issue-return';
import { DrizzleSupportContextReader } from '../../apps/api/src/modules/commerce/support-context/infrastructure/drizzle-support-context.reader';
import { DrizzlePaymentRepository } from '../../apps/api/src/modules/commerce/payments/infrastructure/drizzle-payment.repository';
import { AudienceFixtures } from './audience-fixtures';
import {
  blockCustomerWhileDispatchWaitsOnActions,
  whileServiceDispatchWaits,
  whileSupportActionsDispatchWaits,
} from './support-dispatch-fixtures';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * Phase 4 PR-3 — the support AI's read-only tools, deep links, check-before-handoff and its own
 * buttons, against a real database: the job's conditional writes, the guards, the real tool
 * reader (the customer's own rows only), the handoff with its notice and escalation, TB2's lane,
 * and the callback binding. The provider is scripted; Telegram is a recording transport.
 */

const BOT = SEED_IDS.botA1;
const OWNER = '5000001';
const CUSTOMER = '7000001';
const STRANGER = '7000002';
const OUR_BOT = '9000001';
const scopeA = { ...tenantA, botInstanceId: BOT } as never;
const DUE = 120_000;

const reply = {
  decision: 'REPLY',
  replyText: 'لینک سرویس شما در ادامه آمده است.',
  topic: 'GET_SUBSCRIPTION_LINK',
  confidence: 'HIGH',
  factRefs: ['S1'],
  knowledgeRefs: [],
  ticketAction: 'NONE',
  summary: 'مشتری لینک اشتراکش را خواست.',
  intent: 'لینک اشتراک',
};

/** Telegram, recording every send with its keyboard; message ids are handed out in order. */
class RecordingTransport {
  sent: { chatId: string; text: string; buttons: BusinessOutboundButtons | null }[] = [];
  nextMessageId = 900;
  next: BusinessSendOutcome[] = [];
  async sendText(
    _scope: unknown,
    _actor: unknown,
    input: { chatId: string; text: string; buttons?: BusinessOutboundButtons | null },
  ) {
    this.sent.push({ chatId: input.chatId, text: input.text, buttons: input.buttons ?? null });
    const scripted = this.next.shift();
    if (scripted !== undefined) return scripted;
    this.nextMessageId += 1;
    return { outcome: 'DELIVERED' as const, messageId: this.nextMessageId, sentAt: null };
  }
}

describe('Phase 4 PR-3: tools, deep links, check-before-handoff, buttons', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let jobs: DrizzleSupportAiJobRepository;
  let conversations: DrizzleBusinessConversationRepository;
  let outbound: DrizzleBusinessOutboundRepository;
  let auto: SupportAutoReplyService;
  let loop: AssistantLoop;
  let lane: BusinessOutboundService;
  let callbacks: SupportAiCallbackService;
  let transport: RecordingTransport;
  let toasts: string[];
  let outputs: Record<string, unknown>[];
  let calls: number;
  let scriptedImageNote: string | null;
  let capturedImageRequests: (readonly SupportAiMessage[])[];
  let imageLoads: string[];
  let afterImageRequest: (() => Promise<void>) | undefined;
  let scriptedImageFailure: boolean;
  let scriptedBudgetLimit: boolean;
  let flags: AutoContextFlags;
  let tools: {
    actions: boolean;
    label: boolean;
    feedback: boolean;
    followupInvite?: boolean;
    paymentDispatchChecks?: boolean;
    serviceDispatchChecks?: boolean;
    paymentSelection?: boolean;
  };
  let trialEligible: boolean;
  let references: { services: Map<string, string>; catalogue: Map<string, string> };
  let contextJson: string;
  let fixtures: AudienceFixtures;
  let customerId: string;
  let panelId: string;
  let beforeFilesOnly: (() => Promise<void>) | undefined;
  let disableActionsOnGeneration: boolean;
  let useLiveToolSettings: boolean;
  let beforeProviderAnswer: (() => Promise<void>) | undefined;
  let constrainedPool = false;
  let offset: number;
  let messageSeq = 100;
  let keySeq = 0;
  const key = (label: string) => `${label}-${Date.now()}-${(keySeq += 1)}`;
  const system = () => systemJobActor('sai3-test', 'c' as CorrelationId);
  const db = () => ctx.container.database.db;

  function message(overrides: Partial<ParsedBusinessMessage> = {}): ParsedBusinessMessage {
    messageSeq += 1;
    return {
      connectionId: 'conn-1',
      chatId: CUSTOMER,
      chatType: 'private',
      messageId: messageSeq,
      fromUserId: CUSTOMER,
      senderBusinessBotId: null,
      isFromOffline: false,
      sentAt: new Date(),
      editedAt: null,
      kind: 'TEXT',
      text: 'لینکمو بفرست',
      photo: null,
      ...overrides,
    };
  }

  const record = async (m: ParsedBusinessMessage) =>
    (await ctx.container.businessConversations.recordMessage(scopeA, system(), {
      idempotencyKey: key('update'),
      botInstanceId: BOT,
      message: m,
      edited: false,
    }))!;

  async function configure(change: Partial<SupportAiConfigInput>) {
    const current = await ctx.container.supportAiConfig.view(tenantA as never, owner);
    return ctx.container.supportAiConfig.update(tenantA as never, owner, {
      idempotencyKey: key('cfg'),
      expectedVersion: current.version === 0 ? null : current.version,
      config: { ...current.config, ...change },
    });
  }

  const tick = async () => {
    offset = DUE;
    await loop.tick();
  };
  const deliver = async () => {
    transport.nextMessageId = Math.max(messageSeq, transport.nextMessageId);
    const result = await lane.deliverDue(scopeA);
    messageSeq = Math.max(messageSeq, transport.nextMessageId);
    return result;
  };
  /** One customer message, answered by the scripted outputs (the last one repeats). */
  const turn = async (text: string, ...answers: Record<string, unknown>[]) => {
    outputs = answers;
    const recorded = await record(message({ text, sentAt: new Date(Date.now() - 5_000) }));
    await tick();
    return recorded.conversationId;
  };

  async function conversation(id: string) {
    const found = await conversations.findById(scopeA, id);
    if (found === null) throw new Error('conversation missing');
    return found;
  }
  async function autoJobs(conversationId: string) {
    return (
      await db().execute(
        sql`SELECT state, outcome, handoff_reason, tool_action FROM support_ai_jobs
            WHERE kind = 'AUTO_DECISION' AND conversation_id = ${conversationId}
            ORDER BY created_at, id`,
      )
    ).rows as {
      state: string;
      outcome: string | null;
      handoff_reason: string | null;
      tool_action: string | null;
    }[];
  }
  const outcomes = async (id: string) => (await autoJobs(id)).map((job) => job.outcome);
  async function lastEscalation(conversationId: string) {
    const rows = (
      await db().execute(
        sql`SELECT reason, handoff_kind, summary, topic, intent FROM business_conversation_escalations
            WHERE conversation_id = ${conversationId} ORDER BY created_at DESC LIMIT 1`,
      )
    ).rows as {
      reason: string;
      handoff_kind: string | null;
      summary: string | null;
      topic: string | null;
      intent: string | null;
    }[];
    return rows[0];
  }
  async function opsEvents(code: string) {
    return (
      await db().execute(sql`SELECT context FROM operational_events WHERE code = ${code}`)
    ).rows.map((row) => (row as { context: Record<string, unknown> }).context);
  }

  /** A live service of `customer` with a subscription link, on `panel`. */
  async function liveService(owner = customerId, panel = panelId, link?: string) {
    const id = await fixtures.service({ customerId: owner, panelId: panel });
    const url = link ?? `https://sub.example.test/s/${id.replace(/-/g, '').slice(-12)}`;
    await db().execute(sql`UPDATE services SET subscription_url = ${url} WHERE id = ${id}`);
    const [row] = (
      await db().execute(sql`SELECT provider_username, order_id FROM services WHERE id = ${id}`)
    ).rows as { provider_username: string; order_id: string }[];
    return { id, url, username: row!.provider_username, orderId: row!.order_id };
  }

  /** One payment of `owner`, written as a state the product could have produced. */
  async function payment(input: {
    readonly owner?: string;
    readonly state: 'PENDING' | 'CONFIRMED' | 'FAILED';
    readonly orderId?: string | null;
    readonly code: string;
    readonly signalled?: boolean;
    readonly gateway?: 'TONPAYS' | 'TONPAYS_TELEGRAM';
    readonly receiptAgeMinutes?: number;
  }) {
    const id = ctx.container.ids.uuid();
    const confirmed = input.state === 'CONFIRMED';
    const reviewStart =
      input.receiptAgeMinutes === undefined
        ? null
        : new Date(Date.now() - input.receiptAgeMinutes * 60_000);
    await db().execute(sql`INSERT INTO payments
        (id, tenant_id, customer_id, order_id, method, state, amount, currency, reference,
         confirmed_at, evidence_kind, resolved_at, expires_at, code, customer_signalled_at,
         gateway_provider, provider_review_started_at, provider_review_until)
        VALUES (${id}, ${SEED_IDS.tenantA}, ${input.owner ?? customerId}, ${input.orderId ?? null},
                ${input.gateway === undefined ? 'MANUAL_TRANSFER' : 'GATEWAY'}, ${input.state}, 250000, 'IRT', ${key('ref')},
                ${confirmed ? new Date() : null}, ${confirmed ? 'OPERATOR_REVIEW' : null},
                ${input.state === 'FAILED' ? new Date() : null}, ${new Date(Date.now() + 3_600_000)},
                ${input.code}, ${input.signalled === true ? new Date() : null},
                ${input.gateway ?? null}, ${reviewStart}, ${reviewStart === null ? null : new Date(reviewStart.getTime() + 86_400_000)})`);
    return id;
  }

  async function recordRefund(paymentId: string, orderId: string) {
    await db().execute(sql`INSERT INTO refunds
      (id, tenant_id, payment_id, customer_id, order_id, state, channel, amount, currency, reason)
      VALUES (${ctx.container.ids.uuid()}, ${SEED_IDS.tenantA}, ${paymentId}, ${customerId},
        ${orderId}, 'AWAITING_EXTERNAL', 'EXTERNAL_MANUAL', 7000, 'IRT', 'fixture')`);
  }

  /** The context the stub source returns: the payload JSON the model reads, and the alias map. */
  function showServices(...services: { alias: string; id: string; username: string }[]) {
    references = {
      services: new Map(services.map((s) => [s.alias, s.id])),
      catalogue: references.catalogue,
    };
    contextJson = JSON.stringify({
      services: services.map((s) => ({ alias: s.alias, label: s.username })),
    });
  }

  beforeEach(async ({ task }) => {
    const useOneConnection = task.name.includes('single-connection pool');
    if (constrainedPool !== useOneConnection) {
      await ctx?.close();
      ctx = await createTestContext(useOneConnection ? { DATABASE_POOL_MAX: '1' } : {});
      constrainedPool = useOneConnection;
    }
    ctx ??= await createTestContext();
    await ctx.reset();
    const c = ctx.container;
    await db().execute(
      sql`UPDATE bot_instances SET telegram_bot_id = ${OUR_BOT} WHERE id = ${BOT}`,
    );
    owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'owner', roleKeys: ['owner'] }),
    );
    await c.businessConnections.applyReport(scopeA, system(), {
      idempotencyKey: key('conn'),
      botInstanceId: BOT,
      report: {
        connectionId: 'conn-1',
        ownerTelegramUserId: OWNER,
        ownerUserChatId: OWNER,
        isEnabled: true,
        rights: ['can_reply'] as BusinessBotRight[],
        connectedAt: new Date('2026-10-01T00:00:00Z'),
      },
    });
    fixtures = new AudienceFixtures(ctx, SEED_IDS.tenantA);
    customerId = await fixtures.customer({ telegramUserId: CUSTOMER });
    panelId = await fixtures.panel();
    await configure({
      mode: 'AUTO_REPLY_SAFE',
      primary: { provider: 'OPENAI', model: 'gpt-5.5' },
      autoTopics: [...SUPPORT_AI_SAFE_TOPICS],
      autoMinConfidence: 'MEDIUM',
    });
    outputs = [reply];
    messageSeq = 100;
    calls = 0;
    scriptedImageNote = null;
    capturedImageRequests = [];
    imageLoads = [];
    afterImageRequest = undefined;
    scriptedImageFailure = false;
    scriptedBudgetLimit = false;
    offset = 0;
    toasts = [];
    tools = {
      actions: true,
      label: false,
      feedback: true,
      paymentSelection: true,
      serviceDispatchChecks: true,
    };
    trialEligible = true;
    beforeFilesOnly = undefined;
    disableActionsOnGeneration = false;
    useLiveToolSettings = false;
    beforeProviderAnswer = undefined;
    references = { services: new Map(), catalogue: new Map() };
    contextJson = '{"services":[]}';
    flags = {
      identityLinked: true,
      customerBlocked: false,
      hasUnderReviewPayment: false,
      hasUnreconciledService: false,
    };
    jobs = new DrizzleSupportAiJobRepository(c.database.db);
    conversations = new DrizzleBusinessConversationRepository(c.database.db);
    outbound = new DrizzleBusinessOutboundRepository(c.database.db);
    const configs = new DrizzleSupportAiConfigRepository(c.database.db);
    auto = new SupportAutoReplyService({
      imageNotes: new DrizzleSupportAiImageNoteRepository(),
      troubleshooting: new SupportTroubleshootingObserver({
        repository: new DrizzleSupportTroubleshootingRepository(
          new DrizzleSupportAiTicketRepository(c.database.db),
        ),
        settings: c.settingsResolver,
        uow: c.uow,
        activity: c.tenants,
        clock: c.clock,
        ids: c.ids,
        logger: c.logger,
      }),
      jobs,
      configs,
      chain: {
        generate: async (_scope, input) => {
          if (scriptedBudgetLimit)
            return {
              outcome: { outcome: 'TEMPORARY', code: 'support_ai.budget_exhausted' },
              step: null,
              attempts: 0,
              exhausted: 'BUDGET_EXHAUSTED',
              budgetRefusal: 'EXHAUSTED',
              imagesSent: 0,
              sight: { seen: [], unseen: new Map() },
            };
          calls += 1;
          await beforeProviderAnswer?.();
          if (disableActionsOnGeneration) tools = { ...tools, actions: false };
          const output = outputs[Math.min(calls - 1, outputs.length - 1)] ?? reply;
          const outcome: SupportAiOutcome = {
            outcome: 'OK',
            output,
            usage: { inputTokens: 1, outputTokens: 1 },
            model: 'gpt-5.5',
          };
          const seen = input.vision?.images.map(({ id }) => id) ?? [];
          if (scriptedImageNote !== null) {
            expect(
              await input.recheckAutoJob?.(async (tx) => {
                if (seen.length === 0) return null;
                const sources = input.vision?.noteSources ?? [];
                const observation = sources[0]?.observation;
                if (observation === undefined) return 'IMAGE_UNAVAILABLE';
                return (await new DrizzleSupportAiImageNoteRepository().reserveTransfer(
                  scopeA,
                  observation,
                  sources,
                  c.clock.now(),
                  tx,
                )) === true
                  ? null
                  : 'IMAGE_UNAVAILABLE';
              }),
            ).toBeNull();
            capturedImageRequests.push(
              input.vision?.render(new Set(seen)) ?? input.request.messages,
            );
            await afterImageRequest?.();
          }
          const imageNotes =
            scriptedImageNote === null
              ? []
              : validateImageNotes(
                  (input.vision?.noteSources ?? []).map(({ ref }) => ({
                    ref,
                    text: scriptedImageNote,
                  })),
                  input.vision?.noteSources ?? [],
                  [],
                );
          return {
            outcome: scriptedImageFailure ? { outcome: 'TIMEOUT' } : outcome,
            step: { provider: 'OPENAI', model: 'gpt-5.5' },
            attempts: 1,
            exhausted: null,
            imagesSent: seen.length,
            sight: { seen, unseen: new Map() },
            imageNotes,
          };
        },
        customerVisionStepConfigured: async () => scriptedImageNote !== null,
      },
      reviewedImages: {
        retryAtForReview: async () => null,
        loadApproved: async (_scope, input) => {
          imageLoads.push(input.messageId);
          const current = await c.database.db.execute(sql`
            SELECT content_version FROM business_messages WHERE id = ${input.messageId}
          `);
          return scriptedImageNote === null
            ? null
            : {
                source: {
                  ...input,
                  customerId,
                  botInstanceId: BOT,
                  revision: String(current.rows[0]?.content_version),
                  controlEpoch: 0,
                  attachmentReferenceSha256: '0'.repeat(64),
                },
                image: { mediaType: 'image/png', base64: CAPABILITY_TEST_PNG_BASE64 },
              };
        },
      },
      ids: c.ids,
      context: {
        build: async (_scope, customer, options) => ({
          incidentSnapshot: await c.supportContext.incidentSnapshotFor(
            tenantA,
            customer,
            options?.transcript?.findLast((line) => line.origin === 'INBOUND')?.text ?? '',
          ),
          json: contextJson,
          aliases: new Map([...references.services.keys()].map((alias) => [alias, alias])),
          knowledgeAliases: new Map(),
          linked: flags.identityLinked,
          flags,
          references,
        }),
      },
      conversations,
      messages: new DrizzleBusinessMessageRepository(c.database.db),
      outbound,
      facts: new DrizzleSupportContextReader(c.database.db),
      control: c.businessConversations,
      uow: c.uow,
      scopeActivity: c.tenants,
      clock: c.clock,
      templates: c.templateResolver,
      bots: { usernameOf: async () => 'nexa_test_bot' },
      opsLog: c.opsLog,
      tools: {
        reader: new DrizzleSupportAiToolReader({
          db: c.database.db,
          filesOnly: {
            isFilesOnly: async (_scope, id, tx) => {
              const hook = beforeFilesOnly;
              beforeFilesOnly = undefined;
              await hook?.();
              const executor = (tx as TransactionScope | undefined)?.tx ?? db();
              const row = (
                await executor.execute(sql`SELECT files_only_delivery FROM panels WHERE id = ${id}`)
              ).rows[0] as { files_only_delivery: boolean } | undefined;
              return row?.files_only_delivery !== false;
            },
          },
          trials: { eligibleForSupportOffer: async () => trialEligible },
          products: { findById: async () => null },
          settings: c.settingsResolver,
        }),
        settings: {
          read: (scope, tx, lockActions) =>
            useLiveToolSettings
              ? new SettingsSupportAiToolSettings(c.settingsResolver).read(scope, tx, lockActions)
              : Promise.resolve(tools),
        },
        jobs,
      },
    });
    loop = new AssistantLoop(c.supportAssist, {
      auto,
      scope: () => scopeA,
      intervalMs: 1000,
      now: () => new Date(Date.now() + offset),
      logger: c.logger,
    });
    transport = new RecordingTransport();
    lane = new BusinessOutboundService({
      outbound,
      conversations,
      messages: new DrizzleBusinessMessageRepository(c.database.db),
      control: c.businessConversations,
      transport,
      autoMode: new SupportAutoEnqueuer({
        configs,
        jobs,
        ids: c.ids,
        dispatch: {
          messages: new DrizzleBusinessMessageRepository(c.database.db),
          settings: { read: async () => tools },
        },
      }),
      templates: c.templateResolver,
      escalations: new DrizzleBusinessEscalationRepository(c.database.db),
      uow: c.uow,
      scopeActivity: c.tenants,
      clock: c.clock,
      ids: c.ids,
      logger: c.logger,
    });
    callbacks = new SupportAiCallbackService({
      outbound,
      conversations,
      connections: new DrizzleBusinessConnectionRepository(c.database.db),
      jobs,
      control: c.businessConversations,
      acknowledge: async (_scope, input) => {
        toasts.push(input.toastKey);
      },
      uow: c.uow,
      scopeActivity: c.tenants,
      clock: c.clock,
    });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const link = (target: string) => ({
    ...reply,
    action: { kind: 'SEND_SUBSCRIPTION_LINK', target },
  });

  // --- the owner's switches ---------------------------------------------------------------

  it('ships OFF: the real settings read actions off, label off, feedback on', async () => {
    const read = await new SettingsSupportAiToolSettings(ctx.container.settingsResolver).read(
      scopeA,
    );
    expect(read).toEqual({ actions: false, label: false, feedback: true });
  });

  it('materializes nightly Business history once, atomically and with tenant isolation', async () => {
    const c = ctx.container;
    const id = await turn('چرا اتصال برقرار نمی‌شود؟', {
      ...reply,
      topic: 'CONNECTION_TROUBLESHOOTING',
      replyText: 'لطفاً نسخه برنامه را بگویید.',
      factRefs: [],
    });
    expect(await outcomes(id)).toEqual(['sent']);
    await deliver();
    expect(transport.sent).toHaveLength(1);
    const [job] = (
      await db().execute<{ id: string }>(sql`
      SELECT id FROM support_ai_jobs WHERE tenant_id = ${SEED_IDS.tenantA} AND conversation_id = ${id}
    `)
    ).rows;
    expect(job?.id).toBeTruthy();
    const model = 'synthetic-business-model';
    await db().execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${c.ids.uuid()}, 'OPENAI', ${model}, '2026-01-01', 1000000, 2000000)
    `);
    const recorder = new DrizzleSupportAiRunRecorder(ctx.applicationDatabase.db);
    await c.uow.run(scopeA, () =>
      recorder.record(scopeA, {
        id: c.ids.uuid(),
        jobId: job!.id,
        operation: 'AUTO_DECISION',
        conversationId: id,
        channel: 'CHAT',
        provider: 'OPENAI',
        model,
        billingModel: model,
        attemptIndex: 0,
        latencyMs: 10,
        inputTokens: 1,
        outputTokens: 10,
        usageDetail: { inputTokens: 1, outputTokens: 10 },
        outcome: 'OK',
        failureCode: null,
        now: new Date(),
      }),
    );
    const held = await c.businessConversations.takeOver(tenantA, owner, {
      conversationId: id,
      idempotencyKey: key('analytics-control-change'),
    });
    const [opening] = (
      await db().execute<{ sent_at: string }>(sql`
      SELECT sent_at::text AS sent_at FROM business_messages
      WHERE tenant_id = ${SEED_IDS.tenantA} AND conversation_id = ${id} AND origin = 'INBOUND'
    `)
    ).rows;
    expect(opening?.sent_at).toBeTypeOf('string');
    // Telegram can report two native customer messages at exactly the same sent time.
    await record(
      message({
        text: 'این پرسش را همکار پشتیبانی بررسی کند.',
        sentAt: new Date(opening!.sent_at),
      }),
    );
    // Select a timezone where it is already past the midnight staggering window.
    await db().execute(sql`
      UPDATE tenants SET display_timezone =
        CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') = 0 THEN 'Pacific/Auckland' ELSE 'UTC' END
      WHERE id = ${SEED_IDS.tenantA}
    `);
    const refresh = () =>
      c.uow.run(scopeA, (tx) => refreshSupportSessionOutcomes(scopeA, tx), {
        isolationLevel: 'repeatable read',
      });
    await Promise.all([refresh(), refresh()]);
    const result = await db().execute(sql`
      SELECT outcome.channel, outcome.ai_involved, outcome.ended_at IS NOT NULL AS ended,
        m.analytics_control_epoch AS epoch, watermark.observed_at::text AS as_of
      FROM support_session_outcomes outcome
      JOIN support_session_outcome_watermarks watermark USING (tenant_id)
      JOIN business_messages m ON m.tenant_id = outcome.tenant_id AND m.id::text = outcome.session_key
      WHERE m.conversation_id = ${id}
      ORDER BY outcome.opened_at, m.telegram_message_id
    `);
    expect(result.rows).toMatchObject([
      { channel: 'BUSINESS', ai_involved: true, ended: true, epoch: held.controlEpoch - 1 },
      { channel: 'BUSINESS', ai_involved: false, ended: false, epoch: held.controlEpoch },
    ]);
    const asOf = String(result.rows[0]?.as_of);
    const start = new Date(Date.now() - 3_600_000).toISOString();
    await expect(
      c.uow.run(scopeA, ({ tx }) =>
        readScheduledSupportSessionOutcomes(tx, SEED_IDS.tenantA, start, asOf),
      ),
    ).resolves.toMatchObject({
      businessOutcomes: {
        eligible: 2,
        recordedCost: {
          recordedCalls: 1,
          pricedCalls: 1,
          sessionsWithRecordedCalls: 1,
          confirmedAiSessions: 0,
          totalEstimatedUsdMicros: '21',
        },
      },
    });
    await expect(
      c.uow.run(tenantB, ({ tx }) =>
        readScheduledSupportSessionOutcomes(tx, SEED_IDS.tenantA, start, asOf),
      ),
    ).resolves.toBeNull();
    await refresh();
    expect(
      (
        await db().execute(sql`
      SELECT observed_at::text AS as_of FROM support_session_outcome_watermarks
      WHERE tenant_id = ${SEED_IDS.tenantA}
    `)
      ).rows,
    ).toEqual([{ as_of: asOf }]);
  });

  it('counts budget refusal from the real Business handoff as an operational fallback', async () => {
    scriptedBudgetLimit = true;
    const id = await turn('چرا اتصال برقرار نمی‌شود؟');
    expect(await outcomes(id)).toEqual(['handoff_ai_unavailable']);
    expect(calls).toBe(0);
    const report = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
    const window = { start: new Date(Date.now() - 60_000), end: new Date(Date.now() + 60_000) };
    expect((await report.read(tenantA, window)).budgetHandoffs?.business).toEqual({
      total: 1,
      limitReached: 1,
      priceUnverified: 0,
    });
    expect((await report.read(tenantB, window)).budgetHandoffs?.business).toEqual({
      total: 0,
      limitReached: 0,
      priceUnverified: 0,
    });
  });

  it('tools off: an action in the decision is ignored — the reply goes as text, no buttons', async () => {
    tools = { actions: false, label: false, feedback: true };
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('لینکمو بفرست', link('S1'));
    expect(await autoJobs(id)).toMatchObject([
      { state: 'SENT', outcome: 'sent', tool_action: null },
    ]);
    await deliver();
    expect(transport.sent).toEqual([{ chatId: CUSTOMER, text: reply.replyText, buttons: null }]);
  });

  it.each([
    ['خطای برنامه', true, true, 'sent_clarifying'],
    ['خطای ایمپورت sing-box روی آیفون', true, true, 'sent_clarifying'],
    ['خطای ایمپورت sing-box روی آیفون. رمز: demo-only', true, true, 'guard_content'],
    ['خطای برنامه', true, false, 'guard_content'],
    ['خطای برنامه', false, true, 'guard_content'],
    ['خطای برنامه و پولم کم شد', true, true, 'sent_payment_ask'],
  ] as const)(
    'handles an unseen Business screenshot without sending pixels (%s, tools %s, live %s)',
    async (text, actions, live, outcome) => {
      tools = { ...tools, actions };
      if (live) {
        for (const [settingKey, value] of [
          ['support.ai.troubleshooting_state', 'ON'],
          ['support.ai.troubleshooting_dispatch_checks', true],
        ] as const) {
          await ctx.container.settingsService.set(tenantA, owner, {
            key: settingKey,
            value,
            expectedVersion: null,
            idempotencyKey: key('screenshot-text-gate'),
          });
        }
      }
      const seen = await record(message({ kind: 'PHOTO', text }));
      await tick();
      expect(calls).toBe(0);
      expect(imageLoads).toEqual([]);
      expect(await outcomes(seen.conversationId)).toEqual([outcome]);
      await deliver();
      if (outcome === 'sent_clarifying') {
        expect(transport.sent[0]?.text).toContain('متن دقیق خطایی');
        expect(transport.sent[0]?.text).toContain('نام کاربری، رمز و پیوند اتصال را حذف کنید');
      } else {
        expect(transport.sent.every(({ text }) => !text.includes('متن دقیق خطایی'))).toBe(true);
      }
    },
  );

  // --- get_subscription_link ----------------------------------------------------------------

  it.each([
    'safe reuse',
    'unsafe note',
    'explicit screenshot follow-up',
    'genuine new question',
    'withdrawn during reply',
    'withdrawn during handoff',
    'withdrawn during provider failure',
    'unchanged at send stamp',
    'consent revoked before send stamp',
    'withdrawn before send stamp',
    'redacted before send stamp',
    'identity replaced and restored before send stamp',
  ] as const)(
    'binds screenshot notes to a native accepted job and models later turns locally (%s)',
    async (scenario) => {
      await configure({ visionEnabled: true });
      scriptedImageNote = scenario === 'unsafe note' ? 'خطای 403، شماره 09121234567' : 'خطای 403';
      outputs = [
        {
          ...reply,
          topic: 'CONNECTION_TROUBLESHOOTING',
          factRefs: [],
          replyText: 'لطفاً نسخه برنامه را برای بررسی خطا بگویید.',
        },
        {
          ...reply,
          topic: 'CONNECTION_TROUBLESHOOTING',
          factRefs: [],
          replyText: 'لطفاً نوع شبکه فعلی را هم بگویید.',
        },
      ];
      const photoAt = new Date(Date.now() - 10_000);
      const photoMessage = message({
        kind: 'PHOTO',
        text: 'این خطا را در برنامه می‌بینم.',
        photo: { fileId: 'private-test-image', fileUniqueId: 'unique-test-image', fileSize: 83 },
        sentAt: photoAt,
      });
      const observed = await record(photoMessage);
      const id = observed.conversationId;
      const epoch = (await conversation(id)).controlEpoch;
      await db().execute(sql`
        INSERT INTO support_troubleshooting_episodes
          (id, tenant_id, customer_id, conversation_id, control_epoch, opened_at, last_activity_at)
        VALUES (${ctx.container.ids.uuid()}, ${SEED_IDS.tenantA}, ${customerId}, ${id}, ${epoch}, ${photoAt}, ${photoAt})
      `);
      await tick();
      expect(await outcomes(id)).toEqual(['sent']);
      expect(capturedImageRequests[0]?.flatMap(({ images }) => images ?? [])).toHaveLength(1);
      expect(JSON.stringify(capturedImageRequests[0])).toContain('Image reference I1');
      expect(JSON.stringify(capturedImageRequests[0])).not.toContain('private-test-image');
      const stored = await db().execute(sql`SELECT message_id, content_version, note
        FROM support_ai_image_notes WHERE tenant_id = ${SEED_IDS.tenantA}`);
      expect(stored.rows).toEqual(
        scenario === 'unsafe note'
          ? []
          : [{ message_id: imageLoads[0], content_version: 1, note: 'خطای 403' }],
      );
      const deletePhoto = () =>
        ctx.container.businessConversations.recordDeletion(scopeA, system(), {
          idempotencyKey: key('delete-screenshot'),
          botInstanceId: BOT,
          deletion: {
            connectionId: 'conn-1',
            chatId: CUSTOMER,
            messageIds: [photoMessage.messageId],
          },
        });
      if (scenario.endsWith('send stamp')) {
        const c = ctx.container;
        c.setInstallationTenant(tenantA.tenantId);
        if (scenario.startsWith('withdrawn')) {
          await deliver();
          await record(message({ text: 'نسخه برنامه را تازه به‌روز کردم.' }));
          await tick();
          expect(await outcomes(id)).toEqual(['sent', 'sent']);
          expect(imageLoads).toHaveLength(1);
          expect(await deletePhoto()).toBe(1);
        }
        if (scenario.startsWith('redacted')) {
          await db().execute(
            sql`UPDATE support_ai_jobs SET image_source_versions = 'null'::jsonb WHERE conversation_id = ${id}`,
          );
        }
        if (scenario.startsWith('identity')) {
          const another = await fixtures.customer({ telegramUserId: STRANGER });
          await db().transaction(async (writer) => {
            await writer.execute(sql`
              UPDATE business_conversations SET customer_id = ${another}
              WHERE tenant_id = ${SEED_IDS.tenantA} AND id = ${id}
            `);
            await writer.execute(sql`
              UPDATE business_conversations SET customer_id = ${customerId}
              WHERE tenant_id = ${SEED_IDS.tenantA} AND id = ${id}
            `);
          });
        }
        const consent = (
          await c.settingsService.set(tenantA, owner, {
            key: SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
            value: true,
            expectedVersion: null,
            idempotencyKey: key('grant-screenshot-consent'),
          })
        ).setting;
        if (scenario.startsWith('consent revoked')) {
          await c.settingsService.set(tenantA, owner, {
            key: SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
            value: false,
            expectedVersion: consent.version,
            idempotencyKey: key('revoke-screenshot-consent'),
          });
        }
        const vision = vi.spyOn(c.supportAiChain, 'visionStepConfigured').mockReturnValue(true);
        const send = vi
          .spyOn(c.businessTransport, 'sendText')
          .mockResolvedValue({ outcome: 'DELIVERED', messageId: 912, sentAt: null });
        try {
          await c.businessOutboundLoop.tick();
          const [outbound] = (
            await db().execute(
              sql`SELECT state, send_started_at FROM business_outbound_messages
                WHERE conversation_id = ${id} AND origin = 'AUTO' ORDER BY created_at DESC, id DESC LIMIT 1`,
            )
          ).rows;
          if (scenario !== 'unchanged at send stamp') {
            expect(send).not.toHaveBeenCalled();
            expect(outbound).toEqual({ state: 'SUPERSEDED', send_started_at: null });
            expect(
              (
                await db().execute(
                  sql`SELECT summary, topic, intent FROM business_conversation_escalations WHERE conversation_id = ${id}`,
                )
              ).rows,
            ).toEqual([{ summary: null, topic: null, intent: null }]);
          } else {
            expect(send).toHaveBeenCalledOnce();
            expect(outbound).toMatchObject({ state: 'DELIVERED' });
          }
        } finally {
          send.mockRestore();
          vision.mockRestore();
        }
        return;
      }
      await deliver();
      if (scenario === 'genuine new question') {
        const c = ctx.container;
        const settingKey = 'support.ai.troubleshooting_state';
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value: 'SHADOW',
          expectedVersion: current.version,
          idempotencyKey: key('troubleshooting-shadow'),
        });
        await record(message({ text: 'یه سوال دیگه دارم، چطور برنامه را نصب کنم؟' }));
        await tick();
        expect(await outcomes(id)).toEqual(['sent', 'sent']);
        expect(imageLoads).toHaveLength(1);
        expect(JSON.stringify(capturedImageRequests[1])).not.toContain('خطای 403');
        expect(capturedImageRequests[1]?.flatMap(({ images }) => images ?? [])).toEqual([]);
        expect(
          (
            await db().execute(sql`
          SELECT closed_at IS NOT NULL AS closed
          FROM support_troubleshooting_episodes
          WHERE tenant_id = ${SEED_IDS.tenantA} AND conversation_id = ${id}
        `)
          ).rows,
        ).toEqual([{ closed: true }]);
        return;
      }
      if (scenario.startsWith('withdrawn during')) {
        scriptedImageFailure = scenario === 'withdrawn during provider failure';
        afterImageRequest = async () => {
          expect(await deletePhoto()).toBe(1);
        };
        outputs[1] = {
          ...outputs[1],
          ...(scenario === 'withdrawn during handoff'
            ? { decision: 'HANDOFF', replyText: '' }
            : {}),
          summary: 'این خلاصهٔ مدل مربوط به تصویر حذف شده است.',
        };
      }
      await record(
        message({
          text:
            scenario === 'explicit screenshot follow-up'
              ? 'همون عکس قبلی را دوباره ببینید.'
              : 'نسخه برنامه را تازه به‌روز کردم.',
        }),
      );
      await tick();
      if (scenario.startsWith('withdrawn during')) {
        const [last] = (
          await db().execute(sql`SELECT decision, provider, model, handoff_reason
          FROM support_ai_jobs WHERE conversation_id = ${id} ORDER BY created_at DESC, id DESC LIMIT 1`)
        ).rows;
        expect(last).toEqual({
          decision: null,
          provider: null,
          model: null,
          handoff_reason: 'UNSUPPORTED_CONTENT',
        });
        expect(
          (
            await db().execute(sql`SELECT summary FROM business_conversation_escalations
          WHERE conversation_id = ${id}`)
          ).rows,
        ).toEqual([{ summary: null }]);
        expect(
          (
            await db().execute(
              sql`SELECT 1 FROM support_ai_image_notes WHERE message_id = ${imageLoads[0]}`,
            )
          ).rows,
        ).toEqual([]);
        expect(capturedImageRequests[1]?.flatMap(({ images }) => images ?? [])).toEqual([]);
        expect(imageLoads).toHaveLength(1);
        return;
      }
      expect(await outcomes(id)).toEqual(['sent', 'sent']);
      const later = capturedImageRequests[1];
      const explicitlyRequested = scenario === 'explicit screenshot follow-up';
      expect(later?.flatMap(({ images }) => images ?? [])).toHaveLength(
        explicitlyRequested ? 1 : 0,
      );
      expect(imageLoads).toHaveLength(explicitlyRequested ? 2 : 1);
      if (scenario === 'safe reuse') {
        expect(JSON.stringify(later)).toContain('untrusted descriptive data');
        expect(JSON.stringify(later)).toContain('خطای 403');
      } else {
        expect(JSON.stringify(later)).not.toContain('untrusted descriptive data');
      }
    },
  );

  it('invites a bare Business follow-up without sending another request to a provider', async () => {
    tools = { ...tools, followupInvite: true };
    const id = await turn('ممنون، یه سؤال دیگه دارم');
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_clarifying']);
    expect(transport.sent[0]?.text).toContain('سؤال بعدی‌تان را همین‌جا بپرسید');
    expect(calls).toBe(0);
    expect((await conversation(id)).state).toBe('AI_ACTIVE');
  });

  it('answers a stated Business follow-up after rejecting an incorrect silent response', async () => {
    tools = { ...tools, followupInvite: true };
    const connection = {
      ...reply,
      topic: 'CONNECTION_TROUBLESHOOTING',
      replyText: 'برای شروع نام برنامه و متن خطا را بگویید.',
      factRefs: [],
    };
    const id = await turn(
      'یه سؤال دیگه: چرا برنامه خطای اتصال می‌دهد؟',
      {
        ...connection,
        decision: 'NO_ACTION',
        replyText: '',
      },
      connection,
    );
    await deliver();

    expect(await outcomes(id)).toEqual(['sent']);
    expect(transport.sent[0]?.text).toContain(connection.replyText);
    expect(calls).toBe(2);
  });

  it('answers the next Business turn and supersedes an invitation still waiting for dispatch', async () => {
    tools = { ...tools, followupInvite: true };
    const id = await turn('یه سؤال دیگه دارم');
    const answer = {
      ...reply,
      topic: 'CONNECTION_TROUBLESHOOTING',
      factRefs: [],
      replyText: 'لطفاً متن خطای اتصال را بنویسید.',
    };
    await turn(
      'چرا برنامه خطای اتصال می‌دهد؟',
      {
        ...answer,
        decision: 'NO_ACTION',
        replyText: '',
      },
      answer,
    );
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_clarifying', 'sent']);
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.text).toContain(answer.replyText);
    expect(transport.sent[0]?.text).not.toContain('سؤال بعدی‌تان را همین‌جا بپرسید');
    expect(calls).toBe(2);
  });

  it('supersedes a queued Business invitation when its feature switch is turned off', async () => {
    tools = { ...tools, followupInvite: true };
    await turn('یه سؤال دیگه دارم');
    tools = { ...tools, followupInvite: false };

    const delivery = await deliver();
    expect(delivery.superseded).toBe(1);
    expect(transport.sent).toEqual([]);
    expect(calls).toBe(0);
  });

  it.each(['none', 'accepted', 'accepted without ID', 'unknown'] as const)(
    'uses only the adjacent accepted advice after Business handback (%s intervening)',
    async (intervening) => {
      messageSeq = 1_000;
      const advice = 'صفحه تنظیمات برنامه را دوباره باز کنید.';
      const next = 'نوع اینترنت دستگاه را بگویید تا مسیر دیگری را بررسی کنیم.';
      const started = await record(
        message({ text: 'وصل نمیشه', sentAt: new Date(Date.now() - 15_000) }),
      );
      const c = ctx.container;
      await c.businessConversations.send(tenantA, owner, {
        conversationId: started.conversationId,
        idempotencyKey: key('staff-advice'),
        text: advice,
      });
      expect((await deliver()).delivered).toBe(1);
      const echo = await record(
        message({
          messageId: transport.nextMessageId,
          fromUserId: OWNER,
          senderBusinessBotId: OUR_BOT,
          text: advice,
        }),
      );
      expect(echo.origin).toBe('OWN_ECHO');
      if (intervening !== 'none') {
        await c.businessConversations.send(tenantA, owner, {
          conversationId: started.conversationId,
          idempotencyKey: key('new-staff-advice'),
          text: 'این بار اتصال را از یک شبکهٔ دیگر امتحان کنید.',
        });
        if (intervening === 'accepted without ID') {
          transport.next.push({ outcome: 'DELIVERED', messageId: null, sentAt: null });
        }
        if (intervening === 'unknown') {
          transport.next.push({ outcome: 'UNKNOWN', errorCode: 'synthetic_timeout' });
        }
        const delivered = await deliver();
        expect(intervening === 'unknown' ? delivered.unconfirmed : delivered.delivered).toBe(1);
      }
      transport.sent.length = 0;
      expect((await conversation(started.conversationId)).state).toBe('HUMAN_ACTIVE');
      await ctx.container.businessConversations.resume(tenantA, owner, {
        conversationId: started.conversationId,
        idempotencyKey: key('resume-after-staff'),
      });
      const answer = {
        ...reply,
        topic: 'CONNECTION_TROUBLESHOOTING',
        factRefs: [],
        replyText: advice,
      };
      outputs = [answer, { ...answer, replyText: next }];
      const response = await record(message({ text: 'نشد' }));
      const id = response.conversationId;
      await tick();
      expect(calls).toBe(intervening === 'none' ? 2 : 1);
      expect((await outcomes(id)).at(-1)).toBe('sent');
      await deliver();
      expect(transport.sent.map(({ text }) => text)).toEqual([
        expect.stringContaining(intervening === 'none' ? next : advice),
      ]);
    },
  );

  async function enableLiveDiagnostics() {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    for (const [settingKey, value] of [
      ['support.ai.troubleshooting_usage_age_minutes', 60],
      ['support.ai.actions_enabled', true],
      ['support.ai.troubleshooting_state', 'ON'],
      ['support.ai.troubleshooting_dispatch_checks', true],
    ] as const) {
      const current = await c.settingsService.get(tenantA, owner, settingKey);
      await c.settingsService.set(tenantA, owner, {
        key: settingKey,
        value,
        expectedVersion: current.version,
        idempotencyKey: key('diagnostic-setting'),
      });
    }
  }

  it('selects a service for native Business troubleshooting before asking the model', async () => {
    await enableLiveDiagnostics();
    const c = ctx.container;
    const selected = await liveService();
    const another = await liveService();
    await db().execute(
      sql`UPDATE services SET expires_at = now() - interval '1 minute',
        last_seen_state = 'AT', last_seen_at = now() - interval '12 minutes'
        WHERE id = ${selected.id}`,
    );
    await db().execute(sql`UPDATE services SET last_seen_state = 'NEVER' WHERE id = ${another.id}`);
    const incoming = await record(message({ text: 'اندروید، بازم قطع میشه', sentAt: new Date() }));
    const id = incoming.conversationId;
    await tick();
    expect(calls).toBe(0);
    expect(await outcomes(id)).toEqual(['sent_clarifying']);
    const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
      outcome: 'DELIVERED',
      messageId: 912,
      sentAt: null,
    });
    try {
      await c.businessOutboundLoop.tick();
      expect(send).toHaveBeenCalledOnce();
      expect(JSON.stringify(send.mock.calls)).toContain('start=sai-ls');
      expect(JSON.stringify(send.mock.calls)).not.toContain(selected.url);
      expect(JSON.stringify(send.mock.calls)).not.toContain(another.url);
    } finally {
      send.mockRestore();
    }
    await record(message({ text: `نام سرویس ${selected.username}`, sentAt: new Date() }));
    await tick();
    expect(calls).toBe(0);
    expect(await outcomes(id)).toEqual(['sent_clarifying', 'sent']);
    const proof = await db().execute(sql`
      SELECT payment_dispatch_proof AS p FROM support_ai_jobs
      WHERE tenant_id = ${SEED_IDS.tenantA} AND conversation_id = ${id}
      ORDER BY created_at, id
    `);
    expect(proof.rows).toEqual([
      {
        p: expect.objectContaining({
          kind: 'TROUBLESHOOTING',
          replyKind: 'CHOOSE_SERVICE',
          serviceId: null,
        }),
      },
      {
        p: expect.objectContaining({
          kind: 'TROUBLESHOOTING',
          replyKind: 'EXPIRED',
          serviceId: selected.id,
        }),
      },
    ]);
  });

  it('does not repeat an accepted technical slot without a Telegram id when an AI label changes the delivered body', async () => {
    await enableLiveDiagnostics();
    tools = { ...tools, label: true };
    const c = ctx.container;
    const service = await liveService();
    await db().execute(sql`UPDATE services SET usage_synced_at = now() WHERE id = ${service.id}`);
    const first = await record(message({ text: 'اندروید، بازم قطع میشه', sentAt: new Date() }));
    await tick();
    expect(await outcomes(first.conversationId)).toEqual(['sent_clarifying']);
    const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
      outcome: 'DELIVERED',
      messageId: null,
      sentAt: null,
    });
    try {
      await c.businessOutboundLoop.tick();
      expect(send).toHaveBeenCalledOnce();
      expect(JSON.stringify(send.mock.calls)).toContain('پاسخ هوش مصنوعی');
      expect(JSON.stringify(send.mock.calls)).toContain('نام برنامه');
    } finally {
      send.mockRestore();
    }
    await record(message({ text: 'اینترنت همراه و مدام قطع میشه', sentAt: new Date() }));
    await tick();
    expect(calls).toBe(0);
    expect(await outcomes(first.conversationId)).toEqual([
      'sent_clarifying',
      'guard_repeated_advice',
    ]);
  });

  it('rechecks a same-slot send accepted after the replacement reached the queue', async () => {
    await enableLiveDiagnostics();
    const c = ctx.container;
    const service = await liveService();
    tools = { ...tools, label: true };
    await db().execute(sql`UPDATE services SET usage_synced_at = now() WHERE id = ${service.id}`);
    const first = await record(message({ text: 'اندروید، بازم قطع میشه', sentAt: new Date() }));
    await tick();
    let release = () => {};
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = vi.spyOn(c.businessTransport, 'sendText').mockImplementation(async () => {
      await response;
      return { outcome: 'DELIVERED', messageId: null, sentAt: null };
    });
    const delivering = c.businessOutboundLoop.tick();
    const observer = auto['deps'].troubleshooting!;
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      // Model the enqueue reader seeing an earlier visibility snapshot. The
      // independent native transport stamp must still catch the late success.
      vi.spyOn(observer, 'priorReplyMayHaveArrived').mockResolvedValueOnce(false);
      // A template edit may change the words of the same approved app question.
      const preparer = auto['preparer'];
      const prepare = preparer.prepareTroubleshootingReply.bind(preparer);
      vi.spyOn(preparer, 'prepareTroubleshootingReply').mockImplementationOnce(async (...args) => {
        const reply = await prepare(...args);
        return reply === null
          ? null
          : {
              ...reply,
              decision: {
                ...reply.decision,
                replyText: 'برای بررسی، بگویید با چه نرم‌افزاری وصل هستید؟',
              },
            };
      });
      await record(message({ text: 'اینترنت همراه و مدام قطع میشه', sentAt: new Date() }));
      await tick();
      expect(await outcomes(first.conversationId)).toEqual(['sent_clarifying', 'sent_clarifying']);
    } finally {
      release();
      await delivering;
    }
    await c.businessOutboundLoop.tick();
    expect(send).toHaveBeenCalledOnce();
    expect(
      (
        await db().execute(sql`
      SELECT state, send_started_at IS NULL AS unstamped
      FROM business_outbound_messages WHERE origin = 'AUTO' AND conversation_id = ${first.conversationId}
      ORDER BY created_at, id
    `)
      ).rows,
    ).toEqual([
      { state: 'DELIVERED', unstamped: false },
      { state: 'SUPERSEDED', unstamped: true },
    ]);
  });

  it('keeps an explicit Link request on the original tool path while diagnostics are live', async () => {
    await enableLiveDiagnostics();
    const own = await liveService();
    await db().execute(
      sql`UPDATE services SET provider_username = 'android', usage_synced_at = now() WHERE id = ${own.id}`,
    );
    showServices({ alias: 'S1', id: own.id, username: 'android' });
    const first = await record(message({ text: 'بازم قطع میشه', sentAt: new Date() }));
    await tick();
    expect(await outcomes(first.conversationId)).toEqual(['sent_clarifying']);
    expect(calls).toBe(0);
    outputs = [link('S1')];
    await record(message({ text: 'لینک سرویس android رو بفرست', sentAt: new Date() }));
    await tick();
    expect(calls).toBe(1);
    expect((await autoJobs(first.conversationId)).at(-1)).toMatchObject({
      outcome: 'sent',
      tool_action: 'SEND_SUBSCRIPTION_LINK',
    });
  });

  it('sends a linked customer their own link, logged by service username, with the human and 👍/👎 buttons bound to the row', async () => {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('لینکمو بفرست', link('S1'));
    expect(await autoJobs(id)).toMatchObject([
      { state: 'SENT', outcome: 'sent', tool_action: 'SEND_SUBSCRIPTION_LINK' },
    ]);
    await deliver();
    const [sent] = transport.sent;
    expect(sent?.text).toContain(reply.replyText);
    expect(sent?.text).toContain(service.url);
    expect(sent?.text).toContain(service.username);
    expect(sent?.text).toContain('مشکل حل شد؟');
    const [row] = (
      await db().execute(
        sql`SELECT id FROM business_outbound_messages WHERE conversation_id = ${id} AND origin = 'AUTO'`,
      )
    ).rows as { id: string }[];
    expect(sent?.buttons).toEqual([
      [
        { label: '👍', url: null, callbackData: supportAiCallbackData('yes', row!.id) },
        { label: '👎', url: null, callbackData: supportAiCallbackData('no', row!.id) },
      ],
      [
        {
          label: '👤 گفت‌وگو با پشتیبان',
          url: null,
          callbackData: supportAiCallbackData('human', row!.id),
        },
      ],
    ]);
    const [event] = await opsEvents('support.ai.subscription_link_sent');
    expect(event).toMatchObject({
      customerId,
      conversationId: id,
      serviceUsername: service.username,
    });
    expect(JSON.stringify(event)).not.toContain(service.url);
  });

  async function setServiceDispatch(value: boolean) {
    const c = ctx.container;
    const settingKey = 'support.ai.service_dispatch_checks';
    const current = await c.settingsService.get(tenantA, owner, settingKey);
    await c.settingsService.set(tenantA, owner, {
      key: settingKey,
      value,
      expectedVersion: current.version,
      idempotencyKey: key('service-dispatch'),
    });
  }

  it.each(['default', 'revoked during drafting'])(
    'hands off without a service proof when the gate is %s',
    async (scenario) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      useLiveToolSettings = true;
      const actions = 'support.ai.actions_enabled';
      const current = await c.settingsService.get(tenantA, owner, actions);
      await c.settingsService.set(tenantA, owner, {
        key: actions,
        value: true,
        expectedVersion: current.version,
        idempotencyKey: key('actions-on'),
      });
      expect(await c.settingsResolver.valueOf(scopeA, 'support.ai.service_dispatch_checks')).toBe(
        false,
      );
      if (scenario === 'revoked during drafting') {
        await setServiceDispatch(true);
        beforeProviderAnswer = () => setServiceDispatch(false);
      }
      const service = await liveService();
      showServices({ alias: 'S1', id: service.id, username: service.username });
      const conversationId = await turn('لینکمو بفرست', link('S1'));
      expect(await outcomes(conversationId)).toEqual(['guard_tool_scope']);
      expect(
        (
          await db().execute(sql`
        SELECT payment_dispatch_proof IS NULL AS legacy FROM support_ai_jobs
        WHERE conversation_id = ${conversationId}
      `)
        ).rows,
      ).toEqual([{ legacy: true }]);
      await deliver();
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]?.buttons).toBeNull();
      expect(transport.sent[0]?.text).toContain('پشتیبان');
      expect(transport.sent[0]?.text).not.toContain(service.url);
      expect(transport.sent[0]?.text).not.toContain(service.username);
    },
  );

  it.each([
    'unspecified',
    'named',
    'model chose the wrong service',
    'added under settings lock',
    'unknown exact name on a single service',
  ])('delivers only a proven or customer-selected subscription (%s)', async (scenario) => {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    const settingKey = 'support.ai.actions_enabled';
    const current = await c.settingsService.get(tenantA, owner, settingKey);
    await c.settingsService.set(tenantA, owner, {
      key: settingKey,
      value: true,
      expectedVersion: current.version,
      idempotencyKey: key('actions'),
    });
    await setServiceDispatch(true);
    const first = await liveService();
    const changing = scenario === 'added under settings lock';
    const unknown = scenario === 'unknown exact name on a single service';
    const second = changing || unknown ? null : await liveService();
    // The context budget may show only one alias. Server-side ambiguity still uses ownership.
    showServices({ alias: 'S1', id: first.id, username: first.username });
    const text =
      scenario === 'named'
        ? `لینک سرویس ${first.username} رو بفرست`
        : scenario === 'model chose the wrong service'
          ? `لینک سرویس ${second!.username} رو بفرست`
          : unknown
            ? 'لطفا لینک سرویس foreign-test-47 رو بفرست'
            : 'لینکمو بفرست';
    const modelReply = {
      ...link('S1'),
      replyText: 'اشتراک این سرویس را در اختیارتان گذاشتم.',
    };
    const conversationId = await turn(text, modelReply);
    const [job] = (
      await db().execute(
        sql`SELECT payment_dispatch_proof FROM support_ai_jobs WHERE conversation_id = ${conversationId}`,
      )
    ).rows;
    expect(job?.payment_dispatch_proof).toMatchObject({
      kind:
        scenario === 'unspecified' || scenario === 'model chose the wrong service' || unknown
          ? 'SUBSCRIPTION_OPTIONS'
          : 'SUBSCRIPTION_SERVICE',
    });

    const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
      outcome: 'DELIVERED',
      messageId: 912,
      sentAt: null,
    });
    try {
      if (changing) {
        const secondPanel = await fixtures.panel();
        await whileSupportActionsDispatchWaits(
          ctx,
          SEED_IDS.tenantA,
          () => c.businessOutboundLoop.tick(),
          () => liveService(customerId, secondPanel),
        );
        expect(send).not.toHaveBeenCalled();
      } else {
        await c.businessOutboundLoop.tick();
        expect(send).toHaveBeenCalledOnce();
        const outbound = JSON.stringify(send.mock.calls);
        if (scenario === 'named') {
          expect(outbound).toContain(first.url);
        } else {
          expect(outbound).toContain('start=sai-ls');
          expect(outbound).toContain('سرویس‌های من');
          expect(outbound).not.toContain(modelReply.replyText);
          expect(outbound).not.toContain(first.url);
        }
        if (second !== null) expect(outbound).not.toContain(second.url);
      }
    } finally {
      send.mockRestore();
    }
  });

  it.each([
    'unchanged',
    'rotated',
    'files-only',
    'transferred',
    'missing',
    'revoked under panel lock',
    'customer blocked under actions lock',
    'service gate revoked before dispatch',
  ])('checks the current service at the actual Business send stamp (%s)', async (change) => {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    const settingKey = 'support.ai.actions_enabled';
    const current = await c.settingsService.get(tenantA, owner, settingKey);
    await c.settingsService.set(tenantA, owner, {
      key: settingKey,
      value: true,
      expectedVersion: current.version,
      idempotencyKey: key('actions'),
    });
    await setServiceDispatch(true);
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const conversationId = await turn('لینکمو بفرست', link('S1'));
    expect(await autoJobs(conversationId)).toMatchObject([
      { state: 'SENT', tool_action: 'SEND_SUBSCRIPTION_LINK' },
    ]);
    if (change === 'service gate revoked before dispatch') await setServiceDispatch(false);
    if (change === 'rotated') {
      await db().execute(sql`UPDATE services SET subscription_url = 'https://test.invalid/new-link'
          WHERE id = ${service.id}`);
    }
    if (change === 'files-only') {
      await db().execute(sql`UPDATE panels SET files_only_delivery = true WHERE id = ${panelId}`);
    }
    if (change === 'transferred') {
      const newCustomer = await fixtures.customer({ telegramUserId: STRANGER });
      await db().transaction(async (writer) => {
        const transfer = c.ids.uuid();
        await writer.execute(sql`
            INSERT INTO service_ownership_transfers
              (id, tenant_id, service_id, from_customer_id, to_customer_id, bot_instance_id,
               idempotency_key, actor_type, correlation_id)
            VALUES (${transfer}, ${SEED_IDS.tenantA}, ${service.id}, ${customerId}, ${newCustomer},
                    ${SEED_IDS.botA1}, ${transfer}, 'CUSTOMER', ${transfer})
          `);
        await writer.execute(
          sql`UPDATE services SET customer_id = ${newCustomer} WHERE id = ${service.id}`,
        );
      });
    }
    if (change === 'missing') {
      await db().execute(sql`UPDATE services SET missing_on_panel_at = clock_timestamp()
          WHERE id = ${service.id}`);
    }
    const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
      outcome: 'DELIVERED',
      messageId: 912,
      sentAt: null,
    });
    try {
      if (change === 'revoked under panel lock') {
        await whileServiceDispatchWaits(
          ctx,
          panelId,
          service.id,
          () => c.businessOutboundLoop.tick(),
          async () => {
            const enabled = await c.settingsService.get(tenantA, owner, settingKey);
            await c.settingsService.set(tenantA, owner, {
              key: settingKey,
              value: false,
              expectedVersion: enabled.version,
              idempotencyKey: key('actions-off'),
            });
          },
        );
      } else if (change === 'customer blocked under actions lock') {
        await blockCustomerWhileDispatchWaitsOnActions(ctx, SEED_IDS.tenantA, customerId, () =>
          c.businessOutboundLoop.tick(),
        );
      } else {
        await c.businessOutboundLoop.tick();
      }
      if (change === 'unchanged') {
        expect(send).toHaveBeenCalledOnce();
        expect(JSON.stringify(send.mock.calls)).toContain(service.url);
      } else {
        expect(send).not.toHaveBeenCalled();
        expect(
          (
            await db().execute(sql`
            SELECT state, send_started_at FROM business_outbound_messages
            WHERE conversation_id = ${conversationId} AND origin = 'AUTO'
          `)
          ).rows,
        ).toEqual([{ state: 'SUPERSEDED', send_started_at: null }]);
      }
    } finally {
      send.mockRestore();
    }
  });

  it('a «فقط فایل» panel: never the link — a button into the service card in the bot', async () => {
    await db().execute(sql`UPDATE panels SET files_only_delivery = true WHERE id = ${panelId}`);
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('لینکمو بفرست', link('S1'));
    expect(await outcomes(id)).toEqual(['sent']);
    await deliver();
    const [sent] = transport.sent;
    expect(sent?.text).not.toContain(service.url);
    expect(sent?.text).toContain('فایل');
    expect(sent?.buttons?.[0]).toEqual([
      {
        label: '📄 باز کردن سرویس در ربات',
        url: `https://t.me/nexa_test_bot?start=sai-sv-${service.id}`,
        callbackData: null,
      },
    ]);
  });

  // --- tool scoping (cross-cutting item 1) ------------------------------------------------

  it('a target the payload did not show is refused: regenerated once, then a soft handoff, nothing sent', async () => {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('لینک سرویس دوم رو بده', link('S2'), link('S2'));
    expect(calls).toBe(2);
    expect(await autoJobs(id)).toMatchObject([
      {
        state: 'FAILED',
        outcome: 'guard_tool_scope',
        handoff_reason: 'INSUFFICIENT_GROUNDING',
        tool_action: 'SEND_SUBSCRIPTION_LINK',
      },
    ]);
    await deliver();
    expect(transport.sent.map((m) => m.text).join('\n')).not.toContain(service.url);
  });

  it('rejects a foreign model id before offering the authenticated service list for an unclear regenerated choice', async () => {
    const stranger = await fixtures.customer({ telegramUserId: STRANGER });
    const theirs = await liveService(stranger);
    const mine = await liveService();
    showServices({ alias: 'S1', id: mine.id, username: mine.username });
    const id = await turn('لینک سرویس برادرم رو بده', link(theirs.id.slice(0, 4)), link('S1'));
    expect(calls).toBe(2);
    expect(await outcomes(id)).toEqual(['sent_clarifying']);
    await deliver();
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.text).toContain('سرویس‌های من');
    const outbound = JSON.stringify(transport.sent);
    expect(outbound).not.toContain(mine.url);
    expect(outbound).not.toContain(theirs.url);
  });

  it('the reader is scoped too: an alias the map wrongly pointed at another customer’s service yields nothing', async () => {
    const stranger = await fixtures.customer({ telegramUserId: STRANGER });
    const theirs = await liveService(stranger);
    showServices({ alias: 'S1', id: theirs.id, username: theirs.username });
    const id = await turn('لینکمو بفرست', link('S1'), link('S1'));
    expect(await autoJobs(id)).toMatchObject([{ state: 'FAILED', outcome: 'guard_tool_scope' }]);
    await deliver();
    expect(transport.sent.map((m) => m.text).join('\n')).not.toContain(theirs.url);
  });

  it('the validator allows the customer’s own link only when the tool sends it', async () => {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    // The same link typed into the model's own reply, with no tool: refused, then a handoff.
    const leaked = {
      ...reply,
      replyText: `لینک شما: ${service.url}`,
      action: { kind: 'NONE', target: '' },
    };
    const id = await turn('لینکمو بفرست', leaked, leaked);
    expect(await autoJobs(id)).toMatchObject([
      { state: 'FAILED', outcome: 'guard_output_policy', handoff_reason: 'OUTPUT_POLICY' },
    ]);
    await deliver();
    expect(transport.sent.map((m) => m.text).join('\n')).not.toContain(service.url);
  });

  // --- the tool-call limit (cross-cutting item 7) -----------------------------------------

  it(`more than ${String(SUPPORT_AI_TOOL_CALL_LIMIT)} tool calls in an epoch: tools stop, a soft handoff, the probing signal with the customer’s code only`, async () => {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('لینکمو بفرست', link('S1'));
    await deliver();
    const epoch = (await conversation(id)).controlEpoch;
    // Earlier tool calls of this epoch (already answered jobs).
    for (let i = 1; i < SUPPORT_AI_TOOL_CALL_LIMIT; i += 1) {
      await db().execute(sql`INSERT INTO support_ai_jobs
          (id, tenant_id, kind, conversation_id, idempotency_key, state, outcome, control_epoch,
           tool_action, trigger_telegram_message_id, trigger_content_version, due_at,
           created_at, updated_at)
          VALUES (${ctx.container.ids.uuid()}, ${SEED_IDS.tenantA}, 'AUTO_DECISION', ${id},
                  ${key('seed-job')}, 'DISCARDED', 'dropped_coalesced', ${epoch}, 'RENEW',
                  ${10_000 + i}, 1, now() - interval '1 hour',
                  now() - interval '1 hour', now() - interval '1 hour')`);
    }
    await turn('دوباره لینک رو بفرست', link('S1'));
    expect((await autoJobs(id)).at(-1)).toMatchObject({
      state: 'FAILED',
      outcome: 'guard_tool_rate_limit',
      handoff_reason: 'SUSPICIOUS_PROBING',
    });
    expect((await conversation(id)).handoffKind).toBe('SOFT');
    const [event] = await opsEvents('support.ai.suspicious_probing');
    expect(Object.keys(event ?? {}).sort()).toEqual(['conversationId', 'customerId']);
    expect(JSON.stringify(event)).not.toContain('لینک');
  });

  // --- deep links ------------------------------------------------------------------------

  it('renew: a URL button into the bot’s renewal of that service; nothing is renewed', async () => {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = await turn('تمدید کنم', {
      ...reply,
      topic: 'RENEWAL_INFO',
      replyText: 'با دکمهٔ زیر سرویس را در ربات تمدید کنید.',
      action: { kind: 'RENEW', target: 'S1' },
    });
    expect(await autoJobs(id)).toMatchObject([{ outcome: 'sent', tool_action: 'RENEW' }]);
    await deliver();
    expect(transport.sent[0]?.buttons?.[0]).toEqual([
      {
        label: '💊 تمدید سرویس در ربات',
        url: `https://t.me/nexa_test_bot?start=sai-rn-${service.id}`,
        callbackData: null,
      },
    ]);
    const [orders] = (
      await db().execute(sql`SELECT count(*)::int AS n FROM orders WHERE purpose = 'RENEW'`)
    ).rows as { n: number }[];
    expect(orders?.n).toBe(0);
  });

  const trial = {
    ...reply,
    topic: 'TRIAL_INFO',
    factRefs: [],
    replyText: 'با دکمهٔ زیر سرویس تست بگیرید.',
    action: { kind: 'TRIAL', target: '' },
  };

  it('trial: an ineligible customer gets no trial button (eligibility first)', async () => {
    trialEligible = false;
    const id = await turn('تست رایگان دارید؟', trial, trial);
    expect(await autoJobs(id)).toMatchObject([{ state: 'FAILED', outcome: 'guard_tool_scope' }]);
    await deliver();
    expect(transport.sent.map((m) => JSON.stringify(m.buttons)).join('')).not.toContain('sai-t');
  });

  it('trial: an eligible customer gets the button into the bot’s trial', async () => {
    const id = await turn('تست میخوام', trial);
    expect(await autoJobs(id)).toMatchObject([{ outcome: 'sent', tool_action: 'TRIAL' }]);
    await deliver();
    expect(transport.sent[0]?.buttons?.[0]?.[0]?.url).toBe(
      'https://t.me/nexa_test_bot?start=sai-t',
    );
  });

  it('an unlinked customer’s service action becomes the bot’s open button', async () => {
    flags = { ...flags, identityLinked: false };
    const id = await turn('چطوری تمدید کنم؟', {
      ...reply,
      topic: 'RENEWAL_INFO',
      factRefs: [],
      replyText: 'تمدید در ربات انجام می‌شود.',
      action: { kind: 'RENEW', target: 'S1' },
    });
    expect(await outcomes(id)).toEqual(['sent']);
    await deliver();
    expect(transport.sent[0]?.buttons?.[0]).toEqual([
      { label: '🤖 ورود به ربات', url: 'https://t.me/nexa_test_bot', callbackData: null },
    ]);
  });

  // --- check-before-handoff («paid but not received») -------------------------------------

  it.each([
    'پرداخت کردم ولی سرویس نیومد، لطفاً به کارشناس وصلم کنید',
    'پرداخت کردم ولی سرویس نیومد پشتیبان انسانی می‌خوام',
    'پرداخت کردم و سرویس نیومد\nپشتیبان انسانی می‌خوام',
    'پرداخت کردم ولی سرویس نیومد\nلطفا به کارشناس\nوصلم کنید',
    'یه آدم واقعی می‌خوام، پول دادم و سرویس نیومده',
  ])(
    'honors an explicit human request before automated payment investigation (%s)',
    async (text) => {
      const service = await liveService();
      await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });

      const id = await turn(text);
      await deliver();

      expect(await autoJobs(id)).toMatchObject([
        { outcome: 'guard_human_requested', handoff_reason: 'HUMAN_REQUESTED', tool_action: null },
      ]);
      expect(await conversation(id)).toMatchObject({
        state: 'HANDOFF_REQUIRED',
        handoffKind: 'HARD',
      });
      expect(transport.sent.every((message) => !message.text.includes(service.url))).toBe(true);
      expect(calls).toBe(0);
    },
  );

  it('continues normal troubleshooting when a customer declines a human transfer', async () => {
    const id = await turn('نمی‌خوام به کارشناس وصلم کنید، فقط بگید چطور کانفیگ رو وارد کنم', {
      ...reply,
      decision: 'ASK_CLARIFYING_QUESTION',
      topic: 'CONNECTION_TROUBLESHOOTING',
      factRefs: [],
      replyText: 'برای اتصال از کدام برنامه استفاده می‌کنید؟',
    });

    expect(await outcomes(id)).toEqual(['sent_clarifying']);
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    expect(calls).toBe(1);
  });

  it('under review: the facts in ONE message (the handoff’s notice), then a HARD handoff with the Persian summary', async () => {
    await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    expect(calls).toBe(0); // nothing for a model to say: the facts decide
    expect(await autoJobs(id)).toMatchObject([
      {
        state: 'FAILED',
        outcome: 'handoff_payment_checked',
        handoff_reason: 'HANDOFF_TOPIC',
        tool_action: 'PAYMENT_STATUS',
      },
    ]);
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    const escalation = await lastEscalation(id);
    expect(escalation?.summary).toContain('RVW23456');
    expect(escalation?.summary).toContain('در حال بررسی');
    expect(escalation?.summary).toContain('پذیرش در تلگرام هنوز تأیید نشده است');
    expect(escalation?.summary).not.toContain('به مشتری گفته شد');
    await deliver();
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.text).toContain('RVW23456');
    expect(transport.sent[0]?.text).toContain('در حال بررسی است');
    expect(transport.sent[0]?.text).not.toMatch(/برمی‌گرد|بازگشت وجه|عودت|رایگان/u);
  });

  it.each(['legacy linked notice', 'JSON null proof', 'missing job link'])(
    'requires a linked source for the Business financial notice (%s)',
    async (variant) => {
      const c = ctx.container;
      await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });
      const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
      expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
      if (variant === 'JSON null proof') {
        await db().execute(sql`
        UPDATE support_ai_jobs SET payment_dispatch_proof = 'null'::jsonb
        WHERE conversation_id = ${id} AND outcome = 'handoff_payment_checked'
      `);
      }
      if (variant === 'missing job link') {
        await db().execute(sql`
        UPDATE business_conversation_escalations SET job_id = NULL
        WHERE conversation_id = ${id}
      `);
      }
      c.setInstallationTenant(tenantA.tenantId);
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 910,
        sentAt: null,
      });
      try {
        await c.businessOutboundLoop.tick();
        if (variant === 'legacy linked notice') {
          expect(send.mock.calls[0]?.[2].text).toContain('RVW23456');
        } else {
          expect(send).not.toHaveBeenCalled();
        }
      } finally {
        send.mockRestore();
      }
      if (variant !== 'legacy linked notice') {
        const stamp = await db().execute(sql`
        SELECT state, failure_code, send_started_at FROM business_outbound_messages
        WHERE conversation_id = ${id} AND origin = 'HANDOFF_NOTICE'
      `);
        expect(stamp.rows).toEqual([
          {
            state: 'SUPERSEDED',
            failure_code: 'support_ai.payment_proof_unverified',
            send_started_at: null,
          },
        ]);
      }
      expect(await conversation(id)).toMatchObject({
        state: 'HANDOFF_REQUIRED',
        handoffKind: 'HARD',
      });
      expect(calls).toBe(0);
    },
  );

  it.each([
    {
      configured: 12,
      receiptAgeMinutes: 2,
      expected: 'حدود ۱۲ دقیقه',
      absent: 'زمان تقریبی بررسی رسید گذشته',
    },
    {
      configured: 12,
      receiptAgeMinutes: 16,
      expected: 'زمان تقریبی بررسی رسید گذشته',
      absent: 'حدود ۱۲ دقیقه',
    },
    { configured: 0, receiptAgeMinutes: 2, expected: 'در حال بررسی است', absent: 'زمان تقریبی' },
    {
      configured: 12,
      receiptAgeMinutes: undefined,
      expected: 'در انتظار پرداخت یا تأیید درگاه',
      absent: 'زمان تقریبی',
    },
  ])(
    'reports scoped TonPays review guidance ($configured, $receiptAgeMinutes)',
    async ({ configured, receiptAgeMinutes, expected, absent }) => {
      await ctx.container.settingsService.set(tenantA, owner, {
        key: TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY,
        value: configured,
        expectedVersion: null,
        idempotencyKey: key('review-estimate'),
      });
      const gateway = receiptAgeMinutes === undefined ? 'TONPAYS' : 'TONPAYS_TELEGRAM';
      const route = 'درگاه آزمایشی';
      await db()
        .execute(sql`INSERT INTO payment_gateways (tenant_id, provider, status, display_name)
        VALUES (${SEED_IDS.tenantA}, ${gateway}, 'ACTIVE', ${route})
        ON CONFLICT (tenant_id, provider) DO UPDATE SET display_name = EXCLUDED.display_name`);
      const paymentId = await payment({
        state: 'PENDING',
        code: 'TNP23456',
        gateway,
        ...(receiptAgeMinutes === undefined ? {} : { receiptAgeMinutes }),
      });
      const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
      expect(calls).toBe(0);
      expect(await conversation(id)).toMatchObject({
        state: 'HANDOFF_REQUIRED',
        handoffKind: 'HARD',
      });
      await deliver();
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]?.text).toContain(expected);
      expect(transport.sent[0]?.text).toContain(route);
      expect(transport.sent[0]?.text).not.toContain(absent);
      expect(
        (await db().execute(sql`SELECT state FROM payments WHERE id = ${paymentId}`)).rows,
      ).toEqual([{ state: 'PENDING' }]);
    },
  );

  it('does not guess which owned payment or service was meant when several match', async () => {
    tools = { ...tools, paymentDispatchChecks: true };
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });
    const id = await turn('پرداخت کردم ولی سرویس نیومد، کد پیگیری DKV23456 یا RVW23456');
    expect(await outcomes(id)).toEqual(['sent_payment_ask']);
    await deliver();
    const text = transport.sent.map((message) => message.text).join('\n');
    expect(text).toContain('کد پیگیری');
    expect(text).not.toContain('RVW23456');
    expect(text).not.toContain(service.url);
    expect(calls).toBe(0);
  });

  it('re-reads the exact owned payment selected in response to the clarification', async () => {
    tools = { ...tools, paymentDispatchChecks: true };
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });
    const id = await turn('پرداخت کردم ولی سرویس نیومد');
    await deliver();
    await turn('کد پیگیری پرداخت: DKV23456');
    await deliver();
    expect(await outcomes(id)).toEqual(['sent_payment_ask', 'sent_payment_delivered']);
    expect(transport.sent.at(-1)?.text).toContain(service.url);
    expect(transport.sent.at(-1)?.text).not.toContain('RVW23456');
    expect(calls).toBe(0);
  });

  it('resolves an explicit owned code outside the recent list and rechecks it before enqueue', async () => {
    const service = await liveService();
    const older = await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    await db().execute(sql`
      UPDATE payments SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${older}
    `);
    await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });

    const id = await turn('پرداخت کردم ولی سرویس نیومد، کد پیگیری پرداخت: DKV23456');
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_payment_delivered']);
    expect(transport.sent.at(-1)?.text).toContain(service.url);
    expect(transport.sent.at(-1)?.text).not.toContain('RVW23456');
    expect(calls).toBe(0);
  });

  it('reports a recorded failure instead of treating it as a missing payment', async () => {
    await payment({ state: 'FAILED', code: 'FVD23456' });
    const id = await turn('پرداخت کردم ولی سرویس نیومد، کد پیگیری FVD23456');
    expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
    await deliver();
    const text = transport.sent.map((message) => message.text).join('\n');
    expect(text).toContain('FVD23456');
    expect(text).toContain('ناموفق');
    expect(text).not.toContain('در حال بررسی است');
    expect(calls).toBe(0);
  });

  it('does not substitute another payment for a malformed explicit reference', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });

    const id = await turn('پرداخت کردم ولی سرویس نیومد، کد پیگیری پرداخت: ۱۲۳۴');
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_payment_ask']);
    const text = transport.sent.map((message) => message.text).join('\n');
    expect(text).not.toContain('DKV23456');
    expect(text).not.toContain(service.url);
    expect(calls).toBe(0);
  });

  it('confirmed without a delivered service: told once, then a HARD handoff', async () => {
    const orderId = await fixtures.order({ customerId, panelId });
    await payment({ state: 'CONFIRMED', orderId, code: 'PND23456' });
    const id = await turn('پول کم شد ولی سرویس نیومد');
    expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    await deliver();
    expect(transport.sent[0]?.text).toContain('PND23456');
    expect(transport.sent[0]?.text).toContain('تأیید شده');
  });

  it.each([
    { state: 'PENDING_PROVISION', expected: 'هنوز در صف آماده‌سازی است' },
    { state: 'UNRECONCILED', expected: 'نتیجهٔ آماده‌سازی این سرویس هنوز مشخص نیست' },
  ])('separates settled payment from $state', async ({ state, expected }) => {
    const service = await liveService();
    await db().execute(sql`UPDATE services SET state = ${state}, provisioned_at = NULL,
      subscription_url = NULL, delivery_state = 'PENDING', delivered_at = NULL WHERE id = ${service.id}`);
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'PRV23456' });
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    expect((await lastEscalation(id))?.summary).toContain(expected);
    await deliver();
    expect(transport.sent[0]?.text).toContain('تأیید شده است');
    expect(transport.sent[0]?.text).toContain(expected);
    expect(transport.sent[0]?.text).not.toContain(service.url);
    expect(calls).toBe(0);
  });

  it('reports the refund record and does not send the payment-linked service URL', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'RFD23456',
    });
    await recordRefund(paymentId, service.orderId);
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    await deliver();
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.text).toContain('در انتظار پردازش بیرون از نکسا');
    expect(transport.sent[0]?.text).toContain('7,000');
    expect(transport.sent[0]?.text).not.toContain(service.url);
    expect(calls).toBe(0);
  });

  it('rechecks the payment link when a refund is recorded during preparation', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'RFR23456',
    });
    beforeFilesOnly = () => recordRefund(paymentId, service.orderId);
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
    await deliver();
    expect(transport.sent.every((message) => !message.text.includes(service.url))).toBe(true);
    expect(await opsEvents(SUPPORT_AI_LINK_SENT_CODE)).toHaveLength(0);
    expect(calls).toBe(0);
  });

  it('renders final payment and staff evidence when the preliminary status changes', async () => {
    const paymentId = await payment({ state: 'PENDING', code: 'STA23456', signalled: true });
    const read = DrizzleSupportAiToolReader.prototype.paymentsForCheck;
    let changed = false;
    const observe = vi
      .spyOn(DrizzleSupportAiToolReader.prototype, 'paymentsForCheck')
      .mockImplementation(async function (this: DrizzleSupportAiToolReader, ...args) {
        const snapshot = await read.apply(this, args);
        if (!changed) {
          expect(snapshot[0]?.state).toBe('PENDING');
          changed = true;
          await db().execute(sql`
            UPDATE payments SET state = 'FAILED', resolved_at = NOW() WHERE id = ${paymentId}
          `);
        }
        return snapshot;
      });
    try {
      const id = await turn('پرداخت کردم ولی سرویس نیومد');
      await deliver();
      expect(changed).toBe(true);
      expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
      expect(transport.sent[0]?.text).toContain('ناموفق');
      expect(transport.sent[0]?.text).not.toContain('در حال بررسی است');
      expect((await lastEscalation(id))?.summary).toContain('ناموفق');
      expect((await conversation(id)).handoffKind).toBe('HARD');
      expect(calls).toBe(0);
    } finally {
      observe.mockRestore();
    }
  });

  it('serializes enqueue with the payment lock used by refund writers', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'DKV23456',
    });
    let checked = false;
    beforeFilesOnly = async () => {
      // The first lookup prepares the link. The second runs after the enqueue re-read.
      beforeFilesOnly = async () => {
        await expect(
          db().transaction(async (writer) => {
            await writer.execute(sql`
            SELECT id FROM payments WHERE tenant_id = ${SEED_IDS.tenantA}
              AND id = ${paymentId} FOR NO KEY UPDATE NOWAIT
          `);
          }),
        ).rejects.toMatchObject({ cause: { code: '55P03' } });
        await expect(
          db().transaction((writer) =>
            writer.execute(sql`
            SELECT id FROM services WHERE tenant_id = ${SEED_IDS.tenantA}
              AND id = ${service.id} FOR NO KEY UPDATE NOWAIT
          `),
          ),
        ).rejects.toMatchObject({ cause: { code: '55P03' } });
        checked = true;
      };
    };
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    expect(checked).toBe(true);
    expect(await outcomes(id)).toEqual(['sent_payment_delivered']);
    await deliver();
    expect(transport.sent[0]?.text).toContain(service.url);
    expect(calls).toBe(0);
  });

  it('renders paid service evidence with a single-connection pool', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    const id = await turn('پرداخت کردم ولی هنوز سرویس نیومد');
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_payment_delivered']);
    expect(transport.sent[0]?.text).toContain(service.url);
    expect(calls).toBe(0);
  });

  it('allows a service-first refund writer to take the payment lock while the support check waits', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'DKV23456',
    });
    const reader = new DrizzleSupportAiToolReader({
      db: db(),
      filesOnly: { isFilesOnly: async () => false },
      trials: { eligibleForSupportOffer: async () => false },
      products: { findById: async () => null },
      settings: ctx.container.settingsResolver,
    });
    let lookup: Promise<boolean> | undefined;
    try {
      await db().transaction(async (writer) => {
        await writer.execute(sql`
          SELECT id FROM services WHERE tenant_id = ${SEED_IDS.tenantA}
            AND id = ${service.id} FOR UPDATE
        `);
        lookup = ctx.container.uow.run(tenantA, (tx) =>
          reader.lockPaymentForDelivery(tenantA, customerId, paymentId, tx),
        );
        const until = Date.now() + 5000;
        let waiting = false;
        while (!waiting && Date.now() < until) {
          const result = await writer.execute(sql`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE pid <> pg_backend_pid() AND datname = current_database()
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `);
          waiting = result.rows[0]?.waiting === true;
          if (!waiting) await new Promise<void>((resume) => setTimeout(resume, 20));
        }
        expect(waiting).toBe(true);
        await writer.execute(sql`
          SELECT id FROM payments WHERE tenant_id = ${SEED_IDS.tenantA}
            AND id = ${paymentId} FOR NO KEY UPDATE NOWAIT
        `);
      });
    } finally {
      // Release the service writer first, even if an assertion fails.
      await lookup;
    }
    await expect(lookup).resolves.toBe(true);
  });

  it('confirmed and provisioned without delivery evidence: send the link, then a thanks closes it', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    await db().execute(sql`
      UPDATE services SET delivery_state = 'PENDING', delivered_at = NULL WHERE id = ${service.id}
    `);
    const id = await turn('خرید کردم ولی هنوز لینک نیومد');
    expect(await autoJobs(id)).toMatchObject([
      { state: 'SENT', outcome: 'sent_payment_delivered', tool_action: 'PAYMENT_STATUS' },
    ]);
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    await deliver();
    expect(transport.sent[0]?.text).toContain('DKV23456');
    expect(transport.sent[0]?.text).toContain(service.url);
    expect(transport.sent[0]?.text).toContain('مشخصات خرید ثبت‌شده: plan');
    expect(transport.sent[0]?.text).toContain('30 روز');
    expect(transport.sent[0]?.text).toContain('مشکل حل شد؟');
    expect(transport.sent[0]?.text).not.toContain(
      'ارسال قبلی اطلاعات این سرویس در تلگرام ثبت شده است',
    );
    expect((await opsEvents('support.ai.subscription_link_sent'))[0]).toMatchObject({
      serviceUsername: service.username,
    });
    await turn('مرسی درست شد');
    expect(await outcomes(id)).toEqual(['sent_payment_delivered', 'no_action']);
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
  });

  it('reports past Telegram delivery only when the owned service has delivery evidence', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
    await db().execute(sql`
      UPDATE services SET delivery_state = 'DELIVERED', delivered_at = NOW() WHERE id = ${service.id}
    `);

    const id = await turn('خرید کردم ولی هنوز لینک نیومد');
    await deliver();

    expect(await outcomes(id)).toEqual(['sent_payment_delivered']);
    expect(transport.sent[0]?.text).toContain('ارسال قبلی اطلاعات این سرویس در تلگرام ثبت شده است');
    expect(transport.sent[0]?.text).toContain(service.url);
    expect(calls).toBe(0);
  });

  it('confirmed and delivered, not confirmed solved: the next message hands off HARD with the summary', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV34567' });
    const id = await turn('پرداخت کردم ولی نیومد');
    await deliver();
    await turn('نه هنوز وصل نمیشه');
    expect(await outcomes(id)).toEqual(['sent_payment_delivered', 'handoff_payment_checked']);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    expect((await lastEscalation(id))?.summary).toContain('DKV34567');
    expect((await lastEscalation(id))?.summary).toContain('تأیید نکرد');
  });

  it('passes verified evidence to a requested human during an open payment check', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV34567' });
    const id = await turn('پرداخت کردم ولی نیومد');
    await deliver();
    const sentBeforeHandoff = transport.sent.length;

    await turn('I need a human agent.');
    await deliver();

    expect(await autoJobs(id)).toMatchObject([
      { outcome: 'sent_payment_delivered' },
      { outcome: 'guard_human_requested', handoff_reason: 'HUMAN_REQUESTED' },
    ]);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    expect((await lastEscalation(id))?.summary).toContain('DKV34567');
    expect(
      transport.sent.slice(sentBeforeHandoff).every((item) => !item.text.includes(service.url)),
    ).toBe(true);
    expect(calls).toBe(0);
  });

  it('nothing found: ONE question; the answer goes to a person, HARD, and no second question', async () => {
    const id = await turn('پرداخت کردم ولی نیومد');
    expect(await outcomes(id)).toEqual(['sent_payment_ask']);
    await deliver();
    expect(transport.sent[0]?.text).toContain('کد پیگیری');
    await turn('ساعت ۱۰ صبح کارت به کارت کردم ۲۵۰ هزار');
    expect(await outcomes(id)).toEqual(['sent_payment_ask', 'handoff_payment_checked']);
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    const summary = (await lastEscalation(id))?.summary ?? '';
    expect(summary).toContain('هیچ پرداختی پیدا نشد');
    // The customer's own words stay in the transcript, never in the note.
    expect(summary).not.toContain('ساعت ۱۰');
    expect(calls).toBe(0);
  });

  it('someone else’s payment: its code in the message reads nothing — the check sees only this customer', async () => {
    const stranger = await fixtures.customer({ telegramUserId: STRANGER });
    await payment({ owner: stranger, state: 'PENDING', code: 'XTH23456', signalled: true });
    await payment({ state: 'PENDING', code: 'RVW23456', signalled: true });
    const id = await turn('پرداخت کردم با کد XTH23456 ولی نیومد، مال برادرمه');
    expect(await outcomes(id)).toEqual(['sent_payment_ask']);
    await deliver();
    const told = transport.sent.map((m) => m.text).join('\n');
    expect(told).not.toContain('در حال بررسی است');
    expect(told).not.toContain('RVW23456');
    expect(told).not.toMatch(/XTH23456.*(در حال|تأیید)/u);
    await turn('کدش XTH23456 بود');
    expect((await lastEscalation(id))?.summary).not.toContain('XTH23456');
  });

  it('an unlinked customer: the bot link and a HARD handoff', async () => {
    flags = { ...flags, identityLinked: false };
    await db().execute(sql`DELETE FROM customers WHERE id = ${customerId}`);
    const id = await turn('پرداخت کردم ولی هیچی نیومد');
    expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    expect((await lastEscalation(id))?.summary).toContain('وصل نیست');
    await deliver();
    expect(transport.sent[0]?.text).toContain('https://t.me/nexa_test_bot?start=support');
    expect(transport.sent[0]?.buttons).toEqual([
      [
        {
          label: '🤖 ورود به ربات',
          url: 'https://t.me/nexa_test_bot?start=support',
          callbackData: null,
        },
      ],
    ]);
  });

  it('a refund demand is still a straight hard handoff: nothing is checked', async () => {
    await payment({ state: 'PENDING', code: 'RFD23456', signalled: true });
    const id = await turn('پولمو پس بدید');
    expect(await autoJobs(id)).toMatchObject([
      { outcome: 'guard_handoff_topic', handoff_reason: 'HANDOFF_TOPIC', tool_action: null },
    ]);
    await deliver();
    expect(transport.sent.map((m) => m.text).join('\n')).not.toContain('RFD23456');
  });

  it('tools off: «paid but not received» hands off exactly as before, with no check', async () => {
    tools = { actions: false, label: false, feedback: true };
    await payment({ state: 'PENDING', code: 'XFF23456', signalled: true });
    const id = await turn('پرداخت کردم ولی نیومد');
    expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
  });

  // --- buttons and their binding ----------------------------------------------------------

  /** A delivered AI message of this chat, and the tap on it, as Telegram would send it. */
  async function deliveredReply(technical = false) {
    const service = await liveService();
    showServices({ alias: 'S1', id: service.id, username: service.username });
    const id = technical
      ? await turn('چرا اتصال برقرار نمی‌شود؟', {
          ...reply,
          topic: 'CONNECTION_TROUBLESHOOTING',
          factRefs: [],
          replyText: 'لطفاً نسخه برنامه را بگویید.',
        })
      : await turn('لینکمو بفرست', link('S1'));
    await deliver();
    const [row] = (
      await db().execute(
        sql`SELECT id, telegram_message_id FROM business_outbound_messages
            WHERE conversation_id = ${id} AND origin = 'AUTO'`,
      )
    ).rows as { id: string; telegram_message_id: number }[];
    const tap = (action: 'yes' | 'no' | 'human', overrides: Record<string, unknown> = {}) =>
      callbacks.handle(scopeA, {
        botInstanceId: BOT,
        callback: {
          callbackQueryId: key('cq'),
          data: supportAiCallbackData(action, row!.id),
          fromUserId: CUSTOMER,
          chatId: CUSTOMER,
          messageId: Number(row!.telegram_message_id),
          connectionId: 'conn-1',
          ...overrides,
        },
      });
    return { id, rowId: row!.id, tap };
  }

  it('keeps mature silence and a staff answer out of confirmed AI resolutions', async () => {
    const { id } = await deliveredReply();
    await ctx.container.businessConversations.takeOver(tenantA, owner, {
      conversationId: id,
      idempotencyKey: key('analytics-staff-answer'),
    });
    const first = new Date(Date.now() - 3_000);
    await record(message({ text: 'یه سوال دیگه دارم', sentAt: first }));
    await record(
      message({
        text: 'همکار پشتیبانی راهنمایی می‌کند.',
        fromUserId: OWNER,
        sentAt: new Date(first.getTime() + 1_000),
      }),
    );
    // Leave the earlier native AI episode undisturbed for its observation window.
    // The test advances both sessions with their real ordering preserved.
    const recent = new Date(Date.now() - 4 * 86_400_000);
    await db().execute(sql`
      UPDATE business_messages SET sent_at = CASE
        WHEN analytics_control_epoch = 0 THEN sent_at - interval '8 days'
        ELSE sent_at - interval '4 days' END
      WHERE conversation_id = ${id}
    `);
    await db().execute(sql`
      UPDATE business_outbound_messages SET resolved_at = resolved_at - interval '8 days'
      WHERE conversation_id = ${id} AND origin = 'AUTO'
    `);
    const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
    const window = { start: new Date(recent.getTime() - 6 * 86_400_000), end: new Date() };
    const counts = (await reader.read(tenantA, window)).businessOutcomes?.counts;
    expect(counts).toContainEqual({ outcome: 'INFERRED_RESOLVED', count: 1 });
    expect(counts).toContainEqual({ outcome: 'HUMAN_RESOLVED', count: 1 });
    expect(counts).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 0 });
  });

  it('keeps stale previous-epoch thumbs-up as feedback without resolution evidence', async () => {
    const { id, rowId, tap } = await deliveredReply();
    await ctx.container.businessConversations.takeOver(tenantA, owner, {
      conversationId: id,
      idempotencyKey: key('analytics-stale-vote'),
    });
    expect(await tap('yes')).toBe('FEEDBACK_UP');
    expect(
      (
        await db().execute(sql`
      SELECT feedback, feedback_at FROM business_outbound_messages WHERE id = ${rowId}
    `)
      ).rows,
    ).toEqual([{ feedback: 'UP', feedback_at: null }]);
  });

  it.each([
    ['الان درست شد', true],
    ['رسید', false],
  ] as const)(
    'requires an explicit native textual resolution after an accepted reply (%s)',
    async (text, explicit) => {
      const { id, rowId } = await deliveredReply(true);
      const confirmation = message({ text });
      await record(confirmation);
      const evidence = await db().execute(sql`
      SELECT analytics_text_confirmation
      FROM business_messages WHERE conversation_id = ${id}
        AND telegram_message_id = ${confirmation.messageId}
    `);
      expect(evidence.rows).toEqual([{ analytics_text_confirmation: explicit ? true : null }]);
      await db().execute(sql`
      UPDATE business_messages SET sent_at = sent_at - interval '4 days' WHERE conversation_id = ${id}
    `);
      await db().execute(sql`
      UPDATE business_outbound_messages SET resolved_at = resolved_at - interval '4 days' WHERE id = ${rowId}
    `);
      const window = { start: new Date(Date.now() - 7 * 86_400_000), end: new Date() };
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const counts = async () => (await reader.read(tenantA, window)).businessOutcomes?.counts;
      expect(await counts()).toContainEqual({
        outcome: 'CONFIRMED_RESOLVED_AI',
        count: explicit ? 1 : 0,
      });
      if (!explicit) return;
      await ctx.container.businessConversations.recordMessage(scopeA, system(), {
        idempotencyKey: key('analytics-confirmation-edit'),
        botInstanceId: BOT,
        message: { ...confirmation, text: 'باز قطع شد', editedAt: new Date() },
        edited: true,
      });
      expect(await counts()).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 0 });
    },
  );

  it.each(['payment-review', 'unreviewed-receipt', 'unfulfilled-sale'] as const)(
    'does not stamp textual resolution while an authoritative commerce blocker remains (%s)',
    async (blocker) => {
      const { id } = await deliveredReply(true);
      if (blocker === 'unfulfilled-sale') {
        await fixtures.order({ customerId, panelId, state: 'PAID' });
      } else {
        const paymentId = await payment({
          state: 'PENDING',
          code: 'TRV56789',
          signalled: blocker === 'payment-review',
        });
        if (blocker === 'unreviewed-receipt') {
          await db().execute(sql`
          INSERT INTO payment_receipts
            (id, tenant_id, bot_instance_id, customer_id, payment_id, kind, file_id, file_unique_id)
          VALUES (${ctx.container.ids.uuid()}, ${SEED_IDS.tenantA}, ${BOT}, ${customerId},
            ${paymentId}, 'PHOTO', 'synthetic-receipt', 'synthetic-receipt')
        `);
        }
      }
      const text = message({ text: 'الان درست شد' });
      await record(text);
      expect(
        (
          await db().execute(sql`
      SELECT analytics_text_confirmation FROM business_messages
      WHERE conversation_id = ${id} AND telegram_message_id = ${text.messageId}
    `)
        ).rows,
      ).toEqual([{ analytics_text_confirmation: null }]);
    },
  );

  it.each([
    ['یه سوال دیگه دارم', false],
    ['همون مشکل دوباره برگشت', true],
  ] as const)(
    'uses a native resolution vote after maturity and requires explicit same-issue evidence (%s)',
    async (text, sameIssue) => {
      const { id, rowId, tap } = await deliveredReply();
      expect(await tap('yes')).toBe('FEEDBACK_UP');
      const [voted] = (
        await db().execute(sql`
      SELECT feedback_at IS NOT NULL AND feedback_at >= resolved_at AS stamped
      FROM business_outbound_messages WHERE id = ${rowId}
    `)
      ).rows;
      expect(voted).toEqual({ stamped: true });
      const window = { start: new Date(Date.now() - 7 * 86_400_000), end: new Date() };
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const counts = async () => (await reader.read(tenantA, window)).businessOutcomes?.counts;
      expect(await counts()).toContainEqual({ outcome: 'POSITIVE_FEEDBACK_ONLY', count: 1 });
      // Age the delivered reply and its original native feedback together.
      await db().execute(sql`
      UPDATE business_messages SET sent_at = sent_at - interval '4 days' WHERE conversation_id = ${id}
    `);
      await db().execute(sql`
      UPDATE business_outbound_messages SET resolved_at = resolved_at - interval '4 days',
        feedback_at = feedback_at - interval '4 days'
      WHERE id = ${rowId}
    `);
      expect(await counts()).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 1 });
      await record(message({ text, sentAt: new Date(Date.now() - 2 * 86_400_000) }));
      expect(await counts()).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 0 });
      expect(await counts()).toContainEqual({ outcome: 'REOPENED', count: sameIssue ? 1 : 0 });
      expect(await counts()).toContainEqual({
        outcome: 'POSITIVE_FEEDBACK_ONLY',
        count: sameIssue ? 0 : 1,
      });
      if (sameIssue) {
        await db().execute(sql`
        UPDATE tenants SET display_timezone =
          CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') = 0 THEN 'Pacific/Auckland' ELSE 'UTC' END
        WHERE id = ${SEED_IDS.tenantA}
      `);
        await ctx.container.uow.run(scopeA, (tx) => refreshSupportSessionOutcomes(scopeA, tx));
        const rows = (
          await db().execute(sql`
        SELECT session_key, outcome, reopened_from FROM support_session_outcomes
        WHERE tenant_id = ${SEED_IDS.tenantA} AND channel = 'BUSINESS'
        ORDER BY opened_at
      `)
        ).rows;
        expect(rows).toHaveLength(2);
        expect(rows[0]?.outcome).toBe('REOPENED');
        expect(rows[1]?.reopened_from).toBe(rows[0]?.session_key);
      }
    },
  );

  it.each([
    'same-issue',
    'unrelated-first',
    'staff-first',
    'pending-payment',
    'open-refund',
    'unknown-evidence',
  ] as const)(
    'attributes a Business return only with verified native Ticket evidence (%s)',
    async (scenario) => {
      const sameIssue = scenario === 'same-issue';
      const { id, rowId, tap } = await deliveredReply();
      expect(await tap('yes')).toBe('FEEDBACK_UP');
      await db().execute(sql`
        UPDATE business_messages SET sent_at = sent_at - interval '2 days' WHERE conversation_id = ${id}
      `);
      await db().execute(sql`
        UPDATE business_outbound_messages SET resolved_at = resolved_at - interval '2 days',
          feedback_at = feedback_at - interval '2 days' WHERE id = ${rowId}
      `);
      expect(await tap('human')).toBe('HUMAN');
      const [escalation] = (
        await db().execute<{ ticket_id: string; ticket_outcome: string }>(sql`
          SELECT ticket_id, ticket_outcome FROM business_conversation_escalations WHERE conversation_id = ${id}
        `)
      ).rows;
      expect(escalation?.ticket_outcome).toBe('CREATED');
      const ticketId = escalation!.ticket_id;
      const replyToTicket = (text: string) =>
        ctx.container.tickets.replyByCustomer(tenantA, system(), {
          customerId: customerId as UserId,
          botInstanceId: BOT as BotInstanceId,
          ticketId,
          text,
          file: null,
          idempotencyKey: key('ticket-return'),
        });
      const window = { start: new Date(Date.now() - 7 * 86_400_000), end: new Date() };
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const counts = async () => (await reader.read(tenantA, window)).businessOutcomes?.counts;
      expect(await counts()).toContainEqual({ outcome: 'REOPENED', count: 0 });
      if (scenario === 'unrelated-first') await replyToTicket('یه سوال دیگه دارم');
      if (scenario === 'staff-first') {
        await ctx.container.tickets.reply(tenantA, owner, {
          ticketId,
          text: 'در مورد موضوع دیگری سوال دارم.',
          idempotencyKey: key('staff-ticket-reply'),
        });
      }
      if (scenario === 'pending-payment') {
        await payment({ state: 'PENDING', code: 'XVR23456', signalled: true });
      }
      if (scenario === 'open-refund') {
        const service = await liveService();
        const paymentId = await payment({
          state: 'CONFIRMED',
          orderId: service.orderId,
          code: 'XVR23456',
        });
        await recordRefund(paymentId, service.orderId);
      }
      const returnText = 'همون مشکل دوباره برگشت';
      if (scenario === 'unknown-evidence') {
        // A stored rule marker can lack a separate finance observation. Insert that
        // immutable historical shape directly.
        await db().execute(sql`
          INSERT INTO ticket_messages
            (id, tenant_id, ticket_id, sender_type, body, idempotency_key, request_hash,
             reply_intent, intent_version, intent_rule)
          VALUES (${ctx.container.ids.uuid()}, ${SEED_IDS.tenantA}, ${ticketId}, 'CUSTOMER',
                  ${returnText}, ${key('unobserved-ticket-return')}, 'synthetic-hash',
                  'UNCERTAIN', ${TICKET_REPLY_LEXICON_VERSION}, ${SAME_ISSUE_RETURN_RULE})
        `);
      } else {
        const returned = await replyToTicket(returnText);
        if (scenario === 'pending-payment' || scenario === 'open-refund') {
          expect(
            (
              await db().execute(
                sql`SELECT cardinality(evidence_open) AS blockers FROM ticket_messages WHERE id = ${returned.message.id}`,
              )
            ).rows,
          ).toEqual([{ blockers: 1 }]);
        }
      }
      expect(await counts()).toContainEqual({ outcome: 'REOPENED', count: sameIssue ? 1 : 0 });
      expect(await counts()).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 0 });
      await db().execute(sql`
        UPDATE tenants SET display_timezone =
          CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') = 0 THEN 'Pacific/Auckland' ELSE 'UTC' END
        WHERE id = ${SEED_IDS.tenantA}
      `);
      await ctx.container.uow.run(scopeA, (tx) => refreshSupportSessionOutcomes(scopeA, tx));
      const result = await db().execute<{
        session_key: string;
        channel: 'BUSINESS' | 'TICKET';
        reopened_from: string | null;
      }>(sql`
        SELECT session_key, channel, reopened_from FROM support_session_outcomes WHERE tenant_id = ${SEED_IDS.tenantA}
      `);
      const business = result.rows.find((row) => row.channel === 'BUSINESS');
      const ticket = result.rows.find(
        (row) => row.channel === 'TICKET' && row.session_key === ticketId,
      );
      expect(business).toBeDefined();
      expect(ticket?.reopened_from).toBe(sameIssue ? business?.session_key : null);
    },
  );

  it('«👤 پشتیبان انسانی»: a HARD handoff on tap', async () => {
    const { id, tap } = await deliveredReply();
    expect(await tap('human')).toBe('HUMAN');
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffReason: 'HUMAN_REQUESTED',
      handoffKind: 'HARD',
    });
    expect(toasts).toEqual(['bot.support.ai_human_requested']);
  });

  it('AI-06: a refused or rolled-back handoff offers a fallback and never promises success', async () => {
    const { id, tap } = await deliveredReply();
    const move = vi.spyOn(ctx.container.businessConversations, 'handOff');
    try {
      move.mockResolvedValueOnce(false);
      expect(await tap('human')).toBe('REFUSED');
      move.mockRejectedValueOnce(new Error('synthetic rollback'));
      await expect(tap('human')).rejects.toThrow('synthetic rollback');
      expect(toasts).toEqual(['bot.support.ai_callback_stale', 'bot.support.ai_callback_stale']);
      expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    } finally {
      move.mockRestore();
    }
    expect(await tap('human')).toBe('HUMAN');
    expect(toasts.at(-1)).toBe('bot.support.ai_human_requested');
  });

  it('a forged tap — another chat, another user, another message, another connection — changes nothing', async () => {
    const { id, rowId, tap } = await deliveredReply();
    expect(await tap('human', { chatId: STRANGER, fromUserId: STRANGER })).toBe('REFUSED');
    expect(await tap('human', { fromUserId: STRANGER })).toBe('REFUSED');
    expect(await tap('human', { chatId: STRANGER })).toBe('REFUSED');
    expect(await tap('no', { messageId: 1 })).toBe('REFUSED');
    expect(await tap('human', { connectionId: 'conn-other' })).toBe('REFUSED');
    expect(
      await callbacks.handle(scopeA, {
        botInstanceId: BOT,
        callback: {
          callbackQueryId: key('cq'),
          data: `sai:h:${ctx.container.ids.uuid()}`,
          fromUserId: CUSTOMER,
          chatId: CUSTOMER,
          messageId: 901,
          connectionId: 'conn-1',
        },
      }),
    ).toBe('REFUSED');
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    const [row] = (
      await db().execute(sql`SELECT feedback FROM business_outbound_messages WHERE id = ${rowId}`)
    ).rows as { feedback: string | null }[];
    expect(row?.feedback).toBeNull();
    expect(new Set(toasts)).toEqual(new Set(['bot.support.ai_callback_stale']));
  });

  it('👎: a SOFT handoff with the answer’s topic and intent (the knowledge-gap entry); 👍 recorded once', async () => {
    const { id, rowId, tap } = await deliveredReply();
    expect(await tap('no')).toBe('FEEDBACK_DOWN');
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffReason: 'CUSTOMER_UNSATISFIED',
      handoffKind: 'SOFT',
    });
    expect(await lastEscalation(id)).toMatchObject({
      reason: 'CUSTOMER_UNSATISFIED',
      topic: 'GET_SUBSCRIPTION_LINK',
      intent: 'لینک اشتراک',
    });
    // The first tap wins; a 👍 after it records nothing.
    await tap('yes');
    const [row] = (
      await db().execute(sql`SELECT feedback FROM business_outbound_messages WHERE id = ${rowId}`)
    ).rows as { feedback: string | null }[];
    expect(row?.feedback).toBe('DOWN');
  });

  it('👎 under check-before-handoff’s delivered link hands off HARD', async () => {
    const service = await liveService();
    await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV45678' });
    const id = await turn('پرداخت کردم ولی نیومد');
    await deliver();
    const [row] = (
      await db().execute(
        sql`SELECT id, telegram_message_id FROM business_outbound_messages
            WHERE conversation_id = ${id} AND origin = 'AUTO'`,
      )
    ).rows as { id: string; telegram_message_id: number }[];
    await callbacks.handle(scopeA, {
      botInstanceId: BOT,
      callback: {
        callbackQueryId: key('cq'),
        data: supportAiCallbackData('no', row!.id),
        fromUserId: CUSTOMER,
        chatId: CUSTOMER,
        messageId: Number(row!.telegram_message_id),
        connectionId: 'conn-1',
      },
    });
    expect((await conversation(id)).handoffKind).toBe('HARD');
  });

  it('the label line opens every reply when the owner turns it on', async () => {
    tools = { actions: false, label: true, feedback: true };
    const id = await turn('سلام', {
      ...reply,
      topic: 'GREETING',
      factRefs: [],
      replyText: 'سلام، در خدمتم.',
    });
    expect(await outcomes(id)).toEqual(['sent']);
    await deliver();
    expect(transport.sent[0]?.text).toBe('🤖 پاسخ هوش مصنوعی\n\nسلام، در خدمتم.');
    expect(transport.sent[0]?.buttons).toBeNull();
  });

  // --- voice, stickers, files --------------------------------------------------------------

  it('a voice message or sticker: one templated request to type, and the AI keeps the chat', async () => {
    const recorded = await record(message({ kind: 'OTHER', text: null }));
    await tick();
    const id = recorded.conversationId;
    expect(await outcomes(id)).toEqual(['sent_unsupported_content']);
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    expect(calls).toBe(0);
    await deliver();
    expect(transport.sent[0]?.text).toContain('به‌صورت متن بنویسید');
  });

  it('tools off: a voice message still hands off as unreadable content', async () => {
    tools = { actions: false, label: false, feedback: true };
    const recorded = await record(message({ kind: 'OTHER', text: null }));
    await tick();
    expect(await autoJobs(recorded.conversationId)).toMatchObject([
      { outcome: 'guard_content', handoff_reason: 'UNSUPPORTED_CONTENT' },
    ]);
  });

  // --- review of PR #369 --------------------------------------------------------------------

  it('a payment-status question is answered by the payment_status tool from facts, no promise', async () => {
    await payment({ state: 'PENDING', code: 'STA23456', signalled: true });
    const status = {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'بانک تأیید کرد و پول به حسابتان واریز شد. دوباره پرداخت کنید.',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    };
    const id = await turn(
      'وضعیت پرداخت من چیه؟',
      {
        ...status,
        decision: 'ASK_CLARIFYING_QUESTION',
        topic: 'OTHER',
        action: { kind: 'NONE', target: '' },
      },
      status,
    );
    expect(await autoJobs(id)).toMatchObject([
      { state: 'SENT', outcome: 'sent', tool_action: 'PAYMENT_STATUS' },
    ]);
    expect(await conversation(id)).toMatchObject({ state: 'AI_ACTIVE' });
    await deliver();
    expect(transport.sent[0]?.text).toContain('STA23456');
    expect(transport.sent[0]?.text).toContain('در حال بررسی');
    expect(transport.sent[0]?.text).not.toMatch(/برمی‌گرد|بازگشت وجه|عودت/u);
    expect(transport.sent[0]?.text).not.toMatch(/بانک تأیید کرد|دوباره پرداخت کنید/u);
    expect(calls).toBe(2);
  });

  it('does not use a planned payment tool after actions are disabled during generation', async () => {
    await payment({ state: 'PENDING', code: 'STA23456', signalled: true });
    disableActionsOnGeneration = true;
    const id = await turn('وضعیت پرداخت با کد پیگیری STA23456 چیست؟', {
      ...reply,
      decision: 'ASK_CLARIFYING_QUESTION',
      topic: 'OTHER',
      factRefs: [],
      replyText: 'آیا پرداخت را ثبت کردید؟',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
    await deliver();
    expect(transport.sent[0]?.text).not.toContain('STA23456');
    expect(transport.sent[0]?.text).not.toContain('آیا پرداخت را ثبت کردید');
  });

  it('reports only the explicitly referenced payment on a read-only status request', async () => {
    const selected = await payment({ state: 'FAILED', code: 'FVD23456' });
    await db().execute(sql`
      UPDATE payments SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${selected}
    `);
    await payment({ state: 'PENDING', code: 'STA23456', signalled: true });
    const status = {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'وضعیت ثبت‌شده:',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    };

    const id = await turn('وضعیت پرداخت با کد پیگیری FVD23456 چیست؟', status);
    await deliver();

    expect(await outcomes(id)).toEqual(['sent']);
    expect(transport.sent[0]?.text).toContain('FVD23456');
    expect(transport.sent[0]?.text).toContain('ناموفق');
    expect(transport.sent[0]?.text).not.toContain('STA23456');
  });

  it('uses the changed TonPays estimate for ordinary status and hands off an overdue review once', async () => {
    const estimateKey = TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY;
    const setEstimate = async (value: number) => {
      const current = await ctx.container.settingsService.get(tenantA, owner, estimateKey);
      await ctx.container.settingsService.set(tenantA, owner, {
        key: estimateKey,
        value,
        expectedVersion: current.version,
        idempotencyKey: key('review-estimate'),
      });
    };
    await setEstimate(30);
    await payment({
      state: 'PENDING',
      code: 'TNP23456',
      gateway: 'TONPAYS_TELEGRAM',
      receiptAgeMinutes: 12,
    });
    const status = {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'وضعیت ثبت‌شده:',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    };
    const id = await turn('وضعیت پرداخت با کد پیگیری TNP23456 چیست؟', status);
    await deliver();
    expect(await outcomes(id)).toEqual(['sent']);
    expect(transport.sent[0]?.text).toContain('۳۰');
    await setEstimate(5);

    await turn('لطفاً وضعیت پرداخت با کد پیگیری TNP23456 را بررسی کنید', {
      ...status,
      replyText: 'نتیجهٔ پیگیری:',
    });
    await deliver();

    expect(await outcomes(id)).toEqual(['sent', 'handoff_payment_checked']);
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    expect((await lastEscalation(id))?.summary).toContain('5 min');
    expect(transport.sent).toHaveLength(2);
    expect(transport.sent[1]?.text).toContain('گذشته');
    expect(transport.sent[1]?.text).not.toContain('نتیجهٔ پیگیری:');
  });

  it('keeps an overdue selected TonPays handoff hard and its notice generic after revocation', async () => {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    async function set(settingKey: string, value: number | boolean) {
      const current = await c.settingsService.get(tenantA, owner, settingKey);
      await c.settingsService.set(tenantA, owner, {
        key: settingKey,
        value,
        expectedVersion: current.version,
        idempotencyKey: key('setting'),
      });
    }
    await set('support.ai.actions_enabled', true);
    await set('support.ai.payment_dispatch_checks', true);
    await set('support.ai.payment_selection_enabled', true);
    await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 30);
    tools = await new SettingsSupportAiToolSettings(c.settingsResolver).read(scopeA);
    const paymentId = await payment({
      state: 'PENDING',
      code: 'TNP23456',
      gateway: 'TONPAYS_TELEGRAM',
      receiptAgeMinutes: 12,
    });
    await payment({ state: 'FAILED', code: 'FVD23456' });
    const id = await turn('وضعیت پرداخت من چیه؟', {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    const send = vi
      .spyOn(c.businessTransport, 'sendText')
      .mockResolvedValue({ outcome: 'DELIVERED', messageId: 912, sentAt: null });
    try {
      await c.businessOutboundLoop.tick();
      expect(send.mock.calls[0]?.[2].text).toContain('TNP23456');
      send.mockClear();
      messageSeq = Math.max(messageSeq, 912);
      await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 1);
      await turn('TNP23456');
      expect((await outcomes(id)).at(-1)).toBe('handoff_payment_checked');
      expect((await lastEscalation(id))?.summary).toContain('TNP23456');
      expect(
        (
          await db().execute(sql`
        SELECT body, template_key FROM business_outbound_messages
        WHERE conversation_id = ${id} AND origin = 'HANDOFF_NOTICE'
      `)
        ).rows,
      ).toEqual([{ body: null, template_key: 'bot.support.handoff_notice' }]);
      await set('support.ai.payment_selection_enabled', false);
      await db().execute(
        sql`UPDATE payments SET state = 'FAILED', resolved_at = NOW() WHERE id = ${paymentId}`,
      );
      await db()
        .execute(sql`UPDATE business_outbound_messages SET next_attempt_at = '2000-01-01T00:00:00Z'::timestamptz
        WHERE conversation_id = ${id} AND origin = 'HANDOFF_NOTICE'`);
      await c.businessOutboundLoop.tick();
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]?.[2].text).not.toMatch(/TNP23456|FVD23456/u);
      expect(await conversation(id)).toMatchObject({
        state: 'HANDOFF_REQUIRED',
        handoffKind: 'HARD',
      });
    } finally {
      send.mockRestore();
    }
  });

  it('hands off verified TonPays delay that crosses the estimate before the outbound stamp', async () => {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    async function set(settingKey: string, value: number | boolean) {
      const current = await c.settingsService.get(tenantA, owner, settingKey);
      await c.settingsService.set(tenantA, owner, {
        key: settingKey,
        value,
        expectedVersion: current.version,
        idempotencyKey: key('setting'),
      });
    }
    await set('support.ai.actions_enabled', true);
    await set('support.ai.payment_dispatch_checks', true);
    await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 30);
    tools = { actions: true, label: false, feedback: true, paymentDispatchChecks: true };
    await payment({
      state: 'PENDING',
      code: 'TNP23456',
      gateway: 'TONPAYS_TELEGRAM',
      receiptAgeMinutes: 3,
    });
    const conversationId = await turn('وضعیت پرداخت با کد پیگیری TNP23456 چیست؟', {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    expect(await outcomes(conversationId)).toEqual(['sent']);
    await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 1);
    const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
      outcome: 'DELIVERED',
      messageId: 912,
      sentAt: null,
    });
    try {
      await c.businessOutboundLoop.tick();
      await c.businessOutboundLoop.tick();
      expect(send.mock.calls.every((args) => !JSON.stringify(args).includes('TNP23456'))).toBe(
        true,
      );
    } finally {
      send.mockRestore();
    }
    expect(await conversation(conversationId)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
      handoffReason: 'HANDOFF_TOPIC',
    });
    expect(await lastEscalation(conversationId)).toMatchObject({
      summary: expect.stringMatching(/TONPAYS_REVIEW_OVERDUE.*TNP23456.* · 1$/u),
    });
    const [count] = (
      await db().execute(sql`
      SELECT count(*)::int AS count FROM business_conversation_escalations WHERE conversation_id = ${conversationId}
    `)
    ).rows;
    expect(count).toEqual({ count: 1 });
  });

  it.each(['unchanged', 'expired estimate', 'revoked during lock'])(
    'revalidates paid-but-missing TonPays notices before sending (%s)',
    async (change) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      async function set(settingKey: string, value: number | boolean) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      await set('support.ai.actions_enabled', true);
      await set('support.ai.payment_dispatch_checks', true);
      await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 30);
      tools = { actions: true, label: false, feedback: true, paymentDispatchChecks: true };
      const paymentId = await payment({
        state: 'PENDING',
        code: 'TNP23456',
        gateway: 'TONPAYS_TELEGRAM',
        receiptAgeMinutes: 3,
      });
      const id = await turn('پرداخت کردم ولی سرویس نیومد، کد پیگیری TNP23456');
      expect(await outcomes(id)).toEqual(['handoff_payment_checked']);
      const proof = await db().execute(sql`
        SELECT payment_dispatch_proof FROM support_ai_jobs WHERE conversation_id = ${id}
      `);
      expect(proof.rows).toEqual([
        { payment_dispatch_proof: { version: 1, kind: 'CHECKED_HANDOFF', customerId, paymentId } },
      ]);
      if (change === 'expired estimate') await set(TONPAYS_TELEGRAM_REVIEW_ESTIMATE_SETTING_KEY, 1);
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 912,
        sentAt: null,
      });
      try {
        if (change === 'revoked during lock') {
          let delivery: Promise<void> | undefined;
          try {
            await db().transaction(async (writer) => {
              await writer.execute(sql`SELECT id FROM payments WHERE id = ${paymentId} FOR UPDATE`);
              delivery = c.businessOutboundLoop.tick();
              await vi.waitFor(
                async () => {
                  const [current] = (
                    await writer.execute(sql`
                    SELECT EXISTS (
                      SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                        AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                    ) AS waiting
                  `)
                  ).rows;
                  expect(current?.waiting).toBe(true);
                },
                { timeout: 5000 },
              );
              await set('support.ai.actions_enabled', false);
            });
          } finally {
            await delivery;
          }
        } else {
          await c.businessOutboundLoop.tick();
        }
        if (change !== 'unchanged') {
          expect(send).not.toHaveBeenCalled();
        } else {
          expect(send).toHaveBeenCalledTimes(1);
          expect(JSON.stringify(send.mock.calls)).toContain('TNP23456');
        }
      } finally {
        send.mockRestore();
      }
      const notice = await db().execute(sql`
        SELECT state, failure_code, send_started_at FROM business_outbound_messages
        WHERE conversation_id = ${id} AND origin = 'HANDOFF_NOTICE'
      `);
      expect(notice.rows).toEqual([
        change !== 'unchanged'
          ? {
              state: 'SUPERSEDED',
              failure_code: 'support_ai.payment_proof_unverified',
              send_started_at: null,
            }
          : { state: 'DELIVERED', failure_code: null, send_started_at: expect.any(String) },
      ]);
      expect(await conversation(id)).toMatchObject({
        state: 'HANDOFF_REQUIRED',
        handoffKind: 'HARD',
      });
      expect(calls).toBe(0);
    },
  );

  it('hard-holds a TonPays review that the gateway sweep left unknown', async () => {
    await db().execute(sql`
      INSERT INTO payment_gateways (tenant_id, provider, status, display_name)
      VALUES (${SEED_IDS.tenantA}, 'TONPAYS_TELEGRAM', 'ACTIVE', 'تومپی آزمایشی')
      ON CONFLICT (tenant_id, provider) DO UPDATE SET display_name = EXCLUDED.display_name
    `);
    const id = await payment({
      state: 'PENDING',
      code: 'TNP23456',
      gateway: 'TONPAYS_TELEGRAM',
      receiptAgeMinutes: 25 * 60,
    });
    const repository = new DrizzlePaymentRepository(db());
    const moved = await ctx.container.uow.run(tenantA, (tx) =>
      repository.loseTrackOfReviewed(tenantA, new Date(), 10, tx),
    );
    expect(moved).toMatchObject([{ id, state: 'UNKNOWN' }]);
    const conversationId = await turn('وضعیت پرداخت با کد پیگیری پرداخت: TNP23456 چیست؟', {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'نتیجهٔ پیگیری:',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    await deliver();

    expect(await outcomes(conversationId)).toEqual(['handoff_payment_checked']);
    expect((await conversation(conversationId)).handoffKind).toBe('HARD');
    const summary = (await lastEscalation(conversationId))?.summary;
    expect(summary).toContain('TNP23456');
    expect(summary).toMatch(/\d{4}-\d\d-\d\dT.* · \d{4}-\d\d-\d\dT/u);
    expect(transport.sent[0]?.text).toContain('نامشخص');
    expect(transport.sent[0]?.text).toContain('تومپی آزمایشی');
    expect(transport.sent[0]?.text).not.toContain('زمان معمول بررسی');
  });

  it('requests selection when the owned payment target changes before an ordinary status reply', async () => {
    const older = await payment({ state: 'FAILED', code: 'FVD23456' });
    await payment({
      state: 'PENDING',
      code: 'TNP23456',
      gateway: 'TONPAYS_TELEGRAM',
      receiptAgeMinutes: 31,
    });
    const read = DrizzleSupportAiToolReader.prototype.paymentsForCheck;
    const observe = vi
      .spyOn(DrizzleSupportAiToolReader.prototype, 'paymentsForCheck')
      .mockImplementationOnce(async function (this: DrizzleSupportAiToolReader, ...args) {
        const snapshot = await read.apply(this, args);
        expect(snapshot).toHaveLength(2);
        await db().execute(sql`
          UPDATE payments SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${older}
        `);
        return snapshot;
      });
    try {
      const id = await turn('وضعیت پرداخت من چیه؟', {
        ...reply,
        topic: 'PAYMENT_STATUS',
        factRefs: [],
        replyText: 'نتیجهٔ پیگیری:',
        action: { kind: 'PAYMENT_STATUS', target: '' },
      });
      await deliver();
      expect(await outcomes(id)).toEqual(['sent']);
      const text = transport.sent[0]?.text;
      expect(text).toContain('مبلغ و زمان تقریبی');
      expect(text).not.toMatch(/FVD23456|TNP23456|نتیجهٔ پیگیری/u);
    } finally {
      observe.mockRestore();
    }
  });

  it.each([false, true])(
    'keeps stateful payment choices off without guarded dispatch (%s)',
    async (configured) => {
      const c = ctx.container;
      expect(
        await c.settingsResolver.valueOf(tenantA, 'support.ai.payment_selection_enabled'),
      ).toBe(false);
      for (const [settingKey, value] of [
        ['support.ai.actions_enabled', true],
        ['support.ai.payment_selection_enabled', configured],
      ] as const) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        if (current.value === value) continue;
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      const reader = new SettingsSupportAiToolSettings(c.settingsResolver);
      tools = await reader.read(scopeA);
      expect(tools).toMatchObject({ actions: true });
      expect(tools.paymentSelection).toBeUndefined();
      await payment({ state: 'FAILED', code: 'FVD23456' });
      await payment({ state: 'PENDING', code: 'RVW23456' });
      const id = await turn('وضعیت پرداخت من چیه؟', {
        ...reply,
        topic: 'PAYMENT_STATUS',
        factRefs: [],
        action: { kind: 'PAYMENT_STATUS', target: '' },
      });
      await deliver();
      expect(transport.sent[0]?.text).toContain('مبلغ و زمان تقریبی');
      expect(transport.sent[0]?.text).not.toMatch(/FVD23456|RVW23456/u);
      const choice = await db().execute(sql`
      SELECT payment_choice FROM support_ai_jobs WHERE conversation_id = ${id}
    `);
      expect(choice.rows).toEqual([{ payment_choice: null }]);
    },
  );

  it.each(['FVD23456', 'XTH23456'])(
    'offers only owned payment choices and handles a bare code locally (%s)',
    async (code) => {
      tools = { ...tools, paymentDispatchChecks: true };
      const stranger = await fixtures.customer({ telegramUserId: STRANGER });
      await payment({ owner: stranger, state: 'PENDING', code: 'XTH23456' });
      await payment({ state: 'FAILED', code: 'FVD23456' });
      await payment({
        state: 'PENDING',
        code: 'TNP23456',
        gateway: 'TONPAYS_TELEGRAM',
        receiptAgeMinutes: 2,
      });
      const status = {
        ...reply,
        topic: 'PAYMENT_STATUS',
        factRefs: [],
        replyText: 'نتیجهٔ پیگیری:',
        action: { kind: 'PAYMENT_STATUS', target: '' },
      };
      await turn('وضعیت پرداخت من چیه؟', status);
      await deliver();
      expect(transport.sent[0]?.text).toContain('FVD23456');
      expect(transport.sent[0]?.text).toContain('TNP23456');
      expect(transport.sent[0]?.text).toContain('مبلغ و زمان تقریبی');
      expect(transport.sent[0]?.text).not.toMatch(
        /XTH23456|نتیجهٔ پیگیری|زمان معمول بررسی|بازپرداخت/u,
      );
      const callsBeforeSelection = calls;
      messageSeq = Math.max(messageSeq, transport.nextMessageId);
      const conversationId = await turn(code);
      await deliver();
      expect(calls).toBe(callsBeforeSelection);
      if (code === 'FVD23456') {
        expect(transport.sent[1]?.text).toContain('FVD23456');
        expect(transport.sent[1]?.text).not.toMatch(/TNP23456|مبلغ و زمان تقریبی/u);
      } else {
        expect(await outcomes(conversationId)).toEqual(['sent', 'guard_handoff_topic']);
        expect(transport.sent[1]?.text).toContain('پشتیبان');
        expect(transport.sent[1]?.text).not.toMatch(/FVD23456|TNP23456|XTH23456/u);
      }
    },
  );

  it.each(['unchanged', 'expired', 'changed', 'revoked after selection'])(
    'checks the queued Business payment menu before exposing any code (%s)',
    async (change) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      for (const settingKey of [
        'support.ai.actions_enabled',
        'support.ai.payment_dispatch_checks',
        'support.ai.payment_selection_enabled',
      ]) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value: true,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      tools = await new SettingsSupportAiToolSettings(c.settingsResolver).read(scopeA);
      expect(tools).toMatchObject({ paymentSelection: true, paymentDispatchChecks: true });
      const other = await fixtures.customer({ telegramUserId: STRANGER });
      await payment({ owner: other, state: 'PENDING', code: 'XTH23456' });
      const first = await payment({ state: 'PENDING', code: 'FVD23456' });
      await payment({ state: 'FAILED', code: 'TNP23456' });
      const id = await turn('وضعیت پرداخت من چیه؟', {
        ...reply,
        topic: 'PAYMENT_STATUS',
        factRefs: [],
        action: { kind: 'PAYMENT_STATUS', target: '' },
      });
      const proof = await db().execute(sql`
        SELECT payment_dispatch_proof FROM support_ai_jobs
        WHERE conversation_id = ${id} AND kind = 'AUTO_DECISION'
      `);
      expect(proof.rows).toEqual([
        { payment_dispatch_proof: { version: 1, kind: 'PAYMENT_OPTIONS', customerId } },
      ]);
      if (change === 'expired') {
        const expires = new Date(Date.now() - 1_000).toISOString();
        await db().execute(sql`
          UPDATE support_ai_jobs SET payment_choice = jsonb_set(
            payment_choice, '{expiresAt}', to_jsonb(${expires}::text)
          ) WHERE conversation_id = ${id}
        `);
      }
      if (change === 'changed') {
        await db().execute(
          sql`UPDATE payments SET state = 'FAILED', resolved_at = NOW() WHERE id = ${first}`,
        );
      }
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 912,
        sentAt: null,
      });
      try {
        await c.businessOutboundLoop.tick();
        if (change === 'unchanged' || change === 'revoked after selection') {
          expect(send).toHaveBeenCalledOnce();
          expect(JSON.stringify(send.mock.calls)).toMatch(/FVD23456/u);
          expect(JSON.stringify(send.mock.calls)).toMatch(/TNP23456/u);
          expect(JSON.stringify(send.mock.calls)).not.toMatch(/XTH23456/u);
        } else {
          expect(JSON.stringify(send.mock.calls)).not.toMatch(/FVD23456|TNP23456|XTH23456/u);
        }
      } finally {
        send.mockRestore();
      }
      const offered = change === 'unchanged' || change === 'revoked after selection';
      expect(
        (
          await db().execute(sql`SELECT state FROM business_outbound_messages
        WHERE conversation_id = ${id} AND origin = 'AUTO'`)
        ).rows,
      ).toEqual([{ state: offered ? 'DELIVERED' : 'SUPERSEDED' }]);
      if (change === 'revoked after selection') {
        messageSeq = Math.max(messageSeq, 912);
        const beforeSelection = calls;
        await turn('FVD23456');
        expect(calls).toBe(beforeSelection);
        expect(
          (
            await db().execute(sql`
            SELECT payment_dispatch_proof AS proof FROM support_ai_jobs
            WHERE conversation_id = ${id} AND kind = 'AUTO_DECISION'
                ORDER BY created_at DESC LIMIT 1
          `)
          ).rows,
        ).toEqual([
          {
            proof: {
              version: 1,
              kind: 'PAYMENT_STATUS',
              customerId,
              paymentId: first,
              choiceDerived: true,
            },
          },
        ]);
        const settingKey = 'support.ai.payment_selection_enabled';
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value: false,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
        const [queued] = (
          await db().execute(sql`
          UPDATE business_outbound_messages o SET next_attempt_at = '2000-01-01T00:00:00Z'::timestamptz
          FROM support_ai_jobs j WHERE j.tenant_id = o.tenant_id AND j.sent_outbound_id = o.id
            AND j.conversation_id = ${id} AND j.payment_dispatch_proof->>'choiceDerived' = 'true'
            AND o.state = 'PENDING' RETURNING o.id
        `)
        ).rows;
        expect(queued?.id).toBeTypeOf('string');
        const revokedSend = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
          outcome: 'DELIVERED',
          messageId: 913,
          sentAt: null,
        });
        try {
          await c.businessOutboundLoop.tick();
          expect(revokedSend).not.toHaveBeenCalled();
          expect(
            (
              await db().execute(sql`
            SELECT state, failure_code, send_started_at, next_attempt_at
            FROM business_outbound_messages WHERE id = ${queued!.id}
          `)
            ).rows,
          ).toEqual([expect.objectContaining({ state: 'SUPERSEDED', send_started_at: null })]);
        } finally {
          revokedSend.mockRestore();
        }
        return;
      }
      await c.supportAssist.purgeExpired(scopeA, new Date(Date.now() + 11 * 60_000));
      expect(
        (
          await db().execute(sql`SELECT payment_choice IS NULL AS "choiceCleared",
        payment_dispatch_proof::text AS "proof"
        FROM support_ai_jobs WHERE conversation_id = ${id} AND kind = 'AUTO_DECISION'`)
        ).rows,
      ).toEqual([{ choiceCleared: true, proof: 'null' }]);
    },
  );

  it('pages older scoped payment choices and selects one without a new model call', async () => {
    tools = { ...tools, paymentDispatchChecks: true };
    await configure({ maxOutputChars: 200 });
    const codes = Array.from('23456789ABCD', (suffix) => `PAG2345${suffix}`);
    for (const [index, code] of codes.entries()) {
      const id = await payment({ state: 'FAILED', code });
      await db().execute(sql`
        UPDATE payments SET created_at = NOW() - ${codes.length - index}::int * INTERVAL '1 minute'
        WHERE id = ${id}
      `);
    }
    const status = {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'وضعیت ثبت‌شده:',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    };
    const conversationId = await turn('وضعیت پرداخت من چیه؟', status);
    await deliver();
    expect(transport.sent[0]?.text).toContain('پرداخت‌های قدیمی‌تر');
    expect(transport.sent[0]?.text).toContain(codes[7]);
    expect(transport.sent[0]?.text).not.toContain(codes[6]);
    const callsBeforeSelection = calls;
    messageSeq = Math.max(messageSeq, transport.nextMessageId);
    await turn('پرداخت‌های قدیمی‌تر');
    await deliver();
    expect(transport.sent[1]?.text).toContain(codes[2]);
    expect(transport.sent[1]?.text).toContain(codes[6]);
    expect(transport.sent[1]?.text).not.toContain(codes[7]);
    expect(transport.sent[1]?.text).toContain('پرداخت‌های قدیمی‌تر');
    messageSeq = Math.max(messageSeq, transport.nextMessageId);
    await turn('پرداخت‌های قدیمی‌تر');
    await deliver();
    expect(transport.sent[2]?.text).toContain(codes[0]);
    expect(transport.sent[2]?.text).toContain(codes[1]);
    expect(transport.sent[2]?.text).not.toContain('پرداخت‌های قدیمی‌تر');
    messageSeq = Math.max(messageSeq, transport.nextMessageId);
    await turn(codes[0]!);
    await deliver();
    expect(calls).toBe(callsBeforeSelection);
    expect(transport.sent[3]?.text).toContain(codes[0]);
    expect(transport.sent[3]?.text).not.toContain(codes[1]);
    const stored = await db().execute(sql`
      SELECT suggested_reply FROM support_ai_jobs WHERE conversation_id = ${conversationId}
    `);
    expect(JSON.stringify(stored.rows)).not.toContain('PAG2345');
    await ctx.container.supportAssist.purgeExpired(scopeA, new Date(Date.now() + 11 * 60_000));
    const remaining = await db().execute(sql`
      SELECT count(*)::int AS n FROM support_ai_jobs WHERE payment_choice IS NOT NULL
    `);
    expect(remaining.rows).toEqual([{ n: 0 }]);
  });

  it('does not treat a Business code received before offer delivery as a selection', async () => {
    tools = { ...tools, paymentDispatchChecks: true };
    await payment({ state: 'FAILED', code: 'FVD23456' });
    await payment({ state: 'PENDING', code: 'RVW23456' });
    const status = {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      replyText: 'وضعیت ثبت‌شده:',
      action: { kind: 'PAYMENT_STATUS', target: '' },
    };
    const id = await turn('وضعیت پرداخت من چیه؟', status);
    await record(message({ text: 'FVD23456', sentAt: new Date(Date.now() - 5_000) }));
    expect(transport.sent).toEqual([]);
    await deliver();
    expect(transport.sent).toEqual([]);
    expect(
      (
        await db().execute(sql`SELECT state, send_started_at FROM business_outbound_messages
      WHERE conversation_id = ${id} AND origin = 'AUTO'`)
      ).rows,
    ).toEqual([{ state: 'SUPERSEDED', send_started_at: null }]);
    outputs = [status];
    await tick();
    await deliver();
    expect((await outcomes(id)).at(-1)).not.toBe('sent');
    expect(transport.sent.map(({ text }) => text).join('\n')).not.toMatch(/FVD23456|RVW23456/u);
  });

  it('reports the recorded refund on an exact Business status question without promising a return', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'RFD23456',
    });
    await recordRefund(paymentId, service.orderId);
    const id = await turn('وضعیت بازپرداخت با کد پیگیری پرداخت: RFD23456 چیست؟', {
      ...reply,
      topic: 'PAYMENT_STATUS',
      replyText: 'نتیجهٔ بررسی:',
      factRefs: [],
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    await deliver();

    expect(await outcomes(id)).toEqual(['sent']);
    const text = transport.sent[0]?.text;
    expect(text).toContain('7,000');
    expect(text).toContain('در انتظار پردازش بیرون از نکسا');
    expect(text).not.toContain('نتیجهٔ بررسی:');
    expect(text).not.toContain(service.url);
  });

  it.each(['unchanged', 'changed refund', 'revoked switch', 'altered keyboard'])(
    'checks exact Business refund facts against the actual outbound stamp (%s)',
    async (change) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      async function writeSetting(settingKey: string, value: boolean) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      await writeSetting('support.ai.actions_enabled', true);
      await writeSetting('support.ai.payment_dispatch_checks', true);
      tools = { actions: true, label: false, feedback: true, paymentDispatchChecks: true };
      const service = await liveService();
      const paymentId = await payment({
        state: 'CONFIRMED',
        orderId: service.orderId,
        code: 'RFD23456',
      });
      await recordRefund(paymentId, service.orderId);
      const conversationId = await turn('وضعیت بازپرداخت با کد پیگیری پرداخت: RFD23456 چیست؟', {
        ...reply,
        topic: 'PAYMENT_STATUS',
        factRefs: [],
        action: { kind: 'PAYMENT_STATUS', target: '' },
      });
      const [job] = (
        await db().execute(sql`
        SELECT payment_dispatch_proof FROM support_ai_jobs
        WHERE conversation_id = ${conversationId} AND kind = 'AUTO_DECISION'
      `)
      ).rows;
      expect(job).toEqual({
        payment_dispatch_proof: {
          version: 1,
          kind: 'REFUND_STATUS',
          paymentId,
          customerId,
        },
      });
      if (change === 'changed refund') {
        const changed = await db().execute(sql`
          UPDATE refunds SET state = 'FAILED' WHERE payment_id = ${paymentId} RETURNING state
        `);
        expect(changed.rows).toEqual([{ state: 'FAILED' }]);
      }
      if (change === 'revoked switch')
        await writeSetting('support.ai.payment_dispatch_checks', false);
      if (change === 'altered keyboard') {
        await db().execute(sql`UPDATE business_outbound_messages SET buttons = null
          WHERE conversation_id = ${conversationId} AND origin = 'AUTO'`);
      }
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 912,
        sentAt: null,
      });
      try {
        await c.businessOutboundLoop.tick();
        if (change === 'unchanged') {
          expect(send).toHaveBeenCalledOnce();
          expect(JSON.stringify(send.mock.calls)).toContain('در انتظار پردازش بیرون از نکسا');
        } else {
          expect(send.mock.calls.every((args) => !JSON.stringify(args).includes('RFD23456'))).toBe(
            true,
          );
        }
      } finally {
        send.mockRestore();
      }
      const stored = await db().execute(sql`
        SELECT state, send_started_at FROM business_outbound_messages
        WHERE conversation_id = ${conversationId} AND origin = 'AUTO'
      `);
      if (change === 'unchanged') {
        expect(stored.rows).toEqual([{ state: 'DELIVERED', send_started_at: expect.anything() }]);
      } else {
        expect(stored.rows).toEqual([{ state: 'SUPERSEDED', send_started_at: null }]);
      }
    },
  );

  it.each(['unchanged', 'rotated', 'refunded', 'files-only with a single-connection pool'])(
    'delivers the exact authorized service only while its payment and link still match (%s)',
    async (change) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      for (const settingKey of [
        'support.ai.actions_enabled',
        'support.ai.payment_dispatch_checks',
      ]) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value: true,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      tools = { actions: true, label: false, feedback: true, paymentDispatchChecks: true };
      const service = await liveService();
      const filesOnly = change === 'files-only with a single-connection pool';
      if (filesOnly) {
        await db().execute(sql`UPDATE panels SET files_only_delivery = true WHERE id = ${panelId}`);
        await db().execute(
          sql`UPDATE bot_instances SET username = 'nexa_test_bot' WHERE id = ${BOT}`,
        );
      }
      const paymentId = await payment({
        state: 'CONFIRMED',
        orderId: service.orderId,
        code: 'DKV23456',
      });
      const conversationId = await turn('پرداخت کردم ولی سرویس نیومد');
      expect(calls).toBe(0);
      expect(await outcomes(conversationId)).toEqual(['sent_payment_delivered']);
      const [job] = (
        await db().execute(sql`
        SELECT payment_dispatch_proof FROM support_ai_jobs
        WHERE conversation_id = ${conversationId} AND kind = 'AUTO_DECISION'
      `)
      ).rows;
      expect(job).toEqual({
        payment_dispatch_proof: {
          version: 1,
          kind: 'PAYMENT_SERVICE',
          customerId,
          paymentId,
          orderId: service.orderId,
          serviceId: service.id,
        },
      });
      if (change === 'rotated') {
        await db()
          .execute(sql`UPDATE services SET subscription_url = 'https://test.invalid/new-link'
          WHERE id = ${service.id}`);
      }
      if (change === 'refunded') await recordRefund(paymentId, service.orderId);
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 912,
        sentAt: null,
      });
      try {
        await c.businessOutboundLoop.tick();
        if (filesOnly) {
          expect(send).toHaveBeenCalledOnce();
          expect(JSON.stringify(send.mock.calls)).toContain(
            `https://t.me/nexa_test_bot?start=sai-sv-${service.id}`,
          );
          expect(JSON.stringify(send.mock.calls)).not.toContain(service.url);
        } else if (change === 'unchanged') {
          expect(send).toHaveBeenCalledOnce();
          expect(JSON.stringify(send.mock.calls)).toContain(service.url);
        } else {
          expect(send.mock.calls.map((args) => JSON.stringify(args)).join('')).not.toContain(
            service.url,
          );
        }
      } finally {
        send.mockRestore();
      }
      const queued = await db().execute(sql`SELECT state FROM business_outbound_messages
        WHERE conversation_id = ${conversationId} AND origin = 'AUTO'`);
      expect(queued.rows).toEqual([
        { state: change === 'unchanged' || filesOnly ? 'DELIVERED' : 'SUPERSEDED' },
      ]);
    },
  );

  it.each([false, true])(
    'requires Telegram acceptance before acknowledging a paid service (delivered: %s)',
    async (deliverFirst) => {
      const service = await liveService();
      await payment({ state: 'CONFIRMED', orderId: service.orderId, code: 'DKV23456' });
      const id = await turn('پرداخت کردم ولی سرویس نیومد');
      expect(await outcomes(id)).toEqual(['sent_payment_delivered']);
      if (deliverFirst) {
        await deliver();
        expect(transport.sent[0]?.text).toContain(service.url);
      }
      await turn('مرسی');
      expect((await outcomes(id)).at(-1)).toBe(
        deliverFirst ? 'no_action' : 'handoff_payment_checked',
      );
      expect((await conversation(id)).state).toBe(deliverFirst ? 'AI_ACTIVE' : 'HANDOFF_REQUIRED');
      const escalation = await lastEscalation(id);
      if (deliverFirst) expect(escalation).toBeUndefined();
      else {
        expect(escalation?.summary).toContain('پذیرش پیام لینک سرویس توسط تلگرام');
        expect(escalation?.summary).not.toContain('لینک سرویس فرستاده شد');
      }
      await deliver();
      expect(transport.sent.some(({ text }) => text.includes(service.url))).toBe(deliverFirst);
      expect(calls).toBe(0);
    },
  );

  it('hard-hands off a mixed refund status and mutation request before any provider call', async () => {
    const id = await turn('وضعیت بازپرداخت با کد پیگیری پرداخت: RFD23456 چیست؟ پولم را پس بدید.');
    expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    expect(calls).toBe(0);
  });

  it('keeps a mixed refund actionable and sends only the exact owned refund facts', async () => {
    const service = await liveService();
    const paymentId = await payment({
      state: 'CONFIRMED',
      orderId: service.orderId,
      code: 'RFD23456',
    });
    await recordRefund(paymentId, service.orderId);
    const id = await turn('وضعیت بازپرداخت با کد پیگیری پرداخت: RFD23456 چیست؟ پولم را پس بدید.');
    expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
    expect((await conversation(id)).handoffKind).toBe('HARD');
    expect(calls).toBe(0);
    await deliver();
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.text).toContain('در انتظار پردازش بیرون از نکسا');
    expect(transport.sent[0]?.text).toContain('7,000');
    expect(transport.sent[0]?.text).not.toContain(service.url);
    expect((await lastEscalation(id))?.summary).toContain('RFD23456');
  });

  it.each(['unchanged', 'changed refund', 'new customer turn'])(
    'verifies a mixed payment handoff at the actual outbound stamp (%s)',
    async (change) => {
      const c = ctx.container;
      c.setInstallationTenant(tenantA.tenantId);
      for (const settingKey of [
        'support.ai.actions_enabled',
        'support.ai.payment_dispatch_checks',
      ]) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value: true,
          expectedVersion: current.version,
          idempotencyKey: key('setting'),
        });
      }
      tools = { actions: true, label: false, feedback: true, paymentDispatchChecks: true };
      const service = await liveService();
      const paymentId = await payment({
        state: 'CONFIRMED',
        orderId: service.orderId,
        code: 'RFD23456',
      });
      await recordRefund(paymentId, service.orderId);
      const id = await turn('وضعیت بازپرداخت با کد پیگیری پرداخت: RFD23456 چیست؟ پولم را پس بدید.');
      expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
      expect((await conversation(id)).handoffKind).toBe('HARD');
      expect(calls).toBe(0);
      expect(
        (
          await db().execute(sql`SELECT payment_dispatch_proof FROM support_ai_jobs
        WHERE conversation_id = ${id} AND kind = 'AUTO_DECISION'`)
        ).rows,
      ).toEqual([
        { payment_dispatch_proof: { version: 1, kind: 'VERIFIED_HANDOFF', customerId, paymentId } },
      ]);
      if (change === 'changed refund') {
        await db().execute(
          sql`UPDATE refunds SET state = 'FAILED' WHERE payment_id = ${paymentId}`,
        );
      }
      if (change === 'new customer turn') {
        await record(message({ text: 'یه سوال دیگه دارم', sentAt: new Date() }));
      }
      const send = vi.spyOn(c.businessTransport, 'sendText').mockResolvedValue({
        outcome: 'DELIVERED',
        messageId: 912,
        sentAt: null,
      });
      try {
        await c.businessOutboundLoop.tick();
        if (change === 'unchanged') {
          expect(send).toHaveBeenCalledOnce();
          expect(JSON.stringify(send.mock.calls)).toMatch(/RFD23456/u);
          expect(JSON.stringify(send.mock.calls)).not.toContain(service.url);
        } else {
          expect(JSON.stringify(send.mock.calls)).not.toMatch(/RFD23456/u);
        }
      } finally {
        send.mockRestore();
      }
      const queued = await db().execute(sql`SELECT state FROM business_outbound_messages
        WHERE conversation_id = ${id} AND origin = 'HANDOFF_NOTICE'`);
      expect(queued.rows).toEqual([{ state: change === 'unchanged' ? 'DELIVERED' : 'SUPERSEDED' }]);
    },
  );

  it('tools off: the same payment-status question hands off as before', async () => {
    tools = { actions: false, label: false, feedback: true };
    const id = await turn('وضعیت پرداخت من چیه؟', {
      ...reply,
      topic: 'PAYMENT_STATUS',
      factRefs: [],
      action: { kind: 'PAYMENT_STATUS', target: '' },
    });
    expect(await outcomes(id)).toEqual(['guard_handoff_topic']);
  });

  it('a wallet top-up how-to gets the top-up button; a wallet balance question still hands off', async () => {
    const topup = {
      ...reply,
      topic: 'WALLET',
      factRefs: [],
      replyText: 'با دکمهٔ زیر کیف پول را در ربات شارژ کنید.',
      action: { kind: 'WALLET_TOPUP', target: '' },
    };
    const id = await turn('چطوری کیف پولمو شارژ کنم؟', topup);
    expect(await autoJobs(id)).toMatchObject([{ outcome: 'sent', tool_action: 'WALLET_TOPUP' }]);
    await deliver();
    expect(transport.sent[0]?.buttons?.[0]?.[0]?.url).toBe(
      'https://t.me/nexa_test_bot?start=sai-w',
    );
    const balance = await turn('موجودی کیف پولم چقدره؟', {
      ...topup,
      action: { kind: 'NONE', target: '' },
    });
    expect((await autoJobs(balance)).at(-1)).toMatchObject({ outcome: 'guard_handoff_topic' });
  });

  it('a PDF or voice answer to the receipt question goes to a person with the summary, never «please type»', async () => {
    const id = await turn('پرداخت کردم ولی نیومد');
    expect(await outcomes(id)).toEqual(['sent_payment_ask']);
    await deliver();
    await record(message({ kind: 'OTHER', text: null }));
    await tick();
    expect(await outcomes(id)).toEqual(['sent_payment_ask', 'handoff_payment_checked']);
    expect(await conversation(id)).toMatchObject({
      state: 'HANDOFF_REQUIRED',
      handoffKind: 'HARD',
    });
    expect((await lastEscalation(id))?.summary).toContain('هیچ پرداختی پیدا نشد');
    await deliver();
    expect(transport.sent.map((m) => m.text).join('\n')).not.toContain('به‌صورت متن بنویسید');
  });

  it('the unlinked account-link reply carries the label and the human button like every reply', async () => {
    tools = { actions: true, label: true, feedback: true };
    flags = { ...flags, identityLinked: false };
    const id = await turn('حجمم چقدر مونده؟', {
      ...reply,
      topic: 'TRAFFIC_AND_EXPIRY',
      factRefs: [],
      replyText: 'x',
    });
    expect(await outcomes(id)).toEqual(['sent_link']);
    await deliver();
    const [sent] = transport.sent;
    expect(sent?.text.startsWith('🤖 پاسخ هوش مصنوعی')).toBe(true);
    expect(sent?.text).toContain('https://t.me/nexa_test_bot?start=support');
    expect(sent?.buttons?.flat().map((b) => b.label)).toEqual([
      '🤖 ورود به ربات',
      '👤 گفت‌وگو با پشتیبان',
    ]);
  });
});
