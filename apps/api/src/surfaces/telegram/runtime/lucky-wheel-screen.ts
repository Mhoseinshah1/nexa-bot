import { createHash } from 'node:crypto';
import type { BotInstanceId, TenantContext, TenantMediaPurpose } from '@nexa/contracts';
import type {
  CustomerFileSource,
  CustomerMessenger,
  CustomerSendResult,
} from '../../../modules/commerce/messaging/application/ports.js';
import type { TenantMediaSource } from './deps.js';
import { DEFAULT_WHEEL_SPIN_MP4, DEFAULT_WHEEL_STILL_JPEG } from './default-wheel-art.js';
import { callbackOriginOf } from '../wizard-state.js';
import { privateChatIdOf } from './intent-of.js';
import type { PendingReply } from './replies.js';

/**
 * How one wheel screen is shown. The words and the buttons are the reply's own; this is the rest.
 */
export interface WheelPresentation {
  /** The tenant's picture for this screen: the first of these slots that holds one. */
  readonly art: readonly TenantMediaPurpose[];
  /**
   * What stands in when none does. `SPIN` is the shipped animation. `STILL` is the shipped wheel
   * at rest, and only ever replaces a picture that is already on screen: a result must not stay
   * under a wheel that is still turning.
   */
  readonly builtin?: 'SPIN' | 'STILL';
  /** The result of a spin made by this very tap: turn for `ms`, then show it. */
  readonly spin?: {
    readonly ms: number;
    readonly turning: WheelReply;
    /** Reads the recorded award again, so what is revealed is what is stored. */
    readonly reveal: () => Promise<WheelReply>;
  };
  /** The same tap arrived again. While its wheel is still turning there is nothing to add. */
  readonly replayed?: true;
}

export type WheelReply = PendingReply & {
  readonly key: NonNullable<PendingReply['key']>;
  readonly wheel: WheelPresentation;
};

interface WheelMessage {
  readonly chatId: string;
  readonly messageId: number;
  readonly media: boolean;
}

interface WheelScreenDeps {
  readonly messenger: CustomerMessenger;
  readonly media?: TenantMediaSource;
  readonly logger?: { error(context: Record<string, unknown>, message: string): void };
}

/** Reveals this process has promised. Far more than one bot's customers spin in five seconds. */
const MAX_PENDING_REVEALS = 1_000;
const MAX_REMEMBERED_FILES = 500;

/**
 * The reveals waiting for their animation to end, and the pictures Telegram already holds.
 *
 * A timer in memory, on purpose. The award is stored before the animation starts, and the turning
 * wheel carries a button that shows it; so losing a timer — a restart, a deploy, a second replica
 * taking the customer's next tap — loses a moment of theatre and nothing else. Nothing here waits
 * inside a transaction, a worker's lane or the webhook's request.
 */
export class WheelReveals {
  private readonly pending = new Map<string, NodeJS.Timeout | null>();
  private readonly files = new Map<string, string>();

  has(key: string): boolean {
    return this.pending.has(key);
  }

  /** Reserves the message, so a repeated tap sees the spin before Telegram has shown it. */
  begin(key: string): boolean {
    if (this.pending.size >= MAX_PENDING_REVEALS) return false;
    this.pending.set(key, null);
    return true;
  }

  schedule(key: string, ms: number, reveal: () => Promise<void>): void {
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void reveal();
    }, ms);
    timer.unref?.();
    this.pending.set(key, timer);
  }

  cancel(key: string): void {
    const timer = this.pending.get(key);
    if (timer != null) clearTimeout(timer);
    this.pending.delete(key);
  }

  fileId(key: string): string | undefined {
    return this.files.get(key);
  }

  remember(key: string, fileId: string): void {
    this.files.delete(key);
    this.files.set(key, fileId);
    if (this.files.size > MAX_REMEMBERED_FILES) {
      const oldest = this.files.keys().next();
      if (oldest.done !== true) this.files.delete(oldest.value);
    }
  }

  forget(key: string): void {
    this.files.delete(key);
  }
}

/**
 * The tapped message, if it is a wheel screen and nothing else.
 *
 * Every button on it has to be the wheel's. A menu, a broadcast or a notice that merely LEADS to
 * the wheel is somebody else's message: it is neither rewritten nor removed, and the wheel opens
 * under it as a message of its own.
 */
