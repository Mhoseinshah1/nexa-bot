import {
  asId,
  toPersianDigits,
  uuidV7Schema,
  type CorrelationId,
  type TemplateValues,
  type TenantContext,
} from '@nexa/contracts';
import type { TelegramAdminService } from '../../../platform/identity/application/telegram-admin.service.js';
import type { MessageRecord, RequestRecord, ResellerRequestRepository } from './ports.js';

const PAGE_LIMIT = 1800;
const HISTORY_LIMIT = 3;

export function resellerReviewPages(
  request: Pick<RequestRecord, 'answers'>,
  thread: readonly Pick<MessageRecord, 'id' | 'senderType' | 'body'>[],
  replyId: string | null,
  empty: string,
): readonly string[] {
  const answers = request.answers.map(
    (answer, index) =>
      `${toPersianDigits(String(index + 1))}. ${answer.text}\n↪️ ${answer.answer ?? empty}`,
  );
  const at = replyId === null ? -1 : thread.findIndex((entry) => entry.id === replyId);
  const history =
    at < 0
      ? []
      : thread
          .slice(Math.max(0, at + 1 - HISTORY_LIMIT), at + 1)
          .map((entry) => `${entry.senderType === 'ADMIN' ? '🛠' : '👤'} ${entry.body ?? '📎'}`);
  const pages: string[] = [];
  let page = '';
  for (const char of [...answers, ...history].join('\n\n')) {
    if (page.length + char.length > PAGE_LIMIT) {
      pages.push(page);
      page = '';
    }
    page += char;
  }
  pages.push(page || empty);
  return pages;
}

export class ResellerReviewNotice {
  constructor(
    private readonly reviewers: Pick<TelegramAdminService, 'reviewerById'>,
    private readonly requests: Pick<
      ResellerRequestRepository,
      'findById' | 'listMessages' | 'customerFacts'
    >,
    private readonly empty: string,
  ) {}

  async prepare(
    scope: TenantContext,
    values: Readonly<Record<string, unknown>>,
    chatId: string,
    correlationId: CorrelationId,
  ): Promise<{ values: TemplateValues; stillAuthorized: () => Promise<boolean> } | null> {
    const recipient = uuidV7Schema.safeParse(values['recipientId']);
    const requestId = uuidV7Schema.safeParse(values['requestId']);
    const reply = values['replyId'];
    const replyId = typeof reply === 'string' ? uuidV7Schema.safeParse(reply) : null;
    const page = values['page'];
    if (
      !recipient.success ||
      !requestId.success ||
      (replyId !== null && !replyId.success) ||
      typeof page !== 'number' ||
      !Number.isSafeInteger(page) ||
      page < 0
    )
      return null;

    const stillAuthorized = async (): Promise<boolean> => {
      const current = await this.reviewers.reviewerById(
        scope,
        asId<'AdminId'>(recipient.data),
        'resellers.edit',
        correlationId,
      );
      return current?.chatId === chatId && current.permissions.has('resellers.view');
    };
    if (!(await stillAuthorized())) return null;
    const request = await this.requests.findById(scope, requestId.data);
    if (request === null || request.status !== 'PENDING') return null;
    const thread = await this.requests.listMessages(scope, request.id);
    if (thread.at(-1)?.senderType === 'ADMIN') return null;
    const body = resellerReviewPages(request, thread, replyId?.data ?? null, this.empty)[page];
    if (body === undefined) return null;
    const applicant = await this.requests.customerFacts(scope, request.customerId);
    if (applicant === null) return null;
    return {
      stillAuthorized,
      values: {
        requestNumber: toPersianDigits(request.number.toString()),
        requestCustomerId: request.customerId,
        displayName: applicant.displayName ?? this.empty,
        username: applicant.username === null ? this.empty : `@${applicant.username}`,
        telegramId: applicant.telegramUserId,
        at: request.createdAt,
        qa: body,
      },
    };
  }
}
