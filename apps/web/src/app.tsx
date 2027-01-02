import { observePanel, observeVisit } from './performance';
import { Workspace } from './workspace';
import { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isPermissionKey, OWNER_ROLE_KEY, type PermissionKey } from '@nexa/contracts';
import { signOut } from './api/client';
import { t } from './i18n/web.fa';
import {
  forgetRememberedQueries,
  match,
  navigate,
  rememberedHref,
  useDocumentTitle,
  useLinkHandler,
  useRoute,
  type Route,
} from './router';
import type { ThemeChoice } from './theme';
import { UndoNotice } from './appearance/controls';
import { AppearanceQuick, THEMES_PATH } from './appearance/quick-panel';
import {
  changeAppearance,
  openAppearance,
  openDeviceAppearance,
  useAppearance,
} from './appearance/store';
import { dismissUndo } from './appearance/undo';
import { Icon } from './ui/icons';
import { Banner, Empty, LeaveGuardHost, Ltr, PageTrailContext } from './ui/kit';
import { pageTrail } from './page-trail';
import { NAV, navPermitted } from './nav';
import { useNavCounters } from './nav-counters';
import { prefetchNav, type NavPrefetch } from './nav-prefetch';
import { BottomNav, CommandSearch, Sidebar, Topbar, useCommandShortcut } from './shell';
import { DashboardPage } from './pages/dashboard';
import { SettingsPage, settingsQuery } from './pages/settings';
// Phase B3: the notification center and its top-bar bell.
import { NotificationBell, NotificationCenterPage } from './pages/notification-center';
import { IncidentBanner, IncidentDetailPage, IncidentsPage } from './pages/incidents';
import { SecretReentryStrip } from './pages/recovery-secrets';
import { announceSignOut } from './session-end';
import { PlannedPage, PLANNED_SURFACES, type PlannedKey } from './pages/planned';
import { PAYMENT_GATEWAY_LABELS as PROVIDER_LABELS } from './payment-labels';
import { DIGITAL_CATALOG_PAGES } from './pages/digital-catalog/paths';
import { customersFirstScreen } from './pages/customer-list-queries';
import { DigitalSectionCards } from './pages/digital-section-cards';
import { RedirectPage } from './pages/redirect';
import {
  CARD_TO_CARD_PATH,
  WALLET_PAYMENT_METHOD_SLUG,
  providerOfSlug,
} from './payment-method-routes';
import { isSuperAdmin, mayExportReports } from './report-view';

import { deferredPage } from './deferred-page';
import { allowPrefetch } from './nav-prefetch';
export { App, sessionView } from './session-shell';

const PaymentMethodPage = deferredPage('PaymentMethodPage', () =>
  import('./pages/payment-method').then((m) => m.PaymentMethodPage),
);
const PaymentGatewaysTabbedPage = deferredPage('PaymentGatewaysTabbedPage', () =>
  import('./pages/gateway-health').then((m) => m.PaymentGatewaysTabbedPage),
);
const DigitalCatalogPage = deferredPage('DigitalCatalogPage', () =>
  import('./pages/digital-catalog').then((m) => m.DigitalCatalogPage),
);
const UsersPage = deferredPage('UsersPage', () => import('./pages/users').then((m) => m.UsersPage));
const UserDetailPage = deferredPage('UserDetailPage', () =>
  import('./pages/users').then((m) => m.UserDetailPage),
);
const DigitalOverviewPage = deferredPage('DigitalOverviewPage', () =>
  import('./pages/digital-overview').then((m) => m.DigitalOverviewPage),
);
const TicketDetailPage = deferredPage('TicketDetailPage', () =>
  import('./pages/tickets').then((m) => m.TicketDetailPage),
);
const RickpanelInboxPage = deferredPage('RickpanelInboxPage', () =>
  import('./pages/rickpanel-tickets').then((m) => m.RickpanelInboxPage),
);
const RickpanelTicketPage = deferredPage('RickpanelTicketPage', () =>
  import('./pages/rickpanel-tickets').then((m) => m.RickpanelTicketPage),
);
const TicketsPage = deferredPage('TicketsPage', () =>
  import('./pages/tickets').then((m) => m.TicketsPage),
);
const CustomerPurchasesOverview = deferredPage('CustomerPurchasesOverview', () =>
  import('./pages/customer-purchases').then((m) => m.CustomerPurchasesOverview),
);
const ReferralsPage = deferredPage('ReferralsPage', () =>
  import('./pages/referrals').then((m) => m.ReferralsPage),
);
const DigitalSubscriptionsPage = deferredPage('DigitalSubscriptionsPage', () =>
  import('./pages/digital-subscriptions').then((m) => m.DigitalSubscriptionsPage),
);
const DigitalInventoryPage = deferredPage('DigitalInventoryPage', () =>
  import('./pages/digital-inventory').then((m) => m.DigitalInventoryPage),
);
const OrdersLandingPage = deferredPage('OrdersLandingPage', () =>
  import('./pages/unified-orders').then((m) => m.OrdersLandingPage),
);
const HostingPage = deferredPage('HostingPage', () =>
  import('./pages/hosting').then((m) => m.HostingPage),
);
const DataExportPage = deferredPage('DataExportPage', () =>
  import('./pages/data-export').then((m) => m.DataExportPage),
);
const PanelsPage = deferredPage('PanelsPage', () =>
  import('./pages/panels').then((m) => m.PanelsPage),
);
const PanelDetailPage = deferredPage('PanelDetailPage', () =>
  import('./pages/panels').then((m) => m.PanelDetailPage),
);
const NewPanelPage = deferredPage('NewPanelPage', () =>
  import('./pages/panels').then((m) => m.NewPanelPage),
);
const ProvidersPage = deferredPage('ProvidersPage', () =>
  import('./pages/panels').then((m) => m.ProvidersPage),
);
const PanelHealthPage = deferredPage('PanelHealthPage', () =>
  import('./pages/panel-health').then((m) => m.PanelHealthPage),
);
const BotButtonsPage = deferredPage('BotButtonsPage', () =>
  import('./pages/bot-buttons').then((m) => m.BotButtonsPage),
);
const FeaturesPage = deferredPage('FeaturesPage', () =>
  import('./pages/features').then((m) => m.FeaturesPage),
);
const ContentPage = deferredPage('ContentPage', () =>
  import('./pages/content').then((m) => m.ContentPage),
);
const RemindersPage = deferredPage('RemindersPage', () =>
  import('./pages/reminders').then((m) => m.RemindersPage),
);
const OpsGroupPage = deferredPage('OpsGroupPage', () =>
  import('./pages/ops-group').then((m) => m.OpsGroupPage),
);
const AppearancePage = deferredPage('AppearancePage', () =>
  import('./pages/appearance').then((m) => m.AppearancePage),
);
const MiniAppAppearancePage = deferredPage('MiniAppAppearancePage', () =>
  import('./pages/miniapp-appearance').then((m) => m.MiniAppAppearancePage),
);
const SystemPage = deferredPage('SystemPage', () =>
  import('./pages/system').then((m) => m.SystemPage),
);
const AccountPage = deferredPage('AccountPage', () =>
  import('./pages/account').then((m) => m.AccountPage),
);
const AdminThemesPage = deferredPage('AdminThemesPage', () =>
  import('./pages/admin-themes').then((m) => m.AdminThemesPage),
);
const BackupRoutePage = deferredPage('BackupRoutePage', () =>
  import('./pages/hosted-own-backup').then((m) => m.BackupRoutePage),
);
const PaymentsPage = deferredPage('PaymentsPage', () =>
  import('./pages/payments').then((m) => m.PaymentsPage),
);
const PaymentDetailPage = deferredPage('PaymentDetailPage', () =>
  import('./pages/payments').then((m) => m.PaymentDetailPage),
);
const CompensationsPage = deferredPage('CompensationsPage', () =>
  import('./pages/compensations').then((m) => m.CompensationsPage),
);
const BotsPage = deferredPage('BotsPage', () => import('./pages/bots').then((m) => m.BotsPage));
const DigitalPaymentSettingsPage = deferredPage('DigitalPaymentSettingsPage', () =>
  import('./pages/digital-payments').then((m) => m.DigitalPaymentSettingsPage),
);
const DigitalPaymentRecordsPage = deferredPage('DigitalPaymentRecordsPage', () =>
  import('./pages/digital-payments').then((m) => m.DigitalPaymentRecordsPage),
);
const DigitalReceiptRecordsPage = deferredPage('DigitalReceiptRecordsPage', () =>
  import('./pages/digital-payments').then((m) => m.DigitalReceiptRecordsPage),
);
const SupportPage = deferredPage('SupportPage', () =>
  import('./pages/support').then((m) => m.SupportPage),
);
const TermsPage = deferredPage('TermsPage', () => import('./pages/terms').then((m) => m.TermsPage));
const ClientAppsPage = deferredPage('ClientAppsPage', () =>
  import('./pages/client-apps').then((m) => m.ClientAppsPage),
);

