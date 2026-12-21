import { randomBytes } from 'node:crypto';
import {
  isNexaError,
  type ActorContext,
  type InlineButtonKey,
  type TemplateKey,
  type TenantContext,
} from '@nexa/contracts';
import { z } from 'zod';
import type { DigitalTelegramOffer } from '../../../modules/commerce/digital-catalog/application/digital-telegram-checkout.js';
import {
  inlineDataLabel,
  inlineLabel,
} from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import type { BotRuntime } from '../bot-runtime.js';
import {
  browseOrders,
  browseRecord,
  checkoutTurn,
  type DigitalCheckoutTarget,
} from './digital-browse-callback.js';
import { mainMenuButton } from './keyboards.js';
import type { PendingReply } from './replies.js';
import { cardMessageOf } from './service-card-flow.js';

const draftSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{16}$/u),
  variantId: z.uuid(),
  variantRevision: z.number().int().positive(),
  revision: z.number().int().positive(),
  quantity: z.number().int().positive(),
  termsHash: z.string().regex(/^[a-f0-9]{64}$/u),
  quote: z.string().regex(/^[A-Z]{3,4}:\d+:\d+$/u),
  form: z.strictObject({ id: z.uuid(), version: z.number().int().positive() }).nullable(),
  answers: z.record(
    z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u),
    z.union([z.string(), z.literal(true), z.null()]),
  ),
  submitted: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u),
      z.union([z.string(), z.number(), z.boolean()]),
    )
    .nullable(),
  phase: z.enum(['EDITING', 'SUBMITTING', 'CONFIRMED']),
  orderId: z.uuid().nullable(),
});
type Draft = z.infer<typeof draftSchema>;

const quantityChange = new Map([
  ['up', 1],
  ['down', -1],
  ['up10', 10],
  ['down10', -10],
]);
function button(key: InlineButtonKey, data: string): CustomerButton {
  return { ...inlineLabel(key), data };
}
const history = button('virtual.history', browseOrders());
function reply(
  key: TemplateKey,
  values: PendingReply['values'] = {},
  buttons: readonly CustomerButton[] = [],
): PendingReply {
  return { key, values, buttons: [...buttons, mainMenuButton()], orderId: null, edit: true };
}
const unavailable = () => reply('bot.virtual.checkout_unavailable', {}, [history]);
const pending = (draft: Draft) =>
  reply('bot.virtual.checkout_pending', {}, [
    button('virtual.checkout_confirm', checkoutTurn(draft.token, draft.revision, 'buy')),
    history,
  ]);

