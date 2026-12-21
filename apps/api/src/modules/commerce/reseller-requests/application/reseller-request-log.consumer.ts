import {
  EVENT_PAYLOAD_SCHEMAS,
  GROUP_RESELLER_REVIEW_TEMPLATE,
  PRIVATE_RESELLER_REVIEW_TEMPLATE,
  toPersianDigits,
  type CorrelationId,
  type DomainEvent,
  type EventType,
  type NotificationDestination,
  type NotificationKind,
  type OpsLogButton,
  type OpsLogTypeId,
  type TemplateKey,
  type TemplateValue,
  type TemplateValues,
  type TenantContext,
} from '@nexa/contracts';
import type { EventConsumer } from '../../../platform/eventing/application/event-consumer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TelegramAdminService } from '../../../platform/identity/application/telegram-admin.service.js';
import { identityOf } from '../../ops-log/application/presenters.js';
import type { OpsLogFacts, OpsLogWords } from '../../ops-log/application/ports.js';
import type { ResellerRequestRepository } from './ports.js';
import { resellerReviewPages } from './reseller-review-notice.js';

/** The operator notification lane, as this consumer needs it. `NotificationService` is it. */
export interface ResellerRequestNotificationLane {
  queue(
    scope: TenantContext,
    input: {
      readonly kind: NotificationKind;
      readonly dedupeKey: string;
      readonly templateKey: TemplateKey;
      readonly values: TemplateValues;
      readonly correlationId?: string;
      readonly destination?: NotificationDestination;
      readonly logType?: OpsLogTypeId;
      readonly buttons?: readonly OpsLogButton[];
    },
    tx?: unknown,
  ): Promise<unknown>;
}

/**
 * The operations group gets a review reference. The same durable lane queues a
 * private review for each bound administrator, without applicant data in its payload.
 */
export class ResellerRequestLogConsumer implements EventConsumer {
  /** Stable: it is the key in `processed_messages`. */
  readonly name = 'reseller-requests.ops-log';
  readonly subscribesTo: readonly EventType[] = [
    'ResellerRequestSubmitted',
    'ResellerRequestMessagePosted',
    'ResellerRequestDecided',
  ];

  constructor(
    private readonly deps: {
      readonly lane: ResellerRequestNotificationLane;
      readonly requests: ResellerRequestRepository;
      readonly reviewers: Pick<TelegramAdminService, 'reviewers'>;
      readonly tierName: (
        scope: TenantContext,
        tierId: string,
        tx: TransactionScope,
      ) => Promise<string | null>;
      readonly facts: OpsLogFacts;
      readonly words: OpsLogWords;
    },
  ) {}