const ResellerRequestDetailPage = deferredPage('ResellerRequestDetailPage', () =>
  import('./pages/reseller-requests').then((m) => m.ResellerRequestDetailPage),
);
const ResellerRequestsPage = deferredPage('ResellerRequestsPage', () =>
  import('./pages/reseller-requests').then((m) => m.ResellerRequestsPage),
);
const BusinessChatDetailPage = deferredPage('BusinessChatDetailPage', () =>
  import('./pages/business-chats').then((m) => m.BusinessChatDetailPage),
);
const BusinessChatsPage = deferredPage('BusinessChatsPage', () =>
  import('./pages/business-chats').then((m) => m.BusinessChatsPage),
);
const SupportAssistantPage = deferredPage('SupportAssistantPage', () =>
  import('./pages/support-assistant').then((m) => m.SupportAssistantPage),
);
const SupportAiPage = deferredPage('SupportAiPage', () =>
  import('./pages/support-ai').then((m) => m.SupportAiPage),
);
const SupportAnalyticsPage = deferredPage('SupportAnalyticsPage', () =>
  import('./pages/support-analytics').then((m) => m.SupportAnalyticsPage),
);
const LearningCandidatesPage = deferredPage('LearningCandidatesPage', () =>
  import('./pages/support-knowledge').then((m) => m.LearningCandidatesPage),
);
const SupportKnowledgePage = deferredPage('SupportKnowledgePage', () =>
  import('./pages/support-knowledge').then((m) => m.SupportKnowledgePage),
);
const KnowledgeBuildPage = deferredPage('KnowledgeBuildPage', () =>
  import('./pages/knowledge-build').then((m) => m.KnowledgeBuildPage),
);
const BroadcastDetailPage = deferredPage('BroadcastDetailPage', () =>
  import('./pages/broadcasts').then((m) => m.BroadcastDetailPage),
);
const BroadcastNewPage = deferredPage('BroadcastNewPage', () =>
  import('./pages/broadcasts').then((m) => m.BroadcastNewPage),
);
const BroadcastsPage = deferredPage('BroadcastsPage', () =>
  import('./pages/broadcasts').then((m) => m.BroadcastsPage),
);
const BulkOperationDetailPage = deferredPage('BulkOperationDetailPage', () =>
  import('./pages/bulk-operations').then((m) => m.BulkOperationDetailPage),
);
const BulkOperationNewPage = deferredPage('BulkOperationNewPage', () =>
  import('./pages/bulk-operations').then((m) => m.BulkOperationNewPage),
);
const BulkOperationsPage = deferredPage('BulkOperationsPage', () =>
  import('./pages/bulk-operations').then((m) => m.BulkOperationsPage),
);
const ProductDetailPage = deferredPage('ProductDetailPage', () =>
  import('./pages/products').then((m) => m.ProductDetailPage),
);
const ProductsPage = deferredPage('ProductsPage', () =>
  import('./pages/products').then((m) => m.ProductsPage),
);
const ProductCategoriesPage = deferredPage('ProductCategoriesPage', () =>
  import('./pages/product-categories').then((m) => m.ProductCategoriesPage),
);
const ExtraPackagesPage = deferredPage('ExtraPackagesPage', () =>
  import('./pages/extra-packages').then((m) => m.ExtraPackagesPage),
);
const ServiceLocationsPage = deferredPage('ServiceLocationsPage', () =>
  import('./pages/service-locations').then((m) => m.ServiceLocationsPage),
);
const OrderDetailPage = deferredPage('OrderDetailPage', () =>
  import('./pages/orders').then((m) => m.OrderDetailPage),
);
const ServiceDetailPage = deferredPage('ServiceDetailPage', () =>
  import('./pages/services').then((m) => m.ServiceDetailPage),
);
const ServicesPage = deferredPage('ServicesPage', () =>
  import('./pages/services').then((m) => m.ServicesPage),
);

const TrialsPage = deferredPage('TrialsPage', () =>
  import('./pages/trials').then((m) => m.TrialsPage),
);
const DiscountsPage = deferredPage('DiscountsPage', () =>
  import('./pages/discounts').then((m) => m.DiscountsPage),
);
const CampaignDetailPage = deferredPage('CampaignDetailPage', () =>
  import('./pages/campaigns').then((m) => m.CampaignDetailPage),
);
const CampaignNewPage = deferredPage('CampaignNewPage', () =>
  import('./pages/campaigns').then((m) => m.CampaignNewPage),
);
const CampaignsPage = deferredPage('CampaignsPage', () =>
  import('./pages/campaigns').then((m) => m.CampaignsPage),
);
const CustomServicePage = deferredPage('CustomServicePage', () =>
  import('./pages/custom-service').then((m) => m.CustomServicePage),
);

const LuckyWheelPage = deferredPage('LuckyWheelPage', () =>
  import('./pages/lucky-wheel').then((m) => m.LuckyWheelPage),
);
const DigitalAdminOrderDetailPage = deferredPage('DigitalAdminOrderDetailPage', () =>
  import('./pages/digital-admin-orders').then((m) => m.DigitalAdminOrderDetailPage),
);
const DigitalAdminOrdersPage = deferredPage('DigitalAdminOrdersPage', () =>
  import('./pages/digital-admin-orders').then((m) => m.DigitalAdminOrdersPage),
);
const WelcomeMessagePage = deferredPage('WelcomeMessagePage', () =>
  import('./pages/welcome-message').then((m) => m.WelcomeMessagePage),
);

const DigitalDeliveriesPage = deferredPage('DigitalDeliveriesPage', () =>
  import('./pages/digital-deliveries').then((m) => m.DigitalDeliveriesPage),
);
const DigitalRefundRequestsPage = deferredPage('DigitalRefundRequestsPage', () =>
  import('./pages/digital-deliveries').then((m) => m.DigitalRefundRequestsPage),
);
const DigitalSuppliersPage = deferredPage('DigitalSuppliersPage', () =>
  import('./pages/digital-suppliers').then((m) => m.DigitalSuppliersPage),
);

const GiftCardsPage = deferredPage('GiftCardsPage', () =>
  import('./pages/gift-cards').then((m) => m.GiftCardsPage),
);
const ReportsPage = deferredPage('ReportsPage', () =>
  import('./pages/business').then((m) => m.ReportsPage),
);
const ResellersPage = deferredPage('ResellersPage', () =>
  import('./pages/resellers').then((m) => m.ResellersPage),
);
const ResellerTiersPage = deferredPage('ResellerTiersPage', () =>
  import('./pages/reseller-tiers').then((m) => m.ResellerTiersPage),
);
const ResellerPlansPage = deferredPage('ResellerPlansPage', () =>
  import('./pages/reseller-plans').then((m) => m.ResellerPlansPage),
);

// Warm code only. Their financial and operational reads still require navigation.
const intentPages = new Map([
  ['/reports', ReportsPage.preload],
  ['/users', UsersPage.preload],
  ['/tickets', TicketsPage.preload],
  ['/referrals', ReferralsPage.preload],
  ['/payment-gateways', PaymentGatewaysTabbedPage.preload],
  ['/virtual-services/overview', DigitalOverviewPage.preload],
  ['/virtual-services/subscriptions', DigitalSubscriptionsPage.preload],
  ['/virtual-services/inventory', DigitalInventoryPage.preload],
  ['/payments', PaymentsPage.preload],
  ['/services', ServicesPage.preload],
  ['/system', SystemPage.preload],
]);

/**
 * The Web Admin shell.
 *
 * Nothing here is fake. Every screen behind it either calls a real endpoint or
 * says, in the same vocabulary everywhere, that the capability does not exist
 * yet. `permission` decides what is DRAWN and never what is allowed: the server
 * re-checks every call, and this component would be exactly as safe if it drew
 * all of it. In the legacy system "enforcement" may well have meant nothing
 * more than menu hiding (UNK-ADM-001).
 */

// ---------------------------------------------------------------------------
// The route table
// ---------------------------------------------------------------------------

export { NAV, GROUP_ORDER, navPermitted, isCurrent, type NavEntry } from './nav';

/**
 * The page for a path, plus the crumb trail that leads to it.
 *
 * One function so the two cannot disagree. A breadcrumb computed separately
 * from the render is a breadcrumb that eventually names a page you are not on.
 */
interface Resolved {
  readonly element: React.ReactNode;
  readonly crumbs: readonly { label: string; href?: string }[];
  readonly title: string;
}

/**
 * Every route `resolve` serves, as a pattern (`:id` is one path segment).
 *
 * The inventory the route test walks: each pattern must resolve to a real page
 * component, never to `NotFound`, and every navigation entry's path must be
 * one of them. The test also reads `resolve` below for its literal paths and
 * requires the two lists to agree, so a route added there and not here — or
 * listed here and served nowhere — fails the suite rather than going unwalked.
 */
export const ROUTE_PATTERNS: readonly string[] = [
  '/',
  // Phase D2: the signed-in administrator's own account (security section).
  '/account',
  // R11: the look of the console, kept on this device.
  '/admin-themes',
  '/users',
  '/users/:id',
  '/trials',
  ...DIGITAL_CATALOG_PAGES.map((page) => page.path),
  '/products',
  '/products/:id',
  '/product-categories',
  // Phase 7: the Mirza restore moved into «بکاپ و بازیابی»; served as a redirect so old links land.
  '/legacy-migration',
  '/extra-devices',
  '/service-locations',
  '/orders',
  '/orders/:id',
  '/services',
  '/services/:id',
  '/broadcasts',
  '/broadcasts/new',
  '/broadcasts/:id',
  '/bulk-operations',
  '/bulk-operations/new',
  '/bulk-operations/:id',
  '/tickets',
  '/tickets/rickpanel',
  '/tickets/rickpanel/:id',
  '/tickets/:id',
  // TB2: Telegram Business conversations.
  '/business-chats',
  '/business-chats/:id',
  // TB4/TB5: the support AI's settings.
  '/support-assistant',
  '/support-ai',
  // TB10: support analytics.
  '/support-analytics',
  // TB8: support knowledge and the learning-candidate queue.
  '/support-knowledge',
  '/support-learning',
  // TB9: the knowledge build from NEXA.
  '/knowledge-build',
  '/payments',
  '/payments/:id',
  '/compensations',
  // Item 7: moved into the card-to-card view; served as a redirect so old links still land.
  '/payment-accounts',
  '/payment-gateways',
  '/virtual-services/payment-settings',
  '/virtual-services/payments',
  '/virtual-services/payment-receipts',
  '/virtual-services/deliveries',
  '/virtual-services/suppliers',
  '/virtual-services/refund-requests',
  // Item 8: each payment method's own view (`payment-method-routes.ts` names the slugs).
  '/payment-gateways/:provider',
  '/bots',
  '/discounts',
  '/campaigns',
  '/campaigns/new',
  '/campaigns/:id',
  '/custom-service',
  '/referrals',
  '/lucky-wheel',
  '/gift-cards',
  '/virtual-services/overview',
  '/virtual-services/orders',
  '/virtual-services/orders/:id',
  '/virtual-services/subscriptions',
  '/welcome-message',
  '/virtual-services/inventory',
  '/resellers',
  '/reseller-tiers',
  '/reseller-plans',
  '/reseller-requests',
  '/reseller-requests/:id',
  '/reports',
  '/panels',
  '/panels/new',
  '/panels/:id',
  '/panel-health',
  '/providers',
  '/settings',
  '/support',
  '/terms',
  '/client-apps',
  '/features',
  '/reminders',
  '/bot-buttons',
  '/content',
  '/audit-log',
  '/alerts',
  '/notifications',
  '/notification-center',
  '/incidents',
  '/incidents/:id',
  '/appearance',
  '/miniapp-appearance',
  '/ops-group',
  '/recovery',
  '/hosting',
  '/data-export',
  '/system',
];

/**
 * Round N, C1: each campaign action's editor is drawn on the key the server charges for it —
 * the discounts route's rule, per action.
 */
