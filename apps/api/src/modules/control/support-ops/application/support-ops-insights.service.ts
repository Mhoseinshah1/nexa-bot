import {
  supportKnowledgeVersionRefsSchema,
  type ActorContext,
  type Clock,
  type OpsReport,
  type OpsWhy,
  type PermissionKey,
  type SupportThreadChannel,
  type TenantContext,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { DrizzleSupportOpsInsightsRepository } from '../infrastructure/drizzle-support-ops-insights.repository.js';
import type { DrizzleSupportOpsRepository } from '../infrastructure/drizzle-support-ops.repository.js';

const VIEW = 'support_instructions.view' satisfies PermissionKey;
const DAY = 86_400_000;

/** The report and «چرا این جواب رو دادی؟»: recorded facts only, and plain words where none exist. */
export class SupportOpsInsightsService {
  constructor(
    private readonly deps: {
      readonly repository: DrizzleSupportOpsInsightsRepository;
      readonly ops: Pick<DrizzleSupportOpsRepository, 'topics'>;
      readonly guard: PermissionGuard;
      readonly clock: Clock;
    },
  ) {}

  async report(scope: TenantContext, actor: ActorContext, days: number): Promise<OpsReport> {
    await this.deps.guard.check(scope, actor, VIEW);
    const to = this.deps.clock.now();
    const from = new Date(to.getTime() - days * DAY);
    const [topics, channels, totals] = await Promise.all([
      this.deps.ops.topics(scope, from, to),
      this.deps.repository.channels(scope, from, to),
      this.deps.repository.totals(scope, from, to),
    ]);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      topics: topics.topics,
      channels,
      ...totals,
      sample: topics.conversations,
    };
  }

  async why(
    scope: TenantContext,
    actor: ActorContext,
    channel: SupportThreadChannel,
    thread: string,
  ): Promise<OpsWhy> {
    await this.deps.guard.check(scope, actor, VIEW);
    await this.deps.guard.check(
      scope,
      actor,
      channel === 'BUSINESS' ? 'business_chats.view' : 'tickets.view',
    );
    const row = await this.deps.repository.lastDecision(scope, channel, thread);
    if (row === null)
      return {
        found: false,
        decision: null,
        topic: null,
        outcome: null,
        reason: null,
        incidents: [],
        instructions: [],
        knowledge: [],
        provider: false,
        at: null,
        note: 'برای این گفت‌وگو تصمیم خودکاری ثبت نشده است.',
      };
    const at = new Date(row.at);
    const parsed = supportKnowledgeVersionRefsSchema.safeParse(row.versions);
    const refs = (parsed.success ? parsed.data : []).filter((ref) => ref.source === 'KNOWLEDGE');
    const [titles, instructions] = await Promise.all([
      this.deps.repository.articleTitles(
        scope,
        refs.map((ref) => ref.id),
      ),
      this.deps.repository.instructionsAt(scope, at),
    ]);
    return {
      found: true,
      decision: row.decision,
      topic: row.topic,
      outcome: row.outcome,
      reason: row.reason,
      incidents: row.incidents,
      instructions,
      knowledge: refs.flatMap((ref) => {
        const title = titles.get(ref.id);
        return title === undefined ? [] : [{ id: ref.id, title, version: ref.version }];
      }),
      provider: row.provider !== null,
      at: at.toISOString(),
      note:
        row.provider === null
          ? 'این تصمیم با قاعده‌های ثبت‌شده گرفته شده و مدل در آن نقشی نداشته است.'
          : 'منابع بالا همان‌هایی هستند که هنگام پاسخ در اختیار مدل بودند. دلیل درونی مدل ثبت نمی‌شود و قابل بازگویی نیست.',
    };
  }
}
