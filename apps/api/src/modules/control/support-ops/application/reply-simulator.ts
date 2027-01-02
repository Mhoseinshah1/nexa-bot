import {
  EMPTY_INSTRUCTION_SCOPE,
  opsSimulationSchema,
  type Clock,
  type IdGenerator,
  type OpsSimulation,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  SupportContextBuilder,
  type SupportContextBuilderDeps,
} from '../../../commerce/support-context/application/support-context.builder.js';
import type { SupportContextReader } from '../../../commerce/support-context/application/ports.js';
import type {
  IncidentInputs,
  OwnedService,
} from '../../../commerce/support-context/domain/incident-evidence.js';
import type { ActiveRule } from '../../../commerce/support-context/domain/instruction-rules.js';
import {
  SupportTicketAiService,
  type SupportTicketAiServiceDeps,
} from '../../support-ai/application/support-ticket-ai.service.js';
import type {
  SupportAiTicketHoldRecord,
  SupportAiTicketJobRecord,
  SupportAiTicketLine,
} from '../../support-ai/infrastructure/drizzle-support-ai-ticket.repository.js';
import type { DrizzleSupportAiConfigRepository } from '../../support-ai/infrastructure/drizzle-support-ai.repository.js';
import { TbSupportContextSource } from '../../support-ai/infrastructure/support-context-source.js';
import { IncidentCareService } from './incident-care.service.js';

interface Answer {
  readonly action: 'ANSWER' | 'ASK' | 'HANDOFF' | 'MODEL' | 'SILENT';
  readonly text: string;
  readonly because: string[];
}
export type SimulatedTurn = { readonly current: Answer; readonly proposed: Answer | null };

const SAMPLE_INCIDENT = '00000000-0000-7000-8000-0000000000a1';
const SAMPLE_CUSTOMER = '00000000-0000-7000-8000-0000000000c1';
const SAMPLE_TICKET = '00000000-0000-7000-8000-0000000000f1';
const SAMPLE_BOT = '00000000-0000-7000-8000-0000000000b1';

/**
 * One conversation through the real ticket pipeline, with a made-up customer. The store's own
 * instructions, approved knowledge, settings and wording are read; the ticket, the transaction
 * and the message are objects in memory, and the provider chain is a stub that only reports
 * that it was asked. There is nothing here that could write a row, send a message or spend.
 */
export class ReplySimulator {
  constructor(
    private readonly deps: {
      readonly context: Omit<
        SupportContextBuilderDeps,
        'reader' | 'customers' | 'services' | 'clock'
      >;
      readonly rules: (scope: TenantContext, now: Date) => Promise<readonly ActiveRule[]>;
      readonly configs: { get: DrizzleSupportAiConfigRepository['get'] };
      readonly settings: SupportTicketAiServiceDeps['settings'];
      readonly templates: NonNullable<SupportTicketAiServiceDeps['templates']>;
      readonly clock: Clock;
      readonly ids: IdGenerator;
    },
  ) {}

  async run(scope: TenantContext, raw: OpsSimulation): Promise<SimulatedTurn[]> {
    const input = opsSimulationSchema.parse(raw);
    const rules = await this.deps.rules(scope, this.deps.clock.now());
    const current = await this.conversation(scope, input, rules);
    if (input.instruction === undefined)
      return current.map((answer) => ({ current: answer, proposed: null }));
    const proposed = await this.conversation(scope, input, [
      ...rules,
      {
        id: this.deps.ids.uuid(),
        version: 1,
        kind: input.instruction.kind,
        body: input.instruction.text,
        terms: input.instruction.kind === 'AVOID' ? [input.instruction.text] : [],
        scope: EMPTY_INSTRUCTION_SCOPE,
        incidentId: null,
        permanent: false,
        createdAt: this.deps.clock.now().toISOString(),
      },
    ]);
    return current.map((answer, index) => ({ current: answer, proposed: proposed[index] ?? null }));
  }

