import { beginRead } from '../performance';
import {
  ASSISTANT_ROUTES,
  RICKPANEL_SUPPORT_ROUTES,
  SUPPORT_OPS_ROUTES,
  affectedListSchema,
  aliasListSchema,
  emergencyGrantResultSchema,
  followupViewSchema,
  instructionListSchema,
  opsOverviewSchema,
  opsReplySchema,
  opsReportSchema,
  opsRequestResultSchema,
  opsSimulationResultSchema,
  opsWhySchema,
  rickpanelSupportConfigListSchema,
  rickpanelTicketDetailSchema,
  rickpanelTicketListSchema,
  type OpsSimulation,
  type OpsTurn,
  type RickpanelSupportConfig,
  type SupportTarget,
  type SupportThreadChannel,
  simulationResultsSchema,
  type AssistantSimulation,
  SERVICE_LIFECYCLE_ROUTES,
  serviceLifecyclePageSchema,
  retryServiceWarningResultSchema,
  type ServiceLifecycleQuery,
  type RetryServiceWarning,
  broadcastEmojiUsageResponseSchema,
  appearanceDeliveryResponseSchema,
  type AppearanceDeliveryPreview,
  APPEARANCE_REVIEW_SESSION_HEADER,
  resellerAddonPriceRowsSchema,
  resellerAddonPriceResultSchema,
} from '@nexa/contracts';
import {
  MINIAPP_APPEARANCE_ROUTES,
  CATALOG_ART_ROUTE,
  catalogArtSchema,
  catalogArtResultSchema,
  type SaveCatalogArt,
  type ArtShop,
  miniAppAppearanceSchema,
  saveMiniAppAppearanceResponseSchema,
  type MiniAppAppearance,
  type SaveMiniAppAppearance,
  type SaveMiniAppAppearanceResponse,
} from '@nexa/contracts';
import { withStepUp } from '../step-up';
import {
  HOSTED_BACKUP_ROUTES,
  type HostedBackupResponse,
  type HostedOwnBackupResponse,
  type TenantRestoreUploadResponse,
  type TenantRestoreView,
  type TenantRestoresResponse,
} from '@nexa/contracts';
import {
  SERVICE_AUTO_DELETE_PREVIEW_ROUTE,
  serviceAutoDeletePreviewResponseSchema,
  type ServiceAutoDeletePreviewResponse,
} from '@nexa/contracts';
import {
  // Phase E3: incidents and maintenance windows.
  INCIDENT_ROUTES,
  incidentBannerResponseSchema,
  incidentDetailResponseSchema,
  incidentListResponseSchema,
  incidentNoticePreviewResponseSchema,
  incidentNoticeResponseSchema,
  incidentResponseSchema,
  type CreateIncidentRequest,
  type IncidentActionRequest,
  type IncidentBannerResponse,
  type IncidentDetailResponse,
  type IncidentListResponse,
  type IncidentNoticePreviewResponse,
  type IncidentNoticeRequest,
  type IncidentNoticeResponse,
  type IncidentResponse,
  type PanelQrKind,
  type SingboxNameMode,
  type UpdateIncidentRequest,
} from '@nexa/contracts';
import {
  RESELLER_SELLING_ADMIN_ROUTES,
  RESELLER_WEB_ADMIN_ROUTES,
  resellerAdminTrialsSchema,
  resellerTierTargetResponseSchema,
  resellerTotpResetResponseSchema,
  resellerWebForceLogoutResponseSchema,
  resellerWebPanelSummarySchema,
  type ResellerAdminTrials,
  type ResellerTierTarget,
  type ResellerWebPanelSummary,
} from '@nexa/contracts';
import {
  RESELLER_REQUEST_ROUTES,
  resellerRequestDetailResponseSchema,
  resellerRequestListResponseSchema,
  resellerRequestQuestionsResponseSchema,
  type ResellerRequestDetailResponse,
  type ResellerRequestListFilter,
  type ResellerRequestListResponse,
  type ResellerRequestQuestionsResponse,
  type ResellerRequestQuestionsSaveRequest,
} from '@nexa/contracts';
import {
  // Phase 6A (D1): the installation owner's creator panel.
  HOSTING_ROUTES,
  RESELLER_BOT_ADMIN_ROUTES,
  DATA_EXPORT_ROUTES,
  type DataExportHostRequest,
  type DataExportRequestResponse,
  type DataExportsResponse,
  // Phase 6A PR-4: the activation of a hosted bot.
  HOSTED_ACTIVATION_ROUTES,
  HOSTING_ACTIVATION_ROUTES,
  type HostedActivationLinkResponse,
  type HostedActivationRedeemRequest,
  type HostedActivationRedeemResponse,
  type HostedBotEnterResponse,
  type HostedActivationResponse,
  type HostedActivationRunnableStep,
  type HostedActivationView,
  type CapacitySetLimitRequest,
  type CapacitySetLimitResponse,
  type HostedBotCreateRequest,
  type HostedBotPurgePreviewResponse,
  type HostedBotPurgeResponse,
  type HostedBotResponse,
  type HostedBotsResponse,
  type HostingActivateResponse,
  type HostingEnrolResponse,
  type HostingProof,
  type ResellerBotRequestAdminResponse,
  type ResellerBotRequestsAdminResponse,
  type HostingRecoveryCodesResponse,
  type HostingServerResponse,
  type HostingSessionResponse,
  type HostingStatusResponse,
} from '@nexa/contracts';
import {
  // Program §8: operator-only customer notes and tags.
  CUSTOMER_CRM_ROUTES,
  customerNoteCreateResponseSchema,
  customerNoteListResponseSchema,
  customerTagAssignmentResponseSchema,
  customerTagListResponseSchema,
  customerTagWriteResponseSchema,
  customerTagsResponseSchema,
  type CustomerNoteCreateRequest,
  type CustomerNoteCreateResponse,
  type CustomerNoteListResponse,
  type CustomerTagArchiveRequest,
  type CustomerTagAssignmentRequest,
  type CustomerTagAssignmentResponse,
  type CustomerTagCreateRequest,
  type CustomerTagListResponse,
  type CustomerTagUpdateRequest,
  type CustomerTagWriteResponse,
  type CustomerTagsResponse,
} from '@nexa/contracts';
import {
  // Round N: the shared audience, broadcast and mass operations.
  AUDIENCE_ROUTES,
  BROADCAST_ROUTES,
  BULK_OPERATION_ROUTES,
  audienceOptionsResponseSchema,
  audiencePreviewResponseSchema,
  broadcastListResponseSchema,
  broadcastRecipientListResponseSchema,
  broadcastFailureReasonsResponseSchema,
  type BroadcastFailureReasonsResponse,
  broadcastBotDeliveryResponseSchema,
  type BroadcastBotDeliveryResponse,
  broadcastHistoryResponseSchema,
  type BroadcastHistoryResponse,
  broadcastResponseSchema,
  broadcastTestResponseSchema,
  bulkItemListResponseSchema,
  bulkOperationListResponseSchema,
  bulkOperationResponseSchema,
  bulkPreviewResponseSchema,
  bulkRetryPreviewResponseSchema,
  serviceLocationTargetsResponseSchema,
  type BulkRetryPreview,
  type ServiceGrantRequest,
  type ServiceLocationTargetsResponse,
  type AudienceOptionsResponse,
  type AudiencePreviewResponse,
  type BroadcastButton,
  type BroadcastContentKind,
  type BroadcastPurpose,
  type BroadcastListResponse,
  type BroadcastRecipientListResponse,
  type BroadcastResponse,
  type BroadcastTestResponse,
  type BulkGrant,
  type BulkItemListResponse,
  type BulkOperationListResponse,
  type BulkOperationResponse,
  type BulkPreviewResponse,
  REPORT_ROUTES,
  // Round W: the dashboard and the sidebar counters.
  DASHBOARD_ROUTES,
  dashboardOperationsResponseSchema,
  dashboardSummaryResponseSchema,
  navCountersResponseSchema,
  type DashboardOperationsResponse,
  type DashboardSummaryResponse,
  type NavCountersResponse,
  reportFailuresResponseSchema,
  reportInfrastructureResponseSchema,
  reportOrdersResponseSchema,
  reportPaymentsResponseSchema,
  reportProductsResponseSchema,
  reportReferralsResponseSchema,
  reportResellersResponseSchema,
  reportServicesResponseSchema,
  reportSummaryResponseSchema,
  digitalSalesResponseSchema,
  dashboardExtrasSchema,
  reportTrendResponseSchema,
  reportWalletResponseSchema,
  reportFinancialResponseSchema,
  type OrderPurpose as ReportOrderPurpose,
  type ReportExportFormat,
  type ReportExportKind,
  type ReportFailuresResponse,
  type ReportInfrastructureResponse,
  type ReportOrdersResponse,
  type ReportPaymentsResponse,
  type ReportProductRanking,
  type ReportProductsResponse,
  type ReportRange,
  type ReportReferralsResponse,
  type ReportReferrerRanking,
  type ReportResellersResponse,
  type ReportServicesResponse,
  type ReportSummaryResponse,
  type ReportTrendMetric,
  type ReportTrendResponse,
  type ReportWalletResponse,
  type FinancialGranularity,
  type ReportFinancialResponse,
  COMMERCE_ERROR_CODES,
  RESELLER_MINIMUM_ROUTES,
  RESELLER_ROUTES,
  RESELLER_TIER_ROUTES,
  resellerCreditResponseSchema,
  resellerMinimumReportSchema,
  resellerPolicyResponseSchema,
  resellerPromotionResponseSchema,
  resellerHistoryResponseSchema,
  resellerListResponseSchema,
  resellerPurchasePageSchema,
  resellerResponseSchema,
  resellerTierListResponseSchema,
  resellerTierProductPricesPageSchema,
  resellerTierProductPricesWriteResponseSchema,
  resellerTierResponseSchema,
  type ResellerCreditResponse,
  type ResellerGrantOverridesWriteRequest,
  type ResellerMinimumFilter,
  type ResellerMinimumPeriod,
  type ResellerMinimumReport,
  type ResellerExpiryWriteRequest,
  type ResellerMinimumWriteRequest,
  type ResellerPolicyResponse,
  type ResellerPromotionResponse,
  type ResellerTierMinimumWriteRequest,
  type ResellerHistoryResponse,
  type ResellerListResponse,
  type ResellerPurchasePage,
  type ResellerRegisterRequest,
  type ResellerResponse,
  type ResellerStatus,
  type ResellerTierGrantsWriteRequest,
  type ResellerTierListResponse,
  type ResellerTierResponse,
  type ResellerTierWriteRequest,
  type ResellerTierProductPricesPage,
  type ResellerTierProductPricesWriteRequest,
  type ResellerTierProductPricesWriteResponse,
  type ResellerUpdateRequest,
  REFERRAL_ROUTES,
  TENANT_MEDIA_ROUTES,
  DELIVERY_QR_ROUTES,
  deliveryQrPreviewSchema,
  type DeliveryQrPreviewResponse,
  type QrTemplate,
  customerReferralResponseSchema,
  referralCommissionListResponseSchema,
  referralListResponseSchema,
  tenantMediaStateSchema,
  type CustomerReferralResponse,
  type ReferralCommissionListResponse,
  type ReferralCommissionState,
  type ReferralListResponse,
  type TenantMediaMimeType,
  type TenantMediaPurpose,
  type TenantMediaStateResponse,
  CUSTOM_SERVICE_ROUTES,
  customServiceLocationListResponseSchema,
  customServiceLocationResponseSchema,
  customServiceRuleListResponseSchema,
  customServiceRuleResponseSchema,
  orderCustomServiceResponseSchema,
  type CustomServiceLocationListResponse,
  type CustomServiceLocationResponse,
  type CustomServiceRuleListResponse,
  type CustomServiceRuleResponse,
  type CustomServiceRuleWriteRequest,
  type OrderCustomServiceResponse,
  type PricePreviewQuery,
  CASHBACK_RULE_ROUTES,
  DISCOUNT_ROUTES,
  PRICE_PREVIEW_ROUTE,
  cashbackRuleListResponseSchema,
  cashbackRuleResponseSchema,
  discountListResponseSchema,
  discountResponseSchema,
  orderPricingResponseSchema,
  pricePreviewResponseSchema,
  type CashbackRuleListResponse,
  type CashbackRuleResponse,
  type CashbackRuleStatus,
  type CashbackRuleWriteRequest,
  type DiscountKind,
  type DiscountListResponse,
  type DiscountResponse,
  type DiscountStatus,
  type DiscountWriteRequest,
  type OrderPricingResponse,
  type PricePreviewResponse,
  TRIAL_ROUTES,
  trialAllowanceResponseSchema,
  trialOverrideListResponseSchema,
  trialResetListResponseSchema,
  trialResetPreviewResponseSchema,
  trialResetResponseSchema,
  type CustomerTrialResponse,
  type TrialOverrideListResponse,
  type TrialResetListResponse,
  type TrialResetPreviewResponse,
  type TrialResetResponse,
  IDENTITY_ERROR_CODES,
  PAYMENT_ROUTES,
  PAYMENT_OPS_ROUTES,
  GATEWAY_HEALTH_ROUTES,
  gatewayHealthResponseSchema,
  type GatewayHealthResponse,
  paymentAttentionResponseSchema,
  type PaymentAttentionResponse,
  type PaymentGatewayProvider,
  type PaymentOpsQueue,
  COMPENSATION_ROUTES,
  compensationListResponseSchema,
  type CompensationListResponse,
  SERVICE_ROUTES,
  serviceListResponseSchema,
  serviceActionResponseSchema,
  serviceOperationsResponseSchema,
  serviceResponseSchema,
  type ServiceDeliveryState,
  type ServiceListLifecycle,
  type ServiceActionResponse,
  type ServiceListResponse,
  type ServiceOperationsResponse,
  type ServiceResponse,
  type ServiceOperatorAction,
  type ServiceState,
  WALLET_ROUTES,
  paymentListResponseSchema,
  paymentReceiptListResponseSchema,
  paymentTimelineResponseSchema,
  paymentResponseSchema,
  paymentReinquireResponseSchema,
  type PaymentOperationRequest,
  type PaymentReinquireResponse,
  walletEntryListResponseSchema,
  walletEntryResponseSchema,
  walletResponseSchema,
  type LedgerDirection,
  type PaymentListResponse,
  type PaymentMethod,
  type PaymentReceiptListResponse,
  type PaymentTimelineResponse,
  type PaymentResponse,
  type PaymentState,
  type NotificationStatus,
  type RecordSource,
  type ResellerKind,
  type ReceiptDisposition,
  type WalletEntryListResponse,
  type WalletEntryResponse,
  type WalletResponse,
  ADMIN_ROUTES,
  adminListResponseSchema,
  adminSessionListResponseSchema,
  roleListResponseSchema,
  adminSummarySchema,
  resetAdminPasswordResponseSchema,
  revokeAdminSessionsResponseSchema,
  API_PREFIX,
  AUTH_ROUTES,
  ACCOUNT_SECURITY_ROUTES,
  RBAC_ROUTES,
  deleteRoleResponseSchema,
  effectivePermissionsResponseSchema,
  roleMutationResponseSchema,
  roleViewListResponseSchema,
  type DeleteRoleResponse,
  type EffectivePermissionsResponse,
  type RemovePermissionOverrideRequest,
  type SetPermissionOverrideRequest,
  type RoleMutationResponse,
  type RoleViewListResponse,
  accountSecurityResponseSchema,
  backupCodesResponseSchema,
  loginOutcomeResponseSchema,
  okResponseSchema,
  resetAdminSecondFactorResponseSchema,
  revokeOtherSessionsResponseSchema,
  revokeOwnSessionResponseSchema,
  securityEventListResponseSchema,
  totpEnrolResponseSchema,
  type AccountSecurityResponse,
  type BackupCodesResponse,
  type LoginOutcomeResponse,
  type ResetAdminSecondFactorResponse,
  type RevokeOtherSessionsResponse,
  type RevokeOwnSessionResponse,
  type SecurityEventListResponse,
  type TotpEnrolResponse,
  errorResponseSchema,
  healthInfoResponseSchema,
  loginResponseSchema,
  logoutResponseSchema,
  sessionResponseSchema,
  type AdminListResponse,
  type AdminSessionListResponse,
  type RoleListResponse,
  type AdminSummary,
  type ResetAdminPasswordResponse,
  type RevokeAdminSessionsResponse,
  type HealthInfoResponse,
  type LoginResponse,
  type LogoutResponse,
  type SessionResponse,
  CONTROL_ROUTES,
  HEALTH_ROUTES,
  featureFlagListResponseSchema,
  featureFlagWriteResponseSchema,
  settingWriteResponseSchema,
  notificationDetailResponseSchema,
  sendTestNotificationResponseSchema,
  notificationListResponseSchema,
  operationalEventListResponseSchema,
  previewTemplateResponseSchema,
  settingListResponseSchema,
  templateListResponseSchema,
  type TemplateListQuery,
  templateRevisionListResponseSchema,
  templateWriteResponseSchema,
  type FeatureFlagListResponse,
  type NotificationDetailResponse,
  type SendTestNotificationResponse,
  type NotificationListResponse,
  type OperationalEventListResponse,
  type PreviewTemplateResponse,
  type FeatureFlagWriteResponse,
  type SettingWriteResponse,
  type SettingListResponse,
  type TemplateListResponse,
  type TemplateRevisionListResponse,
  type TemplateWriteResponse,
  systemReadinessResponseSchema,
  systemDiagnosticsResponseSchema,
  type SystemReadinessResponse,
  type SystemDiagnosticsResponse,
  PANEL_ROUTES,
  // WP-A8: advanced provider settings.
  PANEL_ADVANCED_ROUTES,
  panelAdvancedResponseSchema,
  panelTechnicalResponseSchema,
  updatePanelPolicyResponseSchema,
  type PanelAdvancedResponse,
  type PanelPolicy,
  type PanelTechnicalResponse,
  type UpdatePanelPolicyResponse,
  panelHealthDashboardResponseSchema,
  orderPlacementResponseSchema,
  panelDeletionReportSchema,
  type PanelDeletionCommand,
  panelListResponseSchema,
  panelResponseSchema,
  providerListResponseSchema,
  testPanelResponseSchema,
  type PanelCredentialsInput,
  type PanelUsernamePolicyInput,
  type PanelListArchivedMode,
  type PanelHealthDashboardResponse,
  type OrderPlacementEnvelope,
  type PanelListResponse,
  type PanelResponse,
  type PanelStatus,
  type ProviderListResponse,
  type ProviderType,
  type TestPanelResponse,
  type OperationalScope,
  monitorProfileResponseSchema,
  type MonitorProfileResponse,
  BACKUP_ROUTES,
  RECOVERY_ROUTES,
  backupHistoryResponseSchema,
  backupStatusResponseSchema,
  recoveryCapabilitiesResponseSchema,
  recoveryDetailResponseSchema,
  secretReentryListResponseSchema,
  type SecretReentryListResponse,
  type SecretPurpose,
  recoveryListResponseSchema,
  runBackupResponseSchema,
  redeliverBackupResponseSchema,
  type RedeliverBackupResponse,
  setBackupArchivePasswordResponseSchema,
  LEGACY_COMPACTION_ROUTES,
  legacyCompactionStatusResponseSchema,
  DATA_COMPACTION_ROUTES,
  dataCompactionPreviewSchema,
  type DataCompactionPreview,
  type LegacyCompactionStatusResponse,
  type SetBackupArchivePasswordResponse,
  type BackupHistoryResponse,
  type BackupStatusResponse,
  type RecoveryCapabilitiesResponse,
  type RecoveryDetailResponse,
  type RecoveryListResponse,
  type RunBackupResponse,
  CUSTOMER_ROUTES,
  customerListResponseSchema,
  GLOBAL_SEARCH_ROUTES,
  globalSearchResponseSchema,
  type GlobalSearchResponse,
  PRODUCT_ROUTES,
  productListResponseSchema,
  productResponseSchema,
  productDescriptionCaptureSchema,
  type ProductDescriptionCaptureResponse,
  PRODUCT_CATEGORY_ROUTES,
  productCategoryListResponseSchema,
  productCategoryResponseSchema,
  productCategoryAssignedResponseSchema,
  catalogItemDeletedResponseSchema,
  type CatalogItemDeletedResponse,
  categoryDeletedResponseSchema,
  type ProductCategoryListResponse,
  type ProductCategoryResponse,
  ORDER_ROUTES,
  orderListResponseSchema,
  unifiedOrderListResponseSchema,
  type UnifiedOrderListResponse,
  orderResponseSchema,
  type OrderListResponse,
  type OrderResponse,
  type OrderState,
  type ProductAudience,
  type ProductListResponse,
  type ProductResponse,
  type ProductListView,
  type ProductStatus,
  type CurrencyCode,
  customerResponseSchema,
  type CustomerListResponse,
  type CustomerResponse,
  type CustomerSort,
  type CustomerStatus,
  PAYMENT_ACCOUNT_ROUTES,
  SERVICE_ADDON_ROUTES,
  SERVICE_LOCATION_ROUTES,
  serviceLocationDeleteResponseSchema,
  serviceLocationListResponseSchema,
  type ServiceLocationDeleteResponse,
  serviceLocationResponseSchema,
  type ServiceLocationListResponse,
  type ServiceLocationResponse,
  serviceAddonListResponseSchema,
  serviceAddonResponseSchema,
  ADDON_RATE_ROUTES,
  GROWTH_ROUTES,
  campaignLinkListSchema,
  campaignLinkSchema,
  growthReportSchema,
  growthSettingsSchema,
  type CampaignLink,
  type CampaignLinkList,
  type GrowthReport,
  type GrowthSettings,
  type SaveGrowthSettingsRequest,
  addonRateListSchema,
  addonRateSchema,
  type AddonRate,
  type AddonRateListResponse,
  type SaveAddonRateRequest,
  type ServiceAddonListResponse,
  type ServiceAddonResponse,
  type ServiceAddonKind,
  type ServiceAddonStatus,
  BOT_ROUTES,
  // WP-A4: the operations log group.
  OPS_GROUP_ROUTES,
  opsConnectCodeResponseSchema,
  opsGroupRequeueResponseSchema,
  opsGroupTestResponseSchema,
  opsTopicActionResponseSchema,
  type OpsTopicActionRequest,
  type OpsTopicActionResponse,
  opsLogGroupResponseSchema,
  type OpsConnectCodeResponse,
  type OpsGroupRequeueResponse,
  type OpsGroupTestResponse,
  type OpsLogGroupResponse,
  // Premium UI: «ظاهر ربات».
  APPEARANCE_ROUTES,
  appearanceResponseSchema,
  appearanceSlotMutationResponseSchema,
  appearanceTestResponseSchema,
  appearancePreviewResponseSchema,
  type AppearanceResponse,
  type AppearanceSlotMutationResponse,
  type AppearanceTestResponse,
  botDiagnosticResponseSchema,
  botListResponseSchema,
  botMutationResponseSchema,
  botTokenReplacementResponseSchema,
  type BotDiagnosticResponse,
  type BotListResponse,
  type BotMutationResponse,
  type BotTokenReplacementResponse,
  type BotOperatorStatus,
  type SetBotTelegramMenuRequest,
  // Round P: the bot's menu and its command-menu sync.
  BOT_MENU_ROUTES,
  BOT_MENU_BUILDER_ROUTES,
  CUSTOM_MENU_BUTTON_ROUTES,
  customMenuButtonListResponseSchema,
  customMenuButtonMutationResponseSchema,
  type ArchiveCustomMenuButtonRequest,
  type CreateCustomMenuButtonRequest,
  type CustomMenuButtonListResponse,
  type CustomMenuButtonMutationResponse,
  type SetCustomMenuButtonMediaRequest,
  type UpdateCustomMenuButtonRequest,
  botMenuBuilderResponseSchema,
  mainMenuBuilderMutationResponseSchema,
  mainMenuRevisionListResponseSchema,
  type BotMenuBuilderResponse,
  type MainMenuBuilderMutationResponse,
  type MainMenuRevisionListResponse,
  type PublishMainMenuRequest,
  type ResetMainMenuDraftRequest,
  type RestoreMainMenuRevisionRequest,
  type SaveMainMenuDraftRequest,
  botMenuConfigResponseSchema,
  checkBotMenuResponseSchema,
  syncBotMenuResponseSchema,
  type BotMenuConfigResponse,
  type CheckBotMenuResponse,
  type SyncBotMenuResponse,
  paymentAccountListResponseSchema,
  paymentAccountResponseSchema,
  type PaymentAccountListResponse,
  type PaymentAccountResponse,
  PAYMENT_GATEWAY_ROUTES,
  TETRAPAY_ADMIN_ROUTES,
  tetraPayConsoleSchema,
  tetraPaySandboxAttemptViewSchema,
  tetraPayStatusResponseSchema,
  type TetraPayConsole,
  type TetraPayEnvironment,
  type TetraPayPartialDecision,
  type TetraPaySandboxAttemptView,
  DIGITAL_PAYMENT_ROUTES,
  closeUncertainDigitalPaymentResponseSchema,
  type CloseUncertainDigitalPaymentRequest,
  digitalPaymentPageSchema,
  digitalReceiptPageSchema,
  digitalRouteListSchema,
  updateDigitalRouteResponseSchema,
  DIGITAL_MANUAL_FULFILLMENT_ROUTES,
  DIGITAL_REFUND_REQUEST_ROUTES,
  checkDigitalGatewayResponseSchema,
  digitalManualDetailSchema,
  digitalManualListSchema,
  digitalManualStatusSchema,
  digitalOrderRefundSchema,
  digitalRefundCommandResultSchema,
  digitalRefundDecidedSchema,
  digitalRefundPlanResultSchema,
  digitalRefundRecordedSchema,
  digitalRefundRequestListSchema,
  digitalRefundStatusSchema,
  digitalTransferReviewResponseSchema,
  setDigitalGatewaySecretResponseSchema,
  type DigitalFinancialFilters,
  type DigitalManualCommand,
  type DigitalManualListQuery,
  type DigitalPaymentMethod,
  type DigitalRefundAttemptRequest,
  type DigitalRefundRequestState,
  type DigitalTransferReviewRequest,
  type SetDigitalGatewaySecretRequest,
  type UpdateDigitalRouteRequest,
  paymentGatewayListResponseSchema,
  paymentGatewayResponseSchema,
  FX_ROUTES,
  fxRefreshResponseSchema,
  fxStatusResponseSchema,
  type FxRefreshResponse,
  type FxStatusResponse,
  supportFaqListSchema,
  supportFaqSchema,
  SUPPORT_FAQ_ROUTES,
  type SupportFaqListResponse,
  type SupportFaqResponse,
  type SupportFaqStatus,
  // Program §6: the terms and rules.
  TERMS_ROUTES,
  termsOverviewSchema,
  termsVersionWriteResponseSchema,
  type TermsOverviewResponse,
  type TermsVersionWriteResponse,
  // WP-A10: client apps and connection guides.
  CLIENT_APP_ROUTES,
  clientAppDeletedSchema,
  clientAppListSchema,
  clientAppVideoSessionSchema,
  clientAppVideosSchema,
  type ClientAppVideoSessionResponse,
  type ClientAppVideosResponse,
  clientAppSchema,
  type ClientAppDeletedResponse,
  type ClientAppImageMimeType,
  type ClientAppListResponse,
  type ClientAppResponse,
  type ClientAppStatus,
  type CreateClientAppRequest,
  type PaymentGatewayListResponse,
  type PaymentGatewayResponse,
  type SetPaymentGatewayStatusRequest,
  type UpdatePaymentGatewayRequest,
  REFUND_ROUTES,
  refundListResponseSchema,
  refundResponseSchema,
  SERVICE_REFUND_REQUEST_ROUTES,
  serviceDeleteRefundQuoteSchema,
  type ServiceDeleteRefundQuote,
  serviceRefundRequestListResponseSchema,
  serviceRefundRequestResponseSchema,
  type ServiceRefundRequestListResponse,
  type ServiceRefundRequestResponse,
  type ServiceRefundRequestState,
  type RefundListResponse,
  type RefundResponse,
  // Phase D1: the audit log browser.
  AUDIT_LOG_ROUTES,
  auditLogListResponseSchema,
  type AuditLogListResponse,
  // WP-A7: support tickets.
  // TB2: Telegram Business conversations.
  BUSINESS_CHAT_ROUTES,
  businessChatControlResponseSchema,
  businessChatResumeAllResponseSchema,
  supportReadinessResponseSchema,
  supportTestConsoleResponseSchema,
  supportHandoffQuestionsResponseSchema,
  supportKnowledgeGapsResponseSchema,
  type BusinessChatResumeAllResponse,
  type SupportReadinessResponse,
  type SupportTestConsoleResponse,
  type SupportHandoffQuestionsResponse,
  type SupportKnowledgeGapsResponse,
  type BusinessHandoffReason,
  businessChatDetailResponseSchema,
  businessChatHistoryResponseSchema,
  businessChatListResponseSchema,
  businessChatSendResponseSchema,
  businessConnectionListResponseSchema,
  type BusinessChatControlResponse,
  type BusinessChatDetailResponse,
  type BusinessChatHistoryResponse,
  type BusinessMessageSender,
  type BusinessChatListResponse,
  type BusinessChatSendResponse,
  type BusinessConnectionListResponse,
  type BusinessConversationState,
  // TB4/TB5: the support AI's configuration and Assist drafts.
  SUPPORT_AI_ASSIST_ROUTES,
  SUPPORT_AI_CONSOLE_ROUTES,
  SUPPORT_AI_IMAGE_REVIEW_ID_HEADER,
  SUPPORT_AI_IMAGE_REVIEW_ROUTES,
  SUPPORT_AI_IMAGE_REVIEW_SHA256_HEADER,
  SUPPORT_AI_ROUTES,
  SUPPORT_AI_VISION_MAX_BYTES,
  supportAiImageReviewApprovedSchema,
  type SupportAiImageReviewApprove,
  type SupportAiImageReviewPreview,
  SUPPORT_ANALYTICS_ROUTES,
  supportAiConfigResponseSchema,
  supportAiDraftViewSchema,
  supportAiHandoffLabelResponseSchema,
  supportAiTestResponseSchema,
  supportAiUsageResponseSchema,
  supportAiPriceViewSchema,
  supportAiPricesResponseSchema,
  type SupportAiPricePut,
  type SupportAiPriceView,
  type SupportAiPricesResponse,
  supportAnalyticsResponseSchema,
  type SupportAnalyticsResponse,
  type SupportAiConfigResponse,
  type SupportAiConfigSave,
  type SupportAiDraftView,
  type SupportAiHandoffLabelRequest,
  type SupportAiHandoffLabelResponse,
  type SupportAiProvider,
  type SupportAiTestResponse,
  type SupportAiUsageResponse,
  // TB8: support knowledge and the learning-candidate queue.
  SUPPORT_KNOWLEDGE_ROUTES,
  supportKnowledgeEffectivenessSchema,
  SUPPORT_KNOWLEDGE_PORTABLE_ROUTES,
  portableKnowledgeImportResultSchema,
  portableKnowledgePackageSchema,
  supportKnowledgeMatchResultSchema,
  type KnowledgeAutomationPolicy,
  type KNOWLEDGE_PLATFORMS,
  supportKnowledgeArticleViewSchema,
  supportKnowledgeRevisionViewSchema,
  supportLearningCandidateViewSchema,
  supportLearningComparisonResultSchema,
  type SupportKnowledgeArticleState,
  type SupportKnowledgeArticleView,
  type SupportKnowledgeContent,
  type SupportKnowledgeRevisionView,
  type SupportKnowledgeSource,
  type SupportLearningCandidateState,
  type SupportLearningCandidateView,
  type SupportLearningComparison,
  // TB9: the knowledge build.
  SUPPORT_KNOWLEDGE_BUILD_ROUTES,
  supportKnowledgeBuildApplyResponseSchema,
  supportKnowledgeBuildViewSchema,
  supportKnowledgeProposalViewSchema,
  type SupportKnowledgeBuildApplyResponse,
  type SupportKnowledgeBuildView,
  type SupportKnowledgeConflictChoice,
  type SupportKnowledgeProposalView,
  TICKET_ROUTES,
  ticketAssigneesResponseSchema,
  ticketCategoryListResponseSchema,
  ticketCategoryResponseSchema,
  ticketDetailResponseSchema,
  ticketListResponseSchema,
  ticketMutationResponseSchema,
  ticketReplyResponseSchema,
  type TicketAssigneesResponse,
  type TicketCategoryListResponse,
  type TicketCategoryResponse,
  type TicketDetailResponse,
  type TicketListResponse,
  type TicketMutationResponse,
  type TicketPriority,
  type TicketReplyAttachment,
  type TicketReplyResponse,
  type TicketStatus,
  // R1: the per-panel trial configuration.
  PANEL_TRIAL_ROUTES,
  DELIVERY_TUTORIAL_ROUTES,
  deliveryTutorialResponseSchema,
  updateDeliveryTutorialResponseSchema,
  type DeliveryTutorialResponse,
  type UpdateDeliveryTutorialRequest,
  type UpdateDeliveryTutorialResponse,
  panelTrialOverviewResponseSchema,
  panelTrialResponseSchema,
  updatePanelTrialResponseSchema,
  type PanelTrialOverviewResponse,
  type PanelTrialResponse,
  type UpdatePanelTrialRequest,
  type UpdatePanelTrialResponse,
  // Round N, C1: campaigns.
  CAMPAIGN_ROUTES,
  campaignListResponseSchema,
  campaignPreviewResponseSchema,
  campaignResponseSchema,
  campaignResultsResponseSchema,
  type CampaignCreateRequest,
  type CampaignListResponse,
  type CampaignPreviewResponse,
  type CampaignResponse,
  type CampaignResultsResponse,
  type CampaignScheduleRequest,
  type CampaignState,
  type CampaignUpdateRequest,
  CUSTOMER_360_ROUTES,
  customerControlResponseSchema,
  customerFinancialSummaryResponseSchema,
  customerManualOrderResponseSchema,
  customerVpnAttachResponseSchema,
  customerVpnAttachmentPreviewResponseSchema,
  customerOverviewResponseSchema,
  customerServicesToggleResponseSchema,
  customerTimelineResponseSchema,
  customerTransferPreviewResponseSchema,
  customerTransferResponseSchema,
  type CustomerChannelExemptionRequest,
  type CustomerPhoneExemptionRequest,
  type CustomerControlResponse,
  type CustomerFinancialSummaryResponse,
  type CustomerLocationOverrideRequest,
  type CustomerManualOrderRequest,
  type CustomerManualOrderResponse,
  type CustomerVpnAttachRequest,
  type CustomerVpnAttachmentPreviewRequest,
  type CustomerNotificationsRequest,
  type CustomerRemindersRequest,
  type CustomerPersonalDiscountRequest,
  type CustomerOverviewResponse,
  type CustomerPhoneVerificationRequest,
  type CustomerServicesToggleRequest,
  type CustomerServicesToggleResponse,
  type CustomerTimelineResponse,
  type CustomerTransferPreviewRequest,
  type CustomerTransferPreviewResponse,
  type CustomerTransferRequest,
  type CustomerTransferResultResponse,
} from '@nexa/contracts';
// Phase B3: the notification center.
import {
  NOTIFICATION_CENTER_ROUTES,
  inboxListResponseSchema,
  inboxSummaryResponseSchema,
  markAllInboxResponseSchema,
  markInboxResponseSchema,
  type InboxListResponse,
  type InboxSummaryResponse,
  type MarkAllInboxResponse,
  type MarkInboxResponse,
  type NotificationCategory,
} from '@nexa/contracts';
// Mirza PR3: the legacy invoice archive.
import {} from '@nexa/contracts';
// Mirza PR4: legacy wallet debts (negative legacy balances held for review).
import {} from '@nexa/contracts';
// Mirza `.nxpkg` importer: the «مهاجرت از میرزا» page.
import {
  LEGACY_MIGRATION_ROUTES,
  legacyMigrationCapabilitiesResponseSchema,
  legacyMigrationImportListResponseSchema,
  legacyMigrationImportResponseSchema,
  type LegacyMigrationApproveRequest,
  type LegacyMigrationCapabilitiesResponse,
  type LegacyMigrationImportListResponse,
  type LegacyMigrationImportResponse,
  type LegacyMigrationKeyRequest,
  type LegacyMigrationPanelBindingsRequest,
} from '@nexa/contracts';
// Phase A2: a direct message from Customer 360.
import {
  DIRECT_MESSAGE_ROUTES,
  directMessageListResponseSchema,
  directMessageResponseSchema,
  type DirectMessageFile,
  type DirectMessageListResponse,
  type DirectMessageResponse,
} from '@nexa/contracts';
// Roadmap B5: Customer 360's workspace summary.
import { customerWorkspaceResponseSchema, type CustomerWorkspaceResponse } from '@nexa/contracts';

