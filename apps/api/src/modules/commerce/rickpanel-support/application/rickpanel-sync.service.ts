import {
  RICKPANEL_TICKET_TEXT_MAX,
  TICKET_ERROR_CODES,
  TICKET_MESSAGE_MAX_LENGTH,
  errors,
  isNexaError,
  isSendableProviderUsername,
  systemJobActor,
  type BotInstanceId,
  type Clock,
  type CorrelationId,
  type IdGenerator,
  type Logger,
  type RickpanelIdentityState,
  type TenantContext,
  type UnitOfWork,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  sameSubscription,
  type RickpanelConnection,
  type RickpanelSupportAdapter,
  type RickpanelTicketDetailWire,
} from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { CustomerRepository } from '../../customers/application/ports.js';
import type { TicketService } from '../../tickets/application/ticket.service.js';
import type {
  DrizzleRickpanelSupportRepository,
  RickpanelConfigRow,
  RickpanelTicketRow,
} from '../infrastructure/drizzle-rickpanel-support.repository.js';
import type { RickpanelConnector } from './rickpanel-connector.js';
import {
  attachmentsOf,
  isCustomerMessage,
  remoteMessageKey,
  sameText,
} from './rickpanel-ticket-rules.js';

const LEASE_MS = 120_000;
const EVERY_MS = 60_000;
/** Shorter than the hour a closed ticket stays listed, so a change is seen before it goes. */
const BACKOFF_MAX_MS = 30 * 60_000;
/** Details read in one pass. The rest wait for the next one, oldest change first. */
const DETAILS_PER_PASS = 10;
/** A message older than this is part of the record, not a request waiting for an answer. */
const REQUEST_MAX_AGE_MS = 24 * 3_600_000;

interface Identity {
  readonly state: RickpanelIdentityState;
  readonly customerId: string | null;
  readonly serviceId: string | null;
}

