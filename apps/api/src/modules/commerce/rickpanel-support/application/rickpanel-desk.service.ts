import {
  DEFAULT_RICKPANEL_SUPPORT_CONFIG,
  PLATFORM_ERROR_CODES,
  RICKPANEL_TICKET_FILE_BYTES_MAX,
  errors,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type RickpanelSupportConfig,
  type RickpanelSupportConfigView,
  type RickpanelTicketDetail,
  type RickpanelTicketItem,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { runAuthorizedMutation } from '../../../platform/access/application/authorized-mutation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { RickpanelSupportAdapter } from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { TicketExternalChannel } from '../../tickets/application/ports.js';
import type { TicketService } from '../../tickets/application/ticket.service.js';
import {
  DrizzleRickpanelSupportRepository,
  type RickpanelConfigRow,
  type RickpanelMessageRow,
  type RickpanelTicketRow,
} from '../infrastructure/drizzle-rickpanel-support.repository.js';
import type { RickpanelConnector } from './rickpanel-connector.js';
import type { RickpanelSyncService } from './rickpanel-sync.service.js';
import type { TicketAiControl } from './rickpanel-ticket-control.js';
import {
  attachmentAllowed,
  isCustomerMessage,
  sameText,
  signatureMatches,
} from './rickpanel-ticket-rules.js';

const VIEW = 'tickets.view' satisfies PermissionKey;
const REPLY = 'tickets.reply' satisfies PermissionKey;
const CLOSE = 'tickets.close' satisfies PermissionKey;
const ASSIGN = 'tickets.assign' satisfies PermissionKey;
const CONFIGURE = 'rickpanel_support.configure' satisfies PermissionKey;

/** Bind a NEXA message to the route that was authorized when it was written. */
function linkedReplyKey(ticket: RickpanelTicketRow, messageId: string): string {
  const route = hashRequest({
    tenant: ticket.tenantId,
    panel: ticket.panelId,
    remote: ticket.remoteId,
    account: ticket.username,
    customer: ticket.customerId,
    service: ticket.serviceId,
    origin: ticket.ticketId,
  });
  return `ticket:${messageId}:${route}`;
}

const SEND_LEASE_MS = 60_000;
const SEND_ATTEMPTS = 5;
const SENDS_PER_PASS = 5;

export const RICKPANEL_SUPPORT_ERRORS = {
  NOT_FOUND: 'rickpanel_support.not_found',
  ACKNOWLEDGE: 'rickpanel_support.acknowledge_required',
  CHANGED: 'rickpanel_support.changed',
  UNLINKED: 'rickpanel_support.unlinked',
  FILE_REFUSED: 'rickpanel_support.file_refused',
  CLOSED: 'rickpanel_support.closed',
  PANEL: 'rickpanel_support.panel_unavailable',
  OFF: 'rickpanel_support.off',
} as const;

const configOf = (row: RickpanelConfigRow | null): RickpanelSupportConfig =>
  row === null
    ? DEFAULT_RICKPANEL_SUPPORT_CONFIG
    : ({
        syncEnabled: row.syncEnabled,
        assistEnabled: row.assistEnabled,
        autoReplyEnabled: row.autoReplyEnabled,
        wordsEnabled: row.wordsEnabled,
        deliveryChoice: row.deliveryChoice,
        emergencyMode: row.emergencyMode,
      } as RickpanelSupportConfig);

export interface RickpanelDeskDeps {
  readonly repository: DrizzleRickpanelSupportRepository;
  readonly idempotency: IdempotencyStore;
  readonly connector: RickpanelConnector;
  readonly adapter: RickpanelSupportAdapter;
  readonly sync: Pick<RickpanelSyncService, 'link' | 'deliver' | 'proveLink' | 'identify'>;
  readonly tickets: () => Pick<
    TicketService,
    'reply' | 'canStampReplyNotification' | 'attachmentFacts' | 'setStatus'
  >;
  readonly control: TicketAiControl;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * RickPanel tickets for the people and the assistant who answer them: the per-panel
 * switches, the inbox, and the lane that carries an answer back to the same remote ticket.
 * A verified ticket is answered through the ordinary ticket service, so assignment, the
 * assistant's holds and the audit are the ones every other ticket has.
 */
export class RickpanelDeskService implements TicketExternalChannel {
  constructor(private readonly deps: RickpanelDeskDeps) {}

  // --- configuration ---------------------------------------------------------------------

  async configs(scope: TenantContext, actor: ActorContext): Promise<RickpanelSupportConfigView[]> {
    await this.deps.guard.check(scope, actor, VIEW);
    return (await this.deps.repository.panels(scope)).map((panel) => ({
      panelId: panel.id,
      panelName: panel.name,
      version: panel.config?.version ?? 0,
      config: configOf(panel.config),
      lastSyncAt: panel.config?.lastSyncAt?.toISOString() ?? null,
      lastError: panel.config?.lastError ?? null,
      nextSyncAt: panel.config?.nextSyncAt?.toISOString() ?? null,
    }));
  }

  async configure(
    scope: TenantContext,
    actor: ActorContext,
    panelId: string,
    input: {
      readonly expectedVersion: number;
      readonly config: RickpanelSupportConfig;
      readonly acknowledgeReadSideEffect: boolean;
    },
  ): Promise<void> {
    const entity = {
      action: 'rickpanel_support.configure',
      entityType: 'Panel',
      entityId: panelId,
    };
    await this.mutate(scope, actor, CONFIGURE, entity, async (tx) => {
      const panel = (await this.deps.repository.panels(scope)).find((p) => p.id === panelId);
      if (panel === undefined) throw this.notFound();
      const before = await this.deps.repository.config(scope, panelId, tx, true);
      if ((before?.version ?? 0) !== input.expectedVersion)
        throw errors.conflict(
          RICKPANEL_SUPPORT_ERRORS.CHANGED,
          'These settings changed since they were read.',
        );
      const { config } = input;
      if (
        config.syncEnabled &&
        before?.syncEnabled !== true &&
        input.acknowledgeReadSideEffect !== true
      )
        throw errors.validation(
          RICKPANEL_SUPPORT_ERRORS.ACKNOWLEDGE,
          'Synchronising marks the panel’s tickets as read. Confirm that first.',
        );
      await this.deps.repository.saveConfig(
        scope,
        panelId,
        config,
        before,
        this.deps.clock.now(),
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        { ...entity, before: { ...configOf(before) }, after: { ...config }, result: 'SUCCESS' },
        tx,
      );
    });
  }

  // --- reading ---------------------------------------------------------------------------

  private item(
    entry: Awaited<ReturnType<DrizzleRickpanelSupportRepository['inbox']>>[number],
  ): RickpanelTicketItem {
    const { row } = entry;
    return {
      id: row.id,
      panelId: row.panelId,
      panelName: entry.panelName,
      remoteId: row.remoteId,
      subject: row.subject,
      username: row.username,
      identity: row.identity as RickpanelTicketItem['identity'],
      ticketId: row.ticketId,
      ticketNumber: entry.ticketNumber?.toString() ?? null,
      serviceId: row.serviceId,
      status: row.status as RickpanelTicketItem['status'],
      unread: row.unread,
      lastActivityAt: row.remoteUpdatedAt.toISOString(),
      lastSender: row.lastSender as RickpanelTicketItem['lastSender'],
      owner:
        row.ticketId === null
          ? 'NONE'
          : entry.automatic !== true ||
              entry.assignedAdminId !== null ||
              entry.hold === 'HANDOFF_REQUIRED'
            ? 'HUMAN'
            : 'AI',
      syncError: row.syncError,
      failedReplies: entry.failed,
    };
  }

  async list(
    scope: TenantContext,
    actor: ActorContext,
    query: {
      readonly status?: 'open' | 'closed' | 'waiting' | 'attention' | undefined;
      readonly panelId?: string | undefined;
      readonly search?: string | undefined;
      readonly cursor?: string | undefined;
    },
  ) {
    await this.deps.guard.check(scope, actor, VIEW);
    const [at, id] = query.cursor?.split('_') ?? [];
    const before =
      at !== undefined && id !== undefined && /^[0-9a-f-]{36}$/u.test(id) && /^\d{1,15}$/u.test(at)
        ? { at: new Date(Number(at)), id }
        : undefined;
    const rows = await this.deps.repository.inbox(scope, { ...query, before });
    const page = rows.slice(0, DrizzleRickpanelSupportRepository.page);
    const last = page.at(-1)?.row;
    return {
      tickets: page.map((entry) => this.item(entry)),
      nextCursor:
        rows.length > page.length && last !== undefined
          ? `${String(last.remoteUpdatedAt.getTime())}_${last.id}`
          : null,
    };
  }

  async detail(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<RickpanelTicketDetail> {
    await this.deps.guard.check(scope, actor, VIEW);
    const [entry] = await this.deps.repository.inbox(scope, { id });
    if (entry === undefined) throw this.notFound();
    const [messages, draft] = await Promise.all([
      this.deps.repository.messages(scope, id),
      this.deps.repository.draft(scope, id),
    ]);
    return {
      ticket: this.item(entry),
      draft:
        draft === null
          ? null
          : {
              state: draft.state as 'QUEUED',
              body: draft.body,
              current: draft.sourceMessageId === newestRead(messages)?.id,
            },
      assistEnabled: entry.assist === true,
      automatic: entry.automatic === true,
      emergency:
        (entry.emergency ?? 'OFF') !== 'OFF' &&
        entry.row.identity === 'VERIFIED' &&
        entry.row.serviceId !== null,
      messages: messages.map((message) => ({
        id: message.id,
        sender: message.sender as 'CUSTOMER',
        body: message.body,
        at: message.createdAt.toISOString(),
        state: message.state as null,
        attachments: [...message.attachments],
      })),
    };
  }

  /** The link the ordinary ticket page shows, so both pages open the same conversation. */
  async forNexaTicket(scope: TenantContext, ticketId: string): Promise<string | null> {
    return (await this.deps.repository.byNexaTicket(scope, ticketId))?.id ?? null;
  }

  async attachment(scope: TenantContext, actor: ActorContext, id: string, attachmentId: number) {
    await this.deps.guard.check(scope, actor, VIEW);
    const ticket = await this.deps.repository.ticket(scope, id);
    const file = (ticket === null ? [] : await this.deps.repository.messages(scope, id))
      .flatMap((message) => message.attachments)
      .find((candidate) => candidate.id === attachmentId);
    // The id must be one this store's own conversation listed, and a type policy allows.
    if (ticket === null || file === undefined || !file.allowed) throw this.notFound();
    const connection = await this.deps.connector.connect(scope, ticket.panelId);
    if (connection === null || !(await this.deps.connector.admit(scope, false)))
      throw this.panelUnavailable();
    const answer = await this.deps.adapter.attachment(connection, file.id);
    if (!answer.ok) throw answer.status === 404 ? this.notFound() : this.panelUnavailable();
    if (
      answer.value.byteLength > RICKPANEL_TICKET_FILE_BYTES_MAX ||
      !signatureMatches(file.contentType, answer.value)
    )
      throw errors.validation(
        RICKPANEL_SUPPORT_ERRORS.FILE_REFUSED,
        'The file is not what its type says.',
      );
    return { filename: file.filename, contentType: file.contentType, bytes: answer.value };
  }

  // --- commands --------------------------------------------------------------------------

  async reply(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: { readonly body: string; readonly idempotencyKey: string },
  ): Promise<void> {
    await this.deps.guard.check(scope, actor, REPLY);
    const ticket = await this.deps.repository.ticket(scope, id);
    if (ticket === null) throw this.notFound();
    if (ticket.status !== 'open')
      throw errors.conflict(RICKPANEL_SUPPORT_ERRORS.CLOSED, 'Reopen the ticket first.');
    if (ticket.ticketId !== null) {
      await this.deps.tickets().reply(scope, actor, {
        ticketId: ticket.ticketId,
        text: input.body,
        idempotencyKey: input.idempotencyKey,
      });
      return;
    }
    // No verified owner yet: support can still answer on the desk the customer wrote to.
    const adminId = this.adminOf(actor);
    const entity = {
      action: 'rickpanel_support.reply',
      entityType: 'RickpanelTicket',
      entityId: id,
    };
    await this.mutate(scope, actor, REPLY, entity, async (tx) => {
      const key = `${actor.surface}:${adminId}:${input.idempotencyKey}`;
      const before = await this.deps.repository.replyByKey(scope, key, tx);
      if (before !== null) {
        if (before.rickpanelTicketId === id && before.body === input.body) return;
        throw errors.conflict(RICKPANEL_SUPPORT_ERRORS.CHANGED, 'That key was already used.');
      }
      const current = await this.deps.repository.ticket(scope, id, tx, true);
      if (
        current === null ||
        current.status !== 'open' ||
        current.ticketId !== null ||
        current.username !== ticket.username ||
        current.customerId !== ticket.customerId ||
        current.serviceId !== ticket.serviceId
      )
        throw errors.conflict(RICKPANEL_SUPPORT_ERRORS.CHANGED, 'The conversation changed.');
      const messageId = this.deps.ids.uuid();
      const now = this.deps.clock.now();
      await this.deps.repository.queueReply(
        scope,
        {
          id: messageId,
          ticketId: id,
          sender: 'STAFF',
          body: input.body,
          ticketMessageId: null,
          adminId,
          idempotencyKey: key,
          now,
        },
        tx,
      );
      await this.deps.repository.patchTicket(scope, id, { unread: false, updatedAt: now }, tx);
      await this.deps.audit.record(
        scope,
        actor,
        { ...entity, before: null, after: { messageId }, result: 'SUCCESS' },
        tx,
      );
    });
  }

  async action(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    action: 'CLOSE' | 'REOPEN' | 'TAKE_OVER' | 'RETURN_TO_AI' | 'MARK_READ',
    idempotencyKey: string,
  ): Promise<void> {
    const permission = action === 'CLOSE' || action === 'REOPEN' ? CLOSE : REPLY;
    const entity = {
      action: `rickpanel_support.${action.toLowerCase()}`,
      entityType: 'RickpanelTicket',
      entityId: id,
    };
    const requestHash = hashRequest({ ...entity, adminId: this.adminOf(actor) });
    const store = this.deps.idempotency;
    const apply = async (
      tx: TransactionScope,
      row: RickpanelTicketRow,
      remote: { status: string; updatedAt: Date } | null,
    ) => {
      const now = this.deps.clock.now();
      if (action === 'TAKE_OVER' || action === 'CLOSE') {
        await this.deps.repository.dropReplies(scope, id, 'HUMAN_OWNED', now, tx);
        if (row.ticketId !== null) await this.deps.control.takeOver(scope, row.ticketId, now, tx);
        else if (action === 'TAKE_OVER')
          await this.deps.repository.patchTicket(
            scope,
            id,
            { personSince: now, updatedAt: now },
            tx,
          );
      }
      if (action === 'RETURN_TO_AI') {
        if (row.ticketId === null)
          throw errors.conflict(RICKPANEL_SUPPORT_ERRORS.UNLINKED, 'Verify the service first.');
        await this.deps.control.returnToAssistant(scope, row.ticketId, now, tx);
        await this.deps.repository.patchTicket(
          scope,
          id,
          { personSince: null, updatedAt: now },
          tx,
        );
      }
      await this.deps.repository.patchTicket(
        scope,
        id,
        {
          ...(remote === null ? {} : { status: remote.status, remoteUpdatedAt: remote.updatedAt }),
          ...(action === 'MARK_READ' || action === 'CLOSE' ? { unread: false } : {}),
          updatedAt: now,
        },
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...entity,
          before: { status: row.status, unread: row.unread },
          after: {
            status: remote?.status ?? row.status,
            unread: action === 'MARK_READ' || action === 'CLOSE' ? false : row.unread,
          },
          result: 'SUCCESS',
        },
        tx,
      );
    };

    // Local actions finish with the key. For panel writes commit a claim first, as in
    // OpsGroupService.sendTest. A lost CLOSE must never be repeated after a later REOPEN.
    const pending = await this.mutate(scope, actor, permission, entity, async (tx) => {
      const replay = await store.find<{ resultKey: string | null }>(
        scope,
        actor.surface,
        idempotencyKey,
        requestHash,
        tx,
      );
      if (replay !== null) {
        if (replay.result.resultKey === null) return null;
        const answer = await store.find<{ confirmed: boolean }>(
          scope,
          actor.surface,
          replay.result.resultKey,
          requestHash,
          tx,
        );
        if (answer === null)
          throw errors.conflict(
            PLATFORM_ERROR_CODES.IDEMPOTENCY_IN_FLIGHT,
            'The panel action has no confirmed result yet.',
          );
        if (!answer.result.confirmed) throw this.panelUnavailable();
        return null;
      }
      const ticket = await this.deps.repository.ticket(scope, id, tx, true);
      if (ticket === null) throw this.notFound();
      const resultKey =
        action === 'CLOSE' || action === 'REOPEN'
          ? `rickpanel:action:${this.deps.ids.uuid()}`
          : null;
      await rememberOnce(
        store,
        scope,
        actor.surface,
        idempotencyKey,
        requestHash,
        { resultKey },
        tx,
      );
      if (resultKey !== null) return { ticket, resultKey };
      await apply(tx, ticket, null);
      return null;
    });
    if (pending === null) return;

    const { ticket, resultKey } = pending;
    const connection = await this.deps.connector.connect(scope, ticket.panelId);
    const answer =
      connection !== null && (await this.deps.connector.admit(scope, false))
        ? await (action === 'CLOSE'
            ? this.deps.adapter.close(connection, ticket.remoteId)
            : this.deps.adapter.reopen(connection, ticket.remoteId))
        : null;
    const wanted = action === 'CLOSE' ? 'closed' : 'open';
    const remote =
      answer?.ok && answer.value.id === ticket.remoteId && answer.value.status === wanted
        ? { status: wanted, updatedAt: answer.value.updated_at }
        : null;
    await this.mutate(scope, actor, permission, entity, async (tx) => {
      if (remote !== null) {
        const current = await this.deps.repository.ticket(scope, id, tx, true);
        if (current === null) throw this.notFound();
        await apply(tx, current, remote);
      }
      await rememberOnce(
        store,
        scope,
        actor.surface,
        resultKey,
        requestHash,
        { confirmed: remote !== null },
        tx,
      );
    });
    if (remote === null) throw this.panelUnavailable();
  }

  async link(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    serviceId: string,
  ): Promise<void> {
    const entity = {
      action: 'rickpanel_support.link',
      entityType: 'RickpanelTicket',
      entityId: id,
    };
    await this.deps.guard.check(scope, actor, ASSIGN);
    const proof = await this.deps.sync.proveLink(scope, id, serviceId, this.adminOf(actor));
    const { ticket, config } = await this.mutate(scope, actor, ASSIGN, entity, async (tx) => {
      const before = await this.deps.repository.ticket(scope, id, tx, true);
      const linked = await this.deps.sync.link(scope, proof, tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...entity,
          before: { identity: before?.identity ?? null, serviceId: before?.serviceId ?? null },
          after: { identity: 'VERIFIED', serviceId },
          result: 'SUCCESS',
        },
        tx,
      );
      return {
        ticket: linked,
        config: await this.deps.repository.config(scope, linked.panelId, tx),
      };
    });
    // A question that was waiting only for its owner becomes an ordinary NEXA ticket now.
    if (config?.syncEnabled === true)
      await this.deps.sync.deliver(scope, config, proof.connection, ticket);
  }

  // --- TicketExternalChannel ---------------------------------------------------------------

  async accepts(
    scope: TenantContext,
    input: Parameters<TicketExternalChannel['accepts']>[1],
    tx: TransactionScope,
  ): ReturnType<TicketExternalChannel['accepts']> {
    const route = await this.deps.repository.routeOf(scope, input.ticketId, tx);
    if (route === null) return 'NATIVE';
    if (input.sender === 'CUSTOMER') return 'EXTERNAL';
    if (!route.linked) return 'REFUSED';
    if (input.file != null) {
      const file = {
        filename: input.file.fileName,
        contentType: input.file.mimeType,
        size: input.file.bytes.byteLength,
      };
      if (!attachmentAllowed(file)) return 'REFUSED';
    }
    if (input.sender === 'ADMIN') return route.row.status === 'open' ? 'EXTERNAL' : 'REFUSED';
    return (await this.mayAnswer(scope, route.row, input.body, tx)) ? 'EXTERNAL' : 'REFUSED';
  }

  /** The assistant's own conditions, asked when it writes and again when the message leaves. */
  private async mayAnswer(
    scope: TenantContext,
    ticket: RickpanelTicketRow,
    body: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (ticket.status !== 'open' || ticket.identity !== 'VERIFIED' || ticket.serviceId === null)
      return false;
    const config = await this.deps.repository.config(scope, ticket.panelId, tx);
    if (config?.syncEnabled !== true || !config.autoReplyEnabled) return false;
    const service = await this.deps.repository.service(scope, ticket.serviceId, tx);
    return (
      service !== null &&
      service.customerId === ticket.customerId &&
      service.state !== 'TERMINATED' &&
      // A link is a credential. It never travels through a support desk.
      (service.subscriptionUrl === null || !body.includes(service.subscriptionUrl)) &&
      !/\/sub\/[^\s/]{8,}/u.test(body)
    );
  }

  /** Whether the assistant may prepare an answer for a message that came from RickPanel. */
  async automatic(scope: TenantContext, ticketId: string, tx: TransactionScope): Promise<boolean> {
    const route = await this.deps.repository.routeOf(scope, ticketId, tx);
    if (route === null) return true;
    // A NEXA ticket is written just before its link, for the owner verified for that write.
    return (
      (route.linked || route.row.ticketId === null) && this.mayAnswer(scope, route.row, '', tx)
    );
  }

  /** After mirroring, an unlinked remote ticket is no longer authorized to use the assistant. */
  async automaticStillAllowed(
    scope: TenantContext,
    ticketId: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const route = await this.deps.repository.routeOf(scope, ticketId, tx);
    return route === null || (route.linked && this.mayAnswer(scope, route.row, '', tx));
  }

  async enqueue(
    scope: TenantContext,
    input: Parameters<TicketExternalChannel['enqueue']>[1],
    tx: TransactionScope,
  ): Promise<void> {
    const route = await this.deps.repository.routeOf(scope, input.ticketId, tx);
    if (route?.linked !== true)
      throw errors.conflict(RICKPANEL_SUPPORT_ERRORS.UNLINKED, 'The remote ticket is not linked.');
    await this.deps.repository.queueReply(
      scope,
      {
        id: this.deps.ids.uuid(),
        ticketId: route.row.id,
        sender: input.sender === 'AI' ? 'ASSISTANT' : 'STAFF',
        body: input.body,
        ...(input.file == null
          ? {}
          : {
              attachments: [
                {
                  id: 1,
                  filename: input.file.fileName,
                  contentType: input.file.mimeType,
                  size: input.file.bytes.byteLength,
                  // Shown by name. NEXA's own copy is on the NEXA ticket.
                  allowed: false,
                },
              ],
            }),
        ticketMessageId: input.messageId,
        adminId: input.adminId,
        idempotencyKey: linkedReplyKey(route.row, input.messageId),
        now: input.now,
      },
      tx,
    );
    if (input.sender !== 'ADMIN') return;
    await this.deps.repository.dropReplies(scope, route.row.id, 'HUMAN_REPLIED', input.now, tx);
    await this.deps.repository.patchTicket(
      scope,
      route.row.id,
      { unread: false, updatedAt: input.now },
      tx,
    );
  }

  // --- the lane --------------------------------------------------------------------------

  /** Sends what is due, oldest first per ticket. An uncertain send is never repeated. */
  async deliverDue(scope: TenantContext): Promise<number> {
    let sent = 0;
    for (; sent < SENDS_PER_PASS; sent += 1) if (!(await this.sendOne(scope))) break;
    return sent;
  }

  private async sendOne(scope: TenantContext): Promise<boolean> {
    const claim = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
      const now = this.deps.clock.now();
      await this.deps.repository.expireSending(scope, now, tx);
      const message = await this.deps.repository.claimReply(scope, now, tx);
      if (message === null) return null;
      const settle = (state: 'DROPPED' | 'FAILED', failureCode: string) =>
        this.deps.repository
          .settleMessage(
            scope,
            message.id,
            ['PENDING'],
            { state, failureCode, nextAttemptAt: null, updatedAt: now },
            tx,
          )
          .then(() => 'SETTLED' as const);
      const ticket = await this.deps.repository.ticket(scope, message.rickpanelTicketId, tx);
      if (ticket === null) return settle('FAILED', 'NOT_FOUND');
      if (
        message.ticketMessageId !== null &&
        (ticket.identity !== 'VERIFIED' ||
          ticket.ticketId === null ||
          message.idempotencyKey !== linkedReplyKey(ticket, message.ticketMessageId))
      )
        return settle('DROPPED', 'IDENTITY');
      if (message.sender === 'ASSISTANT') {
        // Everything that could have changed since it was written: the switch, the owner, the
        // incident, a person's reply, a newer question. Checked under the NEXA ticket's lock.
        if (
          !(await this.mayAnswer(scope, ticket, message.body, tx)) ||
          message.ticketMessageId === null ||
          !(await this.deps.tickets().canStampReplyNotification(scope, message.ticketMessageId, tx))
        )
          return settle('DROPPED', 'NO_LONGER_CURRENT');
      } else if (ticket.status !== 'open') return settle('FAILED', 'TICKET_CLOSED');
      await this.deps.repository.settleMessage(
        scope,
        message.id,
        ['PENDING'],
        {
          state: 'SENDING',
          attempts: message.attempts + 1,
          claimedUntil: new Date(now.getTime() + SEND_LEASE_MS),
          updatedAt: now,
        },
        tx,
      );
      return { message, ticket, file: message.attachments.length > 0 };
    });
    if (claim === null) return false;
    if (claim === 'SETTLED') return true;
    const { message, ticket } = claim;
    const connection = await this.deps.connector.connect(scope, ticket.panelId);
    const attachment =
      !claim.file || message.ticketMessageId === null
        ? null
        : await this.deps.tickets().attachmentFacts(scope, message.ticketMessageId);
    const file =
      attachment !== null && attachment.ticketId === ticket.ticketId ? attachment.file : null;
    const cached = await this.deps.repository.messages(scope, ticket.id);
    const seen = new Set(cached.flatMap((m) => (m.remoteId === null ? [] : [m.remoteId])));
    const ready = connection !== null && (await this.deps.connector.admit(scope, false));
    if (claim.file && file === null) {
      await this.settle(scope, message, { state: 'FAILED', failureCode: 'FILE_GONE' });
      return true;
    }
    if (!ready) {
      await this.retry(scope, message, 'PANEL_UNAVAILABLE', null);
      return true;
    }
    // The remote ticket itself may have changed owner before the next sync. Detail marks
    // the ticket read, so require the store's recorded acknowledgement for this read too.
    const config = await this.deps.repository.config(scope, ticket.panelId);
    if (!config?.readSideEffectAcknowledgedAt) {
      await this.settle(scope, message, { state: 'DROPPED', failureCode: 'NOT_ACKNOWLEDGED' });
      return true;
    }
    if (!(await this.deps.connector.admit(scope, true))) {
      await this.retry(scope, message, 'PANEL_UNAVAILABLE', null);
      return true;
    }
    const remote = await this.deps.adapter.detail(connection, ticket.remoteId);
    if (!remote.ok) {
      if (remote.status === 404)
        await this.settle(scope, message, { state: 'FAILED', failureCode: 'TICKET_GONE' });
      else await this.retry(scope, message, remote.failure, remote.retryAfterMs ?? null);
      return true;
    }
    if (
      remote.value.id !== ticket.remoteId ||
      (remote.value.username ?? null) !== ticket.username ||
      remote.value.status === 'closed'
    ) {
      await this.settle(scope, message, { state: 'DROPPED', failureCode: 'IDENTITY' });
      return true;
    }
    // Every retry, including staff attachments, checks the current provider identity.
    if (message.ticketMessageId !== null) {
      const identity = await this.deps.sync.identify(scope, connection, ticket);
      if (identity === null) {
        await this.retry(scope, message, 'IDENTITY_UNAVAILABLE', null);
        return true;
      }
      const current = await this.deps.repository.ticket(scope, ticket.id);
      if (
        identity.state !== 'VERIFIED' ||
        identity.customerId !== ticket.customerId ||
        identity.serviceId !== ticket.serviceId ||
        current?.status !== 'open' ||
        current.identity !== 'VERIFIED' ||
        message.idempotencyKey !== linkedReplyKey(current, message.ticketMessageId)
      ) {
        await this.settle(scope, message, { state: 'DROPPED', failureCode: 'IDENTITY' });
        return true;
      }
    }
    if (message.sender === 'ASSISTANT') {
      // The worker delivers before it syncs. A newer question or a human reply can already
      // be visible on the panel even while the NEXA ticket still authorizes our old answer.
      const messages = remote.value.messages;
      const last = messages?.reduce<number>((id, next) => Math.max(id, next.id), 0);
      if (
        remote.value.status !== 'open' ||
        messages === undefined ||
        (remote.value.message_count !== undefined &&
          remote.value.message_count !== messages.length) ||
        !last ||
        last !== Math.max(...seen) ||
        // Sync caches the remote question before verifying its identity. Until the
        // mirror is complete, the local ticket cannot prove the answer is current.
        cached.some(
          (m) => m.remoteId === last && m.sender === 'CUSTOMER' && m.ticketMessageId === null,
        )
      ) {
        await this.settle(scope, message, { state: 'DROPPED', failureCode: 'NO_LONGER_CURRENT' });
        return true;
      }
      // Local control can change during the detail and account calls too.
      const allowed = await this.deps.uow.run(scope, async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
        const current = await this.deps.repository.ticket(scope, ticket.id, tx);
        return (
          current !== null &&
          message.ticketMessageId !== null &&
          message.idempotencyKey === linkedReplyKey(current, message.ticketMessageId) &&
          (await this.mayAnswer(scope, current, message.body, tx)) &&
          (await this.deps.tickets().canStampReplyNotification(scope, message.ticketMessageId, tx))
        );
      });
      if (allowed === null) return false;
      if (!allowed) {
        await this.settle(scope, message, { state: 'DROPPED', failureCode: 'NO_LONGER_CURRENT' });
        return true;
      }
    }
    const answer = await this.deps.adapter.reply(
      connection,
      ticket.remoteId,
      message.body,
      file === null
        ? null
        : { fileName: file.fileName, contentType: file.mimeType, bytes: file.bytes },
    );
    if (answer.ok) {
      const own = (answer.value.messages ?? [])
        .filter(
          (remote) =>
            !isCustomerMessage(remote) &&
            !seen.has(remote.id) &&
            sameText(remote.body, message.body),
        )
        .at(-1);
      await this.settle(scope, message, {
        state: 'SENT',
        failureCode: null,
        ...(own === undefined ? {} : { remoteId: own.id }),
      });
    } else if (answer.uncertain === true) {
      // It may be on the customer's screen. The next read of the ticket says whether it is.
      await this.settle(scope, message, { state: 'UNKNOWN', failureCode: answer.failure });
    } else if (answer.failure === 'RATE_LIMITED' || answer.status === null) {
      await this.retry(scope, message, answer.failure, answer.retryAfterMs ?? null);
    } else {
      await this.settle(scope, message, {
        state: 'FAILED',
        failureCode: answer.status === 404 ? 'TICKET_GONE' : answer.failure,
      });
    }
    return true;
  }

  private async settle(
    scope: TenantContext,
    message: RickpanelMessageRow,
    set: {
      readonly state: 'SENT' | 'FAILED' | 'UNKNOWN' | 'DROPPED';
      readonly failureCode: string | null;
      readonly remoteId?: number;
    },
  ): Promise<void> {
    const now = this.deps.clock.now();
    await this.deps.uow.run(scope, async (tx) => {
      await this.deps.repository.settleMessage(
        scope,
        message.id,
        ['SENDING'],
        { ...set, claimedUntil: null, nextAttemptAt: null, updatedAt: now },
        tx,
      );
      if (set.state === 'SENT')
        await this.deps.repository.patchTicket(
          scope,
          message.rickpanelTicketId,
          { lastSender: message.sender, updatedAt: now },
          tx,
        );
    });
  }

  private async retry(
    scope: TenantContext,
    message: RickpanelMessageRow,
    failureCode: string,
    retryAfterMs: number | null,
  ): Promise<void> {
    const now = this.deps.clock.now();
    const attempts = message.attempts + 1;
    const wait = Math.max(retryAfterMs ?? 0, 15_000 * 2 ** message.attempts);
    await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.settleMessage(
        scope,
        message.id,
        ['SENDING'],
        attempts >= SEND_ATTEMPTS
          ? {
              state: 'FAILED',
              failureCode,
              claimedUntil: null,
              nextAttemptAt: null,
              updatedAt: now,
            }
          : {
              state: 'PENDING',
              failureCode,
              claimedUntil: null,
              nextAttemptAt: new Date(now.getTime() + wait),
              updatedAt: now,
            },
        tx,
      ),
    );
  }

  // --- shared ----------------------------------------------------------------------------

  private async mutate<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    entity: { readonly action: string; readonly entityType: string; readonly entityId: string },
    fn: (tx: TransactionScope) => Promise<T>,
  ): Promise<T> {
    return runAuthorizedMutation(this.deps, scope, actor, permission, entity, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx)))
        throw errors.conflict('platform.scope_inactive', 'This store is not accepting work.');
      return fn(tx);
    });
  }

  private adminOf(actor: ActorContext): string {
    if (!['WEB_ADMIN', 'TELEGRAM_ADMIN'].includes(actor.type) || actor.id === null)
      throw errors.permissionDenied(
        PLATFORM_ERROR_CODES.PERMISSION_DENIED,
        'Only an administrator acts on a RickPanel ticket.',
      );
    return actor.id;
  }
  private notFound() {
    return errors.notFound(RICKPANEL_SUPPORT_ERRORS.NOT_FOUND, 'No such RickPanel ticket.');
  }
  private panelUnavailable() {
    return errors.conflict(
      RICKPANEL_SUPPORT_ERRORS.PANEL,
      'The panel did not confirm the request. Nothing was changed here.',
    );
  }
}

/** The newest message of either side that is on the panel: what a draft answers. */
export function newestRead(messages: readonly RickpanelMessageRow[]) {
  return messages.findLast((message) => message.remoteId !== null);
}