/**
 * The typed API client.
 *
 * Responses are PARSED with the same zod schemas the server validates against.
 * A change to a shape in `@nexa/contracts` is therefore a type error here and
 * in the API at the same time — which is the whole reason the seam exists.
 */

/**
 * What the background panel monitor is configured to do, and what that
 * configuration can carry.
 *
 * Fetched rather than derived. The shipped health cadence is three minutes and
 * a deployment can set anything the schema accepts; a screen that printed
 * "every 3 minutes" from a constant in this bundle would be stating a number
 * the installation may not be running.
 */
export function fetchMonitorProfile(): Promise<MonitorProfileResponse> {
  return authedGet(CONTROL_ROUTES.systemMonitor, monitorProfileResponseSchema);
}

/** Readiness with dependency detail. Requires a session. */
export function fetchReadiness(signal?: AbortSignal): Promise<SystemReadinessResponse> {
  return authedGet(CONTROL_ROUTES.systemReadiness, systemReadinessResponseSchema, { signal });
}

/** WP16: outbox backlog and stuck provisioning operations. `opslog.view`. */
export function fetchSystemDiagnostics(): Promise<SystemDiagnosticsResponse> {
  return authedGet(CONTROL_ROUTES.systemDiagnostics, systemDiagnosticsResponseSchema);
}

/**
 * Build metadata. Requires a session, so it goes through `authedGet`.
 *
 * It worked through the anonymous `get()` only because the Fetch spec defaults
 * `credentials` to `same-origin` — the implicit behaviour this file elsewhere
 * says it does not rely on. Relying on it here would have been the same bet,
 * made silently.
 */
export function fetchInfo(): Promise<HealthInfoResponse> {
  return authedGet(HEALTH_ROUTES.info, healthInfoResponseSchema, {
    absolute: true,
    cache: 'no-store',
  });
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

/**
 * The admin session is carried by an httpOnly cookie, so this client never
 * holds a token and never reads one. `credentials: 'same-origin'` is what sends
 * it; a token in JavaScript would be readable by anything that achieved script
 * execution on this page.
 */
async function post<T>(
  path: string,
  body: unknown,
  schema: { parse: (v: unknown) => T },
  extraHeaders?: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<T> {
  // W16: a command the server will not run without the operator's own password is asked for
  // once and sent again, unchanged, with the answer beside it.
  return withStepUp((stepUp) =>
    postOnce(
      path,
      stepUp === null ? body : { ...(body as Record<string, unknown>), stepUp },
      schema,
      extraHeaders,
      signal,
    ),
  );
}

async function postOnce<T>(
  path: string,
  body: unknown,
  schema: { parse: (v: unknown) => T },
  extraHeaders?: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    ...(signal === undefined ? {} : { signal }),
    headers: { 'content-type': 'application/json', accept: 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return schema.parse(payload);
}

/**
 * PUT, for a write that REPLACES one whole resource — the button builder's draft (round T).
 * Same discipline as `post`: an idempotency key in the body, the session cookie, and the
 * Origin check every non-GET method passes server-side.
 */
async function put<T>(
  path: string,
  body: unknown,
  schema: { parse: (v: unknown) => T },
  extraHeaders?: Readonly<Record<string, string>>,
): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return schema.parse(payload);
}

/**
 * DELETE, with a body.
 *
 * Unusual, and deliberate: every mutation on this surface carries an idempotency key,
 * and a delete is where a lost response most needs one — without it the operator's
 * second press either removes something recreated since or reports failure for work
 * that already succeeded. `fetch` sends a body on DELETE and Fastify parses it, so the
 * only cost is this note.
 */
async function del<T>(
  path: string,
  body: unknown,
  schema: { parse: (v: unknown) => T },
): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return schema.parse(payload);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /**
     * The structured half of the error.
     *
     * Carried because the server's `details` is where the useful part lives: a
     * rejected template body names the offending token, which is the entire
     * point of reporting `UNKNOWN_PLACEHOLDER { token }` rather than a
     * sentence. Dropping it here left an administrator with "this body is not
     * valid" and no way to see which of their placeholders was wrong.
     */
    readonly details?: Record<string, unknown>,
    /**
     * The server's error class (`VALIDATION`, `CONFLICT`, …) and the request's correlation
     * id. Absent when the response did not carry an error body. The correlation id is shown
     * small beside the Persian sentence, so support can find the log entry.
     */
    meta: { readonly kind?: string; readonly correlationId?: string } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = meta.kind ?? null;
    this.correlationId = meta.correlationId ?? null;
  }

  readonly kind: string | null;
  readonly correlationId: string | null;
}

export function toApiError(status: number, payload: unknown): ApiError {
  const parsed = errorResponseSchema.safeParse(payload);
  if (parsed.success) {
    return new ApiError(
      status,
      parsed.data.error.code,
      parsed.data.error.message,
      parsed.data.error.details,
      { kind: parsed.data.error.kind, correlationId: parsed.data.error.correlationId },
    );
  }
  // No error body to read. The message is for a log, never for an operator: `errorText`
  // chooses the Persian sentence by this status.
  return new ApiError(status, 'unknown', `HTTP ${status}`);
}

/**
 * The password step. For an account with two-step sign-in it answers with a challenge
 * (`secondFactorRequired`) and the server has set an httpOnly challenge cookie; the
 * code goes to `completeSecondFactor`.
 */
export function signIn(username: string, password: string): Promise<LoginOutcomeResponse> {
  return post(AUTH_ROUTES.login, { username, password }, loginOutcomeResponseSchema);
}

/** The second step: a current code or one backup code, never both. */
export function completeSecondFactor(
  proof: { code: string } | { backupCode: string },
): Promise<LoginResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.loginSecondFactor, proof, loginResponseSchema);
}

// --- Phase D2: the signed-in administrator's own security -------------------

export function fetchAccountSecurity(): Promise<AccountSecurityResponse> {
  return authedGet(ACCOUNT_SECURITY_ROUTES.overview, accountSecurityResponseSchema);
}

export function enrolTotp(password: string): Promise<TotpEnrolResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.totpEnrol, { password }, totpEnrolResponseSchema);
}

export function activateTotp(code: string): Promise<BackupCodesResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.totpActivate, { code }, backupCodesResponseSchema);
}

export type SecondFactorProofInput = { code: string } | { backupCode: string };

export function disableTotp(
  input: { password: string } & SecondFactorProofInput,
): Promise<{ ok: true }> {
  return post(ACCOUNT_SECURITY_ROUTES.totpDisable, input, okResponseSchema);
}

export function regenerateBackupCodes(
  input: { password: string } & SecondFactorProofInput,
): Promise<BackupCodesResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.backupCodesRegenerate, input, backupCodesResponseSchema);
}

export function fetchOwnSessions(): Promise<AdminSessionListResponse> {
  return authedGet(ACCOUNT_SECURITY_ROUTES.sessions, adminSessionListResponseSchema);
}

export function revokeOwnSession(id: string): Promise<RevokeOwnSessionResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.revokeSession(id), {}, revokeOwnSessionResponseSchema);
}

export function revokeOtherSessions(): Promise<RevokeOtherSessionsResponse> {
  return post(ACCOUNT_SECURITY_ROUTES.revokeOtherSessions, {}, revokeOtherSessionsResponseSchema);
}

export function fetchSecurityEvents(): Promise<SecurityEventListResponse> {
  return authedGet(ACCOUNT_SECURITY_ROUTES.events, securityEventListResponseSchema);
}

/** The holder's own password. Every session ends, this one included. */
export function changeOwnPassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: true }> {
  return post(AUTH_ROUTES.password, input, okResponseSchema);
}

// --- Phase D3: roles ----------------------------------------------------------

export function fetchManagedRoles(): Promise<RoleViewListResponse> {
  return authedGet(RBAC_ROUTES.roles, roleViewListResponseSchema);
}

export function createRole(input: {
  key: string;
  name: string;
  permissions: string[];
  reason: string;
  clonedFrom?: string;
  confirmation?: string;
  idempotencyKey: string;
}): Promise<RoleMutationResponse> {
  return post(RBAC_ROUTES.roles, input, roleMutationResponseSchema);
}

export function updateRole(input: {
  key: string;
  name: string;
  permissions: string[];
  expectedVersion: number;
  reason: string;
  confirmation?: string;
  idempotencyKey: string;
}): Promise<RoleMutationResponse> {
  const { key, ...body } = input;
  return post(RBAC_ROUTES.role(key), body, roleMutationResponseSchema);
}

export function deleteRole(input: {
  key: string;
  expectedVersion: number;
  reason: string;
  confirmation?: string;
  idempotencyKey: string;
}): Promise<DeleteRoleResponse> {
  const { key, ...body } = input;
  return post(RBAC_ROUTES.deleteRole(key), body, deleteRoleResponseSchema);
}

/** W16: one exception to an administrator's roles. Answers with what they may do now. */
export function setPermissionOverride({
  adminId,
  ...body
}: SetPermissionOverrideRequest & { adminId: string }): Promise<EffectivePermissionsResponse> {
  return post(RBAC_ROUTES.setOverride(adminId), body, effectivePermissionsResponseSchema);
}

export function removePermissionOverride({
  adminId,
  ...body
}: RemovePermissionOverrideRequest & { adminId: string }): Promise<EffectivePermissionsResponse> {
  return post(RBAC_ROUTES.removeOverride(adminId), body, effectivePermissionsResponseSchema);
}

export function fetchEffectivePermissions(adminId: string): Promise<EffectivePermissionsResponse> {
  return authedGet(RBAC_ROUTES.effective(adminId), effectivePermissionsResponseSchema);
}

/** An operator removing ANOTHER administrator's two-step sign-in. */
export function resetAdminSecondFactor(input: {
  id: string;
  reason: string;
  stepUp: StepUpInput;
  idempotencyKey: string;
}): Promise<ResetAdminSecondFactorResponse> {
  const { id, ...body } = input;
  return post(
    ACCOUNT_SECURITY_ROUTES.adminSecondFactorReset(id),
    body,
    resetAdminSecondFactorResponseSchema,
  );
}

export function signOut(): Promise<LogoutResponse> {
  return post(AUTH_ROUTES.logout, {}, logoutResponseSchema);
}

/** Resolves the current session, or null when nobody is signed in. */
export async function fetchSession(): Promise<SessionResponse | null> {
  const response = await fetch(`${API_PREFIX}${AUTH_ROUTES.session}`, {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  const payload: unknown = await response.json().catch(() => null);

  if (response.status === 401) {
    // A 401 is not automatically "signed out". The server answers 401 both when
    // there is no valid session AND when the installation is paused — and in
    // the second case the cookie is deliberately left intact, so it works again
    // when the tenant restarts. Showing a sign-in form for that told an
    // operator to authenticate their way out of something authentication cannot
    // fix.
    const error = toApiError(response.status, payload);
    if (error.code === IDENTITY_ERROR_CODES.AUTH_TENANT_SUSPENDED) throw error;
    return null;
  }

  if (!response.ok) throw toApiError(response.status, payload);
  return sessionResponseSchema.parse(payload);
}

export async function fetchAdmins(): Promise<AdminListResponse> {
  const response = await fetch(`${API_PREFIX}${ADMIN_ROUTES.list}`, {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return adminListResponseSchema.parse(payload);
}

/** The role catalogue, for the checkboxes that assign them. */
export function fetchRoles(): Promise<RoleListResponse> {
  return authedGet(ADMIN_ROUTES.rolesCatalog, roleListResponseSchema);
}

/**
 * Create an administrator. The password leaves the browser once and is never read back.
 *
 * `idempotencyKey` is required by this function even though the schema makes it
 * optional, and the asymmetry is deliberate: the browser is the caller that
 * RETRIES. `mutations.retry` in `main.tsx` re-sends a write the server did not
 * answer, so a create that committed and lost its response comes back as
 * `ADMIN_USERNAME_TAKEN` and the operator is told it failed — for an account
 * that exists with the credential they just chose. A caller with no retry of its
 * own may omit the key; this one may not.
 */
export function createAdmin(input: {
  username: string;
  displayName: string;
  password: string;
  roleKeys: string[];
  idempotencyKey: string;
  telegramUserId?: string | null;
}): Promise<AdminSummary> {
  return post(ADMIN_ROUTES.create, input, adminSummarySchema);
}

export function setAdminStatus(input: {
  id: string;
  status: 'ACTIVE' | 'DISABLED';
  reason: string;
}): Promise<AdminSummary> {
  const { id, ...body } = input;
  return post(ADMIN_ROUTES.status(id), body, adminSummarySchema);
}

export function setAdminRoles(input: {
  id: string;
  roleKeys: string[];
  reason: string;
}): Promise<AdminSummary> {
  const { id, ...body } = input;
  return post(ADMIN_ROUTES.roles(id), body, adminSummarySchema);
}

/**
 * Set a new password for an administrator who is NOT the signed-in one.
 *
 * The response carries no credential — the administrator as anybody may see
 * them, and how many sessions the reset ended.
 */
/** The acting operator's own step-up: their password, and a code when their 2FA is on. */
export interface StepUpInput {
  password: string;
  code?: string;
  backupCode?: string;
}

export function resetAdminPassword(input: {
  id: string;
  newPassword: string;
  reason: string;
  stepUp: StepUpInput;
}): Promise<ResetAdminPasswordResponse> {
  const { id, ...body } = input;
  return post(ADMIN_ROUTES.password(id), body, resetAdminPasswordResponseSchema);
}

export function fetchAdminSessions(id: string): Promise<AdminSessionListResponse> {
  return authedGet(ADMIN_ROUTES.sessions(id), adminSessionListResponseSchema);
}

export function revokeAdminSessions(input: {
  id: string;
  reason: string;
}): Promise<RevokeAdminSessionsResponse> {
  const { id, ...body } = input;
  return post(ADMIN_ROUTES.revokeSessions(id), body, revokeAdminSessionsResponseSchema);
}

/** Connect (`telegramUserId`), replace, or remove (`null`) an administrator's Telegram binding. */
export function setAdminTelegramBinding(input: {
  id: string;
  telegramUserId: string | null;
  reason: string;
}): Promise<AdminSummary> {
  const { id, ...body } = input;
  return post(ADMIN_ROUTES.telegram(id), body, adminSummarySchema);
}

// ---------------------------------------------------------------------------
// The control plane
// ---------------------------------------------------------------------------

/** An authenticated GET that parses with the frozen schema. */
/**
 * An authenticated GET.
 *
 * `absolute` is for the health routes, which live outside `API_PREFIX` but are
 * no longer anonymous. `credentials: 'same-origin'` is explicit throughout: it
 * is the spec's default, and a default nobody wrote down is a default nobody
 * notices changing.
 */
async function authedGet<T>(
  path: string,
  schema: { parse: (v: unknown) => T },
  options: {
    signal?: AbortSignal | undefined;
    absolute?: boolean;
    cache?: RequestCache;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const finish = beginRead(path);
  let response: Response | undefined;
  let success = false;
  try {
    response = await fetch(options.absolute === true ? path : `${API_PREFIX}${path}`, {
      ...(options.cache === undefined ? {} : { cache: options.cache }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      credentials: 'same-origin',
      headers: { accept: 'application/json', ...options.headers },
    });
    const payload: unknown = await response.json().catch(() => null);
    options.signal?.throwIfAborted();
    if (!response.ok) throw toApiError(response.status, payload);
    const value = schema.parse(payload);
    success = true;
    return value;
  } finally {
    const aborted = options.signal?.aborted === true;
    finish?.(response, !success && !aborted, aborted);
  }
}

/**
 * A key for one SUBMISSION, minted when the submission begins.
 *
 * Every state-changing command takes one, so a retry after a dropped connection
 * produces one change rather than two. That only holds if the key survives the
 * retry: minting it inside the call meant every attempt carried a NEW key, and
 * an idempotency key that changes per attempt protects nothing at all. So the
 * callers mint it once and pass it as the mutation's VARIABLE, which react-query
 * hands back unchanged on a retry and on an offline-paused mutation's resume.
 *
 * `main.tsx` sets `mutations.retry`, without which there are no retries to
 * protect and this whole paragraph would be describing something unreachable —
 * which is what it was doing when it was first written.
 *
 * `randomUUID` is available in every browser this admin supports and in the test
 * environment.
 */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function fetchSettings(): Promise<SettingListResponse> {
  return authedGet(CONTROL_ROUTES.settings, settingListResponseSchema);
}

interface AppearanceWritePrecondition {
  readonly appearanceReviewSession?: string;
}

function appearanceReviewHeaders(reviewSession: string | undefined) {
  return reviewSession === undefined
    ? undefined
    : { [APPEARANCE_REVIEW_SESSION_HEADER]: reviewSession };
}

export function saveSetting(
  input: {
    key: string;
    value: unknown;
    expectedVersion: number | null;
    idempotencyKey: string;
  } & AppearanceWritePrecondition,
): Promise<SettingWriteResponse> {
  const { key, appearanceReviewSession, ...body } = input;
  return post(
    CONTROL_ROUTES.setting(key),
    body,
    settingWriteResponseSchema,
    appearanceReviewHeaders(appearanceReviewSession),
  );
}

/**
 * NEXA-OWNER-BATCH-1 PR-3: how many services the automatic deletion would remove in the next
 * day, per cause, with the stored settings. A server count; the page never derives it.
 */
export function fetchAutoDeletePreview(
  signal?: AbortSignal,
): Promise<ServiceAutoDeletePreviewResponse> {
  return authedGet(SERVICE_AUTO_DELETE_PREVIEW_ROUTE, serviceAutoDeletePreviewResponseSchema, {
    signal,
  });
}

export function fetchServiceLifecycle(input: ServiceLifecycleQuery) {
  const params = new URLSearchParams({ filter: input.filter });
  if (input.cursor) params.set('cursor', input.cursor);
  return authedGet(
    SERVICE_LIFECYCLE_ROUTES.list + '?' + params.toString(),
    serviceLifecyclePageSchema,
  );
}

export function retryServiceWarning(input: RetryServiceWarning) {
  return post(SERVICE_LIFECYCLE_ROUTES.retry, input, retryServiceWarningResultSchema);
}

export function fetchFeatureFlags(): Promise<FeatureFlagListResponse> {
  return authedGet(CONTROL_ROUTES.features, featureFlagListResponseSchema);
}

/**
 * A toggle is its state, the version it was built on and its idempotency key. No typed
 * key and no reason is sent (WP-A2), and the server records the actor on its own.
 */
export function saveFeatureFlag(input: {
  key: string;
  enabled: boolean;
  expectedVersion: number | null;
  idempotencyKey: string;
}): Promise<FeatureFlagWriteResponse> {
  const { key, ...body } = input;
  return post(CONTROL_ROUTES.feature(key), body, featureFlagWriteResponseSchema);
}

export function templatesQuery(selection: TemplateListQuery = {}) {
  const params = new URLSearchParams();
  if (selection.keys) params.set('keys', selection.keys.join(','));
  if (selection.group) params.set('group', selection.group);
  const suffix = params.size === 0 ? '' : '?' + params.toString();
  return {
    queryKey: suffix ? (['templates', selection] as const) : (['templates'] as const),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<TemplateListResponse> =>
      authedGet(CONTROL_ROUTES.templates + suffix, templateListResponseSchema, { signal }),
  };
}

export function fetchTemplateRevisions(key: string): Promise<TemplateRevisionListResponse> {
  return authedGet(CONTROL_ROUTES.templateRevisions(key), templateRevisionListResponseSchema);
}

export function saveTemplate(
  input: {
    key: string;
    body: string;
    expectedVersion: number | null;
    expectedRevision: number | null;
    idempotencyKey: string;
  } & AppearanceWritePrecondition,
): Promise<TemplateWriteResponse> {
  const { key, appearanceReviewSession, ...rest } = input;
  return post(
    CONTROL_ROUTES.template(key),
    rest,
    templateWriteResponseSchema,
    appearanceReviewHeaders(appearanceReviewSession),
  );
}

export function revertTemplate(input: {
  key: string;
  expectedVersion: number;
  expectedRevision: number;
  idempotencyKey: string;
}): Promise<TemplateWriteResponse> {
  const { key, ...rest } = input;
  return post(CONTROL_ROUTES.templateRevert(key), rest, templateWriteResponseSchema);
}

/**
 * Renders a body with sample values and stores nothing.
 *
 * The values are the ones the administrator typed into the preview fields. They
 * are never taken from their own account — which is the difference between this
 * and the legacy edit screen, where `{first_name}` renders as the viewer's own
 * name and saving that view stores it.
 */
export function previewTemplate(
  key: string,
  body: string,
  values: Record<string, string>,
): Promise<PreviewTemplateResponse> {
  return post(CONTROL_ROUTES.templatePreview(key), { body, values }, previewTemplateResponseSchema);
}

export function fetchOpsLog(
  query: {
    severity?: string;
    open?: boolean;
    /**
     * The `firstSeenAt` of the oldest row already shown; returns older ones.
     *
     * NOT `lastSeenAt`: every repeat occurrence rewrites that, so a row below
     * the cursor that recurs would jump above it and appear on no later page.
     */
    before?: string;
    /** Its id, which breaks ties when several rows share that timestamp. */
    beforeId?: string;
    /**
     * `MANAGEMENT` narrows to the codes that want a person's attention.
     *
     * Sent to the server rather than applied to the answer: filtering a page of
     * fifty rows down to two here would leave the cursor having already walked
     * past the other forty-eight, so paging would drop rows silently.
     */
    scope?: OperationalScope;
    /**
     * Sent EXPLICITLY, even when it matches the server default.
     *
     * `GET /ops-log` now answers with a `nextCursor`, which is what actually
     * decides whether an "older" page exists — the pager reads that, not the row
     * count. This is still sent explicitly because the server's default and the
     * page size the caller renders must be the SAME number: two spellings of
     * "50" would make the pager offer a page that is not there, or hide one that
     * is. The comment that used to sit here described the pre-cursor server and
     * told the next reader to compare lengths, which is the bug the cursor
     * replaced.
     */
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<OperationalEventListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.severity) params.set('severity', query.severity);
  if (query.open !== undefined) params.set('open', String(query.open));
  if (query.before) params.set('before', query.before);
  if (query.beforeId) params.set('beforeId', query.beforeId);
  if (query.scope) params.set('scope', query.scope);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${CONTROL_ROUTES.opsLog}?${suffix}` : CONTROL_ROUTES.opsLog,
    operationalEventListResponseSchema,
    { signal },
  );
}

export function fetchNotifications(
  query: {
    limit?: number;
    /** The `createdAt` of the oldest intent already shown; returns older ones. */
    before?: string;
    /** Its id, which breaks ties when several intents share that timestamp. */
    beforeId?: string;
    status?: NotificationStatus;
  } = {},
): Promise<NotificationListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.before) params.set('before', query.before);
  if (query.beforeId) params.set('beforeId', query.beforeId);
  if (query.status !== undefined) params.set('status', query.status);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${CONTROL_ROUTES.notifications}?${suffix}` : CONTROL_ROUTES.notifications,
    notificationListResponseSchema,
  );
}

export function fetchNotification(id: string): Promise<NotificationDetailResponse> {
  return authedGet(CONTROL_ROUTES.notification(id), notificationDetailResponseSchema);
}

export function sendTestNotification(
  idempotencyKey: string,
  target: 'OPERATIONS' | 'PAYMENTS' = 'OPERATIONS',
): Promise<SendTestNotificationResponse> {
  return post(
    CONTROL_ROUTES.notificationTest,
    // The operations test is sent exactly as before, with no target, so its key and
    // hash are the ones an earlier release knew.
    target === 'PAYMENTS' ? { idempotencyKey, target } : { idempotencyKey },
    sendTestNotificationResponseSchema,
  );
}

// ---------------------------------------------------------------------------
// Panels and providers
// ---------------------------------------------------------------------------

/**
 * The provider catalogue.
 *
 * Fetched rather than hardcoded, because a provider is CODE: its capabilities
 * come from the adapter's descriptor, and a copy of that list in the browser is
 * a copy that goes stale the release a capability is added. The picker on the
 * add-panel form is populated from this and from nothing else.
 */
export function fetchProviders(): Promise<ProviderListResponse> {
  return authedGet(PANEL_ROUTES.providers, providerListResponseSchema);
}

/**
 * One page of panels.
 *
 * `cursor` is opaque and is passed back exactly as received. Parsing it here
 * would make this client depend on an ordering the API has deliberately not
 * promised — and the server refuses a cursor it did not mint, so a "clever"
 * client-side cursor is a 400 rather than a subtle bug.
 *
 * That second half was FALSE when it was first written and is true now. The
 * server used to answer 200 with page one for any unreadable cursor, so a
 * client that truncated one looped silently — the exact subtle bug the sentence
 * promised could not happen. The owner resolved the inconsistency in favour of
 * refusing, `panelListQuerySchema` carries the rule, and
 * `panels-http.test.ts` pins it against eighteen malformed cursors — a count
 * that test asserts about its own fixture, because this sentence and the
 * falsification record once said thirteen while a fourteenth was added and the
 * commit message said fifteen. The fifteenth is year zero; the last three are
 * a real cursor with a character appended, inserted and padded, which the
 * decoder used to accept because base64url decoding skips what it cannot read.
 */
// --- Customers (Phase 4A) ---------------------------------------------------

/**
 * One page of customers.
 *
 * `telegramUserId` and `username` are separate parameters because they are separate
 * questions on the server: the first is an exact match and the second a prefix, and the
 * exact one needs `users.search` just as the prefix does. Sent only when non-empty, so
 * clearing a search box is the unfiltered list rather than a search for the empty string
 * — which the server would answer with every row while charging the search permission
 * for it.
 */
export function fetchCustomers(
  query: {
    purchaseFilter?: CustomerPurchaseFilter;
    limit?: number;
    sort?: CustomerSort;
    cursor?: string;
    telegramUserId?: string;
    username?: string;
    status?: CustomerStatus;
    q?: string;
    /** Program §8: a tag's id. A filter beside `status`, charged `users.view` alone. */
    tag?: string;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
  } = {},
  signal?: AbortSignal,
): Promise<CustomerListResponse> {
  const params = new URLSearchParams();
  if (query.purchaseFilter !== undefined)
    params.set('purchaseFilter', JSON.stringify(query.purchaseFilter));
  if (query.sort !== undefined) params.set('sort', query.sort);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.telegramUserId !== undefined && query.telegramUserId !== '') {
    params.set('telegramUserId', query.telegramUserId);
  }
  if (query.username !== undefined && query.username !== '') params.set('username', query.username);
  if (query.status !== undefined) params.set('status', query.status);
  /** The page's ONE free-text search (spec §10); the server decides what it is. */
  if (query.q !== undefined && query.q !== '') params.set('q', query.q);
  if (query.tag !== undefined && query.tag !== '') params.set('tag', query.tag);
  if (query.source !== undefined) params.set('source', query.source);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${CUSTOMER_ROUTES.list}?${suffix}` : CUSTOMER_ROUTES.list,
    customerListResponseSchema,
    { signal },
  );
}

/**
 * The top-bar search (R11 A1): customers, orders and services for one typed string. The server
 * returns only the kinds the signed-in operator may read; a kind that is absent is simply not
 * drawn. Read-only, so no idempotency key.
 */
export function fetchGlobalSearch(q: string, signal?: AbortSignal): Promise<GlobalSearchResponse> {
  return authedGet(
    `${GLOBAL_SEARCH_ROUTES.search}?${new URLSearchParams({ q }).toString()}`,
    globalSearchResponseSchema,
    { signal },
  );
}

export function fetchCustomer(id: string): Promise<CustomerResponse> {
  return authedGet(CUSTOMER_ROUTES.detail(id), customerResponseSchema);
}

/** The reason is REQUIRED (WP10G): a block without one is refused by the server. */
export function blockCustomer(input: {
  id: string;
  reason: string;
  idempotencyKey: string;
}): Promise<CustomerResponse> {
  const { id, ...body } = input;
  return post(CUSTOMER_ROUTES.block(id), body, customerResponseSchema);
}

export function unblockCustomer(input: {
  id: string;
  reason?: string;
  idempotencyKey: string;
}): Promise<CustomerResponse> {
  const { id, ...body } = input;
  return post(CUSTOMER_ROUTES.unblock(id), body, customerResponseSchema);
}

// --- Products and orders (Phase 4B) -----------------------------------------

/**
 * One page of products, for the OPERATOR's list.
 *
 * Not the customer catalogue: this returns withdrawn, unpriced and hidden products
 * too, because curating them is what the page is for. The catalogue's four predicates
 * live in `listCatalog` and are the bot's, not this surface's.
 */
export function fetchProducts(
  query: {
    limit?: number;
    cursor?: string;
    status?: ProductStatus;
    audience?: ProductAudience;
    title?: string;
    panelId?: string;
    /** A category id, or the literal `'none'` for the products filed under nothing. */
    categoryId?: string;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
    /** The current products or the import's historical archive; absent is both. */
    view?: ProductListView;
    /** Only what could be sold today: for a selector that configures future sales. */
    sellable?: true;
  } = {},
  signal?: AbortSignal,
): Promise<ProductListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.status !== undefined) params.set('status', query.status);
  if (query.audience !== undefined) params.set('audience', query.audience);
  if (query.source !== undefined) params.set('source', query.source);
  if (query.view !== undefined) params.set('view', query.view);
  if (query.sellable === true) params.set('sellable', 'true');
  // Omitted when empty, so clearing the box is the unfiltered list rather than a
  // search for the empty string.
  if (query.title !== undefined && query.title !== '') params.set('title', query.title);
  // Same emptiness rule as `title`, and the same reason `fetchServices` applies it to
  // its two ids: an empty string is not a filter, and the server validates this one as
  // a UUID rather than passing it to a `uuid` column.
  if (query.panelId !== undefined && query.panelId !== '') params.set('panelId', query.panelId);
  // Same emptiness rule. `'none'` is a real value here and passes through unchanged.
  if (query.categoryId !== undefined && query.categoryId !== '') {
    params.set('categoryId', query.categoryId);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${PRODUCT_ROUTES.list}?${suffix}` : PRODUCT_ROUTES.list,
    productListResponseSchema,
    { signal },
  );
}

export function fetchProduct(id: string): Promise<ProductResponse> {
  return authedGet(PRODUCT_ROUTES.detail(id), productResponseSchema);
}

/**
 * The write body for create and edit.
 *
 * One shape for both, because the set of mutable properties IS the set of writable
 * ones. `status` is absent: a product is created INACTIVE and becomes purchasable
 * through its own command, so one call cannot publish an unpriced plan.
 */
export interface ProductWriteInput {
  title: string;
  description: string | null;
  audience: ProductAudience;
  sortOrder: number;
  panelId: string | null;
  durationDays: number;
  /** GB with at most two decimals (WP21), or null for an explicit "no traffic limit". */
  trafficGb: string | null;
  deviceLimit: number | null;
  priceAmount: string | null;
  priceCurrency: CurrencyCode | null;
  /** Required by the contract; `null` files the product under no category. */
  categoryId: string | null;
  /**
   * Customer-facing display data (customer UX completion §C), in the operator's order.
   * Always sent: the write replaces the whole product, so a form that omitted them
   * would clear lists it never showed.
   */
  displayLocations: string[];
  displayFeatures: string[];
  serviceLocationLabel: string | null;
  idempotencyKey: string;
}

export function createProduct(input: ProductWriteInput): Promise<ProductResponse> {
  return post(PRODUCT_ROUTES.create, input, productResponseSchema);
}

/** Opens the ten-minute, single-use «send the description from Telegram» request for a product. */
export function openProductDescriptionCapture(input: {
  id: string;
  idempotencyKey: string;
}): Promise<ProductDescriptionCaptureResponse> {
  const { id, ...body } = input;
  return post(PRODUCT_ROUTES.descriptionCaptures(id), body, productDescriptionCaptureSchema);
}

/** One capture request's state; the page polls it until it is no longer OPEN. */
export function fetchProductDescriptionCapture(
  id: string,
  captureId: string,
): Promise<ProductDescriptionCaptureResponse> {
  return authedGet(
    PRODUCT_ROUTES.descriptionCapture(id, captureId),
    productDescriptionCaptureSchema,
  );
}

export function updateProduct(input: ProductWriteInput & { id: string }): Promise<ProductResponse> {
  const { id, ...body } = input;
  return post(PRODUCT_ROUTES.update(id), body, productResponseSchema);
}

export function activateProduct(input: {
  id: string;
  idempotencyKey: string;
}): Promise<ProductResponse> {
  const { id, ...body } = input;
  return post(PRODUCT_ROUTES.activate(id), body, productResponseSchema);
}

export function deactivateProduct(input: {
  id: string;
  idempotencyKey: string;
}): Promise<ProductResponse> {
  const { id, ...body } = input;
  return post(PRODUCT_ROUTES.deactivate(id), body, productResponseSchema);
}

// --- Product categories ------------------------------------------------------

/**
 * Every category, with its product count.
 *
 * Unpaged, and that is the server's decision rather than this client's: a category
 * list is a handful of rows an operator arranges by hand, and paging it would make
 * "move this to the top" a question about which page the top is on.
 */
export function fetchProductCategories(): Promise<ProductCategoryListResponse> {
  return authedGet(PRODUCT_CATEGORY_ROUTES.list, productCategoryListResponseSchema);
}

export interface ProductCategoryWriteInput {
  name: string;
  description: string | null;
  emoji: string | null;
  idempotencyKey: string;
}

export function createProductCategory(
  input: ProductCategoryWriteInput & { sortOrder: number },
): Promise<ProductCategoryResponse> {
  return post(PRODUCT_CATEGORY_ROUTES.create, input, productCategoryResponseSchema);
}

export function updateProductCategory(
  input: ProductCategoryWriteInput & { id: string },
): Promise<ProductCategoryResponse> {
  const { id, ...body } = input;
  return post(PRODUCT_CATEGORY_ROUTES.update(id), body, productCategoryResponseSchema);
}

/**
 * The four flag transitions, through one function.
 *
 * `which` names the ROUTE rather than a target state, because status and visibility are
 * independent — `docs/wp5-categories-audit.md` §6.3 — and a single `setEnabled(flag)`
 * would be the shape that eventually lets one of them be written as the other.
 */
export function transitionProductCategory(input: {
  id: string;
  which: 'activate' | 'deactivate' | 'show' | 'hide';
  idempotencyKey: string;
}): Promise<ProductCategoryResponse> {
  const { id, which, ...body } = input;
  return post(PRODUCT_CATEGORY_ROUTES[which](id), body, productCategoryResponseSchema);
}

/**
 * A whole new order for every category named.
 *
 * The server refuses a SHORT match rather than reordering what it recognises, so this
 * always sends the complete list as the operator now has it — a subset believed
 * complete would otherwise be half-applied under a success message.
 */
export function reorderProductCategories(input: {
  positions: readonly { id: string; sortOrder: number }[];
  idempotencyKey: string;
}): Promise<ProductCategoryListResponse> {
  return post(PRODUCT_CATEGORY_ROUTES.reorder, input, productCategoryListResponseSchema);
}

export function assignProductCategory(input: {
  categoryId: string;
  productId: string;
  idempotencyKey: string;
}): Promise<{ productId: string; categoryId: string }> {
  const { categoryId, ...body } = input;
  return post(
    PRODUCT_CATEGORY_ROUTES.assign(categoryId),
    body,
    productCategoryAssignedResponseSchema,
  );
}

/** Deletes a product, a package or a custom rate for good. Past purchases keep their own copy. */
export function deleteCatalogItem(input: {
  kind: 'product' | 'addon' | 'rate';
  id: string;
  idempotencyKey: string;
}): Promise<CatalogItemDeletedResponse> {
  const { kind, id, ...body } = input;
  const routes = {
    product: PRODUCT_ROUTES,
    addon: SERVICE_ADDON_ROUTES,
    rate: ADDON_RATE_ROUTES,
  };
  return del(routes[kind].remove(id), body, catalogItemDeletedResponseSchema);
}

/**
 * Deletes a category, and is REFUSED while it still holds products.
 *
 * The refusal carries the count in `details.productCount`, which is what the screen
 * renders — "this category still holds eleven products" is what an operator can act on
 * where "cannot delete" is not.
 */
export function deleteProductCategory(input: {
  id: string;
  idempotencyKey: string;
}): Promise<{ deleted: true }> {
  const { id, ...body } = input;
  return del(PRODUCT_CATEGORY_ROUTES.remove(id), body, categoryDeletedResponseSchema);
}

/**
 * One page of orders.
 *
 * Read only. There is no `cancelOrder`, `settleOrder` or `refundOrder` here for the
 * reason `orders.controller.ts` gives: every one of them depends on a payment record
 * this release does not have, and a client function for a route that does not exist is
 * how a button comes to be drawn for it.
 */
export function fetchOrders(
  query: {
    chronology?: 'newest' | 'oldest';
    limit?: number;
    cursor?: string;
    state?: OrderState;
    customerId?: string;
    productId?: string;
    q?: string;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
  } = {},
  signal?: AbortSignal,
): Promise<OrderListResponse> {
  const params = new URLSearchParams();
  if (query.chronology !== undefined) params.set('chronology', query.chronology);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.state !== undefined) params.set('state', query.state);
  if (query.source !== undefined) params.set('source', query.source);
  if (query.customerId !== undefined && query.customerId !== '') {
    params.set('customerId', query.customerId);
  }
  if (query.productId !== undefined && query.productId !== '') {
    params.set('productId', query.productId);
  }
  /** The page's ONE free-text search (spec §10); the server decides what it is. */
  if (query.q !== undefined && query.q !== '') params.set('q', query.q);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${ORDER_ROUTES.list}?${suffix}` : ORDER_ROUTES.list,
    orderListResponseSchema,
    { signal },
  );
}

export function fetchUnifiedOrders(
  query: {
    chronology?: 'newest' | 'oldest';
    limit?: number;
    cursor?: string;
    state?: OrderState;
    q?: string;
  },
  signal?: AbortSignal,
): Promise<UnifiedOrderListResponse> {
  const params = new URLSearchParams();
  if (query.chronology !== undefined) params.set('chronology', query.chronology);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.state !== undefined) params.set('state', query.state);
  if (query.q !== undefined && query.q !== '') params.set('q', query.q);
  const suffix = params.toString();
  return authedGet(
    suffix === '' ? ORDER_ROUTES.unified : `${ORDER_ROUTES.unified}?${suffix}`,
    unifiedOrderListResponseSchema,
    { signal },
  );
}

export function fetchOrder(id: string): Promise<OrderResponse> {
  return authedGet(ORDER_ROUTES.detail(id), orderResponseSchema);
}

/*
 * Wallet and payments (Phase 4C).
 *
 * What is NOT here, and would be the easiest thing to add by accident: no
 * `setWalletBalance`, no `editWalletEntry`, no `deleteWalletEntry`, and no
 * `createPayment`, `failPayment`, `cancelPayment`, `retryPayment` or `refundPayment`.
 * None of those routes exists, and a client function for a route that does not exist is
 * how a button comes to be drawn for it — the reason `fetchOrders` states for the same
 * absence one phase earlier.
 */
export function fetchWallet(customerId: string): Promise<WalletResponse> {
  return authedGet(WALLET_ROUTES.balance(customerId), walletResponseSchema);
}

export function fetchWalletEntries(
  customerId: string,
  query: {
    limit?: number;
    cursor?: string;
    importedCursor?: string;
    chronology?: 'newest' | 'oldest';
  } = {},
): Promise<WalletEntryListResponse> {
  const params = new URLSearchParams();
  if (query.chronology !== undefined) params.set('chronology', query.chronology);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.importedCursor !== undefined && query.importedCursor !== '') {
    params.set('importedCursor', query.importedCursor);
  }
  const suffix = params.toString();
  const base = WALLET_ROUTES.entries(customerId);
  return authedGet(suffix ? `${base}?${suffix}` : base, walletEntryListResponseSchema);
}

/**
 * An operator moving a customer's money by hand.
 *
 * `amount` is a decimal STRING in minor units, never a `number`: JSON has one numeric
 * type and it loses precision past 2^53. There is no `reason` parameter — the server
 * derives it from the direction, so a request cannot file a debit as a `PURCHASE`.
 */
export function adjustWallet(input: {
  customerId: string;
  idempotencyKey: string;
  direction: LedgerDirection;
  amount: string;
  currency: CurrencyCode;
  note: string;
  /** R4 A5: show the note to the customer as the reason of their adjustment message. */
  showNoteToCustomer: boolean;
}): Promise<WalletEntryResponse> {
  const { customerId, ...body } = input;
  return post(WALLET_ROUTES.adjust(customerId), body, walletEntryResponseSchema);
}

/**
 * The payment list's and the attention counts' window. `from` and `to` exist only for a
 * CUSTOM range — the server refuses them with any other, and refuses a CUSTOM range
 * without them — so they are sent with CUSTOM and never otherwise.
 */
function setPaymentWindow(
  params: URLSearchParams,
  query: { readonly range?: ReportRange; readonly from?: string; readonly to?: string },
): void {
  if (query.range === undefined) return;
  params.set('range', query.range);
  if (query.range === 'CUSTOM') {
    if (query.from !== undefined) params.set('from', query.from);
    if (query.to !== undefined) params.set('to', query.to);
  }
}

export function fetchPayments(
  query: {
    workspace?: 'active' | 'archived' | 'refund';
    chronology?: 'newest' | 'oldest';
    limit?: number;
    cursor?: string;
    state?: PaymentState;
    method?: PaymentMethod;
    customerId?: string;
    orderId?: string;
    reference?: string;
    disposition?: ReceiptDisposition;
    q?: string;
    /** The Payment Operations Center's facets (program §10). */
    queue?: PaymentOpsQueue;
    gateway?: PaymentGatewayProvider;
    range?: ReportRange;
    /** Tenant-calendar dates; sent only with `range: 'CUSTOM'`, as `reportParams` does. */
    from?: string;
    to?: string;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
  } = {},
  signal?: AbortSignal,
): Promise<PaymentListResponse> {
  const params = new URLSearchParams();
  if (query.workspace !== undefined) params.set('workspace', query.workspace);
  if (query.chronology !== undefined) params.set('chronology', query.chronology);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.state !== undefined) params.set('state', query.state);
  if (query.method !== undefined) params.set('method', query.method);
  if (query.source !== undefined) params.set('source', query.source);
  if (query.disposition !== undefined) params.set('disposition', query.disposition);
  if (query.customerId !== undefined && query.customerId !== '') {
    params.set('customerId', query.customerId);
  }
  if (query.orderId !== undefined && query.orderId !== '') params.set('orderId', query.orderId);
  if (query.reference !== undefined && query.reference !== '') {
    params.set('reference', query.reference);
  }
  /** The page's ONE free-text search (spec §10); the server decides what it is. */
  if (query.q !== undefined && query.q !== '') params.set('q', query.q);
  if (query.queue !== undefined) params.set('queue', query.queue);
  if (query.gateway !== undefined) params.set('gateway', query.gateway);
  setPaymentWindow(params, query);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${PAYMENT_ROUTES.list}?${suffix}` : PAYMENT_ROUTES.list,
    paymentListResponseSchema,
    { signal },
  );
}

/**
 * Services, as an operator reads them.
 *
 * The responses carry NO subscription URL, no subscription ref and no provider client
 * id — the server does not send them, and this client could not surface them if it
 * wanted to. See `serviceSummarySchema`: a credential travels one way, and a list is
 * the worst place to break that.
 */
export function fetchServices(
  query: {
    chronology?: 'newest' | 'oldest';
    limit?: number;
    cursor?: string;
    state?: ServiceState;
    deliveryState?: ServiceDeliveryState;
    customerId?: string;
    orderId?: string;
    panelId?: string;
    providerUsername?: string;
    q?: string;
    /** Program §13: the workspace's product, location and expiry filters. */
    productId?: string;
    locationKey?: string;
    expiringWithinHours?: number;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
    /** Track 3 §3: the lifecycle tab. Absent is ALL, the server's default. */
    lifecycle?: ServiceListLifecycle;
  } = {},
  signal?: AbortSignal,
): Promise<ServiceListResponse> {
  const params = new URLSearchParams();
  if (query.chronology !== undefined) params.set('chronology', query.chronology);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.lifecycle !== undefined) params.set('lifecycle', query.lifecycle);
  if (query.state !== undefined) params.set('state', query.state);
  if (query.deliveryState !== undefined) params.set('deliveryState', query.deliveryState);
  if (query.source !== undefined) params.set('source', query.source);
  if (query.customerId !== undefined && query.customerId !== '') {
    params.set('customerId', query.customerId);
  }
  /*
   * The order that bought it. One row at most, which is the whole point: the order
   * page asks "what did this order produce" and gets an answer rather than a guess.
   */
  if (query.orderId !== undefined && query.orderId !== '') params.set('orderId', query.orderId);
  if (query.panelId !== undefined && query.panelId !== '') params.set('panelId', query.panelId);
  /*
   * The account name, sent RAW and canonicalised by the server.
   *
   * Not lowercased here: `providerUsernameLookupSchema` folds and validates it, and a
   * client that folded it first would be a second opinion about what a username is —
   * the one `ServiceSearch` names. An empty string is not a filter, the same rule the
   * two ids above apply.
   */
  if (query.providerUsername !== undefined && query.providerUsername !== '') {
    params.set('providerUsername', query.providerUsername);
  }
  /** The page's ONE free-text search (spec §10); the server decides what it is. */
  if (query.q !== undefined && query.q !== '') params.set('q', query.q);
  if (query.productId !== undefined && query.productId !== '') {
    params.set('productId', query.productId);
  }
  if (query.locationKey !== undefined && query.locationKey !== '') {
    params.set('locationKey', query.locationKey);
  }
  if (query.expiringWithinHours !== undefined) {
    params.set('expiringWithinHours', String(query.expiringWithinHours));
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${SERVICE_ROUTES.list}?${suffix}` : SERVICE_ROUTES.list,
    serviceListResponseSchema,
    { signal },
  );
}

export function fetchService(id: string): Promise<ServiceResponse> {
  return authedGet(SERVICE_ROUTES.detail(id), serviceResponseSchema);
}

/** What has been attempted on one service. Bounded by the server, newest first. */
export function fetchServiceOperations(id: string): Promise<ServiceOperationsResponse> {
  return authedGet(SERVICE_ROUTES.operations(id), serviceOperationsResponseSchema);
}

/**
 * The path each operator action POSTs to, taken from the frozen route table.
 *
 * A table rather than seven functions, because the seven differ in exactly one thing
 * that matters to this layer — terminate carries a phrase — and writing them out
 * separately would be seven chances to point a label at the wrong URL. The server
 * charges a different permission for terminate; that is its business, not the client's.
 */
/**
 * The actions that take nothing but a key (and terminate's phrase). Program §13's grant and
 * move carry input of their own and have their own functions below.
 */
export type ServiceSimpleAction = Exclude<
  ServiceOperatorAction,
  'ADD_TRAFFIC' | 'ADD_TIME' | 'CHANGE_LOCATION'
>;

const SERVICE_ACTION_PATHS: Readonly<Record<ServiceSimpleAction, (id: string) => string>> = {
  SYNC_USAGE: SERVICE_ROUTES.syncUsage,
  RESEND_CONFIG: SERVICE_ROUTES.resend,
  RETRY_PROVISION: SERVICE_ROUTES.retryProvision,
  RECONCILE: SERVICE_ROUTES.reconcile,
  SUSPEND: SERVICE_ROUTES.suspend,
  RESUME: SERVICE_ROUTES.resume,
  TERMINATE: SERVICE_ROUTES.terminate,
  ROTATE_LINK: SERVICE_ROUTES.rotateLink,
};

/**
 * Takes one action on one service.
 *
 * The response carries the service as it NOW is and the operation that was planned, so
 * the caller can redraw from it without a second round trip — and must, because the
 * action list in that response is the only truthful one after a write.
 *
 * `TERMINATE` is the only action that takes more than a key. The phrase is validated
 * again by the server, in full and after trimming, so sending it from here is not the
 * confirmation — the person typing it is.
 */
export function actOnService(input: {
  id: string;
  action: ServiceSimpleAction;
  idempotencyKey: string;
  confirm?: string;
}): Promise<ServiceActionResponse> {
  const body =
    input.action === 'TERMINATE'
      ? { idempotencyKey: input.idempotencyKey, confirm: input.confirm ?? '' }
      : { idempotencyKey: input.idempotencyKey };
  return post(SERVICE_ACTION_PATHS[input.action](input.id), body, serviceActionResponseSchema);
}

/** Program §13: an operator's free traffic or time grant to one service. */
export function grantService(
  id: string,
  body: ServiceGrantRequest,
): Promise<ServiceActionResponse> {
  return post(SERVICE_ROUTES.grant(id), body, serviceActionResponseSchema);
}

/** Program §13: where an operator may move this service. */
export function fetchServiceLocationTargets(id: string): Promise<ServiceLocationTargetsResponse> {
  return authedGet(SERVICE_ROUTES.locationTargets(id), serviceLocationTargetsResponseSchema);
}

/** Program §13: an operator's move of one service to another configured location. */
export function changeServiceLocation(
  id: string,
  body: { idempotencyKey: string; locationId: string; reason: string },
): Promise<ServiceActionResponse> {
  return post(SERVICE_ROUTES.changeLocation(id), body, serviceActionResponseSchema);
}

/**
 * The compensation list (Payment File 02 §21, D7): every automatic wallet refund of an
 * order that could not be delivered. Read-only — a compensation is automatic, and there
 * is no route that makes or changes one. Keyset-paged by the server's opaque cursor.
 */
export function fetchCompensations(
  query: { limit?: number; cursor?: string } = {},
): Promise<CompensationListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${COMPENSATION_ROUTES.list}?${suffix}` : COMPENSATION_ROUTES.list,
    compensationListResponseSchema,
  );
}

