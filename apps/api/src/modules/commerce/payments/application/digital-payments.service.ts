import {
  COMMERCE_ERROR_CODES,
  DIGITAL_ADAPTER_CAPABILITIES,
  DIGITAL_PAYMENT_METHODS,
  digitalSettingsUnsupported,
  errors,
  updateDigitalRouteRequestSchema,
  type ActorContext,
  type DigitalPaymentMethod,
  type DigitalPaymentPage,
  type DigitalReceiptPage,
  type DigitalRouteList,
  type DigitalRouteSettings,
  type IdempotencyStore,
  type TenantContext,
  type UpdateDigitalRouteResponse,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { digitalRouteStatus } from '../domain/digital-payment-routes.js';

export interface FinancialPageRequest {
  readonly cursor?: string | undefined;
  readonly limit: number;
}

export interface DigitalPaymentsRepository {
  settings(scope: TenantContext): Promise<ReadonlyMap<DigitalPaymentMethod, DigitalRouteSettings>>;
  lockSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<void>;
  readSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<DigitalRouteSettings | null>;
  writeSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    settings: DigitalRouteSettings,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
  readPayments(scope: TenantContext, page: FinancialPageRequest): Promise<DigitalPaymentPage>;
  readReceipts(scope: TenantContext, page: FinancialPageRequest): Promise<DigitalReceiptPage>;
}

interface DigitalPaymentDeps extends AuthorizedMutationDeps {
  readonly repository: DigitalPaymentsRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly idempotency: IdempotencyStore;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  /** Whether this tenant sells digital goods at all just now. */
  readonly salesEnabled: (scope: TenantContext) => Promise<boolean>;
}

export const DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION = 'digital.payment_settings.edit';

export class DigitalPaymentsService {
  constructor(private readonly deps: DigitalPaymentDeps) {}

  async listSettings(scope: TenantContext, actor: ActorContext): Promise<DigitalRouteList> {
    await this.deps.guard.check(scope, actor, 'digital.payment_settings.view');
    const [settings, salesEnabled] = await Promise.all([
      this.deps.repository.settings(scope),
      this.deps.salesEnabled(scope),
    ]);
    const routes = DIGITAL_PAYMENT_METHODS.map((provider) =>
      digitalRouteStatus(provider, settings.get(provider) ?? null),
    );
    routes.sort(
      (a, b) => (a.settings?.sortOrder ?? Infinity) - (b.settings?.sortOrder ?? Infinity),
    );
    return { businessDomain: 'DIGITAL', purpose: 'DIGITAL_PURCHASE', salesEnabled, routes };
  }

  async configure(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<UpdateDigitalRouteResponse> {
    const permission = DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION;
    const action = 'digital_payment.settings.configure';
    const entityType = 'PaymentGatewayDomainSettings';
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      // Before parsing, no caller-supplied identifier can enter the denial audit.
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        permission,
        { action, entityType, entityId: null },
        error,
      );
      throw error;
    }
    const { provider, settings, idempotencyKey } = updateDigitalRouteRequestSchema.parse(request);
    // An enabled method is one a customer can pay with. What would not work is refused here and not
    // saved as «enabled», so the switch never says more than the checkout does.
    if (settings.enabled) {
      const reason =
        DIGITAL_ADAPTER_CAPABILITIES[provider].channels.length === 0
          ? 'DIGITAL_METHOD_NOT_SUPPORTED'
          : digitalSettingsUnsupported(provider, settings)
            ? 'DIGITAL_SETTINGS_NOT_SUPPORTED'
            : null;
      if (reason !== null) {
        throw errors.validation(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This payment method cannot take a digital payment with these settings.',
          { reason, provider },
        );
      }
    }
    const entityId = `DIGITAL:${provider}`;
    const key = `digital-payment-settings:${idempotencyKey}`;
    const requestHash = hashRequest({ provider, settings });

    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      permission,
      { action, entityType, entityId },
      async (tx) => {
        const { repository, idempotency, audit, clock, outbox } = this.deps;
        await repository.lockSettings(scope, provider, tx);
        const replay = await idempotency.find<UpdateDigitalRouteResponse>(
          scope,
          'WEB',
          key,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;

        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }

        const before = await repository.readSettings(scope, provider, tx);
        const { rolloutAudience, ...requested } = settings;
        // A legacy settings edit can disable the route, but cannot publish an existing pilot.
        const pilot =
          requested.enabled && (rolloutAudience ?? before?.rolloutAudience) === 'AUTHORIZED_ADMINS';
        const next: DigitalRouteSettings = {
          ...requested,
          ...(pilot ? { rolloutAudience: 'AUTHORIZED_ADMINS' } : {}),
        };
        const changed = before === null || hashRequest(before) !== hashRequest(next);
        if (changed) {
          await repository.writeSettings(scope, provider, next, clock.now(), tx);
          const latePaymentPolicy = DIGITAL_ADAPTER_CAPABILITIES[provider].latePaymentPolicy;
          const from = before === null ? null : { ...before, latePaymentPolicy };
          const to = { ...next, latePaymentPolicy };
          await audit.record(
            scope,
            actor,
            {
              action,
              entityType,
              entityId,
              before: from,
              after: to,
              result: 'SUCCESS',
            },
            tx,
          );
          // This is a settings change on the existing stream. It cannot initiate a payment.
          const settingKey = `digital.payment.settings.${provider}`;
          await outbox.write(tx, actor, {
            eventType: 'SettingChanged',
            aggregateType: 'Setting',
            aggregateId: `${scope.tenantId}:${settingKey}`,
            payload: { key: settingKey, from, to },
          });
        }
        const result = { changed };
        await rememberOnce(idempotency, scope, 'WEB', key, requestHash, result, tx);
        return result;
      },
    );
  }

  async payments(
    scope: TenantContext,
    actor: ActorContext,
    page: FinancialPageRequest,
  ): Promise<DigitalPaymentPage> {
    await this.deps.guard.check(scope, actor, 'digital.payments.view');
    return this.deps.repository.readPayments(scope, page);
  }

  async receipts(
    scope: TenantContext,
    actor: ActorContext,
    page: FinancialPageRequest,
  ): Promise<DigitalReceiptPage> {
    await this.deps.guard.check(scope, actor, 'digital.receipts.view');
    return this.deps.repository.readReceipts(scope, page);
  }
}
