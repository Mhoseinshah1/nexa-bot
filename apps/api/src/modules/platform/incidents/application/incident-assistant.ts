import { unsafeIncidentText } from '../../../commerce/support-context/domain/incident-evidence.js';
import type { IncidentMessages } from '../../../commerce/support-context/domain/incident-messages.js';
import {
  assistantTurnSchema,
  assistantAudienceSchema,
  errors,
  PLATFORM_ERROR_CODES,
  type ActorContext,
  type AssistantReply,
  type AssistantTurn,
  type AssistantAudience,
  type IdGenerator,
  type IdempotencyStore,
  type IncidentTarget,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../access/application/authorized-mutation.js';
import { hashRequest } from '../../idempotency/infrastructure/drizzle-idempotency-store.js';
import { rememberOnce } from '../../idempotency/application/remember-once.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { ScopeActivityReader } from '../../system/application/record-ping.service.js';
import { answerScope } from '../../../commerce/support-context/domain/answer-scope.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';
import { knowledgePlatformInText } from '../../../commerce/support-context/domain/knowledge-relevance.js';
import { detectSensitive } from '../../../control/support-knowledge/domain/scrubber.js';
import type { DrizzleIncidentRepository } from '../infrastructure/drizzle-incident.repository.js';
import type { IncidentRecord } from './ports.js';
import {
  INCIDENTS_VIEW,
  INCIDENTS_MANAGE,
  type IncidentInput,
  type IncidentService,
} from './incident.service.js';

interface Dependencies extends AuthorizedMutationDeps {
  readonly incidentMessages: IncidentMessages;
  readonly repository: Pick<
    DrizzleIncidentRepository,
    | 'assistantStore'
    | 'assistantHistory'
    | 'assistantTargets'
    | 'assistantScopeLock'
    | 'find'
    | 'effects'
  >;
  readonly incidents: Pick<IncidentService, 'create' | 'update' | 'resolve' | 'cancel'>;
  readonly ids: IdGenerator;
  readonly idempotency: IdempotencyStore;
  readonly settings: Pick<SettingsResolver, 'valueOf'>;
  readonly scopeActivity: ScopeActivityReader;
}
type Change = 'CREATE' | 'EDIT' | 'RESOLVE' | 'CANCEL' | 'REOPEN';
type Preview = {
  action: Change;
  id: string | null;
  version: number;
  expiresAt: string;
  fields: IncidentInput;
  targetLabels: string[];
};
type Store = { name: string; zone: string };
type TargetOption = Awaited<ReturnType<Dependencies['repository']['assistantTargets']>>[number];
const actionLabels: Record<Change, string> = {
  CREATE: 'ثبت مشکل',
  EDIT: 'به‌روزرسانی',
  RESOLVE: 'ثبت رفع',
  CANCEL: 'لغو برنامه',
  REOPEN: 'ثبت بازگشت مشکل',
};
const statuses = {
  ACTIVE: 'باز',
  RESOLVED: 'رفع شده',
  SCHEDULED: 'برنامه‌ریزی شده',
  CANCELLED: 'لغو شده',
};
// Split before intent and target extraction. Never treat a private note as part of the
// public message or as a command simply because its whitespace differs.
function splitFields(raw: string) {
  const text = raw
    .normalize('NFKC')
    .replace(/[يى]/gu, 'ی')
    .replace(/ك/gu, 'ک')
    .replace(/[\u200b-\u200f\ufeff]/gu, ' ');
  const parts = text.split(/(متن\s*عمومی|یادداشت\s*داخلی)\s*[:：]?\s*/gu);
  const command = parts.shift()!.trim();
  let custom: string | undefined, note: string | undefined;
  while (parts.length) {
    const label = parts.shift()!,
      value = parts.shift()?.trim();
    if (!value || value.length > 900) return null;
    if (label.startsWith('متن')) {
      if (custom || note || /یادداشت|داخلی|محرمانه|\n/u.test(value)) return null;
      custom = value;
    } else {
      if (note) return null;
      note = value;
    }
  }
  return { command, custom, note };
}

const minutes = 60_000;
const stale = () =>
  errors.conflict('support_ai.proposal_stale', 'The proposal has expired or changed. Ask again.');
const forbidden = () =>
  errors.permissionDenied(PLATFORM_ERROR_CODES.PERMISSION_DENIED, 'Assistant unavailable.');
const labelOf = (candidate: TargetOption) =>
  [candidate.label, candidate.parent].filter(Boolean).join(' · ');
const reference = (incident: IncidentRecord) => incident.id.slice(-8);
const normalized = (value: string) =>
  normalizePersian(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const matches = (search: string, value: string) =>
  (' ' + search + ' ').includes(' ' + normalized(value) + ' ');
function time(store: Store, date: string | Date | null) {
  if (!date) return '—';
  return new Intl.DateTimeFormat('fa-IR', {
    timeZone: store.zone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(date));
}

function historyLine(row: IncidentRecord, store: Store, now: Date) {
  const review = row.supportAudience?.reviewAt;
  const due = row.status === 'ACTIVE' && review && Date.parse(review) <= now.getTime();
  return [
    row.title + ' · ' + statuses[row.status] + ' · #' + reference(row) + ' · نسخه ' + row.version,
    'شروع ' + time(store, row.startedAt ?? row.scheduledStartAt),
    row.resolvedAt ? 'پایان ' + time(store, row.resolvedAt) : '',
    row.supportAudience ? 'تأیید ' + time(store, row.supportAudience.confirmedAt) : '',
    row.status === 'ACTIVE' && review
      ? (due ? 'نیاز به تأیید تازه از ' : 'بازبینی ') + time(store, review)
      : '',
  ]
    .filter(Boolean)
    .join('  ');
}

function intentOf(q: string) {
  if (/حل نشد|رفع نشد|حل نشده|رفع نشده|هنوز مشکل|هنوز اختلال/.test(q)) return 'EDIT';
  if (/برگشت|دوباره.*(مشکل|اختلال|قطعی)|عود کرد/u.test(q)) return 'REOPEN';
  if (/لغو کن|کنسل کن/u.test(q)) return 'CANCEL';
  if (/بخشی|جزئی|جزیی|بعضی.*(رفع شد|حل شد)|فقط.*(مونده|مانده)/u.test(q)) return 'PARTIAL';
  if (/حل شد|رفع شد|درست شد|ببند|حلش کرد|رفعش کرد|hal shod/u.test(q)) return 'RESOLVE';
  if (
    /خلاصه|تاریخچه|تغییرات|چه خبر|گزارش|چه شد|وضعیت|پیگیری|لیست|موارد باز|کدوم|چه مشکل|مشکلات باز|نمایش/u.test(
      q,
    )
  )
    return 'LIST';
  if (/ویرایش|محدود|فقط|بازبینی|یاداوری|تایید مجدد|تمدید|متن عمومی|تغییر بده|ادامه دارد/u.test(q))
    return 'EDIT';
  return /مشکل|قطعی|اختلال|قطع شدن|وصل نمیش|moshkel|ghati/u.test(q) ? 'CREATE' : 'HELP';
}
function reviewDelay(q: string) {
  const duration = q.match(
    /(\d{1,3}|یک|یه|نیم|دو)\s*(دقیقه|ساعت)\s*(بعد|دیگه|دیگر|اینده|بازبینی)/u,
  );
  if (!duration) return 60;
  const value = duration[1] === 'دو' ? 2 : duration[1] === 'نیم' ? 0.5 : Number(duration[1]) || 1;
  return Math.min(24 * 60, Math.max(5, value * (duration[2] === 'ساعت' ? 60 : 1)));
}
function audienceFor(q: string, now: Date, prior?: AssistantAudience | null) {
  const scope = answerScope(q);
  // A change to one dimension must not broaden any other restriction.
  return assistantAudienceSchema.parse({
    countries: scope.countries.length ? scope.countries : (prior?.countries ?? []),
    networks: scope.networks.length
      ? scope.networks
      : /(?:همه|تمام) اپراتور/u.test(q)
        ? []
        : (prior?.networks ?? []),
    apps: scope.apps.length
      ? scope.apps
      : /(?:همه|تمام) برنامه/u.test(q)
        ? []
        : (prior?.apps ?? []),
    platform:
      knowledgePlatformInText(q) ??
      (/(?:همه|تمام) (?:دستگاه|سیستم ?عامل)/u.test(q) ? null : (prior?.platform ?? null)),
    confirmedAt: now.toISOString(),
    reviewAt: new Date(now.getTime() + reviewDelay(q) * minutes).toISOString(),
  });
}
function candidateMatch(q: string, options: TargetOption[]) {
  const country = answerScope(q).countries;
  return options.filter(
    (o) =>
      matches(q, o.label) ||
      country.some(
        (c) => answerScope(o.label).countries.includes(c) || o.label.toUpperCase() === c,
      ),
  );
}
function sameMembers(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function previewText(p: Preview, store: Store, now: Date, opened: Date | null) {
  const a = p.fields.supportAudience;
  const closing = p.action === 'RESOLVE' || p.action === 'CANCEL';
  const scope = [
    ...p.targetLabels,
    ...(a?.countries ?? []),
    ...(a?.networks ?? []),
    ...(a?.apps ?? []),
    a?.platform,
  ]
    .filter(Boolean)
    .join('، ');
  return [
    'پیش‌نمایش ' + actionLabels[p.action] + ' · ' + p.fields.title,
    p.id ? 'شناسه #' + p.id.slice(-8) + ' · نسخه ' + p.version : '',
    'دامنه ' + (scope || 'همه سرویس‌ها'),
    'شروع ' + time(store, opened ?? now) + (closing ? ' · پایان پس از تأیید' : ''),
    'متن عمومی\n' +
      (closing
        ? 'اعلان فعال برداشته می‌شود. هیچ پیام همگانی ارسال نمی‌شود.'
        : (p.fields.customerMessage ?? 'ندارد')),
    'یادداشت داخلی\n' + (p.fields.description || 'ندارد'),
    !closing && a ? 'بازبینی ' + time(store, a.reviewAt) : '',
    'فروش و ارسال همگانی تغییری نمی‌کنند. این پیشنهاد پنج دقیقه اعتبار دارد.',
  ]
    .filter(Boolean)
    .join('\n');
}

// Management is a closed set of proposals. A customer transcript or provider response cannot
// supply a command, an actor, a target list, a permission or an approval.
export class IncidentAssistant {
  constructor(private readonly deps: Dependencies) {}
  private async allowed(scope: TenantContext, actor: ActorContext, tx?: TransactionScope) {
    if (
      !actor.id ||
      !(
        (actor.type === 'WEB_ADMIN' && actor.surface === 'WEB') ||
        (actor.type === 'TELEGRAM_ADMIN' && actor.surface === 'TELEGRAM')
      )
    )
      throw forbidden();
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW, tx);
    await this.deps.guard.check(scope, actor, 'support_ai.assist', tx);
    if (!(await this.deps.settings.valueOf<boolean>(scope, 'support.ai.admin_chat_enabled', tx)))
      throw forbidden();
    if (tx && !(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw forbidden();
  }

  async overview(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, INCIDENTS_VIEW);
    await this.deps.guard.check(scope, actor, 'support_ai.assist');
    const store = await this.deps.repository.assistantStore(scope);
    if (!store) throw forbidden();
    const enabled = await this.enabled(scope);
    const items = enabled ? await this.deps.repository.assistantHistory(scope, false) : [];
    const now = this.deps.clock.now().getTime();
    return {
      tenantId: scope.tenantId,
      store: store.name,
      enabled,
      reviewDue: items.filter(
        (i) =>
          i.status === 'ACTIVE' &&
          i.supportAudience &&
          Date.parse(i.supportAudience.reviewAt) <= now,
      ).length,
    };
  }

  async enabled(scope: TenantContext) {
    return this.deps.settings.valueOf<boolean>(scope, 'support.ai.admin_chat_enabled');
  }

  async telegram(
    scope: TenantContext,
    actor: ActorContext,
    command: { token: string | null; text: string; choose: boolean },
  ) {
    if (actor.type !== 'TELEGRAM_ADMIN') throw forbidden();
    let turn: AssistantTurn = { kind: 'ASK', text: command.text || 'help' };
    if (command.token !== null) {
      if (command.choose) {
        await this.allowed(scope, actor);
        const choice = await this.deps.idempotency.find<{ expires: number; turn: AssistantTurn }>(
          scope,
          actor.surface,
          'assistant:choice:' + command.token,
          this.proof(scope, actor, command.token),
        );
        if (!choice || choice.result.expires <= this.deps.clock.now().getTime()) throw stale();
        turn = choice.result.turn;
      } else turn = { kind: 'CONFIRM', token: command.token };
    }
    const result = await this.turn(scope, actor, turn);
    if (turn.kind !== 'ASK' || !result.choices?.length) return result;
    const { text } = turn;
    const choices = result.choices;
    const mapped = await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_MANAGE,
      { action: 'incident.assistant.options', entityType: 'Incident', entityId: null },
      async (tx) => {
        await this.allowed(scope, actor, tx);
        const buttons = [];
        for (const option of choices) {
          const token = this.deps.ids.uuid();
          await rememberOnce(
            this.deps.idempotency,
            scope,
            actor.surface,
            'assistant:choice:' + token,
            this.proof(scope, actor, token),
            {
              expires: this.deps.clock.now().getTime() + 5 * minutes,
              turn: { kind: 'ASK', text, selectedId: option.id },
            },
            tx,
          );
          buttons.push({ label: option.label.slice(0, 60), id: token });
        }
        return buttons;
      },
    );
    return { ...result, choices: mapped };
  }

  private proof(scope: TenantContext, actor: ActorContext, token: string) {
    return hashRequest({
      op: 'incident.assistant',
      tenant: scope.tenantId,
      actor: actor.id,
      surface: actor.surface,
      token,
    });
  }

  async turn(
    scope: TenantContext,
    actor: ActorContext,
    raw: AssistantTurn,
  ): Promise<AssistantReply> {
    const turn = assistantTurnSchema.parse(raw);
    await this.allowed(scope, actor);
    const store = await this.deps.repository.assistantStore(scope);
    if (!store) throw forbidden();
    const say = (
      text: string,
      extra?: Partial<Pick<AssistantReply, 'proposal' | 'choices'>>,
    ): AssistantReply => ({ store: store.name, text, ...extra });
    if (turn.kind === 'CONFIRM') {
      await this.deps.guard.check(scope, actor, INCIDENTS_MANAGE);
      const old = await this.deps.idempotency.find<Preview>(
        scope,
        actor.surface,
        'assistant:preview:' + turn.token,
        this.proof(scope, actor, turn.token),
      );
      if (!old) throw stale();
      const p = old.result;
      if (Date.parse(p.expiresAt) <= this.deps.clock.now().getTime()) throw stale();
      const saved = await this.apply(scope, actor, p, turn.token);
      return say('ثبت شد.\n' + historyLine(saved, store, this.deps.clock.now()));
    }
    const now = this.deps.clock.now();
    const parsed = splitFields(turn.text);
    if (!parsed) return say('متن عمومی و یادداشت داخلی را جدا و به همین ترتیب بنویسید.');
    const { command: commandText, note, custom } = parsed;
    const q = normalized(commandText);
    const requested = intentOf(q);
    const intent = requested === 'HELP' && (custom || note) ? 'EDIT' : requested;
    if (
      /(توقف|بستن|قطع|تغییر) فروش|فروش.*(ببند|متوقف)|همگانی|تسویه|بازپرداخت|ارسال پیام|خاموش کن|حذف کن/u.test(
        q,
      )
    )
      return say(
        'از این گفت‌وگو فقط رخداد را مدیریت می‌کنم. فروش، امور مالی و اطلاع‌رسانی مسیر جداگانه دارند.',
      );
    if (intent === 'HELP')
      return say(
        (actor.surface === 'TELEGRAM'
          ? '/assistant مشکلات باز\n/assistant سرورهای آلمان مشکل دارند\n'
          : '') +
          'می‌توانید بگویید «سرویس‌های آلمان مشکل اتصال دارند»، «مشکلات باز را نشان بده» یا «همان مشکل یک ساعت پیش حل شد». برای تغییر، اول پیشنهاد را بررسی و تأیید کنید.',
      );
    const history = intent === 'REOPEN' || (intent === 'LIST' && !/باز|فعال/u.test(q));
    const rows = await this.deps.repository.assistantHistory(scope, history);
    if (intent === 'LIST') {
      const limit = actor.surface === 'TELEGRAM' ? 7 : 30;
      const named = rows.filter((r) => q.includes(reference(r)));
      const list = named.length ? named : rows;
      return say(
        list.length
          ? [
              ...list.slice(0, limit).map((r) => historyLine(r, store, now)),
              list.length > limit ? 'برای مشاهدهٔ بقیه، فهرست رخدادها را باز کنید.' : '',
            ]
              .filter(Boolean)
              .join('\n\n')
          : 'موردی پیدا نشد.',
      );
    }
    await this.deps.guard.check(scope, actor, INCIDENTS_MANAGE);
    if (
      // Our own «#code» may be eight digits. That is not private data.
      detectSensitive(turn.text.replace(/#[0-9a-f]{8}(?![0-9a-z])/giu, ' ')).length ||
      /https?:|@|[<>]|رمز عبور|کد ورود|توکن|لینک خصوصی/u.test(turn.text)
    )
      return say('لطفاً مشکل را بدون اطلاعات خصوصی، لینک یا شناسهٔ مشتری توضیح دهید.');
    if (turn.text.includes('؟') || turn.text.includes('?'))
      return say('برای بررسی وضعیت، «مشکلات باز» را بفرستید. تغییر نیاز به دستور روشن دارد.');
    const country = answerScope(q).countries;
    const wantsGateway = /درگاه|gateway/u.test(q);
    const kind = wantsGateway
      ? 'GATEWAY'
      : /محصول|پلن/u.test(q)
        ? 'PRODUCT'
        : /پنل/u.test(q)
          ? 'PANEL'
          : 'LOCATION';
    const targets = await this.deps.repository.assistantTargets(scope, kind);
    const remaining =
      intent === 'PARTIAL'
        ? /(?:فقط|محدود به) (.+?) (?:باقی )?(?:مونده|مانده|مشکل دارد|مشکل داره|قطع است|قطعه)/u.exec(
            q,
          )?.[1]
        : undefined;
    const options = candidateMatch(remaining ?? q, targets);
    const selected = turn.selectedId;
    const tagged = commandText.match(/#([^\s،؛]+)/u)?.[1]?.toLowerCase();
    const matchesById = rows.filter((r) =>
      selected && intent !== 'CREATE'
        ? r.id === selected
        : tagged
          ? reference(r) === tagged
          : q.split(' ').includes(reference(r)),
    );
    if (
      intent !== 'CREATE' &&
      (selected || commandText.includes('#')) &&
      (matchesById.length !== 1 || (tagged && reference(matchesById[0]!) !== tagged))
    )
      throw stale();
    const relevant = rows.filter((r) =>
      intent === 'REOPEN'
        ? r.status === 'RESOLVED'
        : intent === 'CANCEL'
          ? r.status === 'SCHEDULED'
          : r.status === 'ACTIVE',
    );
    if (intent !== 'CREATE' && matchesById.some((r) => !relevant.includes(r))) throw stale();
    let candidates = matchesById.length
      ? relevant.filter((r) => matchesById.includes(r))
      : relevant.filter(
          (r) =>
            (!country.length ||
              country.some(
                (c) =>
                  r.supportAudience?.countries.includes(c) ||
                  answerScope(r.title).countries.includes(c),
              )) &&
            (!wantsGateway || r.targets.some((t) => t.kind === 'GATEWAY')) &&
            (!options.length ||
              r.targets.some((t) => options.some((o) => o.kind === t.kind && o.id === t.ref))),
        );
    if (intent !== 'CREATE' && !matchesById.length && /ساعت پیش|ساعت قبل/u.test(q)) {
      const hours = Number(q.match(/(\d+) ساعت/u)?.[1] ?? 1);
      const near = candidates.filter(
        (r) =>
          Math.abs(now.getTime() - (r.startedAt ?? r.createdAt).getTime() - hours * 60 * minutes) <=
          30 * minutes,
      );
      if (near.length || candidates.length === 1) candidates = near;
    }
    if (intent === 'CREATE' && candidates.length && options.length && !/جدید|دیگر/u.test(q))
      return say(
        'مورد مشابهی باز است. برای تغییر، شناسه و دستور ویرایش را بفرستید.\n' +
          candidates
            .slice(0, 5)
            .map((r) => historyLine(r, store, now))
            .join('\n'),
      );
    if (intent !== 'CREATE' && (!candidates.length || (rows.length > 100 && !matchesById.length)))
      return say('مورد مشخصی پیدا نکردم. شناسه را از فهرست رخدادها همراه درخواست بفرستید.');
    if (intent !== 'CREATE' && candidates.length > 1)
      return say('منظورتان کدام رخداد است؟', {
        choices: candidates.slice(0, 10).map((r) => ({
          id: r.id,
          label: r.title + ' · #' + reference(r) + ' · ' + time(store, r.startedAt),
        })),
      });
    const old = intent === 'CREATE' ? null : candidates[0]!;
    if (old && (old.stopSales || (await this.deps.repository.effects(scope, old.id)).length))
      return say('این رخداد اثر عملیاتی دارد. لطفاً از مدیریت رخدادها بررسی کنید.');
    if (intent === 'PARTIAL' && !remaining)
      return say('برای رفع جزئی، مشخص کنید مشکل فقط در کدام موقعیت یا اپراتور باقی مانده است.');
    const action: Change = intent === 'PARTIAL' ? 'EDIT' : intent;
    const closing = action === 'RESOLVE' || action === 'CANCEL';
    const changingTarget =
      action === 'CREATE' ||
      (action === 'EDIT' && /محدود|فقط|تغییر موقعیت/u.test(q) && options.length > 0);
    let selectedTargets = old?.targets ?? [];
    let labels = old ? [old.title] : [];
    if (changingTarget) {
      const chosenTarget = action === 'CREATE' ? selected : undefined;
      let found = chosenTarget
        ? targets.filter((t) => t.id === chosenTarget && (!options.length || options.includes(t)))
        : options;
      if (chosenTarget && !found.length) throw stale();
      if (action !== 'CREATE' && found.length > 1 && !/همه|تمام/u.test(q))
        return say('نام دقیق یک موقعیت را کنار شناسهٔ رخداد بنویسید.');
      if (
        !found.length &&
        targets.length &&
        action === 'CREATE' &&
        !country.length &&
        !wantsGateway
      )
        found = targets.slice(0, 10);
      if (!found.length)
        return say(
          'موقعیت، محصول، پنل یا درگاه معتبری پیدا نکردم. نام دقیق مورد پیکربندی‌شده را بفرستید.',
        );
      if ((found.length > 1 && !/همه|تمام/u.test(q)) || (!selected && !options.length)) {
        return say(
          'دامنه را انتخاب کنید. اگر همهٔ موارد مدنظر است نام آن‌ها را با «همه» بفرستید.',
          {
            choices: found
              .filter((o) => o.kind !== 'GATEWAY')
              .slice(0, 10)
              .map((o) => ({ id: o.id, label: labelOf(o) })),
          },
        );
      }
      if (found.length > 50 || targets.length > 500)
        return say('دامنه را محدودتر کنید یا از مدیریت رخدادها استفاده کنید.');
      selectedTargets = found.map((o) => ({ kind: o.kind, ref: o.id }));
      labels = found.map(labelOf);
    }
    if (!selectedTargets.length && !closing)
      return say('دامنه باید مشخص باشد. موقعیت یا نام درگاه را انتخاب کنید.');
    const previous = old?.supportAudience;
    const a = audienceFor(remaining ?? q, now, previous);
    const changedAudience =
      !sameMembers(a.networks, previous?.networks ?? []) ||
      !sameMembers(a.apps, previous?.apps ?? []) ||
      !sameMembers(a.countries, previous?.countries ?? []) ||
      a.platform !== (previous?.platform ?? null);
    // resolve/cancel operate on the whole row. A narrower utterance must never
    // manufacture a preview that implies only part of that row will be closed.
    if (
      closing &&
      (changedAudience ||
        /فقط|تنها|برخی|بعضی|به جز|غیر از|محدود/u.test(q) ||
        (wantsGateway && !selectedTargets.some((t) => t.kind === 'GATEWAY')) ||
        (options.length &&
          !selectedTargets.every((t) => options.some((o) => o.kind === t.kind && o.id === t.ref))))
    )
      return say(
        'برای رفع جزئی بگویید کدام بخش هنوز مشکل دارد، مثلاً «رفع جزئی، فقط همراه اول مونده». برای بستن کل رخداد، شناسه و «حل شد» را بفرستید.',
      );
    if (intent === 'PARTIAL') {
      const within = (next: readonly string[], prior: readonly string[] = []) =>
        !prior.length || (next.length > 0 && next.every((item) => prior.includes(item)));
      const narrowed = changedAudience || selectedTargets.length < (old?.targets.length ?? 0);
      if (
        !narrowed ||
        !within(a.networks, previous?.networks) ||
        !within(a.apps, previous?.apps) ||
        !within(a.countries, previous?.countries) ||
        (previous?.platform && a.platform !== previous.platform) ||
        (old?.targets.length &&
          selectedTargets.some((t) => !old.targets.some((o) => sameTarget(t, o))))
      )
        return say('کدام بخش از دامنهٔ همین رخداد هنوز مشکل دارد؟');
    }
    const title = (
      changingTarget
        ? (wantsGateway ? 'اختلال درگاه ' : 'اختلال اتصال ') + labels.join('، ')
        : old!.title
    ).slice(0, 150);
    if (custom && (unsafeIncidentText(custom) || /کارت|پرداخت کنید/u.test(custom)))
      return say('متن عمومی نباید زمان رفع، خبر رفع یا درخواست اطلاعات خصوصی داشته باشد.');
    const fields: IncidentInput = {
      kind: old?.kind ?? 'INCIDENT',
      severity: old?.severity ?? 'MAJOR',
      title,
      description:
        note ??
        (action === 'REOPEN'
          ? 'بازگشت رخداد #' + reference(old!)
          : (old?.description ?? 'گزارش مدیر، در دست بررسی')),
      customerMessage: selectedTargets.some((t) => t.kind === 'GATEWAY')
        ? this.deps.incidentMessages.GATEWAY_PUBLIC_NOTICE
        : (custom ??
          (action === 'EDIT' ? old?.customerMessage : null) ??
          this.deps.incidentMessages.DEFAULT_INCIDENT_MESSAGE),
      stopSales: false,
      adminBanner: old?.adminBanner ?? true,
      targets: selectedTargets,
      scheduledStartAt: null,
      scheduledEndAt: action === 'EDIT' ? (old?.scheduledEndAt?.toISOString() ?? null) : null,
      supportAudience: closing ? (previous ?? null) : a,
    };
    const preview: Preview = {
      action,
      id: old?.id ?? null,
      version: old?.version ?? 0,
      expiresAt: new Date(now.getTime() + 5 * minutes).toISOString(),
      fields,
      targetLabels: labels,
    };
    const token = this.deps.ids.uuid();
    const text = previewText(
      preview,
      store,
      now,
      action === 'REOPEN' ? null : (old?.startedAt ?? old?.scheduledStartAt ?? null),
    );
    if (text.length > 3500)
      return say('متن پیش‌نمایش طولانی است. برای بررسی کامل، صفحهٔ رخداد را باز کنید.');
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_MANAGE,
      { action: 'incident.assistant.preview', entityType: 'Incident', entityId: preview.id },
      async (tx) => {
        await this.allowed(scope, actor, tx);
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          'assistant:preview:' + token,
          this.proof(scope, actor, token),
          preview,
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'incident.assistant.preview',
            entityType: 'Incident',
            entityId: preview.id,
            before: null,
            after: { action, version: preview.version },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
    return say(text, { proposal: { token, expiresAt: preview.expiresAt } });
  }

  private async apply(scope: TenantContext, actor: ActorContext, p: Preview, token: string) {
    const command = { idempotencyKey: 'assistant:apply:' + token, expectedVersion: p.version };
    const create = p.action === 'CREATE' || p.action === 'REOPEN';
    const verify = async (tx: TransactionScope) => {
      await this.deps.repository.assistantScopeLock(scope, tx);
      await this.allowed(scope, actor, tx);
      await this.deps.guard.check(scope, actor, INCIDENTS_MANAGE, tx);
      if (Date.parse(p.expiresAt) <= this.deps.clock.now().getTime()) throw stale();
      if (p.id) {
        const row = await this.deps.repository.find(scope, p.id, tx);
        if (!row || row.version !== p.version || row.stopSales) throw stale();
      }
      if (create) {
        const active = await this.deps.repository.assistantHistory(scope, false, tx);
        if (
          active.length > 100 ||
          active.some(
            (row) =>
              row.status === 'ACTIVE' &&
              row.title === p.fields.title &&
              row.targets.some((t) => p.fields.targets.some((target) => sameTarget(t, target))),
          )
        )
          throw stale();
        const kind = p.fields.targets[0]?.kind;
        if (!kind) throw stale();
        const current = await this.deps.repository.assistantTargets(scope, kind, tx);
        if (
          !p.fields.targets.every((t, i) =>
            current.some(
              (o) =>
                o.kind === t.kind &&
                o.id === t.ref &&
                (p.action === 'REOPEN' || labelOf(o) === p.targetLabels[i]),
            ),
          )
        )
          throw stale();
      }
      if (Date.parse(p.expiresAt) <= this.deps.clock.now().getTime()) throw stale();
    };
    const svc = this.deps.incidents;
    const result = create
      ? await svc.create(
          scope,
          actor,
          { ...p.fields, idempotencyKey: command.idempotencyKey },
          verify,
        )
      : p.action === 'EDIT'
        ? await svc.update(scope, actor, p.id!, { ...p.fields, ...command }, verify)
        : p.action === 'CANCEL'
          ? await svc.cancel(scope, actor, p.id!, command, verify)
          : await svc.resolve(scope, actor, p.id!, command, verify);
    return result.incident;
  }
}
function sameTarget(a: IncidentTarget, b: IncidentTarget) {
  return a.kind === b.kind && a.ref === b.ref;
}