export function fetchPayment(id: string): Promise<PaymentResponse> {
  return authedGet(PAYMENT_ROUTES.detail(id), paymentResponseSchema);
}

/**
 * One payment's history (WP17). Behind `payments.view` on the server, which also withholds —
 * and names — the receipt, refund and wallet sections the viewer may not see.
 */
/**
 * The Payment Operations Center's queue counts per gateway (program §10), over the same
 * created-at range the list is filtered by. Absent range: every payment.
 */
export function fetchPaymentAttention(
  query: { range?: ReportRange; from?: string; to?: string } = {},
): Promise<PaymentAttentionResponse> {
  const params = new URLSearchParams();
  setPaymentWindow(params, query);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${PAYMENT_OPS_ROUTES.attention}?${suffix}` : PAYMENT_OPS_ROUTES.attention,
    paymentAttentionResponseSchema,
  );
}

export function fetchPaymentTimeline(id: string): Promise<PaymentTimelineResponse> {
  return authedGet(PAYMENT_ROUTES.timeline(id), paymentTimelineResponseSchema);
}

/**
 * Resolve an `UNKNOWN` gateway payment (TonPays Telegram audit §9.6.4), under
 * `payments.reconcile`. The server re-decides `to` against the provider's RECORDED answer
 * and refuses what that answer does not show — this is not a card-to-card confirm.
 */
export function reconcilePayment(input: {
  paymentId: string;
  idempotencyKey: string;
  to: 'CONFIRMED' | 'FAILED';
  note?: string;
}): Promise<PaymentResponse> {
  const { paymentId, ...body } = input;
  return post(PAYMENT_ROUTES.reconcile(paymentId), body, paymentResponseSchema);
}

/**
 * NEXA-OWNER-BATCH-1 PR-5: an operator's decision on a late completion — «تحویل سرویس»
 * (`DELIVER`) or «به کیف پول» (`WALLET`), under `payments.reconcile`. The server decides again
 * under the payment's lock and does either at most once per payment.
 */
export function decideLatePayment(input: {
  paymentId: string;
  idempotencyKey: string;
  choice: 'DELIVER' | 'WALLET';
}): Promise<PaymentResponse> {
  const { paymentId, ...body } = input;
  return post(
    PAYMENT_ROUTES.lateDecision(paymentId),
    { ...body, confirm: true },
    paymentResponseSchema,
  );
}

/**
 * R12 F3 item 8: the three dispositions of a card-to-card receipt — the same application
 * methods the Telegram panel calls, behind `receipts.review` (the credit also
 * `users.wallet.credit`). Each answers the payment as it now stands.
 */
export function approveReceipt(input: {
  paymentId: string;
  idempotencyKey: string;
  note?: string;
}): Promise<PaymentResponse> {
  const { paymentId, ...rest } = input;
  return post(
    PAYMENT_ROUTES.receiptApprove(paymentId),
    { ...rest, confirm: true },
    paymentResponseSchema,
  );
}

export function rejectReceipt(input: {
  paymentId: string;
  idempotencyKey: string;
  reason: string;
}): Promise<PaymentResponse> {
  const { paymentId, ...rest } = input;
  return post(PAYMENT_ROUTES.receiptReject(paymentId), rest, paymentResponseSchema);
}

export function creditReceipt(input: {
  paymentId: string;
  idempotencyKey: string;
  amountMinor: string;
  note?: string;
}): Promise<PaymentResponse> {
  const { paymentId, ...rest } = input;
  return post(
    PAYMENT_ROUTES.receiptCredit(paymentId),
    { ...rest, confirm: true },
    paymentResponseSchema,
  );
}

/** Bring the next provider inquiry of an `UNKNOWN` gateway payment forward. */
export function operatePayment(id: string, input: PaymentOperationRequest) {
  return post(PAYMENT_ROUTES.operate(id), input, paymentReinquireResponseSchema);
}

export function reinquirePayment(input: {
  paymentId: string;
  idempotencyKey: string;
}): Promise<PaymentReinquireResponse> {
  return post(
    PAYMENT_ROUTES.reinquire(input.paymentId),
    { idempotencyKey: input.idempotencyKey },
    paymentReinquireResponseSchema,
  );
}

/** What the customer sent against one payment. Behind `receipts.view` on the server. */
export function fetchPaymentReceipts(id: string): Promise<PaymentReceiptListResponse> {
  return authedGet(PAYMENT_ROUTES.receipts(id), paymentReceiptListResponseSchema);
}

/**
 * One receipt's bytes, as a Blob this tab owns.
 *
 * A fetch rather than the anchor a backup archive uses, and the difference is the
 * response: the API serves these as `application/octet-stream` with `nosniff` and
 * `attachment`, deliberately, so that a customer's «receipt» that is really an SVG or
 * an HTML document cannot execute on the admin origin. An anchor would therefore only
 * ever download. Reading the bytes here and deciding the type from what the record
 * SAYS it is — never from the bytes, never from the response — is what lets an image
 * be shown while a document stays a download.
 *
 * Buffering in the tab is bounded by `PAYMENT_RECEIPT_MAX_BYTES`, which the API
 * enforces on both sides of its own fetch.
 */
export async function fetchPaymentReceiptBytes(
  paymentId: string,
  receiptId: string,
): Promise<Blob> {
  const response = await fetch(
    `${API_PREFIX}${PAYMENT_ROUTES.receiptContent(paymentId, receiptId)}`,
    { credentials: 'same-origin', headers: { accept: 'application/octet-stream' } },
  );
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toApiError(response.status, payload);
  }
  return response.blob();
}

/**
 * Confirming that an out-of-band transfer arrived.
 *
 * A NOTE and nothing else. There is no amount here and no currency: a confirmation
 * records that money the payment already names arrived, and an operator able to restate
 * the figure at approval time is an operator able to approve a different payment from
 * the one the customer made.
 */
// --- Service add-ons (WP-A5: the extra users / devices rate) -------------------

/** One page of add-ons, optionally of one kind. The server authorizes on `catalog.view`. */
export function fetchServiceAddons(
  query: {
    limit?: number;
    cursor?: string;
    kind?: ServiceAddonKind;
    status?: ServiceAddonStatus;
  } = {},
): Promise<ServiceAddonListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.kind !== undefined) params.set('kind', query.kind);
  if (query.status !== undefined) params.set('status', query.status);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${SERVICE_ADDON_ROUTES.list}?${suffix}` : SERVICE_ADDON_ROUTES.list,
    serviceAddonListResponseSchema,
  );
}

/**
 * The write body for create and edit. One shape, as for products: the kind is written on
 * create and ignored by an edit, which checks the amount against the kind the row has.
 */
export interface ServiceAddonWriteInput {
  kind: ServiceAddonKind;
  title: string;
  sortOrder: number;
  trafficGb: string | null;
  durationDays: number | null;
  maxQuantity: number | null;
  panelId: string | null;
  productId: string | null;
  priceAmount: string | null;
  priceCurrency: CurrencyCode | null;
  /** CREATE only: offer it at once. The server defaults to true; an edit ignores it. */
  active?: boolean;
  idempotencyKey: string;
}

/** W01: the per-GB and per-day rates behind an amount of the customer's own choosing. */
export function fetchAddonRates(): Promise<AddonRateListResponse> {
  return authedGet(ADDON_RATE_ROUTES.list, addonRateListSchema);
}

export function saveAddonRate(input: SaveAddonRateRequest): Promise<AddonRate> {
  return post(ADDON_RATE_ROUTES.save, input, addonRateSchema);
}

export function createServiceAddon(input: ServiceAddonWriteInput): Promise<ServiceAddonResponse> {
  return post(SERVICE_ADDON_ROUTES.create, input, serviceAddonResponseSchema);
}

export function updateServiceAddon(
  input: ServiceAddonWriteInput & { id: string },
): Promise<ServiceAddonResponse> {
  const { id, ...body } = input;
  return post(SERVICE_ADDON_ROUTES.update(id), body, serviceAddonResponseSchema);
}

/** Offers or withdraws one add-on. An unpriced one cannot be offered; the server says so. */
export function setServiceAddonActive(input: {
  id: string;
  active: boolean;
  idempotencyKey: string;
}): Promise<ServiceAddonResponse> {
  const route = input.active
    ? SERVICE_ADDON_ROUTES.activate(input.id)
    : SERVICE_ADDON_ROUTES.deactivate(input.id);
  return post(route, { idempotencyKey: input.idempotencyKey }, serviceAddonResponseSchema);
}

// --- Service locations (WP-A6: the location change) --------------------------------

/** Every configured location of the tenant. The server authorizes on `catalog.view`. */
export function fetchServiceLocations(): Promise<ServiceLocationListResponse> {
  return authedGet(SERVICE_LOCATION_ROUTES.list, serviceLocationListResponseSchema);
}

/** The write body for create and edit: one shape, every term stated. */
export interface ServiceLocationWriteInput {
  panelId: string;
  productId: string | null;
  locationKey: string;
  label: string;
  initial: boolean;
  enabled: boolean;
  priceAmount: string | null;
  priceCurrency: CurrencyCode | null;
  cooldownHours: number | null;
  maxChanges: number | null;
  periodDays: number | null;
  sortOrder: number;
  idempotencyKey: string;
}

export function createServiceLocation(
  input: ServiceLocationWriteInput,
): Promise<ServiceLocationResponse> {
  return post(SERVICE_LOCATION_ROUTES.create, input, serviceLocationResponseSchema);
}

export function updateServiceLocation(
  input: ServiceLocationWriteInput & { id: string },
): Promise<ServiceLocationResponse> {
  const { id, ...body } = input;
  return post(SERVICE_LOCATION_ROUTES.update(id), body, serviceLocationResponseSchema);
}

/** Deletes a location nothing was quoted from; one in use is refused by the server. */
export function deleteServiceLocation(input: {
  id: string;
  idempotencyKey: string;
}): Promise<ServiceLocationDeleteResponse> {
  return post(
    SERVICE_LOCATION_ROUTES.remove(input.id),
    { idempotencyKey: input.idempotencyKey },
    serviceLocationDeleteResponseSchema,
  );
}

/**
 * The manual-transfer destinations, all of them, with no cursor.
 *
 * The one list in this client that does not page. `PAYMENT_ACCOUNT_MAX_PER_TENANT`
 * makes it complete by construction, which a configuration screen needs and a paginated
 * one cannot promise.
 */
export function fetchPaymentAccounts(): Promise<PaymentAccountListResponse> {
  return authedGet(PAYMENT_ACCOUNT_ROUTES.list, paymentAccountListResponseSchema);
}

/**
 * Adds a destination.
 *
 * The card number and the Sheba are sent as the operator typed them — separators,
 * Persian digits and all. Normalisation happens on the SERVER, inside
 * `paymentAccountInputSchema`, so that what is stored and what is frozen onto a payment
 * are one representation decided in one place. A browser that normalised first would be
 * a second opinion about what a card number is, and the one nobody tests.
 */
export function createPaymentAccount(input: {
  idempotencyKey: string;
  label: string;
  bankName: string;
  holderName: string;
  cardNumber: string;
  iban: string | null;
  sortOrder: number;
  enabled: boolean;
  makeDefault: boolean;
}): Promise<PaymentAccountResponse> {
  return post(PAYMENT_ACCOUNT_ROUTES.create, input, paymentAccountResponseSchema);
}

/** Corrects the fields. It cannot enable, disable or promote — those are their own calls. */
export function updatePaymentAccount(input: {
  id: string;
  idempotencyKey: string;
  label: string;
  bankName: string;
  holderName: string;
  cardNumber: string;
  iban: string | null;
  sortOrder: number;
}): Promise<PaymentAccountResponse> {
  const { id, ...body } = input;
  return post(PAYMENT_ACCOUNT_ROUTES.update(id), body, paymentAccountResponseSchema);
}

/** Stops or resumes using one account. Disabling the default is refused by the server. */
export function setPaymentAccountEnabled(input: {
  id: string;
  idempotencyKey: string;
  enabled: boolean;
}): Promise<PaymentAccountResponse> {
  const { id, ...body } = input;
  return post(PAYMENT_ACCOUNT_ROUTES.enabled(id), body, paymentAccountResponseSchema);
}

/** Moves the destination new payments are issued against. Issued ones do not move. */
export function setDefaultPaymentAccount(input: {
  id: string;
  idempotencyKey: string;
}): Promise<PaymentAccountResponse> {
  const { id, ...body } = input;
  return post(PAYMENT_ACCOUNT_ROUTES.makeDefault(id), body, paymentAccountResponseSchema);
}

/**
 * The payment routes, with the denomination their bounds are in.
 *
 * The currency arrives WITH the list rather than from a second call, because a bound
 * rendered in the wrong denomination is a number an operator would act on.
 */