  async handle(event: DomainEvent, tx: TransactionScope): Promise<void> {
    if (event.tenantId === null) return;
    const scope: TenantContext = { tenantId: event.tenantId as never, botInstanceId: null };
    const { words } = this.deps;

    let requestId: string;
    let kind: 'NEW' | 'REPLY' | 'DECIDED';
    let messageId: string | null = null;
    if (event.eventType === 'ResellerRequestSubmitted') {
      requestId = EVENT_PAYLOAD_SCHEMAS.ResellerRequestSubmitted.parse(event.payload).requestId;
      kind = 'NEW';
    } else if (event.eventType === 'ResellerRequestMessagePosted') {
      const payload = EVENT_PAYLOAD_SCHEMAS.ResellerRequestMessagePosted.parse(event.payload);
      if (payload.senderType !== 'CUSTOMER') return;
      requestId = payload.requestId;
      messageId = payload.messageId;
      kind = 'REPLY';
    } else {
      requestId = EVENT_PAYLOAD_SCHEMAS.ResellerRequestDecided.parse(event.payload).requestId;
      kind = 'DECIDED';
    }

    const request = await this.deps.requests.findById(scope, requestId, tx);
    if (request === null) return;
    if (kind !== 'DECIDED') {
      if (request.status !== 'PENDING') return;
      const thread = await this.deps.requests.listMessages(scope, request.id, tx);
      if (thread.at(-1)?.senderType === 'ADMIN') return;
      if (
        messageId !== null &&
        !thread.some((one) => one.id === messageId && one.senderType === 'CUSTOMER')
      )
        return;
      const link = { kind: 'RESELLER_REQUEST', ref: request.id } as const;
      await this.deps.lane.queue(
        scope,
        {
          kind: 'OPERATIONAL_EVENT',
          dedupeKey: `reseller-request:${event.eventId}`,
          templateKey: GROUP_RESELLER_REVIEW_TEMPLATE,
          values: {
            requestNumber: toPersianDigits(request.number.toString()),
            at: request.createdAt,
          },
          correlationId: event.correlationId,
          logType: 'RESELLER_REQUEST',
          buttons: [link],
        },
        tx,
      );

      const reviewers = await this.deps.reviewers.reviewers(
        scope,
        'resellers.edit',
        event.correlationId as CorrelationId,
        tx,
      );
      const pages = resellerReviewPages(request, thread, messageId, words.none);
      for (const reviewer of reviewers) {
        const chatId = reviewer.admin.telegramUserId;
        if (
          chatId === null ||
          !/^[1-9]\d{0,19}$/u.test(chatId) ||
          !reviewer.permissions.has('resellers.view')
        )
          continue;
        for (const [page] of pages.entries()) {
          await this.deps.lane.queue(
            scope,
            {
              kind: 'OPERATIONAL_EVENT',
              dedupeKey: `reseller-request-private:${event.eventId}:${reviewer.admin.id}:${String(page)}`,
              templateKey: PRIVATE_RESELLER_REVIEW_TEMPLATE,
              values: {
                requestId: request.id,
                recipientId: reviewer.admin.id,
                page,
                ...(messageId === null ? {} : { replyId: messageId }),
              },
              correlationId: event.correlationId,
              destination: { transport: 'TELEGRAM', chatId, topicId: null },
              ...(page === 0
                ? {
                    buttons: [
                      { kind: 'RESELLER_REQUEST_APPROVE', ref: request.id },
                      { kind: 'RESELLER_REQUEST_REJECT', ref: request.id },
                      { kind: 'RESELLER_REQUEST_MESSAGE', ref: request.id },
                      link,
                    ],
                  }
                : {}),
            },
            tx,
          );
        }
      }
      return;
    }

    if (request.status === 'PENDING') return;
    const customer = await this.deps.facts.customer(scope, request.customerId, tx);
    if (customer === null) return;
    const who = identityOf(customer, words);
    const number = toPersianDigits(request.number.toString());
    const values: Record<string, TemplateValue> = {
      requestNumber: number,
      ...who,
    };
    const links: readonly OpsLogButton[] = [
      { kind: 'RESELLER_REQUEST', ref: request.id },
      { kind: 'USER', ref: request.customerId },
    ];
    values['outcome'] = words.resellerRequestOutcome(request.status);
    values['at'] = request.decidedAt ?? new Date(event.occurredAt);
    if (request.tierId !== null) {
      const name = await this.deps.tierName(scope, request.tierId, tx);
      if (name !== null) values['tierName'] = name;
    }
    if (request.decidedByAdminId !== null) {
      const names = await this.deps.requests.adminNames(scope, [request.decidedByAdminId], tx);
      const name = names.get(request.decidedByAdminId);
      if (name !== undefined) values['adminName'] = name;
    }
    if (request.reason !== null) values['reason'] = request.reason;

    await this.deps.lane.queue(
      scope,
      {
        kind: 'OPERATIONAL_EVENT',
        dedupeKey: `reseller-request:${event.eventId}`,
        templateKey: 'ops.reseller_request.decided',
        values,
        correlationId: event.correlationId as CorrelationId,
        logType: 'RESELLER_REQUEST',
        buttons: links,
      },
      tx,
    );
  }
}
