import { randomBytes } from 'node:crypto';
import type {
  ActorContext,
  BotInstanceId,
  ServiceBlockChange,
  TenantContext,
} from '@nexa/contracts';
import type { RestrictionLocale } from './deps.js';
import type { ServiceBlocksService } from '../../../modules/commerce/provisioning/application/service-blocks.service.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import { inlineLabel } from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { BotRuntime, CustomerRecord } from '../bot-runtime.js';
import { SERVICE_BLOCKS_CALLBACK_PREFIX } from './callbacks.js';
import { plainReply, toastReply, type PendingReply } from './replies.js';
import { backToServiceButton, openServiceCard, ownedService } from './service-card-flow.js';

type Snapshot = Extract<Awaited<ReturnType<ServiceBlocksService['access']>>, { state: unknown }>;
type Draft = {
  revision: string;
  snapshot: Snapshot;
  fetchedAt: number;
  changes: readonly ServiceBlockChange[];
  saving?: true;
  confirmedChange?: true;
  notice?: string;
};

const revision = () => randomBytes(8).toString('base64url');
const number = new Intl.NumberFormat('fa-IR');

function alert(
  key: NonNullable<PendingReply['toast']>['key'],
  values: PendingReply['values'] = {},
): PendingReply {
  return { ...toastReply(key), toast: { key, values, showAlert: true } };
}

function remaining(draft: Draft, key: string, now: number): number {
  const cooldown = draft.snapshot.state.cooldown;
  if (!Object.hasOwn(cooldown ?? {}, key)) return 0;
  return Math.max(
    0,
    (cooldown?.[key] ?? 0) - Math.max(0, Math.floor((now - draft.fetchedAt) / 1000)),
  );
}

function locked(draft: Draft, key: string, now: number): boolean {
  return draft.snapshot.state.inherited.includes(key) || remaining(draft, key, now) > 0;
}

function editableChanges(draft: Draft, now: number): ServiceBlockChange[] {
  const available = new Set(draft.snapshot.categories.map(({ key }) => key));
  return draft.changes.filter(
    ({ category }) => available.has(category) && !locked(draft, category, now),
  );
}

function renderDraft(
  draft: Draft,
  prefix: string,
  now: number,
  locale: RestrictionLocale,
): PendingReply {
  const data = (action: string | number) => `${prefix}.d.${draft.revision}.${action}`;
  const { categories, state } = draft.snapshot;
  const details = draft.notice === undefined ? [] : [draft.notice];
  const cooldowns: string[] = [];
  const inheritedLabels: string[] = [];
  const pending = new Map(draft.changes.map(({ category, blocked }) => [category, blocked]));
  const buttons: CustomerButton[] = categories.map(({ key, name }, index) => {
    const label = locale.categoryName(key, name);
    const seconds = remaining(draft, key, now);
    const inherited = state.inherited.includes(key);
    const disabled = inherited || seconds > 0;
    const blocked =
      inherited ||
      (disabled
        ? state.effective.includes(key)
        : (pending.get(key) ?? state.effective.includes(key)));
    if (inherited) inheritedLabels.push(label);
    if (seconds > 0) cooldowns.push(`• ${label}: ${locale.duration(seconds)}`);
    return {
      ...inlineLabel(
        disabled
          ? 'service.blocks_inherited'
          : blocked
            ? 'service.blocks_blocked'
            : 'service.blocks_allowed',
        { name: disabled ? `${blocked ? '🔴' : '🟢'}${inherited ? '🔐' : '🔒'} ${label}` : label },
      ),
      data: data(index),
      row: Math.floor(index / 2),
      derivedStyle: disabled ? 'default' : blocked ? 'danger' : 'success',
    };
  });
  if (inheritedLabels.length > 0) {
    details.push(
      `🔐 ${locale.copy.inherited}\n${inheritedLabels.map((label) => `• ${label}`).join('\n')}`,
    );
  }
  if (cooldowns.length > 0) {
    details.push([locale.copy.cooldownHeading, ...cooldowns].join('\n'));
  }
  const hasUnavailableChanges = editableChanges(draft, now).length !== draft.changes.length;
  const save = draft.changes.length > 0 && !hasUnavailableChanges;
  if (hasUnavailableChanges) {
    buttons.push({ ...inlineLabel('service.blocks_discard_locked'), data: data('x') });
  }
  buttons.push(
    {
      ...inlineLabel('service.blocks_save', { count: number.format(draft.changes.length) }),
      data: data(save ? 's' : 'n'),
      ...(save ? {} : { derivedStyle: 'default' as const }),
    },
    { ...inlineLabel('service.blocks_cancel'), data: data('c') },
    { ...inlineLabel('service.blocks_back'), data: data('b') },
  );
  return {
    key:
      draft.confirmedChange === true ? 'bot.service.blocks_changed' : 'bot.service.blocks_screen',
    values: { details: details.length === 0 ? '' : `\n\n${details.join('\n\n')}` },
    buttons,
    orderId: null,
  };
}