/** Gateway Health (program §11): every route's recorded health over a created-at range. */
export function fetchGatewayHealth(
  query: { range?: ReportRange } = {},
): Promise<GatewayHealthResponse> {
  const params = new URLSearchParams();
  if (query.range !== undefined) params.set('range', query.range);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${GATEWAY_HEALTH_ROUTES.list}?${suffix}` : GATEWAY_HEALTH_ROUTES.list,
    gatewayHealthResponseSchema,
  );
}

export function fetchTetraPayConsole(): Promise<TetraPayConsole> {
  return authedGet(TETRAPAY_ADMIN_ROUTES.console, tetraPayConsoleSchema);
}

export function setTetraPaySettings(input: {
  environment: TetraPayEnvironment;
  perPaymentWebhook: boolean;
  idempotencyKey: string;
}): Promise<TetraPayConsole> {
  return post(TETRAPAY_ADMIN_ROUTES.settings, input, tetraPayConsoleSchema);
}

export function createTetraPaySandbox(input: {
  purpose: TetraPaySandboxAttemptView['purpose'];
  amountRial: string;
  botInstanceId: string;
  allowPartial: boolean;
  idempotencyKey: string;
}): Promise<TetraPaySandboxAttemptView> {
  return post(TETRAPAY_ADMIN_ROUTES.sandbox, input, tetraPaySandboxAttemptViewSchema);
}

export function readTetraPaySandbox(
  id: string,
  operation: 'status' | 'verify',
): Promise<TetraPaySandboxAttemptView> {
  return post(
    TETRAPAY_ADMIN_ROUTES.sandboxRead(id),
    { operation },
    tetraPaySandboxAttemptViewSchema,
  );
}

export function readTetraPayProduction(id: string) {
  return authedGet(TETRAPAY_ADMIN_ROUTES.productionStatus(id), tetraPayStatusResponseSchema);
}

export function decideTetraPaySandbox(
  id: string,
  decision: TetraPayPartialDecision,
  idempotencyKey: string,
) {
  return post(
    TETRAPAY_ADMIN_ROUTES.sandboxPartial(id),
    { decision, idempotencyKey },
    tetraPaySandboxAttemptViewSchema,
  );
}

export function decideTetraPayProduction(
  id: string,
  decision: TetraPayPartialDecision,
  idempotencyKey: string,
) {
  return post(
    TETRAPAY_ADMIN_ROUTES.productionPartial(id),
    { decision, idempotencyKey },
    tetraPayConsoleSchema,
  );
}

export function fetchDigitalPaymentRoutes() {
  return authedGet(DIGITAL_PAYMENT_ROUTES.settings, digitalRouteListSchema);
}

export function saveDigitalPaymentRoute(input: UpdateDigitalRouteRequest) {
  return post(DIGITAL_PAYMENT_ROUTES.settings, input, updateDigitalRouteResponseSchema);
}

const financialQuery = (filters: DigitalFinancialFilters, cursor: string | null): string => {
  const params = new URLSearchParams();
  for (const [field, value] of Object.entries(filters)) {
    if (value !== undefined) params.set(field, String(value));
  }
  if (cursor !== null) params.set('cursor', cursor);
  return params.size === 0 ? '' : `?${params.toString()}`;
};

export function fetchDigitalPayments(cursor: string | null, filters: DigitalFinancialFilters = {}) {
  return authedGet(
    DIGITAL_PAYMENT_ROUTES.payments + financialQuery(filters, cursor),
    digitalPaymentPageSchema,
  );
}

export function fetchDigitalReceipts(cursor: string | null, filters: DigitalFinancialFilters = {}) {
  return authedGet(
    DIGITAL_PAYMENT_ROUTES.receipts + financialQuery(filters, cursor),
    digitalReceiptPageSchema,
  );
}

/** The filtered list as a CSV file. */
export const digitalFinancialExportUrl = (
  kind: 'payments' | 'receipts',
  filters: DigitalFinancialFilters,
): string =>
  API_PREFIX +
  (kind === 'payments'
    ? DIGITAL_PAYMENT_ROUTES.paymentsExport
    : DIGITAL_PAYMENT_ROUTES.receiptsExport) +
  financialQuery(filters, null);

export function setDigitalGatewaySecret(input: SetDigitalGatewaySecretRequest) {
  return post(DIGITAL_PAYMENT_ROUTES.secret, input, setDigitalGatewaySecretResponseSchema);
}

export function checkDigitalGateway(provider: DigitalPaymentMethod) {
  return post(DIGITAL_PAYMENT_ROUTES.check, { provider }, checkDigitalGatewayResponseSchema);
}

export function reviewDigitalTransfer(input: DigitalTransferReviewRequest) {
  return post(DIGITAL_PAYMENT_ROUTES.reviewReceipt, input, digitalTransferReviewResponseSchema);
}

export function fetchManualDeliveries(
  state: DigitalManualListQuery['state'],
  cursor: string | null,
) {
  const params = new URLSearchParams({ state, ...(cursor === null ? {} : { cursor }) });
  return authedGet(
    `${DIGITAL_MANUAL_FULFILLMENT_ROUTES.list}?${params.toString()}`,
    digitalManualListSchema,
  );
}

export function fetchManualDelivery(id: string) {
  return authedGet(
    DIGITAL_MANUAL_FULFILLMENT_ROUTES.detail.replace(':stepId', encodeURIComponent(id)),
    digitalManualDetailSchema,
  );
}

export function commandManualDelivery(id: string, command: DigitalManualCommand) {
  return post(
    DIGITAL_MANUAL_FULFILLMENT_ROUTES.command.replace(':stepId', encodeURIComponent(id)),
    command,
    digitalManualStatusSchema,
  );
}

export function fetchDigitalRefundRequests(
  state: DigitalRefundRequestState | null,
  cursor: string | null,
) {
  const params = new URLSearchParams({
    ...(state === null ? {} : { state }),
    ...(cursor === null ? {} : { cursor }),
  });
  return authedGet(
    `${DIGITAL_REFUND_REQUEST_ROUTES.list}?${params.toString()}`,
    digitalRefundRequestListSchema,
  );
}

export function decideDigitalRefundRequest(input: {
  requestId: string;
  decision: 'ACCEPT' | 'DECLINE';
  note?: string;
  idempotencyKey: string;
}) {
  return post(DIGITAL_REFUND_REQUEST_ROUTES.decide, input, digitalRefundDecidedSchema);
}

export function fetchDigitalOrderRefund(orderId: string) {
  return authedGet(
    DIGITAL_REFUND_REQUEST_ROUTES.order.replace(':id', encodeURIComponent(orderId)),
    digitalOrderRefundSchema,
  );
}

export function recordDigitalRefund(input: {
  orderId: string;
  externalReference?: string;
  note: string;
  idempotencyKey: string;
}) {
  return post(DIGITAL_REFUND_REQUEST_ROUTES.record, input, digitalRefundRecordedSchema);
}

export function compensateDigitalStarsRefund(input: {
  orderId: string;
  providerRefundId: string;
  note: string;
  idempotencyKey: string;
}) {
  return post(DIGITAL_REFUND_REQUEST_ROUTES.compensateStars, input, digitalRefundRecordedSchema);
}

export function planDigitalStarsRefund(input: { orderId: string; idempotencyKey: string }) {
  return post(DIGITAL_PAYMENT_ROUTES.refundPlan, input, digitalRefundPlanResultSchema);
}

export function dispatchDigitalStarsRefund(input: DigitalRefundAttemptRequest) {
  return post(DIGITAL_PAYMENT_ROUTES.refundDispatch, input, digitalRefundCommandResultSchema);
}

/** Asks Telegram what became of an attempt already sent. Nothing is sent again. */
export function reconcileDigitalStarsRefund(input: DigitalRefundAttemptRequest) {
  return post(DIGITAL_PAYMENT_ROUTES.refundReconcile, input, digitalRefundCommandResultSchema);
}

export function fetchDigitalStarsRefund(refundId: string) {
  return authedGet(
    DIGITAL_PAYMENT_ROUTES.refundStatus.replace(':refundId', encodeURIComponent(refundId)),
    digitalRefundStatusSchema,
  );
}

export function fetchPaymentGateways(): Promise<PaymentGatewayListResponse> {
  return authedGet(PAYMENT_GATEWAY_ROUTES.list, paymentGatewayListResponseSchema);
}

/**
 * Replaces one route's configuration.
 *
 * The amounts are sent as decimal STRINGS of minor units, and the browser does not
 * compute them: JSON has no bigint, and a `number` here is the float the money model
 * refuses — silently, above 2^53. The RULES (a maximum below the minimum, payment-count
 * bounds that cross) are checked on the server, inside `paymentGatewayConfigSchema`, so
 * this client cannot hold a second opinion about what a valid route is.
 *
 * It cannot switch a route on or off. That is the call below, so that "I changed the
 * limits" and "I stopped accepting this route" are two different audit rows.
 */
export function updatePaymentGateway(
  input: UpdatePaymentGatewayRequest & { readonly provider: string },
): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.update(provider), body, paymentGatewayResponseSchema);
}

/** Changes the availability of one route for future payments. */
export function setPaymentGatewayStatus(
  input: SetPaymentGatewayStatusRequest & { provider: string },
): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.status(provider), body, paymentGatewayResponseSchema);
}

/**
 * Replaces a route's API key (WP11A). Write-only: the answer is the route's view, whose
 * `credential.setAt` says a key is stored and never what it is. The key is sent once, in
 * the body of this request, and this client keeps no copy of it.
 */
export function setPaymentGatewayCredential(input: {
  provider: string;
  idempotencyKey: string;
  apiKey: string;
  confirmOpenObligations?: true;
}): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.credential(provider), body, paymentGatewayResponseSchema);
}

/** Replaces a signed route's webhook secret (NOWPayments' IPN secret). Write-only. */
export function setPaymentGatewayWebhookSecret(input: {
  provider: string;
  idempotencyKey: string;
  secret: string;
}): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.webhookSecret(provider), body, paymentGatewayResponseSchema);
}

/** Replaces a route's separate verify key (CentralPay). Write-only. */
export function setPaymentGatewayVerifyKey(input: {
  provider: string;
  idempotencyKey: string;
  verifyKey: string;
}): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.verifyKey(provider), body, paymentGatewayResponseSchema);
}

/**
 * Round 10 C1: points the custom gateway at its bridge — the https base URL and the callback IP
 * allow-list. Refused by the server while the route is switched on.
 */
export function setPaymentGatewayEndpoint(input: {
  provider: string;
  idempotencyKey: string;
  baseUrl: string;
  ipAllowlist: readonly string[];
}): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.endpoint(provider), body, paymentGatewayResponseSchema);
}

/** The operator's read-only credential check; the answer carries the route's last check. */
export function checkPaymentGatewayCredential(input: {
  provider: string;
  idempotencyKey: string;
}): Promise<PaymentGatewayResponse> {
  const { provider, ...body } = input;
  return post(PAYMENT_GATEWAY_ROUTES.check(provider), body, paymentGatewayResponseSchema);
}

/**
 * The central exchange rate's status (package FX): the feature's state, the sources,
 * the quote in force and its freshness, and the Stars route's mode and figures. Every
 * figure is a decimal string; this client computes nothing with it.
 */
export function fetchFxStatus(): Promise<FxStatusResponse> {
  return authedGet(FX_ROUTES.status, fxStatusResponseSchema);
}

/**
 * An operator's manual refresh: dials the primary and then the fallback NOW and answers
 * with what it did and the status afterwards. Not a keyed command — like a panel's
 * connection test, its answer is the sources' and a replay could not repeat it.
 */
export function refreshFx(): Promise<FxRefreshResponse> {
  return post(FX_ROUTES.refresh, {}, fxRefreshResponseSchema);
}

/**
 * The tenant's FAQ (customer UX completion §J): every entry, whatever its status, in the
 * customer's order. The first list of a fresh tenant is what copies the nine defaults in.
 */
export function fetchSupportFaqs(): Promise<SupportFaqListResponse> {
  return authedGet(SUPPORT_FAQ_ROUTES.list, supportFaqListSchema);
}

export function createSupportFaq(input: {
  idempotencyKey: string;
  question: string;
  answer: string;
  sortOrder: number;
}): Promise<SupportFaqResponse> {
  return post(SUPPORT_FAQ_ROUTES.create, input, supportFaqSchema);
}

/**
 * `expectedVersion` is required. A row that moved since it was read comes back as
 * `commerce.support_faq_version_conflict` carrying the current version, and the page
 * offers the fresh row rather than overwriting a colleague's edit.
 */
export function updateSupportFaq(input: {
  id: string;
  idempotencyKey: string;
  question: string;
  answer: string;
  sortOrder: number;
  expectedVersion: number;
}): Promise<SupportFaqResponse> {
  const { id, ...body } = input;
  return post(SUPPORT_FAQ_ROUTES.update(id), body, supportFaqSchema);
}

/** Switches one entry on or off. A no-op when it is already there, and it says so. */
export function setSupportFaqStatus(input: {
  id: string;
  idempotencyKey: string;
  status: SupportFaqStatus;
  expectedVersion: number;
}): Promise<SupportFaqResponse> {
  const { id, ...body } = input;
  return post(SUPPORT_FAQ_ROUTES.status(id), body, supportFaqSchema);
}

// --- Program §6: the terms and rules ------------------------------------------------

export function fetchTerms(): Promise<TermsOverviewResponse> {
  return authedGet(TERMS_ROUTES.overview, termsOverviewSchema);
}

export function createTermsDraft(input: {
  idempotencyKey: string;
  title: string;
  body: string;
}): Promise<TermsVersionWriteResponse> {
  return post(TERMS_ROUTES.createDraft, input, termsVersionWriteResponseSchema);
}

/**
 * `expectedRevision` is the revision the editor was opened from. A draft that moved since
 * comes back as `terms.draft_conflict` with the current revision, never overwritten.
 */
export function updateTermsDraft(input: {
  id: string;
  idempotencyKey: string;
  title: string;
  body: string;
  expectedRevision: number;
}): Promise<TermsVersionWriteResponse> {
  const { id, ...body } = input;
  return post(TERMS_ROUTES.updateDraft(id), body, termsVersionWriteResponseSchema);
}

/** Publishes exactly the revision the operator previewed. */
export function publishTermsDraft(input: {
  id: string;
  idempotencyKey: string;
  expectedRevision: number;
}): Promise<TermsVersionWriteResponse> {
  const { id, ...body } = input;
  return post(TERMS_ROUTES.publish(id), body, termsVersionWriteResponseSchema);
}

// --- WP-A10: client apps and connection guides ------------------------------------

export function fetchClientApps(): Promise<ClientAppListResponse> {
  return authedGet(CLIENT_APP_ROUTES.list, clientAppListSchema);
}

/** The fields an entry is written with; the server normalises the links and re-checks all of it. */
export type ClientAppFields = Omit<CreateClientAppRequest, 'idempotencyKey'>;

export function createClientApp(
  input: ClientAppFields & { idempotencyKey: string },
): Promise<ClientAppResponse> {
  return post(CLIENT_APP_ROUTES.create, input, clientAppSchema);
}

/** `expectedVersion` is required; a row that moved comes back as `control.client_app_version_conflict`. */
export function updateClientApp(
  input: ClientAppFields & { id: string; idempotencyKey: string; expectedVersion: number },
): Promise<ClientAppResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.update(id), body, clientAppSchema);
}

export function setClientAppStatus(input: {
  id: string;
  idempotencyKey: string;
  status: ClientAppStatus;
  expectedVersion: number;
}): Promise<ClientAppResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.status(id), body, clientAppSchema);
}

export function deleteClientApp(input: {
  id: string;
  idempotencyKey: string;
  expectedVersion: number;
}): Promise<ClientAppDeletedResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.remove(id), body, clientAppDeletedSchema);
}

/** HF-A10. The picture as base64; the server re-inspects the bytes and bumps the version. */
export function uploadClientAppImage(input: {
  id: string;
  idempotencyKey: string;
  expectedVersion: number;
  mimeType: ClientAppImageMimeType;
  contentBase64: string;
}): Promise<ClientAppResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.image(id), body, clientAppSchema);
}

export function clearClientAppImage(input: {
  id: string;
  idempotencyKey: string;
  expectedVersion: number;
}): Promise<ClientAppResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.clearImage(id), body, clientAppSchema);
}

/**
 * The stored picture, for an `<img src>` on this origin: the session cookie travels with
 * it, and the Web Admin's `img-src 'self'` admits it where a `blob:` URL would not be.
 * The digest in the query names the version, so a replaced picture is fetched afresh.
 */
export function clientAppImageUrl(id: string, sha256: string): string {
  return `${API_PREFIX}${CLIENT_APP_ROUTES.image(id)}?v=${encodeURIComponent(sha256)}`;
}

/** UX Batch 01 item 6: the app's tutorial video on each of the tenant's bots. */
export function fetchClientAppVideos(id: string): Promise<ClientAppVideosResponse> {
  return authedGet(CLIENT_APP_ROUTES.videos(id), clientAppVideosSchema);
}

/** Opens a «send it from Telegram» prompt for one bot. */
export function openClientAppVideoSession(input: {
  id: string;
  botInstanceId: string;
  idempotencyKey: string;
}): Promise<ClientAppVideoSessionResponse> {
  const { id, ...body } = input;
  return post(CLIENT_APP_ROUTES.videoSessions(id), body, clientAppVideoSessionSchema);
}

/** One prompt's state; the page polls it until it is no longer OPEN. */
export function fetchClientAppVideoSession(
  id: string,
  sessionId: string,
): Promise<ClientAppVideoSessionResponse> {
  return authedGet(CLIENT_APP_ROUTES.videoSession(id, sessionId), clientAppVideoSessionSchema);
}

export function cancelClientAppVideoSession(input: {
  id: string;
  sessionId: string;
  idempotencyKey: string;
}): Promise<ClientAppVideoSessionResponse> {
  const { id, sessionId, ...body } = input;
  return post(
    CLIENT_APP_ROUTES.videoSessionCancel(id, sessionId),
    body,
    clientAppVideoSessionSchema,
  );
}

export function fetchPanels(
  query: { limit?: number; cursor?: string; archived?: PanelListArchivedMode } = {},
): Promise<PanelListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  // Sent only for the archive browser. Omitted means the working fleet, which
  // is the server's default too — one spelling of the default, not two.
  if (query.archived !== undefined) params.set('archived', query.archived);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${PANEL_ROUTES.list}?${suffix}` : PANEL_ROUTES.list,
    panelListResponseSchema,
  );
}

export function fetchPanel(id: string): Promise<PanelResponse> {
  return authedGet(PANEL_ROUTES.detail(id), panelResponseSchema);
}

export function createPanel(input: {
  name: string;
  providerType: ProviderType;
  baseUrl: string;
  credentials?: PanelCredentialsInput;
  /**
   * The provider's own configuration, which the create already accepts (R10 C2: the
   * custom bridge's optional timeout is offered on the create form).
   */
  activation?: Record<string, unknown>;
  /** Absent means the defaults: both modes, and the derived generator. */
  usernamePolicy?: PanelUsernamePolicyInput;
  idempotencyKey: string;
}): Promise<PanelResponse> {
  return post(PANEL_ROUTES.create, input, panelResponseSchema);
}

export function updatePanel(input: {
  id: string;
  name?: string;
  baseUrl?: string;
  /**
   * Absent leaves the cap; `null` removes it; a positive integer sets one.
   *
   * `number | null | undefined` rather than `number | undefined`, because the
   * three states are three different instructions and the server reads them
   * that way. Collapsing null into undefined would make "remove the cap"
   * unsendable from this client.
   */
  maxServices?: number | null;
  /**
   * Absent leaves the whole policy; present replaces the whole policy.
   *
   * NOT three independent optionals, and the server's schema is the same shape for the
   * same reason: the one rule this policy has — at least one mode enabled — is a rule
   * about the pair, so a request carrying half of it could only be validated against
   * whatever happens to be stored.
   */
  usernamePolicy?: PanelUsernamePolicyInput;
  /** Phase C3: absent leaves it; `null` takes the panel out of its group; a label sets it. */
  balancingGroup?: string | null;
  /** R11 A4: files only, and the QR kind (RickPanel only); absent leaves them. */
  filesOnlyDelivery?: boolean;
  qrKind?: PanelQrKind;
  singboxIntervalMinutes?: number;
  /** The sing-box profile name (RickPanel only); absent leaves them. */
  singboxNameMode?: SingboxNameMode;
  singboxNameCustom?: string | null;
  idempotencyKey: string;
}): Promise<PanelResponse> {
  const { id, ...body } = input;
  return post(PANEL_ROUTES.update(id), body, panelResponseSchema);
}

/** Phase C3: why an order landed on its panel, or `placement: null` (the explicit route). */
export function fetchOrderPlacement(id: string): Promise<OrderPlacementEnvelope> {
  return authedGet(ORDER_ROUTES.placement(id), orderPlacementResponseSchema);
}

/**
 * WP-A8: a panel's capability registry, operator policy, provider rules and
 * diagnostics — all server-derived, so this client renders and never decides.
 */
export function fetchPanelAdvanced(id: string): Promise<PanelAdvancedResponse> {
  return authedGet(PANEL_ADVANCED_ROUTES.advanced(id), panelAdvancedResponseSchema);
}

/**
 * Replaces the panel's operator policy, whole, from the revision the form was shown.
 * The server refuses a stale revision rather than overwriting a colleague's decision.
 */
export function updatePanelPolicy(input: {
  id: string;
  policy: PanelPolicy;
  expectedRevision: number;
  idempotencyKey: string;
}): Promise<UpdatePanelPolicyResponse> {
  const { id, ...body } = input;
  return post(PANEL_ADVANCED_ROUTES.policy(id), body, updatePanelPolicyResponseSchema);
}

/** WP-A8: the Super Admin's read-only technical view (`panels.technical.view`). */
export function fetchPanelTechnical(id: string): Promise<PanelTechnicalResponse> {
  return authedGet(PANEL_ADVANCED_ROUTES.technical(id), panelTechnicalResponseSchema);
}

/**
 * Replacing a credential is its own route because it is its own permission:
 * `panels.credentials.rotate` is CRITICAL and `panels.edit` is HIGH. Folding
 * them together would force every name change to require the right to rotate.
 */
export function setPanelCredentials(input: {
  id: string;
  credentials: PanelCredentialsInput;
  idempotencyKey: string;
}): Promise<PanelResponse> {
  const { id, ...body } = input;
  return post(PANEL_ROUTES.credentials(id), body, panelResponseSchema);
}

export function setPanelStatus(input: {
  id: string;
  status: PanelStatus;
  /**
   * A replacement name, accepted by the server ONLY on a transition out of
   * `ARCHIVED`.
   *
   * Archiving releases the panel's name — `panels_tenant_name_live_key` is
   * partial on `status <> 'ARCHIVED'` — so another panel may take it, and the
   * restore then answers 409 `panel.name_taken`. Without this the refusal told
   * the operator to rename the panel and no surface could: `POST /panels/:id`
   * refuses an archived panel outright, so the panel was unrestorable from the
   * Web Admin no matter what the API had gained.
   */
  name?: string;
  idempotencyKey: string;
}): Promise<PanelResponse> {
  const { id, ...body } = input;
  return post(PANEL_ROUTES.status(id), body, panelResponseSchema);
}

export function fetchPanelDeletion(id: string) {
  return authedGet(PANEL_ROUTES.deletion(id), panelDeletionReportSchema);
}
/** Delete, recover or erase the keys: the server asks for a step-up first. */
export function changePanelDeletion(id: string, command: PanelDeletionCommand) {
  return post(PANEL_ROUTES.deletion(id), command, panelDeletionReportSchema);
}

/**
 * A connection test. It is a state-changing command and carries a key like one:
 * it writes a health row and an audit entry, and `probed: false` in the answer
 * means the stored health came back without a new probe being made.
 */
export function testPanel(input: {
  id: string;
  idempotencyKey: string;
}): Promise<TestPanelResponse> {
  const { id, ...body } = input;
  return post(PANEL_ROUTES.test(id), body, testPanelResponseSchema);
}

/**
 * Phase C2: the panel health dashboard, one keyset page of the live fleet.
 * `panels.view`; the server computes every figure, this only carries them.
 */
export function fetchPanelHealth(
  query: { cursor?: string; limit?: number } = {},
): Promise<PanelHealthDashboardResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${PANEL_ROUTES.health}?${suffix}` : PANEL_ROUTES.health,
    panelHealthDashboardResponseSchema,
  );
}

/**
 * Phase C2: drain a panel (no new allocations) or let it sell again. `panels.drain`.
 * A reason is required both ways; the key is the submission's own, never a clock.
 */
export function setPanelDrain(input: {
  id: string;
  draining: boolean;
  reason: string;
  idempotencyKey: string;
}): Promise<PanelResponse> {
  const { id, ...body } = input;
  return post(PANEL_ROUTES.drain(id), body, panelResponseSchema);
}

// ---------------------------------------------------------------------------
// Backup and disaster recovery
// ---------------------------------------------------------------------------

export function fetchBackupStatus(): Promise<BackupStatusResponse> {
  return authedGet(BACKUP_ROUTES.status, backupStatusResponseSchema);
}

export function fetchBackupHistory(
  query: { limit?: number; cursor?: string } = {},
): Promise<BackupHistoryResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  // An empty cursor is OMITTED rather than sent empty: the server refuses a
  // cursor it did not mint, and `cursor=` is one of those. Sending it would turn
  // "the first page" into a 400.
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${BACKUP_ROUTES.history}?${suffix}` : BACKUP_ROUTES.history,
    backupHistoryResponseSchema,
  );
}

export function runBackupNow(input: { idempotencyKey: string }): Promise<RunBackupResponse> {
  return post(BACKUP_ROUTES.run, input, runBackupResponseSchema);
}

/** Re-deliver one run's undelivered parts (NEXA-BACKUP-DELIVERY). */
export function redeliverBackup(
  id: string,
  input: { idempotencyKey: string },
): Promise<RedeliverBackupResponse> {
  return post(BACKUP_ROUTES.redeliver(id), input, redeliverBackupResponseSchema);
}

/**
 * The download URL for an encrypted archive.
 *
 * A URL rather than a fetch, because the browser's own navigation is what should
 * carry a multi-gigabyte file to disk: reading it through `fetch` would buffer
 * the whole archive in the tab's memory to hand it straight back to a blob, for
 * a file whose format streams precisely so that nothing has to.
 *
 * The session cookie rides the navigation, so this needs no token — which is
 * also why there is no token here to leak into a URL.
 */
export function backupArchiveUrl(id: string): string {
  return `${API_PREFIX}${BACKUP_ROUTES.download(id)}`;
}

/** E1: the legacy-data compaction's precondition and its latest run. */
export function fetchLegacyCompaction(): Promise<LegacyCompactionStatusResponse> {
  return authedGet(LEGACY_COMPACTION_ROUTES.status, legacyCompactionStatusResponseSchema);
}

/** E1: the owner's typed confirmation. The worker does the work, never this request. */
export function requestLegacyCompaction(input: {
  idempotencyKey: string;
  phrase: string;
}): Promise<LegacyCompactionStatusResponse> {
  return post(LEGACY_COMPACTION_ROUTES.request, input, legacyCompactionStatusResponseSchema);
}

/** Round 9 C3: what the data compaction WOULD remove now, per table; removes nothing. */
export function fetchDataCompactionPreview(): Promise<DataCompactionPreview> {
  return authedGet(DATA_COMPACTION_ROUTES.preview, dataCompactionPreviewSchema);
}

/** One part of a split archive (E4), exactly as it was delivered to Telegram. */
export function backupArchivePartUrl(id: string, part: number): string {
  return `${API_PREFIX}${BACKUP_ROUTES.downloadPart(id, part)}`;
}

/**
 * Sets the owner's backup password (E4). The password and the account password travel in
 * the BODY of one POST and are never kept by this page after it answers.
 */
export function setBackupArchivePassword(input: {
  idempotencyKey: string;
  password: string;
  confirmation: string;
  accountPassword: string;
  code?: string;
}): Promise<SetBackupArchivePasswordResponse> {
  return post(
    BACKUP_ROUTES.archivePassword,
    {
      idempotencyKey: input.idempotencyKey,
      password: input.password,
      confirmation: input.confirmation,
      stepUp: {
        password: input.accountPassword,
        ...(input.code === undefined || input.code === '' ? {} : { code: input.code }),
      },
    },
    setBackupArchivePasswordResponseSchema,
  );
}

export function fetchRecoveryCapabilities(): Promise<RecoveryCapabilitiesResponse> {
  return authedGet(RECOVERY_ROUTES.capabilities, recoveryCapabilitiesResponseSchema);
}

export function fetchRecoveries(
  query: { limit?: number; cursor?: string } = {},
): Promise<RecoveryListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${RECOVERY_ROUTES.list}?${suffix}` : RECOVERY_ROUTES.list,
    recoveryListResponseSchema,
  );
}

export function fetchRecovery(id: string): Promise<RecoveryDetailResponse> {
  return authedGet(RECOVERY_ROUTES.detail(id), recoveryDetailResponseSchema);
}

/**
 * Uploads an encrypted archive as a raw body.
 *
 * The `File` is handed to `fetch` directly rather than wrapped in a `FormData`:
 * the endpoint takes one file and no fields, and a multipart wrapper would mean
 * the browser buffers and re-encodes a file that may be gigabytes. A `File` IS a
 * `Blob`, so this streams.
 *
 * The declared name travels in a HEADER, and the server treats it as a label to
 * render and never as a path. Sending it at all is a convenience for an operator
 * recognising their own file.
 */
export async function uploadRecoveryArchive(file: File): Promise<RecoveryDetailResponse> {
  const response = await fetch(`${API_PREFIX}${RECOVERY_ROUTES.upload}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/octet-stream',
      accept: 'application/json',
      // `encodeURIComponent` because a header value cannot carry a newline or a
      // non-ASCII byte, and a filename can carry both. The server decodes,
      // sanitises and bounds it again — this is about the transport, not trust.
      'x-nexa-filename': encodeURIComponent(file.name),
    },
    body: file,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return recoveryDetailResponseSchema.parse(payload);
}

/** `archivePassword`: an uploaded 7-Zip archive's password (E4); used once, never kept. */
export function verifyRecovery(
  id: string,
  archivePassword?: string,
): Promise<RecoveryDetailResponse> {
  return post(
    `${RECOVERY_ROUTES.detail(id)}/verify`,
    archivePassword === undefined || archivePassword === '' ? {} : { archivePassword },
    recoveryDetailResponseSchema,
  );
}

export function confirmRecovery(input: {
  id: string;
  phrase: string;
  artifactChecksum: string;
  idempotencyKey: string;
}): Promise<RecoveryDetailResponse> {
  return post(
    RECOVERY_ROUTES.confirm(input.id),
    {
      phrase: input.phrase,
      artifactChecksum: input.artifactChecksum,
      idempotencyKey: input.idempotencyKey,
    },
    recoveryDetailResponseSchema,
  );
}

/** §2.3 choice 2: the exact list of unreadable secrets the operator accepts to re-enter. */
export function acknowledgeUnreadableSecrets(input: {
  id: string;
  idempotencyKey: string;
  unreadable: readonly { purpose: SecretPurpose; count: number }[];
}): Promise<RecoveryDetailResponse> {
  return post(
    RECOVERY_ROUTES.acknowledgeUnreadable(input.id),
    { idempotencyKey: input.idempotencyKey, unreadable: input.unreadable },
    recoveryDetailResponseSchema,
  );
}

/** The attention strip: secrets a restore cleared that are still to be re-entered. */
export function fetchSecretReentry(): Promise<SecretReentryListResponse> {
  return authedGet(RECOVERY_ROUTES.secretReentry, secretReentryListResponseSchema);
}

/**
 * One payment's refunds, and how much of it is left to give back.
 *
 * `refundableMinor` comes from the server and is not recomputed here. The browser could
 * subtract the rows it was just handed, and the figure it produced would be a second
 * opinion about money — the one an operator acts on if the two ever differed. The
 * server's is derived inside a transaction under a lock on the payment.
 *
 * `refundable: false` is a different fact from a refundable amount of zero: it means
 * this payment cannot be refunded AT ALL, because it never settled or because its
 * method has no channel in this release. A screen that conflated them would offer a
 * button for a gateway payment nobody can reverse.
 */
export function fetchRefunds(paymentId: string): Promise<RefundListResponse> {
  return authedGet(REFUND_ROUTES.list(paymentId), refundListResponseSchema);
}

/**
 * Asks for money to go back.
 *
 * The amount is a decimal string of minor units and it is a PROPOSAL. The server bounds
 * it against the CONFIRMED payment minus the refunds already consuming it, so a figure
 * this tab computed from a stale list is refused rather than honoured — with the
 * server's own remaining amount in the refusal.
 *
 * A wallet-funded payment is credited back inside the same transaction, so the refund
 * comes back COMPLETED. A manual transfer comes back AWAITING_EXTERNAL: nothing here
 * can move money through a bank, and saying otherwise is the silent success this
 * lifecycle exists to refuse.
 */
export function requestRefund(input: {
  paymentId: string;
  idempotencyKey: string;
  amountMinor: string;
  reason: string;
}): Promise<RefundResponse> {
  const { paymentId, ...body } = input;
  return post(REFUND_ROUTES.request(paymentId), { ...body, paymentId }, refundResponseSchema);
}

/** Records that the external transfer actually happened. The manual channel's second step. */
export function completeRefund(input: {
  refundId: string;
  idempotencyKey: string;
  note: string;
  externalReference: string | null;
}): Promise<RefundResponse> {
  const { refundId, ...body } = input;
  return post(REFUND_ROUTES.complete(refundId), body, refundResponseSchema);
}

/** Abandons a refund, releasing its amount back to the refundable balance. */
export function failRefund(input: {
  refundId: string;
  idempotencyKey: string;
  note: string;
}): Promise<RefundResponse> {
  const { refundId, ...body } = input;
  return post(REFUND_ROUTES.fail(refundId), body, refundResponseSchema);
}

// --- Service refund requests (WP19) ------------------------------------------

/**
 * Customers' refund requests, newest first — the durable fallback the Telegram review card
 * is not (brief §2.10). `remainingMinor` on each row is the server's own figure.
 */
export function fetchServiceRefundRequests(
  query: {
    readonly state?: ServiceRefundRequestState;
    /** Every state that still wants an operator, as one stream under one cursor. */
    readonly attention?: true;
    /** The `nextCursor` of the page before: returns the requests older than it. */
    readonly cursor?: { readonly at: string; readonly id: string };
  } = {},
): Promise<ServiceRefundRequestListResponse> {
  const params = new URLSearchParams();
  if (query.state !== undefined) params.set('state', query.state);
  if (query.attention === true) params.set('attention', 'true');
  if (query.cursor !== undefined) {
    params.set('before', query.cursor.at);
    params.set('beforeId', query.cursor.id);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${SERVICE_REFUND_REQUEST_ROUTES.list}?${suffix}` : SERVICE_REFUND_REQUEST_ROUTES.list,
    serviceRefundRequestListResponseSchema,
  );
}

/** One service's refund requests, every state. */
export function fetchServiceRefundRequestsForService(
  serviceId: string,
): Promise<ServiceRefundRequestListResponse> {
  return authedGet(
    SERVICE_REFUND_REQUEST_ROUTES.forService(serviceId),
    serviceRefundRequestListResponseSchema,
  );
}

/**
 * Approves an amount: the server re-decides eligibility and the bound under the payment's
 * lock, reserves it, and plans the deletion. `confirm: true` is the destructive
 * confirmation the schema itself requires. Nothing is credited until the account is gone.
 */
export function approveServiceRefundRequest(input: {
  requestId: string;
  idempotencyKey: string;
  amountMinor: string;
}): Promise<ServiceRefundRequestResponse> {
  return post(
    SERVICE_REFUND_REQUEST_ROUTES.approve(input.requestId),
    { idempotencyKey: input.idempotencyKey, amountMinor: input.amountMinor, confirm: true },
    serviceRefundRequestResponseSchema,
  );
}

/**
 * Item 11: what the «حذف سرویس و بازگشت وجه» summary shows — the customer whose wallet is
 * credited and the server's own bound for the amount.
 */
export function fetchDeleteRefundQuote(serviceId: string): Promise<ServiceDeleteRefundQuote> {
  return authedGet(
    SERVICE_REFUND_REQUEST_ROUTES.deleteWithRefund(serviceId),
    serviceDeleteRefundQuoteSchema,
  );
}

/**
 * Item 11: deletes the service and credits `amountMinor` to the customer's wallet once the
 * deletion is confirmed. `confirm: true` is the explicit final confirmation the schema
 * requires; the key makes a double click or a retry the same command.
 */
export function deleteServiceWithRefund(input: {
  serviceId: string;
  idempotencyKey: string;
  amountMinor: string;
}): Promise<ServiceRefundRequestResponse> {
  return post(
    SERVICE_REFUND_REQUEST_ROUTES.deleteWithRefund(input.serviceId),
    { idempotencyKey: input.idempotencyKey, amountMinor: input.amountMinor, confirm: true },
    serviceRefundRequestResponseSchema,
  );
}

/** Rejects with the mandatory reason, which the customer is sent. Nothing is deleted or moved. */
export function rejectServiceRefundRequest(input: {
  requestId: string;
  idempotencyKey: string;
  reason: string;
}): Promise<ServiceRefundRequestResponse> {
  return post(
    SERVICE_REFUND_REQUEST_ROUTES.reject(input.requestId),
    { idempotencyKey: input.idempotencyKey, reason: input.reason },
    serviceRefundRequestResponseSchema,
  );
}

// --- Trials: the override, the reset and the operator's view (WP6-B) --------

export function fetchCustomerTrial(customerId: string): Promise<CustomerTrialResponse> {
  return authedGet(TRIAL_ROUTES.allowance(customerId), trialAllowanceResponseSchema);
}

export function setTrialOverride(input: {
  customerId: string;
  idempotencyKey: string;
  limit: number;
  reason?: string;
}): Promise<CustomerTrialResponse> {
  const { customerId, ...body } = input;
  return post(TRIAL_ROUTES.setOverride(customerId), body, trialAllowanceResponseSchema);
}

export function removeTrialOverride(input: {
  customerId: string;
  idempotencyKey: string;
  reason?: string;
}): Promise<CustomerTrialResponse> {
  const { customerId, ...body } = input;
  return post(TRIAL_ROUTES.removeOverride(customerId), body, trialAllowanceResponseSchema);
}

export function fetchTrialOverrides(
  query: { limit?: number; cursor?: string } = {},
): Promise<TrialOverrideListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${TRIAL_ROUTES.overrides}?${suffix}` : TRIAL_ROUTES.overrides,
    trialOverrideListResponseSchema,
  );
}

export function fetchTrialResetPreview(): Promise<TrialResetPreviewResponse> {
  return authedGet(TRIAL_ROUTES.resetPreview, trialResetPreviewResponseSchema);
}

export function executeTrialReset(input: {
  idempotencyKey: string;
  expectedGrants: number;
  reason: string;
}): Promise<TrialResetResponse> {
  return post(TRIAL_ROUTES.resets, input, trialResetResponseSchema);
}

export function fetchTrialResets(
  query: { limit?: number; cursor?: string } = {},
): Promise<TrialResetListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${TRIAL_ROUTES.resets}?${suffix}` : TRIAL_ROUTES.resets,
    trialResetListResponseSchema,
  );
}

// --- R1: each panel's free trial -------------------------------------------------

export function fetchPanelTrial(panelId: string): Promise<PanelTrialResponse> {
  return authedGet(PANEL_TRIAL_ROUTES.trial(panelId), panelTrialResponseSchema);
}

/** Whole, with the revision the form was drawn from; a stale one is refused, not merged. */
export function savePanelTrial(
  panelId: string,
  body: UpdatePanelTrialRequest,
): Promise<UpdatePanelTrialResponse> {
  return post(PANEL_TRIAL_ROUTES.trial(panelId), body, updatePanelTrialResponseSchema);
}

/** Phase 2 item 5: one panel's post-delivery tutorial, and the apps its video may come from. */
export function fetchDeliveryTutorial(panelId: string): Promise<DeliveryTutorialResponse> {
  return authedGet(DELIVERY_TUTORIAL_ROUTES.tutorial(panelId), deliveryTutorialResponseSchema);
}

/** Whole, with the revision the form was drawn from; a stale one is refused, not merged. */
export function saveDeliveryTutorial(
  panelId: string,
  body: UpdateDeliveryTutorialRequest,
): Promise<UpdateDeliveryTutorialResponse> {
  return post(
    DELIVERY_TUTORIAL_ROUTES.tutorial(panelId),
    body,
    updateDeliveryTutorialResponseSchema,
  );
}

export function fetchTrialPanels(): Promise<PanelTrialOverviewResponse> {
  return authedGet(PANEL_TRIAL_ROUTES.overview, panelTrialOverviewResponseSchema);
}

// --- Discounts, cashback rules and pricing (WP8) ------------------------------

/**
 * One page of discount rules, oldest first — the server keysets `(created_at, id)`
 * ASCENDING, so the next page is NEWER.
 *
 * There is no `deleteDiscount` and there never will be one here: the server has no
 * delete, because a redemption row names its rule and an order's quote names it too. A
 * rule is retired by deactivating it.
 */
export function fetchDiscounts(
  query: {
    limit?: number;
    cursor?: string;
    kind?: DiscountKind;
    status?: DiscountStatus;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
  } = {},
): Promise<DiscountListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.kind !== undefined) params.set('kind', query.kind);
  if (query.status !== undefined) params.set('status', query.status);
  if (query.source !== undefined) params.set('source', query.source);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${DISCOUNT_ROUTES.list}?${suffix}` : DISCOUNT_ROUTES.list,
    discountListResponseSchema,
  );
}

/**
 * The write body, on create and on edit, exactly as `discountWriteSchema` declares it.
 *
 * `kind` and `code` travel on an edit too, and they are the STORED values: the server
 * accepts them only when they match, so a code customers were given keeps meaning the
 * rule it named. `status` is absent — a rule is created INACTIVE and goes live through
 * its own command.
 */
export type DiscountWriteInput = DiscountWriteRequest;

export function createDiscount(input: DiscountWriteInput): Promise<DiscountResponse> {
  return post(DISCOUNT_ROUTES.create, input, discountResponseSchema);
}

export function updateDiscount(
  input: DiscountWriteInput & { id: string },
): Promise<DiscountResponse> {
  const { id, ...body } = input;
  return post(DISCOUNT_ROUTES.update(id), body, discountResponseSchema);
}

/** `which` names the ROUTE, the shape `transitionProductCategory` uses. */
export function transitionDiscount(input: {
  id: string;
  which: 'activate' | 'deactivate';
  idempotencyKey: string;
}): Promise<DiscountResponse> {
  const { id, which, ...body } = input;
  return post(DISCOUNT_ROUTES[which](id), body, discountResponseSchema);
}