  private async conversation(
    scope: TenantContext,
    input: OpsSimulation,
    rules: readonly ActiveRule[],
  ): Promise<Answer[]> {
    let now = this.deps.clock.now();
    const clock: Clock = { now: () => now };
    const lines: SupportAiTicketLine[] = [];
    let hold: SupportAiTicketHoldRecord | null = null;
    const jobs: {
      outcome: string;
      decision: string | null;
      topic: string | null;
      toolAction: string | null;
      createdAt: Date;
    }[] = [];
    let posted: string | null = null;
    let asked = false;
    let intake = true;
    const { config } = await this.deps.configs.get(scope);
    const evidence = () => inputsOf(input, now, rules);
    const reader: SupportContextReader = {
      recentOrders: async () => [],
      recentPayments: async () => ({ items: [], anyUnderReview: false }),
      anyUnreconciledService: async () => false,
      activeRules: async () => rules,
      incidentEvidence: async () => evidence(),
      activeIncidentNotices: async () => [],
      serviceCardFacts: async () => [],
    };
    const builder = new SupportContextBuilder({
      ...this.deps.context,
      reader,
      clock,
      customers: {
        findById: async () =>
          ({
            id: SAMPLE_CUSTOMER,
            status: 'ACTIVE',
            username: null,
            firstName: 'نمونه',
            languageCode: 'fa',
            lastSeenAt: now,
          }) as never,
      },
      services: { supportServicesForCustomer: async () => [] },
    });
    const ticket = {
      id: SAMPLE_TICKET,
      customerId: SAMPLE_CUSTOMER,
      botInstanceId: SAMPLE_BOT,
      status: 'WAITING_FOR_SUPPORT',
      origin: 'BOT',
      assignedAdminId: null,
      number: 1n,
    };
    const tickets: SupportTicketAiServiceDeps['tickets'] = {
      ticket: async () => ticket,
      claimNext: async () => null,
      releaseFinishedClaim: async () => undefined,
      releaseLease: async () => true,
      lockAutoClaim: async () => new Date(now.getTime() + 60_000),
      hold: async () => hold,
      writeHold: async (_scope, next) => {
        hold = next as SupportAiTicketHoldRecord;
      },
      activity: async () => {
        const newest = lines.at(-1);
        return {
          newest: newest === undefined ? null : { id: newest.id, senderType: newest.senderType },
          lastAdminAt: null,
          previousMessageAt: lines.at(-2)?.createdAt ?? null,
        };
      },
      transcript: async () => [...lines],
      queued: async () => null,
      pendingPaymentChoice: async () => null,
      insert: async () => true,
      finish: async (_scope, _id, result) => {
        jobs.push({
          outcome: result.outcome,
          decision: result.decision?.decision ?? null,
          topic: result.decision?.topic ?? null,
          toolAction: result.toolAction ?? null,
          createdAt: now,
        });
        return true;
      },
      epochJobs: async () => [...jobs],
      epochStartedAt: async () => null,
      repliesSince: async () => 0,
    };
    const care = {
      intakeQuestion: IncidentCareService.prototype.intakeQuestion,
      firstIntake: async () => intake,
      noteOverdue: async () => {
        intake = false;
      },
      noteReply: async () => undefined,
      heard: async () => null,
    } as unknown as IncidentCareService;
    const uow: Pick<UnitOfWork<TransactionScope>, 'run'> = {
      // No transaction exists. The reads inside fall back to the pool; nothing here writes.
      run: async (_scope, fn) => fn({} as TransactionScope),
    };
    const service = new SupportTicketAiService({
      care,
      tickets,
      configs: {
        get: async () => ({ config: { ...config, mode: 'AUTO_REPLY_SAFE' }, version: 1 }) as never,
      },
      chain: {
        generate: async () => {
          asked = true;
          return {
            outcome: { outcome: 'UNAVAILABLE', code: 'SIMULATION' },
            step: null,
            attempts: 0,
            exhausted: 'NO_USABLE_PROVIDER',
            imagesSent: 0,
            sight: { seen: [], unseen: new Map() },
          } as never;
        },
      },
      context: new TbSupportContextSource(builder),
      facts: {
        autoGuardFlags: async () => ({
          identityLinked: true,
          customerBlocked: false,
          hasUnderReviewPayment: false,
          hasUnreconciledService: false,
        }),
      },
      ticketService: {
        postAiReply: async (_scope, reply) => {
          posted = reply.body;
          const message = {
            id: this.deps.ids.uuid(),
            senderType: 'AI' as const,
            body: reply.body,
            hasAttachment: false,
            hasPhoto: false,
            createdAt: now,
          };
          lines.push(message);
          return { outcome: 'POSTED', replayed: false, message: message as never };
        },
      },
      settings: {
        valueOf: async <T>(s: TenantContext, key: never, tx?: unknown): Promise<T> =>
          // The preview answers even where the live switch is still off.
          (key as string) === 'support.ai.tickets_enabled'
            ? (true as T)
            : this.deps.settings.valueOf<T>(s, key, tx),
      } as SupportTicketAiServiceDeps['settings'],
      resume: { resumeAfterMinutes: async () => null } as never,
      audit: { record: async () => undefined } as never,
      templates: this.deps.templates,
      uow: uow as never,
      scopeActivity: { scopeIsActive: async () => true },
      clock,
    });
    const answers: Answer[] = [];
    for (const text of input.turns) {
      now = new Date(now.getTime() + 60_000);
      if (hold !== null && (hold as SupportAiTicketHoldRecord).state === 'HANDOFF_REQUIRED') {
        answers.push({ action: 'SILENT', text: '', because: ['گفت‌وگو در اختیار پشتیبان است.'] });
        continue;
      }
      const id = this.deps.ids.uuid();
      lines.push({
        id,
        senderType: 'CUSTOMER',
        body: text,
        hasAttachment: false,
        hasPhoto: false,
        createdAt: now,
      });
      posted = null;
      asked = false;
      const before = jobs.length;
      const job: SupportAiTicketJobRecord = {
        id: this.deps.ids.uuid(),
        ticketId: SAMPLE_TICKET,
        triggerMessageId: id,
        epoch: 0,
        attempts: 1,
        claimedUntil: new Date(now.getTime() + 60_000),
        dispatchClaimToken: null,
        dueAt: now,
        createdAt: now,
      };
      await service.produce(scope, job);
      const outcome = jobs.at(-1)?.outcome ?? '';
      const because = reasons(input, evidence(), jobs.length > before ? outcome : '', rules, text);
      const reply = posted as string | null;
      if (asked) {
        // A model would write this turn. The rest of the conversation still belongs to it.
        hold = null;
        answers.push({
          action: 'MODEL',
          text: 'این پاسخ را مدل می‌نویسد. در شبیه‌ساز هیچ مدلی صدا زده نمی‌شود.',
          because,
        });
      } else if (hold !== null) answers.push({ action: 'HANDOFF', text: reply ?? '', because });
      else
        answers.push({
          action: reply === null ? 'SILENT' : outcome === 'sent_clarifying' ? 'ASK' : 'ANSWER',
          text: reply ?? '',
          because,
        });
    }
    return answers;
  }
}

