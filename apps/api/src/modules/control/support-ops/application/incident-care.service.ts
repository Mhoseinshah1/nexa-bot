import type { SupportThreadChannel, TenantContext, TemplateKey } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DrizzleIncidentCareRepository } from '../infrastructure/drizzle-incident-care.repository.js';
import { customerOutcome } from '../domain/followup-eligibility.js';

/** Starts the key of every follow-up message, so its dispatch check is never a reply's. */
export const FOLLOWUP_KEY = 'incident-followup:';

export interface ThreadRef {
  readonly channel: SupportThreadChannel;
  readonly threadId: string;
  readonly customerId: string;
}

/**
 * The record of who an incident reached, written in the same transaction as the message it
 * describes. Business chats, NEXA tickets and RickPanel tickets share it; each channel keeps
 * its own delivery rules.
 */
export class IncidentCareService {
  constructor(private readonly repository: DrizzleIncidentCareRepository) {}

  /** The questions staff still need answered, as one template key. Known answers are skipped. */
  intakeQuestion(missing: readonly string[]): TemplateKey | null {
    const app = missing.includes('APP');
    const error = missing.includes('ERROR');
    return app && error
      ? 'bot.support.ai_incident_ask_both'
      : app
        ? 'bot.support.ai_incident_ask_app'
        : error
          ? 'bot.support.ai_incident_ask_error'
          : null;
  }

  async firstIntake(
    scope: TenantContext,
    incidentId: string,
    thread: ThreadRef,
    tx: TransactionScope,
  ): Promise<boolean> {
    return this.repository.firstIntake(scope, { incidentId, ...thread }, tx);
  }

  async noteOverdue(
    scope: TenantContext,
    incident: { readonly incidentId: string; readonly version: number },
    thread: ThreadRef,
    ticketMessageId: string | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.repository.record(
      scope,
      {
        incidentId: incident.incidentId,
        incidentVersion: incident.version,
        ...thread,
        source: 'OVERDUE_INTAKE',
        state: 'HUMAN_OWNED',
        ticketMessageId,
        intake: true,
        now,
      },
      tx,
    );
  }

  async noteReply(
    scope: TenantContext,
    notice: { readonly incidentId: string; readonly version: number; readonly resolved: boolean },
    thread: ThreadRef,
    message: { readonly outboundId?: string; readonly ticketMessageId?: string },
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    if (notice.resolved) {
      const messageId =
        thread.channel === 'BUSINESS' ? message.outboundId : message.ticketMessageId;
      if (!messageId) throw new Error('Missing recovery delivery reference.');
      await this.repository.recordRecovery(
        scope,
        {
          incidentId: notice.incidentId,
          customerId: thread.customerId,
          channel: thread.channel,
          messageId,
          createdAt: now,
        },
        tx,
      );
      return;
    }
    await this.repository.record(
      scope,
      {
        incidentId: notice.incidentId,
        incidentVersion: notice.version,
        ...thread,
        source: 'REPLY',
        state: 'WAITING',
        outboundId: message.outboundId ?? null,
        ticketMessageId: message.ticketMessageId ?? null,
        now,
      },
      tx,
    );
  }

  /** A later message, a human hold or disabled AI must never erase the customer's refusal. */
  async recordOptOut(
    scope: TenantContext,
    customerId: string,
    text: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    if (customerOutcome(text) === 'OPT_OUT')
      await this.repository.optOut(scope, customerId, true, now, tx);
  }

  /** The customer's own words only. Returns true when they asked not to be followed up. */
  async heard(
    scope: TenantContext,
    thread: ThreadRef,
    text: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<'OPT_OUT' | 'RECOVERED' | null> {
    const outcome = customerOutcome(text);
    // The intake transaction has already persisted OPT_OUT. Only acknowledge it here.
    if (outcome === 'RECOVERED') await this.repository.recovered(scope, thread, now, tx);
    return outcome;
  }
}