/** One page of cashback rules. The same ascending keyset the discount list uses. */
export function fetchCashbackRules(
  query: { limit?: number; cursor?: string; status?: CashbackRuleStatus } = {},
): Promise<CashbackRuleListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.status !== undefined) params.set('status', query.status);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${CASHBACK_RULE_ROUTES.list}?${suffix}` : CASHBACK_RULE_ROUTES.list,
    cashbackRuleListResponseSchema,
  );
}

export type CashbackRuleWriteInput = CashbackRuleWriteRequest;

export function createCashbackRule(input: CashbackRuleWriteInput): Promise<CashbackRuleResponse> {
  return post(CASHBACK_RULE_ROUTES.create, input, cashbackRuleResponseSchema);
}

export function updateCashbackRule(
  input: CashbackRuleWriteInput & { id: string },
): Promise<CashbackRuleResponse> {
  const { id, ...body } = input;
  return post(CASHBACK_RULE_ROUTES.update(id), body, cashbackRuleResponseSchema);
}

export function transitionCashbackRule(input: {
  id: string;
  which: 'activate' | 'deactivate';
  idempotencyKey: string;
}): Promise<CashbackRuleResponse> {
  const { id, which, ...body } = input;
  return post(CASHBACK_RULE_ROUTES[which](id), body, cashbackRuleResponseSchema);
}

/**
 * The operator's price preview: a GET that writes nothing, records no redemption and
 * holds no lock. A product for a purchase or a renewal, an add-on for the other two —
 * the server refuses any other pairing, so this sends exactly what it is given.
 */
export function fetchPricePreview(query: {
  /*
   * The four CATALOGUE purposes the preview route accepts, not every discountable one: a
   * custom service (Package D) is priced from a location, a volume and days, none of
   * which this query carries.
   */
  purpose: PricePreviewQuery['purpose'];
  productId?: string;
  addonId?: string;
  customerId?: string;
  code?: string;
}): Promise<PricePreviewResponse> {
  const params = new URLSearchParams();
  params.set('purpose', query.purpose);
  if (query.productId !== undefined && query.productId !== '') {
    params.set('productId', query.productId);
  }
  if (query.addonId !== undefined && query.addonId !== '') params.set('addonId', query.addonId);
  if (query.customerId !== undefined && query.customerId !== '') {
    params.set('customerId', query.customerId);
  }
  if (query.code !== undefined && query.code !== '') params.set('code', query.code);
  return authedGet(`${PRICE_PREVIEW_ROUTE}?${params.toString()}`, pricePreviewResponseSchema);
}

/** One order's adjustments, redemptions and cashback. Its own read, behind `orders.view`. */
export function fetchOrderPricing(id: string): Promise<OrderPricingResponse> {
  return authedGet(ORDER_ROUTES.pricing(id), orderPricingResponseSchema);
}

// --- Campaigns (round N, C1) ---------------------------------------------------

/** One page of campaigns, newest first. */
export function fetchCampaigns(
  query: { limit?: number; cursor?: string; state?: CampaignState } = {},
): Promise<CampaignListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.state !== undefined) params.set('state', query.state);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${CAMPAIGN_ROUTES.list}?${suffix}` : CAMPAIGN_ROUTES.list,
    campaignListResponseSchema,
  );
}

export function fetchCampaign(id: string): Promise<CampaignResponse> {
  return authedGet(CAMPAIGN_ROUTES.one(encodeURIComponent(id)), campaignResponseSchema);
}

export function createCampaign(input: CampaignCreateRequest): Promise<CampaignResponse> {
  return post(CAMPAIGN_ROUTES.create, input, campaignResponseSchema);
}

export function updateCampaign(
  id: string,
  input: CampaignUpdateRequest,
): Promise<CampaignResponse> {
  return post(CAMPAIGN_ROUTES.update(encodeURIComponent(id)), input, campaignResponseSchema);
}

/** A read: the figures the confirmation then binds to. */
export function fetchCampaignPreview(id: string): Promise<CampaignPreviewResponse> {
  return authedGet(CAMPAIGN_ROUTES.preview(encodeURIComponent(id)), campaignPreviewResponseSchema);
}

export function scheduleCampaign(
  id: string,
  input: CampaignScheduleRequest,
): Promise<CampaignResponse> {
  return post(CAMPAIGN_ROUTES.schedule(encodeURIComponent(id)), input, campaignResponseSchema);
}

/** `which` names the ROUTE: pause, resume, cancel, or re-hand a pending action (launch). */
export function commandCampaign(input: {
  id: string;
  which: 'pause' | 'resume' | 'cancel' | 'launch';
  idempotencyKey: string;
}): Promise<CampaignResponse> {
  const { id, which, ...body } = input;
  return post(CAMPAIGN_ROUTES[which](encodeURIComponent(id)), body, campaignResponseSchema);
}

export function fetchCampaignResults(id: string): Promise<CampaignResultsResponse> {
  return authedGet(CAMPAIGN_ROUTES.results(encodeURIComponent(id)), campaignResultsResponseSchema);
}

// --- Package D: the custom service (docs/package-d-custom-service-audit.md) ------------

/**
 * Every custom-service price rule of the tenant. Not paged: the server returns the whole
 * set, because a rule is one of a bounded handful an operator writes by hand.
 */
export function fetchCustomServiceRules(): Promise<CustomServiceRuleListResponse> {
  return authedGet(CUSTOM_SERVICE_ROUTES.rules, customServiceRuleListResponseSchema);
}

export function fetchCustomServiceRule(id: string): Promise<CustomServiceRuleResponse> {
  return authedGet(CUSTOM_SERVICE_ROUTES.rule(id), customServiceRuleResponseSchema);
}

/**
 * The write body, on create and on edit, exactly as `customServiceRuleWriteSchema`
 * declares it. The currency is not sent: a rule is priced in `sales.currency`, which the
 * server reads.
 */
export type CustomServiceRuleWriteInput = CustomServiceRuleWriteRequest;

export function createCustomServiceRule(
  input: CustomServiceRuleWriteInput,
): Promise<CustomServiceRuleResponse> {
  return post(CUSTOM_SERVICE_ROUTES.createRule, input, customServiceRuleResponseSchema);
}

export function updateCustomServiceRule(
  input: CustomServiceRuleWriteInput & { id: string },
): Promise<CustomServiceRuleResponse> {
  const { id, ...body } = input;
  return post(CUSTOM_SERVICE_ROUTES.updateRule(id), body, customServiceRuleResponseSchema);
}

/**
 * `{ deleted }`, as the controller answers both deletes. `false` is an honest answer — a
 * replay after the row had already gone — so it is parsed rather than assumed away. No
 * shared schema declares this pair's response, and the web bundle does not carry zod of
 * its own, so the check is written out.
 */
const customServiceDeletedResponse = {
  parse(value: unknown): { deleted: boolean } {
    if (typeof value === 'object' && value !== null && 'deleted' in value) {
      const { deleted } = value as { deleted: unknown };
      if (typeof deleted === 'boolean') return { deleted };
    }
    throw new Error('Unexpected response to a custom-service delete.');
  },
};

export function deleteCustomServiceRule(input: {
  id: string;
  idempotencyKey: string;
}): Promise<{ deleted: boolean }> {
  const { id, ...body } = input;
  return post(CUSTOM_SERVICE_ROUTES.deleteRule(id), body, customServiceDeletedResponse);
}

/** Every panel the operator has opted in to custom service, with its customer label. */
export function fetchCustomServiceLocations(): Promise<CustomServiceLocationListResponse> {
  return authedGet(CUSTOM_SERVICE_ROUTES.locations, customServiceLocationListResponseSchema);
}

/** An UPSERT, keyed by the panel: the first save opts the panel in. */
export function saveCustomServiceLocation(input: {
  panelId: string;
  idempotencyKey: string;
  label: string;
  enabled: boolean;
}): Promise<CustomServiceLocationResponse> {
  const { panelId, ...body } = input;
  return post(
    CUSTOM_SERVICE_ROUTES.saveLocation(panelId),
    body,
    customServiceLocationResponseSchema,
  );
}

export function deleteCustomServiceLocation(input: {
  panelId: string;
  idempotencyKey: string;
}): Promise<{ deleted: boolean }> {
  const { panelId, ...body } = input;
  return post(CUSTOM_SERVICE_ROUTES.deleteLocation(panelId), body, customServiceDeletedResponse);
}

/**
 * The terms a custom order was priced by, from its own snapshot — never from today's
 * rules. `terms` is null for any other order. Behind `orders.view`, like the pricing read.
 */
export function fetchOrderCustomService(id: string): Promise<OrderCustomServiceResponse> {
  return authedGet(ORDER_ROUTES.customService(id), orderCustomServiceResponseSchema);
}

// --- Referral (WP9-A) ---------------------------------------------------------

/**
 * One page of referral attributions, NEWEST first — the server keysets `(created_at, id)`
 * DESCENDING, so the next page is OLDER.
 *
 * There is no write beside these three reads and there will not be one here: the server
 * has none, because reassigning an attribution or editing a commission changes who is
 * owed money (`docs/wp9-referral-audit.md` F10).
 */
export function fetchReferrals(
  query: { limit?: number; cursor?: string; referrerId?: string } = {},
): Promise<ReferralListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.referrerId !== undefined && query.referrerId !== '') {
    params.set('referrerId', query.referrerId);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${REFERRAL_ROUTES.list}?${suffix}` : REFERRAL_ROUTES.list,
    referralListResponseSchema,
  );
}

/** One page of the commission ledger, newest first, with what refunds took back. */
export function fetchReferralCommissions(
  query: {
    limit?: number;
    cursor?: string;
    state?: ReferralCommissionState;
    referrerId?: string;
  } = {},
): Promise<ReferralCommissionListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.state !== undefined) params.set('state', query.state);
  if (query.referrerId !== undefined && query.referrerId !== '') {
    params.set('referrerId', query.referrerId);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${REFERRAL_ROUTES.commissions}?${suffix}` : REFERRAL_ROUTES.commissions,
    referralCommissionListResponseSchema,
  );
}

/** One customer's referrer, how many they referred, and their commissions per currency. */
export function fetchCustomerReferral(customerId: string): Promise<CustomerReferralResponse> {
  return authedGet(REFERRAL_ROUTES.customer(customerId), customerReferralResponseSchema);
}

// --- Resellers (WP9-B) --------------------------------------------------------

/**
 * Every reseller tier of the tenant, oldest first, each with its grants and how many
 * resellers it holds. Not paged: the server returns the whole set, because a tier is a
 * handful of rows an operator names, not a customer list.
 */
export function fetchResellerTiers(): Promise<ResellerTierListResponse> {
  return authedGet(RESELLER_TIER_ROUTES.list, resellerTierListResponseSchema);
}

export function createResellerTier(input: ResellerTierWriteRequest): Promise<ResellerTierResponse> {
  return post(RESELLER_TIER_ROUTES.create, input, resellerTierResponseSchema);
}

export function updateResellerTier(
  input: ResellerTierWriteRequest & { id: string },
): Promise<ResellerTierResponse> {
  const { id, ...body } = input;
  return post(RESELLER_TIER_ROUTES.update(id), body, resellerTierResponseSchema);
}

/**
 * REPLACES a tier's grants as one set. What is not in `grants` is no longer granted —
 * and a kind with no row grants nothing of that kind (`docs/wp9-reseller-audit.md` R5).
 */
export function replaceResellerTierGrants(
  input: ResellerTierGrantsWriteRequest & { id: string },
): Promise<ResellerTierResponse> {
  const { id, ...body } = input;
  return post(RESELLER_TIER_ROUTES.grants(id), body, resellerTierResponseSchema);
}

/**
 * Round 4 PR-G: one keyset page of a tier's price table — every product, by category then
 * product, beside the tier's price for it. `catalog.view` and `resellers.view` on the server.
 */
export type ResellerAddonPriceTarget = {
  readonly kind: 'tier' | 'individual';
  readonly id: string;
};

function resellerAddonPricePath(target: ResellerAddonPriceTarget): string {
  const collection = target.kind === 'tier' ? 'reseller-tiers' : 'resellers';
  return `/${collection}/${encodeURIComponent(target.id)}/addon-prices`;
}

export function fetchResellerAddonPrices(target: ResellerAddonPriceTarget, ids: readonly string[]) {
  const query = new URLSearchParams({ ids: ids.join(',') });
  return authedGet(`${resellerAddonPricePath(target)}?${query}`, resellerAddonPriceRowsSchema);
}

export function saveResellerAddonPrices(
  target: ResellerAddonPriceTarget,
  body: {
    readonly idempotencyKey: string;
    readonly prices: readonly {
      readonly addonId: string;
      readonly price: { readonly amountMinor: string; readonly currency: CurrencyCode } | null;
      readonly authorizeZero?: boolean;
    }[];
  },
) {
  return post(resellerAddonPricePath(target), body, resellerAddonPriceResultSchema);
}

export function fetchResellerTierPrices(
  tierId: string,
  query: { cursor?: string; limit?: number; categoryId?: string } = {},
): Promise<ResellerTierProductPricesPage> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.categoryId !== undefined) params.set('categoryId', query.categoryId);
  const suffix = params.toString();
  const path = RESELLER_TIER_ROUTES.productPrices(tierId);
  return authedGet(suffix ? `${path}?${suffix}` : path, resellerTierProductPricesPageSchema);
}

/** Round 4 PR-G: sets or clears the tier's price of each listed product (null clears). */
export function setResellerTierPrices(
  input: ResellerTierProductPricesWriteRequest & { id: string },
): Promise<ResellerTierProductPricesWriteResponse> {
  const { id, ...body } = input;
  return post(
    RESELLER_TIER_ROUTES.productPrices(id),
    body,
    resellerTierProductPricesWriteResponseSchema,
  );
}

/**
 * One page of resellers, NEWEST first — the server keysets `(created_at, id)` DESCENDING,
 * so the next page is OLDER. `search` is a Telegram id (exact) or part of a name; each
 * filter is sent only when set, so clearing one is the unfiltered list.
 */
export function fetchResellers(
  query: {
    limit?: number;
    cursor?: string;
    status?: ResellerStatus;
    tierId?: string;
    search?: string;
    /** Only rows from this source (the source filter). */
    source?: RecordSource;
    kind?: ResellerKind;
  } = {},
): Promise<ResellerListResponse> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  if (query.status !== undefined) params.set('status', query.status);
  if (query.tierId !== undefined && query.tierId !== '') params.set('tierId', query.tierId);
  if (query.source !== undefined) params.set('source', query.source);
  if (query.kind !== undefined) params.set('kind', query.kind);
  if (query.search !== undefined && query.search.trim() !== '') {
    params.set('search', query.search.trim());
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${RESELLER_ROUTES.list}?${suffix}` : RESELLER_ROUTES.list,
    resellerListResponseSchema,
  );
}

/**
 * One customer's reseller row, or null when the customer is not a reseller.
 *
 * Null ONLY for the server's own `RESELLER_NOT_FOUND`, the way `fetchSession` answers
 * null only for a 401: "this customer has no reseller row" is a fact the customer page
 * states, not an error it apologises for. Every other failure — a refusal, an unknown
 * customer, an outage — still rejects and is drawn as what it is.
 */
export async function fetchCustomerReseller(customerId: string): Promise<ResellerResponse | null> {
  const response = await fetch(`${API_PREFIX}${RESELLER_ROUTES.detail(customerId)}`, {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = toApiError(response.status, payload);
    if (response.status === 404 && error.code === COMMERCE_ERROR_CODES.RESELLER_NOT_FOUND) {
      return null;
    }
    throw error;
  }
  return resellerResponseSchema.parse(payload);
}

export function registerReseller(input: ResellerRegisterRequest): Promise<ResellerResponse> {
  return post(RESELLER_ROUTES.register, input, resellerResponseSchema);
}

/** The reseller is addressed by its CUSTOMER id: one row per customer. */
export function updateReseller(
  input: ResellerUpdateRequest & { customerId: string },
): Promise<ResellerResponse> {
  const { customerId, ...body } = input;
  return post(RESELLER_ROUTES.update(customerId), body, resellerResponseSchema);
}

/**
 * Reseller phase 2 reads (WP14, `docs/wp14-reseller-phase2-audit.md` D1–D3). Each is a
 * GET; the server charges `resellers.view` plus the key the view names.
 */
export function fetchResellerCredit(customerId: string): Promise<ResellerCreditResponse> {
  return authedGet(RESELLER_ROUTES.credit(customerId), resellerCreditResponseSchema);
}

export function fetchResellerPurchases(
  customerId: string,
  query: { cursor?: string; limit?: number } = {},
): Promise<ResellerPurchasePage> {
  const path = RESELLER_ROUTES.purchases(customerId);
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor);
  const suffix = params.toString();
  return authedGet(suffix ? `${path}?${suffix}` : path, resellerPurchasePageSchema);
}

export function fetchResellerHistory(customerId: string): Promise<ResellerHistoryResponse> {
  return authedGet(RESELLER_ROUTES.history(customerId), resellerHistoryResponseSchema);
}

export function fetchResellerTierHistory(tierId: string): Promise<ResellerHistoryResponse> {
  return authedGet(RESELLER_TIER_ROUTES.history(tierId), resellerHistoryResponseSchema);
}

/*
 * Round N, package D (`docs/round-n-reseller-audit.md`): plan controls and the monthly
 * minimum. Writes need `resellers.edit`; the policy `resellers.view`; the progress
 * `resellers.view` and `orders.view`.
 */

/** A tier's monthly minimum; null (or a zero amount) is none. */
export function setResellerTierMinimum(
  input: ResellerTierMinimumWriteRequest & { id: string },
): Promise<ResellerTierResponse> {
  const { id, ...body } = input;
  return post(RESELLER_TIER_ROUTES.monthlyMinimum(id), body, resellerTierResponseSchema);
}

/** Round 11, C2: a reseller's expiry date; null clears it. Extending re-activates (server). */
export function setResellerExpiry(
  input: ResellerExpiryWriteRequest & { customerId: string },
): Promise<ResellerResponse> {
  const { customerId, ...body } = input;
  return post(RESELLER_ROUTES.expiry(customerId), body, resellerResponseSchema);
}

/** A reseller's own minimum: null inherits the tier's, a zero amount is an explicit none. */
export function setResellerMinimum(
  input: ResellerMinimumWriteRequest & { customerId: string },
): Promise<ResellerResponse> {
  const { customerId, ...body } = input;
  return post(RESELLER_ROUTES.monthlyMinimum(customerId), body, resellerResponseSchema);
}

/** REPLACES a reseller's whole entitlement override; a dimension not listed inherits. */
export function replaceResellerOverrides(
  input: ResellerGrantOverridesWriteRequest & { customerId: string },
): Promise<ResellerPolicyResponse> {
  const { customerId, ...body } = input;
  return post(RESELLER_ROUTES.grants(customerId), body, resellerPolicyResponseSchema);
}

/** What a reseller can do, and where each part comes from: the tier or their override. */
export function fetchResellerPolicy(customerId: string): Promise<ResellerPolicyResponse> {
  return authedGet(RESELLER_ROUTES.policy(customerId), resellerPolicyResponseSchema);
}

/** W03: why a reseller has, or has not, moved to the next tier. Read-only. */
export function fetchResellerPromotion(customerId: string): Promise<ResellerPromotionResponse> {
  return authedGet(RESELLER_ROUTES.promotion(customerId), resellerPromotionResponseSchema);
}

/** Every reseller's standing against the monthly minimum, this month or the previous one. */
export function fetchResellerMinimums(
  query: { period?: ResellerMinimumPeriod; filter?: ResellerMinimumFilter } = {},
): Promise<ResellerMinimumReport> {
  const params = new URLSearchParams();
  if (query.period !== undefined) params.set('period', query.period);
  if (query.filter !== undefined && query.filter !== 'ALL') params.set('filter', query.filter);
  const suffix = params.toString();
  return authedGet(
    suffix ? `${RESELLER_MINIMUM_ROUTES.progress}?${suffix}` : RESELLER_MINIMUM_ROUTES.progress,
    resellerMinimumReportSchema,
  );
}

// ---------------------------------------------------------------------------
// Tenant media (customer UX §I): the referral banner's metadata, never its bytes
// ---------------------------------------------------------------------------

export function fetchTenantMedia(purpose: TenantMediaPurpose): Promise<TenantMediaStateResponse> {
  return authedGet(TENANT_MEDIA_ROUTES.detail(purpose), tenantMediaStateSchema);
}

/** Replaces the slot. The bytes travel as base64 in JSON, bounded by the schema on both sides. */
export function uploadTenantMedia(input: {
  purpose: TenantMediaPurpose;
  idempotencyKey: string;
  mimeType: TenantMediaMimeType;
  contentBase64: string;
}): Promise<TenantMediaStateResponse> {
  const { purpose, ...body } = input;
  return post(TENANT_MEDIA_ROUTES.upload(purpose), body, tenantMediaStateSchema);
}

export function clearTenantMedia(input: {
  purpose: TenantMediaPurpose;
  idempotencyKey: string;
}): Promise<TenantMediaStateResponse> {
  const { purpose, ...body } = input;
  return post(TENANT_MEDIA_ROUTES.clear(purpose), body, tenantMediaStateSchema);
}

/**
 * Phase 2 item 4: the QR a customer would receive for a DRAFT template (null: the plain QR),
 * on the background stored now. Read-only on the server; a POST because the draft is a body.
 */
export function previewDeliveryQr(template: QrTemplate | null): Promise<DeliveryQrPreviewResponse> {
  return post(DELIVERY_QR_ROUTES.preview, { template }, deliveryQrPreviewSchema);
}

// ---------------------------------------------------------------------------
// Business reports (WP12)
// ---------------------------------------------------------------------------

/**
 * The period every report is asked for. `from` and `to` are tenant-calendar dates and
 * exist only for CUSTOM — the server refuses anything else, so this does not send them.
 */
export interface ReportRangeSelection {
  readonly range: ReportRange;
  readonly from?: string;
  readonly to?: string;
}

export function reportParams(
  selection: ReportRangeSelection,
  extra: Readonly<Record<string, string | number | undefined>> = {},
): URLSearchParams {
  const params = new URLSearchParams({ range: selection.range });
  if (selection.range === 'CUSTOM') {
    if (selection.from !== undefined) params.set('from', selection.from);
    if (selection.to !== undefined) params.set('to', selection.to);
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) params.set(key, String(value));
  }
  return params;
}

function reportGet<T>(
  path: string,
  schema: { parse: (v: unknown) => T },
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<T> {
  return authedGet(`${path}?${params.toString()}`, schema, { signal });
}

export function fetchDashboardExtras(s: ReportRangeSelection, signal?: AbortSignal) {
  return reportGet(REPORT_ROUTES.dashboardExtras, dashboardExtrasSchema, reportParams(s), signal);
}

export function fetchDigitalSales(s: ReportRangeSelection, signal?: AbortSignal) {
  return reportGet(
    CUSTOMER_PURCHASE_ROUTES.digitalSales,
    digitalSalesResponseSchema,
    reportParams(s),
    signal,
  );
}

export function fetchReportSummary(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportSummaryResponse> {
  return reportGet(REPORT_ROUTES.summary, reportSummaryResponseSchema, reportParams(s), signal);
}

export function fetchReportTrend(
  s: ReportRangeSelection,
  metric: ReportTrendMetric,
  signal?: AbortSignal,
): Promise<ReportTrendResponse> {
  return reportGet(
    REPORT_ROUTES.trend,
    reportTrendResponseSchema,
    reportParams(s, { metric }),
    signal,
  );
}

export function fetchReportProducts(
  s: ReportRangeSelection,
  query: { by: ReportProductRanking; limit?: number; page?: number },
  signal?: AbortSignal,
): Promise<ReportProductsResponse> {
  return reportGet(
    REPORT_ROUTES.products,
    reportProductsResponseSchema,
    reportParams(s, { by: query.by, limit: query.limit, page: query.page }),
    signal,
  );
}

export function fetchReportServices(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportServicesResponse> {
  return reportGet(REPORT_ROUTES.services, reportServicesResponseSchema, reportParams(s), signal);
}

export function fetchReportInfrastructure(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportInfrastructureResponse> {
  return reportGet(
    REPORT_ROUTES.infrastructure,
    reportInfrastructureResponseSchema,
    reportParams(s),
    signal,
  );
}

export function fetchReportPayments(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportPaymentsResponse> {
  return reportGet(REPORT_ROUTES.payments, reportPaymentsResponseSchema, reportParams(s), signal);
}

export function fetchReportWallet(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportWalletResponse> {
  return reportGet(REPORT_ROUTES.wallet, reportWalletResponseSchema, reportParams(s), signal);
}

/** Phase E2: the financial statement, bucketed by the granularity the page shows. */
export function fetchReportFinancial(
  s: ReportRangeSelection,
  granularity: FinancialGranularity | undefined,
  signal?: AbortSignal,
): Promise<ReportFinancialResponse> {
  return reportGet(
    REPORT_ROUTES.financial,
    reportFinancialResponseSchema,
    reportParams(s, { granularity }),
    signal,
  );
}

export function fetchReportReferrals(
  s: ReportRangeSelection,
  query: { by: ReportReferrerRanking; limit?: number; page?: number },
  signal?: AbortSignal,
): Promise<ReportReferralsResponse> {
  return reportGet(
    REPORT_ROUTES.referrals,
    reportReferralsResponseSchema,
    reportParams(s, { by: query.by, limit: query.limit, page: query.page }),
    signal,
  );
}

export function fetchReportResellers(
  s: ReportRangeSelection,
  kind?: ResellerKind,
  signal?: AbortSignal,
): Promise<ReportResellersResponse> {
  return reportGet(
    REPORT_ROUTES.resellers,
    reportResellersResponseSchema,
    reportParams(s, { kind }),
    signal,
  );
}

export function fetchReportFailures(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<ReportFailuresResponse> {
  return reportGet(REPORT_ROUTES.failures, reportFailuresResponseSchema, reportParams(s), signal);
}

export function fetchReportOrders(
  s: ReportRangeSelection,
  query: { purpose?: ReportOrderPurpose; productId?: string; cursor?: string },
  signal?: AbortSignal,
): Promise<ReportOrdersResponse> {
  return reportGet(
    REPORT_ROUTES.orders,
    reportOrdersResponseSchema,
    reportParams(s, { purpose: query.purpose, productId: query.productId, cursor: query.cursor }),
    signal,
  );
}

/**
 * The download URL for one export. A URL rather than a fetch, for the reason the backup
 * archive gives: the browser's own navigation carries the file to disk with the session
 * cookie, and the tab never holds the whole report in memory.
 */
export function reportExportUrl(
  s: ReportRangeSelection,
  report: ReportExportKind,
  format: ReportExportFormat,
  /** FINANCIAL only: the bucket size the page shows, so the file is the page. */
  granularity?: FinancialGranularity,
  /** RESELLERS only: the page's filter. */
  kind?: ResellerKind,
): string {
  return `${API_PREFIX}${REPORT_ROUTES.export}?${reportParams(s, { report, format, granularity, kind }).toString()}`;
}

// --- Dashboard and sidebar counters (round W) ----------------------------------

/**
 * The owner's business summary for one period (`docs/web-redesign/dashboard.md`). The
 * reports' own range parameters, so a CUSTOM range is two tenant-calendar dates.
 */
export function fetchDashboardSummary(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<DashboardSummaryResponse> {
  return reportGet(
    DASHBOARD_ROUTES.summary,
    dashboardSummaryResponseSchema,
    reportParams(s),
    signal,
  );
}

/** Fleet, provisioning lane and expiring services, NOW. A withheld section is `null`. */
export function fetchDashboardOperations(
  signal?: AbortSignal,
): Promise<DashboardOperationsResponse> {
  return authedGet(DASHBOARD_ROUTES.operations, dashboardOperationsResponseSchema, { signal });
}

/** The sidebar's counts, one request for all of them. A withheld counter is `null`. */
export function fetchNavCounters(): Promise<NavCountersResponse> {
  return authedGet(DASHBOARD_ROUTES.navCounters, navCountersResponseSchema);
}

// --- Bots (WP13) -------------------------------------------------------------

/** This tenant's bot instances, with their recorded webhook state. No credential. */
export function fetchBots(): Promise<BotListResponse> {
  return authedGet(BOT_ROUTES.list, botListResponseSchema);
}

/** Stop or start a bot. `changed: false` answers a request for the state it was in. */
export function setBotStatus(input: {
  id: string;
  idempotencyKey: string;
  status: BotOperatorStatus;
}): Promise<BotMutationResponse> {
  const { id, ...body } = input;
  return post(BOT_ROUTES.status(id), body, botMutationResponseSchema);
}

export function setBotTelegramMenu(
  input: SetBotTelegramMenuRequest & { id: string },
): Promise<BotMutationResponse> {
  const { id, ...body } = input;
  return post(BOT_ROUTES.telegramMenu(id), body, botMutationResponseSchema);
}

/**
 * Replace the token of the SAME bot. The token goes in the body and nowhere else: not
 * the URL, not a query key, not the submission key (the page keys this by bot id alone).
 *
 * R4: the answer carries the verification the replacement made — the webhook as Telegram
 * reported it after registering it — so the page shows it without a separate live check.
 */
export function replaceBotToken(input: {
  id: string;
  idempotencyKey: string;
  token: string;
}): Promise<BotTokenReplacementResponse> {
  const { id, ...body } = input;
  return post(BOT_ROUTES.token(id), body, botTokenReplacementResponseSchema);
}

/** Ask Telegram what it holds for this bot. A read; nothing is stored. */
export function checkBot(id: string): Promise<BotDiagnosticResponse> {
  return post(BOT_ROUTES.diagnostics(id), {}, botDiagnosticResponseSchema);
}

// --- The bot's menu (round P) -------------------------------------------------

/** Every main-menu item with the keyboard's own decision about it, the command list, and each bot's sync state. */
export function fetchBotMenu(): Promise<BotMenuConfigResponse> {
  return authedGet(BOT_MENU_ROUTES.config, botMenuConfigResponseSchema);
}

/** Read the bot-scoped Mini App design and its current image metadata. */
function catalogArtPath(bot: string, shop: ArtShop) {
  return CATALOG_ART_ROUTE.replace(':botInstanceId', encodeURIComponent(bot)).replace(
    ':shop',
    shop,
  );
}
export function catalogArtImageUrl(bot: string, shop: ArtShop, digest: string) {
  return API_PREFIX + catalogArtPath(bot, shop) + '/' + encodeURIComponent(digest);
}
export function fetchCatalogArt(bot: string, shop: ArtShop) {
  return authedGet(catalogArtPath(bot, shop) + '?preview=1', catalogArtSchema);
}
export function saveCatalogArt(bot: string, shop: ArtShop, input: SaveCatalogArt) {
  return post(catalogArtPath(bot, shop), input, catalogArtResultSchema);
}
export function fetchMiniAppAppearance(botInstanceId: string): Promise<MiniAppAppearance> {
  return authedGet(
    MINIAPP_APPEARANCE_ROUTES.design.replace(':botInstanceId', encodeURIComponent(botInstanceId)),
    miniAppAppearanceSchema,
  );
}

/** Save the full design and any changed image slots as one versioned command. */
export function saveMiniAppAppearance(
  botInstanceId: string,
  input: SaveMiniAppAppearance,
): Promise<SaveMiniAppAppearanceResponse> {
  return post(
    MINIAPP_APPEARANCE_ROUTES.design.replace(':botInstanceId', encodeURIComponent(botInstanceId)),
    input,
    saveMiniAppAppearanceResponseSchema,
  );
}

/** Same-origin image URL; the browser sends the Web Admin session cookie. */
export function miniAppAppearanceImageUrl(
  botInstanceId: string,
  slot: string,
  digest?: string,
): string {
  const path = `${API_PREFIX}${MINIAPP_APPEARANCE_ROUTES.adminImage.replace(':botInstanceId', encodeURIComponent(botInstanceId)).replace(':slot', encodeURIComponent(slot))}`;
  return digest === undefined ? path : `${path}?v=${encodeURIComponent(digest)}`;
}

/** Resync: register the command menu now, on one bot or every active one. */
export function syncBotMenu(input: {
  idempotencyKey: string;
  botInstanceId: string | null;
}): Promise<SyncBotMenuResponse> {
  return post(BOT_MENU_ROUTES.sync, input, syncBotMenuResponseSchema);
}

/** Check: read what Telegram holds against the desired list. Nothing is stored. */
export function checkBotMenu(input: {
  botInstanceId: string | null;
}): Promise<CheckBotMenuResponse> {
  return post(BOT_MENU_ROUTES.check, input, checkBotMenuResponseSchema);
}

// --- The button builder (round T) ----------------------------------------------

/**
 * The builder's whole read: the draft (or, before any save, the live keyboard converted),
 * the published layout, every registry button with the SERVER's gate answer, the live
 * keyboard's rows and each bot's icon eligibility. The preview calls `customerRowsOf` with
 * `items[].gateOpen`; the page evaluates no gate of its own.
 */
export function fetchBotMenuBuilder(): Promise<BotMenuBuilderResponse> {
  return authedGet(BOT_MENU_BUILDER_ROUTES.view, botMenuBuilderResponseSchema);
}

/**
 * Save the draft against the draft version read (null: no saved draft). Nothing goes live.
 * `legacyBaselineVersion` is the read's `draft.legacyBaselineVersion` — the `bot.main_menu`
 * version the page seeded this draft from; the first save stores it.
 */
export function saveBotMenuDraft(
  input: SaveMainMenuDraftRequest & AppearanceWritePrecondition,
): Promise<MainMenuBuilderMutationResponse> {
  const { appearanceReviewSession, ...body } = input;
  return put(
    BOT_MENU_BUILDER_ROUTES.draft,
    body,
    mainMenuBuilderMutationResponseSchema,
    appearanceReviewHeaders(appearanceReviewSession),
  );
}

/**
 * Publish the saved draft against the draft version AND the published revision read. Before
 * the first publish (or behind a superseded one) the server also requires `bot.main_menu` to
 * still be at the draft's stored `legacyBaselineVersion` — else 409; reseed with
 * `resetBotMenuDraft({ seed: 'LIVE', … })`.
 */
export function publishBotMenu(
  input: PublishMainMenuRequest,
): Promise<MainMenuBuilderMutationResponse> {
  return post(BOT_MENU_BUILDER_ROUTES.publish, input, mainMenuBuilderMutationResponseSchema);
}

/**
 * Reset the DRAFT — to the default keyboard (`seed: 'DEFAULT'`, the default) or reseeded from
 * the live arrangement (`seed: 'LIVE'`). `confirm: true` — the page asked first.
 */
export function resetBotMenuDraft(
  input: ResetMainMenuDraftRequest,
): Promise<MainMenuBuilderMutationResponse> {
  return post(BOT_MENU_BUILDER_ROUTES.reset, input, mainMenuBuilderMutationResponseSchema);
}

/** The published revisions, newest first; `before` is the previous page's `nextBefore`. */
export function fetchBotMenuRevisions(
  query: { before?: number; limit?: number } = {},
): Promise<MainMenuRevisionListResponse> {
  const params = new URLSearchParams();
  if (query.before !== undefined) params.set('before', String(query.before));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const search = params.toString();
  return authedGet(
    `${BOT_MENU_BUILDER_ROUTES.revisions}${search === '' ? '' : `?${search}`}`,
    mainMenuRevisionListResponseSchema,
  );
}

/** Restore one revision INTO THE DRAFT. Never live: publishing it is a separate act. */
export function restoreBotMenuRevision(
  input: { revisionId: string } & RestoreMainMenuRevisionRequest,
): Promise<MainMenuBuilderMutationResponse> {
  const { revisionId, ...body } = input;
  return post(
    BOT_MENU_BUILDER_ROUTES.restore(revisionId),
    body,
    mainMenuBuilderMutationResponseSchema,
  );
}

// --- Custom main-menu buttons (R10 D2) -----------------------------------------

/** The owner's custom buttons (active, then archived), the feature flag and the storage used. */
export function fetchCustomMenuButtons(): Promise<CustomMenuButtonListResponse> {
  return authedGet(CUSTOM_MENU_BUTTON_ROUTES.list, customMenuButtonListResponseSchema);
}

/** Create a button; a photo or document carries its file as base64. The same key answers the same. */
export function createCustomMenuButton(
  input: CreateCustomMenuButtonRequest,
): Promise<CustomMenuButtonMutationResponse> {
  return post(CUSTOM_MENU_BUTTON_ROUTES.create, input, customMenuButtonMutationResponseSchema);
}

/** Change a button's label, link, text or bots, against the version read. The kind never changes. */
export function updateCustomMenuButton(
  id: string,
  input: UpdateCustomMenuButtonRequest,
): Promise<CustomMenuButtonMutationResponse> {
  return put(CUSTOM_MENU_BUTTON_ROUTES.update(id), input, customMenuButtonMutationResponseSchema);
}

/** Replace a photo or document button's file. */
export function setCustomMenuButtonMedia(
  id: string,
  input: SetCustomMenuButtonMediaRequest,
): Promise<CustomMenuButtonMutationResponse> {
  return put(CUSTOM_MENU_BUTTON_ROUTES.media(id), input, customMenuButtonMutationResponseSchema);
}

/** Archive a button: no longer drawn, its label freed, its file removed. */
export function archiveCustomMenuButton(
  id: string,
  input: ArchiveCustomMenuButtonRequest,
): Promise<CustomMenuButtonMutationResponse> {
  return post(CUSTOM_MENU_BUTTON_ROUTES.archive(id), input, customMenuButtonMutationResponseSchema);
}

// --- The operations log group (WP-A4) -----------------------------------------

/** The operations log group panel: its connection, health, topics and queue. */
export function fetchOpsGroup(): Promise<OpsLogGroupResponse> {
  return authedGet(OPS_GROUP_ROUTES.status, opsLogGroupResponseSchema);
}

/** A one-time connection code for one bot. Shown once; the server keeps only a hash. */
export function issueOpsConnectCode(input: {
  idempotencyKey: string;
  botInstanceId: string;
}): Promise<OpsConnectCodeResponse> {
  return post(OPS_GROUP_ROUTES.connectCode, input, opsConnectCodeResponseSchema);
}

/** The four actions that take only a key, and answer with the panel's state. */
export function opsGroupAction(
  action: 'verify' | 'reconnect' | 'disconnect',
  idempotencyKey: string,
): Promise<OpsLogGroupResponse> {
  return post(OPS_GROUP_ROUTES[action], { idempotencyKey }, opsLogGroupResponseSchema);
}

export function testOpsGroup(idempotencyKey: string): Promise<OpsGroupTestResponse> {
  return post(OPS_GROUP_ROUTES.test, { idempotencyKey }, opsGroupTestResponseSchema);
}

/** One topic: test it, point it at an existing one, or ask for a new one. */
export function actOnOpsTopic(
  category: string,
  command: OpsTopicActionRequest,
): Promise<OpsTopicActionResponse> {
  return post(
    OPS_GROUP_ROUTES.topic.replace(':category', encodeURIComponent(category)),
    command,
    opsTopicActionResponseSchema,
  );
}

/** Put the preserved, unsent reports back in the queue. */
export function requeueOpsGroup(idempotencyKey: string): Promise<OpsGroupRequeueResponse> {
  return post(OPS_GROUP_ROUTES.requeue, { idempotencyKey }, opsGroupRequeueResponseSchema);
}

// --- Bot appearance (Premium UI) ------------------------------------------------

/** Every appearance slot as the tenant has it, the bots and their last custom emoji test. */
export function fetchAppearance(): Promise<AppearanceResponse> {
  return authedGet(APPEARANCE_ROUTES.view, appearanceResponseSchema);
}
export function deliverAppearancePreview(input: {
  botInstanceId: string;
  idempotencyKey: string;
  ordinary: boolean;
  preview: AppearanceDeliveryPreview;
  appearanceReviewSession: string;
}) {
  const { appearanceReviewSession, ...body } = input;
  return post(
    APPEARANCE_ROUTES.deliverPreview,
    body,
    appearanceDeliveryResponseSchema,
    appearanceReviewHeaders(appearanceReviewSession),
  );
}

export function fetchEmojiPreviews(ids: readonly string[]) {
  return post(APPEARANCE_ROUTES.previews, { ids }, appearancePreviewResponseSchema);
}

/** Set one slot's custom emoji id and switch, against the version it was read at. */
export function saveAppearanceSlot(
  input: {
    slot: string;
    idempotencyKey: string;
    customEmojiId: string | null;
    enabled: boolean;
    expectedVersion: number | null;
  } & AppearanceWritePrecondition,
): Promise<AppearanceSlotMutationResponse> {
  const { slot, appearanceReviewSession, ...body } = input;
  return post(
    APPEARANCE_ROUTES.slot(slot),
    body,
    appearanceSlotMutationResponseSchema,
    appearanceReviewHeaders(appearanceReviewSession),
  );
}

/** Put one slot back to the catalogue's fallback emoji. */
export function resetAppearanceSlot(input: {
  slot: string;
  idempotencyKey: string;
  expectedVersion: number | null;
}): Promise<AppearanceSlotMutationResponse> {
  const { slot, ...body } = input;
  return post(APPEARANCE_ROUTES.slotReset(slot), body, appearanceSlotMutationResponseSchema);
}

/**
 * Send the test message through one bot to the signed-in administrator's own Telegram chat,
 * and record what Telegram answered on that bot.
 */
export function testAppearance(input: {
  idempotencyKey: string;
  botInstanceId: string;
  verifyEmojiIds?: boolean;
  keyboardProbe?: true;
}): Promise<AppearanceTestResponse> {
  return post(APPEARANCE_ROUTES.test, input, appearanceTestResponseSchema);
}

// ---------------------------------------------------------------------------
// WP-A7 — support tickets
// ---------------------------------------------------------------------------

/** The inbox's filters, as the page holds them; each is optional and sent only when set. */
export interface TicketFilters {
  readonly status?: TicketStatus;
  readonly feedback?: 'feedback' | 'disagreement';
  /** Review N1: only the tickets whose next word is support's (OPEN, WAITING_FOR_SUPPORT). */
  readonly awaiting?: 'support';
  /** Only rows from this source (the source filter). */
  readonly source?: RecordSource;
  readonly categoryId?: string;
  /** A customer's id, numeric Telegram id or username — whatever the operator holds. */
  readonly customer?: string;
  /** An administrator's id, `me` or `none`. */
  readonly assigned?: string;
  /** Half-open `[from, to)` on the creation time, as ISO instants. */
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: { readonly at: string; readonly id: string };
  /** Page size, at most `TICKET_PAGE_MAX`; the server's default when absent. */
  readonly limit?: number;
}

export function fetchTickets(
  filters: TicketFilters = {},
  signal?: AbortSignal,
): Promise<TicketListResponse> {
  const params = new URLSearchParams();
  if (filters.status !== undefined) params.set('status', filters.status);
  if (filters.feedback !== undefined) params.set('feedback', filters.feedback);
  if (filters.awaiting !== undefined) params.set('awaiting', filters.awaiting);
  if (filters.source !== undefined) params.set('source', filters.source);
  if (filters.categoryId !== undefined) params.set('categoryId', filters.categoryId);
  if (filters.customer !== undefined) params.set('customer', filters.customer);
  if (filters.assigned !== undefined) params.set('assigned', filters.assigned);
  if (filters.from !== undefined) params.set('from', filters.from);
  if (filters.to !== undefined) params.set('to', filters.to);
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.cursor !== undefined) {
    params.set('before', filters.cursor.at);
    params.set('beforeId', filters.cursor.id);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${TICKET_ROUTES.list}?${suffix}` : TICKET_ROUTES.list,
    ticketListResponseSchema,
    { signal },
  );
}

