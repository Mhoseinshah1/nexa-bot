import {
  SUPPORT_OPS_SETTING_KEYS,
  isNexaError,
  type ActorContext,
  type Clock,
  type CorrelationId,
  type IdGenerator,
  type Logger,
  type OperationalEventRecorder,
  type OpsReply,
  type SupportAiProviderStep,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { SupportAiChain } from '../../support-ai/application/support-ai-chain.js';
import type {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiRunRecorder,
} from '../../support-ai/infrastructure/drizzle-support-ai.repository.js';
import { estimateAttemptReservationMicros } from '../../support-ai/domain/provider-cost.js';
import type {
  AdminKey,
  DrizzleSupportOpsRepository,
  InterpretationRow,
} from '../infrastructure/drizzle-support-ops.repository.js';
import { startOfDay } from '../domain/persian-time.js';
import type { OpsInterpretation } from '../domain/interpretation.js';
import { interpretByRules } from '../domain/rules.js';
import {
  MODEL_READING_JSON_SCHEMA,
  MODEL_READING_PROMPT,
  readingFrom,
} from '../domain/model-reading.js';
import type { AdminInterpreter, OperationsAssistant } from './operations-assistant.js';

/** Bounds of one reading: a sentence of 1,500 characters, the fixed prompt and a small answer. */
const READING_INPUT_TOKENS = 6_000;
const READING_OUTPUT_TOKENS = 1_500;
const READING_ATTEMPTS = 2;
const LEASE_MS = 90_000;
const WARNING_PERCENT = 80n;

export interface InterpretationDelivery {
  /** Edits the private «در حال بررسی» message, or sends the answer when it cannot be edited. */
  telegram(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly chatId: string;
      readonly messageId: number | null;
      readonly reply: OpsReply;
    },
  ): Promise<void>;
}

/**
 * An opted-in model reads an administrator's sentence in the `assistant` process, outside any
 * web request. Its money is this feature's own: a daily and a monthly ceiling, reserved before
 * the call and settled after it, apart from customer replies. Whatever goes wrong, the
 * deterministic reading answers instead, so the chat never depends on a provider.
 */
export class AdminInterpretationService implements AdminInterpreter {
  constructor(
    private readonly deps: {
      readonly repository: DrizzleSupportOpsRepository;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly configs: Pick<DrizzleSupportAiConfigRepository, 'get'>;
      readonly runs: Pick<DrizzleSupportAiRunRecorder, 'runtimeBudgetPrice' | 'operationCostSince'>;
      readonly chain: () => Pick<SupportAiChain, 'generate'>;
      readonly assistant: () => Pick<OperationsAssistant, 'continueWith'>;
      readonly stores: {
        assistantStore(scope: TenantContext): Promise<{ name: string; zone: string } | null>;
      };
      readonly delivery: InterpretationDelivery;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly scopeActivity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly opsLog: OperationalEventRecorder;
      readonly logger: Pick<Logger, 'warn'>;
    },
  ) {}