export async function serviceBlocks(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customer: CustomerRecord,
  target: string,
  origin: { botInstanceId: BotInstanceId; messageId: number },
): Promise<PendingReply> {
  const [id = '', mode, expected, action] = target.split('.');
  const service = await ownedService(rt, scope, customer, id);
  if (service === null) return plainReply('bot.service.not_found');
  const {
    serviceBlocks: route,
    restrictionDrafts: store,
    restrictionLocale: locale,
    clock,
  } = rt.deps;
  const prefix = `${SERVICE_BLOCKS_CALLBACK_PREFIX}${service.id}`;
  const unavailable = (notice?: string): PendingReply => ({
    key: notice === undefined ? 'bot.service.blocks_unavailable' : 'bot.service.blocks_screen',
    values: notice === undefined ? {} : { details: `\n\n${notice}` },
    buttons: [
      { ...inlineLabel('service.blocks_refresh'), data: prefix },
      { ...backToServiceButton(service.id), ...inlineLabel('service.blocks_back') },
    ],
    orderId: null,
  });
  if (route === undefined || store === undefined || locale === undefined) return unavailable();

  const key = JSON.stringify([
    scope.tenantId,
    origin.botInstanceId,
    customer.id,
    origin.messageId,
    service.id,
  ]);
  const stored = await store.read(key).catch(() => undefined);
  if (stored === undefined) return toastReply('bot.service.blocks_busy');
  const draft = stored === null ? null : (JSON.parse(stored) as Draft);
  if (draft?.saving === true) return toastReply('bot.service.blocks_busy');
  const now = clock.now().getTime();
  const swap = (previous: string | null, next: Draft | null) =>
    store.swap(key, previous, next === null ? null : JSON.stringify(next)).catch(() => false);

  if (mode !== 'd') {
    if (draft !== null) return renderDraft(draft, prefix, now, locale);
    const loaded = await route.access(scope, actor, customer.id, service.id);
    if (!('state' in loaded)) {
      return loaded.outcome === 'BUSY' ? toastReply('bot.service.blocks_busy') : unavailable();
    }
    const next: Draft = {
      revision: revision(),
      snapshot: loaded,
      fetchedAt: clock.now().getTime(),
      changes: [],
    };
    return (await swap(null, next))
      ? renderDraft(next, prefix, now, locale)
      : toastReply('bot.callback.stale');
  }
  if (draft === null) return unavailable();
  if (expected !== draft.revision) return renderDraft(draft, prefix, now, locale);
  if (action === 'n') return renderDraft(draft, prefix, now, locale);

  if (action === 'b') {
    if (draft.changes.length > 0) return alert('bot.service.blocks_back_alert');
    if (!(await swap(stored, null))) return toastReply('bot.callback.stale');
    return openServiceCard(rt, scope, actor, customer, service.id);
  }
  if (action === 's') {
    if (draft.changes.length === 0 || editableChanges(draft, now).length !== draft.changes.length) {
      return renderDraft(draft, prefix, now, locale);
    }
    const claimed = JSON.stringify({ ...draft, saving: true });
    if (!(await store.swap(key, stored, claimed).catch(() => false))) {
      return toastReply('bot.callback.stale');
    }
    const result = await route
      .access(scope, actor, customer.id, service.id, {
        changes: draft.changes,
        idempotencyKey: `telegram-restrictions:${draft.revision}`,
      })
      .catch(() => ({ outcome: 'UNCONFIRMED' as const }));
    const observedAt = clock.now().getTime();
    if (result.outcome === 'UNCONFIRMED' || result.outcome === 'UNAVAILABLE') {
      const retired = await swap(claimed, null);
      return retired
        ? unavailable(result.outcome === 'UNCONFIRMED' ? locale.copy.unconfirmed : undefined)
        : toastReply('bot.callback.stale');
    }
    const confirmed = result.outcome === 'CHANGED' || result.outcome === 'UNCHANGED';
    const notice =
      result.outcome === 'UNCHANGED'
        ? locale.copy.unchanged
        : result.outcome === 'BUSY'
          ? locale.copy.busy
          : result.outcome === 'REFUSED'
            ? locale.copy.refused
            : !confirmed
              ? locale.copy.locked
              : undefined;
    const next: Draft = {
      revision: revision(),
      snapshot: 'state' in result ? result : draft.snapshot,
      fetchedAt: 'state' in result ? observedAt : draft.fetchedAt,
      changes: confirmed ? [] : draft.changes,
      ...(result.outcome === 'CHANGED' ? { confirmedChange: true } : {}),
      ...(notice === undefined ? {} : { notice }),
    };
    return (await swap(claimed, next))
      ? renderDraft(next, prefix, observedAt, locale)
      : toastReply('bot.callback.stale');
  }
  const next: Draft = {
    snapshot: draft.snapshot,
    fetchedAt: draft.fetchedAt,
    revision: revision(),
    changes: [],
  };
  if (action === 'x') {
    next.changes = editableChanges(draft, now);
  } else if (action !== 'c') {
    const category = draft.snapshot.categories[Number(action)]?.key;
    if (category === undefined) return renderDraft(draft, prefix, now, locale);
    if (draft.snapshot.state.inherited.includes(category))
      return alert('bot.service.blocks_inherited_alert');
    const seconds = remaining(draft, category, now);
    if (seconds > 0)
      return alert('bot.service.blocks_cooldown_alert', {
        duration: locale.duration(seconds),
      });
    next.changes = draft.changes.some((change) => change.category === category)
      ? draft.changes.filter((change) => change.category !== category)
      : [
          ...draft.changes,
          { category, blocked: !draft.snapshot.state.categories.includes(category) },
        ];
  }
  return (await swap(stored, next))
    ? renderDraft(next, prefix, now, locale)
    : toastReply('bot.callback.stale');
}