export function fetchTicket(id: string): Promise<TicketDetailResponse> {
  return authedGet(TICKET_ROUTES.detail(id), ticketDetailResponseSchema);
}

/** Who a ticket may be assigned to. `tickets.assign`. */
export function fetchTicketAssignees(): Promise<TicketAssigneesResponse> {
  return authedGet(TICKET_ROUTES.assignees, ticketAssigneesResponseSchema);
}

/**
 * Support's reply. The key is minted per submission: a retry after a dropped response is
 * the same reply, and the server refuses the key reused with other words.
 */
export function replyToTicket(input: {
  ticketId: string;
  idempotencyKey: string;
  text: string;
  /** HF-A7: one file beside the text, as base64; the server judges its bytes again. */
  attachment?: TicketReplyAttachment;
}): Promise<TicketReplyResponse> {
  return post(
    TICKET_ROUTES.reply(input.ticketId),
    {
      idempotencyKey: input.idempotencyKey,
      text: input.text,
      ...(input.attachment === undefined ? {} : { attachment: input.attachment }),
    },
    ticketReplyResponseSchema,
  );
}

export function setTicketKeepOpen(input: {
  readonly ticketId: string;
  readonly keepOpen: boolean;
  readonly idempotencyKey: string;
}): Promise<TicketMutationResponse> {
  return post(
    TICKET_ROUTES.keepOpen(input.ticketId),
    { keepOpen: input.keepOpen, idempotencyKey: input.idempotencyKey },
    ticketMutationResponseSchema,
  );
}

/** A target status: close, reopen or triage. `changed: false` when it was already there. */
export function setTicketStatus(input: {
  ticketId: string;
  status: TicketStatus;
}): Promise<TicketMutationResponse> {
  return post(
    TICKET_ROUTES.status(input.ticketId),
    { status: input.status },
    ticketMutationResponseSchema,
  );
}

export function assignTicket(input: {
  ticketId: string;
  adminId: string | null;
}): Promise<TicketMutationResponse> {
  return post(
    TICKET_ROUTES.assign(input.ticketId),
    { adminId: input.adminId },
    ticketMutationResponseSchema,
  );
}

export function setTicketPriority(input: {
  ticketId: string;
  priority: TicketPriority;
}): Promise<TicketMutationResponse> {
  return post(
    TICKET_ROUTES.priority(input.ticketId),
    { priority: input.priority },
    ticketMutationResponseSchema,
  );
}

export function setTicketLinks(input: {
  ticketId: string;
  serviceId: string | null;
  orderId: string | null;
  paymentId: string | null;
}): Promise<TicketMutationResponse> {
  const { ticketId, ...body } = input;
  return post(TICKET_ROUTES.links(ticketId), body, ticketMutationResponseSchema);
}

/**
 * One attachment's bytes, as a Blob this tab owns — the receipts' rule: the API serves
 * them as an octet-stream `attachment` with `nosniff`, and the page decides from the
 * RECORD whether it may show the file as an image; a document stays a download.
 */
