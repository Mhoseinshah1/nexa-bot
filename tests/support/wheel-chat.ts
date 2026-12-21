import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { ActorContext, BotInstanceId, TenantContext } from '@nexa/contracts';
import type { Container } from '../../apps/api/src/container';
import type {
  CustomerButton,
  CustomerFileSource,
  CustomerSendResult,
} from '../../apps/api/src/modules/commerce/messaging/application/ports';

interface ScreenMessage {
  readonly id: number;
  /** What Telegram would show. */
  text: string;
  key: string;
  /** The bytes' digest-free name: the file name of an upload, or the id Telegram gave it. */
  media: string | null;
  buttons: readonly CustomerButton[];
}

type Method = 'send' | 'sendFile' | 'edit' | 'editCaption' | 'editMedia' | 'remove' | 'acknowledge';
const REFUSED: CustomerSendResult = { outcome: 'REFUSED', reason: 'NOT_EDITABLE' };

/**
 * One private chat as Telegram keeps it: which messages exist, what each says and shows. It
 * enforces the Bot API rules the wheel depends on — a photo has no text to edit, a text has no
 * caption, a caption holds 1024 characters, a deleted message cannot be edited — so a test asserts
 * what the customer SEES rather than which call was made. Nothing leaves the process.
 */
export class WheelChat {
  readonly messages = new Map<number, ScreenMessage>();
  readonly calls: Method[] = [];
  private nextId = 100;
  private readonly failures = new Map<Method, CustomerSendResult[]>();
  private readonly spies: { mockRestore(): void }[] = [];
  private updateId = 70_000 + Math.floor(Math.random() * 1_000_000);

  constructor(
    private readonly container: Container,
    private readonly scope: TenantContext,
    private readonly botInstanceId: BotInstanceId,
    private readonly actor: ActorContext,
    private readonly telegramUserId: string,
  ) {
    const { messenger } = container.botRuntime.deps;
    const render = (message: { templateKey: string; values: never }) =>
      container.templateResolver.render(scope, message.templateKey as never, message.values);
    const nameOf = (source: CustomerFileSource) =>
      source.kind === 'FILE_ID' ? source.fileId : source.fileName;
    const stored = (source: CustomerFileSource) => ({
      outcome: 'DELIVERED' as const,
      file: { fileId: `held:${nameOf(source).replace(/^held:/u, '')}`, fileUniqueId: 'u' },
    });
    const on = (method: Method, act: (scope: TenantContext, message: never) => unknown) => {
      this.spies.push(
        vi
          .spyOn(messenger as Record<Method, (...given: never[]) => unknown>, method)
          .mockImplementation((async (at: TenantContext, message: never) => {
            this.calls.push(method);
            return this.failures.get(method)?.shift() ?? (await act(at, message));
          }) as never),
      );
    };
    on('acknowledge', () => undefined);
    on('send', async (_at, message: Parameters<typeof messenger.send>[1]) => {
      const id = (this.nextId += 1);
      this.messages.set(id, {
        id,
        text: await render(message as never),
        key: message.templateKey,
        media: null,
        buttons: message.buttons ?? [],
      });
      return { outcome: 'DELIVERED', messageId: id };
    });
    on('sendFile', async (_at, message: Parameters<typeof messenger.sendFile>[1]) => {
      const text = message.caption === undefined ? '' : await render(message.caption as never);
      if (text.length > 1024) return { outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' };
      const id = (this.nextId += 1);
      this.messages.set(id, {
        id,
        text,
        key: message.caption?.templateKey ?? '',
        media: nameOf(message.source),
        buttons: message.buttons ?? [],
      });
      return { ...stored(message.source), messageId: id };
    });
    type Edit = Parameters<NonNullable<typeof messenger.edit>>[1];
    const write = async (message: Edit, media: 'KEEP' | string) => {
      const target = this.messages.get(message.messageId);
      if (target === undefined) return REFUSED;
      const text = await render(message as never);
      const picture = media === 'KEEP' ? target.media : media;
      if (picture !== null && text.length > 1024) {
        return { outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' };
      }
      Object.assign(target, {
        text,
        key: message.templateKey,
        buttons: message.buttons,
        media: picture,
      });
      return { outcome: 'DELIVERED' };
    };
    on('edit', (_at, message: Edit) =>
      this.messages.get(message.messageId)?.media === null ? write(message, 'KEEP') : REFUSED,
    );
    on('editCaption', (_at, message: Edit) =>
      this.messages.get(message.messageId)?.media == null ? REFUSED : write(message, 'KEEP'),
    );
    on(
      'editMedia',
      async (_at, message: Parameters<NonNullable<typeof messenger.editMedia>>[1]) => {
        const result = await write(message, nameOf(message.source));
        return result.outcome === 'DELIVERED' ? stored(message.source) : result;
      },
    );
    on('remove', (_at, { messageId }: { messageId: number }) => ({
      outcome: this.messages.delete(messageId) ? 'DELIVERED' : 'REFUSED',
    }));
  }

  /** The next calls of `method` answer this instead. */
  fail(method: Method, ...results: CustomerSendResult[]): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), ...results]);
  }

  /** The one message on screen. Fails when the wheel left more than one behind. */
  get only(): ScreenMessage {
    if (this.messages.size !== 1) {
      throw new Error(
        `expected one message, found ${[...this.messages.values()].map((m) => m.key).join(', ')}`,
      );
    }
    return [...this.messages.values()][0] as ScreenMessage;
  }

  data(key: string, nth = 0, message = this.only): string {
    const button = message.buttons.filter((one) => one.inline === key)[nth];
    if (button === undefined || !('data' in button) || typeof button.data !== 'string') {
      const have = message.buttons.map((one) => one.inline).join(', ');
      throw new Error(`no ${key} button on ${message.key}; it has ${have}`);
    }
    return button.data;
  }

  has(key: string, message = this.only): boolean {
    return message.buttons.some((one) => one.inline === key);
  }

  async type(text: string) {
    return this.handle({
      message: {
        message_id: (this.nextId += 1),
        date: 1,
        chat: { id: Number(this.telegramUserId), type: 'private' },
        from: { id: Number(this.telegramUserId), is_bot: false, first_name: 'آزمایش' },
        text,
      },
    });
  }

  tap(key: string, nth = 0) {
    return this.send(this.data(key, nth), this.only);
  }

  /** A callback, from any message that ever existed: what a stale or forged tap looks like. */
  send(data: string, message: ScreenMessage) {
    return this.handle({
      callback_query: {
        id: randomUUID(),
        from: { id: Number(this.telegramUserId), is_bot: false, first_name: 'آزمایش' },
        data,
        message: {
          message_id: message.id,
          date: 1,
          chat: { id: Number(this.telegramUserId), type: 'private' },
          ...(message.media === null ? { text: message.text } : { photo: [{ file_id: 'x' }] }),
          reply_markup: {
            inline_keyboard: message.buttons.map((button) => [
              { text: 'x', ...('data' in button ? { callback_data: button.data } : {}) },
            ]),
          },
        },
      },
    });
  }

  private handle(update: Record<string, unknown>) {
    return this.container.botRuntime.handle(
      { ...this.scope, botInstanceId: this.botInstanceId },
      this.actor,
      {
        botInstanceId: this.botInstanceId,
        idempotencyKey: randomUUID(),
        telegramUserId: this.telegramUserId,
        from: { id: Number(this.telegramUserId), first_name: 'آزمایش' },
        update: { update_id: (this.updateId += 1), ...update },
      },
    );
  }

  close(): void {
    for (const spy of this.spies) spy.mockRestore();
  }
}