function inputsOf(input: OpsSimulation, now: Date, rules: readonly ActiveRule[]): IncidentInputs {
  const hour = 3_600_000;
  const service = (id: string, location: string, account: OwnedService['account'] = null) => ({
    id,
    panel: 'sample-panel',
    product: 'sample-product',
    location,
    label: location === 'de' ? 'DE آلمان' : 'NL هلند',
    account,
  });
  const services =
    input.service === 'TWO_SERVICES'
      ? [service('1', 'de'), service('2', 'nl')]
      : [
          service(
            '1',
            'de',
            input.service === 'EXPIRED' || input.service === 'EXHAUSTED' ? input.service : null,
          ),
        ];
  const updated = new Date(now.getTime() - 2 * hour).toISOString();
  return {
    services,
    gateways: [],
    rules,
    incidents:
      input.incident === 'NONE'
        ? []
        : [
            {
              id: SAMPLE_INCIDENT,
              version: 1,
              targets: [{ kind: 'LOCATION', ref: 'de' }],
              audience: {
                networks: [],
                platform: null,
                apps: [],
                countries: [],
                confirmedAt: updated,
                reviewAt: new Date(
                  now.getTime() + (input.incident === 'OVERDUE' ? -hour : hour),
                ).toISOString(),
              },
              message: 'برای این سرویس اختلال اتصال گزارش شده است. زمان قطعی رفع مشخص نیست.',
              start: updated,
              end: null,
              updated,
              resolved:
                input.incident === 'RESOLVED'
                  ? new Date(now.getTime() - 10 * 60_000).toISOString()
                  : null,
            } as IncidentInputs['incidents'][number],
          ],
  };
}

const OUTCOMES: Readonly<Record<string, string>> = {
  guard_human_requested: 'مشتری پشتیبان خواست.',
  guard_handoff_topic: 'موضوع مالی یا حساس است.',
  guard_account_review: 'وضعیت سرویس یا اختلال باید دستی بررسی شود.',
  guard_repeated_advice: 'راهنمایی تکراری بود.',
  guard_no_progress: 'گفت‌وگو پیش نمی‌رفت.',
  guard_output_policy: 'متن پاسخ با قاعده‌ها سازگار نبود.',
  guard_topic_allowlist: 'این موضوع در فهرست پاسخ خودکار این فروشگاه نیست.',
  no_action: 'مشتری گفت‌وگو را تمام کرد.',
};
function reasons(
  input: OpsSimulation,
  evidence: IncidentInputs,
  outcome: string,
  rules: readonly ActiveRule[],
  text: string,
): string[] {
  const account = evidence.services[0]?.account;
  return [
    ...(OUTCOMES[outcome] === undefined ? [] : [OUTCOMES[outcome]]),
    ...(input.incident === 'NONE'
      ? []
      : [
          {
            ACTIVE: 'یک اختلال فعال ثبت شده است.',
            OVERDUE: 'موعد بازبینی اختلال گذشته است.',
            RESOLVED: 'اختلال رفع شده ثبت شده است.',
          }[input.incident],
        ]),
    ...(account === 'EXPIRED' ? ['زمان سرویس تمام شده است.'] : []),
    ...(account === 'EXHAUSTED' ? ['حجم سرویس تمام شده است.'] : []),
    ...(input.service === 'STALE_USAGE' ? ['آمار مصرف تازه نیست و ملاک قرار نگرفت.'] : []),
    ...(input.service === 'TWO_SERVICES' ? ['مشتری دو سرویس دارد.'] : []),
    ...(text !== '' && rules.length > 0 ? [`${String(rules.length)} دستور فعال بررسی شد.`] : []),
  ];
}