export function wheelMessageOf(update: unknown): WheelMessage | null {
  const chatId = privateChatIdOf(update);
  const message = (
    update as {
      callback_query?: {
        message?: {
          message_id?: unknown;
          date?: unknown;
          reply_markup?: { inline_keyboard?: { callback_data?: unknown }[][] };
        };
      };
    } | null
  )?.callback_query?.message;
  const messageId = message?.message_id;
  // `date: 0` is Telegram's inaccessible message: too old to edit.
  if (chatId === null || message?.date === 0) return null;
  if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId <= 0)
    return null;
  const buttons = message?.reply_markup?.inline_keyboard?.flat() ?? [];
  const own = buttons.every(
    ({ callback_data: data }) => typeof data === 'string' && /^wlt?:/u.test(data),
  );
  return buttons.length > 0 && own
    ? { chatId, messageId, media: callbackOriginOf(update)?.media === true }
    : null;
}

interface Picture {
  readonly kind: 'PHOTO' | 'ANIMATION';
  readonly key: string;
  readonly bytes: Extract<CustomerFileSource, { kind: 'BYTES' }>;
}

const EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
} as const;

function picture(
  botInstanceId: BotInstanceId,
  bytes: Uint8Array,
  mimeType: keyof typeof EXTENSION,
): Picture {
  // A `file_id` belongs to one bot, and to exactly these bytes.
  const digest = createHash('sha256').update(bytes).digest('hex');
  return {
    kind: mimeType === 'image/gif' || mimeType === 'video/mp4' ? 'ANIMATION' : 'PHOTO',
    key: `${botInstanceId}:${digest}`,
    bytes: { kind: 'BYTES', bytes, fileName: `wheel.${EXTENSION[mimeType]}`, mimeType },
  };
}

async function pictureFor(
  deps: WheelScreenDeps,
  scope: TenantContext,
  botInstanceId: BotInstanceId,
  { art, builtin }: WheelPresentation,
  onScreen: boolean,
): Promise<Picture | null> {
  for (const purpose of art) {
    try {
      const own = await deps.media?.bytesFor(scope, purpose);
      if (own != null) return picture(botInstanceId, own.bytes, own.mimeType);
    } catch (error: unknown) {
      deps.logger?.error(
        { purpose, err: error instanceof Error ? error.name : 'unknown' },
        'wheel picture could not be read; the screen goes on without it',
      );
    }
  }
  if (builtin === 'SPIN') {
    return picture(botInstanceId, Buffer.from(DEFAULT_WHEEL_SPIN_MP4, 'base64'), 'video/mp4');
  }
  return builtin === 'STILL' && onScreen
    ? picture(botInstanceId, Buffer.from(DEFAULT_WHEEL_STILL_JPEG, 'base64'), 'image/jpeg')
    : null;
}

type Shown = { readonly result: CustomerSendResult; readonly message: WheelMessage | null };

/**
 * One screen, on the customer's one wheel message.
 *
 * In place whenever Telegram allows it. A message cannot lose its picture, so a screen without one
 * keeps the picture that is there and changes the words under it. When the message cannot become
 * this screen at all — it is gone, too old, or the words no longer fit under a picture — the screen
 * is sent once as a new message and the old wheel message is removed.
 *
 * A picture is decoration: whatever is wrong with it, the words and the buttons still arrive. An
 * UNKNOWN outcome is left alone, because the screen may well have been shown.
 */