/** A steady offset per panel, so many panels never ask in the same second. */
export function staggerMs(panelId: string): number {
  let hash = 0;
  for (const char of panelId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 20_000;
}

/**
 * Copies a RickPanel support desk into NEXA. The remote desk stays the authority on what was
 * said; NEXA decides who said it, from its own service rows and the panel's account record,
 * never from the words of the ticket. Nothing is ever deleted on either side.
 */
export class RickpanelSyncService {
  constructor(
    private readonly deps: {
      readonly repository: DrizzleRickpanelSupportRepository;
      readonly connector: RickpanelConnector;
      readonly adapter: RickpanelSupportAdapter;
      readonly tickets: Pick<TicketService, 'openByCustomer' | 'replyByCustomer'>;
      readonly categories: { firstActive(scope: TenantContext): Promise<string | null> };
      readonly customers: Pick<CustomerRepository, 'findById'>;
      /** A person answered on the panel: the assistant stops and staff own the ticket. */
      readonly humanTookOver: (
        scope: TenantContext,
        ticketId: string,
        now: Date,
        tx: TransactionScope,
      ) => Promise<void>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly scopeActivity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly logger: Pick<Logger, 'warn'>;
    },
  ) {}

  /** One panel of this store, if one is due. */
  async pass(scope: TenantContext): Promise<boolean> {
    const now = this.deps.clock.now();
    const until = new Date(now.getTime() + LEASE_MS);
    const config = await this.deps.uow.run(scope, async (tx) =>
      (await this.deps.scopeActivity.scopeIsActive(scope, tx))
        ? this.deps.repository.claimSync(scope, now, until, tx)
        : null,
    );
    if (config === null) return false;
    let failure: string | null;
    let waitMs: number | null = null;
    let complete = true;
    try {
      const result = await this.panel(scope, config, until);
      failure = result.failure;
      waitMs = result.retryAfterMs ?? null;
      complete = result.complete ?? true;
    } catch (error) {
      // The class only. A panel's words and a customer's never reach a log line.
      this.deps.logger.warn(
        { panelId: config.panelId, err: error instanceof Error ? error.name : 'unknown' },
        'RickPanel ticket sync failed',
      );
      failure = 'INTERNAL';
    }
    const done = this.deps.clock.now();
    const failures = failure === null ? 0 : config.failures + 1;
    const delay =
      failure === null
        ? complete
          ? EVERY_MS + staggerMs(config.panelId)
          : 5_000
        : Math.max(waitMs ?? 0, Math.min(EVERY_MS * 2 ** Math.min(failures, 6), BACKOFF_MAX_MS));
    await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.finishSync(
        scope,
        config.panelId,
        until,
        {
          nextSyncAt: new Date(done.getTime() + delay),
          failures,
          lastError: failure,
          ...(failure === null ? { lastSyncAt: done } : {}),
        },
        tx,
      ),
    );
    return true;
  }

  private async panel(
    scope: TenantContext,
    config: RickpanelConfigRow,
    until: Date,
  ): Promise<{ failure: string | null; retryAfterMs?: number | null; complete?: boolean }> {
    const connection = await this.deps.connector.connect(scope, config.panelId);
    if (connection === null) return { failure: 'PANEL_UNAVAILABLE' };
    if (!(await this.deps.connector.admit(scope, true))) return { failure: null, complete: false };
    const listed = await this.deps.adapter.list(connection);
    if (!listed.ok) return { failure: listed.failure, retryAfterMs: listed.retryAfterMs ?? null };
    const remote = listed.value;
    const known = await this.deps.repository.known(
      scope,
      config.panelId,
      remote.map((ticket) => ticket.id),
    );
    await this.reconcileMissing(scope, known, new Set(remote.map((ticket) => ticket.id)));
    const changed = remote
      .filter((ticket) => {
        const row = known.get(ticket.id);
        return (
          row === undefined ||
          row.ticket.status === 'unavailable' ||
          row.ticket.username !== (ticket.username?.slice(0, 200) ?? null) ||
          row.uncertain ||
          row.ticket.syncedUpdatedAt?.getTime() !== ticket.updated_at.getTime() ||
          // Two messages inside one second leave `updated_at` where it was.
          (ticket.message_count !== undefined && ticket.message_count !== row.messages)
        );
      })
      .sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());
    let read = 0;
    for (const ticket of changed) {
      if (read >= DETAILS_PER_PASS || this.deps.clock.now().getTime() > until.getTime() - 45_000)
        return { failure: null, complete: false };
      if (!(await this.deps.connector.admit(scope, true)))
        return { failure: null, complete: false };
      read += 1;
      const askedAt = this.deps.clock.now();
      const detail = await this.deps.adapter.detail(connection, ticket.id);
      if (!detail.ok) {
        // A ticket that went between the list and the read: the next list decides what it is.
        if (detail.status === 404) continue;
        return { failure: detail.failure, retryAfterMs: detail.retryAfterMs ?? null };
      }
      if (detail.value.id !== ticket.id || detail.value.messages === undefined)
        return { failure: 'MALFORMED_RESPONSE' };
      await this.ticket(scope, config, connection, detail.value, askedAt);
    }
    return { failure: null };
  }

  /** Gone from the list is not closed and not answered. It is unavailable until it returns. */
  private async reconcileMissing(
    scope: TenantContext,
    known: Awaited<ReturnType<DrizzleRickpanelSupportRepository['known']>>,
    listed: ReadonlySet<number>,
  ): Promise<void> {
    const gone = [...known.values()].filter(
      ({ ticket }) => ticket.status === 'open' && !listed.has(ticket.remoteId),
    );
    if (gone.length === 0) return;
    const now = this.deps.clock.now();
    await this.deps.uow.run(scope, async (tx) => {
      for (const { ticket } of gone) {
        await this.deps.repository.patchTicket(
          scope,
          ticket.id,
          { status: 'unavailable', missingSince: ticket.missingSince ?? now, updatedAt: now },
          tx,
        );
        await this.deps.repository.dropReplies(scope, ticket.id, 'UNAVAILABLE', now, tx);
      }
    });
  }

  private async ticket(
    scope: TenantContext,
    config: RickpanelConfigRow,
    connection: RickpanelConnection,
    remote: RickpanelTicketDetailWire,
    askedAt: Date,
  ): Promise<void> {
    const syncFrom = config.syncFrom ?? askedAt;
    const row = await this.deps.uow.run(scope, async (tx) => {
      const now = this.deps.clock.now();
      const ticket = await this.deps.repository.upsertTicket(
        scope,
        {
          id: this.deps.ids.uuid(),
          panelId: config.panelId,
          remoteId: remote.id,
          subject: remote.subject.slice(0, 300),
          username: remote.username?.slice(0, 200) ?? null,
          status: remote.status === 'closed' ? 'closed' : 'open',
          remoteUpdatedAt: remote.updated_at,
          now,
        },
        tx,
      );
      const local = await this.deps.repository.messages(scope, ticket.id, tx);
      const seen = new Set(local.flatMap((m) => (m.remoteId === null ? [] : [m.remoteId])));
      const unmatched = local.filter((m) => m.remoteId === null && m.sender !== 'CUSTOMER');
      let unread = ticket.unread;
      let person = false;
      const messages = [...(remote.messages ?? [])].sort((a, b) => a.id - b.id);
      for (const message of messages) {
        if (seen.has(message.id)) continue;
        const customer = isCustomerMessage(message);
        if (!customer) {
          // NEXA's own answer coming back is the same message, never a second one.
          const own = unmatched.findIndex(
            (m) =>
              ['SENDING', 'SENT', 'UNKNOWN'].includes(m.state ?? '') &&
              sameText(m.body, message.body),
          );
          const mine = own === -1 ? undefined : unmatched.splice(own, 1)[0];
          if (mine !== undefined) {
            await this.deps.repository.settleMessage(
              scope,
              mine.id,
              ['SENDING', 'SENT', 'UNKNOWN'],
              {
                state: 'SENT',
                remoteId: message.id,
                claimedUntil: null,
                failureCode: null,
                updatedAt: now,
              },
              tx,
            );
            continue;
          }
        }
        await this.deps.repository.addRemoteMessage(
          scope,
          {
            id: this.deps.ids.uuid(),
            ticketId: ticket.id,
            remoteId: message.id,
            sender: customer ? 'CUSTOMER' : 'STAFF',
            body: Array.from(message.body).slice(0, RICKPANEL_TICKET_TEXT_MAX).join(''),
            attachments: attachmentsOf(message),
            at: message.created_at,
            now,
          },
          tx,
        );
        if (message.created_at < syncFrom) continue;
        if (customer) unread = true;
        else person = true;
      }
      // An uncertain send the panel does not show was not received. Staff may send it again.
      for (const lost of unmatched)
        if (lost.state === 'UNKNOWN' && lost.updatedAt < askedAt)
          await this.deps.repository.settleMessage(
            scope,
            lost.id,
            ['UNKNOWN'],
            { state: 'FAILED', failureCode: 'NOT_RECEIVED', updatedAt: now },
            tx,
          );
      if (person) {
        await this.deps.repository.dropReplies(scope, ticket.id, 'HUMAN_REPLIED', now, tx);
        if (ticket.ticketId === null)
          await this.deps.repository.patchTicket(
            scope,
            ticket.id,
            { personSince: now, updatedAt: now },
            tx,
          );
        if (ticket.ticketId !== null)
          await this.deps.humanTookOver(scope, ticket.ticketId, now, tx);
      }
      const last = messages.at(-1);
      const lastIsOwn =
        last !== undefined &&
        !isCustomerMessage(last) &&
        local.some((m) => m.sender === 'ASSISTANT' && sameText(m.body, last.body));
      const username = remote.username?.slice(0, 200) ?? null;
      const changed = username !== ticket.username;
      if (changed) await this.deps.repository.dropReplies(scope, ticket.id, 'IDENTITY', now, tx);
      const patch = {
        ...(changed
          ? {
              identity: 'UNLINKED',
              customerId: null,
              serviceId: null,
              ticketId: null,
              linkedByAdminId: null,
            }
          : {}),
        subject: remote.subject.slice(0, 300),
        username,
        status: remote.status === 'closed' ? 'closed' : 'open',
        missingSince: null,
        remoteUpdatedAt: remote.updated_at,
        unread,
        ...(last === undefined
          ? {}
          : {
              lastSender: isCustomerMessage(last) ? 'CUSTOMER' : lastIsOwn ? 'ASSISTANT' : 'STAFF',
            }),
        updatedAt: now,
      };
      await this.deps.repository.patchTicket(scope, ticket.id, patch, tx);
      return { ...ticket, ...patch };
    });
    const settled = await this.deliver(scope, config, connection, row);
    const now = this.deps.clock.now();
    await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.patchTicket(
        scope,
        row.id,
        {
          ...(settled.done ? { syncedUpdatedAt: remote.updated_at } : {}),
          syncError: settled.error,
          updatedAt: now,
        },
        tx,
      ),
    );
  }

  /** Customer messages that are still a request: new, recent and not yet answered by a person. */
  private async waiting(scope: TenantContext, ticketId: string, syncFrom: Date) {
    const messages = await this.deps.repository.messages(scope, ticketId);
    const answered = Math.max(
      0,
      ...messages.flatMap((m) => (m.sender === 'STAFF' && m.remoteId !== null ? [m.remoteId] : [])),
    );
    const oldest = Math.max(
      syncFrom.getTime(),
      this.deps.clock.now().getTime() - REQUEST_MAX_AGE_MS,
    );
    return messages.filter(
      (m) =>
        m.sender === 'CUSTOMER' &&
        m.ticketMessageId === null &&
        m.remoteId !== null &&
        m.remoteId > answered &&
        m.createdAt.getTime() >= oldest,
    );
  }

  /** Puts new requests into the customer's NEXA ticket, once the sender is proven. */
  async deliver(
    scope: TenantContext,
    config: RickpanelConfigRow,
    connection: RickpanelConnection | null,
    ticket: RickpanelTicketRow,
  ): Promise<{ done: boolean; error: string | null }> {
    const waiting = await this.waiting(scope, ticket.id, config.syncFrom ?? this.deps.clock.now());
    if (waiting.length === 0 && ticket.identity !== 'UNLINKED' && ticket.linkedByAdminId === null)
      return { done: true, error: ticket.syncError };
    const identity = await this.identify(scope, connection, ticket);
    if (identity === null) return { done: false, error: 'IDENTITY_UNAVAILABLE' };
    const now = this.deps.clock.now();
    const same =
      identity.state === 'VERIFIED' &&
      identity.customerId === ticket.customerId &&
      identity.serviceId === ticket.serviceId;
    const current = await this.deps.uow.run(scope, async (tx) => {
      const row = await this.deps.repository.ticket(scope, ticket.id, tx, true);
      if (
        row === null ||
        row.username !== ticket.username ||
        row.customerId !== ticket.customerId ||
        row.serviceId !== ticket.serviceId ||
        row.ticketId !== ticket.ticketId ||
        row.linkedByAdminId !== ticket.linkedByAdminId
      )
        return false;
      await this.deps.repository.patchTicket(
        scope,
        ticket.id,
        {
          identity: identity.state,
          customerId: identity.customerId,
          serviceId: identity.serviceId,
          // Another owner never inherits the previous owner's conversation.
          ...(same ? {} : { ticketId: null, linkedByAdminId: null }),
          updatedAt: now,
        },
        tx,
      );
      if (!same) await this.deps.repository.dropReplies(scope, ticket.id, 'IDENTITY', now, tx);
      return true;
    });
    if (!current) return { done: false, error: 'IDENTITY_UNAVAILABLE' };
    if (identity.state !== 'VERIFIED' || identity.customerId === null)
      return { done: true, error: null };
    let ticketId = same ? ticket.ticketId : null;
    // Someone answered before a NEXA ticket existed. The first one opens in that person's hands.
    const person =
      ticketId === null &&
      (((await this.deps.repository.ticket(scope, ticket.id))?.personSince ?? null) !== null ||
        (await this.deps.repository.messages(scope, ticket.id)).some((m) => m.sender === 'STAFF'));
    for (const message of waiting) {
      const text = message.body.trim();
      if (text === '') {
        // A file alone cannot be read by the assistant. A person looks at it on the desk.
        if (ticketId !== null)
          await this.deps.uow.run(scope, (tx) =>
            this.deps.humanTookOver(scope, ticketId as string, now, tx),
          );
        continue;
      }
      const posted = await this.post(scope, ticket.id, identity.customerId, ticketId, {
        remoteId: message.remoteId as number,
        text,
      });
      if (typeof posted === 'string') return { done: true, error: posted };
      const previousTicketId = ticketId;
      const linked = await this.deps.uow.run(scope, async (tx) => {
        // A manual reassignment or sync can win while the NEXA ticket is being posted.
        const row = await this.deps.repository.ticket(scope, ticket.id, tx, true);
        if (
          row === null ||
          row.identity !== 'VERIFIED' ||
          row.username !== ticket.username ||
          row.customerId !== identity.customerId ||
          row.serviceId !== identity.serviceId ||
          row.ticketId !== previousTicketId
        )
          return false;
        await this.deps.repository.mirrored(scope, message.id, posted.messageId, now, tx);
        await this.deps.repository.patchTicket(
          scope,
          ticket.id,
          { ticketId: posted.ticketId, updatedAt: now },
          tx,
        );
        if (person || message.attachments.length > 0)
          await this.deps.humanTookOver(scope, posted.ticketId, now, tx);
        return true;
      });
      if (!linked) return { done: false, error: 'IDENTITY_UNAVAILABLE' };
      ticketId = posted.ticketId;
    }
    return { done: true, error: null };
  }

  private async post(
    scope: TenantContext,
    rowId: string,
    customerId: string,
    ticketId: string | null,
    message: { readonly remoteId: number; readonly text: string },
  ): Promise<{ ticketId: string; messageId: string } | string> {
    const customer = await this.deps.customers.findById(scope, customerId as UserId);
    if (customer === null || customer.firstBotInstanceId === null) return 'NO_BOT';
    const points = Array.from(message.text);
    const input = {
      customerId: customer.id,
      botInstanceId: customer.firstBotInstanceId satisfies BotInstanceId,
      // The whole message stays on the RickPanel side of the conversation.
      text:
        points.length <= TICKET_MESSAGE_MAX_LENGTH
          ? message.text
          : points.slice(0, TICKET_MESSAGE_MAX_LENGTH - 1).join('') + '…',
      file: null,
      idempotencyKey: remoteMessageKey(rowId, message.remoteId),
    };
    const actor = systemJobActor(`rickpanel-sync:${rowId}`, rowId as CorrelationId);
    try {
      if (ticketId !== null) {
        try {
          const posted = await this.deps.tickets.replyByCustomer(scope, actor, {
            ...input,
            ticketId,
          });
          return { ticketId, messageId: posted.message.id };
        } catch (error) {
          // The NEXA ticket was closed meanwhile; the same remote ticket opens the next one.
          if (!isNexaError(error) || error.code !== TICKET_ERROR_CODES.TICKET_CLOSED) throw error;
        }
      }
      const categoryId = await this.deps.categories.firstActive(scope);
      if (categoryId === null) return 'NO_CATEGORY';
      const opened = await this.deps.tickets.openByCustomer(scope, actor, { ...input, categoryId });
      return { ticketId: opened.ticket.id, messageId: opened.message.id };
    } catch (error) {
      if (!isNexaError(error)) throw error;
      this.deps.logger.warn({ code: error.code }, 'A RickPanel message was not mirrored');
      return error.code === TICKET_ERROR_CODES.TICKET_OPEN_LIMIT ? 'OPEN_LIMIT' : 'NOT_MIRRORED';
    }
  }

  /**
   * Who owns this ticket: exactly one live service of this store on this panel with the
   * account's name, whose link carries the token the panel reports for that account now. Any
   * doubt is a person's to settle. Null means the panel could not be asked.
   */
  async identify(
    scope: TenantContext,
    connection: RickpanelConnection | null,
    ticket: RickpanelTicketRow,
  ): Promise<Identity | null> {
    const no = (state: RickpanelIdentityState): Identity => ({
      state,
      customerId: null,
      serviceId: null,
    });
    if (ticket.username === null || !isSendableProviderUsername(ticket.username))
      return no('MISSING');
    // A manual selection disambiguates local rows. It cannot replace current provider proof.
    const manual =
      ticket.linkedByAdminId !== null && ticket.serviceId !== null
        ? await this.deps.repository.service(scope, ticket.serviceId)
        : null;
    if (
      ticket.linkedByAdminId !== null &&
      (manual === null ||
        manual.customerId !== ticket.customerId ||
        manual.panelId !== ticket.panelId ||
        manual.state === 'TERMINATED' ||
        manual.username.toLowerCase() !== ticket.username.toLowerCase())
    )
      return no('STALE');
    const named =
      manual === null
        ? await this.deps.repository.servicesNamed(scope, ticket.panelId, ticket.username)
        : [manual];
    const [service] = named;
    if (service === undefined) return no('MISSING');
    if (named.length > 1) return no('AMBIGUOUS');
    if (service.missingOnPanelAt !== null) return no('STALE');
    if (connection === null || !(await this.deps.connector.admit(scope, true))) return null;
    const account = await this.deps.adapter.account(connection, ticket.username);
    if (!account.ok) return account.status === 404 ? no('STALE') : null;
    return account.value.username.toLowerCase() === ticket.username.toLowerCase() &&
      sameSubscription(account.value, service.subscriptionUrl)
      ? { state: 'VERIFIED', customerId: service.customerId, serviceId: service.id }
      : no('STALE');
  }

  /** Read the provider outside the write transaction. Never log or persist the proof. */
  async proveLink(scope: TenantContext, ticketId: string, serviceId: string, adminId: string) {
    const ticket = await this.deps.repository.ticket(scope, ticketId);
    const service = await this.deps.repository.service(scope, serviceId);
    if (ticket === null || service === null || service.state === 'TERMINATED')
      throw errors.notFound('rickpanel_support.not_found', 'No such ticket or service.');
    const config = await this.deps.repository.config(scope, ticket.panelId);
    if (!config?.readSideEffectAcknowledgedAt)
      throw errors.conflict('rickpanel_support.link_refused', 'Ticket read not acknowledged.');
    const connection = await this.deps.connector.connect(scope, ticket.panelId);
    if (connection === null || !(await this.deps.connector.admit(scope, false)))
      throw errors.conflict('rickpanel_support.link_refused', 'Panel unavailable.');
    const remote = await this.deps.adapter.detail(connection, ticket.remoteId);
    if (
      !remote.ok ||
      remote.value.id !== ticket.remoteId ||
      ticket.username === null ||
      remote.value.username !== ticket.username
    )
      throw errors.conflict(
        'rickpanel_support.link_refused',
        'Ticket owner could not be verified.',
      );
    const identity = await this.identify(scope, connection, {
      ...ticket,
      linkedByAdminId: adminId,
      serviceId,
      customerId: service.customerId,
    });
    if (identity?.state !== 'VERIFIED')
      throw errors.conflict(
        'rickpanel_support.link_refused',
        'Could not verify the current subscription.',
      );
    return {
      connection,
      ticketId,
      serviceId,
      adminId,
      customerId: service.customerId,
      subscriptionUrl: service.subscriptionUrl,
      username: ticket.username,
      panelId: ticket.panelId,
    };
  }

  /** Revalidate the chosen account against the exact records checked before the lock. */
  async link(
    scope: TenantContext,
    input: Awaited<ReturnType<RickpanelSyncService['proveLink']>>,
    tx: TransactionScope,
  ): Promise<RickpanelTicketRow> {
    const ticket = await this.deps.repository.ticket(scope, input.ticketId, tx, true);
    const service = await this.deps.repository.service(scope, input.serviceId, tx);
    if (ticket === null || service === null || service.state === 'TERMINATED')
      throw errors.notFound('rickpanel_support.not_found', 'No such ticket or service.');
    if (
      service.panelId !== ticket.panelId ||
      ticket.panelId !== input.panelId ||
      service.customerId !== input.customerId ||
      service.subscriptionUrl !== input.subscriptionUrl ||
      service.missingOnPanelAt !== null ||
      ticket.username !== input.username ||
      ticket.username === null ||
      ticket.username.toLowerCase() !== service.username.toLowerCase()
    )
      throw errors.conflict(
        'rickpanel_support.link_refused',
        'The service is not this ticket’s account on this panel.',
      );
    const now = this.deps.clock.now();
    const set = {
      identity: 'VERIFIED',
      customerId: service.customerId,
      serviceId: service.id,
      linkedByAdminId: input.adminId,
      ...(ticket.customerId === service.customerId && ticket.serviceId === service.id
        ? {}
        : { ticketId: null }),
      updatedAt: now,
    };
    await this.deps.repository.patchTicket(scope, ticket.id, set, tx);
    // An answer written from the previous owner's facts is never delivered to the new one.
    if (ticket.customerId !== service.customerId || ticket.serviceId !== service.id)
      await this.deps.repository.dropReplies(scope, ticket.id, 'IDENTITY', now, tx);
    return { ...ticket, ...set };
  }
}