export async function fetchTicketAttachment(messageId: string): Promise<Blob> {
  const response = await fetch(`${API_PREFIX}${TICKET_ROUTES.attachment(messageId)}`, {
    credentials: 'same-origin',
    headers: { accept: 'application/octet-stream' },
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toApiError(response.status, payload);
  }
  return response.blob();
}

export function fetchTicketCategories(): Promise<TicketCategoryListResponse> {
  return authedGet(TICKET_ROUTES.categories, ticketCategoryListResponseSchema);
}

export function createTicketCategory(input: {
  idempotencyKey: string;
  title: string;
  sortOrder: number;
}): Promise<TicketCategoryResponse> {
  return post(TICKET_ROUTES.categories, input, ticketCategoryResponseSchema);
}

/** Rename, reorder, hide or show. A category is never deleted: tickets name it. */
export function updateTicketCategory(input: {
  id: string;
  title?: string;
  sortOrder?: number;
  isActive?: boolean;
}): Promise<TicketCategoryResponse> {
  const { id, ...body } = input;
  return post(TICKET_ROUTES.category(id), body, ticketCategoryResponseSchema);
}

// ---------------------------------------------------------------------------
// TB2 — Telegram Business conversations (ADR-0033)
// ---------------------------------------------------------------------------

/** One page of conversations, optionally of one state. `business_chats.view`. */
export function fetchBusinessChats(
  filters: { readonly state?: BusinessConversationState; readonly cursor?: string } = {},
): Promise<BusinessChatListResponse> {
  return authedGet(
    paged(BUSINESS_CHAT_ROUTES.list, { state: filters.state, cursor: filters.cursor }),
    businessChatListResponseSchema,
  );
}

export function fetchBusinessChat(id: string): Promise<BusinessChatDetailResponse> {
  return authedGet(BUSINESS_CHAT_ROUTES.detail(id), businessChatDetailResponseSchema);
}

/**
 * PR-10: one page of a conversation's history, newest first — older than `before` (a message
 * id), searched by `q` and `sender` across the whole conversation. `business_chats.view`.
 */
export function fetchBusinessChatHistory(
  id: string,
  query: {
    readonly before?: string;
    readonly q?: string;
    readonly sender?: BusinessMessageSender;
  } = {},
  signal?: AbortSignal,
): Promise<BusinessChatHistoryResponse> {
  return authedGet(
    paged(BUSINESS_CHAT_ROUTES.history(id), {
      before: query.before,
      q: query.q,
      sender: query.sender,
    }),
    businessChatHistoryResponseSchema,
    { signal },
  );
}

export function fetchBusinessConnections(): Promise<BusinessConnectionListResponse> {
  return authedGet(BUSINESS_CHAT_ROUTES.connections, businessConnectionListResponseSchema);
}

/**
 * An operator's message on the business account's behalf. Sending is itself a takeover:
 * the server moves the conversation to `HUMAN_ACTIVE` in the same transaction.
 * `business_chats.reply`.
 */
export function sendBusinessChatMessage(input: {
  readonly conversationId: string;
  readonly idempotencyKey: string;
  readonly text: string;
}): Promise<BusinessChatSendResponse> {
  return post(
    BUSINESS_CHAT_ROUTES.send(input.conversationId),
    { idempotencyKey: input.idempotencyKey, text: input.text },
    businessChatSendResponseSchema,
  );
}

/** Takes the conversation from the AI. `business_chats.reply`. */
export function takeOverBusinessChat(input: {
  readonly conversationId: string;
  readonly idempotencyKey: string;
}): Promise<BusinessChatControlResponse> {
  return post(
    BUSINESS_CHAT_ROUTES.takeover(input.conversationId),
    { idempotencyKey: input.idempotencyKey },
    businessChatControlResponseSchema,
  );
}

/** Hands the conversation back to the AI. `business_chats.reply`. */
export function resumeBusinessChat(input: {
  readonly conversationId: string;
  readonly idempotencyKey: string;
}): Promise<BusinessChatControlResponse> {
  return post(
    BUSINESS_CHAT_ROUTES.resume(input.conversationId),
    { idempotencyKey: input.idempotencyKey },
    businessChatControlResponseSchema,
  );
}

/**
 * Phase 4 PR-5: «بازگرداندن همه به هوش مصنوعی» — each goes through the single `resume`.
 */
export function resumeAllBusinessChats(input: {
  readonly idempotencyKey: string;
  readonly includeHard: boolean;
}): Promise<BusinessChatResumeAllResponse> {
  return post(
    BUSINESS_CHAT_ROUTES.resumeAll,
    { idempotencyKey: input.idempotencyKey, includeHard: input.includeHard },
    businessChatResumeAllResponseSchema,
  );
}

// ---------------------------------------------------------------------------
// TB4/TB5 — the support AI: configuration, keys, usage and Assist drafts (ADR-0034)
// ---------------------------------------------------------------------------

type FieldKind = 'boolean' | 'number' | 'string';
type FieldValue<V extends FieldKind> = V extends 'boolean'
  ? boolean
  : V extends 'number'
    ? number
    : string;

/**
 * A one-field answer (`{ version }`, `{ replaced }`, `{ removed }`, `{ outboundId }`,
 * `{ discarded }`). No shared schema declares these, and the web bundle carries no zod of
 * its own, so the check is written out — the `customServiceDeletedResponse` pattern.
 */
function oneField<K extends string, V extends FieldKind>(
  field: K,
  kind: V,
): { parse: (value: unknown) => Record<K, FieldValue<V>> } {
  return {
    parse(value: unknown) {
      if (typeof value === 'object' && value !== null && field in value) {
        const read = (value as Record<string, unknown>)[field];
        if (typeof read === kind) return { [field]: read } as Record<K, FieldValue<V>>;
      }
      throw new Error(`Unexpected response: no ${kind} "${field}".`);
    },
  };
}

const supportAiDraftListResponse = {
  parse(value: unknown): { drafts: SupportAiDraftView[] } {
    if (typeof value === 'object' && value !== null && 'drafts' in value) {
      const { drafts } = value as { drafts: unknown };
      if (Array.isArray(drafts)) {
        return { drafts: drafts.map((draft) => supportAiDraftViewSchema.parse(draft)) };
      }
    }
    throw new Error('Unexpected response to a draft list.');
  },
};

/**
 * The tenant's support-AI configuration, its version and each provider's key STATE —
 * `setAt`, region, breaker and last test. Never a key, never a masked stand-in (ADR-0023).
 * `support_ai.configure`.
 */
export function assistantStore(signal: AbortSignal) {
  return authedGet(SUPPORT_OPS_ROUTES.overview, opsOverviewSchema, { signal, cache: 'no-store' });
}
export function askAssistant(tenantId: string, turn: OpsTurn) {
  return post(SUPPORT_OPS_ROUTES.turn, { tenantId, turn }, opsReplySchema);
}
/** What one sentence came to after the assistant process read it. */
export function fetchAssistantRequest(id: string, signal?: AbortSignal) {
  return authedGet(SUPPORT_OPS_ROUTES.request(id), opsRequestResultSchema, {
    cache: 'no-store',
    ...(signal === undefined ? {} : { signal }),
  });
}
/** A command whose answer is only that it was done. */
const NOTHING = { parse: () => undefined };
export const fetchInstructions = () =>
  authedGet(SUPPORT_OPS_ROUTES.instructions, instructionListSchema);
export const withdrawInstruction = (id: string, expectedVersion: number) =>
  post(
    SUPPORT_OPS_ROUTES.withdraw(id),
    { idempotencyKey: newIdempotencyKey(), expectedVersion },
    NOTHING,
  );
export const fetchTargetAliases = () => authedGet(SUPPORT_OPS_ROUTES.aliases, aliasListSchema);
export const saveTargetAlias = (name: string, targets: readonly SupportTarget[]) =>
  post(
    SUPPORT_OPS_ROUTES.aliases,
    { idempotencyKey: newIdempotencyKey(), name, targets },
    NOTHING,
  );
export const removeTargetAlias = (id: string, expectedVersion: number) =>
  post(
    SUPPORT_OPS_ROUTES.removeAlias(id),
    { idempotencyKey: newIdempotencyKey(), expectedVersion },
    NOTHING,
  );
export const reviewIncident = (
  id: string,
  input: { expectedVersion: number; action: 'STILL_ACTIVE' | 'SNOOZE'; minutes?: number },
) =>
  post(
    SUPPORT_OPS_ROUTES.review(id),
    { idempotencyKey: newIdempotencyKey(), ...input },
    { parse: (value) => (value as { text: string }).text },
  );
export const fetchAffected = (id: string) =>
  authedGet(SUPPORT_OPS_ROUTES.affected(id), affectedListSchema);
export const previewFollowup = (id: string, text: string) =>
  post(
    SUPPORT_OPS_ROUTES.followupPreview(id),
    text.trim() === '' ? {} : { text: text.trim() },
    followupViewSchema,
  );
export const fetchFollowup = (id: string) =>
  authedGet(SUPPORT_OPS_ROUTES.followup(id), followupViewSchema);
export const approveFollowup = (id: string, idempotencyKey: string, count?: number) =>
  post(
    SUPPORT_OPS_ROUTES.followupApprove(id),
    { idempotencyKey, ...(count === undefined ? {} : { count }) },
    followupViewSchema,
  );
export const cancelFollowup = (id: string) =>
  post(SUPPORT_OPS_ROUTES.followupCancel(id), {}, followupViewSchema);
export const fetchOpsReport = (days: number) =>
  authedGet(`${SUPPORT_OPS_ROUTES.report}?days=${String(days)}`, opsReportSchema);
export const fetchWhy = (channel: SupportThreadChannel, thread: string) =>
  authedGet(SUPPORT_OPS_ROUTES.why(channel, encodeURIComponent(thread)), opsWhySchema);
export const simulateReplies = (input: OpsSimulation) =>
  post(SUPPORT_OPS_ROUTES.simulate, input, opsSimulationResultSchema);

// RickPanel in the support workspace.
export const fetchRickpanelSupportPanels = () =>
  authedGet(RICKPANEL_SUPPORT_ROUTES.configs, rickpanelSupportConfigListSchema);
export const saveRickpanelSupport = (
  panelId: string,
  input: {
    expectedVersion: number;
    config: RickpanelSupportConfig;
    acknowledgeReadSideEffect: boolean;
  },
) =>
  post(
    RICKPANEL_SUPPORT_ROUTES.config(panelId),
    { idempotencyKey: newIdempotencyKey(), ...input },
    NOTHING,
  );
export const fetchRickpanelTickets = (query: URLSearchParams, signal?: AbortSignal) =>
  authedGet(
    `${RICKPANEL_SUPPORT_ROUTES.tickets}?${query.toString()}`,
    rickpanelTicketListSchema,
    signal === undefined ? {} : { signal },
  );
export const fetchRickpanelTicket = (id: string) =>
  authedGet(RICKPANEL_SUPPORT_ROUTES.ticket(encodeURIComponent(id)), rickpanelTicketDetailSchema);
export const replyRickpanelTicket = (id: string, body: string, idempotencyKey: string) =>
  post(RICKPANEL_SUPPORT_ROUTES.reply(id), { idempotencyKey, body }, NOTHING);
export const draftRickpanelReply = (id: string) =>
  post(RICKPANEL_SUPPORT_ROUTES.draft(id), {}, NOTHING);
export const actOnRickpanelTicket = (
  id: string,
  action: 'CLOSE' | 'REOPEN' | 'TAKE_OVER' | 'RETURN_TO_AI' | 'MARK_READ',
) =>
  post(
    RICKPANEL_SUPPORT_ROUTES.action(id),
    { idempotencyKey: newIdempotencyKey(), action },
    NOTHING,
  );
export const linkRickpanelTicket = (id: string, serviceId: string) =>
  post(
    RICKPANEL_SUPPORT_ROUTES.link(id),
    { idempotencyKey: newIdempotencyKey(), serviceId },
    NOTHING,
  );
export const requestEmergencyRecharge = (serviceId: string, idempotencyKey: string) =>
  post(
    RICKPANEL_SUPPORT_ROUTES.emergency(serviceId),
    { idempotencyKey, confirm: true },
    emergencyGrantResultSchema,
  );
/** Served as a download by the API. The address holds ids only. */
export const rickpanelAttachmentUrl = (id: string, attachment: number) =>
  `${API_PREFIX}${RICKPANEL_SUPPORT_ROUTES.attachment(id, attachment)}`;
export function simulateAssistant(input: AssistantSimulation) {
  return post(ASSISTANT_ROUTES.simulate, input, simulationResultsSchema);
}
export function fetchSupportAiConfig(): Promise<SupportAiConfigResponse> {
  return authedGet(SUPPORT_AI_ROUTES.config, supportAiConfigResponseSchema);
}

export async function fetchSupportImagePreview(
  input: SupportAiImageReviewPreview,
  signal: AbortSignal,
): Promise<{ id: string; sha256: string; image: Blob }> {
  const response = await fetch(`${API_PREFIX}${SUPPORT_AI_IMAGE_REVIEW_ROUTES.preview}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'image/png' },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toApiError(response.status, payload);
  }
  const id = response.headers.get(SUPPORT_AI_IMAGE_REVIEW_ID_HEADER);
  const sha256 = response.headers.get(SUPPORT_AI_IMAGE_REVIEW_SHA256_HEADER);
  const length = Number(response.headers.get('content-length'));
  if (
    id === null ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id) ||
    sha256 === null ||
    !/^[0-9a-f]{64}$/u.test(sha256) ||
    response.headers.get('content-type')?.split(';')[0] !== 'image/png' ||
    !Number.isSafeInteger(length) ||
    length < 8 ||
    length > SUPPORT_AI_VISION_MAX_BYTES
  ) {
    throw new Error('Invalid support image review preview.');
  }
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error('Missing support image review body.');
  const bytes = new Uint8Array(length);
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.byteLength > length - received) {
        throw new Error('Invalid support image review size.');
      }
      bytes.set(chunk.value, received);
      received += chunk.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (received !== length) throw new Error('Invalid support image review size.');
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!bytes.subarray(0, png.length).every((byte, index) => byte === png[index])) {
    throw new Error('Invalid support image review format.');
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== sha256) throw new Error('Support image review digest mismatch.');
  return { id, sha256, image: new Blob([bytes], { type: 'image/png' }) };
}

export function approveSupportImageReview(
  id: string,
  input: SupportAiImageReviewApprove,
  signal: AbortSignal,
) {
  return post(
    SUPPORT_AI_IMAGE_REVIEW_ROUTES.approve(id),
    input,
    supportAiImageReviewApprovedSchema,
    undefined,
    signal,
  );
}

/**
 * Replaces the configuration, naming the version the operator saw. ENTERING automatic
 * replies is charged `support_ai.auto_reply` by the server; nothing here decides that.
 */
export function saveSupportAiConfig(input: {
  readonly idempotencyKey: string;
  readonly expectedVersion: number | null;
  /** A save (absent fields keep the stored values); `maxConsecutiveReplies` only for an older replica. */
  readonly config: SupportAiConfigSave & { readonly maxConsecutiveReplies?: number };
}): Promise<{ version: number }> {
  return put(SUPPORT_AI_ROUTES.config, input, oneField('version', 'number'));
}

/** Sets or replaces one provider's key. The key goes up once and is never read back. */
export function setSupportAiCredential(input: {
  readonly provider: SupportAiProvider;
  readonly idempotencyKey: string;
  readonly apiKey: string;
  readonly region?: 'INTERNATIONAL' | 'CHINA';
}): Promise<{ replaced: boolean }> {
  const { provider, ...body } = input;
  return put(SUPPORT_AI_ROUTES.credential(provider), body, oneField('replaced', 'boolean'));
}

/** Removes one provider's key. The controller reads the idempotency key from the query. */
export function deleteSupportAiCredential(input: {
  readonly provider: SupportAiProvider;
  readonly idempotencyKey: string;
}): Promise<{ removed: boolean }> {
  const query = new URLSearchParams({ idempotencyKey: input.idempotencyKey });
  return del(
    `${SUPPORT_AI_ROUTES.credential(input.provider)}?${query.toString()}`,
    {},
    oneField('removed', 'boolean'),
  );
}

/** The operator's connection test against one model of one provider. */
export function testSupportAiProvider(input: {
  readonly provider: SupportAiProvider;
  readonly model: string;
  readonly idempotencyKey: string;
}): Promise<SupportAiTestResponse> {
  return post(
    SUPPORT_AI_ROUTES.test(input.provider),
    { model: input.model, idempotencyKey: input.idempotencyKey },
    supportAiTestResponseSchema,
  );
}

/** Phase 4 PR-5: the readiness card. `support_ai.configure`, read-only. */
export function fetchSupportReadiness(): Promise<SupportReadinessResponse> {
  return authedGet(SUPPORT_AI_CONSOLE_ROUTES.readiness, supportReadinessResponseSchema);
}

/**
 * Phase 4 PR-5: «امتحان یک سؤال» — the real config, the real guards; nothing is sent.
 */
export function runSupportTestConsole(input: {
  readonly idempotencyKey: string;
  readonly question: string;
  readonly customerId: string | null;
  readonly platform?: (typeof KNOWLEDGE_PLATFORMS)[number];
  readonly draftIds?: readonly string[];
}): Promise<SupportTestConsoleResponse> {
  return post(
    SUPPORT_AI_CONSOLE_ROUTES.testConsole,
    {
      idempotencyKey: input.idempotencyKey,
      question: input.question,
      customerId: input.customerId,
      ...(input.platform === undefined ? {} : { platform: input.platform }),
      ...(input.draftIds === undefined ? {} : { draftIds: input.draftIds }),
    },
    supportTestConsoleResponseSchema,
  );
}

/** Phase 4 PR-5: the customers' questions behind one handoff reason. */
export function fetchSupportHandoffQuestions(
  reason: BusinessHandoffReason,
): Promise<SupportHandoffQuestionsResponse> {
  return authedGet(
    paged(SUPPORT_AI_CONSOLE_ROUTES.handoffQuestions, { reason }),
    supportHandoffQuestionsResponseSchema,
  );
}

/** Phase 4 PR-5: clustered questions the AI could not answer from approved content. */
export function fetchSupportKnowledgeGaps(): Promise<SupportKnowledgeGapsResponse> {
  return authedGet(SUPPORT_AI_CONSOLE_ROUTES.knowledgeGaps, supportKnowledgeGapsResponseSchema);
}

export function fetchSupportAiPrices(): Promise<SupportAiPricesResponse> {
  return authedGet(SUPPORT_AI_ROUTES.prices, supportAiPricesResponseSchema);
}

export function appendSupportAiPrice(command: SupportAiPricePut): Promise<SupportAiPriceView> {
  return put(SUPPORT_AI_ROUTES.prices, command, supportAiPriceViewSchema);
}

/** Thirty days of telemetry, summarised. Never a prompt, never a response. */
export function fetchSupportAiUsage(): Promise<SupportAiUsageResponse> {
  return authedGet(`${SUPPORT_AI_ROUTES.usage}?breakdown=channel`, supportAiUsageResponseSchema);
}

/** TB10: support analytics over a report range, half-open. `support_ai.configure`. */
export function fetchSupportAnalytics(query: {
  readonly range: ReportRange;
  readonly from?: string;
  readonly to?: string;
}): Promise<SupportAnalyticsResponse> {
  return authedGet(
    paged(SUPPORT_ANALYTICS_ROUTES.analytics, {
      range: query.range,
      from: query.from,
      to: query.to,
    }),
    supportAnalyticsResponseSchema,
  );
}

export function labelSupportAiHandoff(
  id: string,
  command: SupportAiHandoffLabelRequest,
): Promise<SupportAiHandoffLabelResponse> {
  return post(
    SUPPORT_AI_ASSIST_ROUTES.handoffLabel(id),
    command,
    supportAiHandoffLabelResponseSchema,
  );
}

/** TB5: one conversation's recent drafts. `support_ai.assist`. */
export function fetchSupportAiDrafts(
  conversationId: string,
): Promise<{ drafts: SupportAiDraftView[] }> {
  return authedGet(SUPPORT_AI_ASSIST_ROUTES.drafts(conversationId), supportAiDraftListResponse);
}

/** TB5: asks the `assistant` role for a draft. Nothing is sent to the customer. */
export function requestSupportAiDraft(input: {
  readonly conversationId: string;
  readonly idempotencyKey: string;
}): Promise<SupportAiDraftView> {
  return post(
    SUPPORT_AI_ASSIST_ROUTES.drafts(input.conversationId),
    { idempotencyKey: input.idempotencyKey },
    supportAiDraftViewSchema,
  );
}

/**
 * TB5: the operator sends a draft — the text as they left it, edited or not — through the
 * ordinary outbound lane. The server also charges `business_chats.reply`.
 */
export function sendSupportAiDraft(input: {
  readonly draftId: string;
  readonly idempotencyKey: string;
  readonly text: string;
}): Promise<{ outboundId: string }> {
  return post(
    SUPPORT_AI_ASSIST_ROUTES.send(input.draftId),
    { idempotencyKey: input.idempotencyKey, text: input.text },
    oneField('outboundId', 'string'),
  );
}

/** TB5: throws a draft away. Nothing was sent, and nothing is. */
export function discardSupportAiDraft(draftId: string): Promise<{ discarded: boolean }> {
  return post(SUPPORT_AI_ASSIST_ROUTES.discard(draftId), {}, oneField('discarded', 'boolean'));
}

// --- TB8: support knowledge and controlled learning ---------------------------------------

function listOf<T>(field: string, item: { parse: (v: unknown) => T }) {
  return {
    parse(value: unknown): T[] {
      if (typeof value === 'object' && value !== null && field in value) {
        const rows = (value as Record<string, unknown>)[field];
        if (Array.isArray(rows)) return rows.map((row) => item.parse(row));
      }
      throw new Error(`Unexpected response: no list "${field}".`);
    },
  };
}

function queryOf(filter: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filter))
    if (value !== undefined) query.set(name, value);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

/** The knowledge base, filtered by source and state. `support_knowledge.view`. */
export function fetchSupportKnowledge(
  filter: {
    source?: SupportKnowledgeSource;
    state?: SupportKnowledgeArticleState;
    q?: string;
  } = {},
): Promise<SupportKnowledgeArticleView[]> {
  return authedGet(
    `${SUPPORT_KNOWLEDGE_ROUTES.articles}${queryOf(filter)}`,
    listOf('articles', supportKnowledgeArticleViewSchema),
  );
}

/** Every revision of one article, newest first. `support_knowledge.view`. */
export function fetchSupportKnowledgeRevisions(
  articleId: string,
): Promise<SupportKnowledgeRevisionView[]> {
  return authedGet(
    SUPPORT_KNOWLEDGE_ROUTES.revisions(articleId),
    listOf('revisions', supportKnowledgeRevisionViewSchema),
  );
}

export function fetchSupportKnowledgeEffectiveness(articleId: string) {
  return authedGet(
    SUPPORT_KNOWLEDGE_ROUTES.effectiveness(articleId),
    supportKnowledgeEffectivenessSchema.nullable(),
  );
}

export function previewKnowledgeImport(document: unknown) {
  return post(
    SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.preview,
    document,
    portableKnowledgeImportResultSchema,
  );
}

export function previewKnowledgeMatches(input: {
  readonly question: string;
  readonly platform?: (typeof KNOWLEDGE_PLATFORMS)[number];
  readonly draftIds: readonly string[];
}) {
  return post(SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.matches, input, supportKnowledgeMatchResultSchema);
}
export function commitKnowledgeImport(input: {
  readonly document: unknown;
  readonly rows: readonly number[];
  readonly idempotencyKey: string;
  readonly replacements?: readonly { row: number; articleId: string; expectedVersion: number }[];
}) {
  return post(SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.import, input, portableKnowledgeImportResultSchema);
}

export function exportSupportKnowledge(filter: {
  readonly state?: SupportKnowledgeArticleState | undefined;
  readonly category?: SupportKnowledgeContent['category'] | undefined;
  readonly ids?: readonly string[] | undefined;
}) {
  return post(SUPPORT_KNOWLEDGE_PORTABLE_ROUTES.export, filter, portableKnowledgePackageSchema);
}

/** A reviewer writes an article: published at once, or saved as a draft. `.review`. */
export function createSupportKnowledge(input: {
  readonly idempotencyKey: string;
  readonly content: SupportKnowledgeContent;
  readonly publish: boolean;
}): Promise<SupportKnowledgeArticleView> {
  return post(SUPPORT_KNOWLEDGE_ROUTES.articles, input, supportKnowledgeArticleViewSchema);
}

/** Edits an article, naming the version read. An approved article gains a revision. */
export function updateSupportKnowledge(input: {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
  readonly content: SupportKnowledgeContent;
  readonly automation?: KnowledgeAutomationPolicy;
}): Promise<SupportKnowledgeArticleView> {
  const { id, ...body } = input;
  return put(SUPPORT_KNOWLEDGE_ROUTES.article(id), body, supportKnowledgeArticleViewSchema);
}

/** Publish, review or retire an article. */
export function controlSupportKnowledge(input: {
  readonly id: string;
  readonly action: 'publish' | 'retire' | 'review';
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
}): Promise<SupportKnowledgeArticleView> {
  const path = SUPPORT_KNOWLEDGE_ROUTES[input.action](input.id);
  return post(
    path,
    { idempotencyKey: input.idempotencyKey, expectedVersion: input.expectedVersion },
    supportKnowledgeArticleViewSchema,
  );
}

/** Switches an article on or off. */
export function setSupportKnowledgeEnabled(input: {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
  readonly enabled: boolean;
}): Promise<SupportKnowledgeArticleView> {
  const { id, ...body } = input;
  return post(SUPPORT_KNOWLEDGE_ROUTES.enabled(id), body, supportKnowledgeArticleViewSchema);
}

/** The learning-candidate queue. `support_knowledge.view`. */
export function fetchLearningCandidates(
  filter: { state?: SupportLearningCandidateState } = {},
): Promise<SupportLearningCandidateView[]> {
  return authedGet(
    `${SUPPORT_KNOWLEDGE_ROUTES.candidates}${queryOf(filter)}`,
    listOf('candidates', supportLearningCandidateViewSchema),
  );
}

export async function fetchLearningComparison(
  id: string,
): Promise<SupportLearningComparison | null> {
  const result = await authedGet(
    SUPPORT_KNOWLEDGE_ROUTES.comparison(id),
    supportLearningComparisonResultSchema,
  );
  return result.comparison;
}

/** Approve as proposed (`edit` null) or «edit then approve». `support_knowledge.review`. */
export function approveLearningCandidate(input: {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
  readonly edit: SupportKnowledgeContent | null;
}): Promise<SupportLearningCandidateView> {
  const { id, ...body } = input;
  return post(SUPPORT_KNOWLEDGE_ROUTES.approve(id), body, supportLearningCandidateViewSchema);
}

/** Reject a candidate. Terminal; it never enters knowledge. */
export function rejectLearningCandidate(input: {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
  readonly note?: string;
}): Promise<SupportLearningCandidateView> {
  const { id, ...body } = input;
  return post(SUPPORT_KNOWLEDGE_ROUTES.reject(id), body, supportLearningCandidateViewSchema);
}

/**
 * "Propose as knowledge" on one delivered reply (`outboundId`), or — D8 — on a reply the owner
 * typed in the Telegram app (`messageId`). Creates a learning job, never knowledge.
 */
export function proposeAsKnowledge(
  input: {
    readonly conversationId: string;
    readonly idempotencyKey: string;
  } & ({ readonly outboundId: string } | { readonly messageId: string }),
): Promise<{ jobId: string }> {
  return post(
    SUPPORT_KNOWLEDGE_ROUTES.propose(input.conversationId),
    'outboundId' in input
      ? { idempotencyKey: input.idempotencyKey, outboundId: input.outboundId }
      : { idempotencyKey: input.idempotencyKey, messageId: input.messageId },
    oneField('jobId', 'string'),
  );
}

// --- TB9: the knowledge build from NEXA ------------------------------------------------------

const buildEnvelope = {
  parse(value: unknown): { build: SupportKnowledgeBuildView | null } {
    if (typeof value === 'object' && value !== null && 'build' in value) {
      const { build } = value as { build: unknown };
      return { build: build === null ? null : supportKnowledgeBuildViewSchema.parse(build) };
    }
    throw new Error('Unexpected response: no build.');
  },
};

/** The latest build and its proposals, or null. `support_knowledge.view`. */
export function fetchKnowledgeBuild(): Promise<{ build: SupportKnowledgeBuildView | null }> {
  return authedGet(SUPPORT_KNOWLEDGE_BUILD_ROUTES.latest, buildEnvelope);
}

/** Runs the build: a change-set of proposals; no article changes. `.review`. */
export function runKnowledgeBuild(
  idempotencyKey: string,
): Promise<{ build: SupportKnowledgeBuildView | null }> {
  return post(SUPPORT_KNOWLEDGE_BUILD_ROUTES.builds, { idempotencyKey }, buildEnvelope);
}

/** Applies the named proposals, or (null) every non-conflicting one. Never a conflict. */
export function applyKnowledgeBuild(input: {
  readonly buildId: string;
  readonly idempotencyKey: string;
  readonly proposalIds: readonly string[] | null;
}): Promise<SupportKnowledgeBuildApplyResponse> {
  return post(
    SUPPORT_KNOWLEDGE_BUILD_ROUTES.apply(input.buildId),
    { idempotencyKey: input.idempotencyKey, proposalIds: input.proposalIds },
    supportKnowledgeBuildApplyResponseSchema,
  );
}

/** The reviewer's explicit choice on one conflict. */
export function resolveKnowledgeProposal(input: {
  readonly proposalId: string;
  readonly idempotencyKey: string;
  readonly choice: SupportKnowledgeConflictChoice;
}): Promise<SupportKnowledgeProposalView> {
  return post(
    SUPPORT_KNOWLEDGE_BUILD_ROUTES.resolve(input.proposalId),
    { idempotencyKey: input.idempotencyKey, choice: input.choice },
    supportKnowledgeProposalViewSchema,
  );
}

// --- Round N: the shared audience, broadcast and mass operations --------------------------

export function fetchAudienceOptions(): Promise<AudienceOptionsResponse> {
  return authedGet(AUDIENCE_ROUTES.options, audienceOptionsResponseSchema);
}

/** A live count of an audience definition while it is being built. Writes nothing. */
export function previewAudience(definition: unknown): Promise<AudiencePreviewResponse> {
  return post(AUDIENCE_ROUTES.preview, { definition }, audiencePreviewResponseSchema);
}

function paged(base: string, query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  const suffix = params.toString();
  return suffix ? `${base}?${suffix}` : base;
}

export function fetchBroadcasts(
  query: { cursor?: string; limit?: number } = {},
): Promise<BroadcastListResponse> {
  return authedGet(paged(BROADCAST_ROUTES.list, query), broadcastListResponseSchema);
}

export function fetchBroadcastEmojiUsage(id: string, after?: string) {
  return authedGet(
    paged(BROADCAST_ROUTES.emojiUsage, { id, after }),
    broadcastEmojiUsageResponseSchema,
  );
}

export function fetchBroadcast(id: string): Promise<BroadcastResponse> {
  return authedGet(BROADCAST_ROUTES.one(id), broadcastResponseSchema);
}

export function fetchBroadcastRecipients(
  id: string,
  query: { state?: string; cursor?: string; limit?: number } = {},
): Promise<BroadcastRecipientListResponse> {
  return authedGet(
    paged(BROADCAST_ROUTES.recipients(id), query),
    broadcastRecipientListResponseSchema,
  );
}

/** Broadcast V2 (program §19): failures grouped by state and transport code. */
export function fetchBroadcastFailures(id: string): Promise<BroadcastFailureReasonsResponse> {
  return authedGet(BROADCAST_ROUTES.failures(id), broadcastFailureReasonsResponseSchema);
}

/** Roadmap C2: the delivery per bot (each recipient's frozen bot). */
export function fetchBroadcastBots(id: string): Promise<BroadcastBotDeliveryResponse> {
  return authedGet(BROADCAST_ROUTES.bots(id), broadcastBotDeliveryResponseSchema);
}

/** Roadmap C2: the broadcast's own history — tests, launch, steers, re-queues. */
export function fetchBroadcastHistory(id: string): Promise<BroadcastHistoryResponse> {
  return authedGet(BROADCAST_ROUTES.history(id), broadcastHistoryResponseSchema);
}

export interface BroadcastContentWire {
  title: string;
  contentKind: BroadcastContentKind;
  body: string;
  /** A link or (R4 A6) an in-bot action. */
  buttons: BroadcastButton[];
  audience: unknown;
  /** Round N close: the purpose, the FORWARD/COPY source and the pin. */
  purpose: BroadcastPurpose;
  source: { chatId: string; messageId: number } | null;
  pin: boolean;
}

export function createBroadcast(
  input: BroadcastContentWire & { idempotencyKey: string },
): Promise<BroadcastResponse> {
  return post(BROADCAST_ROUTES.create, input, broadcastResponseSchema);
}

export function updateBroadcast(
  id: string,
  input: BroadcastContentWire & { expectedVersion: number },
): Promise<BroadcastResponse> {
  return post(BROADCAST_ROUTES.update(id), input, broadcastResponseSchema);
}

export function uploadBroadcastMedia(
  id: string,
  input: { mimeType: string; fileName: string; contentBase64: string },
): Promise<BroadcastResponse> {
  return post(BROADCAST_ROUTES.media(id), input, broadcastResponseSchema);
}

export function removeBroadcastMedia(id: string): Promise<BroadcastResponse> {
  return post(BROADCAST_ROUTES.removeMedia(id), {}, broadcastResponseSchema);
}

export function previewBroadcast(id: string): Promise<AudiencePreviewResponse> {
  return post(BROADCAST_ROUTES.preview(id), {}, audiencePreviewResponseSchema);
}

export function testBroadcast(id: string): Promise<BroadcastTestResponse> {
  return post(BROADCAST_ROUTES.test(id), {}, broadcastTestResponseSchema);
}

export function launchBroadcast(
  id: string,
  input: {
    idempotencyKey: string;
    mode: 'NOW' | 'SCHEDULE';
    scheduledAt: string | null;
    expectedVersion: number;
    expectedDefinitionHash: string;
    expectedRecipients: number;
    expectedFingerprint: string;
    typedCount: number | null;
  },
): Promise<BroadcastResponse> {
  return post(BROADCAST_ROUTES.launch(id), { ...input, confirmed: true }, broadcastResponseSchema);
}

export function steerBroadcast(
  id: string,
  action: 'pause' | 'resume' | 'cancel' | 'retryFailed' | 'clearPreparation',
  expectedVersion?: number,
): Promise<BroadcastResponse> {
  return post(
    BROADCAST_ROUTES[action](id),
    action === 'clearPreparation'
      ? { expectedVersion, idempotencyKey: `broadcast-cleanup:${id}:${String(expectedVersion)}` }
      : {},
    broadcastResponseSchema,
  );
}

export function fetchBulkOperations(
  query: { cursor?: string; limit?: number } = {},
): Promise<BulkOperationListResponse> {
  return authedGet(paged(BULK_OPERATION_ROUTES.list, query), bulkOperationListResponseSchema);
}

export function fetchBulkOperation(id: string): Promise<BulkOperationResponse> {
  return authedGet(BULK_OPERATION_ROUTES.one(id), bulkOperationResponseSchema);
}

export function fetchBulkItems(
  id: string,
  query: { state?: string; cursor?: string; limit?: number } = {},
): Promise<BulkItemListResponse> {
  return authedGet(paged(BULK_OPERATION_ROUTES.items(id), query), bulkItemListResponseSchema);
}

export function previewBulkOperation(input: {
  grant: BulkGrant;
  definition: unknown;
}): Promise<BulkPreviewResponse> {
  return post(BULK_OPERATION_ROUTES.preview, input, bulkPreviewResponseSchema);
}

export function createBulkOperation(input: {
  idempotencyKey: string;
  grant: BulkGrant;
  definition: unknown;
  notify: boolean;
  note: string;
  expectedDefinitionHash: string;
  expectedCount: number;
  expectedFingerprint: string;
  expectedTotalMinor: string | null;
  typedCount: number | null;
  notBefore: string | null;
}): Promise<BulkOperationResponse> {
  return post(
    BULK_OPERATION_ROUTES.create,
    { ...input, confirmed: true },
    bulkOperationResponseSchema,
  );
}

export function cancelBulkOperation(id: string): Promise<BulkOperationResponse> {
  return post(BULK_OPERATION_ROUTES.cancel(id), {}, bulkOperationResponseSchema);
}

/** Program §13: the FAILED service items a retry would copy, counted. */
export function previewBulkRetry(id: string): Promise<{ preview: BulkRetryPreview }> {
  return post(BULK_OPERATION_ROUTES.retryPreview(id), {}, bulkRetryPreviewResponseSchema);
}

/** Program §13: a NEW operation over exactly those FAILED items. */
export function retryBulkOperation(
  id: string,
  input: {
    idempotencyKey: string;
    note: string;
    expectedCount: number;
    expectedFingerprint: string;
    typedCount: number | null;
  },
): Promise<BulkOperationResponse> {
  return post(
    BULK_OPERATION_ROUTES.retry(id),
    { ...input, confirmed: true },
    bulkOperationResponseSchema,
  );
}

/** Round N close (§B): pause or resume a mass operation. */
export function steerBulkOperation(
  id: string,
  action: 'pause' | 'resume',
): Promise<BulkOperationResponse> {
  return post(BULK_OPERATION_ROUTES[action](id), {}, bulkOperationResponseSchema);
}

// --- Customer 360 (spec §11) -----------------------------------------------------------
//
// Every write carries its idempotency key in the body, as every other command here does;
// every read and write is charged on the server, so a control this page does not draw is a
// courtesy and never the enforcement.

const customer360ControlResponseSchema = customerControlResponseSchema;
export type Customer360ControlResponse = CustomerControlResponse;

export function fetchCustomerOverview(id: string): Promise<{ overview: CustomerOverviewResponse }> {
  return authedGet(CUSTOMER_360_ROUTES.overview(id), customerOverviewResponseSchema);
}

export function setCustomerChannelExemption(
  id: string,
  body: CustomerChannelExemptionRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.channelExemption(id), body, customer360ControlResponseSchema);
}

/** NEXA v095 PR-4 D: the phone-verification exemption (`users.phone_verification.exempt`). */
export function setCustomerPhoneExemption(
  id: string,
  body: CustomerPhoneExemptionRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.phoneExemption(id), body, customer360ControlResponseSchema);
}

export function setCustomerPhone(
  id: string,
  body: CustomerPhoneVerificationRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.phone(id), body, customer360ControlResponseSchema);
}

export function setCustomerLocationOverride(
  id: string,
  body: CustomerLocationOverrideRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.locationOverride(id), body, customer360ControlResponseSchema);
}

export function setCustomerNotifications(
  id: string,
  body: CustomerNotificationsRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.notifications(id), body, customer360ControlResponseSchema);
}

/** Round 11 B6: a customer's expiry / volume reminder switch (`users.notifications.edit`). */
export function setCustomerReminders(
  id: string,
  body: CustomerRemindersRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.reminders(id), body, customer360ControlResponseSchema);
}

/** R10 D3: a customer's personal discount percent (`users.discount.edit`). */
export function setCustomerPersonalDiscount(
  id: string,
  body: CustomerPersonalDiscountRequest,
): Promise<Customer360ControlResponse> {
  return post(CUSTOMER_360_ROUTES.personalDiscount(id), body, customer360ControlResponseSchema);
}

export function toggleCustomerServices(
  id: string,
  body: CustomerServicesToggleRequest,
): Promise<CustomerServicesToggleResponse> {
  return post(CUSTOMER_360_ROUTES.servicesToggle(id), body, customerServicesToggleResponseSchema);
}

export function previewCustomerTransfer(
  id: string,
  body: CustomerTransferPreviewRequest,
): Promise<{ preview: CustomerTransferPreviewResponse }> {
  return post(CUSTOMER_360_ROUTES.transferPreview(id), body, customerTransferPreviewResponseSchema);
}

export function transferCustomer(
  id: string,
  body: CustomerTransferRequest,
): Promise<{ transfer: CustomerTransferResultResponse }> {
  return post(CUSTOMER_360_ROUTES.transfer(id), body, customerTransferResponseSchema);
}

export function placeManualOrder(
  id: string,
  body: CustomerManualOrderRequest,
): Promise<CustomerManualOrderResponse> {
  return post(CUSTOMER_360_ROUTES.manualOrder(id), body, customerManualOrderResponseSchema);
}

export function previewCustomerVpnAttachment(
  id: string,
  body: CustomerVpnAttachmentPreviewRequest,
) {
  return post(
    CUSTOMER_360_ROUTES.vpnAttachmentPreview(id),
    body,
    customerVpnAttachmentPreviewResponseSchema,
  );
}

export function attachCustomerVpnService(id: string, body: CustomerVpnAttachRequest) {
  return post(CUSTOMER_360_ROUTES.vpnAttach(id), body, customerVpnAttachResponseSchema);
}

export function fetchCustomerFinancialSummary(
  id: string,
): Promise<{ summary: CustomerFinancialSummaryResponse }> {
  return authedGet(
    CUSTOMER_360_ROUTES.financialSummary(id),
    customerFinancialSummaryResponseSchema,
  );
}

export function fetchCustomerTimeline(id: string): Promise<CustomerTimelineResponse> {
  return authedGet(CUSTOMER_360_ROUTES.timeline(id), customerTimelineResponseSchema);
}

/**
 * Roadmap B5: what about one customer waits for a person, and their newest orders and
 * payments. Each section the viewer may not open is null; `users.view` is charged.
 */
export function fetchCustomerWorkspace(
  id: string,
): Promise<{ workspace: CustomerWorkspaceResponse }> {
  return authedGet(CUSTOMER_360_ROUTES.workspace(id), customerWorkspaceResponseSchema);
}

// --- Phase B3: the notification center -----------------------------------------------

export function fetchInboxSummary(): Promise<InboxSummaryResponse> {
  return authedGet(NOTIFICATION_CENTER_ROUTES.summary, inboxSummaryResponseSchema);
}

export function fetchInbox(filters: {
  unread?: boolean;
  category?: NotificationCategory;
  cursor?: { readonly at: string; readonly id: string };
  limit?: number;
}): Promise<InboxListResponse> {
  const params = new URLSearchParams();
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.unread === true) params.set('unread', 'true');
  if (filters.category !== undefined) params.set('category', filters.category);
  if (filters.cursor !== undefined) {
    params.set('beforeAt', filters.cursor.at);
    params.set('beforeId', filters.cursor.id);
  }
  const suffix = params.toString();
  const path = NOTIFICATION_CENTER_ROUTES.list;
  return authedGet(suffix ? `${path}?${suffix}` : path, inboxListResponseSchema);
}

/** Read or unread: a SET of this administrator's own state, so a repeat changes nothing. */
export function markInbox(input: { id: string; read: boolean }): Promise<MarkInboxResponse> {
  return post(
    NOTIFICATION_CENTER_ROUTES.mark(input.id),
    { read: input.read },
    markInboxResponseSchema,
  );
}

export function markAllInbox(input: {
  category?: NotificationCategory;
}): Promise<MarkAllInboxResponse> {
  return post(
    NOTIFICATION_CENTER_ROUTES.markAll,
    input.category === undefined ? {} : { category: input.category },
    markAllInboxResponseSchema,
  );
}

// --- Phase A2: «ارسال پیام» -------------------------------------------------------------

/** The customer's direct messages, newest first; `cursor` is the previous page's last row. */
export function fetchDirectMessages(
  customerId: string,
  cursor?: { readonly at: string; readonly id: string },
): Promise<DirectMessageListResponse> {
  const params = new URLSearchParams();
  if (cursor !== undefined) {
    params.set('beforeAt', cursor.at);
    params.set('beforeId', cursor.id);
  }
  const suffix = params.toString();
  const path = DIRECT_MESSAGE_ROUTES.list(customerId);
  return authedGet(suffix ? `${path}?${suffix}` : path, directMessageListResponseSchema);
}

/** Queues one message; the same key answers with the same message (`replayed`). */
export function sendDirectMessage(input: {
  customerId: string;
  idempotencyKey: string;
  text: string;
  file: DirectMessageFile | null;
}): Promise<DirectMessageResponse> {
  return post(
    DIRECT_MESSAGE_ROUTES.send(input.customerId),
    { idempotencyKey: input.idempotencyKey, text: input.text, file: input.file },
    directMessageResponseSchema,
  );
}

// --- Audit log (Phase D1) ------------------------------------------------------

/** The audit log's filters as the page holds them; every one is ANDed on the server. */
export interface AuditLogFilters {
  readonly actor?: string;
  readonly actorType?: string;
  readonly customerId?: string;
  readonly action?: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly result?: string;
  readonly security?: string;
  /** Half-open `[from, to)`, as ISO instants. */
  readonly from?: string;
  readonly to?: string;
}

function auditLogParams(filters: AuditLogFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value === 'string' && value !== '') params.set(key, value);
  }
  return params;
}

/** One page of the audit log, newest first. `audit.view`. */
export function fetchAuditLog(
  filters: AuditLogFilters,
  page: { readonly limit: number; readonly cursor?: string },
): Promise<AuditLogListResponse> {
  const params = auditLogParams(filters);
  params.set('limit', String(page.limit));
  if (page.cursor !== undefined) params.set('cursor', page.cursor);
  return authedGet(`${AUDIT_LOG_ROUTES.list}?${params.toString()}`, auditLogListResponseSchema);
}

/**
 * The CSV download of exactly these filters. A URL rather than a fetch, for the reason
 * `reportExportUrl` gives. `audit.export`; the server records every export.
 */
export function auditLogExportUrl(filters: AuditLogFilters): string {
  const params = auditLogParams(filters);
  params.set('format', 'csv');
  return `${API_PREFIX}${AUDIT_LOG_ROUTES.export}?${params.toString()}`;
}

// --- Customer notes and tags (program §8) ---------------------------------------------
//
// Operator-only. Reading tags is `users.view`; the catalogue is `users.tags.manage`, a
// customer's tags `users.tags.assign`, notes `users.notes.view` / `users.notes.write` — all
// charged on the server.

export function fetchCustomerTagCatalogue(): Promise<CustomerTagListResponse> {
  return authedGet(CUSTOMER_CRM_ROUTES.tags, customerTagListResponseSchema);
}

export function createCustomerTag(
  body: CustomerTagCreateRequest,
): Promise<CustomerTagWriteResponse> {
  return post(CUSTOMER_CRM_ROUTES.tags, body, customerTagWriteResponseSchema);
}

export function updateCustomerTag(
  tagId: string,
  body: CustomerTagUpdateRequest,
): Promise<CustomerTagWriteResponse> {
  return post(CUSTOMER_CRM_ROUTES.tag(tagId), body, customerTagWriteResponseSchema);
}

export function archiveCustomerTag(
  tagId: string,
  body: CustomerTagArchiveRequest,
): Promise<CustomerTagWriteResponse> {
  return post(CUSTOMER_CRM_ROUTES.tagArchive(tagId), body, customerTagWriteResponseSchema);
}

export function fetchCustomerTags(customerId: string): Promise<CustomerTagsResponse> {
  return authedGet(CUSTOMER_CRM_ROUTES.customerTags(customerId), customerTagsResponseSchema);
}

export function assignCustomerTag(
  customerId: string,
  body: CustomerTagAssignmentRequest,
): Promise<CustomerTagAssignmentResponse> {
  return post(
    CUSTOMER_CRM_ROUTES.customerTags(customerId),
    body,
    customerTagAssignmentResponseSchema,
  );
}

export function removeCustomerTag(
  customerId: string,
  body: CustomerTagAssignmentRequest,
): Promise<CustomerTagAssignmentResponse> {
  return post(
    CUSTOMER_CRM_ROUTES.customerTagRemove(customerId),
    body,
    customerTagAssignmentResponseSchema,
  );
}

export function fetchCustomerNotes(
  customerId: string,
  cursor?: string,
  limit?: number,
): Promise<CustomerNoteListResponse> {
  const path = CUSTOMER_CRM_ROUTES.customerNotes(customerId);
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  if (cursor !== undefined) params.set('cursor', cursor);
  const search = params.toString();
  return authedGet(search === '' ? path : `${path}?${search}`, customerNoteListResponseSchema);
}

export function addCustomerNote(
  customerId: string,
  body: CustomerNoteCreateRequest,
): Promise<CustomerNoteCreateResponse> {
  return post(
    CUSTOMER_CRM_ROUTES.customerNotes(customerId),
    body,
    customerNoteCreateResponseSchema,
  );
}

// ---------------------------------------------------------------------------
// Phase E3: incidents and maintenance
// ---------------------------------------------------------------------------

/** One page, newest first; `cursor` is the previous page's `nextCursor`. */
export function fetchIncidents(query: { cursor?: string } = {}): Promise<IncidentListResponse> {
  const path =
    query.cursor === undefined || query.cursor === ''
      ? INCIDENT_ROUTES.list
      : `${INCIDENT_ROUTES.list}?cursor=${encodeURIComponent(query.cursor)}`;
  return authedGet(path, incidentListResponseSchema);
}

export function fetchIncident(id: string): Promise<IncidentDetailResponse> {
  return authedGet(INCIDENT_ROUTES.one(encodeURIComponent(id)), incidentDetailResponseSchema);
}

/** The admin banner: any administrator may read it. */
export function fetchIncidentBanner(): Promise<IncidentBannerResponse> {
  return authedGet(INCIDENT_ROUTES.banner, incidentBannerResponseSchema);
}

export function createIncident(input: CreateIncidentRequest): Promise<IncidentResponse> {
  return post(INCIDENT_ROUTES.create, input, incidentResponseSchema);
}

export function updateIncident(
  input: UpdateIncidentRequest & { id: string },
): Promise<IncidentResponse> {
  const { id, ...body } = input;
  return post(INCIDENT_ROUTES.update(encodeURIComponent(id)), body, incidentResponseSchema);
}

export type IncidentAction = 'start' | 'resolve' | 'cancel';

export function actOnIncident(
  input: IncidentActionRequest & { id: string; action: IncidentAction },
): Promise<IncidentResponse> {
  const { id, action, ...body } = input;
  return post(INCIDENT_ROUTES[action](encodeURIComponent(id)), body, incidentResponseSchema);
}

/** Idempotent by construction on the server: each effect is claimed once per subject. */
export function applyIncidentEffects(id: string): Promise<IncidentResponse> {
  return post(INCIDENT_ROUTES.applyEffects(encodeURIComponent(id)), {}, incidentResponseSchema);
}

export function fetchIncidentNoticePreview(id: string): Promise<IncidentNoticePreviewResponse> {
  return authedGet(
    INCIDENT_ROUTES.noticePreview(encodeURIComponent(id)),
    incidentNoticePreviewResponseSchema,
  );
}

export function sendIncidentNotice(
  input: IncidentNoticeRequest & { id: string },
): Promise<IncidentNoticeResponse> {
  const { id, ...body } = input;
  return post(INCIDENT_ROUTES.notice(encodeURIComponent(id)), body, incidentNoticeResponseSchema);
}

// --- Mirza `.nxpkg` importer (`legacy.migration.*`) -----------------------------------------

/** What the server can do: the flag, the ceilings, the approval phrase, production-likeness. */
export function fetchLegacyMigrationCapabilities(): Promise<LegacyMigrationCapabilitiesResponse> {
  return authedGet(LEGACY_MIGRATION_ROUTES.capabilities, legacyMigrationCapabilitiesResponseSchema);
}

function pageOf(route: string, after?: string): string {
  return after === undefined ? route : `${route}?after=${encodeURIComponent(after)}`;
}

/** One page of package imports, newest first (`legacy.migration.view`). Counts and codes only. */
export function fetchLegacyMigrationImports(
  after?: string,
): Promise<LegacyMigrationImportListResponse> {
  return authedGet(
    pageOf(LEGACY_MIGRATION_ROUTES.list, after),
    legacyMigrationImportListResponseSchema,
  );
}

export function fetchLegacyMigrationImport(id: string): Promise<LegacyMigrationImportResponse> {
  return authedGet(LEGACY_MIGRATION_ROUTES.detail(id), legacyMigrationImportResponseSchema);
}

/**
 * A raw octet-stream upload, the recovery upload's shape: the `File` is the body (it streams;
 * no multipart wrapper), and the name travels in a header the server treats as a label.
 */
async function uploadRaw(path: string, file: File): Promise<LegacyMigrationImportResponse> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/octet-stream',
      accept: 'application/json',
      'x-nexa-filename': encodeURIComponent(file.name),
    },
    body: file,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return legacyMigrationImportResponseSchema.parse(payload);
}

/** Uploads a `.nxpkg` package (`legacy.migration.manage`). Nothing is opened by the request. */
export function uploadLegacyMigrationPackage(file: File): Promise<LegacyMigrationImportResponse> {
  return uploadRaw(LEGACY_MIGRATION_ROUTES.upload, file);
}

/** Uploads the converter's `ownership-decisions.json` for an import. */
export function uploadLegacyMigrationDecisions(
  id: string,
  file: File,
): Promise<LegacyMigrationImportResponse> {
  return uploadRaw(LEGACY_MIGRATION_ROUTES.decisions(id), file);
}

/** The package key or passphrase, once. Write-only: the answer says only that one is held. */
export function setLegacyMigrationKey(
  id: string,
  body: LegacyMigrationKeyRequest,
): Promise<LegacyMigrationImportResponse> {
  return post(LEGACY_MIGRATION_ROUTES.key(id), body, legacyMigrationImportResponseSchema);
}

export function setLegacyMigrationPanelBindings(
  id: string,
  body: LegacyMigrationPanelBindingsRequest,
): Promise<LegacyMigrationImportResponse> {
  return post(LEGACY_MIGRATION_ROUTES.panelBindings(id), body, legacyMigrationImportResponseSchema);
}

export function requestLegacyMigrationDryRun(
  id: string,
  idempotencyKey: string,
): Promise<LegacyMigrationImportResponse> {
  return post(
    LEGACY_MIGRATION_ROUTES.dryRun(id),
    { idempotencyKey },
    legacyMigrationImportResponseSchema,
  );
}

/**
 * The "adopt approved" lane (`legacy.migration.apply`, CRITICAL): a VERIFIED re-upload of an
 * imported package executes the operators' ADOPT approvals of that source instead of a dry run.
 */
export function requestLegacyMigrationAdopt(
  id: string,
  idempotencyKey: string,
): Promise<LegacyMigrationImportResponse> {
  return post(
    LEGACY_MIGRATION_ROUTES.adopt(id),
    { idempotencyKey },
    legacyMigrationImportResponseSchema,
  );
}

/** The owner's approval of ONE dry run digest (`legacy.migration.apply`, CRITICAL). */
export function approveLegacyMigration(
  id: string,
  body: LegacyMigrationApproveRequest,
): Promise<LegacyMigrationImportResponse> {
  return post(LEGACY_MIGRATION_ROUTES.approve(id), body, legacyMigrationImportResponseSchema);
}

export function cancelLegacyMigration(
  id: string,
  idempotencyKey: string,
): Promise<LegacyMigrationImportResponse> {
  return post(
    LEGACY_MIGRATION_ROUTES.cancel(id),
    { idempotencyKey },
    legacyMigrationImportResponseSchema,
  );
}

// Track 3 §2: one panel's PANEL-scoped settings (the «فایل‌های اتصال» tab).
import {
  panelSettingListResponseSchema,
  panelSettingWriteResponseSchema,
  type PanelSettingListResponse,
  type PanelSettingWriteResponse,
} from '@nexa/contracts';

export function fetchPanelSettings(panelId: string): Promise<PanelSettingListResponse> {
  return authedGet(PANEL_ROUTES.settings(panelId), panelSettingListResponseSchema);
}

/** One key, with the version it was read at; a stale one is refused, not merged. */
export function savePanelSetting(
  panelId: string,
  input: { key: string; value: unknown; expectedVersion: number | null; idempotencyKey: string },
): Promise<PanelSettingWriteResponse> {
  const { key, ...body } = input;
  return post(PANEL_ROUTES.setting(panelId, key), body, panelSettingWriteResponseSchema);
}

// R10 D4: gift cards (wallet top-up codes). `gift_cards.view` / `.create` / `.export` /
// `.disable`, each charged on the server.
import {
  GIFT_CARD_ROUTES,
  giftCardBatchListResponseSchema,
  giftCardHistorySchema,
  giftCardBatchResponseSchema,
  giftCardDisablePreviewResponseSchema,
  giftCardDisableResponseSchema,
  type GiftCardBatchCreateRequest,
  type GiftCardBatchListResponse,
  type GiftCardBatchResponse,
  type GiftCardDisablePreviewResponse,
  type GiftCardReactivateRequest,
  type GiftCardDisableRequest,
  type GiftCardDisableResponse,
} from '@nexa/contracts';

/** One page of batches, newest first, with the wallet currency and the feature's state. */
export function fetchGiftCardHistory(id: string, before?: string) {
  return authedGet(
    GIFT_CARD_ROUTES.history(id) + (before ? '?before=' + encodeURIComponent(before) : ''),
    giftCardHistorySchema,
  );
}
export function fetchGiftCardBatches(cursor?: string): Promise<GiftCardBatchListResponse> {
  const path =
    cursor === undefined
      ? GIFT_CARD_ROUTES.batches
      : `${GIFT_CARD_ROUTES.batches}?cursor=${encodeURIComponent(cursor)}`;
  return authedGet(path, giftCardBatchListResponseSchema);
}

/** Mints a batch. The answer is the batch, never its codes: those are downloaded. */
export function createGiftCardBatch(
  body: GiftCardBatchCreateRequest,
): Promise<GiftCardBatchResponse> {
  return post(GIFT_CARD_ROUTES.batches, body, giftCardBatchResponseSchema);
}

/**
 * The CSV of a batch's codes, as a URL rather than a fetch — the browser downloads it with the
 * session cookie, as `auditLogExportUrl` does. Available for 24 hours after the batch is made.
 */
export function giftCardExportUrl(batchId: string): string {
  return `${API_PREFIX}${GIFT_CARD_ROUTES.exportCsv(batchId)}`;
}

/** The same export as text, for the workbook made from it in the browser. */
export async function fetchGiftCardExport(batchId: string): Promise<string> {
  const response = await fetch(giftCardExportUrl(batchId), { credentials: 'same-origin' });
  if (!response.ok) throw toApiError(response.status, await response.json().catch(() => null));
  return response.text();
}

/** The dry run of a disable: how many unredeemed codes it would stop, counted now. */
export function fetchGiftCardDisablePreview(
  batchId: string,
): Promise<GiftCardDisablePreviewResponse> {
  return authedGet(GIFT_CARD_ROUTES.disablePreview(batchId), giftCardDisablePreviewResponseSchema);
}

export function reactivateGiftCardBatch(batchId: string, body: GiftCardReactivateRequest) {
  return post(GIFT_CARD_ROUTES.reactivate(batchId), body, giftCardBatchResponseSchema);
}

export function disableGiftCardBatch(
  batchId: string,
  body: GiftCardDisableRequest,
): Promise<GiftCardDisableResponse> {
  return post(GIFT_CARD_ROUTES.disable(batchId), body, giftCardDisableResponseSchema);
}

// --- Phase 6B PR-3: «خروجی داده», the open data export ------------------------------------

/** A hosted bot's owner: their own exports. */
export function fetchDataExports(): Promise<DataExportsResponse> {
  return authedGet(DATA_EXPORT_ROUTES.own, { parse: (v) => v as DataExportsResponse });
}

export function requestDataExport(idempotencyKey: string): Promise<DataExportRequestResponse> {
  return post(
    DATA_EXPORT_ROUTES.own,
    { idempotencyKey },
    { parse: (v) => v as DataExportRequestResponse },
  );
}

/** A same-origin link: the browser downloads the ZIP with the session cookie. */
export function dataExportDownloadHref(id: string): string {
  return `${API_PREFIX}${DATA_EXPORT_ROUTES.ownDownload.replace(':id', encodeURIComponent(id))}`;
}

// The installation owner's door, from the hosting section: one hosted bot's exports.
export function fetchHostedDataExports(tenantId: string): Promise<DataExportsResponse> {
  return authedGet(hostingPath(DATA_EXPORT_ROUTES.hosted, tenantId), {
    parse: (v) => v as DataExportsResponse,
  });
}

export function requestHostedDataExport(
  tenantId: string,
  body: DataExportHostRequest,
): Promise<DataExportRequestResponse> {
  return post(hostingPath(DATA_EXPORT_ROUTES.hosted, tenantId), body, {
    parse: (v) => v as DataExportRequestResponse,
  });
}

export function hostedDataExportDownloadHref(tenantId: string, id: string): string {
  return `${API_PREFIX}${hostingPath(DATA_EXPORT_ROUTES.hostedDownload, tenantId).replace(':id', encodeURIComponent(id))}`;
}

// --- Phase 6A (D1): «میزبانی‌ها», the installation owner's creator panel ---------------------

/**
 * The hosting contracts declare TypeScript shapes and no zod response schemas, so the answer is
 * typed, not parsed. Every request is still built from the contract's own request type, and the
 * server remains the only judge of what it accepts.
 */
function hostingShape<T>(): { parse: (v: unknown) => T } {
  return { parse: (v) => v as T };
}

function hostingPath(template: string, tenantId: string): string {
  return template.replace(':tenantId', encodeURIComponent(tenantId));
}

/** Where the section stands: the factor, this session's section session, the create switch. */
export function fetchHostingStatus(): Promise<HostingStatusResponse> {
  return authedGet(HOSTING_ROUTES.status, hostingShape<HostingStatusResponse>());
}

export function enrolHostingFactor(password: string): Promise<HostingEnrolResponse> {
  return post(HOSTING_ROUTES.enrol, { password }, hostingShape<HostingEnrolResponse>());
}

export function activateHostingFactor(code: string): Promise<HostingActivateResponse> {
  return post(HOSTING_ROUTES.activate, { code }, hostingShape<HostingActivateResponse>());
}

export function openHostingSession(proof: HostingProof): Promise<HostingSessionResponse> {
  return post(HOSTING_ROUTES.openSession, { proof }, hostingShape<HostingSessionResponse>());
}

export function closeHostingSession(): Promise<{ closed: number }> {
  return post(HOSTING_ROUTES.closeSession, {}, hostingShape<{ closed: number }>());
}

export function regenerateHostingRecoveryCodes(
  proof: HostingProof,
): Promise<HostingRecoveryCodesResponse> {
  return post(
    HOSTING_ROUTES.recoveryCodes,
    { proof },
    hostingShape<HostingRecoveryCodesResponse>(),
  );
}

export function fetchHostedBots(): Promise<HostedBotsResponse> {
  return authedGet(HOSTING_ROUTES.bots, hostingShape<HostedBotsResponse>());
}

export function createHostedBot(body: HostedBotCreateRequest): Promise<HostedBotResponse> {
  return post(HOSTING_ROUTES.bots, body, hostingShape<HostedBotResponse>());
}

/** Suspend, activate or soft-delete: one body, three routes. */
export function actOnHostedBot(
  action: 'suspend' | 'activateBot' | 'delete',
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof; reason?: string },
): Promise<HostedBotResponse> {
  return post(
    hostingPath(HOSTING_ROUTES[action], tenantId),
    body,
    hostingShape<HostedBotResponse>(),
  );
}

/** Enter a hosted bot's panel (phase 6B): a fresh code mints a one-time entry on the bot's own domain. */
export function enterHostedBot(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof },
): Promise<HostedBotEnterResponse> {
  return post(
    hostingPath(HOSTING_ROUTES.enter, tenantId),
    body,
    hostingShape<HostedBotEnterResponse>(),
  );
}

/** The hosted domain's `/enter` page: spends the token, the session cookie comes back. */
export function redeemHostedEnter(token: string): Promise<{ expiresAt: string }> {
  return post(AUTH_ROUTES.enter, { token }, hostingShape<{ expiresAt: string }>());
}

export function fetchHostedBotPurgePreview(
  tenantId: string,
): Promise<HostedBotPurgePreviewResponse> {
  return authedGet(
    hostingPath(HOSTING_ROUTES.purgePreview, tenantId),
    hostingShape<HostedBotPurgePreviewResponse>(),
  );
}

export function purgeHostedBot(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof; confirmSlug: string },
): Promise<HostedBotPurgeResponse> {
  return post(
    hostingPath(HOSTING_ROUTES.purge, tenantId),
    body,
    hostingShape<HostedBotPurgeResponse>(),
  );
}

export function setHostedBotExpiry(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof; expiresAt: string | null },
): Promise<HostedBotResponse> {
  return post(
    hostingPath(HOSTING_ROUTES.expiry, tenantId),
    body,
    hostingShape<HostedBotResponse>(),
  );
}

export function setHostedBotLimit(
  tenantId: string,
  body: {
    idempotencyKey: string;
    proof: HostingProof;
    resource: CapacitySetLimitRequest['resource'];
    limit: CapacitySetLimitRequest['limit'];
  },
): Promise<CapacitySetLimitResponse> {
  return post(
    hostingPath(HOSTING_ROUTES.setLimit, tenantId),
    body,
    hostingShape<CapacitySetLimitResponse>(),
  );
}

export function fetchHostingServer(): Promise<HostingServerResponse> {
  return authedGet(HOSTING_ROUTES.server, hostingShape<HostingServerResponse>());
}

// --- Reseller-phase PR-6: «درخواست‌های نماینده‌ها» -------------------------------------------

export function fetchResellerBotRequests(
  cursor?: string,
): Promise<ResellerBotRequestsAdminResponse> {
  return authedGet(
    RESELLER_BOT_ADMIN_ROUTES.list +
      `?${new URLSearchParams({ limit: '50', ...(cursor === undefined ? {} : { cursor }) }).toString()}`,
    hostingShape<ResellerBotRequestsAdminResponse>(),
  );
}

export function approveResellerBotRequest(
  requestId: string,
  body: { idempotencyKey: string; proof: HostingProof },
): Promise<ResellerBotRequestAdminResponse> {
  return post(
    RESELLER_BOT_ADMIN_ROUTES.approve.replace(':requestId', encodeURIComponent(requestId)),
    body,
    hostingShape<ResellerBotRequestAdminResponse>(),
  );
}

export function rejectResellerBotRequest(
  requestId: string,
  body: { idempotencyKey: string; reason: string },
): Promise<ResellerBotRequestAdminResponse> {
  return post(
    RESELLER_BOT_ADMIN_ROUTES.reject.replace(':requestId', encodeURIComponent(requestId)),
    body,
    hostingShape<ResellerBotRequestAdminResponse>(),
  );
}

/** Hands the request's sealed token to the hosted bot's activation; the token never comes here. */
export function configureResellerBotActivation(
  requestId: string,
  body: { idempotencyKey: string; proof: HostingProof; domain: string },
): Promise<HostedActivationResponse> {
  return post(
    RESELLER_BOT_ADMIN_ROUTES.configure.replace(':requestId', encodeURIComponent(requestId)),
    body,
    hostingShape<HostedActivationResponse>(),
  );
}

// --- Phase 6A PR-4: the activation of a hosted bot --------------------------------------------

export function fetchHostedActivation(tenantId: string): Promise<HostedActivationView> {
  return authedGet(
    hostingPath(HOSTING_ACTIVATION_ROUTES.status, tenantId),
    hostingShape<HostedActivationView>(),
  );
}

/** The bot token and the domain, with a fresh second-factor proof. Never returned. */
export function configureHostedActivation(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof; botToken: string; domain: string },
): Promise<HostedActivationResponse> {
  return post(
    hostingPath(HOSTING_ACTIVATION_ROUTES.configure, tenantId),
    body,
    hostingShape<HostedActivationResponse>(),
  );
}

/** Re-runs one check (token, domain, SSL, webhook). No code: it changes nothing a check did not prove. */
export function runHostedActivationStep(
  tenantId: string,
  step: HostedActivationRunnableStep,
  idempotencyKey: string,
): Promise<HostedActivationResponse> {
  return post(
    hostingPath(HOSTING_ACTIVATION_ROUTES.runStep, tenantId).replace(':step', step),
    { idempotencyKey },
    hostingShape<HostedActivationResponse>(),
  );
}

export function issueHostedActivationLink(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof },
): Promise<HostedActivationLinkResponse> {
  return post(
    hostingPath(HOSTING_ACTIVATION_ROUTES.link, tenantId),
    body,
    hostingShape<HostedActivationLinkResponse>(),
  );
}

/** The hosted owner's own page: anonymous, the link's token is the credential. */
export function redeemHostedActivation(
  body: HostedActivationRedeemRequest,
): Promise<HostedActivationRedeemResponse> {
  return post(
    HOSTED_ACTIVATION_ROUTES.redeem,
    body,
    hostingShape<HostedActivationRedeemResponse>(),
  );
}

// ---------------------------------------------------------------------------
// PR-2 — «درخواست‌های نمایندگی»
// ---------------------------------------------------------------------------

export interface ResellerRequestFilters {
  readonly filter?: ResellerRequestListFilter;
  readonly cursor?: { readonly at: string; readonly id: string };
  readonly limit?: number;
}

export function fetchResellerRequests(
  filters: ResellerRequestFilters = {},
): Promise<ResellerRequestListResponse> {
  const params = new URLSearchParams();
  if (filters.filter !== undefined) params.set('filter', filters.filter);
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.cursor !== undefined) {
    params.set('before', filters.cursor.at);
    params.set('beforeId', filters.cursor.id);
  }
  const suffix = params.toString();
  return authedGet(
    suffix ? `${RESELLER_REQUEST_ROUTES.list}?${suffix}` : RESELLER_REQUEST_ROUTES.list,
    resellerRequestListResponseSchema,
  );
}

export function fetchResellerRequest(id: string): Promise<ResellerRequestDetailResponse> {
  return authedGet(RESELLER_REQUEST_ROUTES.detail(id), resellerRequestDetailResponseSchema);
}

/** The operator's message to the applicant. The key is minted per submission. */
export function messageResellerRequest(input: {
  id: string;
  idempotencyKey: string;
  text: string;
  requestQuestionnaire?: true;
}): Promise<ResellerRequestDetailResponse> {
  return post(
    RESELLER_REQUEST_ROUTES.message(input.id),
    {
      idempotencyKey: input.idempotencyKey,
      text: input.text,
      requestQuestionnaire: input.requestQuestionnaire,
    },
    resellerRequestDetailResponseSchema,
  );
}

export function approveResellerRequest(input: {
  id: string;
  idempotencyKey: string;
  tierId: string;
}): Promise<ResellerRequestDetailResponse> {
  return post(
    RESELLER_REQUEST_ROUTES.approve(input.id),
    { idempotencyKey: input.idempotencyKey, tierId: input.tierId },
    resellerRequestDetailResponseSchema,
  );
}

export function rejectResellerRequest(input: {
  id: string;
  idempotencyKey: string;
  reason?: string;
}): Promise<ResellerRequestDetailResponse> {
  return post(
    RESELLER_REQUEST_ROUTES.reject(input.id),
    {
      idempotencyKey: input.idempotencyKey,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    },
    resellerRequestDetailResponseSchema,
  );
}

/** An applicant's photo as a Blob this tab owns (served as an octet-stream attachment). */
export async function fetchResellerRequestAttachment(messageId: string): Promise<Blob> {
  const response = await fetch(`${API_PREFIX}${RESELLER_REQUEST_ROUTES.attachment(messageId)}`, {
    credentials: 'same-origin',
    headers: { accept: 'application/octet-stream' },
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toApiError(response.status, payload);
  }
  return response.blob();
}

export function fetchResellerRequestQuestions(): Promise<ResellerRequestQuestionsResponse> {
  return authedGet(RESELLER_REQUEST_ROUTES.questions, resellerRequestQuestionsResponseSchema);
}

export function saveResellerRequestQuestions(
  input: ResellerRequestQuestionsSaveRequest,
): Promise<ResellerRequestQuestionsResponse> {
  return post(RESELLER_REQUEST_ROUTES.questions, input, resellerRequestQuestionsResponseSchema);
}

// --- Phase 6B PR-2: hosted-bot backups and «بازیابی ربات از فایل» ------------------------------

function hostedBackupPath(template: string, tenantId: string, runId?: string): string {
  const path = hostingPath(template, tenantId);
  return runId === undefined ? path : path.replace(':runId', encodeURIComponent(runId));
}

function restorePath(template: string, restoreId: string): string {
  return template.replace(':restoreId', encodeURIComponent(restoreId));
}

export function fetchHostedBackup(tenantId: string): Promise<HostedBackupResponse> {
  return authedGet(
    hostedBackupPath(HOSTED_BACKUP_ROUTES.bot, tenantId),
    hostingShape<HostedBackupResponse>(),
  );
}

export function setHostedBackupSchedule(
  tenantId: string,
  body: {
    idempotencyKey: string;
    proof: HostingProof;
    enabled: boolean;
    dailyTime: string;
    keep: number;
  },
): Promise<HostedBackupResponse> {
  return post(
    hostedBackupPath(HOSTED_BACKUP_ROUTES.schedule, tenantId),
    body,
    hostingShape<HostedBackupResponse>(),
  );
}

/** The password travels once, in this body; it is never returned. */
export function setHostedBackupPassword(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof; password: string },
): Promise<HostedBackupResponse> {
  return post(
    hostedBackupPath(HOSTED_BACKUP_ROUTES.password, tenantId),
    body,
    hostingShape<HostedBackupResponse>(),
  );
}

export function requestHostedBackupRun(
  tenantId: string,
  body: { idempotencyKey: string; proof: HostingProof },
): Promise<HostedBackupResponse> {
  return post(
    hostedBackupPath(HOSTED_BACKUP_ROUTES.run, tenantId),
    body,
    hostingShape<HostedBackupResponse>(),
  );
}

/** A POST (it spends a fresh code); the answer's body is the encrypted archive. */
export async function downloadHostedArchive(
  tenantId: string,
  runId: string,
  proof: HostingProof,
): Promise<Blob> {
  const response = await fetch(
    `${API_PREFIX}${hostedBackupPath(HOSTED_BACKUP_ROUTES.download, tenantId, runId)}`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/octet-stream' },
      body: JSON.stringify({ proof }),
    },
  );
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toApiError(response.status, payload);
  }
  return response.blob();
}

/**
 * «بازیابی روی همین سرور»: one of the bot's own archives, dry-run as a REPLACE of the same bot.
 * Answers the VERIFIED restore request; it is confirmed in «بازیابی ربات از فایل».
 */
export function restoreHostedArchiveHere(
  tenantId: string,
  runId: string,
  body: { proof: HostingProof; password: string },
): Promise<TenantRestoreView> {
  return post(
    hostedBackupPath(HOSTED_BACKUP_ROUTES.restoreHere, tenantId, runId),
    body,
    hostingShape<TenantRestoreView>(),
  );
}

/** The hosted bot's own Web Admin: «managed by the host» and the last backup's time. */
export function fetchOwnHostedBackup(): Promise<HostedOwnBackupResponse> {
  return authedGet(HOSTED_BACKUP_ROUTES.own, hostingShape<HostedOwnBackupResponse>());
}

export function fetchTenantRestores(): Promise<TenantRestoresResponse> {
  return authedGet(HOSTED_BACKUP_ROUTES.restores, hostingShape<TenantRestoresResponse>());
}

export async function uploadTenantRestore(file: File): Promise<TenantRestoreUploadResponse> {
  const response = await fetch(`${API_PREFIX}${HOSTED_BACKUP_ROUTES.upload}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream', accept: 'application/json' },
    body: file,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response.status, payload);
  return payload as TenantRestoreUploadResponse;
}

export function dryRunTenantRestore(
  restoreId: string,
  body: { proof: HostingProof; password: string; slug?: string; mode?: 'NEW' | 'REPLACE' },
): Promise<TenantRestoreView> {
  return post(
    restorePath(HOSTED_BACKUP_ROUTES.dryRun, restoreId),
    body,
    hostingShape<TenantRestoreView>(),
  );
}

export function confirmTenantRestore(
  restoreId: string,
  body: { idempotencyKey: string; proof: HostingProof },
): Promise<TenantRestoreView> {
  return post(
    restorePath(HOSTED_BACKUP_ROUTES.confirm, restoreId),
    body,
    hostingShape<TenantRestoreView>(),
  );
}

export function cancelTenantRestore(
  restoreId: string,
  body: { proof: HostingProof },
): Promise<TenantRestoreView> {
  return post(
    restorePath(HOSTED_BACKUP_ROUTES.cancel, restoreId),
    body,
    hostingShape<TenantRestoreView>(),
  );
}

// ---------------------------------------------------------------------------
// The reseller drawer's «پنل وب» card (reseller web panel, PR-4)
// ---------------------------------------------------------------------------

function webPanelPath(template: string, customerId: string): string {
  return template.replace(':customerId', encodeURIComponent(customerId));
}

/** Last sign-in, open sessions and 2FA of one reseller's web panel (`resellers.view`). */
export function fetchResellerWebPanel(customerId: string): Promise<ResellerWebPanelSummary> {
  return authedGet(
    webPanelPath(RESELLER_WEB_ADMIN_ROUTES.summary, customerId),
    resellerWebPanelSummarySchema,
  );
}

/** PR-5: today's, the quota and the lifetime count of the reseller's panel trials. */
export function fetchResellerWebTrials(customerId: string): Promise<ResellerAdminTrials> {
  return authedGet(
    webPanelPath(RESELLER_SELLING_ADMIN_ROUTES.trials, customerId),
    resellerAdminTrialsSchema,
  );
}

/** PR-5: removes the reseller's two-step sign-in (`resellers.edit`, a reason, audited). */
export function resetResellerWebTotp(
  customerId: string,
  body: { reason: string; idempotencyKey: string },
): Promise<{ reset: boolean; ended: number }> {
  return post(
    webPanelPath(RESELLER_SELLING_ADMIN_ROUTES.totpReset, customerId),
    body,
    resellerTotpResetResponseSchema,
  );
}

function tierTargetPath(tierId: string): string {
  return RESELLER_SELLING_ADMIN_ROUTES.tierTarget.replace(':tierId', encodeURIComponent(tierId));
}

/** PR-5: a tier's next-tier target (`resellers.view`); null when none is set. */
export function fetchResellerTierTarget(
  tierId: string,
): Promise<{ target: ResellerTierTarget | null }> {
  return authedGet(tierTargetPath(tierId), resellerTierTargetResponseSchema);
}

/** PR-5: sets or clears it (`resellers.edit`). Display only: no tier changes because of it. */
export function saveResellerTierTarget(
  tierId: string,
  body: { target: ResellerTierTarget | null; idempotencyKey: string },
): Promise<{ target: ResellerTierTarget | null }> {
  return put(tierTargetPath(tierId), body, resellerTierTargetResponseSchema);
}

/** Ends every web-panel session of one reseller (`resellers.edit`, a reason is required, audited). */
export function forceLogoutResellerWebPanel(
  customerId: string,
  body: { reason: string; idempotencyKey: string },
): Promise<{ ended: number }> {
  return post(
    webPanelPath(RESELLER_WEB_ADMIN_ROUTES.forceLogout, customerId),
    body,
    resellerWebForceLogoutResponseSchema,
  );
}

import {
  ADMIN_SERVICE_BLOCKS_ROUTE,
  serviceBlocksResponseSchema,
  type ServiceBlockAdminCommand,
} from '@nexa/contracts';

export function fetchServiceBlocks(serviceId: string) {
  return authedGet(
    ADMIN_SERVICE_BLOCKS_ROUTE.replace(':id', encodeURIComponent(serviceId)),
    serviceBlocksResponseSchema,
  );
}

export function saveServiceBlock(serviceId: string, command: ServiceBlockAdminCommand) {
  return post(
    ADMIN_SERVICE_BLOCKS_ROUTE.replace(':id', encodeURIComponent(serviceId)),
    command,
    serviceBlocksResponseSchema,
  );
}

import {
  ADMIN_PANEL_BLOCKS_ROUTE,
  panelBlocksResponseSchema,
  type PanelBlockAdminCommand,
} from '@nexa/contracts';

export function fetchPanelBlocks(panelId: string) {
  return authedGet(
    ADMIN_PANEL_BLOCKS_ROUTE.replace(':id', encodeURIComponent(panelId)),
    panelBlocksResponseSchema,
  );
}

export function savePanelBlock(panelId: string, command: PanelBlockAdminCommand) {
  return post(
    ADMIN_PANEL_BLOCKS_ROUTE.replace(':id', encodeURIComponent(panelId)),
    command,
    panelBlocksResponseSchema,
  );
}

import {
  DIGITAL_ADMIN_ORDER_ROUTES,
  DIGITAL_ORDER_SUMMARY_HEADER,
  digitalAdminOrderDetailSchema,
  digitalAdminOrderPageSchema,
  type DigitalAdminOrderFilters,
} from '@nexa/contracts';

export function fetchDigitalAdminOrders(cursor: string | null, filters: DigitalAdminOrderFilters) {
  const params = new URLSearchParams();
  for (const [field, value] of Object.entries(filters)) {
    if (value !== undefined) params.set(field, value);
  }
  if (cursor !== null) params.set('cursor', cursor);
  const query = params.size === 0 ? '' : `?${params.toString()}`;
  return authedGet(DIGITAL_ADMIN_ORDER_ROUTES.list + query, digitalAdminOrderPageSchema, {
    headers: { [DIGITAL_ORDER_SUMMARY_HEADER]: '1' },
  });
}

export function closeUncertainDigitalPayment(input: CloseUncertainDigitalPaymentRequest) {
  return post(
    DIGITAL_PAYMENT_ROUTES.closeUncertain,
    input,
    closeUncertainDigitalPaymentResponseSchema,
  );
}

export function fetchDigitalAdminOrder(id: string) {
  const path = DIGITAL_ADMIN_ORDER_ROUTES.detail.replace(':id', encodeURIComponent(id));
  return authedGet(path, digitalAdminOrderDetailSchema);
}

import {
  DIGITAL_INVENTORY_PATH,
  digitalInventoryListResponseSchema,
  digitalInventoryPreviewResponseSchema,
  digitalInventoryReceiptSchema,
} from '@nexa/contracts';

export function fetchDigitalInventory() {
  return authedGet(DIGITAL_INVENTORY_PATH, digitalInventoryListResponseSchema);
}

export function previewDigitalInventory(
  input: {
    variantId: string;
    codes: readonly string[];
    expiresAt: string | null;
  },
  signal?: AbortSignal,
) {
  return post(
    `${DIGITAL_INVENTORY_PATH}/preview`,
    input,
    digitalInventoryPreviewResponseSchema,
    undefined,
    signal,
  );
}

export function confirmDigitalInventory(input: { previewId: string; typedCount: number }) {
  return post(`${DIGITAL_INVENTORY_PATH}/confirm`, input, digitalInventoryReceiptSchema);
}

import {
  DIGITAL_CATALOG_ROUTES,
  digitalCatalogEntitySchema,
  digitalCatalogPageSchema,
  type DigitalCatalogCommand,
  type DigitalCatalogResource,
} from '@nexa/contracts';

export function fetchDigitalCatalog(resource: DigitalCatalogResource, after: string | null) {
  const path = DIGITAL_CATALOG_ROUTES.list.replace(':resource', resource);
  const query = after === null ? '' : '?' + new URLSearchParams({ after }).toString();
  return authedGet(path + query, digitalCatalogPageSchema);
}

export function saveDigitalCatalog(command: DigitalCatalogCommand) {
  return post(DIGITAL_CATALOG_ROUTES.mutate, command, digitalCatalogEntitySchema);
}

import {
  LUCKY_WHEEL_ROUTES,
  luckyWheelAttentionPageSchema,
  luckyWheelAttentionResultSchema,
  luckyWheelConfigSchema,
  type PublishLuckyWheelRequest,
  type ResolveLuckyWheelAwardRequest,
  type RetryLuckyWheelAwardRequest,
  luckyWheelEconomicsSchema,
  luckyWheelTestResultSchema,
  type TestLuckyWheelRequest,
  type UpdateLuckyWheelRequest,
} from '@nexa/contracts';

export function fetchLuckyWheel() {
  return authedGet(LUCKY_WHEEL_ROUTES.config, luckyWheelConfigSchema);
}

export function saveLuckyWheel(command: UpdateLuckyWheelRequest) {
  return put(LUCKY_WHEEL_ROUTES.config, command, luckyWheelConfigSchema);
}

export function fetchLuckyWheelAttention(cursor?: string) {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  return authedGet(`${LUCKY_WHEEL_ROUTES.attention}${query}`, luckyWheelAttentionPageSchema);
}

export function fetchLuckyWheelEconomics() {
  return authedGet(LUCKY_WHEEL_ROUTES.economics, luckyWheelEconomicsSchema);
}

export function testLuckyWheel(command: TestLuckyWheelRequest) {
  return post(LUCKY_WHEEL_ROUTES.test, command, luckyWheelTestResultSchema);
}

export function retryLuckyWheelAward(command: RetryLuckyWheelAwardRequest) {
  return post(LUCKY_WHEEL_ROUTES.attentionRetry, command, luckyWheelAttentionResultSchema);
}

export function resolveLuckyWheelAward(command: ResolveLuckyWheelAwardRequest) {
  return post(LUCKY_WHEEL_ROUTES.attentionResolve, command, luckyWheelAttentionResultSchema);
}

export function publishLuckyWheel(command: PublishLuckyWheelRequest) {
  return post(LUCKY_WHEEL_ROUTES.publish, command, luckyWheelConfigSchema);
}

import {
  historicalCostPreviewSchema,
  historicalCostHistorySchema,
  type HistoricalCostInput,
  type HistoricalCostApply,
  COST_ROUTES,
  costRulesPageSchema,
  orderCostSchema,
  recordedCostSchema,
  type RecordCostObservationRequest,
  type RecordCostRuleRequest,
} from '@nexa/contracts';

/** W09, W10, W11: the growth tab of the reports page. */
export function fetchGrowthReport(
  s: ReportRangeSelection,
  signal?: AbortSignal,
): Promise<GrowthReport> {
  return reportGet(GROWTH_ROUTES.report, growthReportSchema, reportParams(s), signal);
}
export function fetchGrowthSettings(): Promise<GrowthSettings> {
  return authedGet(GROWTH_ROUTES.settings, growthSettingsSchema);
}
export function saveGrowthSettings(input: SaveGrowthSettingsRequest): Promise<GrowthSettings> {
  return post(GROWTH_ROUTES.settings, input, growthSettingsSchema);
}
export function fetchCampaignLinks(): Promise<CampaignLinkList> {
  return authedGet(GROWTH_ROUTES.links, campaignLinkListSchema);
}
export function createCampaignLink(input: {
  botInstanceId: string;
  name: string;
  idempotencyKey: string;
}): Promise<CampaignLink> {
  return post(GROWTH_ROUTES.links, input, campaignLinkSchema);
}
export function setCampaignLink(
  id: string,
  input: { active: boolean; idempotencyKey: string },
): Promise<CampaignLink> {
  return post(GROWTH_ROUTES.link.replace(':linkId', id), input, campaignLinkSchema);
}

export function fetchCostRules(cursor?: string, signal?: AbortSignal) {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  return authedGet(`${COST_ROUTES.rules}${query}`, costRulesPageSchema, { signal });
}

export function fetchHistoricalCostHistory(signal?: AbortSignal) {
  return authedGet(COST_ROUTES.estimateHistory, historicalCostHistorySchema, { signal });
}

export function previewHistoricalCosts(input: HistoricalCostInput) {
  return post(COST_ROUTES.previewEstimates, input, historicalCostPreviewSchema);
}
export function applyHistoricalCosts(input: HistoricalCostApply) {
  return post(COST_ROUTES.applyEstimates, input, recordedCostSchema);
}

export function recordCostRule(command: RecordCostRuleRequest) {
  return post(COST_ROUTES.rules, command, recordedCostSchema);
}

export function fetchOrderCost(orderId: string) {
  return authedGet(COST_ROUTES.order.replace(':orderId', orderId), orderCostSchema);
}

export function recordCostObservation(orderId: string, command: RecordCostObservationRequest) {
  return post(COST_ROUTES.observations.replace(':orderId', orderId), command, recordedCostSchema);
}

import {
  DIGITAL_SUBSCRIPTION_ROUTES,
  digitalSubscriptionDetailSchema,
  digitalSubscriptionListSchema,
  type DigitalSubscriptionListQuery,
} from '@nexa/contracts';

export function fetchDigitalSubscriptions(
  query: Partial<DigitalSubscriptionListQuery>,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return authedGet(
    `${DIGITAL_SUBSCRIPTION_ROUTES.list}?${params.toString()}`,
    digitalSubscriptionListSchema,
    { signal },
  );
}

export function digitalSubscriptionExportUrl(query: Partial<DigitalSubscriptionListQuery>) {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return `${API_PREFIX}${DIGITAL_SUBSCRIPTION_ROUTES.export}?${params.toString()}`;
}

export function fetchDigitalSubscription(orderId: string) {
  return authedGet(
    DIGITAL_SUBSCRIPTION_ROUTES.detail.replace(':orderId', encodeURIComponent(orderId)),
    digitalSubscriptionDetailSchema,
  );
}

export function activateDigitalSubscription(input: {
  orderId: string;
  startsAt: string;
  idempotencyKey: string;
}) {
  return post(DIGITAL_SUBSCRIPTION_ROUTES.activate, input, digitalSubscriptionDetailSchema);
}

export function correctDigitalSubscriptionEnd(input: {
  orderId: string;
  expectedEndsAt: string;
  endsAt: string;
  reason: string;
  idempotencyKey: string;
}) {
  return post(DIGITAL_SUBSCRIPTION_ROUTES.correct, input, digitalSubscriptionDetailSchema);
}

export function setDigitalSubscriptionReminders(input: {
  orderId: string;
  enabled: boolean;
  idempotencyKey: string;
}) {
  return post(DIGITAL_SUBSCRIPTION_ROUTES.reminders, input, digitalSubscriptionDetailSchema);
}

import {
  PROFIT_ROUTES,
  expensePageSchema,
  expenseRecordedSchema,
  profitMissingPageSchema,
  profitReportSchema,
  type ExpenseCategory,
  type ExpenseScope,
  type ProfitSection,
} from '@nexa/contracts';

export function fetchProfit(
  selection: ReportRangeSelection,
  query: {
    section: ProfitSection;
    granularity: FinancialGranularity | undefined;
    currency: CurrencyCode | undefined;
  },
  signal?: AbortSignal,
) {
  return reportGet(
    PROFIT_ROUTES.report,
    profitReportSchema,
    reportParams(selection, query),
    signal,
  );
}

export function fetchOrdersWithoutCost(
  selection: ReportRangeSelection,
  query: { section: ProfitSection; currency: CurrencyCode; cursor: string | undefined },
  signal?: AbortSignal,
) {
  return reportGet(
    PROFIT_ROUTES.missing,
    profitMissingPageSchema,
    reportParams(selection, query),
    signal,
  );
}

export function fetchExpenses(
  selection: ReportRangeSelection,
  query: {
    category: ExpenseCategory | undefined;
    search: string | undefined;
    cursor: string | undefined;
  },
  signal?: AbortSignal,
) {
  return reportGet(
    PROFIT_ROUTES.expenses,
    expensePageSchema,
    reportParams(selection, query),
    signal,
  );
}

export function recordExpense(input: {
  title: string;
  category: ExpenseCategory;
  scope: ExpenseScope;
  amountMinor: string;
  currency: CurrencyCode;
  day: string;
  idempotencyKey: string;
}) {
  return post(PROFIT_ROUTES.recordExpense, input, expenseRecordedSchema);
}

export function voidExpense(input: { id: string; reason: string; idempotencyKey: string }) {
  return post(PROFIT_ROUTES.voidExpense, input, expenseRecordedSchema);
}

import {
  WELCOME_MESSAGE_ROUTES,
  welcomeMessageStateSchema,
  welcomeMessageTestedSchema,
} from '@nexa/contracts';

export function fetchWelcomeMessage() {
  return authedGet(WELCOME_MESSAGE_ROUTES.state, welcomeMessageStateSchema);
}

export function testWelcomeMessage(input: { key: string; idempotencyKey: string }) {
  return post(WELCOME_MESSAGE_ROUTES.test, input, welcomeMessageTestedSchema);
}

import {
  CUSTOMER_PURCHASE_ROUTES,
  customerPurchasesPageSchema,
  customerPurchasesReportSchema,
  type CustomerPurchaseFilter,
  type CustomerPurchasesQuery,
} from '@nexa/contracts';

export function fetchCustomerPurchases(
  customerId: string,
  query: CustomerPurchasesQuery,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ section: query.section });
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  return authedGet(
    `${CUSTOMER_PURCHASE_ROUTES.customer(customerId)}?${params.toString()}`,
    customerPurchasesPageSchema,
    { signal },
  );
}

