import {
  CONTROL_ERROR_CODES,
  COMMERCE_ERROR_CODES,
  DIGITAL_ADAPTER_CAPABILITIES,
  DIGITAL_CONFIG_FIELDS,
  DIGITAL_PAYMENT_METHODS,
  digitalSettingsUnsupported,
  checkDigitalGatewayRequestSchema,
  errors,
  setDigitalGatewaySecretRequestSchema,
  updateDigitalRouteRequestSchema,
  type ActorContext,
  type CheckDigitalGatewayResponse,
  type DigitalFinancialFilters,
  type DigitalPaymentMethod,
  type DigitalPaymentPage,
  type DigitalReceiptPage,
  type DigitalRouteList,
  type DigitalRouteSettings,
  type IdempotencyStore,
  type PaymentGatewayProvider,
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
import type { DigitalGatewayAccounts, DigitalStoredRoute } from './digital-gateway-accounts.js';
import type { GatewayCredentialStore } from './gateway-invoice-ports.js';
import { refuseImpersonatedSecretWrite } from '../../../platform/identity/application/impersonation.js';
import { digitalRouteStatus } from '../domain/digital-payment-routes.js';

export type FinancialPageRequest = DigitalFinancialFilters & {
  readonly cursor?: string | undefined;
  readonly limit: number;
};

/** The most rows one export holds; a longer list is narrowed with the same filters. */
export const DIGITAL_EXPORT_MAX_ROWS = 10_000;

export interface DigitalPaymentsRepository {
  stored(scope: TenantContext): Promise<ReadonlyMap<DigitalPaymentMethod, DigitalStoredRoute>>;
  lockSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<void>;
  readSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx: TransactionScope,
  ): Promise<DigitalStoredRoute | null>;
  writeSettings(
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    route: DigitalStoredRoute,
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
  readonly accounts: Pick<
    DigitalGatewayAccounts,
    'facts' | 'assertSecret' | 'assertConfig' | 'replaceSecret' | 'check'
  >;
  readonly recordCheck: GatewayCredentialStore['recordCheck'];
  /** Whether this tenant sells digital goods at all just now. */
  readonly salesEnabled: (scope: TenantContext) => Promise<boolean>;
}

export const DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION = 'digital.payment_settings.edit';

export class DigitalPaymentsService {
  constructor(private readonly deps: DigitalPaymentDeps) {}

  async listSettings(scope: TenantContext, actor: ActorContext): Promise<DigitalRouteList> {
    await this.deps.guard.check(scope, actor, 'digital.payment_settings.view');
    const [stored, salesEnabled] = await Promise.all([
      this.deps.repository.stored(scope),
      this.deps.salesEnabled(scope),
    ]);
    const routes = await Promise.all(
      DIGITAL_PAYMENT_METHODS.map(async (provider) => {
        const route = stored.get(provider) ?? null;
        const facts = await this.deps.accounts.facts(scope, provider, route?.config ?? {});
        return digitalRouteStatus(provider, route, {
          ...facts,
          missing: [...facts.missing],
          secrets: [...facts.secrets],
        });
      }),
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
    const { provider, settings, config, idempotencyKey } =
      updateDigitalRouteRequestSchema.parse(request);
    const misplaced = Object.keys(config ?? {}).filter(
      (field) => !(DIGITAL_CONFIG_FIELDS[provider] as readonly string[]).includes(field),
    );
    if (misplaced.length > 0) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment method does not use that setting.',
        { reason: 'DIGITAL_CONFIG_NOT_USED', provider, fields: misplaced },
      );
    }
    if (config !== undefined) this.deps.accounts.assertConfig(config, scope.tenantId);
    // An enabled method is one a customer can pay with. What would not work is refused here and not
    // saved as «enabled», so the switch never says more than the checkout does.
    if (settings.enabled) {
      const next = config ?? (await this.deps.repository.stored(scope)).get(provider)?.config ?? {};
      const { missing } = await this.deps.accounts.facts(scope, provider, next);
      const reason = digitalSettingsUnsupported(provider, settings)
        ? 'DIGITAL_SETTINGS_NOT_SUPPORTED'
        : missing.length > 0
          ? 'DIGITAL_SETUP_INCOMPLETE'
          : null;
      if (reason !== null) {
        throw errors.validation(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This payment method cannot take a digital payment with these settings.',
          { reason, provider, ...(missing.length === 0 ? {} : { missing }) },
        );
      }
    }
    const entityId = `DIGITAL:${provider}`;
    const key = `digital-payment-settings:${idempotencyKey}`;
    const requestHash = hashRequest({
      provider,
      settings,
      ...(config === undefined ? {} : { config }),
    });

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
          requested.enabled &&
          (rolloutAudience ?? before?.settings.rolloutAudience) === 'AUTHORIZED_ADMINS';
        const next: DigitalRouteSettings = {
          ...requested,
          ...(pilot ? { rolloutAudience: 'AUTHORIZED_ADMINS' } : {}),
        };
        const nextConfig = config ?? before?.config ?? {};
        const previousEndpoint = before?.config.endpointBaseUrl;
        if (
          provider === 'CUSTOM' &&
          previousEndpoint === undefined &&
          nextConfig.endpointBaseUrl !== undefined
        ) {
          refuseImpersonatedSecretWrite(actor, 'digital_gateway.api_key');
        }
        if (
          provider === 'CUSTOM' &&
          previousEndpoint !== undefined &&
          (nextConfig.endpointBaseUrl === undefined ||
            new URL(previousEndpoint).origin !== new URL(nextConfig.endpointBaseUrl).origin)
        ) {
          // Digital attempts can still depend on this account. Never silently
          // transfer or destroy their signing key.
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'Cannot move an existing digital bridge to another origin.',
            { reason: 'DIGITAL_ENDPOINT_ORIGIN_CHANGE' },
          );
        }
        const changed =
          before === null ||
          hashRequest(before.settings) !== hashRequest(next) ||
          hashRequest(before.config) !== hashRequest(nextConfig);
        if (changed) {
          await repository.writeSettings(
            scope,
            provider,
            { settings: next, config: nextConfig },
            clock.now(),
            tx,
          );
          const latePaymentPolicy = DIGITAL_ADAPTER_CAPABILITIES[provider].latePaymentPolicy;
          const view = ({ settings: kept, config: used }: DigitalStoredRoute) => ({
            ...kept,
            latePaymentPolicy,
            ...(Object.keys(used).length === 0 ? {} : { config: used }),
          });
          const from = before === null ? null : view(before);
          const to = view({ settings: next, config: nextConfig });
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

  /** Stores one secret of the shop's own account. The answer, the audit and the event say when. */
  async setSecret(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<{ setAt: string }> {
    refuseImpersonatedSecretWrite(actor, 'digital_gateway.api_key');
    refuseImpersonatedSecretWrite(actor, 'digital_gateway.webhook_secret');
    refuseImpersonatedSecretWrite(actor, 'digital_gateway.previous_webhook_secret');
    refuseImpersonatedSecretWrite(actor, 'digital_gateway.verify_key');
    const permission = DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION;
    const action = 'digital_payment.settings.secret';
    const entityType = 'PaymentGatewayDomainSettings';
    await this.admit(scope, actor, action);
    const { provider, secret, value, idempotencyKey } =
      setDigitalGatewaySecretRequestSchema.parse(request);
    this.deps.accounts.assertSecret(provider, secret, value);
    const entityId = `DIGITAL:${provider}`;
    const key = `digital-payment-secret:${idempotencyKey}`;
    // The value is never hashed into a stored row: only which secret this command sets.
    const requestHash = hashRequest({ provider, secret });
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      permission,
      { action, entityType, entityId },
      async (tx) => {
        const { idempotency, audit, repository, accounts } = this.deps;
        await repository.lockSettings(scope, provider, tx);
        const replay = await idempotency.find<{ setAt: string }>(
          scope,
          'WEB',
          key,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;
        await this.assertActive(scope, tx);
        const at = await accounts.replaceSecret(
          scope,
          provider as PaymentGatewayProvider,
          secret,
          value,
          tx,
        );
        const result = { setAt: at.toISOString() };
        await audit.record(
          scope,
          actor,
          {
            action,
            entityType,
            entityId,
            before: null,
            after: { secret, setAt: result.setAt },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, requestHash, result, tx);
        return result;
      },
    );
  }

  /** «تست اتصال»: asks the provider about the stored key, outside any transaction. */
  async checkAccount(
    scope: TenantContext,
    actor: ActorContext,
    request: unknown,
  ): Promise<CheckDigitalGatewayResponse> {
    const action = 'digital_payment.settings.check';
    await this.admit(scope, actor, action);
    const { provider } = checkDigitalGatewayRequestSchema.parse(request);
    if (provider === 'WALLET') {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This payment method offers no key check.',
        { reason: 'CHECK_NOT_OFFERED' },
      );
    }
    const config = (await this.deps.repository.stored(scope)).get(provider)?.config ?? {};
    const result = await this.deps.accounts.check(scope, provider, config);
    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION,
      { action, entityType: 'PaymentGatewayDomainSettings', entityId: `DIGITAL:${provider}` },
      async (tx) => {
        await this.assertActive(scope, tx);
        await this.deps.recordCheck(scope, provider, result, now, tx);
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'PaymentGatewayDomainSettings',
            entityId: `DIGITAL:${provider}`,
            before: null,
            after: { result },
            result: 'SUCCESS',
          },
          tx,
        );
        return { result, at: now.toISOString() };
      },
    );
  }

  private async admit(scope: TenantContext, actor: ActorContext, action: string): Promise<void> {
    const permission = DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION;
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        permission,
        { action, entityType: 'PaymentGatewayDomainSettings', entityId: null },
        error,
      );
      throw error;
    }
  }

  private async assertActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (await this.deps.scopeActivity.scopeIsActive(scope, tx)) return;
    throw errors.conflict(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'This installation has stopped accepting work.',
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

  /** Whether an operator may approve a transfer only once its receipt is there. */
  async receiptRequired(scope: TenantContext): Promise<boolean> {
    const route = (await this.deps.repository.stored(scope)).get('MANUAL_TRANSFER');
    return route?.settings.receiptRequired === true;
  }

  /** The list as filtered, for a file: the same rows a reader could page through, and audited. */
  async exportRows(
    scope: TenantContext,
    actor: ActorContext,
    kind: 'PAYMENTS' | 'RECEIPTS',
    filters: DigitalFinancialFilters,
  ): Promise<{
    readonly header: readonly string[];
    readonly rows: readonly (readonly string[])[];
  }> {
    const payments = kind === 'PAYMENTS';
    await this.deps.guard.check(
      scope,
      actor,
      payments ? 'digital.payments.view' : 'digital.receipts.view',
    );
    const page = { ...filters, limit: DIGITAL_EXPORT_MAX_ROWS };
    const { repository, audit, uow } = this.deps;
    const about = (
      row: DigitalPaymentPage['items'][number] | DigitalReceiptPage['items'][number],
    ) => [
      row.method,
      row.state,
      row.fulfillment ?? '',
      row.orderCode ?? '',
      row.productTitle,
      row.orderAmount.amountMinor,
      row.orderAmount.currency,
      row.customer.telegramUserId,
      row.customer.name ?? '',
    ];
    // A list cut short would read as the whole of it, so it is refused instead.
    const whole = <Row>(found: { readonly items: Row[]; readonly nextCursor: string | null }) => {
      if (found.nextCursor === null) return found.items;
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        `This export has more than ${String(DIGITAL_EXPORT_MAX_ROWS)} rows. Narrow the filters.`,
        { limit: DIGITAL_EXPORT_MAX_ROWS },
      );
    };
    const rows = payments
      ? whole(await repository.readPayments(scope, page)).map((row) => [
          row.code,
          row.createdAt,
          ...about(row),
          row.amount.amountMinor,
          row.amount.currency,
          row.paidLate ? '1' : '0',
        ])
      : whole(await repository.readReceipts(scope, page)).map((row) => [
          row.paymentCode,
          row.createdAt,
          ...about(row),
          row.kind,
        ]);
    await uow.run(scope, (tx) =>
      audit.record(
        scope,
        actor,
        {
          action: payments ? 'digital_payment.export' : 'digital_receipt.export',
          entityType: 'Payment',
          entityId: null,
          before: null,
          after: { rows: rows.length, filters: { ...filters } },
          result: 'SUCCESS',
        },
        tx,
      ),
    );
    return {
      header: [
        'payment',
        'at',
        'method',
        'state',
        'delivery',
        'order',
        'product',
        'order_amount_minor',
        'order_currency',
        'customer_telegram_id',
        'customer_name',
        ...(payments ? ['amount_minor', 'currency', 'paid_late'] : ['receipt_kind']),
      ],
      rows,
    };
  }
}