  private async limits(scope: TenantContext, tx?: TransactionScope) {
    const [on, day, month, store] = await Promise.all([
      this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.adminAi, tx),
      this.deps.settings.valueOf<number>(scope, SUPPORT_OPS_SETTING_KEYS.adminAiDaily, tx),
      this.deps.settings.valueOf<number>(scope, SUPPORT_OPS_SETTING_KEYS.adminAiMonthly, tx),
      this.deps.stores.assistantStore(scope),
    ]);
    const now = this.deps.clock.now();
    const zone = store?.zone ?? 'UTC';
    const today = startOfDay(now, zone);
    return {
      on,
      day: BigInt(day),
      month: BigInt(month),
      dayFrom: today,
      // Thirty store-local days, so a month is never longer than the limit describes.
      monthFrom: startOfDay(now, zone, -29),
      zone,
    };
  }

  async budget(scope: TenantContext) {
    const l = await this.limits(scope);
    if (!l.on) return null;
    const [day, month, comparing] = await Promise.all([
      this.deps.repository.spentSince(scope, l.dayFrom),
      this.deps.repository.spentSince(scope, l.monthFrom),
      this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.adminAiShadow),
    ]);
    return {
      dayMicros: day.toString(),
      dayLimitMicros: l.day.toString(),
      monthMicros: month.toString(),
      monthLimitMicros: l.month.toString(),
      shadow: comparing ? await this.deps.repository.shadowCounts(scope, l.monthFrom) : null,
      warning: day * 100n >= l.day * WARNING_PERCENT || month * 100n >= l.month * WARNING_PERCENT,
    };
  }

  /** The most one reading may cost across its retry and the whole chain; null without a price. */
  private async reservation(scope: TenantContext, steps: readonly SupportAiProviderStep[]) {
    let total = 0n;
    for (const step of steps) {
      const price = await this.deps.runs.runtimeBudgetPrice(scope, step, this.deps.clock.now());
      const micros =
        price === null
          ? null
          : estimateAttemptReservationMicros(
              {
                kind: 'generation',
                inputTokens: READING_INPUT_TOKENS,
                outputTokens: READING_OUTPUT_TOKENS,
                cacheWrite: 'NONE',
              },
              price.rate,
            );
      if (micros === null) return null;
      total += micros * BigInt(READING_ATTEMPTS);
    }
    return total > 0n ? total : null;
  }

  async queue(
    scope: TenantContext,
    key: AdminKey,
    input: {
      readonly text: string;
      readonly telegram: { readonly botInstanceId: string; readonly chatId: string } | null;
    },
    shadow = false,
  ): Promise<string | null> {
    const limits = await this.limits(scope);
    if (!limits.on) return null;
    const { config } = await this.deps.configs.get(scope);
    if (config.primary === null) return null;
    const reserve = await this.reservation(scope, [config.primary, ...config.fallbacks]);
    if (reserve === null) return null;
    const id = this.deps.ids.uuid();
    return this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      await this.deps.repository.lockSpending(scope, tx);
      const [day, month] = [
        await this.deps.repository.spentSince(scope, limits.dayFrom, tx),
        await this.deps.repository.spentSince(scope, limits.monthFrom, tx),
      ];
      if (day + reserve > limits.day || month + reserve > limits.month) return null;
      await this.deps.repository.queueInterpretation(
        scope,
        {
          id,
          adminId: key.adminId,
          channel: key.channel,
          body: input.text,
          state: 'QUEUED',
          shadow,
          reservedMicros: reserve,
          botInstanceId: input.telegram?.botInstanceId ?? null,
          chatId: input.telegram?.chatId ?? null,
          createdAt: this.deps.clock.now(),
        },
        tx,
      );
      return id;
    });
  }

  async compare(scope: TenantContext, key: AdminKey, text: string): Promise<void> {
    if (!(await this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.adminAiShadow)))
      return;
    await this.queue(scope, key, { text, telegram: null }, true);
  }

  /** Which message shows «در حال بررسی», so the answer replaces it. */
  async noteMessage(scope: TenantContext, id: string, messageId: number): Promise<void> {
    await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.setMessage(scope, id, messageId, tx),
    );
  }

  /** The reply of one finished request, to the administrator who asked and nobody else. */
  async result(
    scope: TenantContext,
    key: AdminKey,
    id: string,
  ): Promise<{ readonly done: boolean; readonly reply: OpsReply | null } | null> {
    const row = await this.deps.repository.interpretation(scope, id);
    if (!row || row.shadow || row.adminId !== key.adminId || row.channel !== key.channel)
      return null;
    return {
      done: row.state === 'DONE' || row.state === 'FAILED',
      reply: (row.reply as OpsReply | null) ?? null,
    };
  }

  private async readingEnabled(scope: TenantContext, shadow: boolean, tx?: TransactionScope) {
    return (
      (await this.deps.settings.valueOf<boolean>(scope, SUPPORT_OPS_SETTING_KEYS.adminAi, tx)) &&
      (await this.deps.settings.valueOf<boolean>(scope, 'support.ai.admin_chat_enabled', tx)) &&
      (!shadow ||
        (await this.deps.settings.valueOf<boolean>(
          scope,
          SUPPORT_OPS_SETTING_KEYS.adminAiShadow,
          tx,
        )))
    );
  }

  /** One pass in the assistant process: at most one reading for a store. */
  async pass(scope: TenantContext): Promise<boolean> {
    const claimedAt = this.deps.clock.now();
    const row = await this.deps.uow.run(scope, async (tx) =>
      (await this.deps.scopeActivity.scopeIsActive(scope, tx))
        ? this.deps.repository.claimInterpretation(scope, claimedAt, LEASE_MS, tx)
        : null,
    );
    if (row === null) return false;
    const actor = actorOf(row);
    const store = await this.deps.stores.assistantStore(scope);
    const zone = store?.zone ?? 'UTC';
    let reading = null;
    // A second claim means a process died mid-call: the money may be spent, so it is not retried.
    const permitted = row.attempts === 1 && (await this.readingEnabled(scope, row.shadow));
    if (permitted) {
      try {
        reading = await this.read(scope, row.body, zone, row.shadow);
      } catch (error) {
        this.deps.logger.warn(
          { err: error, interpretationId: row.id },
          'administrator reading failed',
        );
      }
    }
    const byRules = interpretByRules(row.body, row.createdAt, zone);
    const interpretation = reading ?? byRules;
    let reply: OpsReply | { readonly agreed: boolean };
    if (row.shadow) reply = { agreed: reading !== null && sameReading(reading, byRules) };
    else
      try {
        reply = await this.deps.assistant().continueWith(scope, actor, interpretation, row.body);
        if (reading === null)
          reply = {
            ...reply,
            text: 'خواندن هوشمند در دسترس نبود و متن با قواعد ثابت بررسی شد.\n\n' + reply.text,
          };
      } catch (error) {
        reply = {
          store: store?.name ?? '',
          text:
            isNexaError(error) && error.kind === 'PERMISSION_DENIED'
              ? 'دسترسی شما در این فاصله تغییر کرده است. چیزی ثبت نشد.'
              : 'پاسخ آماده نشد و چیزی ثبت نشد. لطفاً دوباره بنویسید.',
        };
        if (!isNexaError(error))
          this.deps.logger.warn(
            { err: error, interpretationId: row.id },
            'administrator plan failed',
          );
      }
    // A call that may have been billed without a measured price, and a process that died during
    // one, count as the whole reservation: the ceiling may close early, never late.
    const measured =
      row.attempts === 1
        ? await this.deps.runs.operationCostSince(scope, 'ADMIN_INTERPRET', claimedAt)
        : null;
    const cost = row.attempts === 1 && !permitted ? 0n : (measured ?? row.reservedMicros);
    const settled = await this.deps.uow.run(scope, async (tx) => {
      const done = await this.deps.repository.settleInterpretation(
        scope,
        row,
        {
          state: reading === null ? 'FAILED' : 'DONE',
          reply,
          costMicros: cost,
          now: this.deps.clock.now(),
        },
        tx,
      );
      if (done) await this.warn(scope, cost, tx);
      return done;
    });
    if (settled && 'text' in reply && row.botInstanceId && row.chatId) {
      const fresh = await this.deps.repository.interpretation(scope, row.id);
      await this.deps.delivery.telegram(scope, {
        botInstanceId: row.botInstanceId,
        chatId: row.chatId,
        messageId: fresh?.messageId ?? row.messageId,
        reply,
      });
    }
    return true;
  }

  /** One operations entry when a ceiling passes 80 %, in the write that passed it. */
  private async warn(scope: TenantContext, cost: bigint, tx: TransactionScope): Promise<void> {
    // Two readings that settle together must not both miss the line between them.
    await this.deps.repository.lockSpending(scope, tx);
    const l = await this.limits(scope, tx);
    for (const [name, limit, from] of [
      ['day', l.day, l.dayFrom],
      ['month', l.month, l.monthFrom],
    ] as const) {
      const spent = await this.deps.repository.settledSince(scope, from, tx);
      const edge = limit * WARNING_PERCENT;
      if (limit > 0n && spent * 100n >= edge && (spent - cost) * 100n < edge)
        await this.deps.opsLog.record(
          scope,
          {
            code: 'support_ops.admin_ai_budget_warning',
            severity: 'WARN',
            message: `Administrator interpretation has used 80% of its ${name === 'day' ? 'daily' : '30-day'} ceiling.`,
            context: { period: name, spentMicros: spent.toString(), limitMicros: limit.toString() },
            dedupeKey: `admin-ai-budget:${name}:${from.toISOString().slice(0, 10)}`,
          },
          tx,
        );
    }
  }

  private async read(scope: TenantContext, sentence: string, zone: string, shadow: boolean) {
    const now = this.deps.clock.now();
    const valid = (output: unknown) => readingFrom(output, sentence, now, zone);
    for (let attempt = 0; attempt < READING_ATTEMPTS; attempt += 1) {
      const result = await this.deps.chain().generate(scope, {
        operation: 'ADMIN_INTERPRET',
        // A store may withdraw permission while the job waits for a slot or a fallback.
        knowledgeStillCurrent: (tx) => this.readingEnabled(scope, shadow, tx),
        conversationId: null,
        request: {
          system:
            MODEL_READING_PROMPT +
            (attempt === 0
              ? ''
              : '\nREGENERATION: the previous output did not match the schema. Return the JSON object only.'),
          messages: [{ role: 'user', text: sentence }],
          jsonSchema: MODEL_READING_JSON_SCHEMA,
          schemaName: 'admin_reading',
          maxOutputTokens: READING_OUTPUT_TOKENS,
        },
      });
      if (result.outcome.outcome === 'OK') {
        const reading = valid(result.outcome.output);
        if (reading !== null) return reading;
        continue;
      }
      // One more try is for a malformed answer only. A failure, a limit or a refusal is final.
      if (result.outcome.outcome !== 'INVALID_OUTPUT') return null;
    }
    return null;
  }
}

function actorOf(row: InterpretationRow): ActorContext {
  const telegram = row.channel === 'TELEGRAM';
  return {
    type: telegram ? 'TELEGRAM_ADMIN' : 'WEB_ADMIN',
    id: row.adminId,
    label: null,
    surface: telegram ? 'TELEGRAM' : 'WEB',
    correlationId: row.id as CorrelationId,
  };
}

/** Alike: the same requests in the same order, about the same things. Wording does not count. */
export function sameReading(a: OpsInterpretation, b: OpsInterpretation): boolean {
  const shape = (i: OpsInterpretation) =>
    JSON.stringify(
      i.requests.map((r) => [
        r.kind,
        r.instruction?.kind ?? null,
        r.lifetime.kind,
        ...[r.include, r.exclude].flatMap((s) =>
          [s.countries, s.networks, s.apps, s.platforms, s.months].map((v) => [...v].sort()),
        ),
      ]),
    );
  return shape(a) === shape(b);
}
