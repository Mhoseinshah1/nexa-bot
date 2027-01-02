import type { BotInstanceId, OpsReply, TenantContext } from '@nexa/contracts';
import type {
  CustomerButton,
  CustomerMessenger,
} from '../../../commerce/messaging/application/ports.js';
import type { InterpretationDelivery } from '../application/admin-interpretation.service.js';

const TEXT_MAX = 3_500;

/** Puts a finished reading into the administrator's private chat, in place of «در حال بررسی». */
export class TelegramInterpretationDelivery implements InterpretationDelivery {
  constructor(private readonly messenger: Pick<CustomerMessenger, 'send' | 'edit'>) {}

  async telegram(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly chatId: string;
      readonly messageId: number | null;
      readonly reply: OpsReply;
    },
  ): Promise<void> {
    const { reply } = input;
    const unused =
      reply.unused?.length && !reply.text.includes('استفاده نشد')
        ? '\n\nاستفاده نشد:\n' + reply.unused.map((u) => `• ${u}`).join('\n')
        : '';
    const full = reply.text + unused;
    const buttons: CustomerButton[] = [
      ...(reply.choices ?? []).map((choice) => ({
        label: { kind: 'TEXT' as const, text: choice.label.slice(0, 60) },
        data: 'nxa:choose:' + choice.id,
      })),
      ...(reply.proposal
        ? [
            {
              label: { kind: 'TEMPLATE' as const, key: 'bot.admin.assistant_confirm' as const },
              data: 'nxa:confirm:' + reply.proposal.token,
            },
            {
              label: { kind: 'TEMPLATE' as const, key: 'bot.admin.assistant_cancel' as const },
              data: 'nxa:cancel:' + reply.proposal.token,
            },
          ]
        : []),
    ];
    const message = {
      chatId: input.chatId,
      botInstanceId: input.botInstanceId as BotInstanceId,
      templateKey: 'bot.admin.assistant' as const,
      values: {
        title: reply.store,
        message: full.length <= TEXT_MAX ? full : full.slice(0, TEXT_MAX) + '\n…',
      },
      buttons,
    };
    if (input.messageId !== null && this.messenger.edit !== undefined) {
      const edited = await this.messenger.edit(scope, { ...message, messageId: input.messageId });
      if (edited.outcome !== 'REFUSED') return;
    }
    await this.messenger.send(scope, message);
  }
}
