import {
  type InstructionView,
  EMPTY_INSTRUCTION_SCOPE,
  PLATFORM_ERROR_CODES,
  SUPPORT_ADMIN_SESSION_IDLE_MS,
  SUPPORT_AI_TOPICS,
  SUPPORT_HARD_INSTRUCTION_KINDS,
  SUPPORT_OPS_SETTING_KEYS,
  SUPPORT_PROPOSAL_TTL_MS,
  errors,
  isNexaError,
  opsTurnSchema,
  supportKnowledgeContentSchema,
  type ActorContext,
  type AssistantAudience,
  type IdGenerator,
  type FollowupView,
  type OpsPreviewSection,
  type OpsReply,
  type OpsTurn,
  type SupportInstructionScope,
  type SupportTarget,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  INCIDENTS_MANAGE,
  INCIDENTS_NOTIFY,
  INCIDENTS_VIEW,
  type IncidentInput,
  type IncidentService,
} from '../../../platform/incidents/application/incident.service.js';
import type { IncidentRecord } from '../../../platform/incidents/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { SettingsService } from '../../settings/application/settings.service.js';
import type { SupportKnowledgeService } from '../../support-knowledge/application/support-knowledge.service.js';
import { detectSensitive } from '../../support-knowledge/domain/scrubber.js';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import { unsafeIncidentText } from '../../../commerce/support-context/domain/incident-evidence.js';
import type { IncidentMessages } from '../../../commerce/support-context/domain/incident-messages.js';
import type { DrizzleIncidentRepository } from '../../../platform/incidents/infrastructure/drizzle-incident.repository.js';
import type {
  AdminKey,
  DrizzleSupportOpsRepository,
  InstructionRecord,
} from '../infrastructure/drizzle-support-ops.repository.js';
import {
  NO_SCOPE,
  type OpsInterpretation,
  type OpsLifetime,
  type OpsRequest,
  type OpsScopeWords,
} from '../domain/interpretation.js';
import { RECURS, interpretByRules, scopedFollowup } from '../domain/rules.js';
import { ASSISTANT_TEXT_MAX, ASSISTANT_TOO_LONG } from '../domain/telegram-text.js';
import { lifetimeIn, startOfDay } from '../domain/persian-time.js';
import {
  entryLabel,
  likeness,
  resolveTargets,
  uniqueTargets,
  type CatalogueEntry,
} from '../domain/targets.js';
import {
  ALL_NETWORKS,
  APP_LABELS,
  NETWORK_LABELS,
  PLATFORM_LABELS,
  compact,
  fold,
  hasScope,
  mergeScope,
  scopeLabels,
  withoutScope,
} from '../domain/words.js';
import { TOPIC_LABELS } from '../domain/labels.js';
import {
  SESSION_SUBJECT_LIMIT,
  type InstructionDraft,
  type OpsOperation,
  type ProposalPayload,
  type SessionSubject,
} from './operations.js';
import type { IncidentFollowupService } from './incident-followup.service.js';
import type { IncidentReminderService } from './incident-reminder.service.js';

export const INSTRUCTIONS_VIEW = 'support_instructions.view';
export const INSTRUCTIONS_MANAGE = 'support_instructions.manage';
export const INSTRUCTIONS_PERMANENT = 'support_instructions.approve_permanent';
const KNOWLEDGE_REVIEW = 'support_knowledge.review';
const KNOWLEDGE_PROPOSE = 'support_knowledge.propose';
const AUTO_REPLY = 'support_ai.auto_reply';
const ASSIST = 'support_ai.assist';
const ADMIN_CHAT = 'support.ai.admin_chat_enabled';
const minute = 60_000;
/** Sales, money, prices and accounts have their own pages and permissions. */
const OUT_OF_BOUNDS =
  /(?:توقف|بستن|قطع|ببند|متوقف).*فروش|فروش.*(?:ببند|متوقف|قطع)|تسویه|بازپرداخت|کیف پول|شارژ (?:کن|بده)|حذف (?:مشتری|کاربر|سرویس)|قیمت.*(?:عوض|کم|زیاد)/u;
/** Longer than one confirmation takes, so a second tap never runs beside the first. */
const APPLY_LEASE_MS = 60_000;
const APPLY_RESUME_MS = 15 * minute;

/** One server-side answer to one question. The client returns only the option's token. */
type Answer =
  | {
      readonly type: 'TARGET';
      readonly at: number;
      readonly targets: readonly SupportTarget[];
      readonly label: string;
      readonly typed: string;
    }
  | { readonly type: 'INCIDENT'; readonly at: number; readonly id: string }
  | { readonly type: 'ARTICLE'; readonly at: number; readonly id: string }
  | {
      readonly type: 'LIFETIME';
      readonly at: number;
      readonly lifetime: OpsLifetime;
      readonly incidentId?: string;
    }
  | { readonly type: 'SEPARATE'; readonly at: number }
  | { readonly type: 'PLATFORM'; readonly at: number; readonly platform: string }
  | { readonly type: 'REPLACE'; readonly at: number; readonly id: string | null }
  /** A ready sentence: pressing it is the same as writing it, with its own preview. */
  | { readonly type: 'SENTENCE'; readonly text: string }
  | { readonly type: 'ALIAS'; readonly name: string; readonly targets: readonly SupportTarget[] };
interface Choice {
  readonly expiresAt: string;
  readonly interpretation: OpsInterpretation;
  readonly answers: readonly Answer[];
  readonly question: 'LIFETIME' | 'OTHER';
  readonly at: number;
  readonly options: readonly { readonly id: string; readonly answer: Answer }[];
}
interface Memory {
  readonly recent: readonly SessionSubject[];
  readonly choice: Choice | null;
  /** The last previewed request, so «فقط سرویس‌های سه‌ماهه بود» corrects it before approval. */
  readonly draft: {
    readonly interpretation: OpsInterpretation;
    readonly answers: readonly Answer[];
    readonly proposalId: string;
  } | null;
}
const EMPTY_MEMORY: Memory = { recent: [], choice: null, draft: null };

class Ask extends Error {
  constructor(
    readonly text: string,
    readonly at: number,
    readonly options: readonly { readonly label: string; readonly answer: Answer }[] = [],
    readonly question: Choice['question'] = 'OTHER',
  ) {
    super('clarification');
  }
}
interface Store {
  readonly name: string;
  readonly zone: string;
}
interface Plan {
  readonly operations: OpsOperation[];
  readonly preview: OpsPreviewSection[];
  readonly unused: string[];
  readonly notes: string[];
  readonly subjects: SessionSubject[];
  followup: { readonly incidentId: string | null; readonly text: string | null } | null;
  aliasOffer: { readonly name: string; readonly targets: readonly SupportTarget[] } | null;
}
interface Context {
  readonly scope: TenantContext;
  readonly actor: ActorContext;
  readonly store: Store;
  readonly now: Date;
  readonly memory: Memory;
  readonly may: ReadonlySet<string>;
  readonly catalogue: readonly CatalogueEntry[];
  readonly active: readonly IncidentRecord[];
}

export interface AdminInterpreter {
  /** Null when this store has not opted in, is paused, or its ceiling is spent. */
  queue(
    scope: TenantContext,
    key: AdminKey,
    input: {
      readonly text: string;
      readonly telegram: { readonly botInstanceId: string; readonly chatId: string } | null;
    },
  ): Promise<string | null>;
  /** Nothing waits for it and nothing follows from it. */
  compare(scope: TenantContext, key: AdminKey, text: string): Promise<void>;
  budget(scope: TenantContext): Promise<{
    dayMicros: string;
    dayLimitMicros: string;
    monthMicros: string;
    monthLimitMicros: string;
    warning: boolean;
    shadow: { compared: number; agreed: number } | null;
  } | null>;
}

export interface OperationsAssistantDeps extends AuthorizedMutationDeps {
  readonly repository: DrizzleSupportOpsRepository;
  readonly incidentRepository: Pick<
    DrizzleIncidentRepository,
    'assistantStore' | 'assistantHistory' | 'assistantScopeLock' | 'find' | 'effects'
  >;
  readonly incidents: Pick<IncidentService, 'create' | 'update' | 'resolve'>;
  readonly reminders: Pick<IncidentReminderService, 'review'>;
  readonly followups: Pick<IncidentFollowupService, 'preview' | 'approve' | 'waiting'>;
  readonly knowledge: Pick<
    SupportKnowledgeService,
    | 'listArticles'
    | 'createArticle'
    | 'suggestArticle'
    | 'updateArticle'
    | 'retireArticle'
    | 'revisions'
  >;
  readonly incidentMessages: IncidentMessages;
  readonly settings: Pick<SettingsResolver, 'valueOf'>;
  readonly settingsService: Pick<SettingsService, 'get' | 'set'>;
  readonly interpreter: AdminInterpreter;
  readonly ids: IdGenerator;
  readonly scopeActivity: ScopeActivityReader;
}

const stale = () =>
  errors.conflict('support_ai.proposal_stale', 'The proposal has expired or changed. Ask again.');
const forbidden = () =>
  errors.permissionDenied(PLATFORM_ERROR_CODES.PERMISSION_DENIED, 'Assistant unavailable.');
const reference = (id: string) => '#' + id.slice(-8);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v) => b.includes(v));
const targetKey = (t: SupportTarget) => `${t.kind}:${t.ref}`;

/**
 * The administrator's assistant. It reads a sentence, resolves every name against the store,
 * shows the whole change and applies it once after a confirmation bound to this person,
 * store, channel and payload. The sentence may be read by rules or by an opted-in model;
 * either way this class alone decides what it means, and only existing services write.
 */
export class OperationsAssistant {
  constructor(private readonly deps: OperationsAssistantDeps) {}

  // --- surface ------------------------------------------------------------------------------

  async enabled(scope: TenantContext): Promise<boolean> {
    return this.deps.settings.valueOf<boolean>(scope, ADMIN_CHAT);
  }

  private keyOf(actor: ActorContext): AdminKey {
    if (actor.id && actor.type === 'WEB_ADMIN' && actor.surface === 'WEB')
      return { adminId: actor.id, channel: 'WEB' };
    if (actor.id && actor.type === 'TELEGRAM_ADMIN' && actor.surface === 'TELEGRAM')
      return { adminId: actor.id, channel: 'TELEGRAM' };
    throw forbidden();
  }

  private async allowed(scope: TenantContext, actor: ActorContext, tx?: TransactionScope) {
    this.keyOf(actor);
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW, tx);
    await this.deps.guard.check(scope, actor, ASSIST, tx);
    if (!(await this.deps.settings.valueOf<boolean>(scope, ADMIN_CHAT, tx))) throw forbidden();
    if (tx && !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
  }

