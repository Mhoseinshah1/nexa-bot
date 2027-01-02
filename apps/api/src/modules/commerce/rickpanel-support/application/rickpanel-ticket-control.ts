import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DrizzleSupportAiTicketRepository } from '../../../control/support-ai/infrastructure/drizzle-support-ai-ticket.repository.js';

/**
 * Who answers a ticket, in the support AI's own hold row. Taking over ends the current
 * epoch, so an answer already being written or waiting to leave is dropped at its own check.
 */
export class TicketAiControl {
  constructor(
    private readonly tickets: Pick<
      DrizzleSupportAiTicketRepository,
      'hold' | 'writeHold' | 'queued' | 'finish'
    >,
  ) {}

  async takeOver(scope: TenantContext, ticketId: string, now: Date, tx: TransactionScope) {
    const hold = await this.tickets.hold(scope, ticketId, tx);
    if (hold?.state === 'HANDOFF_REQUIRED' && hold.handoffKind === 'HARD') return;
    const queued = await this.tickets.queued(scope, ticketId, tx);
    if (queued !== null)
      await this.tickets.finish(scope, queued.id, { outcome: 'dropped_epoch', now }, tx);
    await this.tickets.writeHold(
      scope,
      {
        ticketId,
        state: 'HANDOFF_REQUIRED',
        epoch: (hold?.epoch ?? 0) + 1,
        handoffKind: 'HARD',
        handoffReason: null,
        heldAt: now,
      },
      now,
      tx,
    );
  }

  /** Only a person gives a ticket back. Messages already answered by staff stay answered. */
  async returnToAssistant(scope: TenantContext, ticketId: string, now: Date, tx: TransactionScope) {
    const hold = await this.tickets.hold(scope, ticketId, tx);
    if (hold === null || hold.state === 'AI_ACTIVE') return;
    await this.tickets.writeHold(
      scope,
      {
        ticketId,
        state: 'AI_ACTIVE',
        epoch: hold.epoch + 1,
        handoffKind: null,
        handoffReason: null,
        heldAt: now,
      },
      now,
      tx,
    );
  }
}
