import {
  PLATFORM_ERROR_CODES,
  RICKPANEL_EMERGENCY_RECHARGE_JOB,
  errors,
  systemJobActor,
  isSendableProviderUsername,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type CorrelationId,
  type EmergencyGrantResult,
  type EmergencyResultCode,
  type IdGenerator,
  type OperationalEventRecorder,
  type PermissionKey,
  type SupportThreadChannel,
  type TemplateKey,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import {
  sameSubscription,
  subscriptionTokenOf,
  type RickpanelAccount,
  type RickpanelSupportAdapter,
} from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type {
  DrizzleRickpanelSupportRepository,
  EmergencyGrantRow,
} from '../infrastructure/drizzle-rickpanel-support.repository.js';
import { normalizePersian } from '../../support-context/domain/persian-text.js';
import type { RickpanelConnector } from './rickpanel-connector.js';

const PERMISSION = 'services.emergency_recharge' satisfies PermissionKey;
const grantEntity = (serviceId: string) => ({
  action: 'rickpanel_support.emergency_recharge',
  entityType: 'Service',
  entityId: serviceId,
});
/** A call is bounded far below this. After it, an open request is one whose process died. */
const IN_FLIGHT_MS = 3 * 60_000;
/** The recharge is short. Later than this, «فعال شد» would describe something already over. */
const UNTOLD_MS = 30 * 60_000;

/** Only the ticket reply guard needs to distinguish an unsent notice from earlier advice. */
type ComplaintResult = EmergencyGrantResult & {
  readonly undeliveredTicketMessageIds?: readonly string[];
};

/**
 * The period a one-time grant belongs to, in the panel's own numbers. A renewal or a reset
 * the panel confirms changes them; a second ticket, channel or retry does not.
 */
export function entitlementKeyOf(account: RickpanelAccount): string {
  return hashRequest({
    created: account.created_at,
    expire: account.expire ?? null,
    limit: account.data_limit ?? null,
  });
}

/** The customer says their own connection is down now. A how-to question does not. */
export function reportsDisconnection(text: string): boolean {
  const folded = normalizePersian(text);
  if (/چطور|چگونه|چجوری|آموزش|اموزش|قیمت|خرید/u.test(folded)) return false;
  return /قطع (?:شد|شده|است|هست|میشه|می شه)|قطعه|وصل نمی|وصل نیست|وصل نشد|کار نمی ?(?:کند|کنه)|کانکت نمی|اینترنت ندار|نت ندار|متصل نمی/u.test(
    folded,
  );
}

/** Why this account cannot receive the grant now, or null. Absent eligibility is unknown. */
export function emergencyRefusal(account: RickpanelAccount): EmergencyResultCode | null {
  if (account.status !== 'limited' && account.status !== 'expired') return 'STATE_NOT_ELIGIBLE';
  if (account.emergency_eligible === undefined) return 'ELIGIBILITY_UNKNOWN';
  return account.emergency_eligible ? null : 'NOT_ELIGIBLE';
}

/**
 * RickPanel's one-time emergency recharge. Only this service calls it, only for one exactly
 * matched service, and only after a fresh read says the account is out of volume or time and
 * still has its grant. The request is recorded before the call and settled from what the
 * account says afterwards, so a lost answer is a question and never a second grant.
 */
export class EmergencyRechargeService {
  constructor(
    private readonly deps: {
      readonly repository: DrizzleRickpanelSupportRepository;
      readonly connector: RickpanelConnector;
      readonly adapter: RickpanelSupportAdapter;
      readonly render: (scope: TenantContext, key: TemplateKey) => Promise<string | null>;
      readonly guard: PermissionGuard;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly audit: AuditWriter;
      readonly opsLog: OperationalEventRecorder;
      readonly sessions: SessionRepository;
      readonly scopeActivity: ScopeActivityReader;
      readonly clock: Clock;
      readonly ids: IdGenerator;
    },
  ) {}

  /** Staff asked for it and confirmed it in the product. */
  async byStaff(
    scope: TenantContext,
    actor: ActorContext,
    serviceId: string,
  ): Promise<EmergencyGrantResult> {
    try {
      // The named worker may spend only an automatic grant, never a staff-only one.
      if (actor.type !== 'WEB_ADMIN' && actor.type !== 'TELEGRAM_ADMIN')
        throw errors.permissionDenied(PLATFORM_ERROR_CODES.PERMISSION_DENIED, 'Staff only.', {
          permission: PERMISSION,
        });
      await this.deps.guard.check(scope, actor, PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        PERMISSION,
        grantEntity(serviceId),
        error,
      );
      throw error;
    }
    const service = await this.deps.repository.service(scope, serviceId);
    if (service === null) throw errors.notFound('rickpanel_support.not_found', 'No such service.');
    return this.grant(scope, actor, {
      serviceId,
      customerId: service.customerId,
      channel: 'ADMIN',
      threadId: null,
      modes: ['STAFF', 'AUTOMATIC'],
    });
  }

  /**
   * A reply pipeline heard its own customer say that the connection is down. Nothing else
   * starts the automatic mode: not a question, not an incident, not an old message. The
   * service is the one a verified RickPanel ticket names, or the only one the customer has.
   */
  async forComplaint(
    scope: TenantContext,
    input: {
      readonly customerId: string;
      readonly text: string;
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
      readonly stillCurrent?: (tx: TransactionScope) => Promise<boolean>;
    },
  ): Promise<ComplaintResult | null> {
    if (!reportsDisconnection(input.text)) return null;
    const services = await this.deps.repository.automaticEmergencyServices(scope, input.customerId);
    if (services.length === 0) return null;
    const ticket =
      input.channel === 'TICKET'
        ? await this.deps.repository.byNexaTicket(scope, input.threadId)
        : null;
    const serviceId =
      ticket !== null
        ? ticket.identity === 'VERIFIED'
          ? ticket.serviceId
          : null
        : services.length === 1 && services[0]?.others === 0
          ? services[0].id
          : null;
    return serviceId === null ? null : this.automatic(scope, { ...input, serviceId });
  }

  /** Called once the sentence is stored for delivery, and never before. */
  async told(
    scope: TenantContext,
    input: { readonly customerId: string; readonly threadId: string },
  ): Promise<void> {
    await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.grantTold(
        scope,
        { ...input, since: new Date(this.deps.clock.now().getTime() - UNTOLD_MS) },
        this.deps.clock.now(),
        tx,
      ),
    );
  }

  private async automatic(
    scope: TenantContext,
    input: {
      readonly serviceId: string;
      readonly customerId: string;
      readonly channel: SupportThreadChannel;
      readonly threadId: string;
      readonly stillCurrent?: (tx: TransactionScope) => Promise<boolean>;
    },
  ): Promise<ComplaintResult | null> {
    const service = await this.deps.repository.service(scope, input.serviceId);
    if (service === null || service.customerId !== input.customerId) return null;
    const config = await this.deps.repository.config(scope, service.panelId);
    if (config?.emergencyMode !== 'AUTOMATIC') return null;
    const result = await this.grant(
      scope,
      systemJobActor(RICKPANEL_EMERGENCY_RECHARGE_JOB, input.threadId as CorrelationId),
      { ...input, modes: ['AUTOMATIC'] },
    );
    return result;
  }

  private async grant(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly serviceId: string;
      readonly customerId: string;
      readonly channel: string;
      readonly threadId: string | null;
      readonly modes: readonly string[];
      readonly stillCurrent?: (tx: TransactionScope) => Promise<boolean>;
    },
  ): Promise<ComplaintResult> {
    const refuse = (code: EmergencyResultCode) => this.result(scope, 'DENIED', code);
    const service = await this.deps.repository.service(scope, input.serviceId);
    if (
      service === null ||
      service.customerId !== input.customerId ||
      service.missingOnPanelAt !== null ||
      service.state === 'TERMINATED'
    )
      return refuse('NOT_OWNED');
    const config = await this.deps.repository.config(scope, service.panelId);
    if (config === null || !input.modes.includes(config.emergencyMode)) return refuse('OFF');
    if (!isSendableProviderUsername(service.username)) return refuse('IDENTITY_UNCONFIRMED');
    const connection = await this.deps.connector.connect(scope, service.panelId);
    if (connection === null || !(await this.deps.connector.admit(scope, false)))
      return refuse('UNAVAILABLE');
    const read = async () => {
      const answer = await this.deps.adapter.account(connection, service.username);
      return answer.ok ? answer.value : null;
    };
    const before = await read();
    if (before === null) return refuse('UNAVAILABLE');
    const token = subscriptionTokenOf(service.subscriptionUrl);
    if (
      token === null ||
      before.username.toLowerCase() !== service.username.toLowerCase() ||
      !sameSubscription(before, service.subscriptionUrl)
    )
      return refuse('IDENTITY_UNCONFIRMED');
    const earlier = await this.reconcile(scope, service, before);
    if (earlier !== null) return earlier;
    // A previous reply may have been lost. Only announce it on the same thread while the
    // same subscription is still active, after rechecking ownership and the panel switch.
    if (
      input.threadId !== null &&
      before.status === 'active' &&
      before.emergency_eligible === false
    ) {
      const untold = await this.deps.repository.untoldGrant(scope, {
        customerId: input.customerId,
        threadId: input.threadId,
        serviceId: service.id,
        panelId: service.panelId,
        channel: input.channel,
        entitlementKey: entitlementKeyOf(before),
        since: new Date(this.deps.clock.now().getTime() - UNTOLD_MS),
      });
      if (untold !== null)
        return {
          ...(await this.result(scope, 'CONFIRMED', 'GRANTED')),
          ...(untold.undeliveredTicketMessageIds.length === 0
            ? {}
            : { undeliveredTicketMessageIds: untold.undeliveredTicketMessageIds }),
        };
    }
    const refusal = emergencyRefusal(before);
    if (refusal !== null) return refuse(refusal);

    const id = this.deps.ids.uuid();
    const entitlementKey = entitlementKeyOf(before);
    const entity = grantEntity(service.id);
    const open = async (tx: TransactionScope): Promise<EmergencyResultCode | null> => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'UNAVAILABLE';
      // The panel read can outlive a takeover. Hold the conversation and job locks
      // through reservation, never over the remote request.
      if ((await input.stillCurrent?.(tx)) === false) return 'OFF';
      await this.deps.repository.lockGrant(scope, service.id, tx);
      // Everything that authorised this is read again beside the row that spends it.
      const now = this.deps.clock.now();
      const current = await this.deps.repository.service(scope, service.id, tx);
      if (
        current?.customerId !== input.customerId ||
        current.subscriptionUrl !== service.subscriptionUrl ||
        current.panelId !== service.panelId ||
        current.username !== service.username ||
        current.missingOnPanelAt !== null ||
        current.state === 'TERMINATED'
      )
        return 'NOT_OWNED';
      const live = await this.deps.repository.config(scope, service.panelId, tx, true);
      if (live === null || !input.modes.includes(live.emergencyMode)) return 'OFF';
      if (input.channel === 'TICKET' && input.threadId !== null) {
        // A detached mirror must not fall through to the single-service native ticket rule.
        const route = await this.deps.repository.routeOf(scope, input.threadId, tx);
        if (route !== null) {
          if (!live.syncEnabled || !live.autoReplyEnabled) return 'OFF';
          if (
            !route.linked ||
            route.row.status !== 'open' ||
            route.row.identity !== 'VERIFIED' ||
            route.row.serviceId !== service.id ||
            route.row.panelId !== service.panelId ||
            route.row.customerId !== input.customerId
          )
            return 'NOT_OWNED';
        }
      }
      const grants = await this.deps.repository.grants(scope, service.id, tx);
      if (grants.some((grant) => grant.state === 'REQUESTED')) return 'IN_PROGRESS';
      const opened = await this.deps.repository.openGrant(
        scope,
        {
          id,
          serviceId: service.id,
          customerId: input.customerId,
          panelId: service.panelId,
          entitlementKey,
          actorKind: input.channel === 'ADMIN' ? 'ADMIN' : 'SYSTEM',
          actorAdminId: input.channel === 'ADMIN' ? actor.id : null,
          channel: input.channel,
          threadId: input.threadId,
          requestedAt: now,
        },
        tx,
      );
      if (!opened)
        return grants.some(
          (grant) => grant.entitlementKey === entitlementKey && grant.state === 'UNCERTAIN',
        )
          ? 'UNCONFIRMED'
          : 'ALREADY_USED';
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...entity,
          before: { status: before.status },
          after: { grantId: id, channel: input.channel },
          reason: 'Requested before the panel was asked',
          result: 'SUCCESS',
        },
        tx,
      );
      return null;
    };
    const blocked = await runAuthorizedMutation(this.deps, scope, actor, PERMISSION, entity, open);
    if (blocked !== null) return refuse(blocked);

    const answer = await this.deps.adapter.emergency(connection, token);
    const after = await read();
    const matched =
      after !== null &&
      after.created_at === before.created_at &&
      after.username.toLowerCase() === before.username.toLowerCase() &&
      sameSubscription(after, service.subscriptionUrl);
    const [state, code] = settledBy(answer, matched ? after : null);
    await this.settle(scope, actor, entity, id, state, code);
    return this.result(scope, state, code);
  }

  /** What an unfinished earlier request came to, when the account now says so. */
  private async reconcile(
    scope: TenantContext,
    service: { readonly id: string; readonly customerId: string; readonly panelId: string },
    account: RickpanelAccount,
  ): Promise<EmergencyGrantResult | null> {
    const now = this.deps.clock.now();
    const open = (await this.deps.repository.grants(scope, service.id)).filter(
      (grant: EmergencyGrantRow) => grant.state === 'REQUESTED' || grant.state === 'UNCERTAIN',
    );
    for (const grant of open) {
      if (grant.state === 'REQUESTED' && grant.requestedAt.getTime() > now.getTime() - IN_FLIGHT_MS)
        return this.result(scope, 'UNCERTAIN', 'IN_PROGRESS');
      // Never infer success from ineligibility alone or use a renewal as proof of a past grant.
      const samePeriod = grant.entitlementKey === entitlementKeyOf(account);
      const spent =
        samePeriod &&
        grant.customerId === service.customerId &&
        grant.panelId === service.panelId &&
        account.status === 'active' &&
        account.emergency_eligible === false;
      await this.deps.uow.run(scope, (tx) =>
        this.deps.repository.settleGrant(
          scope,
          grant.id,
          spent ? 'CONFIRMED' : 'UNCERTAIN',
          spent ? 'GRANTED' : 'UNCONFIRMED',
          now,
          tx,
        ),
      );
      if (samePeriod && !spent) return this.result(scope, 'UNCERTAIN', 'UNCONFIRMED');
    }
    return null;
  }

  private async settle(
    scope: TenantContext,
    actor: ActorContext,
    entity: { readonly action: string; readonly entityType: string; readonly entityId: string },
    id: string,
    state: 'CONFIRMED' | 'DENIED' | 'UNCERTAIN',
    code: EmergencyResultCode,
  ): Promise<void> {
    await this.deps.uow.run(scope, async (tx) => {
      await this.deps.repository.settleGrant(scope, id, state, code, this.deps.clock.now(), tx);
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...entity,
          before: { grantId: id, state: 'REQUESTED' },
          after: { grantId: id, state, code },
          result: state === 'CONFIRMED' ? 'SUCCESS' : 'FAILED',
        },
        tx,
      );
    });
  }

  private async result(
    scope: TenantContext,
    state: 'CONFIRMED' | 'DENIED' | 'UNCERTAIN',
    code: EmergencyResultCode,
  ): Promise<EmergencyGrantResult> {
    const key: TemplateKey | null =
      state === 'CONFIRMED'
        ? 'bot.support.emergency_granted'
        : code === 'ALREADY_USED' || code === 'NOT_ELIGIBLE'
          ? 'bot.support.emergency_used'
          : null;
    return { state, code, customerText: key === null ? null : await this.deps.render(scope, key) };
  }
}

/** Success is an active account after an accepted request. Everything else says less. */
function settledBy(
  answer: Awaited<ReturnType<RickpanelSupportAdapter['emergency']>>,
  after: RickpanelAccount | null,
): readonly ['CONFIRMED' | 'DENIED' | 'UNCERTAIN', EmergencyResultCode] {
  const active = after?.status === 'active';
  if (answer.ok) return active ? ['CONFIRMED', 'GRANTED'] : ['UNCERTAIN', 'UNCONFIRMED'];
  if (answer.uncertain === true)
    return active && after.emergency_eligible === false
      ? ['CONFIRMED', 'GRANTED']
      : ['UNCERTAIN', 'UNCONFIRMED'];
  if (answer.status === 409) return ['DENIED', 'ALREADY_USED'];
  if (answer.failure === 'RATE_LIMITED') return ['DENIED', 'RATE_LIMITED'];
  return answer.status === null ? ['DENIED', 'UNAVAILABLE'] : ['DENIED', 'REFUSED'];
}