  async overview(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW);
    await this.deps.guard.check(scope, actor, ASSIST);
    const key = this.keyOf(actor);
    const store = await this.deps.incidentRepository.assistantStore(scope);
    if (!store) throw forbidden();
    const now = this.deps.clock.now();
    const enabled = await this.enabled(scope);
    const [counts, active, paused, adminAi, budget] = await Promise.all([
      this.deps.repository.counts(scope, key, now),
      enabled ? this.deps.incidentRepository.assistantHistory(scope, false) : Promise.resolve([]),
      this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.automationPaused),
      this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.adminAi),
      this.deps.interpreter.budget(scope),
    ]);
    const open = active.filter((i) => i.status === 'ACTIVE').slice(0, 20);
    const waiting = await this.deps.followups.waiting(
      scope,
      open.map((i) => i.id),
    );
    const turns = enabled
      ? await this.deps.repository.turns(
          scope,
          key,
          new Date(now.getTime() - SUPPORT_ADMIN_SESSION_IDLE_MS),
        )
      : [];
    return {
      tenantId: scope.tenantId,
      store: store.name,
      enabled,
      adminAi,
      automationPaused: paused,
      reviewDue: counts.reviewDue,
      counts,
      incidents: open.map((i) => {
        const at = this.deadline(i);
        return {
          id: i.id,
          title: i.title,
          version: i.version,
          reviewAt: at?.toISOString() ?? null,
          due: at !== null && at <= now,
          waiting: waiting.get(i.id) ?? 0,
        };
      }),
      budget,
      turns: turns.map((t) => ({ ...t, at: t.at.toISOString() })),
      suggestion: await this.suggestion(scope, now),
    };
  }

  private deadline(i: IncidentRecord): Date | null {
    return i.supportAudience ? new Date(i.supportAudience.reviewAt) : null;
  }

  /** Similar verified complaints are a hint to look. They never open an incident. */
  private async suggestion(scope: TenantContext, now: Date): Promise<string | null> {
    if (!(await this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.clusterHint)))
      return null;
    const { topics } = await this.deps.repository.topics(
      scope,
      new Date(now.getTime() - 60 * minute),
      now,
    );
    const connection = topics.find((t) => t.topic === 'CONNECTION_TROUBLESHOOTING');
    return connection && connection.count >= 5
      ? `در یک ساعت گذشته ${String(connection.count)} گفت‌وگو دربارهٔ اتصال بوده است. شاید لازم باشد یک اختلال را بررسی کنید.`
      : null;
  }

  async telegram(
    scope: TenantContext,
    actor: ActorContext,
    command: {
      token: string | null;
      text: string;
      choose: boolean;
      cancel?: boolean;
      telegram?: { readonly botInstanceId: string; readonly chatId: string };
    },
  ): Promise<OpsReply> {
    if (actor.type !== 'TELEGRAM_ADMIN') throw forbidden();
    const turn: OpsTurn =
      command.token === null
        ? { kind: 'ASK', text: command.text || 'راهنما' }
        : command.cancel
          ? { kind: 'CANCEL', token: command.token }
          : command.choose
            ? { kind: 'ASK', text: '-', choice: command.token }
            : { kind: 'CONFIRM', token: command.token };
    return this.turn(scope, actor, turn, command.telegram ?? null);
  }

  /** Whether an ordinary private message belongs to the assistant right now. */
  async inMode(scope: TenantContext, actor: ActorContext): Promise<boolean> {
    const session = await this.deps.repository.session(scope, this.keyOf(actor));
    return (
      session?.modeActive === true &&
      this.deps.clock.now().getTime() - session.lastActivityAt.getTime() <
        SUPPORT_ADMIN_SESSION_IDLE_MS
    );
  }

  async turn(
    scope: TenantContext,
    actor: ActorContext,
    raw: OpsTurn,
    telegram: { readonly botInstanceId: string; readonly chatId: string } | null = null,
  ): Promise<OpsReply> {
    const turn = opsTurnSchema.parse(raw);
    await this.allowed(scope, actor);
    const key = this.keyOf(actor);
    const store = await this.deps.incidentRepository.assistantStore(scope);
    if (!store) throw forbidden();
    if (turn.kind === 'CONFIRM') return this.confirm(scope, actor, store, turn.token, turn.count);
    if (turn.kind === 'CANCEL') return this.cancel(scope, actor, store, turn.token);

    const now = this.deps.clock.now();
    const session = await this.deps.repository.session(scope, key);
    const fresh =
      session !== null &&
      now.getTime() - session.lastActivityAt.getTime() < SUPPORT_ADMIN_SESSION_IDLE_MS;
    const stored =
      session === null ? EMPTY_MEMORY : ((session.subjects as Memory | null) ?? EMPTY_MEMORY);
    // An idle session keeps what was confirmed and forgets an unfinished question or draft.
    const memory: Memory = fresh
      ? { ...EMPTY_MEMORY, ...stored }
      : { recent: stored.recent ?? [], choice: null, draft: null };

    if (turn.choice) {
      const option = memory.choice?.options.find((o) => o.id === turn.choice);
      if (!memory.choice || !option || Date.parse(memory.choice.expiresAt) <= now.getTime())
        throw stale();
      if (option.answer.type === 'SENTENCE')
        return this.turn(scope, actor, { kind: 'ASK', text: option.answer.text }, telegram);
      if (option.answer.type === 'ALIAS')
        return this.propose(scope, actor, store, memory, {
          interpretation: { requests: [], unused: [], overflow: [], source: 'RULES' },
          answers: [option.answer],
          said: '-',
        });
      return this.propose(scope, actor, store, memory, {
        interpretation: memory.choice.interpretation,
        answers: [...memory.choice.answers, option.answer],
        said: '-',
      });
    }

    const q = fold(turn.text);
    if (/^(?:پایان|خروج|تمام|end)$/u.test(q)) {
      await this.remember(
        scope,
        actor,
        { ...memory, choice: null, draft: null },
        turn.text,
        'پایان',
        false,
      );
      return {
        store: store.name,
        text: 'گفت‌وگوی دستیار پایان یافت. با /assistant دوباره شروع کنید.',
      };
    }
    const editing = /^ویرایش رخداد #(\S+)$/u.exec(q)?.[1];
    if (editing) {
      const text = `بگویید چه چیزی عوض شود، مثلاً «#${editing} فقط روی ایرانسل» یا «#${editing} متن: …». پیش از ثبت، تفاوت را نشان می‌دهم.`;
      await this.remember(scope, actor, { ...memory, choice: null }, turn.text, text, true);
      return { store: store.name, text };
    }
    if (/^(?:انصراف|لغو|cancel)$/u.test(q)) {
      const pending = memory.draft?.proposalId;
      if (pending) return this.cancel(scope, actor, store, pending);
      await this.remember(scope, actor, { ...memory, choice: null }, turn.text, 'لغو شد.', true);
      return { store: store.name, text: 'لغو شد. چیزی ثبت نشده است.' };
    }
    // A numeric answer must explicitly confirm an existing counted proposal. Do not
    // use fold() before validating the syntax: it removes signs and punctuation.
    const counted = /^(?:تایید|تأیید|تاييد|تأييد)\s+([0-9۰-۹٠-٩]{1,10})$/u.exec(turn.text);
    if (counted && memory.draft) {
      const typed = fold(counted[1]!);
      if (/^[1-9]\d*$/u.test(typed))
        return this.confirm(scope, actor, store, memory.draft.proposalId, Number(typed));
      return { store: store.name, text: 'تعداد را کامل و بدون صفر ابتدایی وارد کنید.' };
    }
    if (/^(?:تایید|تایید میکنم|ok|باشه ثبت کن|ثبت کن)$/u.test(q) && memory.draft)
      return this.confirm(scope, actor, store, memory.draft.proposalId);
    if (/^(?:راهنما|help|کمک|start)?$/u.test(q))
      return this.help(scope, actor, store, memory, turn.text);
    // Private data never reaches the session, the rules or a provider.
    if (
      // The eight characters of our own «#code» may all be digits. They are not a phone number.
      detectSensitive(turn.text.replace(/#[0-9a-f]{8}(?![0-9a-z])/giu, ' ')).length ||
      /https?:|t\.me\/|[<>]|رمز عبور|کد ورود|توکن|لینک خصوصی/u.test(turn.text)
    )
      return {
        store: store.name,
        text: 'این پیام شامل اطلاعات خصوصی یا لینک است و نه ذخیره شد و نه پردازش. لطفاً همان را بدون لینک، رمز، شماره یا شناسهٔ مشتری بنویسید.',
      };
    const interpretation = interpretByRules(turn.text, now, store.zone);
    // «آلمان قطعه، فروش رو هم ببند»: the outage is still planned and the order is shown as unused.
    const apart =
      interpretation.requests.length > 0 &&
      interpretation.unused.some((u) => OUT_OF_BOUNDS.test(fold(u))) &&
      !interpretation.requests.some((r) => OUT_OF_BOUNDS.test(fold(r.spans.join(' '))));
    if (OUT_OF_BOUNDS.test(q) && !apart)
      return {
        store: store.name,
        text: 'از این گفت‌وگو فروش، امور مالی و حساب مشتری تغییر نمی‌کند. برای این کارها از صفحهٔ مخصوص خودشان استفاده کنید.',
      };
    // A typed answer to «تا کی؟» completes the question instead of starting a new request.
    if (memory.choice?.question === 'LIFETIME') {
      const life = lifetimeIn(q.startsWith('تا') ? q : 'تا ' + q, now, store.zone);
      if (life && q.length < 60)
        return this.propose(scope, actor, store, memory, {
          interpretation: memory.choice.interpretation,
          answers: [
            ...memory.choice.answers,
            { type: 'LIFETIME', at: memory.choice.at, lifetime: life },
          ],
          said: turn.text,
        });
    }
    const unclear = !interpretation.requests.length || interpretation.unused.length > 0;
    if (unclear) {
      const id = await this.deps.interpreter.queue(scope, key, { text: turn.text, telegram });
      if (id !== null) {
        await this.remember(scope, actor, memory, turn.text, 'در حال بررسی…', true);
        return { store: store.name, text: 'پیام دریافت شد. در حال بررسی است…', pending: id };
      }
    } else await this.deps.interpreter.compare(scope, key, turn.text);
    return this.propose(scope, actor, store, memory, {
      interpretation,
      answers: [],
      said: turn.text,
    });
  }

  /** The assistant process continues here with what the model read, under the same checks. */
  async continueWith(
    scope: TenantContext,
    actor: ActorContext,
    interpretation: OpsInterpretation,
    said: string,
  ): Promise<OpsReply> {
    await this.allowed(scope, actor);
    const store = await this.deps.incidentRepository.assistantStore(scope);
    if (!store) throw forbidden();
    const session = await this.deps.repository.session(scope, this.keyOf(actor));
    const memory = { ...EMPTY_MEMORY, ...((session?.subjects as Memory | null) ?? {}) };
    return this.propose(scope, actor, store, memory, { interpretation, answers: [], said });
  }

  // --- planning -----------------------------------------------------------------------------

  private async propose(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    memory: Memory,
    input: {
      readonly interpretation: OpsInterpretation;
      readonly answers: readonly Answer[];
      readonly said: string;
    },
  ): Promise<OpsReply> {
    const now = this.deps.clock.now();
    const merged = this.correct(input.interpretation, input.answers, memory);
    const { interpretation, answers } = merged;
    const [catalogue, active, may] = await Promise.all([
      this.deps.repository.catalogue(scope),
      this.deps.incidentRepository.assistantHistory(scope, false),
      this.permissions(scope, actor),
    ]);
    const context: Context = { scope, actor, store, now, memory, may, catalogue, active };
    const plan: Plan = {
      operations: [],
      preview: [],
      unused: [
        ...interpretation.unused,
        ...interpretation.overflow.map((s) => s + ' (بیش از پنج درخواست)'),
      ],
      notes: [],
      subjects: [],
      followup: null,
      aliasOffer: null,
    };
    try {
      const alias = answers.find((a) => a.type === 'ALIAS');
      if (alias?.type === 'ALIAS') this.planAlias(context, plan, alias.name, alias.targets);
      for (const [at, request] of interpretation.requests.entries())
        await this.planRequest(context, plan, request, at, interpretation, answers);
    } catch (error) {
      if (!(error instanceof Ask)) throw error;
      const options = error.options.map((o) => ({ id: this.deps.ids.uuid(), ...o }));
      const text = [...plan.notes, error.text].join('\n\n');
      await this.remember(
        scope,
        actor,
        {
          recent: memory.recent,
          draft: null,
          choice: {
            expiresAt: new Date(now.getTime() + SUPPORT_PROPOSAL_TTL_MS).toISOString(),
            interpretation,
            answers,
            question: error.question,
            at: error.at,
            options: options.map(({ id, answer }) => ({ id, answer })),
          },
        },
        input.said,
        text,
        true,
      );
      return {
        store: store.name,
        text,
        ...(plan.unused.length ? { unused: plan.unused } : {}),
        ...(options.length ? { choices: options.map(({ id, label }) => ({ id, label })) } : {}),
      };
    }

    const notes = plan.notes.join('\n\n');
    if (!plan.operations.length) {
      if (plan.followup) {
        const reply = await this.followupReply(context, plan.followup, notes, memory, input.said);
        return plan.unused.length ? { ...reply, unused: plan.unused } : reply;
      }
      const text =
        notes ||
        'متوجه درخواست نشدم. مثلاً بنویسید «سرویس آلمان مشکل اتصال دارد» یا «مشکلات باز را نشان بده».';
      await this.remember(
        scope,
        actor,
        { recent: this.recent(memory, plan.subjects), choice: null, draft: null },
        input.said,
        text,
        true,
      );
      return { store: store.name, text, ...(plan.unused.length ? { unused: plan.unused } : {}) };
    }

    const token = this.deps.ids.uuid();
    const expiresAt = new Date(now.getTime() + SUPPORT_PROPOSAL_TTL_MS);
    const payload: ProposalPayload = {
      operations: plan.operations,
      preview: plan.preview,
      thenFollowup: plan.followup ? (plan.followup.text ?? '') : null,
      ...(plan.aliasOffer ? { aliasOffer: plan.aliasOffer } : {}),
    };
    const text = [notes, previewText(plan, payload)].filter(Boolean).join('\n\n');
    if (actor.surface === 'TELEGRAM' && text.length > ASSISTANT_TEXT_MAX) {
      // What cannot be read in full is not offered for approval, and no typed «تایید» finds it.
      await this.remember(
        scope,
        actor,
        { recent: memory.recent, choice: null, draft: null },
        input.said,
        ASSISTANT_TOO_LONG,
        true,
      );
      return { store: store.name, text: ASSISTANT_TOO_LONG };
    }
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      ASSIST,
      { action: 'support_ops.preview', entityType: 'SupportProposal', entityId: token },
      async (tx) => {
        await this.allowed(scope, actor, tx);
        await this.deps.repository.insertProposal(
          scope,
          this.keyOf(actor),
          {
            id: token,
            payload,
            payloadHash: hashRequest(payload),
            summary: plan.preview.map((p) => p.title).join('، '),
            now,
            expiresAt,
          },
          tx,
        );
        await this.writeMemory(
          scope,
          actor,
          {
            recent: memory.recent,
            choice: null,
            draft: { interpretation, answers, proposalId: token },
          },
          input.said,
          text,
          true,
          now,
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_ops.preview',
            entityType: 'SupportProposal',
            entityId: token,
            before: null,
            after: { operations: plan.operations.map((o) => o.op), source: interpretation.source },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
    return {
      store: store.name,
      text,
      preview: plan.preview,
      ...(plan.unused.length ? { unused: plan.unused } : {}),
      proposal: { token, expiresAt: expiresAt.toISOString() },
    };
  }

  /** «فقط سه‌ماهه بود» said before approving changes the draft, not a stored incident. */
  private correct(
    interpretation: OpsInterpretation,
    answers: readonly Answer[],
    memory: Memory,
  ): { interpretation: OpsInterpretation; answers: readonly Answer[] } {
    const [first, ...rest] = interpretation.requests;
    const draft = memory.draft;
    if (!first || first.kind !== 'INCIDENT_NARROW' || first.reference?.code || !draft)
      return { interpretation, answers };
    const at = draft.interpretation.requests.findIndex((r) => r.kind === 'INCIDENT_REPORT');
    if (at < 0) return { interpretation, answers };
    const old = draft.interpretation.requests[at]!;
    const pick = <K extends keyof OpsScopeWords>(k: K) =>
      first.include[k].length ? first.include[k] : old.include[k];
    const include = withoutScope(
      {
        countries: pick('countries'),
        networks: pick('networks'),
        apps: pick('apps'),
        platforms: pick('platforms'),
        months: pick('months'),
      },
      first.exclude,
    );
    const requests = [...draft.interpretation.requests];
    requests[at] = {
      ...old,
      spans: [...old.spans, ...first.spans],
      include,
      exclude: withoutScope(mergeScope(old.exclude, first.exclude), first.include),
      names: first.names || old.names,
      excludedNames: [old.excludedNames, first.excludedNames].filter(Boolean).join(' '),
      ...(first.text === undefined ? {} : { text: first.text }),
    };
    return {
      interpretation: {
        ...interpretation,
        requests: [...requests, ...rest].slice(0, 5),
        unused: [...draft.interpretation.unused, ...interpretation.unused],
      },
      answers: [
        ...draft.answers.filter((a) => !(a.type === 'TARGET' && a.at === at && first.names)),
        ...answers,
      ],
    };
  }

  private async permissions(
    scope: TenantContext,
    actor: ActorContext,
  ): Promise<ReadonlySet<string>> {
    const keys = [
      INCIDENTS_MANAGE,
      INCIDENTS_NOTIFY,
      INSTRUCTIONS_VIEW,
      INSTRUCTIONS_MANAGE,
      INSTRUCTIONS_PERMANENT,
      KNOWLEDGE_REVIEW,
      KNOWLEDGE_PROPOSE,
      AUTO_REPLY,
    ] as const;
    const held = await Promise.all(keys.map((k) => this.deps.guard.has(scope, actor, k)));
    return new Set(keys.filter((_, i) => held[i]));
  }

  private async planRequest(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    interpretation: OpsInterpretation,
    answers: readonly Answer[],
  ): Promise<void> {
    const mine = answers.filter((a) => 'at' in a && a.at === at);
    const needs = (permission: string, what: string) => {
      if (c.may.has(permission)) return true;
      plan.notes.push(`برای ${what} دسترسی لازم را ندارید. چیزی ثبت نشد.`);
      plan.unused.push(...request.spans);
      return false;
    };
    switch (request.kind) {
      case 'INCIDENT_REPORT':
        if (needs(INCIDENTS_MANAGE, 'ثبت اختلال'))
          await this.planReport(c, plan, request, at, interpretation, mine, answers);
        return;
      case 'INCIDENT_NARROW':
        if (needs(INCIDENTS_MANAGE, 'ویرایش اختلال'))
          await this.planNarrow(c, plan, request, at, mine);
        return;
      case 'INCIDENT_RESOLVE':
        if (needs(INCIDENTS_MANAGE, 'ثبت رفع اختلال'))
          await this.planResolve(c, plan, request, at, interpretation, mine);
        return;
      case 'INCIDENT_STILL_ACTIVE':
      case 'INCIDENT_SNOOZE':
        if (needs(INCIDENTS_MANAGE, 'بازبینی اختلال'))
          await this.planReview(c, plan, request, at, mine);
        return;
      case 'NOTIFY_WAITING':
        if (scopedFollowup(request))
          throw new Ask(
            'امکان محدود کردن فهرست گیرندگان نیست. پیگیری برای همهٔ منتظرهای واجد شرایط همین رخداد است. اگر همین را می‌خواهید، بنویسید «به منتظرها خبر بده».',
            at,
          );
        // Said with a resolution: the recipients are previewed after it is stored.
        if (interpretation.requests.some((r) => r.kind === 'INCIDENT_RESOLVE')) {
          if (needs(INCIDENTS_NOTIFY, 'خبر دادن به مشتری‌ها'))
            plan.followup = { incidentId: null, text: request.text ?? null };
          return;
        }
        if (needs(INCIDENTS_NOTIFY, 'خبر دادن به مشتری‌ها')) {
          const incident = await this.resolvedIncident(c, request, at, mine);
          if (incident) plan.followup = { incidentId: incident.id, text: request.text ?? null };
          else
            plan.notes.push(
              'رخداد رفع‌شده‌ای در ۲۴ ساعت گذشته پیدا نشد. اول رفع اختلال را ثبت کنید، بعد خبر بدهید.',
            );
        }
        return;
      case 'INSTRUCTION':
        if (needs(INSTRUCTIONS_MANAGE, 'ثبت دستور پشتیبانی'))
          await this.planInstruction(c, plan, request, at, interpretation, mine, answers);
        return;
      case 'INSTRUCTION_WITHDRAW':
        if (needs(INSTRUCTIONS_MANAGE, 'لغو دستور پشتیبانی'))
          await this.planWithdraw(c, plan, request, at, mine);
        return;
      case 'KNOWLEDGE_TEACH':
      case 'KNOWLEDGE_REPLACE':
      case 'KNOWLEDGE_RETIRE':
      case 'KNOWLEDGE_RESTORE':
        await this.planKnowledge(c, plan, request, at, mine, needs);
        return;
      case 'ALIAS_SAVE': {
        if (!needs(INSTRUCTIONS_MANAGE, 'ذخیرهٔ نام')) return;
        const said = /(?:منظورم|منظور)(?: من)? از «?(.+?)»? (?:یعنی|همون|همان) (.+)$/u.exec(
          fold(request.spans.join(' ')),
        );
        const chosen = mine.find((a) => a.type === 'TARGET');
        const found =
          chosen?.type === 'TARGET'
            ? chosen.targets
            : said
              ? this.targetsOf(c, said[2]!, said[2]!, NO_SCOPE, at, mine, plan).targets
              : null;
        if (!said || !found) plan.unused.push(...request.spans);
        else this.planAlias(c, plan, said[1]!.trim(), found);
        return;
      }
      case 'AUTOMATION_PAUSE':
      case 'AUTOMATION_RESUME': {
        const paused = request.kind === 'AUTOMATION_PAUSE';
        // Turning automation off is never harder than turning it on.
        if (
          !needs(
            paused ? INCIDENTS_MANAGE : AUTO_REPLY,
            paused ? 'توقف پاسخ خودکار' : 'ادامهٔ پاسخ خودکار',
          )
        )
          return;
        const current = await this.deps.settingsService.get(
          c.scope,
          c.actor,
          SUPPORT_OPS_SETTING_KEYS.automationPaused,
        );
        if (current.value === paused) {
          plan.notes.push(paused ? 'پاسخ خودکار از قبل متوقف است.' : 'پاسخ خودکار متوقف نیست.');
          return;
        }
        plan.operations.push({ op: 'AUTOMATION', paused, version: current.version });
        plan.preview.push(
          section({
            title: paused ? 'توقف پاسخ خودکار این فروشگاه' : 'ادامهٔ پاسخ خودکار این فروشگاه',
            understood: paused
              ? 'همهٔ پاسخ‌های خودکار پشتیبانی متوقف می‌شوند. پیام مشتری‌ها در صف پشتیبان می‌ماند.'
              : 'پاسخ خودکار با همان حالت و محدودیت‌های قبلی ادامه پیدا می‌کند.',
          }),
        );
        return;
      }
      default:
        await this.answerQuery(c, plan, request, at, mine, interpretation.requests.length === 1);
    }
  }

  // --- incidents ------------------------------------------------------------------------------

  private targetsOf(
    c: Context,
    sentence: string,
    names: string,
    include: OpsScopeWords,
    at: number,
    answers: readonly Answer[],
    plan: Plan,
  ): { targets: readonly SupportTarget[]; labels: readonly string[] } {
    const chosen = answers.find((a) => a.type === 'TARGET');
    if (chosen?.type === 'TARGET') {
      let targets = chosen.targets;
      let labels: readonly string[] = [chosen.label];
      if (include.months.length) {
        const narrowed = c.catalogue.filter(
          (e) =>
            e.kind === 'PRODUCT' &&
            e.months !== null &&
            include.months.includes(e.months) &&
            targets.some((t) => t.kind === 'PRODUCT' && t.ref === e.id),
        );
        if (narrowed.length) {
          targets = uniqueTargets(narrowed.flatMap((e) => e.targets));
          labels = narrowed.map(entryLabel);
        } else if (!targets.every((t) => t.kind === 'PRODUCT')) {
          const months = include.months.map((m) => `${String(m)} ماهه`).join('، ');
          throw new Ask(
            `پلن ${months} را نمی‌شود خودکار از «${chosen.label}» جدا کرد. دقیقاً کدام محصول؟`,
            at,
            this.productChoices(
              c,
              at,
              (e) => e.months !== null && include.months.includes(e.months),
            ),
          );
        }
      }
      if (
        chosen.typed &&
        compact(chosen.typed) !== compact(chosen.label) &&
        c.may.has(INSTRUCTIONS_MANAGE)
      )
        plan.aliasOffer = { name: chosen.typed, targets: chosen.targets };
      return { targets, labels };
    }
    const result = resolveTargets(sentence, names, include, c.catalogue);
    if (result.kind === 'FOUND') return result;
    if (result.kind === 'CHOOSE')
      throw new Ask(
        `«${result.typed}» دقیقاً با یک مورد ثبت‌شده یکی نیست. منظورتان کدام است؟`,
        at,
        result.options.map((o) => ({
          label: o.label,
          answer: { type: 'TARGET', at, targets: o.targets, label: o.label, typed: result.typed },
        })),
      );
    const suggestions = c.catalogue
      .filter((e) => e.kind !== 'GATEWAY' && e.kind !== 'PANEL')
      .slice(0, 8);
    throw new Ask(
      result.typed
        ? `«${result.typed}» در محصول‌ها، دسته‌ها، موقعیت‌ها، پنل‌ها، درگاه‌ها و نام‌های ذخیره‌شدهٔ این فروشگاه پیدا نشد. کدام مورد مدنظر است؟`
        : 'کدام سرویس، محصول یا موقعیت مدنظر است؟',
      at,
      suggestions.map((e) => ({
        label: entryLabel(e),
        answer: {
          type: 'TARGET',
          at,
          targets: e.targets,
          label: entryLabel(e),
          typed: result.typed,
        },
      })),
    );
  }

  private productChoices(
    c: Context,
    at: number,
    keep: (e: CatalogueEntry) => boolean,
    kind: CatalogueEntry['kind'] = 'PRODUCT',
  ) {
    return c.catalogue
      .filter((e) => e.kind === kind && keep(e))
      .slice(0, 8)
      .map((e) => ({
        label: entryLabel(e),
        answer: {
          type: 'TARGET' as const,
          at,
          targets: e.targets,
          label: entryLabel(e),
          typed: '',
        },
      }));
  }

  /** Inclusions minus exclusions, in the codes customers are matched by. */
  private audienceOf(
    c: Context,
    request: OpsRequest,
    at: number,
    answers: readonly Answer[],
    prior: AssistantAudience | null,
    reviewAt: Date,
  ): { audience: AssistantAudience; excluded: string[] } {
    const both = request.include.networks.filter((n) => request.exclude.networks.includes(n));
    if (both.length)
      throw new Ask(
        `${both.map((n) => NETWORK_LABELS[n]).join('، ')} هم مشکل‌دار و هم سالم گفته شده است. کدام درست است؟`,
        at,
      );
    const q = fold(request.spans.join(' '));
    const complement = (
      all: readonly string[],
      minus: readonly string[],
      now: readonly string[],
    ) => (minus.length ? (now.length ? now : all).filter((v) => !minus.includes(v)) : now);
    const dimension = (
      included: readonly string[],
      excluded: readonly string[],
      all: readonly string[],
      before: readonly string[],
      everyone: RegExp,
    ) =>
      included.length
        ? included.filter((v) => !excluded.includes(v))
        : everyone.test(q)
          ? complement(all, excluded, [])
          : complement(all, excluded, before);
    const networks = dimension(
      request.include.networks,
      request.exclude.networks,
      ALL_NETWORKS,
      prior?.networks ?? [],
      /(?:همه|تمام) (?:ی )?(?:اپراتور|شبکه)/u,
    );
    const apps = dimension(
      request.include.apps,
      request.exclude.apps,
      Object.keys(APP_LABELS),
      prior?.apps ?? [],
      /(?:همه|تمام) (?:ی )?(?:برنامه|اپ)/u,
    );
    // An empty dimension means *all* in the persisted audience, never *none*.
    if (
      (request.exclude.networks.length && !networks.length) ||
      (request.exclude.apps.length && !apps.length)
    )
      throw new Ask(
        'بعد از این تغییر دامنه‌ای باقی نمی‌ماند. مشکل کاملاً حل شده یا فقط در بخش دیگری ادامه دارد؟',
        at,
      );
    let platform = prior?.platform ?? null;
    const picked = answers.find((a) => a.type === 'PLATFORM');
    if (picked?.type === 'PLATFORM') platform = picked.platform;
    else if (request.include.platforms.length === 1) platform = request.include.platforms[0]!;
    else if (request.include.platforms.length > 1)
      throw new Ask(
        'یک رخداد فقط برای یک سیستم‌عامل یا همهٔ آن‌ها ثبت می‌شود. کدام را ثبت کنم؟ بقیه را جدا بنویسید.',
        at,
        request.include.platforms.map((p) => ({
          label: PLATFORM_LABELS[p] ?? p,
          answer: { type: 'PLATFORM', at, platform: p },
        })),
      );
    else if (/(?:همه|تمام) (?:ی )?(?:دستگاه|گوشی|سیستم)/u.test(q)) platform = null;
    if (request.exclude.platforms.length) {
      if (platform && request.exclude.platforms.includes(platform))
        throw new Ask(
          'سیستم‌عامل انتخاب‌شده از دامنه خارج شده است. کدام دستگاه هنوز مشکل دارد؟',
          at,
        );
      if (!platform) {
        const left = Object.keys(PLATFORM_LABELS).filter(
          (p) => !request.exclude.platforms.includes(p),
        );
        if (left.length !== 1)
          throw new Ask(
            'این استثنا با یک رخداد قابل ثبت نیست. کدام سیستم‌عامل را جداگانه ثبت کنم؟',
            at,
            left.map((p) => ({
              label: PLATFORM_LABELS[p] ?? p,
              answer: { type: 'PLATFORM', at, platform: p },
            })),
          );
        platform = left[0]!;
      }
    }
    return {
      audience: {
        countries: request.include.countries.length
          ? [...request.include.countries]
          : [...(prior?.countries ?? [])],
        networks: [...networks],
        apps: [...apps],
        platform,
        confirmedAt: c.now.toISOString(),
        reviewAt: reviewAt.toISOString(),
      },
      // Places and plan lengths are taken off the targets, or asked about, by `withoutNamed`.
      excluded: scopeLabels({ ...request.exclude, countries: [], months: [], platforms: [] }),
    };
  }

  private reviewTime(c: Context, request: OpsRequest): Date {
    const q = fold(request.spans.join(' '));
    const life = lifetimeIn(q, c.now, c.store.zone);
    const wanted = life?.kind === 'UNTIL' ? Date.parse(life.at) : c.now.getTime() + 60 * minute;
    return new Date(
      Math.min(c.now.getTime() + 24 * 60 * minute, Math.max(c.now.getTime() + 5 * minute, wanted)),
    );
  }

  /**
   * Takes what the administrator called healthy off the targets. A customer is matched by any
   * target, so a product cannot be taken out of a panel or a country out of a product: that is
   * a question, and nothing is ever printed as excluded unless it really was.
   */
  private withoutNamed(
    c: Context,
    plan: Plan,
    targets: readonly SupportTarget[],
    request: Pick<OpsRequest, 'excludedNames' | 'exclude'>,
    at: number,
  ): { targets: readonly SupportTarget[]; excluded: string[] } {
    const { countries, months, networks, apps, platforms } = request.exclude;
    const words = leftover(request.excludedNames);
    if (!words && !countries.length && !months.length) return { targets, excluded: [] };
    const sentence = request.excludedNames.trim() || countries.join(' ');
    const found = resolveTargets(sentence, words, { ...NO_SCOPE, countries, months }, c.catalogue);
    const said = words || [...countries, ...months.map((m) => `${String(m)} ماهه`)].join('، ');
    if (found.kind !== 'FOUND') {
      // «ایرانسل که کلاً خوبه»: the network was understood. The other words are shown as unread.
      if (
        found.kind === 'MISSING' &&
        !countries.length &&
        !months.length &&
        (networks.length || apps.length || platforms.length)
      ) {
        plan.unused.push(`«${words}»`);
        return { targets, excluded: [] };
      }
      // A place this store does not sell cannot be inside a list of its other places.
      if (!words && !months.length && targets.every((t) => t.kind === 'LOCATION')) {
        plan.unused.push(`استثنای «${said}» (چنین موقعیتی ثبت نشده است)`);
        return { targets, excluded: [] };
      }
      throw new Ask(
        `استثنای «${said}» دقیقاً با یک مورد ثبت‌شده یکی نیست و بدون آن چیزی ثبت نمی‌کنم. بنویسید کدام سرویس‌ها مشکل دارند.`,
        at,
      );
    }
    const out = new Set(found.targets.map(targetKey));
    const left = targets.filter((t) => !out.has(targetKey(t)));
    const kinds = new Set(found.targets.map((t) => t.kind));
    if (left.some((t) => t.kind !== 'GATEWAY' && !(kinds.size === 1 && kinds.has(t.kind)))) {
      const [kind] = kinds;
      throw new Ask(
        `«${said}» را نمی‌شود خودکار از این محدوده جدا کرد، چون یک مشتری می‌تواند در هر دو باشد. کدام مورد دقیقاً مشکل دارد؟`,
        at,
        kind === 'PRODUCT' || kind === 'LOCATION'
          ? this.productChoices(c, at, (e) => !e.targets.some((t) => out.has(targetKey(t))), kind)
          : [],
      );
    }
    return { targets: left, excluded: [...found.labels] };
  }

  private customText(plan: Plan, text: string | undefined): string | null {
    if (text === undefined) return null;
    if (
      unsafeIncidentText(text) ||
      detectSensitive(text).length ||
      /کارت/u.test(text) ||
      text.length > 900
    ) {
      plan.unused.push(
        `متن مشتری «${text.slice(0, 80)}» (نباید زمان رفع، خبر رفع، لینک یا اطلاعات خصوصی داشته باشد)`,
      );
      return null;
    }
    return text;
  }

  private async planReport(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    interpretation: OpsInterpretation,
    mine: readonly Answer[],
    answers: readonly Answer[],
  ): Promise<void> {
    const sentence = request.spans.join(' ');
    if (RECURS.test(fold(sentence)) && (request.reference?.same || request.reference?.code)) {
      await this.planReopen(c, plan, request, at, mine);
      return;
    }
    const found = this.targetsOf(c, sentence, request.names, request.include, at, mine, plan);
    const rest = this.withoutNamed(c, plan, found.targets, request, at);
    if (!rest.targets.length)
      throw new Ask('بعد از کنار گذاشتن موارد سالم چیزی باقی نماند. کدام مورد مشکل دارد؟', at);
    if (rest.targets.length > 50)
      throw new Ask('دامنه بیش از ۵۰ مورد است. لطفاً محدودترش کنید.', at);
    const reviewAt = this.reviewTime(c, request);
    const { audience, excluded } = this.audienceOf(c, request, at, mine, null, reviewAt);
    const overlapping = await this.deps.repository.overlapping(c.scope, rest.targets);
    const similar = c.active.filter(
      (i) => overlapping.includes(i.id) && meets(i.supportAudience ?? null, audience),
    );
    const separate =
      mine.some((a) => a.type === 'SEPARATE') ||
      /(?:^| )(?:جدید|جداگانه)(?= |$)/u.test(fold(sentence));
    const chosen = mine.find((a) => a.type === 'INCIDENT');
    if (chosen?.type === 'INCIDENT') {
      await this.edit(
        c,
        plan,
        chosen.id,
        { ...request, kind: 'INCIDENT_NARROW', excludedNames: '', exclude: withoutPlaces(request) },
        at,
        mine,
        rest,
        (title) =>
          this.linkedSentences(c, plan, interpretation, answers, {
            id: chosen.id,
            targets: rest.targets,
            label: title,
          }),
      );
      return;
    }
    if (similar.length && !separate)
      throw new Ask('این اختلال با مورد بازی که روی همین سرویس‌هاست هم‌پوشانی دارد. چه کنم؟', at, [
        ...similar.slice(0, 5).map((i) => ({
          label: `همان را به‌روزرسانی کن: ${i.title} ${reference(i.id)}`,
          answer: { type: 'INCIDENT' as const, at, id: i.id },
        })),
        { label: 'رخداد جداگانه ثبت کن', answer: { type: 'SEPARATE', at } },
      ]);
    const gateway = rest.targets.some((t) => t.kind === 'GATEWAY');
    const shown = found.labels.filter((l) => !rest.excluded.includes(l));
    const names = shown.map((l) => /«(.+?)»/u.exec(l)?.[1] ?? l);
    const title = ((gateway ? 'اختلال درگاه ' : 'اختلال اتصال ') + names.join('، ')).slice(0, 150);
    const id = this.deps.ids.uuid();
    const linked = this.linkedSentences(c, plan, interpretation, answers, {
      id,
      targets: rest.targets,
      label: names.join('، '),
    });
    const says = linked.map((d) => d.body);
    const message = gateway
      ? this.deps.incidentMessages.GATEWAY_PUBLIC_NOTICE
      : (this.customText(plan, request.text) ??
        this.deps.incidentMessages.DEFAULT_INCIDENT_MESSAGE);
    const fields: IncidentInput = {
      kind: 'INCIDENT',
      severity: 'MAJOR',
      title,
      description: request.note ?? 'گزارش مدیر، در دست بررسی',
      customerMessage: message,
      stopSales: false,
      adminBanner: true,
      targets: rest.targets.map((t) => ({ ...t })),
      scheduledStartAt: null,
      scheduledEndAt: null,
      supportAudience: audience,
    };
    const reach = await this.deps.repository.reach(c.scope, rest.targets, audience.countries);
    plan.operations.push({
      op: 'INCIDENT_CREATE',
      id,
      fields,
      labels: shown,
      instructions: linked,
      similar: similar.map((i) => i.id),
    });
    const text = [message, ...says].join(' ');
    plan.preview.push(
      section({
        title: 'ثبت ' + title,
        understood: request.spans.join('، '),
        included: [...shown, ...audienceLabels(audience)],
        excluded: [...rest.excluded, ...excluded],
        customerText: text,
        lifetime: 'تا ثبت رفع اختلال',
        reviewAt: this.time(c, reviewAt),
        services: reach?.services ?? null,
        conversations: reach?.conversations ?? null,
        sends: 'چیزی ارسال نمی‌شود. فقط مشتری مرتبطی که خودش پیام بدهد این متن را می‌گیرد.',
        sample: audience.networks.length
          ? `مشتری ${audience.networks.map((n) => NETWORK_LABELS[n]).join(' یا ')}: «${text}» — شبکهٔ نامعلوم: «${this.deps.incidentMessages.INCIDENT_QUESTIONS.network}»`
          : `مشتری: «وصل نمی‌شم» — پاسخ: «${text}»`,
        conflicts: [
          ...similar.map((i) => `رخداد مشابه باز است: ${i.title} ${reference(i.id)}`),
          ...(audience.networks.length
            ? ['شبکهٔ مشتری‌ها ثبت نمی‌شود؛ تعداد سرویس‌ها همهٔ شبکه‌ها را نشان می‌دهد.']
            : []),
        ],
      }),
    );
  }

  /** «… به مشتری‌ها بگو X» beside an outage: stored with the incident and gone when it ends. */
  private linkedSentences(
    c: Context,
    plan: Plan,
    interpretation: OpsInterpretation,
    answers: readonly Answer[],
    incident: {
      readonly id: string;
      readonly targets: readonly SupportTarget[];
      readonly label: string;
    },
  ): InstructionDraft[] {
    const drafts: InstructionDraft[] = [];
    for (const [n, other] of interpretation.requests.entries()) {
      if (other.kind !== 'INSTRUCTION' || other.instruction?.kind !== 'SAY') continue;
      const mine = answers.filter((a) => 'at' in a && a.at === n);
      const life = mine.find((a) => a.type === 'LIFETIME');
      const lifetime = life?.type === 'LIFETIME' ? life.lifetime : other.lifetime;
      if (lifetime.kind !== 'INCIDENT') continue;
      const text = this.customText(plan, other.instruction.text);
      if (!text) continue;
      if (!c.may.has(INSTRUCTIONS_MANAGE)) {
        plan.unused.push(...other.spans);
        continue;
      }
      const audience = this.ruleAudience(c, plan, other, n, mine);
      drafts.push({
        id: this.deps.ids.uuid(),
        kind: 'SAY',
        body: text,
        terms: [],
        scope: this.instructionScope(
          audience.include,
          audience.targets.length ? audience.targets : incident.targets,
          other.text,
        ),
        scopeLabel: [incident.label, ...audience.labels].join('، ').slice(0, 300),
        lifetime: 'INCIDENT',
        incidentId: incident.id,
        expiresAt: null,
        replaces: null,
      });
      if (audience.labels.length)
        plan.notes.push(
          `«${text}» فقط برای این مشتری‌ها گفته می‌شود: ${audience.labels.join('، ')}`,
        );
      if (!other.instruction.polished)
        plan.notes.push(`متن «${text}» را بازبینی کنید. برای اصلاح بنویسید «متن: …».`);
    }
    return drafts;
  }

  /**
   * Whom a rule is for. An exclusion becomes the networks, apps or devices that remain; one
   * that no rule can express is a question, so a rule never reaches more people than was said.
   */
  private ruleAudience(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): {
    readonly include: OpsScopeWords;
    readonly targets: readonly SupportTarget[];
    readonly labels: readonly string[];
  } {
    const { include, exclude } = request;
    const about = request.instruction?.kind === 'AVOID' || request.instruction?.kind === 'PREFER';
    let words = leftover(request.excludedNames);
    if (
      words &&
      (exclude.networks.length || exclude.platforms.length) &&
      resolveTargets(words, words, NO_SCOPE, c.catalogue).kind === 'MISSING'
    ) {
      plan.unused.push(`«${words}»`);
      words = '';
    }
    if (
      words ||
      exclude.countries.length ||
      exclude.months.length ||
      (about && exclude.apps.length)
    )
      throw new Ask(
        `استثنای «${[words, ...scopeLabels(exclude)].filter(Boolean).join('، ')}» را نمی‌شود برای این دستور ثبت کرد و بدون آن ثبتش نمی‌کنم. بنویسید دستور دقیقاً برای کدام سرویس، شبکه یا دستگاه باشد.`,
        at,
      );
    const left = (all: readonly string[], now: readonly string[], minus: readonly string[]) =>
      minus.length ? (now.length ? now : all).filter((v) => !minus.includes(v)) : [...now];
    const scope: OpsScopeWords = {
      ...include,
      networks: left(ALL_NETWORKS, include.networks, exclude.networks),
      apps: left(Object.keys(APP_LABELS), include.apps, exclude.apps),
      platforms: left(Object.keys(PLATFORM_LABELS), include.platforms, exclude.platforms),
    };
    if (
      (exclude.networks.length && !scope.networks.length) ||
      (exclude.apps.length && !scope.apps.length) ||
      (exclude.platforms.length && !scope.platforms.length)
    )
      throw new Ask(
        'بعد از این استثناها کسی در دامنه نمی‌ماند. دستور دقیقاً برای چه کسانی است؟',
        at,
      );
    const chosen = mine.find((a) => a.type === 'TARGET');
    const everyone = chosen?.type === 'TARGET' && !chosen.targets.length;
    let named: { targets: readonly SupportTarget[]; labels: readonly string[] } = {
      targets: [],
      labels: [],
    };
    if (!everyone && (request.names || include.months.length)) {
      const found = chosen
        ? null
        : resolveTargets(
            request.names,
            request.names,
            { ...NO_SCOPE, months: include.months },
            c.catalogue,
          );
      if (found && found.kind !== 'FOUND')
        throw new Ask(
          `«${found.typed}» دقیقاً با یک مورد ثبت‌شده یکی نیست. این دستور برای چه کسانی است؟`,
          at,
          [
            {
              label: 'برای همهٔ گفت‌وگوها',
              answer: { type: 'TARGET', at, targets: [], label: 'همهٔ گفت‌وگوها', typed: '' },
            },
            ...(found.kind === 'CHOOSE'
              ? found.options.slice(0, 7).map((o) => ({
                  label: o.label,
                  answer: {
                    type: 'TARGET' as const,
                    at,
                    targets: o.targets,
                    label: o.label,
                    typed: found.typed,
                  },
                }))
              : this.productChoices(c, at, () => true).slice(0, 6)),
          ],
        );
      named = this.targetsOf(
        c,
        request.names,
        request.names,
        { ...NO_SCOPE, months: include.months },
        at,
        mine,
        plan,
      );
    }
    return {
      include: scope,
      targets: named.targets,
      labels: [...named.labels, ...scopeLabels({ ...scope, months: [] })],
    };
  }

  /** Finds the one open incident a sentence refers to, or asks which one. */
  private incidentFor(
    c: Context,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
    rows: readonly IncidentRecord[],
  ): IncidentRecord | null {
    const chosen = mine.find((a) => a.type === 'INCIDENT');
    if (chosen?.type === 'INCIDENT') {
      const row = rows.find((r) => r.id === chosen.id);
      if (!row) throw stale();
      return row;
    }
    const code = request.reference?.code;
    if (code) {
      const hit = rows.filter((r) => r.id.slice(-8) === code);
      if (hit.length !== 1) throw new Ask(`رخداد بازی با شناسهٔ #${code} پیدا نشد.`, at);
      return hit[0]!;
    }
    let candidates = [...rows];
    const words = request.names;
    if (words || request.include.countries.length) {
      const found = resolveTargets(request.spans.join(' '), words, request.include, c.catalogue);
      const keys = new Set(
        found.kind === 'FOUND'
          ? found.targets.map(targetKey)
          : found.kind === 'CHOOSE'
            ? found.options.flatMap((o) => o.targets).map(targetKey)
            : [],
      );
      const named = candidates.filter(
        (r) =>
          r.targets.some((t) => keys.has(targetKey(t as SupportTarget))) ||
          (words !== '' && likeness(words, r.title) >= 0.5) ||
          request.include.countries.some((n) => r.supportAudience?.countries.includes(n)),
      );
      if (named.length) candidates = named;
      // Something real was named and it is not one of these. One open record is not «that one».
      else if (candidates.length && (found.kind !== 'MISSING' || request.include.countries.length))
        throw new Ask(
          'برای چیزی که نوشتید رخدادی در این فهرست نیست. منظورتان کدام است؟',
          at,
          candidates.slice(0, 9).map((r) => ({
            label: `${r.title} ${reference(r.id)} · ${this.time(c, r.startedAt ?? r.createdAt)}`,
            answer: { type: 'INCIDENT', at, id: r.id },
          })),
        );
    }
    const hours = request.reference?.hoursAgo;
    if (hours != null && candidates.length > 1) {
      const near = candidates.filter(
        (r) =>
          Math.abs(
            c.now.getTime() - (r.startedAt ?? r.createdAt).getTime() - hours * 60 * minute,
          ) <=
          40 * minute,
      );
      if (near.length) candidates = near;
    }
    if (candidates.length <= 1) return candidates[0] ?? null;
    // «همون» is the record confirmed most recently in this private session, when it is one
    // of these. Two equally recent records are a question.
    if (request.reference?.same || (!words && !hasScope(request.include))) {
      const recent = c.memory.recent.filter(
        (s) => s.kind === 'INCIDENT' && candidates.some((r) => r.id === s.id),
      );
      if (recent.length === 1) return candidates.find((r) => r.id === recent[0]!.id)!;
    }
    throw new Ask(
      'منظورتان کدام رخداد است؟',
      at,
      candidates.slice(0, 9).map((r) => ({
        label: `${r.title} ${reference(r.id)} · ${this.time(c, r.startedAt ?? r.createdAt)}`,
        answer: { type: 'INCIDENT', at, id: r.id },
      })),
    );
  }

  private async planNarrow(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): Promise<void> {
    const open = c.active.filter((i) => i.status === 'ACTIVE');
    const scoped = request.reference?.code ? request : { ...request, names: '', include: NO_SCOPE };
    const old = this.incidentFor(c, scoped, at, mine, open);
    if (!old) {
      plan.notes.push('رخداد بازی برای ویرایش پیدا نشد. اول اختلال را توضیح دهید.');
      plan.unused.push(...request.spans);
      return;
    }
    await this.edit(c, plan, old.id, request, at, mine, null);
  }

  private async edit(
    c: Context,
    plan: Plan,
    id: string,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
    resolved: { readonly targets: readonly SupportTarget[] } | null,
    sentences: (title: string) => readonly InstructionDraft[] = () => [],
  ): Promise<void> {
    const old = c.active.find((i) => i.id === id && i.status === 'ACTIVE');
    if (!old) throw stale();
    if (await this.operational(c, plan, old, request)) return;
    let targets = resolved?.targets ?? (old.targets as readonly SupportTarget[]);
    const before = old.targets as readonly SupportTarget[];
    if (
      !resolved &&
      (request.names ||
        request.include.months.length ||
        request.include.countries.length ||
        mine.some((a) => a.type === 'TARGET'))
    ) {
      const found = this.targetsOf(
        c,
        request.spans.join(' '),
        request.names,
        request.include,
        at,
        mine,
        plan,
      );
      // A correction narrows inside the incident. Products of a location it names are inside it.
      const own = new Set(before.map(targetKey));
      const inside = found.targets.filter((t) => own.has(targetKey(t)));
      if (inside.length) targets = inside;
      else if (mine.some((a) => a.type === 'TARGET')) targets = found.targets;
      else
        throw new Ask(
          `«${found.labels.slice(0, 3).join('، ')}» بخش مشخصی از «${old.title}» نیست و انتخابش می‌تواند مشتری‌های دیگری را هم وارد کند. محدودهٔ رخداد دقیقاً همین شود؟`,
          at,
          [
            {
              label: 'بله، محدوده را به همین تغییر بده',
              answer: {
                type: 'TARGET',
                at,
                targets: found.targets,
                label: found.labels.slice(0, 3).join('، '),
                typed: '',
              },
            },
          ],
        );
    }
    const kept = this.withoutNamed(c, plan, targets, request, at);
    targets = kept.targets;
    if (!targets.length)
      throw new Ask('بعد از این تغییر موردی باقی نمی‌ماند. کدام بخش هنوز مشکل دارد؟', at);
    const reviewAt = this.reviewTime(c, request);
    const prior = old.supportAudience ?? null;
    const { audience, excluded } = this.audienceOf(c, request, at, mine, prior, reviewAt);
    const text = this.customText(plan, request.text);
    const message =
      text ?? old.customerMessage ?? this.deps.incidentMessages.DEFAULT_INCIDENT_MESSAGE;
    const linked = sentences(old.title);
    const unchanged =
      !linked.length &&
      same(targets.map(targetKey), before.map(targetKey)) &&
      same(audience.networks, prior?.networks ?? []) &&
      same(audience.apps, prior?.apps ?? []) &&
      same(audience.countries, prior?.countries ?? []) &&
      audience.platform === (prior?.platform ?? null) &&
      message === old.customerMessage &&
      (request.note === undefined || request.note === old.description);
    if (unchanged) {
      plan.notes.push('این درخواست چیزی را در رخداد تغییر نمی‌دهد، برای همین پیشنهادی ساخته نشد.');
      plan.unused.push(...request.spans);
      return;
    }
    const names = await this.deps.repository.targetLabels(c.scope, targets);
    const labels = targets.map((t) => names.get(targetKey(t)) ?? t.ref);
    const fields: IncidentInput = {
      kind: old.kind,
      severity: old.severity,
      title: old.title,
      description: request.note ?? old.description,
      customerMessage: message,
      stopSales: false,
      adminBanner: old.adminBanner,
      targets: targets.map((t) => ({ ...t })),
      scheduledStartAt: null,
      scheduledEndAt: old.scheduledEndAt?.toISOString() ?? null,
      supportAudience: audience,
    };
    const reach = await this.deps.repository.reach(c.scope, targets, audience.countries);
    plan.operations.push({
      op: 'INCIDENT_EDIT',
      id,
      version: old.version,
      fields,
      labels,
      instructions: linked,
    });
    plan.preview.push(
      section({
        title: `به‌روزرسانی ${old.title} ${reference(id)}`,
        understood: request.spans.join('، '),
        included: [...labels, ...audienceLabels(audience)],
        excluded: [...kept.excluded, ...excluded],
        customerText: [message, ...linked.map((d) => d.body)].join(' '),
        lifetime: 'تا ثبت رفع اختلال',
        reviewAt: this.time(c, reviewAt),
        services: reach?.services ?? null,
        conversations: reach?.conversations ?? null,
        before: [
          ...[...(await this.deps.repository.targetLabels(c.scope, before)).values()],
          ...(prior ? audienceLabels(prior) : []),
        ].join('، '),
        after: [...labels, ...audienceLabels(audience)].join('، '),
      }),
    );
  }

  /** An incident that stopped sales is closed from its own page, where its effects are shown. */
  private async operational(c: Context, plan: Plan, old: IncidentRecord, request: OpsRequest) {
    if (!old.stopSales && !(await this.deps.incidentRepository.effects(c.scope, old.id)).length)
      return false;
    plan.notes.push(
      `رخداد «${old.title}» روی فروش اثر دارد. آن را از صفحهٔ رخدادها تغییر دهید تا اثرهایش هم بررسی شوند.`,
    );
    plan.unused.push(...request.spans);
    return true;
  }

  private async planResolve(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    interpretation: OpsInterpretation,
    mine: readonly Answer[],
  ): Promise<void> {
    const open = c.active.filter((i) => i.status === 'ACTIVE');
    const old = this.incidentFor(c, request, at, mine, open);
    if (!old) {
      plan.notes.push('رخداد بازی پیدا نشد. شاید قبلاً رفع آن ثبت شده باشد.');
      plan.unused.push(...request.spans);
      return;
    }
    if (await this.operational(c, plan, old, request)) return;
    const scope = request.include;
    const audience = old.supportAudience ?? null;
    const q = fold(request.spans.join(' '));
    const clarify = () =>
      new Ask(
        'این محدوده با رخداد باز یکی نیست یا فقط بخشی از آن حل شده است. بنویسید کدام بخش هنوز مشکل دارد، مثلاً «فقط همراه اول مانده».',
        at,
      );
    if (
      hasScope(request.exclude) ||
      request.excludedNames ||
      scope.apps.length ||
      scope.platforms.length ||
      /بخشی|بعضی|تقریبا|جزیی|جزئی/u.test(q)
    )
      throw clarify();

    // Work out both dimensions before narrowing either. Removing one product on one
    // network must not remove that network for every other product in the incident.
    const solvedNetworks = scope.networks;
    const openNetworks = audience?.networks.length ? audience.networks : ALL_NETWORKS;
    if (solvedNetworks.some((n) => !openNetworks.includes(n))) throw clarify();
    const left = openNetworks.filter((n) => !solvedNetworks.includes(n));
    const partialNetwork = solvedNetworks.length > 0 && left.length > 0;
    let rest = old.targets as readonly SupportTarget[];
    const named = request.names
      .replace(/(?:^| )(?:برطرف|خداروشکر|رخداد|مانده|کردیم|کردم)(?= |$)/gu, ' ')
      .trim();
    if (named || scope.months.length || scope.countries.length) {
      const found = resolveTargets(request.spans.join(' '), named, scope, c.catalogue);
      if (found.kind !== 'FOUND') throw clarify();
      const solved = new Set(found.targets.map(targetKey));
      rest = rest.filter((t) => !solved.has(targetKey(t)));
      if (rest.length === old.targets.length) throw clarify();
      if (scope.countries.length && !same(scope.countries, audience?.countries ?? []))
        throw clarify();
      if (rest.length) {
        if (partialNetwork) throw clarify();
        await this.edit(c, plan, old.id, { ...request, names: '', include: NO_SCOPE }, at, mine, {
          targets: rest,
        });
        return;
      }
    }
    if (partialNetwork) {
      await this.edit(
        c,
        plan,
        old.id,
        { ...request, names: '', include: { ...NO_SCOPE, networks: left }, exclude: NO_SCOPE },
        at,
        mine,
        { targets: old.targets as readonly SupportTarget[] },
      );
      return;
    }
    if (/فقط/u.test(q)) throw clarify();
    const rules = (await this.deps.repository.instructions(c.scope, { activeAt: c.now })).filter(
      (r) => r.incidentId === old.id,
    );
    const wantsNotice = interpretation.requests.some((r) => r.kind === 'NOTIFY_WAITING');
    plan.operations.push({ op: 'INCIDENT_RESOLVE', id: old.id, version: old.version });
    plan.subjects.push(subject('INCIDENT', old.id, old.title, c.now));
    plan.preview.push(
      section({
        title: `ثبت رفع ${old.title} ${reference(old.id)}`,
        understood: request.spans.join('، '),
        included: [old.title, ...(audience ? audienceLabels(audience) : [])],
        customerText: this.deps.incidentMessages.RECOVERY_MESSAGES.error,
        lifetime: rules.length
          ? `این دستورها هم پایان می‌یابند: ${rules.map((r) => `«${r.body}»`).join('، ')}`
          : null,
        sends: wantsNotice
          ? 'با این تأیید هیچ پیامی ارسال نمی‌شود. بعد از ثبت، فهرست گیرنده‌ها و متن برای تأیید جداگانه نمایش داده می‌شود.'
          : 'با این تأیید هیچ پیامی ارسال نمی‌شود.',
      }),
    );
  }

  /** «همون مشکل برگشت»: a resolved record stays as it was, and a new one opens like it. */
  private async planReopen(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): Promise<void> {
    const since = c.now.getTime() - 7 * 24 * 60 * minute;
    const solved = (await this.deps.incidentRepository.assistantHistory(c.scope, true)).filter(
      (i) => i.status === 'RESOLVED' && (i.resolvedAt?.getTime() ?? 0) > since,
    );
    const old = this.incidentFor(c, request, at, mine, solved);
    if (!old) {
      plan.notes.push('در هفت روز گذشته رخداد رفع‌شده‌ای نیست. اختلال را از نو توضیح دهید.');
      plan.unused.push(...request.spans);
      return;
    }
    const targets = old.targets as readonly SupportTarget[];
    const names = await this.deps.repository.targetLabels(c.scope, targets);
    if (!targets.every((t) => names.has(targetKey(t)))) {
      plan.notes.push('بعضی از موارد آن رخداد دیگر وجود ندارند. اختلال را از نو توضیح دهید.');
      plan.unused.push(...request.spans);
      return;
    }
    const overlapping = await this.deps.repository.overlapping(c.scope, targets);
    const similar = c.active.filter((i) => overlapping.includes(i.id));
    const reviewAt = this.reviewTime(c, request);
    const audience: AssistantAudience = {
      ...(old.supportAudience ?? { countries: [], networks: [], apps: [], platform: null }),
      confirmedAt: c.now.toISOString(),
      reviewAt: reviewAt.toISOString(),
    };
    const id = this.deps.ids.uuid();
    const labels = targets.map((t) => names.get(targetKey(t))!);
    const message = old.customerMessage ?? this.deps.incidentMessages.DEFAULT_INCIDENT_MESSAGE;
    plan.operations.push({
      op: 'INCIDENT_CREATE',
      id,
      fields: {
        kind: 'INCIDENT',
        severity: old.severity,
        title: old.title,
        description: `برگشت رخداد ${reference(old.id)}`,
        customerMessage: message,
        stopSales: false,
        adminBanner: true,
        targets: targets.map((t) => ({ ...t })),
        scheduledStartAt: null,
        scheduledEndAt: null,
        supportAudience: audience,
      },
      labels,
      instructions: [],
      similar: similar.map((i) => i.id),
    });
    const reach = await this.deps.repository.reach(c.scope, targets, audience.countries);
    plan.preview.push(
      section({
        title: `بازشدن دوبارهٔ ${old.title} ${reference(old.id)}`,
        understood: request.spans.join('، '),
        included: [...labels, ...audienceLabels(audience)],
        customerText: message,
        lifetime: 'تا ثبت رفع اختلال',
        reviewAt: this.time(c, reviewAt),
        services: reach?.services ?? null,
        conversations: reach?.conversations ?? null,
        conflicts: [
          'یک رخداد تازه با همین محدوده ثبت می‌شود و سابقهٔ قبلی دست نمی‌خورد. دستورهای پایان‌یافته برنمی‌گردند.',
          ...similar.map((i) => `رخداد مشابه باز است: ${i.title} ${reference(i.id)}`),
        ],
      }),
    );
  }

  private async planReview(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): Promise<void> {
    const old = this.incidentFor(
      c,
      request,
      at,
      mine,
      c.active.filter((i) => i.status === 'ACTIVE'),
    );
    if (!old) {
      plan.notes.push('رخداد بازی پیدا نشد.');
      plan.unused.push(...request.spans);
      return;
    }
    const snooze = request.kind === 'INCIDENT_SNOOZE';
    const minutes = snooze
      ? ([30, 60, 180].find((m) => m >= (request.minutes ?? 60)) ?? 180)
      : Math.max(30, Math.min(24 * 60, request.minutes ?? 60));
    plan.operations.push({
      op: 'INCIDENT_REVIEW',
      id: old.id,
      version: old.version,
      action: snooze ? 'SNOOZE' : 'STILL_ACTIVE',
      minutes,
      at: c.now.toISOString(),
    });
    const next = new Date(c.now.getTime() + minutes * minute);
    plan.preview.push(
      section({
        title: `${snooze ? 'یادآوری دیرتر' : 'تأیید ادامهٔ اختلال'} ${old.title} ${reference(old.id)}`,
        understood: request.spans.join('، '),
        included: [old.title],
        customerText: snooze ? null : old.customerMessage,
        reviewAt: this.time(c, next),
        lifetime: snooze ? 'فقط یادآوری بعدی جابه‌جا می‌شود؛ وضعیت اختلال تأیید نمی‌شود.' : null,
      }),
    );
  }

  private async resolvedIncident(
    c: Context,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): Promise<IncidentRecord | null> {
    return this.incidentFor(c, request, at, mine, await this.recentlyResolved(c));
  }

  private async recentlyResolved(c: Context): Promise<readonly IncidentRecord[]> {
    const since = c.now.getTime() - 24 * 60 * minute;
    return (await this.deps.incidentRepository.assistantHistory(c.scope, true)).filter(
      (i) => i.status === 'RESOLVED' && (i.resolvedAt?.getTime() ?? 0) > since,
    );
  }

  // --- instructions ------------------------------------------------------------------------------

  private instructionScope(
    include: OpsScopeWords,
    targets: readonly SupportTarget[],
    topics: string | undefined,
  ): SupportInstructionScope {
    return {
      ...EMPTY_INSTRUCTION_SCOPE,
      targets: [...targets],
      networks: [...include.networks],
      platforms: [...include.platforms],
      apps: [...include.apps],
      countries: [...include.countries],
      topics: (topics ?? '')
        .split(',')
        .filter((t) => (SUPPORT_AI_TOPICS as readonly string[]).includes(t)),
    };
  }

  private async planInstruction(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    interpretation: OpsInterpretation,
    mine: readonly Answer[],
    answers: readonly Answer[],
  ): Promise<void> {
    const rule = request.instruction!;
    const answered = mine.find((a) => a.type === 'LIFETIME');
    const lifetime = answered?.type === 'LIFETIME' ? answered.lifetime : request.lifetime;
    const reported = interpretation.requests.some((r) => r.kind === 'INCIDENT_REPORT');
    // Already shown and stored with the incident in this same proposal.
    if (rule.kind === 'SAY' && reported && lifetime.kind === 'INCIDENT') return;
    if (!rule.text) {
      plan.unused.push(...request.spans);
      return;
    }
    const open = c.active.filter((i) => i.status === 'ACTIVE');
    const linkedId = answered?.type === 'LIFETIME' ? answered.incidentId : undefined;
    const incident = linkedId
      ? open.find((i) => i.id === linkedId)
      : lifetime.kind === 'INCIDENT'
        ? this.incidentFor(c, request, at, mine, open)
        : null;
    if (linkedId && !incident) throw stale();
    if (lifetime.kind === 'UNCLEAR' || (lifetime.kind === 'INCIDENT' && !incident)) {
      const until = (label: string, days: number, hour: number) => ({
        label,
        answer: {
          type: 'LIFETIME' as const,
          at,
          lifetime: {
            kind: 'UNTIL' as const,
            at: new Date(
              startOfDay(c.now, c.store.zone, days).getTime() + hour * 60 * minute,
            ).toISOString(),
          },
        },
      });
      throw new Ask(
        `«${rule.text}» تا کی اجرا شود؟`,
        at,
        [
          ...open.slice(0, 4).map((i) => ({
            label: `تا رفع ${i.title}`,
            answer: {
              type: 'LIFETIME' as const,
              at,
              lifetime: { kind: 'INCIDENT' as const },
              incidentId: i.id,
            },
          })),
          until('تا آخر امشب', 1, 0),
          until('تا یک هفته', 7, 0),
          ...(c.may.has(INSTRUCTIONS_PERMANENT)
            ? [
                {
                  label: 'همیشه، تا وقتی لغو کنم',
                  answer: {
                    type: 'LIFETIME' as const,
                    at,
                    lifetime: { kind: 'PERMANENT' as const },
                  },
                },
              ]
            : []),
        ],
        'LIFETIME',
      );
    }
    if (lifetime.kind === 'PERMANENT' && !c.may.has(INSTRUCTIONS_PERMANENT)) {
      plan.notes.push(
        'این دستور پایانی ندارد و تأیید قانون دائمی دسترسی جداگانه می‌خواهد. برایش زمان پایان بنویسید یا از مدیر دارای دسترسی بخواهید ثبتش کند.',
      );
      plan.unused.push(...request.spans);
      return;
    }
    if (rule.kind === 'SAY' || rule.kind === 'ASK_FIRST') {
      if (unsafeIncidentText(rule.text) || detectSensitive(rule.text).length) {
        plan.notes.push(
          `متن «${rule.text}» برای مشتری امن نیست؛ خبر رفع، زمان رفع، پرداخت، لینک و اطلاعات خصوصی پذیرفته نمی‌شود.`,
        );
        plan.unused.push(...request.spans);
        return;
      }
    }
    if ((rule.kind === 'AVOID' || rule.kind === 'PREFER') && !rule.terms.length)
      throw new Ask('این قانون دربارهٔ کدام برنامه است؟ نامش را بنویسید، مثلاً «هیدیفای».', at);
    const audience = this.ruleAudience(c, plan, request, at, mine);
    const scope = this.instructionScope(audience.include, audience.targets, request.text);
    const scopeLabel =
      [...audience.labels, ...scope.topics.map((t) => TOPIC_LABELS[t] ?? t)].join('، ') ||
      (incident ? incident.title : 'همهٔ گفت‌وگوها');
    const existing = (await this.deps.repository.instructions(c.scope, { activeAt: c.now })).filter(
      (r) => r.incidentId === null || r.incidentId === incident?.id,
    );
    const equal = existing.find(
      (r) =>
        r.kind === rule.kind &&
        hashRequest(r.scope) === hashRequest(scope) &&
        (rule.kind === 'AVOID' || rule.kind === 'PREFER'
          ? r.terms.some((t) => rule.terms.includes(t))
          : true),
    );
    const opposite = rule.kind === 'AVOID' ? 'PREFER' : rule.kind === 'PREFER' ? 'AVOID' : null;
    const against = opposite
      ? existing.find(
          (r) =>
            r.kind === opposite &&
            r.terms.some((t) => rule.terms.includes(t)) &&
            mayMeet(r.scope, scope),
        )
      : undefined;
    const decided = mine.find((a) => a.type === 'REPLACE');
    if (against && !decided)
      throw new Ask(
        `این درخواست با قانون فعال «${against.body}» (${against.scopeLabel}) در تضاد است. تا انتخاب شما همان قانون برقرار می‌ماند.`,
        at,
        [
          { label: 'قانون قبلی را جایگزین کن', answer: { type: 'REPLACE', at, id: against.id } },
          {
            label: 'قانون قبلی بماند، این یکی ثبت نشود',
            answer: { type: 'REPLACE', at, id: null },
          },
        ],
      );
    if (decided?.type === 'REPLACE' && decided.id === null) {
      plan.notes.push('قانون قبلی بدون تغییر ماند.');
      return;
    }
    const replaced =
      decided?.type === 'REPLACE' ? existing.find((r) => r.id === decided.id) : equal;
    if (decided?.type === 'REPLACE' && !replaced) throw stale();
    if (replaced?.lifetime === 'PERMANENT' && lifetime.kind !== 'PERMANENT') {
      plan.notes.push(
        'این دستور موقت با یک قانون دائمی تداخل دارد. قانون دائمی حفظ شد. دامنهٔ جداگانه‌ای مشخص کنید.',
      );
      plan.unused.push(...request.spans);
      return;
    }
    if (replaced && replaced.body === rule.text && replaced.lifetime === lifetime.kind) {
      plan.notes.push(`همین دستور از قبل فعال است: «${replaced.body}».`);
      return;
    }
    const draft: InstructionDraft = {
      id: this.deps.ids.uuid(),
      kind: rule.kind,
      body: rule.text.slice(0, 400),
      terms: rule.terms,
      scope,
      scopeLabel: scopeLabel.slice(0, 300),
      lifetime: lifetime.kind,
      incidentId: lifetime.kind === 'INCIDENT' ? incident!.id : null,
      expiresAt: lifetime.kind === 'UNTIL' ? lifetime.at : null,
      replaces: replaced ? { id: replaced.id, version: replaced.version } : null,
    };
    plan.operations.push({ op: 'INSTRUCTION_CREATE', draft });
    const hard = SUPPORT_HARD_INSTRUCTION_KINDS.includes(rule.kind);
    plan.preview.push(
      section({
        title: INSTRUCTION_TITLES[rule.kind] + (lifetime.kind === 'PERMANENT' ? ' دائمی' : ' موقت'),
        understood: request.spans.join('، '),
        included: [scopeLabel],
        customerText: rule.kind === 'SAY' || rule.kind === 'ASK_FIRST' ? rule.text : null,
        lifetime: this.lifetimeText(c, draft, incident?.title ?? null),
        sends: 'چیزی ارسال نمی‌شود. از پاسخ بعدی مرتبط اعمال می‌شود.',
        sample: sampleOf(rule.kind, rule.text, rule.terms),
        conflicts: [
          ...(replaced ? [`جایگزین می‌شود: «${replaced.body}» (${replaced.scopeLabel})`] : []),
          ...(hard ? [] : ['این یک ترجیح است، نه قانون قطعی.']),
        ],
        before: replaced?.body ?? null,
        after: replaced ? rule.text : null,
      }),
    );
    void answers;
  }

  private lifetimeText(
    c: Context,
    d: Pick<InstructionDraft, 'lifetime' | 'expiresAt'>,
    title: string | null,
  ) {
    return d.lifetime === 'PERMANENT'
      ? 'دائمی، تا وقتی کسی لغوش کند'
      : d.lifetime === 'INCIDENT'
        ? `تا رفع ${title ?? 'اختلال'}`
        : 'تا ' + this.time(c, new Date(d.expiresAt!));
  }

  private async planWithdraw(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
  ): Promise<void> {
    const rows = await this.deps.repository.instructions(c.scope, { activeAt: c.now });
    const chosen = mine.find((a) => a.type === 'ARTICLE');
    const words = request.names
      .replace(/(?:^| )(?:دستور|قانون|قاعده|لغو|بردار|حذف|لازم|تموم|متن)(?= |$)/gu, ' ')
      .trim();
    let found: readonly InstructionRecord[] =
      chosen?.type === 'ARTICLE'
        ? rows.filter((r) => r.id === chosen.id)
        : rows.filter((r) => request.reference?.code === r.id.slice(-8));
    if (!found.length && !chosen)
      found = words
        ? rows.filter((r) => likeness(words, `${r.body} ${r.scopeLabel}`) >= 0.5)
        : request.reference?.same
          ? rows
              .filter((r) => c.memory.recent.some((s) => s.kind === 'INSTRUCTION' && s.id === r.id))
              .slice(0, 1)
          : rows;
    if (!found.length) {
      plan.notes.push(
        rows.length ? 'دستور فعالی با این توضیح پیدا نشد.' : 'دستور فعالی وجود ندارد.',
      );
      plan.unused.push(...request.spans);
      return;
    }
    if (found.length > 1)
      throw new Ask(
        'کدام دستور لغو شود؟',
        at,
        found.slice(0, 9).map((r) => ({
          label: `${INSTRUCTION_TITLES[r.kind]}: ${r.body}`.slice(0, 90),
          answer: { type: 'ARTICLE', at, id: r.id },
        })),
      );
    const rule = found[0]!;
    if (rule.lifetime === 'PERMANENT' && !c.may.has(INSTRUCTIONS_PERMANENT)) {
      plan.notes.push('لغو قانون دائمی دسترسی جداگانه می‌خواهد.');
      plan.unused.push(...request.spans);
      return;
    }
    plan.operations.push({ op: 'INSTRUCTION_WITHDRAW', id: rule.id, version: rule.version });
    plan.preview.push(
      section({
        title: 'لغو ' + INSTRUCTION_TITLES[rule.kind],
        understood: request.spans.join('، '),
        included: [rule.scopeLabel],
        before: rule.body,
        after: 'دیگر اعمال نمی‌شود',
      }),
    );
  }

  private planAlias(c: Context, plan: Plan, name: string, targets: readonly SupportTarget[]): void {
    const clean = name.trim().slice(0, 60);
    if (compact(clean).length < 2) return;
    const labels = targets.map(
      (t) => c.catalogue.find((e) => e.kind === t.kind && e.id === t.ref)?.label ?? t.ref,
    );
    plan.operations.push({ op: 'ALIAS_SAVE', name: clean, targets });
    plan.preview.push(
      section({
        title: `به خاطر سپردن نام «${clean}»`,
        understood: `از این به بعد «${clean}» یعنی همین موارد. بعداً می‌توانید حذفش کنید.`,
        included: labels,
      }),
    );
  }

  // --- knowledge -------------------------------------------------------------------------------------

  private async planKnowledge(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
    needs: (permission: string, what: string) => boolean,
  ): Promise<void> {
    if (request.kind === 'KNOWLEDGE_TEACH') {
      const publish = c.may.has(KNOWLEDGE_REVIEW);
      if (!publish && !needs(KNOWLEDGE_PROPOSE, 'پیشنهاد آموزش')) return;
      if (!request.text) throw new Ask('متن آموزش را این‌طور بفرستید: «یاد بگیر: …»', at);
      const content = this.content(plan, request.text, null);
      if (!content) return;
      plan.operations.push({ op: 'KNOWLEDGE_CREATE', ...content, publish });
      plan.preview.push(
        section({
          title: publish ? 'انتشار آموزش جدید' : 'پیشنهاد آموزش برای بازبینی',
          understood: content.title,
          after: content.body,
          sample: `پاسخ‌های مرتبط می‌توانند از این متن استفاده کنند${publish ? '' : '، بعد از تأیید مدیر'}.`,
        }),
      );
      return;
    }
    if (!needs(KNOWLEDGE_REVIEW, 'تغییر دانش')) return;
    const list = await this.deps.knowledge.listArticles(c.scope, c.actor, {});
    const live = list.filter((a) =>
      request.kind === 'KNOWLEDGE_RESTORE'
        ? a.revision > 0
        : request.kind === 'KNOWLEDGE_REPLACE'
          ? a.state === 'APPROVED'
          : a.state !== 'RETIRED',
    );
    const chosen = mine.find((a) => a.type === 'ARTICLE');
    const words = request.names
      .replace(
        /(?:^| )(?:اموزش\S*|مقاله|راهنما\S*|متن|نسخه|دادم|عوض|جایگزین|اصلاح|تغییر|کنار|بذار|حذف|برگردون|برگردان|قبل|استفاده|نکن|یاد)(?= |$)/gu,
        ' ',
      )
      .trim();
    let found = chosen?.type === 'ARTICLE' ? live.filter((a) => a.id === chosen.id) : [];
    if (!found.length && words) found = live.filter((a) => likeness(words, a.title) >= 0.5);
    if (!found.length && request.day) {
      const from = startOfDay(c.now, c.store.zone, request.day === 'YESTERDAY' ? -1 : 0);
      const to = startOfDay(c.now, c.store.zone, request.day === 'YESTERDAY' ? 0 : 1);
      const dated = live.filter((a) => a.updatedAt >= from && a.updatedAt < to);
      // «اون آموزشی که … دادم» is this administrator's own, when the session remembers it.
      const own = dated.filter((a) =>
        c.memory.recent.some((s) => s.kind === 'KNOWLEDGE' && s.id === a.id),
      );
      found = own.length ? own : dated;
    }
    if (!found.length && !words && !request.day) {
      const recent = c.memory.recent.filter((s) => s.kind === 'KNOWLEDGE');
      found = live.filter((a) => recent.some((s) => s.id === a.id)).slice(0, 1);
    }
    if (!found.length) {
      plan.notes.push('آموزشی با این نشانی پیدا نشد. بخشی از عنوانش را بنویسید.');
      plan.unused.push(...request.spans);
      return;
    }
    if (found.length > 1)
      throw new Ask(
        'کدام آموزش مدنظر است؟',
        at,
        found.slice(0, 9).map((a) => ({
          label: `${a.title} · نسخهٔ ${String(a.revision)}`,
          answer: { type: 'ARTICLE', at, id: a.id },
        })),
      );
    const article = found[0]!;
    if (request.kind === 'KNOWLEDGE_RETIRE') {
      plan.operations.push({ op: 'KNOWLEDGE_RETIRE', id: article.id, version: article.version });
      plan.preview.push(
        section({
          title: `کنار گذاشتن آموزش «${article.title}»`,
          understood: request.spans.join('، '),
          before: article.body,
          after: 'در پاسخ‌ها استفاده نمی‌شود. تاریخچه باقی می‌ماند.',
        }),
      );
      return;
    }
    let body = request.text;
    if (request.kind === 'KNOWLEDGE_RESTORE' && article.state === 'RETIRED') {
      // A retired article stays retired with its history. Its text returns as a reviewed one.
      plan.operations.push({
        op: 'KNOWLEDGE_CREATE',
        title: article.title,
        body: article.body,
        category: article.category,
        tags: article.tags,
        publish: true,
      });
      plan.preview.push(
        section({
          title: `بازگرداندن آموزش «${article.title}»`,
          understood: request.spans.join('، '),
          before: 'کنار گذاشته شده',
          after: article.body,
        }),
      );
      return;
    }
    if (request.kind === 'KNOWLEDGE_RESTORE') {
      const revisions = await this.deps.knowledge.revisions(c.scope, c.actor, article.id);
      const earlier = [...revisions]
        .sort((a, b) => b.revision - a.revision)
        .find((r) => r.revision < article.revision);
      if (!earlier) {
        plan.notes.push('نسخهٔ قدیمی‌تری برای این آموزش ثبت نشده است.');
        plan.unused.push(...request.spans);
        return;
      }
      body = earlier.body;
    }
    if (!body)
      throw new Ask(
        `متن جدید «${article.title}» را این‌طور بفرستید: «اون آموزش رو عوض کن. متن: …»`,
        at,
      );
    const content = this.content(plan, body, article);
    if (!content) return;
    if (content.body === article.body && article.state !== 'RETIRED') {
      plan.notes.push('متن جدید با نسخهٔ فعلی یکی است. چیزی تغییر نمی‌کند.');
      return;
    }
    plan.operations.push({
      op: 'KNOWLEDGE_EDIT',
      id: article.id,
      version: article.version,
      ...content,
    });
    plan.preview.push(
      section({
        title:
          request.kind === 'KNOWLEDGE_RESTORE'
            ? `بازگرداندن نسخهٔ قبلی «${article.title}» به‌عنوان نسخهٔ جدید`
            : `جایگزینی متن «${article.title}»`,
        understood: request.spans.join('، '),
        before: article.body,
        after: content.body,
        sample: 'از پاسخ بعدی متن جدید استفاده می‌شود. نسخهٔ قبلی در تاریخچه می‌ماند.',
      }),
    );
  }

  private content(
    plan: Plan,
    raw: string,
    old: {
      readonly title: string;
      readonly category: string;
      readonly tags: readonly string[];
    } | null,
  ) {
    const titled = /^\s*عنوان\s*[:：]\s*(.+?)(?:\n|،|\.)\s*([\s\S]+)$/u.exec(raw);
    const body = (titled?.[2] ?? raw).trim();
    const q = fold(raw);
    const category =
      old?.category ??
      (/برنامه|نصب|اپ |هیدیفای|v2ray/u.test(q)
        ? 'APPS'
        : /پرداخت|واریز|درگاه/u.test(q)
          ? 'PAYMENTS'
          : /پلن|محصول|خرید/u.test(q)
            ? 'PLANS'
            : 'CONNECTION');
    const content = {
      title: (titled?.[1] ?? old?.title ?? body.split(/[.\n؟!]/u)[0]!).trim().slice(0, 90),
      body,
      category,
      tags: [...(old?.tags ?? [])],
    };
    const valid = supportKnowledgeContentSchema.safeParse(content);
    if (!valid.success || detectSensitive(body).length) {
      plan.notes.push('متن آموزش کوتاه، خیلی بلند یا شامل اطلاعات خصوصی است و پیشنهادی ساخته نشد.');
      return null;
    }
    return content;
  }

  // --- questions ---------------------------------------------------------------------------------------

  private async answerQuery(
    c: Context,
    plan: Plan,
    request: OpsRequest,
    at: number,
    mine: readonly Answer[],
    alone: boolean,
  ): Promise<void> {
    if (request.kind === 'QUERY_INSTRUCTIONS') {
      if (!c.may.has(INSTRUCTIONS_VIEW)) {
        plan.notes.push('برای دیدن دستورهای پشتیبانی دسترسی ندارید.');
        return;
      }
      const rows = await this.deps.repository.instructions(c.scope, { activeAt: c.now, limit: 30 });
      plan.subjects.push(
        ...rows.slice(0, 3).map((r) => subject('INSTRUCTION', r.id, r.body, c.now)),
      );
      plan.notes.push(
        rows.length
          ? 'دستورهای فعال:\n' + rows.map((r) => `• ${this.ruleLine(c, r)}`).join('\n')
          : 'الان هیچ دستور فعالی وجود ندارد.',
      );
      return;
    }
    if (request.kind === 'QUERY_TOPICS') {
      const yesterday = request.day === 'YESTERDAY';
      const from = startOfDay(c.now, c.store.zone, yesterday ? -1 : 0);
      const to = yesterday ? startOfDay(c.now, c.store.zone) : c.now;
      const { topics, conversations } = await this.deps.repository.topics(c.scope, from, to);
      const sample = topics.reduce((n, t) => n + t.count, 0);
      plan.notes.push(
        topics.length
          ? [
              `موضوع گفت‌وگوها ${yesterday ? 'دیروز' : 'از ابتدای امروز'}:`,
              ...topics
                .slice(0, 6)
                .map((t) => `• ${TOPIC_LABELS[t.topic] ?? t.topic}: ${String(t.count)} گفت‌وگو`),
              `${String(sample)} موضوع از ${String(conversations)} گفت‌وگوی مشتری دسته‌بندی شده است. بقیه را دستیار ندیده یا دسته‌بندی نکرده است.`,
            ].join('\n')
          : `${yesterday ? 'دیروز' : 'امروز'} ${String(conversations)} گفت‌وگوی مشتری بوده، ولی موضوع هیچ‌کدام دسته‌بندی نشده است.`,
      );
      return;
    }
    if (request.kind === 'QUERY_WAITING') {
      const open = c.active.filter((i) => i.status === 'ACTIVE');
      const solved = await this.recentlyResolved(c);
      // What is open answers a bare question. Something named or chosen may be resolved already.
      const precise =
        mine.length > 0 ||
        request.names !== '' ||
        request.include.countries.length > 0 ||
        request.reference?.code;
      const incident = this.incidentFor(
        c,
        request,
        at,
        mine,
        precise || !open.length ? [...open, ...solved] : open,
      );
      if (!incident) {
        plan.notes.push('رخداد باز یا تازه رفع‌شده‌ای وجود ندارد.');
        return;
      }
      const counts = await this.deps.followups.waiting(c.scope, [incident.id], true);
      const detail = counts.detail?.get(incident.id);
      plan.subjects.push(subject('INCIDENT', incident.id, incident.title, c.now));
      plan.notes.push(
        [
          `برای «${incident.title}» ${String(counts.get(incident.id) ?? 0)} نفر پیام اختلال را گرفته‌اند یا مستقیم به آن وصل شده‌اند و هنوز نگفته‌اند مشکلشان حل شده است.`,
          ...(detail
            ? [
                detail.pending ? `ارسال پیام ${String(detail.pending)} نفر هنوز قطعی نیست.` : '',
                detail.human ? `${String(detail.human)} نفر در صف یا در اختیار پشتیبان هستند.` : '',
                detail.recovered
                  ? `${String(detail.recovered)} نفر گفته‌اند مشکلشان حل شده است.`
                  : '',
              ]
            : []),
          'سکوت مشتری به معنی رفع مشکل حساب نمی‌شود.',
        ]
          .filter(Boolean)
          .join('\n'),
      );
      return;
    }
    const q = fold(request.spans.join(' '));
    const history = /تاریخچه|گذشته|قبلی|رفع شده/u.test(q);
    const rows = history
      ? await this.deps.incidentRepository.assistantHistory(c.scope, true)
      : c.active;
    const limit = c.actor.surface === 'TELEGRAM' ? 7 : 20;
    plan.subjects.push(...rows.slice(0, 1).map((r) => subject('INCIDENT', r.id, r.title, c.now)));
    plan.notes.push(
      rows.length
        ? rows
            .slice(0, limit)
            .map((r) => {
              const due = this.deadline(r);
              return [
                `• ${r.title} ${reference(r.id)}`,
                STATUS[r.status],
                'شروع ' + this.time(c, r.startedAt ?? r.scheduledStartAt ?? r.createdAt),
                r.resolvedAt ? 'پایان ' + this.time(c, r.resolvedAt) : '',
                r.status === 'ACTIVE' && due
                  ? (due <= c.now ? 'نیاز به تأیید تازه از ' : 'بازبینی ') + this.time(c, due)
                  : '',
              ]
                .filter(Boolean)
                .join(' · ');
            })
            .join('\n') + (rows.length > limit ? '\nبقیه در صفحهٔ رخدادهاست.' : '')
        : 'مورد بازی وجود ندارد.',
    );
    const late = c.active.find(
      (r) => r.status === 'ACTIVE' && (this.deadline(r)?.getTime() ?? Infinity) <= c.now.getTime(),
    );
    // Beside another request the list alone is shown: a question here would discard that plan.
    if (late && !history && !plan.operations.length && alone && c.may.has(INCIDENTS_MANAGE)) {
      const say = (label: string, text: string) => ({
        label,
        answer: { type: 'SENTENCE' as const, text: `${text} ${reference(late.id)}` },
      });
      throw new Ask(`موعد بازبینی «${late.title}» گذشته است. الان چه وضعی دارد؟`, at, [
        say('هنوز برقرار است', 'هنوز برقرار است'),
        say('حل شد', 'حل شد'),
        say('ویرایش اطلاعات', 'ویرایش رخداد'),
        say('۳۰ دقیقه دیگر بررسی می‌کنم', '30 دقیقه دیگه یادآوری کن'),
        say('یک ساعت دیگر بررسی می‌کنم', '1 ساعت دیگه یادآوری کن'),
        say('سه ساعت دیگر بررسی می‌کنم', '3 ساعت دیگه یادآوری کن'),
      ]);
    }
  }

  private ruleLine(c: Context, r: InstructionRecord): string {
    return `${INSTRUCTION_TITLES[r.kind]}: «${r.body}» · ${r.scopeLabel} · ${this.lifetimeText(
      c,
      { lifetime: r.lifetime, expiresAt: r.expiresAt?.toISOString() ?? null },
      r.incidentTitle,
    )}`;
  }

  private async help(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    memory: Memory,
    said: string,
  ): Promise<OpsReply> {
    const text = [
      'ساده بنویسید، مثلاً:',
      '«مولتی لوکیشن فقط روی همراه اول مشکل داره، به مشتری‌ها بگو تنظیمات رو تغییر ندن»',
      '«همون مشکل حل شد، به اونایی که منتظر بودن خبر بده»',
      '«چه دستورهایی هنوز فعاله؟»',
      'هر تغییری اول پیش‌نمایش داده می‌شود و بدون تأیید شما ثبت نمی‌شود.',
      ...(actor.surface === 'TELEGRAM'
        ? [
            'تا وقتی این گفت‌وگو فعال است پیام عادی بفرستید. برای خروج «پایان» بنویسید. دستور /assistant هم کار می‌کند.',
          ]
        : []),
    ].join('\n');
    await this.remember(scope, actor, memory, said || 'راهنما', text, true);
    return { store: store.name, text };
  }

  // --- confirmation ---------------------------------------------------------------------------------------

  private async cancel(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    token: string,
  ): Promise<OpsReply> {
    const key = this.keyOf(actor);
    const row = await this.deps.repository.proposal(scope, token);
    if (!row || row.adminId !== key.adminId || row.channel !== key.channel) throw stale();
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      ASSIST,
      { action: 'support_ops.cancel', entityType: 'SupportProposal', entityId: token },
      async (tx) => {
        const now = this.deps.clock.now();
        const done = await this.deps.repository.settleProposal(
          scope,
          token,
          { from: ['PENDING'], to: 'CANCELLED', now },
          tx,
        );
        if (!done) throw stale();
        const session = await this.deps.repository.session(scope, key, tx);
        const memory = { ...EMPTY_MEMORY, ...((session?.subjects as Memory | null) ?? {}) };
        await this.writeMemory(
          scope,
          actor,
          { ...memory, choice: null, draft: null },
          'انصراف',
          'لغو شد.',
          true,
          now,
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_ops.cancel',
            entityType: 'SupportProposal',
            entityId: token,
            before: null,
            after: null,
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
    return { store: store.name, text: 'لغو شد. چیزی ثبت نشده است.' };
  }

  private async confirm(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    token: string,
    typedCount?: number,
  ): Promise<OpsReply> {
    const key = this.keyOf(actor);
    const row = await this.deps.repository.proposal(scope, token);
    if (!row || row.adminId !== key.adminId || row.channel !== key.channel) throw stale();
    const now = this.deps.clock.now();
    if (row.payloadHash !== hashRequest(row.operations)) throw stale();
    // A replay after success repeats the first answer and changes nothing.
    if (row.state === 'CONFIRMED')
      return { store: store.name, text: String(row.result ?? 'ثبت شده است.') };
    // APPLYING survives a process that died half-way: every operation below is idempotent on
    // this token, so the same person may finish it, and nobody else can.
    if (row.state !== 'PENDING' && row.state !== 'APPLYING') throw stale();
    if (row.state === 'PENDING' && row.expiresAt <= now) throw stale();
    const payload = row.operations as ProposalPayload & { aliasOffer?: Plan['aliasOffer'] };
    const counted = payload.operations.find((op) => op.op === 'FOLLOWUP_SEND');
    if (counted?.op === 'FOLLOWUP_SEND' && counted.count !== null) {
      if (typedCount !== counted.count)
        return {
          store: store.name,
          text: 'چیزی ارسال نشد. تعداد دقیق گیرندگان را وارد کنید. در گفت‌وگو بنویسید «تأیید» و بعد تعداد را با فاصله وارد کنید.',
          preview: [...payload.preview],
          proposal: { token, expiresAt: row.expiresAt.toISOString(), needsCount: counted.count },
        };
    } else if (typedCount !== undefined) throw stale();
    // Two taps are one confirmation. Only a process that died may be continued, and not for long.
    const resumed = row.state === 'APPLYING';
    if (resumed) {
      const since = now.getTime() - (row.decidedAt?.getTime() ?? 0);
      if (since < APPLY_LEASE_MS) return { store: store.name, text: 'همین تأیید در حال ثبت است.' };
      if (since > APPLY_RESUME_MS) throw stale();
      const mine = await this.deps.uow.run(scope, async (tx) => {
        await this.allowed(scope, actor, tx);
        return this.deps.repository.resumeProposal(scope, token, row.decidedAt!, now, tx);
      });
      if (!mine) return { store: store.name, text: 'همین تأیید در حال ثبت است.' };
    }
    if (row.state === 'PENDING') {
      const claimed = await this.deps.uow.run(scope, async (tx) => {
        await this.allowed(scope, actor, tx);
        return this.deps.repository.settleProposal(
          scope,
          token,
          { from: ['PENDING'], to: 'APPLYING', now },
          tx,
        );
      });
      if (!claimed) throw stale();
    }
    const done: string[] = [];
    const subjects: SessionSubject[] = [];
    let resolvedId: string | null = null;
    for (const [n, operation] of payload.operations.entries()) {
      try {
        const applied = await this.apply(
          scope,
          actor,
          operation,
          `support-ops:${token}:${String(n)}`,
          resumed,
          typedCount,
        );
        done.push(applied.text);
        if (applied.subject) subjects.push(applied.subject);
        if (operation.op === 'INCIDENT_RESOLVE') resolvedId = operation.id;
        if (operation.op === 'FOLLOWUP_SEND' && applied.again) {
          await this.finish(scope, actor, token, applied.text, subjects, now);
          return this.followupConfirm(scope, actor, store, applied.again, applied.text);
        }
      } catch (error) {
        // Nothing claimed here is hidden: what was stored is named, and what was not is named.
        const rest = payload.operations.length - n;
        await this.finish(
          scope,
          actor,
          token,
          done.length ? [...done, `${String(rest)} مورد ثبت نشد.`].join('\n') : null,
          subjects,
          now,
        );
        if (!done.length)
          throw isNexaError(error) && error.kind === 'PERMISSION_DENIED' ? error : asStale(error);
        return {
          store: store.name,
          text: [
            ...done,
            `${String(rest)} مورد ثبت نشد، چون در این فاصله چیزی تغییر کرده است. دوباره درخواست بدهید.`,
          ].join('\n'),
        };
      }
    }
    const text = 'ثبت شد.\n' + done.join('\n');
    await this.finish(scope, actor, token, text, subjects, now);
    if (payload.thenFollowup !== null && resolvedId !== null) {
      try {
        return await this.followupPreview(
          scope,
          actor,
          store,
          resolvedId,
          payload.thenFollowup || null,
          text,
        );
      } catch (error) {
        if (!isNexaError(error)) throw error;
        return {
          store: store.name,
          text: `${text}\n\nفهرست گیرنده‌ها آماده نشد: ${error.kind === 'PERMISSION_DENIED' ? 'دسترسی خبر دادن ندارید' : 'پیگیری اختلال در تنظیمات این فروشگاه خاموش است یا گیرنده‌ای نیست'}. هیچ پیامی ارسال نشده است.`,
        };
      }
    }
    if (payload.aliasOffer) {
      const id = this.deps.ids.uuid();
      const offer = payload.aliasOffer;
      const session = await this.deps.repository.session(scope, key);
      const memory = { ...EMPTY_MEMORY, ...((session?.subjects as Memory | null) ?? {}) };
      await this.remember(
        scope,
        actor,
        {
          ...memory,
          choice: {
            expiresAt: new Date(now.getTime() + SUPPORT_PROPOSAL_TTL_MS).toISOString(),
            interpretation: { requests: [], unused: [], overflow: [], source: 'RULES' },
            answers: [],
            question: 'OTHER',
            at: 0,
            options: [{ id, answer: { type: 'ALIAS', ...offer } }],
          },
        },
        'تأیید',
        text,
        true,
      );
      return {
        store: store.name,
        text,
        choices: [{ id, label: `نام «${offer.name}» را برای همین مورد به خاطر بسپار` }],
      };
    }
    return { store: store.name, text };
  }

  private async finish(
    scope: TenantContext,
    actor: ActorContext,
    token: string,
    text: string | null,
    subjects: readonly SessionSubject[],
    now: Date,
  ): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      await this.deps.repository.settleProposal(
        scope,
        token,
        { from: ['APPLYING'], to: text === null ? 'CANCELLED' : 'CONFIRMED', result: text, now },
        tx,
      );
      const session = await this.deps.repository.session(scope, this.keyOf(actor), tx);
      const memory = { ...EMPTY_MEMORY, ...((session?.subjects as Memory | null) ?? {}) };
      await this.writeMemory(
        scope,
        actor,
        { recent: this.recent(memory, subjects), choice: null, draft: null },
        'تأیید',
        text ?? 'ثبت نشد.',
        true,
        now,
        tx,
      );
    });
  }

  private async apply(
    scope: TenantContext,
    actor: ActorContext,
    operation: OpsOperation,
    key: string,
    resumed: boolean,
    typedCount?: number,
  ): Promise<{ text: string; subject?: SessionSubject; again?: FollowupView }> {
    const now = this.deps.clock.now();
    switch (operation.op) {
      case 'INCIDENT_CREATE': {
        const view = await this.deps.incidents.create(
          scope,
          actor,
          { ...operation.fields, idempotencyKey: key },
          async (tx) => {
            await this.recheck(scope, actor, INCIDENTS_MANAGE, tx);
            await this.targetsStillExist(scope, operation.fields.targets as SupportTarget[], tx);
            const overlapping = await this.deps.repository.overlapping(
              scope,
              operation.fields.targets as SupportTarget[],
              tx,
            );
            const fresh = overlapping.filter(
              (id) => id !== operation.id && !operation.similar.includes(id),
            );
            if (fresh.length) {
              const rows = await Promise.all(
                fresh.map((id) => this.deps.incidentRepository.find(scope, id, tx)),
              );
              if (
                rows.some(
                  (r) =>
                    r && meets(r.supportAudience ?? null, operation.fields.supportAudience ?? null),
                )
              )
                throw stale();
            }
          },
          {
            id: operation.id,
            alongside: (tx, _id, at) =>
              this.writeInstructions(scope, actor, operation.instructions, at, tx),
          },
        );
        return {
          text: `${view.incident.title} ${reference(view.incident.id)} ثبت شد.`,
          subject: subject('INCIDENT', view.incident.id, view.incident.title, now),
        };
      }
      case 'INCIDENT_EDIT': {
        const view = await this.deps.incidents.update(
          scope,
          actor,
          operation.id,
          { ...operation.fields, idempotencyKey: key, expectedVersion: operation.version },
          async (tx) => {
            await this.recheck(scope, actor, INCIDENTS_MANAGE, tx);
            await this.targetsStillExist(scope, operation.fields.targets as SupportTarget[], tx);
          },
          {
            alongside: (tx, _id, at) =>
              this.writeInstructions(scope, actor, operation.instructions, at, tx),
          },
        );
        return {
          text: `${view.incident.title} ${reference(operation.id)} به‌روزرسانی شد.`,
          subject: subject('INCIDENT', operation.id, view.incident.title, now),
        };
      }
      case 'INCIDENT_RESOLVE': {
        const view = await this.deps.incidents.resolve(
          scope,
          actor,
          operation.id,
          { idempotencyKey: key, expectedVersion: operation.version },
          (tx) => this.recheck(scope, actor, INCIDENTS_MANAGE, tx),
        );
        return {
          text: `رفع ${view.incident.title} ${reference(operation.id)} ثبت شد. هیچ پیامی ارسال نشد.`,
          subject: subject('INCIDENT', operation.id, view.incident.title, now),
        };
      }
      case 'INCIDENT_REVIEW': {
        const title = await this.deps.reminders.review(scope, actor, operation.id, {
          idempotencyKey: key,
          expectedVersion: operation.version,
          action: operation.action,
          minutes: operation.minutes,
          at: new Date(operation.at),
        });
        return {
          text:
            operation.action === 'SNOOZE'
              ? `یادآوری ${title} ${String(operation.minutes)} دقیقه عقب افتاد. رخداد همچنان باز است.`
              : `ادامهٔ ${title} تأیید شد.`,
          subject: subject('INCIDENT', operation.id, title, now),
        };
      }
      case 'INSTRUCTION_CREATE': {
        await runAuthorizedMutation(
          this.deps,
          scope,
          actor,
          INSTRUCTIONS_MANAGE,
          {
            action: 'support_instruction.create',
            entityType: 'SupportInstruction',
            entityId: operation.draft.id,
          },
          async (tx) => {
            await this.recheck(scope, actor, INSTRUCTIONS_MANAGE, tx);
            // Stored by the attempt that died before it could say so.
            if (resumed && (await this.instruction(scope, operation.draft.id, tx))) return;
            await this.writeInstructions(
              scope,
              actor,
              [operation.draft],
              this.deps.clock.now(),
              tx,
            );
          },
        );
        return {
          text: `${INSTRUCTION_TITLES[operation.draft.kind]} «${operation.draft.body}» ثبت شد.`,
          subject: subject('INSTRUCTION', operation.draft.id, operation.draft.body, now),
        };
      }
      case 'INSTRUCTION_WITHDRAW':
        if (!resumed || (await this.instruction(scope, operation.id))?.state === 'ACTIVE')
          await this.withdraw(scope, actor, operation.id, operation.version);
        return { text: 'دستور لغو شد.' };
      case 'KNOWLEDGE_CREATE': {
        const { title, body, category, tags } = operation;
        const command = {
          idempotencyKey: key,
          content: { title, body, category, tags: [...tags] },
          publish: operation.publish,
        };
        const saved = operation.publish
          ? await this.deps.knowledge.createArticle(scope, actor, command)
          : await this.deps.knowledge.suggestArticle(scope, actor, command);
        return {
          text: operation.publish
            ? `آموزش «${title}» منتشر شد.`
            : `آموزش «${title}» برای بازبینی مدیر ذخیره شد و هنوز در پاسخ‌ها استفاده نمی‌شود.`,
          subject: subject('KNOWLEDGE', saved.id, title, now),
        };
      }
      case 'KNOWLEDGE_EDIT': {
        const { title, body, category, tags } = operation;
        const saved = await this.deps.knowledge.updateArticle(scope, actor, operation.id, {
          idempotencyKey: key,
          expectedVersion: operation.version,
          content: { title, body, category, tags: [...tags] },
        });
        return {
          text: `نسخهٔ ${String(saved.revision)} آموزش «${title}» ثبت شد.`,
          subject: subject('KNOWLEDGE', operation.id, title, now),
        };
      }
      case 'KNOWLEDGE_RETIRE':
        await this.deps.knowledge.retireArticle(scope, actor, operation.id, {
          idempotencyKey: key,
          expectedVersion: operation.version,
        });
        return { text: 'آموزش کنار گذاشته شد.' };
      case 'ALIAS_SAVE':
        if (!resumed || !(await this.aliasIs(scope, operation.name, operation.targets)))
          await this.saveAlias(scope, actor, operation.name, operation.targets);
        return { text: `نام «${operation.name}» ذخیره شد.` };
      case 'AUTOMATION': {
        // A retry replays the original write. A fresh confirmation cannot override a newer pause.
        const saved = await this.deps.settingsService.set(scope, actor, {
          key: SUPPORT_OPS_SETTING_KEYS.automationPaused,
          value: operation.paused,
          expectedVersion: operation.version,
          idempotencyKey: key,
        });
        if (!saved.changed) throw stale();
        return {
          text: operation.paused ? 'پاسخ خودکار متوقف شد.' : 'پاسخ خودکار ادامه پیدا می‌کند.',
        };
      }
      case 'FOLLOWUP_SEND': {
        const result = await this.deps.followups.approve(scope, actor, operation.followupId, {
          idempotencyKey: key,
          count: typedCount ?? null,
        });
        if (result.needsCount)
          return {
            text: `این پیام به ${String(result.view.recipients)} نفر می‌رسد. تعداد را وارد کنید. در گفت‌وگو بنویسید «تأیید» و سپس تعداد را با فاصله وارد کنید. هنوز چیزی ارسال نشده است.`,
            again: result.view,
          };
        return {
          text: `ارسال به ${String(result.view.recipients)} نفر در صف قرار گرفت. نتیجهٔ هر ارسال در صفحهٔ دستیار مشخص می‌شود.`,
        };
      }
    }
  }

  private async instruction(scope: TenantContext, id: string, tx?: TransactionScope) {
    return (await this.deps.repository.instructions(scope, { id, limit: 1 }, tx))[0];
  }

  private async aliasIs(scope: TenantContext, name: string, targets: readonly SupportTarget[]) {
    const known = (await this.deps.repository.aliases(scope)).find(
      (a) => compact(a.name) === compact(name),
    );
    return (
      known !== undefined &&
      same((known.targets as readonly SupportTarget[]).map(targetKey), targets.map(targetKey))
    );
  }

  private async recheck(
    scope: TenantContext,
    actor: ActorContext,
    permission: string,
    tx: TransactionScope,
  ) {
    await this.deps.repository.lockRules(scope, tx);
    await this.allowed(scope, actor, tx);
    await this.deps.guard.check(scope, actor, permission as never, tx);
  }

  private async targetsStillExist(
    scope: TenantContext,
    targets: readonly SupportTarget[],
    tx: TransactionScope,
  ) {
    const labels = await this.deps.repository.targetLabels(scope, targets, tx);
    if (!targets.every((t) => labels.has(targetKey(t)))) throw stale();
  }

  private async writeInstructions(
    scope: TenantContext,
    actor: ActorContext,
    drafts: readonly InstructionDraft[],
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    for (const draft of drafts) {
      await this.deps.guard.check(scope, actor, INSTRUCTIONS_MANAGE, tx);
      if (draft.lifetime === 'PERMANENT')
        await this.deps.guard.check(scope, actor, INSTRUCTIONS_PERMANENT, tx);
      if (draft.expiresAt !== null && Date.parse(draft.expiresAt) <= now.getTime()) throw stale();
      if (draft.incidentId) {
        const incident = await this.deps.incidentRepository.find(scope, draft.incidentId, tx);
        if (incident?.status !== 'ACTIVE') throw stale();
      }
      await this.targetsStillExist(scope, draft.scope.targets, tx);
      if (draft.replaces) {
        const original = await this.instruction(scope, draft.replaces.id, tx);
        if (!original || original.state !== 'ACTIVE' || original.version !== draft.replaces.version)
          throw stale();
        if (original.lifetime === 'PERMANENT') {
          await this.deps.guard.check(scope, actor, INSTRUCTIONS_PERMANENT, tx);
          if (draft.lifetime !== 'PERMANENT') throw stale();
        }
        const ended = await this.deps.repository.endInstruction(
          scope,
          {
            id: draft.replaces.id,
            version: draft.replaces.version,
            state: 'REPLACED',
            replacedById: draft.id,
            adminId: actor.id!,
            now,
          },
          tx,
        );
        if (!ended) throw stale();
      }
      await this.deps.repository.insertInstruction(scope, draft, actor.id!, now, tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'support_instruction.create',
          entityType: 'SupportInstruction',
          entityId: draft.id,
          before: draft.replaces ? { replaced: draft.replaces.id } : null,
          after: {
            kind: draft.kind,
            lifetime: draft.lifetime,
            incidentId: draft.incidentId,
            expiresAt: draft.expiresAt,
            scope: draft.scope,
          },
          result: 'SUCCESS',
        },
        tx,
      );
    }
  }

  /** Every instruction of this store with the state it has now, for a person to manage. */
  async rules(scope: TenantContext, actor: ActorContext): Promise<InstructionView[]> {
    await this.deps.guard.check(scope, actor, INSTRUCTIONS_VIEW);
    const store = await this.deps.incidentRepository.assistantStore(scope);
    const now = this.deps.clock.now();
    return (await this.deps.repository.instructions(scope, { limit: 200 })).map((rule) => {
      const ended =
        rule.state === 'ACTIVE' &&
        ((rule.expiresAt !== null && rule.expiresAt <= now) ||
          (rule.incidentId !== null && !rule.incidentActive));
      return {
        id: rule.id,
        kind: rule.kind,
        hard: SUPPORT_HARD_INSTRUCTION_KINDS.includes(rule.kind),
        text: rule.body,
        terms: [...rule.terms],
        scope: rule.scopeLabel,
        lifetime: rule.lifetime,
        lifetimeText:
          rule.lifetime === 'PERMANENT'
            ? 'دائمی'
            : rule.incidentId !== null
              ? `تا رفع «${rule.incidentTitle ?? 'اختلال'}»`
              : rule.expiresAt === null
                ? '—'
                : `تا ${this.time({ store: store ?? { name: '', zone: 'UTC' } }, rule.expiresAt)}`,
        state: ended ? 'ENDED' : rule.state,
        version: rule.version,
        createdAt: rule.createdAt.toISOString(),
      };
    });
  }

  /** The store's own names for panels, places and plans, and what a new one may point at. */
  async names(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, INSTRUCTIONS_VIEW);
    const [aliases, catalogue] = await Promise.all([
      this.deps.repository.aliases(scope),
      this.deps.repository.catalogue(scope),
    ]);
    const label = await this.deps.repository.targetLabels(
      scope,
      aliases.flatMap((alias) => alias.targets as readonly SupportTarget[]),
    );
    return {
      aliases: aliases.map((alias) => ({
        id: alias.id,
        name: alias.name,
        targets: (alias.targets as readonly SupportTarget[]).map(
          (target) => label.get(targetKey(target)) ?? 'مورد حذف‌شده',
        ),
        version: alias.version,
      })),
      // One real object each. A country or a plan of several objects is chosen through them.
      options: catalogue.flatMap((entry) => {
        const [only, second] = entry.targets;
        return only === undefined ||
          second !== undefined ||
          targetKey(only) !== `${entry.kind}:${entry.id}`
          ? []
          : [{ kind: only.kind, ref: only.ref, label: entryLabel(entry) }];
      }),
    };
  }

  async withdraw(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    version: number,
  ): Promise<void> {
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INSTRUCTIONS_MANAGE,
      { action: 'support_instruction.withdraw', entityType: 'SupportInstruction', entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
        await this.deps.repository.lockRules(scope, tx);
        const rule = await this.instruction(scope, id, tx);
        if (!rule || rule.state !== 'ACTIVE' || rule.version !== version) throw stale();
        if (rule.lifetime === 'PERMANENT')
          await this.deps.guard.check(scope, actor, INSTRUCTIONS_PERMANENT, tx);
        const now = this.deps.clock.now();
        const ended = await this.deps.repository.endInstruction(
          scope,
          { id, version, state: 'WITHDRAWN', replacedById: null, adminId: actor.id!, now },
          tx,
        );
        if (!ended) throw stale();
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_instruction.withdraw',
            entityType: 'SupportInstruction',
            entityId: id,
            before: { state: 'ACTIVE', version },
            after: { state: 'WITHDRAWN' },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  async saveAlias(
    scope: TenantContext,
    actor: ActorContext,
    name: string,
    targets: readonly SupportTarget[],
  ): Promise<void> {
    const id = this.deps.ids.uuid();
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INSTRUCTIONS_MANAGE,
      { action: 'support_alias.create', entityType: 'SupportAlias', entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
        await this.targetsStillExist(scope, targets, tx);
        const now = this.deps.clock.now();
        const added = await this.deps.repository.insertAlias(
          scope,
          { id, name, normalized: compact(name), targets, adminId: actor.id!, now },
          tx,
        );
        if (!added)
          throw errors.conflict(
            'support_ops.alias_exists',
            'This name already refers to something else.',
          );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_alias.create',
            entityType: 'SupportAlias',
            entityId: id,
            before: null,
            after: { name, targets },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  async removeAlias(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    version: number,
  ): Promise<void> {
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INSTRUCTIONS_MANAGE,
      { action: 'support_alias.remove', entityType: 'SupportAlias', entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
        if (
          !(await this.deps.repository.removeAlias(scope, id, version, this.deps.clock.now(), tx))
        )
          throw stale();
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'support_alias.remove',
            entityType: 'SupportAlias',
            entityId: id,
            before: { version },
            after: { state: 'REMOVED' },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
  }

  // --- follow-up --------------------------------------------------------------------------------------------

  private async followupReply(
    c: Context,
    wanted: { readonly incidentId: string | null; readonly text: string | null },
    notes: string,
    memory: Memory,
    said: string,
  ): Promise<OpsReply> {
    void memory;
    void said;
    try {
      return await this.followupPreview(
        c.scope,
        c.actor,
        c.store,
        wanted.incidentId!,
        wanted.text,
        notes,
      );
    } catch (error) {
      if (!isNexaError(error) || error.kind === 'PERMISSION_DENIED') throw error;
      return {
        store: c.store.name,
        text:
          (notes ? notes + '\n\n' : '') +
          (error.code === 'support_ops.followup_disabled'
            ? 'پیگیری اختلال در تنظیمات این فروشگاه خاموش است. هیچ پیامی ارسال نشد.'
            : 'فهرست گیرنده‌ها آماده نشد و هیچ پیامی ارسال نشد.'),
      };
    }
  }

  private async followupPreview(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    incidentId: string,
    text: string | null,
    notes: string,
  ): Promise<OpsReply> {
    const view = await this.deps.followups.preview(scope, actor, incidentId, text);
    return this.followupConfirm(scope, actor, store, view, notes, false);
  }

  private async followupConfirm(
    scope: TenantContext,
    actor: ActorContext,
    store: Store,
    view: FollowupView,
    notes: string,
    counted = true,
  ): Promise<OpsReply> {
    const now = this.deps.clock.now();
    const channels = Object.entries(view.byChannel).map(
      ([channel, n]) => `${channel === 'BUSINESS' ? 'تلگرام بیزنس' : 'تیکت'}: ${String(n)} نفر`,
    );
    const excluded = view.excluded.map(
      (e) => `${EXCLUSIONS[e.reason] ?? e.reason}: ${String(e.count)} نفر`,
    );
    const preview = [
      section({
        title: `خبر رفع به ${String(view.recipients)} نفر`,
        understood: 'فقط کسانی که پیام همین اختلال را گرفته‌اند یا پشتیبان به آن وصلشان کرده است.',
        included: channels,
        excluded,
        customerText: view.text,
        conversations: view.recipients,
        sends: view.recipients
          ? `با تأیید، همین متن فقط به همین ${String(view.recipients)} نفر ارسال می‌شود.`
          : 'گیرنده‌ای نیست و چیزی ارسال نمی‌شود.',
        lifetime: 'شروع ارسال فقط تا مهلت تنظیم‌شده پس از تأیید ممکن است.',
      }),
    ];
    const body = [notes, sectionText(preview[0]!)].filter(Boolean).join('\n\n');
    if (!view.recipients) return { store: store.name, text: body, preview };
    const token = this.deps.ids.uuid();
    const expiresAt = new Date(now.getTime() + SUPPORT_PROPOSAL_TTL_MS);
    const payload: ProposalPayload = {
      operations: [
        {
          op: 'FOLLOWUP_SEND',
          followupId: view.id,
          count: counted ? view.recipients : null,
        },
      ],
      preview,
      thenFollowup: null,
    };
    await this.deps.uow.run(scope, async (tx) => {
      await this.allowed(scope, actor, tx);
      await this.deps.guard.check(scope, actor, INCIDENTS_NOTIFY, tx);
      await this.deps.repository.insertProposal(
        scope,
        this.keyOf(actor),
        {
          id: token,
          payload,
          payloadHash: hashRequest(payload),
          summary: preview[0]!.title,
          now,
          expiresAt,
        },
        tx,
      );
      const session = await this.deps.repository.session(scope, this.keyOf(actor), tx);
      const memory = { ...EMPTY_MEMORY, ...((session?.subjects as Memory | null) ?? {}) };
      await this.writeMemory(
        scope,
        actor,
        {
          ...memory,
          choice: null,
          draft: {
            interpretation: { requests: [], unused: [], overflow: [], source: 'RULES' },
            answers: [],
            proposalId: token,
          },
        },
        'پیش‌نمایش خبر رفع',
        body,
        true,
        now,
        tx,
      );
    });
    return {
      store: store.name,
      text: body,
      preview,
      proposal: {
        token,
        expiresAt: expiresAt.toISOString(),
        ...(counted ? { needsCount: view.recipients } : {}),
      },
    };
  }

  // --- the private session --------------------------------------------------------------------------------------

  private recent(memory: Memory, fresh: readonly SessionSubject[]): SessionSubject[] {
    const seen = new Set(fresh.map((s) => s.kind + s.id));
    const at = new Map(fresh.map((s) => [s.kind, s.at]));
    return (
      [...fresh, ...memory.recent.filter((s) => !seen.has(s.kind + s.id))]
        // «همون» must not silently choose between two: a new subject of a kind retires older ones.
        .filter((s) => !at.has(s.kind) || at.get(s.kind) === s.at)
        .slice(0, SESSION_SUBJECT_LIMIT)
    );
  }

  private async remember(
    scope: TenantContext,
    actor: ActorContext,
    memory: Memory,
    said: string,
    answer: string,
    modeActive: boolean,
  ): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
      await this.writeMemory(
        scope,
        actor,
        memory,
        said,
        answer,
        modeActive,
        this.deps.clock.now(),
        tx,
      );
    });
  }

  private async writeMemory(
    scope: TenantContext,
    actor: ActorContext,
    memory: Memory,
    said: string,
    answer: string,
    modeActive: boolean,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const key = this.keyOf(actor);
    await this.deps.repository.saveSession(
      scope,
      key,
      { subjects: memory, modeActive: key.channel === 'TELEGRAM' && modeActive, now },
      tx,
    );
    if (said && said !== '-')
      await this.deps.repository.appendTurn(
        scope,
        key,
        { id: this.deps.ids.uuid(), role: 'ADMIN', body: said, now },
        tx,
      );
    await this.deps.repository.appendTurn(
      scope,
      key,
      {
        id: this.deps.ids.uuid(),
        role: 'ASSISTANT',
        body: answer,
        now: new Date(now.getTime() + 1),
      },
      tx,
    );
  }

  private time(c: Pick<Context, 'store'>, date: Date | null): string {
    return date === null
      ? '—'
      : new Intl.DateTimeFormat('fa-IR', {
          timeZone: c.store.zone,
          dateStyle: 'short',
          timeStyle: 'short',
        }).format(date);
  }
}

// --- presentation -------------------------------------------------------------------------------------------------

const STATUS: Record<string, string> = {
  ACTIVE: 'باز',
  RESOLVED: 'رفع شده',
  SCHEDULED: 'برنامه‌ریزی شده',
  CANCELLED: 'لغو شده',
};
export const INSTRUCTION_TITLES: Record<string, string> = {
  SAY: 'گفتن به مشتری',
  ASK_FIRST: 'پرسیدن پیش از راهنمایی',
  AVOID: 'پیشنهاد ندادن',
  PREFER: 'ترجیح دادن',
  STYLE: 'لحن پاسخ',
};
const EXCLUSIONS: Record<string, string> = {
  NOT_INFORMED: 'پیام اختلال به دستشان نرسیده',
  RECOVERED: 'گفته‌اند حل شده',
  HUMAN_OWNED: 'در اختیار پشتیبان',
  OPTED_OUT: 'انصراف داده‌اند',
  BLOCKED: 'مسدود',
  THREAD_CLOSED: 'گفت‌وگوی بسته',
  WINDOW_CLOSED: 'مهلت پاسخ تلگرام بیزنس گذشته',
  NEW_MESSAGE: 'پیام تازهٔ بی‌پاسخ دارند',
  CHANNEL_UNAVAILABLE: 'کانال در دسترس نیست',
  AUTOMATION_OFF: 'ارسال خودکار خاموش است',
  ALREADY_TOLD: 'قبلاً خبر گرفته‌اند',
  OTHER_INCIDENT: 'درگیر اختلال باز دیگر',
  SERVICE_CHANGED: 'سرویسشان تغییر کرده',
};

function section(
  input: Partial<OpsPreviewSection> & { title: string; understood: string },
): OpsPreviewSection {
  return {
    included: [],
    excluded: [],
    customerText: null,
    lifetime: null,
    reviewAt: null,
    services: null,
    conversations: null,
    sends: 'چیزی ارسال نمی‌شود.',
    sample: null,
    conflicts: [],
    before: null,
    after: null,
    ...input,
  };
}
export function sectionText(s: OpsPreviewSection): string {
  return [
    `پیش‌نمایش · ${s.title}`,
    s.understood ? `برداشت: ${s.understood}` : '',
    s.included.length ? `شامل: ${s.included.join('، ')}` : '',
    s.excluded.length ? `به جز: ${s.excluded.join('، ')}` : '',
    s.services === null ? '' : `سرویس‌های زنده در این محدوده: ${String(s.services)}`,
    s.conversations === null || s.services === null
      ? ''
      : `گفت‌وگوهای مرتبط ۲۴ ساعت اخیر: ${String(s.conversations)}`,
    s.customerText ? `متن مشتری:\n${s.customerText}` : '',
    s.before ? `قبل: ${s.before}` : '',
    s.after ? `بعد: ${s.after}` : '',
    s.lifetime ? `مدت: ${s.lifetime}` : '',
    s.reviewAt ? `بازبینی: ${s.reviewAt}` : '',
    s.sample ? `نمونه: ${s.sample}` : '',
    ...s.conflicts.map((c) => `توجه: ${c}`),
    s.sends,
  ]
    .filter(Boolean)
    .join('\n');
}
function previewText(plan: Plan, payload: ProposalPayload): string {
  return [
    ...payload.preview.map(sectionText),
    plan.unused.length ? 'استفاده نشد:\n' + plan.unused.map((u) => `• ${u}`).join('\n') : '',
    'این پیشنهاد پنج دقیقه اعتبار دارد.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
function audienceLabels(a: AssistantAudience): string[] {
  return [
    ...a.countries,
    ...a.networks.map((n) => NETWORK_LABELS[n] ?? n),
    ...a.apps.map((n) => APP_LABELS[n] ?? n),
    ...(a.platform ? [PLATFORM_LABELS[a.platform] ?? a.platform] : []),
  ];
}
function sampleOf(kind: string, text: string, terms: readonly string[]): string {
  switch (kind) {
    case 'SAY':
      return `پاسخ مرتبط این جمله را هم دارد: «${text}»`;
    case 'ASK_FIRST':
      return `اولین پاسخ، اگر مشتری هنوز نگفته باشد: «${text}»`;
    case 'AVOID':
      return `پاسخی که نام ${terms[0] ?? ''} را در این محدوده پیشنهاد کند فرستاده نمی‌شود.`;
    default:
      return 'فقط در انتخاب واژه یا ترتیب پیشنهادها اثر دارد.';
  }
}
function subject(
  kind: SessionSubject['kind'],
  id: string,
  label: string,
  now: Date,
): SessionSubject {
  return { kind, id, label: label.slice(0, 120), at: now.toISOString() };
}
/** Words of an exclusion that could name a record: no place, no «اصلا» and no «بقیه». */
const leftover = (names: string) =>
  names
    .split(/\s+/u)
    .filter(
      (w) =>
        w &&
        !answerScope(w).countries.length &&
        !/^(?:بقیه|سالمن|سالم|بقیش|باقی|اصلا|کاملا|کلا|واقعا|هیچ|خوب|فعلا|الان|البته|انگار)$/u.test(
          w,
        ),
    )
    .join(' ');
/** What is left of an exclusion once its products and places came off the targets. */
const withoutPlaces = (request: OpsRequest): OpsScopeWords => ({
  ...request.exclude,
  countries: [],
  months: [],
});
/** Two audiences can describe the same customer unless one dimension is disjoint. */
function meets(a: AssistantAudience | null, b: AssistantAudience | null): boolean {
  if (!a || !b) return true;
  const apart = (x: readonly string[], y: readonly string[]) =>
    x.length > 0 && y.length > 0 && !x.some((v) => y.includes(v));
  return !(
    apart(a.networks, b.networks) ||
    apart(a.apps, b.apps) ||
    apart(a.countries, b.countries) ||
    (a.platform !== null && b.platform !== null && a.platform !== b.platform)
  );
}
function mayMeet(a: SupportInstructionScope, b: SupportInstructionScope): boolean {
  const apart = (x: readonly string[], y: readonly string[]) =>
    x.length > 0 && y.length > 0 && !x.some((v) => y.includes(v));
  return !(
    apart(a.networks, b.networks) ||
    apart(a.platforms, b.platforms) ||
    apart(a.countries, b.countries) ||
    apart(a.topics, b.topics) ||
    apart(a.targets.map(targetKey), b.targets.map(targetKey))
  );
}
/** A changed record is reported as one thing: ask again. Real faults keep their own name. */
function asStale(error: unknown): unknown {
  return isNexaError(error) && error.kind === 'CONFLICT' ? stale() : error;
}
