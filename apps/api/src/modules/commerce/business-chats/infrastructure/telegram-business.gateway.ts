import {
  businessTextMessageBody,
  telegramGetBusinessConnection,
  telegramSend,
  type TelegramRequest,
} from '../../../../infrastructure/telegram/send-message.js';
import type { DecoratedText } from '../../messaging/application/appearance-render.js';
import type { TelegramOutboundAppearance } from '../../messaging/infrastructure/telegram-outbound-appearance.js';
import type { BusinessTelegramGateway } from '../application/ports.js';
import { parseBusinessConnection } from '../domain/telegram-business.js';

/**
 * The two Telegram calls TB1 makes, over the shared transport (`send-message.ts`), so they
 * inherit its abort timeout, `redirect: 'error'` and outcome taxonomy rather than a copy of
 * them.
 */
export class TelegramBusinessGateway implements BusinessTelegramGateway {
  constructor(
    private readonly config: { readonly apiBaseUrl: string; readonly timeoutMs: number },
    private readonly appearance?: Pick<TelegramOutboundAppearance, 'sendBusinessText'>,
  ) {}

  async getConnection(
    token: string,
    connectionId: string,
  ): ReturnType<BusinessTelegramGateway['getConnection']> {
    const call = await telegramGetBusinessConnection({
      token,
      apiBaseUrl: this.config.apiBaseUrl,
      timeoutMs: this.config.timeoutMs,
      businessConnectionId: connectionId,
    });
    if (call.outcome === 'FAILED_RETRYABLE') {
      return { outcome: 'UNAVAILABLE', errorCode: call.errorCode };
    }
    if (call.outcome === 'FAILED_PERMANENT') {
      /*
       * Only Telegram saying THIS CONNECTION is unknown or invalid is "not found" (TB1
       * review S2). A 401 (a revoked or replaced token), a 403, or any other 400 is an
       * answer about the request, not about the connection — and reading it as
       * "disabled" would park a healthy connection where nothing re-reads it.
       */
      return isUnknownConnection(call.errorCode, call.errorMessage)
        ? { outcome: 'NOT_FOUND', errorCode: call.errorCode }
        : { outcome: 'UNAVAILABLE', errorCode: call.errorCode };
    }
    const report = parseBusinessConnection(call.connection);
    // A 2xx that is not a BusinessConnection is not an answer about this connection, and
    // is never read as "it does not exist".
    if (report === null)
      return { outcome: 'UNAVAILABLE', errorCode: 'telegram.unreadable_connection' };
    // Telegram answering about a DIFFERENT id is equally not an answer about this one.
    if (report.connectionId !== connectionId) {
      return { outcome: 'UNAVAILABLE', errorCode: 'telegram.connection_id_mismatch' };
    }
    return { outcome: 'FOUND', report };
  }

  async sendText(
    token: string,
    input: Parameters<BusinessTelegramGateway['sendText']>[1],
    sender?: Parameters<BusinessTelegramGateway['sendText']>[2],
  ): ReturnType<BusinessTelegramGateway['sendText']> {
    const request = ({ text, entities }: DecoratedText): TelegramRequest => {
      const body = businessTextMessageBody({ ...input, text });
      if (entities.length > 0) body['entities'] = entities;
      return { token, ...this.config, method: 'sendMessage', body };
    };
    const sent =
      sender === undefined || this.appearance === undefined
        ? await telegramSend(request({ text: input.text, entities: [], decorated: 0 }))
        : await this.appearance.sendBusinessText(
            sender.scope,
            sender.botInstanceId,
            input.text,
            request,
          );
    if (sent.outcome === 'SUCCEEDED') {
      return { outcome: 'SUCCEEDED', messageId: sent.messageId, sentAt: sent.sentAt ?? null };
    }
    if (sent.outcome === 'FAILED_RETRYABLE') {
      return {
        outcome: 'FAILED_RETRYABLE',
        errorCode: sent.errorCode,
        ...(sent.retryAfterMs === undefined ? {} : { retryAfterMs: sent.retryAfterMs }),
      };
    }
    return { outcome: 'FAILED_PERMANENT', errorCode: sent.errorCode };
  }
}

/** A 400 whose description names the business connection — the only "this id is gone". */
export function isUnknownConnection(errorCode: string, errorMessage: string): boolean {
  return errorCode === 'telegram.rejected.400' && /business[ _]?connection/iu.test(errorMessage);
}