function campaignActionPermissions(may: (permission: PermissionKey) => boolean) {
  return {
    discount: may('catalog.discounts.edit'),
    cashback: may('catalog.pricing.edit'),
    walletGift: may('users.wallet.mass'),
    serviceGift: may('services.mass.grant'),
    announcement: may('broadcasts.send'),
  };
}

/**
 * The route table, exported so a test can walk it.
 *
 * The planned-surface suite asserted nine component KEYS, never nine PATHS —
 * so a typo in `PLANNED_SURFACES[].path` would have left every one of its
 * eighteen assertions green while the navigation link fell through to
 * `NotFound`. Nothing exercised this function at all.
 */
export function resolve(
  route: Route,
  permissions: readonly PermissionKey[],
  roleKeys: readonly string[] = [],
  impersonated = false,
): Resolved {
  const may = (permission: PermissionKey | null): boolean =>
    permission === null || permissions.includes(permission);
  const superAdmin = isSuperAdmin(roleKeys, permissions);
  const mayReviewSupportImage =
    !impersonated && roleKeys.includes(OWNER_ROLE_KEY) && may('support_ai.configure');

  const nav = (id: string): { label: string; href: string } => {
    const entry = NAV.find((candidate) => candidate.id === id);
    // Back to the list as it was left: its filters and search (`rememberedHref`).
    return { label: entry ? t(entry.label) : id, href: entry ? rememberedHref(entry.path) : '/' };
  };
  const digitalLinks = () =>
    NAV.filter(
      (entry) =>
        entry.group === 'web.navgroup_virtual_services' &&
        entry.path !== '/virtual-services/overview' &&
        navPermitted(entry, permissions, roleKeys),
    );

  if (route.path === '/') {
    return {
      element: (
        <DashboardPage
          permissions={permissions}
          route={route}
          superAdmin={superAdmin}
          digitalSections={<DigitalSectionCards links={digitalLinks()} />}
        />
      ),
      crumbs: [{ label: t('web.nav_overview') }],
      title: t('web.nav_overview'),
    };
  }

  if (route.path === '/users') {
    const mayViewPurchases = superAdmin && may('users.view');
    if (mayViewPurchases && route.query.get('view') === 'purchases') {
      return {
        element: <CustomerPurchasesOverview route={route} />,
        crumbs: [{ label: t('web.users_title') }],
        title: t('web.users_title'),
      };
    }
    return {
      element: (
        <UsersPage
          route={route}
          // THREE separate server permissions, passed separately because the
          // server charges them separately: `users.view` lists, `users.search`
          // narrows by Telegram id or username, `users.block` changes a status.
          // Collapsing them would hide a capability the server permits.
          maySearch={may('users.search')}
          mayManageTags={may('users.tags.manage')}
          mayViewPurchases={mayViewPurchases}
          mayFilterPurchases={may('orders.view') && may('digital.orders.view')}
          denied={!may('users.view')}
        />
      ),
      crumbs: [{ label: t('web.users_title') }],
      title: t('web.users_title'),
    };
  }

  const user = match('/users/:id', route.path);
  if (user !== null) {
    return {
      element: (
        // KEYED BY THE CUSTOMER ID, for the reason the panel detail gives in
        // full: React reconciles by position and type, so navigating between two
        // customer URLs would keep one instance mounted and every `useState`
        // initialiser would hold the previous customer's value — here the block
        // reason, which would then be written onto the wrong person.
        <UserDetailPage
          key={user['id'] ?? ''}
          id={user['id'] ?? ''}
          initialTab={route.query.get('tab')}
          mayBlock={may('users.block')}
          mayViewWallet={may('users.view')}
          mayCredit={may('users.wallet.credit')}
          mayDebit={may('users.wallet.debit')}
          mayViewOrders={may('orders.view')}
          mayViewServices={may('services.view')}
          mayEditTrial={may('users.trial.edit')}
          mayViewReferrals={may('referrals.view')}
          mayViewReseller={may('resellers.view')}
          mayEditReseller={may('resellers.edit')}
          mayExemptChannel={may('users.channel_membership.exempt')}
          mayExemptPhone={may('users.phone_verification.exempt')}
          mayVerifyPhone={may('users.phone.verify')}
          mayEditLocation={may('users.location.edit')}
          mayEditNotifications={may('users.notifications.edit')}
          mayEditPersonalDiscount={may('users.discount.edit')}
          mayTransfer={may('users.transfer')}
          mayMessage={may('users.message.send')}
          mayViewMessages={may('users.message.view')}
          mayManualOrder={may('orders.manual.create')}
          mayPreviewVpnAttachment={
            may('users.view') && may('services.edit') && may('catalog.view') && may('panels.view')
          }
          mayAttachVpnService={may('services.grant')}
          mayEditServices={may('services.edit')}
          mayViewAudit={may('audit.view')}
          mayViewNotes={may('users.notes.view')}
          mayWriteNotes={may('users.notes.write')}
          mayAssignTags={may('users.tags.assign')}
          mayManageTags={may('users.tags.manage')}
          mayViewPayments={may('payments.view')}
          mayViewTickets={may('tickets.view')}
          mayViewBusinessChats={may('business_chats.view')}
          mayManageSubscriptions={may('digital.fulfillment.manage')}
          denied={!may('users.view')}
        />
      ),
      crumbs: [nav('users'), { label: t('web.user_detail') }],
      title: t('web.user_detail'),
    };
  }

  if (route.path === '/trials') {
    return {
      element: (
        <TrialsPage
          mayViewOverrides={may('users.view')}
          // The preview names customers, so it is `users.view` as well (Codex, PR #65).
          mayReset={may('settings.destructive') && may('users.view')}
          mayViewHistory={may('settings.view')}
          mayViewPanels={may('panels.view')}
        />
      ),
      crumbs: [{ label: t('web.trials_title') }],
      title: t('web.trials_title'),
    };
  }

  if (
    route.path === '/virtual-services/categories' ||
    route.path === '/virtual-services/products' ||
    route.path === '/virtual-services/forms'
  ) {
    const digitalCatalogPage = DIGITAL_CATALOG_PAGES.find((page) => page.path === route.path)!;
    const title = t(digitalCatalogPage.label);
    return {
      element: (
        <DigitalCatalogPage
          key={digitalCatalogPage.path}
          resource={digitalCatalogPage.resource}
          title={title}
          mayEdit={may('digital.catalog.edit')}
          denied={!may('digital.catalog.view')}
          mayViewInventory={may('digital.inventory.view')}
          mayEditResellerOffers={may('resellers.view') && may('resellers.edit')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }

  if (route.path === '/products') {
    return {
      element: (
        <ProductsPage route={route} mayEdit={may('catalog.edit')} denied={!may('catalog.view')} />
      ),
      crumbs: [{ label: t('web.products_title') }],
      title: t('web.products_title'),
    };
  }

  if (route.path === '/service-locations') {
    return {
      element: (
        <ServiceLocationsPage
          mayEdit={may('catalog.edit')}
          denied={!may('catalog.view')}
          mayReadPanels={may('panels.view')}
        />
      ),
      crumbs: [{ label: t('web.service_locations_title') }],
      title: t('web.service_locations_title'),
    };
  }

  if (route.path === '/extra-devices') {
    return {
      element: (
        <ExtraPackagesPage
          route={route}
          mayEdit={may('catalog.edit')}
          mayViewPanels={may('panels.view')}
          denied={!may('catalog.view')}
        />
      ),
      crumbs: [{ label: t('web.extra_packages_title') }],
      title: t('web.extra_packages_title'),
    };
  }

  /*
   * Phase 7: restoring from Mirza is a restore source of «بکاپ و بازیابی ← عملیات بازیابی»
   * (a `.nxpkg` chosen there takes the Mirza flow). The old page's path REPLACES itself with
   * the recovery page, so a bookmark lands there and Back does not bounce into the redirect.
   */
  if (route.path === '/legacy-migration') {
    return {
      element: <RedirectPage to="/recovery" />,
      crumbs: [{ label: t('web.nav_recovery') }],
      title: t('web.nav_recovery'),
    };
  }
  if (route.path === '/product-categories') {
    return {
      element: (
        <ProductCategoriesPage
          mayEdit={may('catalog.edit')}
          denied={!may('catalog.view')}
          maySettingsView={may('settings.view')}
          maySettingsEdit={may('settings.edit')}
        />
      ),
      crumbs: [{ label: t('web.categories_title') }],
      title: t('web.categories_title'),
    };
  }

  const product = match('/products/:id', route.path);
  if (product !== null) {
    return {
      element: (
        // KEYED BY THE PRODUCT ID, for the reason the panel and user details give in
        // full: React reconciles by position and type, so navigating between two product
        // URLs would keep one instance mounted and every `useState` initialiser would
        // hold the previous product's values — here the fields about to be written.
        <ProductDetailPage
          key={product['id'] ?? ''}
          id={product['id'] ?? ''}
          mayEdit={may('catalog.edit')}
          denied={!may('catalog.view')}
        />
      ),
      crumbs: [nav('products'), { label: t('web.product_detail') }],
      title: t('web.product_detail'),
    };
  }

  if (route.path === '/orders') {
    return {
      element: (
        <OrdersLandingPage
          route={route}
          mayViewVpn={may('orders.view')}
          mayViewDigital={may('digital.orders.view')}
        />
      ),
      crumbs: [{ label: t('web.orders_title') }],
      title: t('web.orders_title'),
    };
  }

  if (route.path === '/services') {
    return {
      element: (
        <ServicesPage
          route={route}
          denied={!may('services.view')}
          mayViewRefundRequests={may('refunds.view')}
          /* Program §13: the workspace's filters and its one mass action. */
          mayViewPanels={may('panels.view')}
          mayViewCatalog={may('catalog.view')}
          mayMassStatus={may('services.mass.status') && may('services.edit')}
          mayMassGrant={may('services.mass.grant')}
          mayResolveWarnings={!impersonated && may('services.terminate')}
        />
      ),
      crumbs: [{ label: t('web.services_title') }],
      title: t('web.services_title'),
    };
  }

  const service = match('/services/:id', route.path);
  if (service !== null) {
    return {
      element: (
        // KEYED BY THE SERVICE ID, for the reason the panel, user and product details
        // give in full: React reconciles by position and type, so navigating between
        // two service URLs would keep one instance mounted and every `useState`
        // initialiser would hold the previous service's values.
        <ServiceDetailPage
          key={service['id'] ?? ''}
          id={service['id'] ?? ''}
          denied={!may('services.view')}
          mayEdit={may('services.edit')}
          /* Its own key, and the reason the page separates the terminate control. */
          mayTerminate={may('services.terminate')}
          /* WP19: a customer's refund request deletes the service AND moves money. */
          mayViewRefundRequests={may('refunds.view')}
          mayDecideRefundRequests={may('refunds.issue') && may('services.terminate')}
          /* Program §13: an operator's free traffic or time. */
          mayGrant={may('services.grant')}
        />
      ),
      crumbs: [nav('services'), { label: t('web.service_detail') }],
      title: t('web.service_detail'),
    };
  }

  // Round N: broadcast and mass operations.
  if (route.path === '/broadcasts') {
    return {
      element: (
        <BroadcastsPage
          route={route}
          denied={!may('broadcasts.view')}
          maySend={may('broadcasts.send')}
        />
      ),
      crumbs: [{ label: t('web.bc_page_title') }],
      title: t('web.bc_page_title'),
    };
  }
  if (route.path === '/broadcasts/new') {
    return {
      element: (
        <BroadcastNewPage
          maySend={may('broadcasts.send')}
          mayViewAppearance={may('settings.view')}
        />
      ),
      crumbs: [nav('broadcasts'), { label: t('web.bc_new') }],
      title: t('web.bc_new'),
    };
  }
  const broadcast = match('/broadcasts/:id', route.path);
  if (broadcast !== null) {
    return {
      element: (
        <BroadcastDetailPage
          key={broadcast['id'] ?? ''}
          id={broadcast['id'] ?? ''}
          denied={!may('broadcasts.view')}
          maySend={may('broadcasts.send')}
          mayViewAppearance={may('settings.view')}
        />
      ),
      crumbs: [nav('broadcasts'), { label: t('web.bc_detail') }],
      title: t('web.bc_detail'),
    };
  }
  if (route.path === '/bulk-operations') {
    return {
      element: (
        <BulkOperationsPage
          route={route}
          denied={!may('bulk_operations.view')}
          mayRun={
            may('users.wallet.mass') ||
            may('services.mass.grant') ||
            (may('services.mass.status') && may('services.edit'))
          }
        />
      ),
      crumbs: [{ label: t('web.bulk_page_title') }],
      title: t('web.bulk_page_title'),
    };
  }
  if (route.path === '/bulk-operations/new') {
    return {
      element: (
        <BulkOperationNewPage
          mayWallet={may('users.wallet.mass')}
          mayGrant={may('services.mass.grant')}
          mayStatus={may('services.mass.status') && may('services.edit')}
        />
      ),
      crumbs: [nav('bulk-operations'), { label: t('web.bulk_new') }],
      title: t('web.bulk_new'),
    };
  }
  const bulk = match('/bulk-operations/:id', route.path);
  if (bulk !== null) {
    return {
      element: (
        <BulkOperationDetailPage
          key={bulk['id'] ?? ''}
          id={bulk['id'] ?? ''}
          denied={!may('bulk_operations.view')}
          mayWallet={may('users.wallet.mass')}
          mayGrant={may('services.mass.grant')}
          mayStatus={may('services.mass.status') && may('services.edit')}
        />
      ),
      crumbs: [nav('bulk-operations'), { label: t('web.bulk_detail') }],
      title: t('web.bulk_detail'),
    };
  }

  // WP-A7: the ticket inbox and one conversation.
  if (route.path === '/tickets') {
    return {
      element: (
        <TicketsPage
          route={route}
          denied={!may('tickets.view')}
          mayAssign={may('tickets.assign')}
          mayEditCategories={may('tickets.categories.edit')}
        />
      ),
      crumbs: [{ label: t('web.tickets_title') }],
      title: t('web.tickets_title'),
    };
  }

  // PR-2: reseller requests — the list with its «سؤال‌ها» tab, and one request.
  if (route.path === '/reseller-requests') {
    return {
      element: (
        <ResellerRequestsPage
          route={route}
          denied={!may('resellers.view')}
          mayEdit={may('resellers.edit')}
        />
      ),
      crumbs: [{ label: t('web.rr_title') }],
      title: t('web.rr_title'),
    };
  }
  const resellerRequest = match('/reseller-requests/:id', route.path);
  if (resellerRequest !== null) {
    return {
      element: (
        <ResellerRequestDetailPage
          key={resellerRequest['id'] ?? ''}
          id={resellerRequest['id'] ?? ''}
          denied={!may('resellers.view')}
          mayEdit={may('resellers.edit')}
        />
      ),
      crumbs: [nav('reseller-requests'), { label: t('web.rr_detail') }],
      title: t('web.rr_detail'),
    };
  }

  if (route.path === '/tickets/rickpanel') {
    return {
      element: (
        <RickpanelInboxPage
          route={route}
          denied={!may('tickets.view')}
          mayConfigure={may('rickpanel_support.configure')}
        />
      ),
      crumbs: [nav('tickets'), { label: t('web.rick_title') }],
      title: t('web.rick_title'),
    };
  }
  const remoteTicket = match('/tickets/rickpanel/:id', route.path);
  if (remoteTicket !== null) {
    return {
      element: (
        <RickpanelTicketPage
          key={remoteTicket['id'] ?? ''}
          id={remoteTicket['id'] ?? ''}
          denied={!may('tickets.view')}
          mayReply={may('tickets.reply')}
          mayDraft={may('support_ai.assist')}
          mayClose={may('tickets.close')}
          mayLink={may('tickets.assign')}
          mayRecharge={may('services.emergency_recharge')}
          mayExplain={may('support_instructions.view')}
        />
      ),
      crumbs: [
        nav('tickets'),
        { label: t('web.rick_title'), href: '/tickets/rickpanel' },
        { label: t('web.ticket_detail') },
      ],
      title: t('web.ticket_detail'),
    };
  }
  const ticket = match('/tickets/:id', route.path);
  if (ticket !== null) {
    return {
      element: (
        // Keyed by the ticket id, for the reason the service detail gives.
        <TicketDetailPage
          key={ticket['id'] ?? ''}
          id={ticket['id'] ?? ''}
          denied={!may('tickets.view')}
          mayReply={may('tickets.reply')}
          mayAssist={may('support_ai.assist')}
          mayAssign={may('tickets.assign')}
          mayClose={may('tickets.close')}
          mayReviewSupportImage={mayReviewSupportImage && may('tickets.view')}
        />
      ),
      crumbs: [nav('tickets'), { label: t('web.ticket_detail') }],
      title: t('web.ticket_detail'),
    };
  }

  // TB2: Telegram Business conversations and one conversation (ADR-0033).
  if (route.path === '/business-chats') {
    return {
      element: (
        <BusinessChatsPage
          route={route}
          denied={!may('business_chats.view')}
          mayReply={may('business_chats.reply')}
        />
      ),
      crumbs: [{ label: t('web.bchats_title') }],
      title: t('web.bchats_title'),
    };
  }

  const businessChat = match('/business-chats/:id', route.path);
  if (businessChat !== null) {
    return {
      element: (
        // Keyed by the conversation id, for the reason the service detail gives.
        <BusinessChatDetailPage
          key={businessChat['id'] ?? ''}
          id={businessChat['id'] ?? ''}
          denied={!may('business_chats.view')}
          mayReply={may('business_chats.reply')}
          mayAssist={may('support_ai.assist')}
          mayPropose={may('support_knowledge.propose')}
          mayReviewSupportImage={mayReviewSupportImage && may('business_chats.view')}
        />
      ),
      crumbs: [nav('business-chats'), { label: t('web.bchat_detail') }],
      title: t('web.bchat_detail'),
    };
  }

  // TB4/TB5: the support AI's mode, chain, keys and usage (ADR-0034 §8).
  // TB8: the support knowledge base and the learning queue (ADR-0035).
  if (route.path === '/support-knowledge') {
    return {
      element: (
        <SupportKnowledgePage
          denied={!may('support_knowledge.view')}
          mayReview={may('support_knowledge.review')}
          mayRunModel={may('support_ai.configure')}
          route={route}
        />
      ),
      crumbs: [{ label: t('web.sk_title') }],
      title: t('web.sk_title'),
    };
  }
  if (route.path === '/knowledge-build') {
    return {
      element: (
        <KnowledgeBuildPage
          denied={!may('support_knowledge.view')}
          mayReview={may('support_knowledge.review')}
        />
      ),
      crumbs: [nav('support-knowledge'), { label: t('web.kb_title') }],
      title: t('web.kb_title'),
    };
  }
  if (route.path === '/support-learning') {
    return {
      element: (
        <LearningCandidatesPage
          denied={!may('support_knowledge.view')}
          mayReview={may('support_knowledge.review')}
        />
      ),
      crumbs: [nav('support-knowledge'), { label: t('web.sk_cand_title') }],
      title: t('web.sk_cand_title'),
    };
  }

  if (route.path === '/support-assistant') {
    const title = t('web.assistant_title');
    return {
      element: (
        <SupportAssistantPage
          denied={!may('support_ai.assist') || !may('incidents.view')}
          canManage={may('incidents.manage')}
          mayNotify={may('incidents.notify')}
          mayRules={may('support_instructions.manage')}
          mayViewRules={may('support_instructions.view')}
          mayConfigure={may('support_ai.configure')}
          maySettings={may('settings.edit')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/support-ai') {
    return {
      element: (
        <SupportAiPage
          denied={!may('support_ai.configure')}
          mayAutoReply={may('support_ai.auto_reply')}
          mayManagePrices={may('hosting.manage')}
          maySearchCustomers={may('users.view') && may('users.search')}
        />
      ),
      crumbs: [{ label: t('web.sai_title') }],
      title: t('web.sai_title'),
    };
  }

  // TB10: support analytics over a report range (`support_ai.configure`).
  if (route.path === '/support-analytics') {
    return {
      element: (
        <SupportAnalyticsPage
          route={route}
          denied={!may('support_ai.configure')}
          mayReadText={may('business_chats.view')}
        />
      ),
      crumbs: [{ label: t('web.sa_title') }],
      title: t('web.sa_title'),
    };
  }

  /*
   * UX Batch 01, item 7: «حساب‌های دریافت» is the card list of the card-to-card payment
   * method now, on that method's own view. The old path REPLACES itself with the new one,
   * so a bookmark lands there and Back does not bounce into the redirect.
   */
  if (route.path === '/payment-accounts') {
    return {
      element: <RedirectPage to={CARD_TO_CARD_PATH} />,
      crumbs: [
        nav('payment-gateways'),
        { label: t('web.payment_gateway_provider_manual_transfer') },
      ],
      title: t('web.payment_gateway_provider_manual_transfer'),
    };
  }

  /*
   * WP13. `settings.view` reads, `settings.edit` stops, starts and runs the live check,
   * and `settings.destructive` replaces the token — each passed separately, never
   * derived from `denied`, for the reason `CardAccountsSection` records.
   */
  if (route.path === '/bots') {
    return {
      element: (
        <BotsPage
          denied={!may('settings.view')}
          mayOperate={may('settings.edit')}
          mayReplaceToken={may('settings.destructive')}
        />
      ),
      crumbs: [{ label: t('web.nav_bots') }],
      title: t('web.nav_bots'),
    };
  }

  if (route.path === '/virtual-services/payment-settings') {
    const title = t('web.digital_payment_settings');
    return {
      element: (
        <DigitalPaymentSettingsPage
          denied={!may('digital.payment_settings.view')}
          mayEdit={may('digital.payment_settings.edit')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/virtual-services/payments') {
    const title = t('web.digital_payments');
    return {
      element: (
        <DigitalPaymentRecordsPage
          denied={!may('digital.payments.view')}
          mayViewReceipts={may('digital.receipts.view')}
          mayViewOrders={may('digital.orders.view')}
          mayReview={may('receipts.review')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/virtual-services/payment-receipts') {
    const title = t('web.digital_receipts');
    return {
      element: (
        <DigitalReceiptRecordsPage
          denied={!may('digital.receipts.view')}
          mayViewPayments={may('digital.payments.view')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }

  if (route.path === '/payment-gateways') {
    return {
      element: (
        <PaymentGatewaysTabbedPage
          route={route}
          denied={!may('payments.gateways.view')}
          mayEdit={may('payments.gateways.edit')}
          maySettingsView={may('settings.view')}
          maySettingsEdit={may('settings.view') && may('settings.edit')}
          mayViewCards={may('payments.accounts.view') || may('payments.accounts.edit')}
        />
      ),
      crumbs: [{ label: t('web.payment_gateways_title') }],
      title: t('web.payment_gateways_title'),
    };
  }

  /*
   * UX Batch 01, item 8: one payment method's own view. Each capability is passed on the
   * key the server charges for it — the route's view and edit, and (card-to-card only) the
   * cards' view and edit — never derived from one another.
   */
  const paymentMethod = match('/payment-gateways/:provider', route.path);
  if (paymentMethod !== null) {
    const slug = paymentMethod['provider'] ?? '';
    const provider = providerOfSlug(slug);
    const label =
      slug === WALLET_PAYMENT_METHOD_SLUG
        ? t('web.payment_method_wallet')
        : provider === null
          ? t('web.payment_method_unknown')
          : t(PROVIDER_LABELS[provider]);
    return {
      element: (
        // Keyed by the slug, so moving between two providers never carries one's open form
        // (and its unsaved values) onto the other.
        <PaymentMethodPage
          key={slug}
          route={route}
          slug={slug}
          mayViewGateways={may('payments.gateways.view')}
          mayEditGateways={may('payments.gateways.edit')}
          mayViewCards={may('payments.accounts.view')}
          mayEditCards={may('payments.accounts.edit')}
          maySettingsView={may('settings.view')}
          maySettingsEdit={may('settings.edit')}
        />
      ),
      crumbs: [nav('payment-gateways'), { label }],
      title: label,
    };
  }

  if (route.path === '/discounts') {
    return {
      element: (
        <DiscountsPage
          denied={!may('catalog.view')}
          mayFindCustomers={may('users.view')}
          /*
           * Two write keys, passed separately because the server charges them
           * separately: a discount on `catalog.discounts.edit`, a cashback rule on
           * `catalog.pricing.edit`. Folding them into one would draw a form the server
           * refuses for somebody holding the other.
           */
          mayEditDiscounts={may('catalog.discounts.edit')}
          mayEditCashback={may('catalog.pricing.edit')}
        />
      ),
      crumbs: [{ label: t('web.discounts_title') }],
      title: t('web.discounts_title'),
    };
  }

  // Round N, C1: campaigns — the list, a new draft, and one campaign.
  if (route.path === '/campaigns') {
    return {
      element: (
        <CampaignsPage
          route={route}
          denied={!may('campaigns.view')}
          mayManage={may('campaigns.manage')}
        />
      ),
      crumbs: [{ label: t('web.campaigns_title') }],
      title: t('web.campaigns_title'),
    };
  }
  if (route.path === '/campaigns/new') {
    return {
      element: (
        <CampaignNewPage
          denied={!may('campaigns.view')}
          mayManage={may('campaigns.manage')}
          may={campaignActionPermissions(may)}
        />
      ),
      crumbs: [nav('campaigns'), { label: t('web.campaign_new') }],
      title: t('web.campaign_new'),
    };
  }
  const campaign = match('/campaigns/:id', route.path);
  if (campaign !== null) {
    return {
      element: (
        <CampaignDetailPage
          key={campaign['id'] ?? ''}
          id={campaign['id'] ?? ''}
          denied={!may('campaigns.view')}
          mayManage={may('campaigns.manage')}
          may={campaignActionPermissions(may)}
        />
      ),
      crumbs: [nav('campaigns'), { label: t('web.campaigns_title') }],
      title: t('web.campaigns_title'),
    };
  }

  if (route.path === '/custom-service') {
    return {
      element: (
        <CustomServicePage
          denied={!may('catalog.view')}
          // The server charges `catalog.pricing.edit` for every rule and location write.
          mayEdit={may('catalog.pricing.edit')}
          /*
           * The pickers' own keys, passed separately because the server charges them
           * separately: the fleet on `panels.view`, the tiers on `resellers.view`.
           * Without one, that picker takes a typed id instead of asking for a list it
           * would be refused.
           */
          mayViewPanels={may('panels.view')}
          mayViewTiers={may('resellers.view')}
        />
      ),
      crumbs: [{ label: t('web.custom_service_title') }],
      title: t('web.custom_service_title'),
    };
  }

  if (route.path === '/lucky-wheel') {
    return {
      element: (
        <LuckyWheelPage
          denied={!may('settings.view')}
          mayEdit={may('settings.edit')}
          mayViewProducts={may('catalog.view')}
          mayViewAttention={may('services.view')}
          mayActAttention={may('services.grant')}
        />
      ),
      crumbs: [{ label: t('web.lucky_wheel_title') }],
      title: t('web.lucky_wheel_title'),
    };
  }

  if (route.path === '/referrals') {
    return {
      element: (
        <ReferralsPage
          route={route}
          denied={!may('referrals.view')}
          mayFindCustomers={may('users.view')}
          // The banner is tenant configuration: read under `settings.view`, written under
          // `settings.edit`, both charged by `TenantMediaService` on their own.
          mayViewBanner={may('settings.view')}
          mayEditBanner={may('settings.edit')}
          superAdmin={superAdmin}
          mayExportReports={mayExportReports(roleKeys, permissions)}
        />
      ),
      crumbs: [{ label: t('web.referrals_title') }],
      title: t('web.referrals_title'),
    };
  }

  if (route.path === '/virtual-services/suppliers') {
    const title = t('web.supplier_title');
    return {
      element: (
        <DigitalSuppliersPage
          mayEditCosts={may('settings.edit')}
          mayExport={may('reports.export')}
          mayManage={may('digital.fulfillment.manage')}
          denied={!superAdmin || !may('reports.view')}
          mayEdit={superAdmin && may('reports.view') && may('digital.catalog.edit')}
          mayReconcile={superAdmin && may('reports.view') && may('digital.reconcile')}
          mayViewCatalog={may('digital.catalog.view')}
          mayViewOrders={may('digital.orders.view')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/virtual-services/deliveries') {
    const title = t('web.digital_deliveries');
    return {
      element: (
        <DigitalDeliveriesPage
          denied={!may('digital.fulfillment.manage') && !may('digital.reconcile')}
          mayReconcile={may('digital.reconcile')}
          mayManage={may('digital.fulfillment.manage')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/virtual-services/refund-requests') {
    const title = t('web.digital_refund_requests');
    return {
      element: <DigitalRefundRequestsPage denied={!may('digital.refunds.manage')} />,
      crumbs: [{ label: title }],
      title,
    };
  }
  if (route.path === '/virtual-services/overview') {
    const title = t('web.digital_overview');
    return {
      element: (
        <DigitalOverviewPage
          links={digitalLinks()}
          mayViewInventory={may('digital.inventory.view')}
          mayViewOrders={may('digital.orders.view')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }

  if (route.path === '/virtual-services/orders') {
    const title = t('web.digital_orders_title');
    return {
      element: (
        <DigitalAdminOrdersPage
          denied={!may('digital.orders.view')}
          mayFilterCustomer={may('users.view')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }
  const digitalAdminOrder = match('/virtual-services/orders/:id', route.path);
  if (digitalAdminOrder !== null) {
    const title = t('web.order_detail');
    return {
      element: (
        <DigitalAdminOrderDetailPage
          denied={!may('digital.orders.view')}
          id={digitalAdminOrder['id'] ?? ''}
          mayRefund={may('digital.refunds.manage')}
          mayReconcile={may('digital.reconcile')}
          mayViewCosts={superAdmin && may('reports.view')}
          mayEditCosts={superAdmin && may('settings.edit')}
        />
      ),
      crumbs: [nav('digital-orders'), { label: title }],
      title,
    };
  }

  if (route.path === '/virtual-services/subscriptions') {
    const title = t('web.dsub_title');
    return {
      element: (
        <DigitalSubscriptionsPage
          route={route}
          denied={!may('digital.orders.view')}
          mayManage={may('digital.fulfillment.manage')}
          mayViewCatalog={may('digital.catalog.view')}
          mayViewCustomers={may('users.view')}
        />
      ),
      crumbs: [{ label: title }],
      title,
    };
  }

  if (route.path === '/virtual-services/inventory') {
    return {
      element: (
        <DigitalInventoryPage
          denied={!may('digital.inventory.view')}
          mayIngest={may('digital.inventory.ingest')}
        />
      ),
      crumbs: [{ label: t('web.digital_inventory_title') }],
      title: t('web.digital_inventory_title'),
    };
  }
  if (route.path === '/gift-cards') {
    return {
      element: (
        <GiftCardsPage
          denied={!may('gift_cards.view')}
          mayCreate={may('gift_cards.create')}
          mayAudience={may('users.view')}
          mayPurchases={may('orders.view') && may('digital.orders.view')}
          mayExport={may('gift_cards.export')}
          mayDisable={may('gift_cards.disable')}
        />
      ),
      crumbs: [{ label: t('web.gift_cards_title') }],
      title: t('web.gift_cards_title'),
    };
  }

  if (route.path === '/resellers') {
    return {
      element: (
        <ResellersPage
          route={route}
          denied={!may('resellers.view')}
          mayEdit={may('resellers.edit')}
          mayViewWallet={may('users.view')}
          mayViewOrders={may('orders.view')}
          mayViewAudit={may('audit.view')}
          mayViewCatalog={may('catalog.view')}
          mayViewPanels={may('panels.view')}
          maySearchCustomers={may('users.view') && may('users.search')}
          maySettingsView={may('settings.view')}
          maySettingsEdit={may('settings.edit')}
        />
      ),
      crumbs: [{ label: t('web.resellers_title') }],
      title: t('web.resellers_title'),
    };
  }

  if (route.path === '/reseller-tiers') {
    return {
      element: (
        <ResellerTiersPage
          denied={!may('resellers.view')}
          mayEdit={may('resellers.edit')}
          /*
           * The pickers' own keys, passed separately because the server charges them
           * separately: the catalogue lists on `catalog.view`, the fleet on
           * `panels.view`. Without one, that picker takes a typed id instead of asking
           * for a list it would be refused.
           */
          mayViewCatalog={may('catalog.view')}
          mayViewPanels={may('panels.view')}
          mayViewAudit={may('audit.view')}
        />
      ),
      crumbs: [nav('resellers'), { label: t('web.reseller_tiers_title') }],
      title: t('web.reseller_tiers_title'),
    };
  }

  if (route.path === '/reseller-plans') {
    return {
      element: (
        <ResellerPlansPage
          denied={!may('resellers.view')}
          mayEdit={may('resellers.edit')}
          mayViewOrders={may('orders.view')}
          mayViewCatalog={may('catalog.view')}
          mayViewPanels={may('panels.view')}
        />
      ),
      // The demo's trail names the menu entry («پلن‌ها و حداقل فروش»), not the long title.
      crumbs: [nav('resellers'), { label: t('web.nav_reseller_plans') }],
      title: t('web.reseller_plans_title'),
    };
  }

  if (route.path === '/payments') {
    return {
      element: (
        <PaymentsPage
          route={route}
          denied={!may('payments.view')}
          mayViewReceipts={may('receipts.view')}
          mayReviewReceipts={may('receipts.review')}
          mayViewRefunds={may('refunds.view')}
          mayIssueRefunds={may('refunds.issue')}
          // The queue rows' "ask again" (program §10); the server charges it itself.
          mayReconcile={may('payments.reconcile')}
        />
      ),
      // The demo's trail names the menu entry («پرداخت‌ها و کیف پول»); the title stays the page's.
      crumbs: [{ label: t('web.nav_payments') }],
      title: t('web.payment_ops_title'),
    };
  }

  if (route.path === '/compensations') {
    return {
      element: <CompensationsPage route={route} denied={!may('payments.view')} />,
      crumbs: [nav('payments'), { label: t('web.compensations_title') }],
      title: t('web.compensations_title'),
    };
  }

  const payment = match('/payments/:id', route.path);
  if (payment !== null) {
    return {
      element: (
        <PaymentDetailPage
          key={payment['id'] ?? ''}
          focusCard={route.query.get('focus')}
          id={payment['id'] ?? ''}
          /*
           * R12 F3 item 8: card-to-card review is in BOTH places now (owner decision, reversing
           * Payment File 02 §10). The decision controls are drawn for `receipts.review`; the
           * server charges it again, and the credit needs `users.wallet.credit` as well.
           */
          mayViewReceipts={may('receipts.view')}
          /*
           * Two refund permissions, not one.
           *
           * `refunds.view` reads the history — financial evidence about a customer —
           * and `refunds.issue` is the CRITICAL half that moves money. The service
           * charges both itself; this only decides whether the card is drawn and
           * whether its forms are, and the denied half names the permission rather
           * than drawing a disabled button.
           */
          mayViewRefunds={may('refunds.view')}
          // TonPays Telegram §9.6.4: resolving an UNKNOWN gateway payment from recorded evidence.
          mayReconcile={may('payments.reconcile')}
          // R12 F3 item 8: card-to-card review in the Web Admin as well as Telegram.
          mayReviewReceipts={may('receipts.review')}
          mayCreditWallet={may('users.wallet.credit')}
          mayIssueRefunds={may('refunds.issue')}
          mayViewWallet={may('users.view')}
          /*
           * `orders.view`, for the ORDER's state after a full refund (WP10 P3). The card
           * reads the order rather than inferring it from the refund rows, and without
           * this it says nothing about an order the operator may not open.
           */
          mayViewOrders={may('orders.view')}
          // The history's audit rows (Payment Operations Center): a new question when it changes.
          mayViewAudit={may('audit.view')}
          denied={!may('payments.view')}
        />
      ),
      crumbs: [nav('payments'), { label: t('web.payment_detail') }],
      title: t('web.payment_detail'),
    };
  }

  const order = match('/orders/:id', route.path);
  if (order !== null) {
    return {
      element: (
        <OrderDetailPage
          key={order['id'] ?? ''}
          id={order['id'] ?? ''}
          denied={!may('orders.view')}
          /*
           * Payments are their OWN permission, decided here rather than assumed.
           *
           * An operator may hold `orders.view` and not `payments.view`, and the
           * embedded payments card used to issue its request regardless — so opening
           * any order they could legitimately read logged a 403 they could do nothing
           * about. `PaymentService.list` was right to refuse it; the surface was wrong
           * to ask.
           */
          mayViewPayments={may('payments.view')}
          /* Same rule, same reason: `services.view` is its own grant. */
          mayViewServices={may('services.view')}
          mayViewCosts={superAdmin}
          mayEditCosts={superAdmin && may('settings.edit')}
        />
      ),
      crumbs: [nav('orders'), { label: t('web.order_detail') }],
      title: t('web.order_detail'),
    };
  }

  if (route.path === '/panels') {
    return {
      element: (
        <PanelsPage route={route} mayEdit={may('panels.edit')} denied={!may('panels.view')} />
      ),
      crumbs: [{ label: t('web.nav_panels') }],
      title: t('web.nav_panels'),
    };
  }

  if (route.path === '/panel-health') {
    return {
      element: (
        <PanelHealthPage
          denied={!may('panels.view')}
          // The connection test is charged `panels.edit` by the server.
          mayProbe={may('panels.edit')}
          mayDrain={may('panels.drain')}
          mayViewServices={may('services.view')}
        />
      ),
      crumbs: [{ label: t('web.nav_panel_health') }],
      title: t('web.nav_panel_health'),
    };
  }

  if (route.path === '/panels/new') {
    return {
      element: (
        <NewPanelPage
          denied={!may('panels.edit')}
          // Where they may go afterwards, which is not the same permission as
          // the one that let them fill the form in.
          mayView={may('panels.view')}
          // Initial credentials are a credential write, guarded by the same
          // CRITICAL permission as a rotation. Without this the create form
          // was the way round the boundary the detail page enforces.
          mayRotate={may('panels.credentials.rotate')}
        />
      ),
      crumbs: [nav('panels'), { label: t('web.panel_new') }],
      title: t('web.panel_new'),
    };
  }

  const panel = match('/panels/:id', route.path);
  if (panel !== null) {
    return {
      element: (
        // KEYED BY THE PANEL ID, and that is load-bearing rather than tidy.
        //
        // React reconciles by position and type, so navigating between two
        // panel-detail URLs kept ONE `PanelDetailPage` instance mounted. The
        // query key changes and the heading follows the new panel, but every
        // `useState` initialiser in the subtree ran once, against the old one:
        // `OverviewTab`'s `name`, `baseUrl` and `basis`, the credential draft
        // fields, and the selected tab. Pressing Save then wrote panel B's name
        // onto panel A — a cross-entity write, from a screen that looked
        // entirely normal.
        //
        // It needed both panels cached to be reachable: a pending query renders
        // a skeleton, which unmounts the subtree and hides it. Browser history
        // between two visited panels is exactly that state.
        //
        // The key is the structural fix. Resetting the two fields by hand would
        // leave the credential drafts and the tab, and would have to be
        // remembered by every future piece of per-panel state.
        <PanelDetailPage
          key={panel['id'] ?? ''}
          id={panel['id'] ?? ''}
          mayEdit={may('panels.edit')}
          mayRotate={may('panels.credentials.rotate')}
          // WP-A8: the Super Admin's read-only technical view.
          mayViewTechnical={may('panels.technical.view')}
          denied={!may('panels.view')}
        />
      ),
      crumbs: [nav('panels'), { label: t('web.panel_detail') }],
      title: t('web.panel_detail'),
    };
  }

  if (route.path === '/providers') {
    return {
      element: <ProvidersPage />,
      crumbs: [{ label: t('web.nav_providers') }],
      title: t('web.nav_providers'),
    };
  }

  if (route.path === '/settings') {
    return {
      element: (
        <SettingsPage
          mayViewGateways={may('payments.gateways.view')}
          mayEditOwnerSettings={may('settings.destructive')}
          mayEdit={may('settings.edit')}
          denied={!may('settings.view')}
        />
      ),
      crumbs: [{ label: t('web.nav_settings') }],
      title: t('web.nav_settings'),
    };
  }

  if (route.path === '/support') {
    return {
      element: <SupportPage mayEdit={may('settings.edit')} denied={!may('settings.view')} />,
      crumbs: [{ label: t('web.nav_support') }],
      title: t('web.nav_support'),
    };
  }

  if (route.path === '/terms') {
    return {
      element: (
        <TermsPage
          denied={!may('terms.view')}
          mayEdit={may('terms.edit')}
          mayPublish={may('terms.publish')}
          mayToggle={may('settings.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_terms') }],
      title: t('web.nav_terms'),
    };
  }

  if (route.path === '/client-apps') {
    return {
      element: (
        <ClientAppsPage mayEdit={may('client_apps.edit')} denied={!may('client_apps.view')} />
      ),
      crumbs: [{ label: t('web.nav_client_apps') }],
      title: t('web.nav_client_apps'),
    };
  }

  if (route.path === '/features') {
    return {
      element: <FeaturesPage mayEdit={may('settings.edit')} denied={!may('settings.view')} />,
      crumbs: [{ label: t('web.nav_features') }],
      title: t('web.nav_features'),
    };
  }

  if (route.path === '/reminders') {
    return {
      element: (
        <RemindersPage
          mayEdit={may('settings.edit')}
          denied={!may('settings.view')}
          mayViewTemplates={may('templates.view')}
          mayEditTemplates={may('templates.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_reminders') }],
      title: t('web.nav_reminders'),
    };
  }

  if (route.path === '/welcome-message') {
    return {
      element: (
        <WelcomeMessagePage
          denied={!may('settings.view')}
          mayEdit={may('settings.edit')}
          mayViewTemplates={may('templates.view')}
          mayEditTemplates={may('templates.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_welcome') }],
      title: t('web.nav_welcome'),
    };
  }
  if (route.path === '/bot-buttons') {
    return {
      element: (
        <BotButtonsPage
          key={route.query.get('published') ?? ''}
          showPublished={route.query.get('published') === '1'}
          mayEdit={may('settings.edit')}
          denied={!may('settings.view')}
          mayViewTemplates={may('templates.view')}
          mayEditTemplates={may('templates.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_bot_buttons') }],
      title: t('web.nav_bot_buttons'),
    };
  }

  if (route.path === '/content') {
    return {
      element: (
        <ContentPage
          key={route.query.get('template') ?? ''}
          initialTemplate={route.query.get('template')}
          mayEdit={may('templates.edit')}
          denied={!may('templates.view')}
          mayViewAppearance={may('settings.view')}
        />
      ),
      crumbs: [{ label: t('web.nav_templates') }],
      title: t('web.nav_templates'),
    };
  }

  if (route.path === '/audit-log') {
    // «گزارش ممیزی» is the «تاریخچهٔ تغییرات» tab of «سامانه»: old links land there with their filters.
    const query = new URLSearchParams(route.query);
    query.set('section', 'audit');
    return {
      element: <RedirectPage to={`/system?${query.toString()}`} />,
      crumbs: [{ label: t('web.nav_system') }],
      title: t('web.nav_system'),
    };
  }

  /*
   * «هشدارهای مدیریتی» is the alerts chips of «اعلان‌ها و هشدارها»: the old path REPLACES
   * itself with the unified page on its «هشدارهای باز» chip, so a bookmark lands there and
   * Back does not bounce into the redirect. The permission (`opslog.view`) is the chips'.
   */
  if (route.path === '/alerts') {
    return {
      element: <RedirectPage to="/notification-center?filter=open" />,
      crumbs: [{ label: t('web.nav_inbox') }],
      title: t('web.nc_title'),
    };
  }

  // Phase E3: incidents and maintenance. View, manage and notify are three keys.
  if (route.path === '/incidents') {
    return {
      element: (
        <IncidentsPage
          denied={!may('incidents.view')}
          mayManage={may('incidents.manage')}
          mayNotify={may('incidents.notify')}
          mayViewPanels={may('panels.view')}
        />
      ),
      crumbs: [{ label: t('web.nav_incidents') }],
      title: t('web.nav_incidents'),
    };
  }
  const incident = match('/incidents/:id', route.path);
  if (incident !== null) {
    return {
      element: (
        // Keyed by id, for the reason the other detail pages give.
        <IncidentDetailPage
          key={incident['id'] ?? ''}
          id={incident['id'] ?? ''}
          denied={!may('incidents.view')}
          mayManage={may('incidents.manage')}
          mayNotify={may('incidents.notify')}
          mayViewPanels={may('panels.view')}
        />
      ),
      crumbs: [{ label: t('web.nav_incidents'), href: '/incidents' }],
      title: t('web.nav_incidents'),
    };
  }

  if (route.path === '/notification-center') {
    return {
      // Every administrator has an inbox; the server shows only the categories they may see.
      element: <NotificationCenterPage permissions={permissions} />,
      crumbs: [{ label: t('web.nav_inbox') }],
      title: t('web.nc_title'),
    };
  }

  // The delivery log is the tab «گزارش ارسال‌ها» of «گروه لاگ»; the old path replaces itself.
  if (route.path === '/notifications') {
    return {
      element: <RedirectPage to="/ops-group?tab=log" />,
      crumbs: [{ label: t('web.nav_ops_group') }],
      title: t('web.opsgroup_title'),
    };
  }

  if (route.path === '/appearance') {
    return {
      element: (
        <AppearancePage
          key={`${route.query.get('slot') ?? ''}|${route.query.get('target') ?? ''}`}
          initialSlot={route.query.get('slot')}
          initialTarget={route.query.get('target')}
          mayViewBroadcasts={may('broadcasts.view')}
          denied={!may('settings.view')}
          mayEdit={may('settings.edit')}
          mayViewCategories={may('catalog.view')}
          mayViewTemplates={may('templates.view')}
          mayEditTemplates={may('templates.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_appearance') }],
      title: t('web.appearance_title'),
    };
  }

  if (route.path === '/miniapp-appearance') {
    return {
      element: (
        <MiniAppAppearancePage
          vpnArt={may('catalog.edit') && may('catalog.view')}
          digitalArt={may('digital.catalog.edit') && may('digital.catalog.view')}
          denied={!may('settings.view')}
          mayEdit={may('settings.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_miniapp_appearance') }],
      title: t('web.miniapp_appearance_title'),
    };
  }

  if (route.path === '/ops-group') {
    return {
      element: (
        <OpsGroupPage
          route={route}
          denied={!may('settings.view')}
          mayManage={may('settings.edit')}
          // The delivery log tab keeps what `/notifications` had: read with `opslog.view`, test
          // sends with `settings.edit` (which the server authorizes on its own).
          {...(may('opslog.view') || may('settings.edit')
            ? { log: { denied: !may('opslog.view'), mayTest: may('settings.edit') } }
            : {})}
        />
      ),
      crumbs: [{ label: t('web.nav_ops_group') }],
      title: t('web.opsgroup_title'),
    };
  }

  if (route.path === '/recovery') {
    return {
      // Phase 6B PR-2: a hosted bot's own Web Admin sees «managed by the host» instead.
      element: <BackupRoutePage route={route} permissions={permissions} />,
      crumbs: [{ label: t('web.nav_recovery') }],
      title: t('web.nav_recovery'),
    };
  }

  // Phase D2: the signed-in administrator's own account. Every administrator may open
  // it — it acts only on themselves — so no permission gates the route; the server
  // checks every call.
  if (route.path === '/account') {
    return {
      element: <AccountPage />,
      crumbs: [{ label: t('web.account_title') }],
      title: t('web.account_title'),
    };
  }

  // R11: how this console is drawn for this administrator on this device. No permission: the
  // page reads and writes nothing on the server.
  if (route.path === '/admin-themes') {
    return {
      element: <AdminThemesPage />,
      crumbs: [{ label: t('web.nav_admin_themes') }],
      title: t('web.nav_admin_themes'),
    };
  }

  // Phase 6A (D1): the creator panel. `hosting.manage` decides what is drawn; the server
  // re-checks the owner and the second-factor section session on every call.
  if (route.path === '/hosting') {
    return {
      element: <HostingPage denied={!may('hosting.manage')} />,
      crumbs: [{ label: t('web.nav_hosting') }],
      title: t('web.nav_hosting'),
    };
  }

  // Phase 6B PR-3: a hosted bot's own data export. The server charges `data.export` on every call.
  if (route.path === '/data-export') {
    return {
      element: <DataExportPage denied={!may('data.export')} />,
      crumbs: [{ label: t('web.nav_data_export') }],
      title: t('web.nav_data_export'),
    };
  }

  if (route.path === '/system') {
    return {
      element: <SystemPage route={route} permissions={permissions} />,
      crumbs: [{ label: t('web.nav_system') }],
      title: t('web.nav_system'),
    };
  }

  if (route.path === '/reports') {
    return {
      element: (
        <ReportsPage
          route={route}
          denied={!superAdmin}
          mayExport={mayExportReports(roleKeys, permissions)}
          mayEditCosts={superAdmin && may('settings.edit')}
        />
      ),
      crumbs: [{ label: t('web.nav_reports') }],
      title: t('web.nav_reports'),
    };
  }

  const planned = PLANNED_SURFACES.find((surface) => surface.path === route.path);
  if (planned !== undefined) {
    return {
      element: <PlannedPage surface={planned.key as PlannedKey} />,
      crumbs: [{ label: t(planned.label) }],
      title: t(planned.label),
    };
  }

  return {
    element: <NotFound />,
    crumbs: [{ label: t('web.not_found_title') }],
    title: t('web.not_found_title'),
  };
}

function NotFound() {
  const onLink = useLinkHandler();
  return (
    <div className="not-found">
      <Empty
        icon="alert"
        title={t('web.not_found_title')}
        hint={t('web.not_found_hint')}
        action={
          <a className="btn" href="/" onClick={onLink}>
            <Icon name="dashboard" />
            {t('web.nav_overview')}
          </a>
        }
      />
    </div>
  );
}

/**
 * The pages whose first screen the sidebar asks for while the operator points at the
 * link (`nav-prefetch.ts`). Each permission is the one `resolve` gates that page's own
 * query on, so a prefetch can never be a request the page itself would not send.
 *
 * Non-financial reference data only, by rule: no page here shows money, a payment, an
 * order or a panel's health. Adding one is a decision about freshness, not a tuning.
 */
export const NAV_PREFETCH: Readonly<Record<string, NavPrefetch>> = {
  '/users': { permission: 'users.view', queries: customersFirstScreen },
  '/settings': { permission: 'settings.view', queries: () => [settingsQuery()] },
};

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export function SignedIn({
  admin,
  permissions: sessionPermissions,
  impersonation = null,
  onLeave,
}: {
  admin: { id: string; username: string; displayName: string; roleKeys: string[] };
  permissions: string[];
  /** Phase 6B enter: the installation owner, entered into this hosted bot. */
  impersonation?: { ownerUsername: string } | null;
  /** The operator signed out here, as opposed to the session ending by itself. */
  onLeave: () => void;
}) {
  /*
   * The session carries strings; everything below decides on `PermissionKey`, so a key a
   * page names is checked against the catalogue at compile time. A key the catalogue does
   * not name — only possible across a version skew, since the server resolves through the
   * same catalogue — grants this console nothing, exactly as it grants the server nothing.
   */
  const permissions = useMemo(
    () => sessionPermissions.filter(isPermissionKey),
    [sessionPermissions],
  );
  const route = useRoute();
  const client = useQueryClient();
  const look = useAppearance();
  const monitoring = permissions.includes('opslog.view');
  useLayoutEffect(() => (monitoring ? observePanel(client) : undefined), [client, monitoring]);
  useLayoutEffect(
    () => (monitoring ? observeVisit(client, route.path) : undefined),
    [client, monitoring, route.path],
  );
  // The administrator's own look, before the first paint of the console; the device's last one
  // when the session ends, so the sign-in screen opens in it.
  const lookOwner = `${window.location.host}:${admin.id}`;
  useLayoutEffect(() => {
    openAppearance(lookOwner);
    return () => openDeviceAppearance();
  }, [lookOwner]);
  const setChoice = (mode: ThemeChoice) => {
    dismissUndo();
    changeAppearance({ mode });
  };

  // Collapsed below 980px, where a 248px sidebar is a third of the viewport.
  /**
   * The width decides, until the operator does — and then the operator does.
   *
   * The comment here used to say the state was "owned by the operator", while
   * the listener below overwrote their choice on every crossing of the
   * breakpoint: expand the sidebar at 900px, drag the window to 1000px and
   * back, and it re-collapsed. The comment was true only of resizes that never
   * crossed 980px, which is the least interesting case.
   *
   * `touched` is what makes it true. Before the operator has expressed a
   * preference the viewport is the best guess available; afterwards it is not
   * a guess any more, and nothing overrides it for the life of the session.
   */
  const [collapsed, setCollapsed] = useState(() =>
    window.innerWidth < 980 ? true : (readSidebarPreference() ?? false),
  );
  /*
   * A preference remembered from an earlier visit is an operator's decision
   * too, so it counts as touched: the viewport does not override it.
   */
  const touched = useRef(readSidebarPreference() !== null);
  const choose = (next: boolean) => {
    touched.current = true;
    setCollapsed(next);
    // Remembered per browser — but only as a desk-width choice. Below the
    // breakpoint the expanded sidebar is a drawer over the page, and opening
    // one is not a layout preference worth carrying into the next visit.
    if (window.innerWidth >= 980) writeSidebarPreference(next);
  };
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 980px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 980px)');
    const onChange = (event: MediaQueryListEvent) => {
      setNarrow(event.matches);
      if (!touched.current) setCollapsed(event.matches);
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  /*
   * A new page opens at its own top. The shell has ONE scroller (`main#main`) shared by every
   * page, so without this a page opened after scrolling another one opened mid-page — the
   * dashboard's header controls read as missing in v0.7.2 for exactly that reason. Keyed on
   * the PATHNAME only: a tab, a filter or a search is a query change on the same page and
   * must never move it (the owner's no-scroll-jump rule), and nothing in a page's own state
   * reaches this. A layout effect, so the new page is never painted at the old offset.
   */
  useLayoutEffect(() => {
    const scroller = document.getElementById('main');
    if (scroller !== null) scroller.scrollTop = 0;
  }, [route.path]);

  // On a narrow screen the open sidebar is a drawer: following a link closes it.
  useEffect(() => {
    if (window.matchMedia('(max-width: 980px)').matches) setCollapsed(true);
  }, [route.path]);

  // Leaving a page ends the offer to undo a change made on it.
  useEffect(() => dismissUndo, [route.path]);

  const [searching, setSearching] = useState(false);
  useCommandShortcut(() => setSearching(true));
  const counters = useNavCounters();

  // Sidebar and badge changes must not recreate a table or its trail.
  const entered = impersonation !== null;
  const resolved = useMemo(
    () => resolve(route, permissions, admin.roleKeys, entered),
    [route, permissions, admin.roleKeys, entered],
  );
  const trail = useMemo(
    () => pageTrail(route.path, resolved.crumbs, NAV, look.menu),
    [route.path, resolved.crumbs, look.menu],
  );
  useDocumentTitle(`${resolved.title} — ${t('web.title')}`);

  const leave = useMutation({
    // Same reasoning as sign-in: no idempotency key, and a session action.
    retry: false,
    mutationFn: signOut,
    onSuccess: async () => {
      onLeave();
      announceSignOut();
      // Forced past the leave guard: the session is already gone, and a draft
      // cannot be saved by staying.
      navigate('/', { force: true });
      // SET it, do not merely invalidate. The server has destroyed the session;
      // that is known, and it is not a fact the client should have to re-derive
      // from a lookup that may fail. React Query retains the previous `data`
      // across a failed refetch, so an invalidate alone left the signed-in
      // console drawn when the follow-up request did not come back — and on a
      // final failure it stayed drawn for good. Writing the resolved answer
      // makes signing out immediate and independent of the network.
      // SET, and nothing else. An `invalidateQueries` beside it re-asks a
      // question already answered, and the answer it gets back can be worse
      // than the one we have: a failed lookup after a successful sign-out
      // rendered "session unavailable" — telling an operator who had just
      // signed out that something was wrong — and on a final failure it said so
      // for ever. `signOut` succeeding IS the resolved state.
      // CANCEL first. `setQueryData` dispatches a success and never touches the
      // retryer, so a `GET /auth/session` already in flight — sent with a
      // still-valid cookie, and made routine by `refetchOnWindowFocus` — lands
      // afterwards and overwrites the `null` with the session it fetched. The
      // console came back for a full minute after a successful sign-out, on the
      // shared machine this whole path exists for.
      // CANCEL EVERYTHING, not only the session. A `/customers` or `/panels`
      // request already in flight was sent with a still-valid cookie, so it
      // resolves after the removal below and writes the previous operator's rows
      // back into an empty cache — the same race as the session query, with
      // customer names in it.
      await client.cancelQueries();
      // And drop every cached answer. Signing out is the point at which this
      // browser must stop holding one tenant's data: the next person to sign in
      // re-renders this same app instance, and `['customers', …]` carries no
      // tenant, so the stale page would be theirs to read. The session key is
      // spared so the resolved `null` below is the one value left standing.
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
      forgetRememberedQueries();
      client.setQueryData(['session'], null);
    },
  });

  const visible = useMemo(
    () => NAV.filter((entry) => navPermitted(entry, permissions, admin.roleKeys)),
    [permissions, admin.roleKeys],
  );

  return (
    <Workspace path={route.path} entries={visible} scope={`${window.location.host}:${admin.id}`}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <a
          className="skip"
          href="#main"
          onClick={(e) => {
            e.preventDefault();
            const m = document.getElementById('main');
            if (m) {
              m.tabIndex = -1;
              m.focus();
            }
          }}
        >
          {t('web.skip_to_content')}
        </a>

        <Sidebar
          entries={visible}
          currentPath={route.path}
          collapsed={collapsed}
          onToggle={() => choose(!collapsed)}
          counters={counters}
          theme={look.mode}
          onTheme={setChoice}
          drawer={narrow && !collapsed}
          onDismiss={() => setCollapsed(true)}
          menu={look.menu}
          onIntent={(path) => {
            if (
              path === route.path ||
              !allowPrefetch() ||
              !visible.some((entry) => entry.path === path)
            )
              return;
            intentPages.get(path)?.();
            prefetchNav(client, NAV_PREFETCH, path, permissions);
          }}
        />
        {/* The scrim behind the sidebar drawer on a narrow screen; CSS shows it only there. */}
        <div className="sidebar-scrim" aria-hidden="true" onClick={() => setCollapsed(true)} />

        <div className="main">
          <Topbar
            collapsed={collapsed}
            // At a desk ≡ folds the sidebar to its rail (a remembered preference); below the
            // breakpoint it opens the drawer, and the drawer's own scrim and links close it.
            onMenu={() => (narrow ? setCollapsed(!collapsed) : choose(!collapsed))}
            onSearch={() => setSearching(true)}
            admin={admin}
            onSignOut={() => leave.mutate()}
            theme={look.mode}
            onTheme={setChoice}
            bell={<NotificationBell />}
            appearance={<AppearanceQuick path={route.path} />}
          />
          {/* R11: a row of its own above the scrolling page, so it covers no control. */}
          <UndoNotice place={route.path === THEMES_PATH ? 'dock' : 'inline'} />

          <main className="content" id="main">
            <div className="content-inner">
              {/* Phase 6B enter (an entered session): always said, on every page, with the way out beside it.
                The exit button is the ordinary sign-out: it ends this entered session only. */}
              {impersonation !== null && (
                <Banner
                  tone="warn"
                  role="status"
                  title={t('web.impersonation_banner')}
                  action={
                    <button
                      type="button"
                      className="btn sm"
                      disabled={leave.isPending}
                      onClick={() => leave.mutate()}
                    >
                      {t('web.impersonation_exit')}
                    </button>
                  }
                >
                  <p className="small">
                    {t('web.impersonation_owner')} <Ltr>{impersonation.ownerUsername}</Ltr>
                  </p>
                  <p className="small">{t('web.impersonation_note')}</p>
                </Banner>
              )}
              {/* Phase E3: every administrator sees an ACTIVE incident that asked to be seen. */}
              <IncidentBanner mayView={permissions.includes('incidents.view')} />
              {/* NEXA-FIX-RESTORE-SECRETS: secrets a restore cleared and nobody re-entered yet. */}
              <SecretReentryStrip mayView={permissions.includes('backup.view')} />
              {/* X1: the page header's breadcrumb, derived from the navigation, for every page. */}
              <PageTrailContext.Provider value={trail}>
                {resolved.element}
              </PageTrailContext.Provider>
            </div>
          </main>
        </div>

        {/* The phone's bottom navigation; CSS shows it only at phone widths. */}
        <BottomNav
          entries={visible}
          currentPath={route.path}
          counters={counters}
          collapsed={collapsed}
          onOpenMenu={() => setCollapsed(false)}
        />

        {searching && <CommandSearch entries={visible} onClose={() => setSearching(false)} />}
        <LeaveGuardHost />
      </div>
    </Workspace>
  );
}

const SIDEBAR_KEY = 'nexa.sidebar';

/** Storage can THROW, not only come back empty — see `theme.ts`. */
function readSidebarPreference(): boolean | null {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_KEY);
    return raw === 'collapsed' ? true : raw === 'expanded' ? false : null;
  } catch {
    return null;
  }
}

function writeSidebarPreference(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    // A remembered layout is a convenience; a browser that refuses to store it
    // still gets a working sidebar for this visit.
  }
}