export function fetchCustomerPurchasesReport(
  selection: ReportRangeSelection,
  query: {
    granularity: FinancialGranularity | undefined;
    currency: CurrencyCode | undefined;
  },
  signal?: AbortSignal,
) {
  return reportGet(
    CUSTOMER_PURCHASE_ROUTES.report,
    customerPurchasesReportSchema,
    reportParams(selection, query),
    signal,
  );
}

import {
  SUPPLIER_REHEARSAL_ROUTE,
  supplierRehearsalPageSchema,
  type SupplierRehearsalCommand,
  DIGITAL_SUPPLIER_ROUTES,
  supplierReportSchema,
  type SupplierReportQuery,
  type SupplierCostReview,
  digitalSupplierCatalogSchema,
  type DigitalSupplierSimulation,
  digitalSupplierOptionsSchema,
  digitalSupplierPurchasePageSchema,
  type DigitalSupplierCommand,
} from '@nexa/contracts';

export const fetchSupplierRehearsals = (cursor?: string) =>
  authedGet(
    SUPPLIER_REHEARSAL_ROUTE + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    supplierRehearsalPageSchema,
  );
export const saveSupplierRehearsal = (command: SupplierRehearsalCommand) =>
  post(SUPPLIER_REHEARSAL_ROUTE, command, expenseRecordedSchema);
export const fetchDigitalSuppliers = () =>
  authedGet(DIGITAL_SUPPLIER_ROUTES.catalog, digitalSupplierCatalogSchema);
export const saveDigitalSupplier = (command: DigitalSupplierCommand) =>
  post(DIGITAL_SUPPLIER_ROUTES.catalog, command, expenseRecordedSchema);
export const fetchDeliverySupplierOptions = (stepId: string) =>
  authedGet(
    DIGITAL_SUPPLIER_ROUTES.options.replace(':stepId', encodeURIComponent(stepId)),
    digitalSupplierOptionsSchema,
  );
export function fetchSupplierPurchases(status: string | null, cursor: string | null) {
  const query = new URLSearchParams({
    ...(status === null ? {} : { status }),
    ...(cursor === null ? {} : { cursor }),
  });
  return authedGet(
    `${DIGITAL_SUPPLIER_ROUTES.purchases}?${query.toString()}`,
    digitalSupplierPurchasePageSchema,
  );
}
export function reviewSupplierCost(intentId: string, input: SupplierCostReview) {
  return post(
    DIGITAL_SUPPLIER_ROUTES.review.replace(':intentId', encodeURIComponent(intentId)),
    input,
    expenseRecordedSchema,
  );
}

export function reconcileSupplierPurchase(
  intentId: string,
  input: { actualTotalMinor: string; reference: string; idempotencyKey: string },
) {
  return post(
    DIGITAL_SUPPLIER_ROUTES.reconcile.replace(':intentId', encodeURIComponent(intentId)),
    input,
    expenseRecordedSchema,
  );
}

export function simulateSupplierPurchase(intentId: string, input: DigitalSupplierSimulation) {
  return post(
    DIGITAL_SUPPLIER_ROUTES.simulate.replace(':intentId', encodeURIComponent(intentId)),
    input,
    expenseRecordedSchema,
  );
}

export function fetchSupplierReport(input: SupplierReportQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value) params.set(key, value);
  return authedGet(`${DIGITAL_SUPPLIER_ROUTES.report}?${params.toString()}`, supplierReportSchema);
}