async function show(
  deps: WheelScreenDeps,
  reveals: WheelReveals,
  scope: TenantContext,
  botInstanceId: BotInstanceId,
  chatId: string,
  reply: WheelReply,
  target: WheelMessage | null,
): Promise<Shown> {
  const { messenger } = deps;
  const screen = {
    botInstanceId,
    chatId,
    templateKey: reply.key,
    values: reply.values,
    buttons: reply.buttons,
  };
  const art = await pictureFor(deps, scope, botInstanceId, reply.wheel, target?.media === true);
  const definite = (result: CustomerSendResult) =>
    result.outcome !== 'REFUSED' || result.reason === 'RECIPIENT_UNAVAILABLE';

  /** By the id Telegram gave these bytes, and once more from the bytes if it no longer does. */
  const withPicture = async (
    chosen: Picture,
    deliver: (source: CustomerFileSource) => Promise<CustomerSendResult>,
  ): Promise<CustomerSendResult> => {
    const known = reveals.fileId(chosen.key);
    let result = known === undefined ? null : await deliver({ kind: 'FILE_ID', fileId: known });
    if (result === null || (!definite(result) && result.reason !== 'CAPTION_OVER_BOUND')) {
      if (known !== undefined) reveals.forget(chosen.key);
      result = await deliver(chosen.bytes);
    }
    if (result.file !== undefined) reveals.remember(chosen.key, result.file.fileId);
    return result;
  };

  if (target !== null) {
    const { messageId } = target;
    if (art !== null && messenger.editMedia !== undefined) {
      const edited = await withPicture(
        art,
        (source) =>
          messenger.editMedia?.(scope, { ...screen, messageId, kind: art.kind, source }) ??
          Promise.resolve({ outcome: 'REFUSED' as const }),
      );
      if (definite(edited)) return { result: edited, message: { ...target, media: true } };
    }
    // A turning wheel must stop when its result is shown, so it cannot keep its picture then.
    const edit = target.media
      ? reply.wheel.builtin === 'STILL'
        ? undefined
        : messenger.editCaption?.bind(messenger)
      : messenger.edit?.bind(messenger);
    const edited = await edit?.(scope, { ...screen, messageId, whole: true });
    if (edited !== undefined && definite(edited)) return { result: edited, message: target };
  }

  let sent: CustomerSendResult | null = null;
  let media = false;
  if (art !== null) {
    sent = await withPicture(art, (source) =>
      messenger.sendFile(scope, {
        chatId,
        botInstanceId,
        kind: art.kind,
        source,
        caption: { templateKey: reply.key, values: reply.values },
        captionWhole: true,
        buttons: reply.buttons,
      }),
    );
    media = definite(sent);
  }
  if (sent === null || !media) sent = await messenger.send(scope, screen);
  if (sent.outcome === 'DELIVERED' && target !== null) {
    // Best effort: an old copy of the wheel left behind still works.
    await messenger.remove?.(scope, { chatId, messageId: target.messageId, botInstanceId });
  }
  return {
    result: sent,
    message:
      sent.outcome === 'DELIVERED' && sent.messageId !== undefined
        ? { chatId, messageId: sent.messageId, media }
        : null,
  };
}

/**
 * Shows a wheel reply for one update. For a spin this returns as soon as the wheel is turning;
 * the recorded result replaces it `ms` later, or at once when the customer asks for it, when the
 * animation could not be shown, or when animations are off.
 */
export async function deliverWheel(
  deps: WheelScreenDeps,
  reveals: WheelReveals,
  scope: TenantContext,
  input: { readonly botInstanceId: BotInstanceId; readonly update: unknown },
  reply: WheelReply,
): Promise<{ readonly key: WheelReply['key']; readonly sent: CustomerSendResult['outcome'] }> {
  const { botInstanceId } = input;
  const target = wheelMessageOf(input.update);
  const chatId = target?.chatId ?? privateChatIdOf(input.update);
  if (chatId === null) return { key: reply.key, sent: 'REFUSED' };
  const keyOf = (message: WheelMessage) =>
    `${botInstanceId}:${message.chatId}:${String(message.messageId)}`;
  const display = (screen: WheelReply, on: WheelMessage | null) =>
    show(deps, reveals, scope, botInstanceId, chatId, screen, on);

  if (target !== null && reply.wheel.replayed === true && reveals.has(keyOf(target))) {
    return { key: reply.key, sent: 'DELIVERED' };
  }
  if (target !== null) reveals.cancel(keyOf(target));

  const { spin } = reply.wheel;
  if (spin !== undefined && spin.ms > 0 && target !== null && reveals.begin(keyOf(target))) {
    const turning = await display(spin.turning, target);
    const stillWaiting = reveals.has(keyOf(target));
    reveals.cancel(keyOf(target));
    if (turning.result.outcome === 'DELIVERED' && turning.message !== null) {
      const { message } = turning;
      // Another tap on this message got in first and has already moved it on.
      if (!stillWaiting) return { key: spin.turning.key, sent: 'DELIVERED' };
      reveals.schedule(keyOf(message), spin.ms, async () => {
        try {
          await display(await spin.reveal(), message);
        } catch (error: unknown) {
          deps.logger?.error(
            { err: error instanceof Error ? error.name : 'unknown' },
            'wheel result was not revealed by itself; its button still shows it',
          );
        }
      });
      return { key: spin.turning.key, sent: 'DELIVERED' };
    }
    if (turning.result.outcome === 'RATE_LIMITED') {
      return { key: spin.turning.key, sent: 'RATE_LIMITED' };
    }
  }
  const { result } = await display(reply, target);
  return { key: reply.key, sent: result.outcome };
}