function readDraft(raw: string | null): Draft | null {
  if (raw === null) return null;
  try {
    const parsed = draftSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function quoteOf(offer: DigitalTelegramOffer): string {
  return `${offer.total.currency}:${String(offer.total.amountMinor)}:${offer.starsAmount}`;
}

function matchesOffer(draft: Draft, offer: DigitalTelegramOffer): boolean {
  return (
    draft.variantId === offer.id &&
    draft.variantRevision === offer.revision &&
    draft.termsHash === offer.termsHash &&
    draft.form?.id === offer.form?.id &&
    draft.form?.version === offer.form?.version &&
    draft.quote === quoteOf(offer)
  );
}

function fieldOf(offer: DigitalTelegramOffer, draft: Draft) {
  return offer.fields.find(
    (field) =>
      field.kind !== 'QUANTITY' &&
      !Object.hasOwn(draft.answers, field.key) &&
      (field.requiresWhen === null ||
        draft.answers[field.requiresWhen.key] === field.requiresWhen.equals),
  );
}

function inputsOf(offer: DigitalTelegramOffer, draft: Draft) {
  const inputs: Record<string, string | number | boolean> = {};
  for (const field of offer.fields) {
    const condition = field.requiresWhen;
    if (condition !== null && draft.answers[condition.key] !== condition.equals) continue;
    const answer = field.kind === 'QUANTITY' ? draft.quantity : draft.answers[field.key];
    if (answer !== null && answer !== undefined) inputs[field.key] = answer;
  }
  return inputs;
}

function render(offer: DigitalTelegramOffer, draft: Draft): PendingReply {
  const action = (name: string) => checkoutTurn(draft.token, draft.revision, name);
  const back = button('virtual.checkout_back', browseRecord('i', offer.id, offer.revision));
  const field = fieldOf(offer, draft);
  if (field !== undefined) {
    const choices: CustomerButton[] =
      field.kind === 'ACKNOWLEDGMENT'
        ? [button('virtual.checkout_ack', action('ack'))]
        : field.options.map((option, index) => ({
            ...inlineDataLabel('virtual.choice', { kind: 'TEXT', text: option.titleFa }),
            data: action(`opt${index}`),
            row: Math.floor(index / 2),
          }));
    if (!field.required) choices.push(button('virtual.checkout_skip', action('skip')));
    return reply('bot.virtual.checkout_field', { field: field.titleFa }, [...choices, back]);
  }

  const controls: CustomerButton[] = [];
  for (const [intent, delta] of quantityChange) {
    const next = draft.quantity + delta;
    if (next >= offer.min && next <= offer.max)
      controls.push({
        ...inlineDataLabel('virtual.choice', {
          kind: 'TEXT',
          text: delta > 0 ? `+${delta}` : String(delta),
        }),
        data: action(intent),
      });
  }
  return reply(
    'bot.virtual.checkout_preview',
    {
      title: offer.title,
      count: String(draft.quantity),
      total: offer.total,
      stars: offer.starsAmount,
      terms: offer.terms,
    },
    [...controls, button('virtual.checkout_confirm', action('buy')), back],
  );
}

function confirmation(orderId: string): PendingReply {
  const result = reply('bot.virtual.checkout_requested', {}, [
    button('virtual.checkout_order', browseRecord('o', orderId, 1)),
    history,
  ]);
  return { ...result, orderId };
}

export async function digitalCheckout(
  rt: BotRuntime,
  scope: TenantContext,
  actor: ActorContext,
  customerId: string,
  target: DigitalCheckoutTarget,
  update: {
    readonly botInstanceId: NonNullable<TenantContext['botInstanceId']>;
    readonly update: unknown;
  },
): Promise<PendingReply> {
  const { digitalTelegramCheckout: checkout, restrictionDrafts: store } = rt.deps;
  const origin = cardMessageOf(update.update, update.botInstanceId);
  if (
    checkout === undefined ||
    store === undefined ||
    origin === null ||
    scope.botInstanceId !== origin.botInstanceId ||
    actor.type !== 'SYSTEM_JOB'
  )
    return unavailable();
  const key = JSON.stringify([
    'digital-checkout',
    scope.tenantId,
    origin.botInstanceId,
    customerId,
    origin.messageId,
  ]);
  const stored = await store.read(key).catch(() => undefined);
  if (stored === undefined) return unavailable();
  const current = readDraft(stored);
  const save = (next: Draft) => store.swap(key, stored, JSON.stringify(next)).catch(() => false);
  const submit = async (sealed: Draft): Promise<PendingReply> => {
    if (sealed.submitted === null) return unavailable();
    try {
      const result = await checkout.confirm(scope, { ...actor, surface: 'TELEGRAM' }, customerId, {
        variantId: sealed.variantId,
        expectedRevision: sealed.variantRevision,
        quantity: sealed.quantity,
        expectedForm: sealed.form,
        termsTextHash: sealed.termsHash,
        inputs: sealed.submitted,
        idempotencyKey: `telegram-digital:${sealed.token}`,
      });
      await store
        .swap(
          key,
          JSON.stringify(sealed),
          JSON.stringify({ ...sealed, phase: 'CONFIRMED', orderId: result.orderId }),
        )
        .catch(() => false);
      return confirmation(result.orderId);
    } catch (error) {
      if (
        isNexaError(error) &&
        (error.kind === 'VALIDATION' ||
          error.kind === 'PERMISSION_DENIED' ||
          error.kind === 'CONFLICT')
      )
        return unavailable();
      return pending(sealed);
    }
  };

  if (target.kind === 'checkout-start') {
    if (current?.phase === 'CONFIRMED' && current.orderId !== null)
      return confirmation(current.orderId);
    if (current?.phase === 'SUBMITTING') return pending(current);
    const alreadyHere =
      current?.variantId === target.id && current.variantRevision === target.revision;
    const offer = await checkout.offer(
      scope,
      customerId,
      target.id,
      alreadyHere ? current.quantity : null,
    );
    if (offer === null || offer.revision !== target.revision) return unavailable();
    if (alreadyHere && matchesOffer(current, offer)) return render(offer, current);
    const next: Draft = {
      token: randomBytes(12).toString('base64url'),
      variantId: offer.id,
      variantRevision: offer.revision,
      revision: 1,
      quantity: offer.quantity,
      termsHash: offer.termsHash,
      quote: quoteOf(offer),
      form: offer.form,
      answers: {},
      submitted: null,
      phase: 'EDITING',
      orderId: null,
    };
    return (await save(next)) ? render(offer, next) : unavailable();
  }

  if (current === null || current.token !== target.token) return unavailable();
  if (current.phase === 'CONFIRMED' && current.orderId !== null)
    return confirmation(current.orderId);
  if (current.phase === 'SUBMITTING') {
    return target.revision === current.revision && target.action === 'buy'
      ? submit(current)
      : pending(current);
  }
  const offer = await checkout.offer(scope, customerId, current.variantId, current.quantity);
  if (offer === null || !matchesOffer(current, offer)) return unavailable();
  if (current.revision !== target.revision) return render(offer, current);
  const field = fieldOf(offer, current);
  if (target.action === 'buy' && field === undefined) {
    const sealed: Draft = { ...current, submitted: inputsOf(offer, current), phase: 'SUBMITTING' };
    return (await save(sealed)) ? submit(sealed) : pending(current);
  }

  const delta = quantityChange.get(target.action);
  if (delta !== undefined && field === undefined) {
    const changed = await checkout.offer(
      scope,
      customerId,
      current.variantId,
      current.quantity + delta,
    );
    if (
      changed === null ||
      changed.revision !== offer.revision ||
      changed.termsHash !== offer.termsHash
    )
      return render(offer, current);
    const next = {
      ...current,
      revision: current.revision + 1,
      quantity: changed.quantity,
      quote: quoteOf(changed),
      answers: {},
    };
    return (await save(next)) ? render(changed, next) : unavailable();
  }

  if (field === undefined) return render(offer, current);
  const answer =
    target.action === 'skip' && !field.required
      ? null
      : target.action === 'ack' && field.kind === 'ACKNOWLEDGMENT'
        ? true
        : target.action.startsWith('opt')
          ? field.options[Number(target.action.slice(3))]?.value
          : undefined;
  if (answer === undefined) return render(offer, current);
  const next: Draft = {
    ...current,
    revision: current.revision + 1,
    answers: { ...current.answers, [field.key]: answer },
  };
  return (await save(next)) ? render(offer, next) : unavailable();
}
