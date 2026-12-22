import {
  COMMERCE_ERROR_CODES,
  SUBSCRIPTION_REF_BYTES,
  customerVpnAttachRequestSchema,
  errors,
  productIdSchema,
  userIdSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type CustomerVpnAttachRequest,
  type CustomerVpnAttachResponse,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type ProviderAccountStatus,
  type SalesCurrencyCode,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  assertSessionStillLive,
  recordMutationDenial,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { PanelCapacityRepository } from '../../../platform/panels/application/capacity-ports.js';
import type { PanelRepository } from '../../../platform/panels/application/ports.js';
import { configurationFingerprint } from '../../../platform/panels/application/probe-core.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ProductRepository } from '../../catalog/application/ports.js';
import type { ServiceSecretSource } from './ports.js';
import type { ServiceRefreshService } from './service-refresh.service.js';
import type { ServiceReminderService } from './service-reminder.service.js';
import { namespaceKeyFor } from './username-allocator.js';

/**
 * What the preview reads, and what giving a customer a service without a payment already
 * takes (`services.grant`). All five, every time.
 */
export const VPN_ATTACH_PERMISSION: PermissionKey = 'services.grant';
const PERMISSIONS: readonly PermissionKey[] = [
  'users.view',
  'services.edit',
  'catalog.view',
  'panels.view',
  VPN_ATTACH_PERMISSION,
];

const AUDIT_ATTACH = 'service.attach';
const SUBSCRIPTION_URL_MAX = 2048;

export interface VpnAttachmentInsert {
  readonly orderId: string;
  readonly serviceId: string;
  readonly reservationId: string;
  readonly customerId: string;
  readonly panelId: string;
  readonly productId: string;
  readonly currency: SalesCurrencyCode;
  readonly line: {
    readonly title: string;
    readonly durationDays: number;
    readonly trafficBytes: bigint;
    readonly deviceLimit: number | null;
  };
  readonly service: {
    readonly state: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED';
    readonly providerUsername: string;
    readonly subscriptionRef: string;
    readonly providerClientId: string;
    readonly subscriptionUrl: string | null;
    readonly expiresAt: Date | null;
    readonly trafficLimitBytes: bigint;
    readonly trafficUsedBytes: bigint;
    readonly usageSyncedAt: Date;
  };
  readonly namespaceKey: string;
  readonly canonical: string;
  readonly now: Date;
}

export interface VpnAttachmentStore {
  lockUsername(scope: TenantContext, canonical: string, tx: TransactionScope): Promise<void>;
  activeCustomer(scope: TenantContext, customerId: string, tx: TransactionScope): Promise<boolean>;
  usernameClaimed(
    scope: TenantContext,
    input: { readonly panelId: string; readonly namespaceKey: string; readonly canonical: string },
    tx: TransactionScope,
  ): Promise<boolean>;
  insert(scope: TenantContext, input: VpnAttachmentInsert, tx: TransactionScope): Promise<void>;
}

export interface VpnAttachmentDeps {
  readonly store: VpnAttachmentStore;
  readonly products: Pick<ProductRepository, 'findById'>;
  readonly account: Pick<ServiceRefreshService, 'readExistingPanelAccount'>;
  readonly capacity: Pick<PanelCapacityRepository, 'read'>;
  readonly panels: Pick<PanelRepository, 'find' | 'lockPanel'>;
  readonly reminders: Pick<ServiceReminderService, 'seedPassedThresholds'>;
  readonly settings: {
    valueOf<T>(scope: TenantContext, key: 'sales.currency', tx?: unknown): Promise<T>;
  };
  readonly secrets: ServiceSecretSource;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * The state an account keeps. A limited account is ACTIVE here as everywhere: it works again
 * when traffic is added. An on-hold account has not started its clock, so its expiry is not
 * yet a date and there is nothing exact to preserve: refused, not guessed.
 */
export function attachedState(
  status: ProviderAccountStatus | null,
): 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | null {
  switch (status) {
    case 'ACTIVE':
    case 'LIMITED':
      return 'ACTIVE';
    case 'DISABLED':
      return 'SUSPENDED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'ON_HOLD':
    case null:
      return null;
  }
}

function acceptableLink(url: string | null | undefined): string | null {
  if (url === null || url === undefined || url.length > SUBSCRIPTION_URL_MAX) return null;
  try {
    return ['https:', 'http:'].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Attaches a VPN account that already exists on the panel to a customer, on an operator's
 * confirmation. The panel is only READ: nothing is created, renewed, renamed, enabled or
 * rotated there. In one transaction it writes a free `SERVICE_ATTACHMENT` order (a service
 * must name one), the live service with the panel's own expiry, allowance, usage and link, the
 * held username, an audit row and a `ServiceAttached` event. No payment, ledger entry,
 * commission, cashback, reward or message exists for it. From then on it is an ordinary
 * service: renewal and extra traffic read its row and its panel, never this order.
 */
export class VpnAttachmentService {
  constructor(private readonly deps: VpnAttachmentDeps) {}

  async attach(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    body: unknown,
  ): Promise<CustomerVpnAttachResponse> {
    const denial = { action: AUDIT_ATTACH, entityType: 'Customer', entityId: customerId };
    try {
      return await this.attachAuthorized(scope, actor, customerId, body);
    } catch (error) {
      for (const permission of PERMISSIONS) {
        await recordMutationDenial(this.deps, scope, actor, permission, denial, error);
      }
      throw error;
    }
  }

  private async attachAuthorized(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    body: unknown,
  ): Promise<CustomerVpnAttachResponse> {
    for (const permission of PERMISSIONS) await this.deps.guard.check(scope, actor, permission);
    const input = customerVpnAttachRequestSchema.parse(body);
    const customer = userIdSchema.safeParse(customerId);
    if (!customer.success) return { outcome: 'NOT_FOUND' };
    // As the preview: a bot's desk cannot prove custody of an account nobody recorded.
    if (scope.botInstanceId !== null) return { outcome: 'UNAVAILABLE' };

    const { idempotencyKey, ...request } = input;
    const hash = hashRequest({ customerId: customer.data, ...request });
    const replay = await this.deps.idempotency.find<CustomerVpnAttachResponse>(
      scope,
      actor.surface,
      idempotencyKey,
      hash,
    );
    if (replay !== null) return replay.result;

    // The panel's word NOW, outside any transaction: never the figures the browser sent back.
    const read = await this.deps.account.readExistingPanelAccount(
      scope,
      input.panelId,
      input.username,
      { withDelivery: true },
    );
    const observedAt = this.deps.clock.now();
    if (read.outcome !== 'FOUND') return { outcome: read.outcome };
    if (input.confirmed.panelRevision !== read.panelRevision) return { outcome: 'CHANGED' };
    const state = attachedState(read.status);
    const omitted = read.usage.omittedAllowanceFields ?? [];
    if (state === null || omitted.length > 0 || read.usage.usedBytes < 0n) {
      return { outcome: 'INCOMPLETE' };
    }
    if (!sameAsConfirmed(input.confirmed, read)) return { outcome: 'CHANGED' };
    const subscriptionUrl = acceptableLink(read.subscriptionUrl);

    return this.deps.uow.run(scope, async (tx): Promise<CustomerVpnAttachResponse> => {
      await assertSessionStillLive(this.deps, scope, actor, tx);
      for (const permission of PERMISSIONS)
        await this.deps.guard.check(scope, actor, permission, tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This installation has stopped accepting work.',
        );
      }
      const canonical = input.username.toLowerCase();
      // The name first, then the panel: two operators attaching one account queue here.
      await this.deps.store.lockUsername(scope, canonical, tx);
      const again = await this.deps.idempotency.find<CustomerVpnAttachResponse>(
        scope,
        actor.surface,
        idempotencyKey,
        hash,
        tx,
      );
      if (again !== null) return again.result;
      const product = await this.deps.products.findById(
        scope,
        productIdSchema.parse(input.productId),
        tx,
      );
      if (!(await this.deps.store.activeCustomer(scope, customer.data, tx))) {
        return { outcome: 'UNAVAILABLE' };
      }
      if (product === null || product.status !== 'ACTIVE') return { outcome: 'UNAVAILABLE' };
      if (!(await this.deps.panels.lockPanel(scope, input.panelId, tx))) {
        return { outcome: 'UNAVAILABLE' };
      }
      const view = await this.deps.panels.find(scope, input.panelId, tx);
      if (view === null) return { outcome: 'UNAVAILABLE' };
      if (configurationFingerprint(view) !== read.panelRevision) return { outcome: 'CHANGED' };
      const { panel } = view;
      if (panel.status !== 'ACTIVE') return { outcome: 'UNAVAILABLE' };
      const namespaceKey = namespaceKeyFor(panel.providerType, panel.baseUrl);
      const name = { panelId: panel.id, namespaceKey, canonical };
      // One answer for "yours", "another customer's" and "another shop's".
      if (await this.deps.store.usernameClaimed(scope, name, tx)) {
        return { outcome: 'UNAVAILABLE' };
      }

      const now = this.deps.clock.now();
      const orderId = this.deps.ids.uuid();
      const serviceId = this.deps.ids.uuid();
      await this.deps.store.insert(
        scope,
        {
          orderId,
          serviceId,
          reservationId: this.deps.ids.uuid(),
          customerId: customer.data,
          panelId: panel.id,
          productId: product.id,
          currency: await this.deps.settings.valueOf<SalesCurrencyCode>(
            scope,
            'sales.currency',
            tx,
          ),
          line: {
            title: product.title,
            durationDays: product.specification.durationDays,
            trafficBytes: product.specification.trafficBytes,
            deviceLimit: product.specification.deviceLimit,
          },
          service: {
            state,
            providerUsername: input.username,
            subscriptionRef: this.deps.secrets.hex(SUBSCRIPTION_REF_BYTES),
            providerClientId: this.deps.secrets.clientId(),
            subscriptionUrl,
            expiresAt: read.usage.expiresAt,
            trafficLimitBytes: read.usage.totalBytes ?? 0n,
            trafficUsedBytes: read.usage.usedBytes,
            usageSyncedAt: observedAt,
          },
          namespaceKey,
          canonical,
          now,
        },
        tx,
      );
      // Nothing that was already behind the account is announced as news.
      await this.deps.reminders.seedPassedThresholds(scope, serviceId, tx);
      const counted = await this.deps.capacity.read(scope, panel.id, now, tx);
      const overCapacity =
        counted !== null && counted.maxServices !== null && counted.used > counted.maxServices;
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: AUDIT_ATTACH,
          entityType: 'Service',
          entityId: serviceId,
          before: null,
          after: {
            customerId: customer.data,
            orderId,
            panelId: panel.id,
            productId: product.id,
            origin: 'SERVICE_ATTACHMENT',
            state,
            totalBytes: read.usage.totalBytes?.toString() ?? null,
            usedBytes: read.usage.usedBytes.toString(),
            expiresAt: read.usage.expiresAt?.toISOString() ?? null,
            // Whether there is a link, never the link: it is a bearer capability.
            hasLink: subscriptionUrl !== null,
            overCapacity,
            reason: input.reason,
          },
          result: 'SUCCESS',
        },
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'ServiceAttached',
        aggregateType: 'Service',
        aggregateId: serviceId,
        payload: { customerId: customer.data, orderId, panelId: panel.id, state },
      });
      const result: CustomerVpnAttachResponse = {
        outcome: 'ATTACHED',
        serviceId,
        state,
        hasLink: subscriptionUrl !== null,
        overCapacity,
      };
      await rememberOnce(
        this.deps.idempotency,
        scope,
        actor.surface,
        idempotencyKey,
        hash,
        result,
        tx,
      );
      return result;
    });
  }
}

function sameAsConfirmed(
  confirmed: CustomerVpnAttachRequest['confirmed'],
  read: {
    readonly status: ProviderAccountStatus | null;
    readonly usage: { readonly totalBytes: bigint | null; readonly expiresAt: Date | null };
  },
): boolean {
  return (
    confirmed.status === read.status &&
    confirmed.totalBytes === (read.usage.totalBytes?.toString() ?? null) &&
    (confirmed.expiresAt === null ? null : Date.parse(confirmed.expiresAt)) ===
      (read.usage.expiresAt?.getTime() ?? null)
  );
}
