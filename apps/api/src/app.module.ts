import { Inject, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { CONTAINER, type Container } from './container.js';
import { ReadinessProbe } from './surfaces/web/readiness.probe.js';
import { HealthController } from './surfaces/web/health.controller.js';
import { AuthController } from './surfaces/web/auth.controller.js';
import { AccountSecurityController } from './surfaces/web/account-security.controller.js';
import { RbacController } from './surfaces/web/rbac.controller.js';
import { AdminsController } from './surfaces/web/admins.controller.js';
import { ControlController } from './surfaces/web/control.controller.js';
import { CustomersController } from './surfaces/web/customers.controller.js';
import { Customer360Controller } from './surfaces/web/customer-360.controller.js';
import { NotificationCenterController } from './surfaces/web/notification-center.controller.js';
import { CustomerDirectMessagesController } from './surfaces/web/customer-direct-messages.controller.js';
import { SupportOperationsController } from './surfaces/web/support-operations.controller.js';
import { RickpanelSupportController } from './surfaces/web/rickpanel-support.controller.js';
import { IncidentsController } from './surfaces/web/incidents.controller.js';
import { CustomerCrmController } from './surfaces/web/customer-crm.controller.js';
import { TrialsController } from './surfaces/web/trials.controller.js';
import { PanelSettingsController } from './surfaces/web/panel-settings.controller.js';
import { ProductsController } from './surfaces/web/products.controller.js';
import { DigitalCatalogController } from './surfaces/web/digital-catalog.controller.js';
import { ProductCategoriesController } from './surfaces/web/product-categories.controller.js';
import { ServiceAddonsController } from './surfaces/web/service-addons.controller.js';
import { ServiceLocationsController } from './surfaces/web/service-locations.controller.js';
import { PricingController } from './surfaces/web/pricing.controller.js';
import { CustomServiceController } from './surfaces/web/custom-service.controller.js';
import { ReferralsController } from './surfaces/web/referrals.controller.js';
import { DigitalInventoryController } from './surfaces/web/digital-inventory.controller.js';
import { MiniAppDigitalOrdersController } from './surfaces/miniapp/digital-orders.controller.js';
import { MiniAppDigitalInventoryController } from './surfaces/miniapp/digital-inventory.controller.js';
import { GiftCardsController } from './surfaces/web/gift-cards.controller.js';
// Round N, C1.
import { CampaignsController } from './surfaces/web/campaigns.controller.js';
import { ReportsController } from './surfaces/web/reports.controller.js';
import { DashboardController } from './surfaces/web/dashboard.controller.js';
import { AdminMiniAppAppearanceController } from './surfaces/web/miniapp-appearance.controller.js';
import { MiniAppAppearanceAssetsController } from './surfaces/miniapp/appearance-assets.controller.js';
import { TenantMediaController } from './surfaces/web/tenant-media.controller.js';
import { ResellersController } from './surfaces/web/resellers.controller.js';
import { OrdersController } from './surfaces/web/orders.controller.js';
import { GlobalSearchController } from './surfaces/web/global-search.controller.js';
import { WalletController } from './surfaces/web/wallet.controller.js';
import { PaymentsController } from './surfaces/web/payments.controller.js';
import { PaymentAccountsController } from './surfaces/web/payment-accounts.controller.js';
import { BotsController } from './surfaces/web/bots.controller.js';
import { BotMenuController } from './surfaces/web/bot-menu.controller.js';
import { CostsController } from './surfaces/web/costs.controller.js';
import { GrowthController } from './surfaces/web/growth.controller.js';
import { LuckyWheelController } from './surfaces/web/lucky-wheel.controller.js';
import { BotMenuBuilderController } from './surfaces/web/bot-menu-builder.controller.js';
import { CustomMenuButtonsController } from './surfaces/web/custom-menu-buttons.controller.js';
import { OpsGroupController } from './surfaces/web/ops-group.controller.js';
// Premium UI: «ظاهر ربات».
import { AppearanceController } from './surfaces/web/appearance.controller.js';
import { PaymentGatewaysController } from './surfaces/web/payment-gateways.controller.js';
import { DigitalAdminOrdersController } from './surfaces/web/digital-admin-orders.controller.js';
import { DigitalPaymentsController } from './surfaces/web/digital-payments.controller.js';
import { DigitalRefundsController } from './surfaces/web/digital-refunds.controller.js';
import { WelcomeMessageController } from './surfaces/web/welcome-message.controller.js';
import { DigitalSubscriptionsController } from './surfaces/web/digital-subscriptions.controller.js';
import { ManualFulfillmentController } from './surfaces/web/manual-fulfillment.controller.js';
import { FxController } from './surfaces/web/fx.controller.js';
import { CapacityController } from './surfaces/web/capacity.controller.js';
import { HostingController } from './surfaces/web/hosting.controller.js';
import { HostedBackupController } from './surfaces/web/hosted-backup.controller.js';
import { DataExportController } from './surfaces/web/data-export.controller.js';
import { HostingActivationController } from './surfaces/web/hosting-activation.controller.js';
import { ResellerBotAdminController } from './surfaces/web/reseller-bot-admin.controller.js';
import {
  HostedActivationController,
  HostedDomainCheckController,
} from './surfaces/web/hosted-activation.controller.js';
import { SupportFaqController } from './surfaces/web/support-faq.controller.js';
import { TermsController } from './surfaces/web/terms.controller.js';
import { ClientAppController } from './surfaces/web/client-app.controller.js';
import { DeliveryTutorialController } from './surfaces/web/delivery-tutorial.controller.js';
import { TicketsController } from './surfaces/web/tickets.controller.js';
import { ResellerRequestsController } from './surfaces/web/reseller-requests.controller.js';
import { BusinessChatsController } from './surfaces/web/business-chats.controller.js';
import { SupportAiController } from './surfaces/web/support-ai.controller.js';
import { SupportKnowledgeController } from './surfaces/web/support-knowledge.controller.js';
import { AuditLogController } from './surfaces/web/audit-log.controller.js';
import { RefundsController } from './surfaces/web/refunds.controller.js';
import { ServiceRefundRequestsController } from './surfaces/web/service-refund-requests.controller.js';
import { LegacyProductsController } from './surfaces/web/legacy-products.controller.js';
import { LegacyServicesController } from './surfaces/web/legacy-services.controller.js';
import { LegacyCutoverController } from './surfaces/web/legacy-cutover.controller.js';
import { LegacyMigrationController } from './surfaces/web/legacy-migration.controller.js';
import { LegacyHistoryController } from './surfaces/web/legacy-history.controller.js';
import { ServicesController } from './surfaces/web/services.controller.js';
import { PanelsController } from './surfaces/web/panels.controller.js';
import { RecoveryController } from './surfaces/web/recovery.controller.js';
import { SystemController } from './surfaces/web/system.controller.js';
import { AudienceController } from './surfaces/web/audience.controller.js';
import { BroadcastsController } from './surfaces/web/broadcasts.controller.js';
import { BulkOperationsController } from './surfaces/web/bulk-operations.controller.js';
import { TelegramWebhookController } from './surfaces/telegram/webhook.controller.js';
import { DigitalGatewayCallbackController } from './surfaces/gateway/digital-callback.controller.js';
import { GatewayWebhookController } from './surfaces/gateway/webhook.controller.js';
import { TonPaysV2CallbackController } from './surfaces/gateway/tonpays-v2-callback.controller.js';
import { GatewayReturnController } from './surfaces/gateway/return.controller.js';
import { MiniAppSessionController } from './surfaces/miniapp/session.controller.js';
import { MiniAppShopController } from './surfaces/miniapp/shop.controller.js';
import { MiniAppPaymentsController } from './surfaces/miniapp/payments.controller.js';
import { MiniAppServicesController } from './surfaces/miniapp/services.controller.js';
import { MiniAppAccountController } from './surfaces/miniapp/account.controller.js';
import { MiniAppNotificationsController } from './surfaces/miniapp/notifications.controller.js';
import { MiniAppStaticController } from './surfaces/miniapp/static.controller.js';
import { ResellerAccessController } from './surfaces/reseller/access.controller.js';
import { ResellerServicesController } from './surfaces/reseller/services.controller.js';
import { ResellerAccountController } from './surfaces/reseller/account.controller.js';
import { ResellerOwnBotController } from './surfaces/reseller/own-bot.controller.js';
import { ResellerSellingController } from './surfaces/reseller/selling.controller.js';
import { ResellerClientsController } from './surfaces/reseller/clients.controller.js';
import { ResellerExtrasController } from './surfaces/reseller/extras.controller.js';
import { CorrelationMiddleware } from './surfaces/web/correlation.middleware.js';
import { securityHeaders } from './surfaces/web/security-headers.middleware.js';
import { DomainErrorFilter } from './surfaces/web/error.filter.js';
import { systemEndpointEnabled } from './infrastructure/config/exposure.js';

/**
 * The API process's module graph.
 *
 * The Telegram webhook controller is registered only when the feature is on, so
 * a deployment that has not configured a bot does not expose the route at all —
 * it returns 404 rather than 401, and there is nothing to probe.
 */
@Module({})
export class AppModule implements NestModule {
  /**
   * The container this module graph was built for.
   *
   * Injected rather than stashed on a static. `isProduction` used to be a
   * mutable class property assigned by `forContainer` and read back in
   * `configure` — process-global state keyed to nothing, so two applications
   * constructed in one process shared it. The second construction rewrote the
   * first's value, and whichever `configure` ran later decided the security
   * headers for BOTH. In a test run that silently swaps HSTS on or off; the
   * shape is the problem regardless of whether production ever does it.
   */
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  static forContainer(container: Container) {
    const controllers = [HealthController];

    // The authenticated admin surface. Registered whenever real authentication
    // is configured — unlike the ping endpoint below, these endpoints check a
    // session and a permission on every call, so there is nothing to gate.
    if (container.config.AUTH_MODE === 'password') {
      controllers.push(
        AuthController as never,
        // Phase D2: the signed-in administrator's own second factor, sessions and history.
        AccountSecurityController as never,
        // Phase D3: role management over the existing authorization model.
        RbacController as never,
        AdminsController as never,
        ControlController as never,
        CustomersController as never,
        Customer360Controller as never,
        // Phase B3: the administrator's notification inbox.
        NotificationCenterController as never,
        // Phase A2: «ارسال پیام» from Customer 360.
        CustomerDirectMessagesController as never,
        // Phase E3: incidents and maintenance.
        IncidentsController as never,
        SupportOperationsController as never,
        RickpanelSupportController as never,
        // Program §8: operator-only notes and tags.
        CustomerCrmController as never,
        TrialsController as never,
        // Track 3 §2: a panel's PANEL-scoped settings («فایل‌های اتصال»).
        PanelSettingsController as never,
        ProductsController as never,
        ProductCategoriesController as never,
        DigitalCatalogController as never,
        ServiceAddonsController as never,
        // WP-A6: the operator's service locations.
        ServiceLocationsController as never,
        PricingController as never,
        CustomServiceController as never,
        ReferralsController as never,
        GiftCardsController as never,
        DigitalInventoryController as never,
        CampaignsController as never,
        ReportsController as never,
        DashboardController as never,
        TenantMediaController as never,
        AdminMiniAppAppearanceController as never,
        ResellersController as never,
        OrdersController as never,
        GlobalSearchController as never,
        WalletController as never,
        PaymentsController as never,
        PaymentAccountsController as never,
        BotsController as never,
        // Round P: the bot's menu and its command-menu sync.
        BotMenuController as never,
        CostsController as never,
        GrowthController as never,
        LuckyWheelController as never,
        BotMenuBuilderController as never,
        CustomMenuButtonsController as never,
        OpsGroupController as never,
        AppearanceController as never,
        PaymentGatewaysController as never,
        DigitalPaymentsController as never,
        DigitalRefundsController as never,
        DigitalSubscriptionsController as never,
        WelcomeMessageController as never,
        ManualFulfillmentController as never,
        DigitalAdminOrdersController as never,
        // Package FX: the central exchange rate's status and manual refresh.
        FxController as never,
        CapacityController as never,
        HostingController as never,
        // Phase 6B PR-2: hosted-bot backups and «بازیابی ربات از فایل».
        HostedBackupController as never,
        DataExportController as never,
        HostingActivationController as never,
        ResellerBotAdminController as never,
        HostedActivationController as never,
        HostedDomainCheckController as never,
        SupportFaqController as never,
        TermsController as never,
        ClientAppController as never,
        // Phase 2 item 5: a panel's post-delivery tutorial.
        DeliveryTutorialController as never,
        // WP-A7: support tickets.
        TicketsController as never,
        ResellerRequestsController as never,
        BusinessChatsController as never,
        SupportAiController as never,
        // TB8: support knowledge and the learning queue.
        SupportKnowledgeController as never,
        RefundsController as never,
        ServiceRefundRequestsController as never,
        LegacyProductsController as never,
        LegacyServicesController as never,
        LegacyCutoverController as never,
        LegacyMigrationController as never,
        LegacyHistoryController as never,
        ServicesController as never,
        PanelsController as never,
        RecoveryController as never,
        // Round N: the shared audience.
        AudienceController as never,
        BroadcastsController as never,
        BulkOperationsController as never,
        // Phase D1: the audit log browser and its export.
        AuditLogController as never,
      );
    }

    // The system ping endpoint runs the canonical write path over HTTP with no
    // authentication. That is acceptable as a local development affordance and
    // unacceptable anywhere else: it lets an anonymous caller write rows into
    // append-only tables. FIX-04 (S2): registered only on an explicit opt-in AND
    // a development/test NODE_ENV — it used to follow NODE_ENV alone, so a host
    // left on development served it on its public domain. See
    // `infrastructure/config/exposure.ts`.
    if (systemEndpointEnabled(container.config)) {
      controllers.push(SystemController as never);
    }

    if (container.config.TELEGRAM_WEBHOOK_ENABLED) {
      controllers.push(TelegramWebhookController as never);
    }

    // External payment gateway webhooks (WP11A). Always registered: the route acts only
    // on an attempt this installation created, and only by scheduling an inquiry — it
    // can settle nothing, so there is nothing to gate behind a flag.
    controllers.push(GatewayWebhookController as never);
    controllers.push(DigitalGatewayCallbackController as never);
    controllers.push(TonPaysV2CallbackController as never);
    // A provider's browser return (CentralPay): a GET that only brings a verify forward.
    controllers.push(GatewayReturnController as never);

    /*
     * Round 9, C5: the customer's Telegram Mini App — its API and its document. Always
     * registered, and inert while the tenant's `mini_app` flag is off: every route then
     * answers `miniapp.unavailable` (404), the same answer an unknown bot gets, before
     * anything is read for the caller. Its own authentication (a session minted from a
     * verified Telegram launch), never the Web Admin's cookie.
     */
    controllers.push(
      MiniAppSessionController as never,
      MiniAppShopController as never,
      MiniAppPaymentsController as never,
      MiniAppServicesController as never,
      MiniAppAccountController as never,
      MiniAppDigitalInventoryController as never,
      MiniAppDigitalOrdersController as never,
      MiniAppNotificationsController as never,
      MiniAppStaticController as never,
      MiniAppAppearanceAssetsController as never,
    );

    /*
     * PR-4: the reseller web panel's API (`/api/reseller/v1`). Always registered and inert
     * while the tenant's `reseller_web_panel` flag is off: every route then answers
     * `reseller_web.unavailable` (404) before a session is looked at. Its own cookie, never
     * the Web Admin's.
     */
    controllers.push(
      ResellerAccessController as never,
      ResellerServicesController as never,
      ResellerAccountController as never,
      ResellerOwnBotController as never,
      // PR-5: «خرید» (the bot's catalogue and checkout), the clients book, auto-renew, trials.
      ResellerSellingController as never,
      ResellerClientsController as never,
      ResellerExtrasController as never,
    );

    return {
      module: AppModule,
      controllers,
      providers: [
        { provide: CONTAINER, useValue: container },
        // Shared by the anonymous `/health/ready` and the authenticated
        // readiness detail, so there is one readiness computation rather than
        // two that can disagree.
        ReadinessProbe,
        { provide: APP_FILTER, useClass: DomainErrorFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*path');
    // Read from THIS module's own container, so the answer belongs to this
    // application rather than to whichever one was constructed most recently.
    consumer
      .apply(securityHeaders(this.container.config.NODE_ENV === 'production'))
      .forRoutes('*path');
  }
}
