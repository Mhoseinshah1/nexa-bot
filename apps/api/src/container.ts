import { randomInt } from 'node:crypto';
import { LuckyWheelAttentionService } from './modules/commerce/lucky-wheel/application/lucky-wheel-attention.service.js';
import { LuckyWheelAdminService } from './modules/commerce/lucky-wheel/application/lucky-wheel-admin.service.js';
import { AddonRateService } from './modules/commerce/catalog/application/addon-rate.service.js';
import { DrizzleAddonRateRepository } from './modules/commerce/catalog/infrastructure/drizzle-addon-rate.repository.js';
import { CustomAddonFlowService } from './modules/commerce/commercial/application/custom-addon-flow.service.js';
import { CustomAddonPolicy } from './modules/commerce/commercial/application/custom-addon-policy.js';
import { CostCaptureService } from './modules/commerce/costs/application/cost-capture.service.js';
import { GrowthRecorder } from './modules/commerce/growth/application/growth-recorder.js';
import { GrowthService } from './modules/commerce/growth/application/growth.service.js';
import {
  GROWTH_PURGE_INTERVAL_MS,
  PurchaseRecoveryService,
  RECOVERY_SWEEP_INTERVAL_MS,
} from './modules/commerce/growth/application/purchase-recovery.service.js';
import { DrizzleGrowthRepository } from './modules/commerce/growth/infrastructure/drizzle-growth.repository.js';
import { WelcomeMessageService } from './modules/commerce/messaging/application/welcome-message.service.js';
import { ExpenseService } from './modules/commerce/reporting/application/expense.service.js';
import { DrizzleExpenseRepository } from './modules/commerce/reporting/infrastructure/drizzle-expense.repository.js';
import { CustomerPurchasesService } from './modules/commerce/reporting/application/customer-purchases.service.js';
import { DrizzleCustomerPurchasesReader } from './modules/commerce/reporting/infrastructure/drizzle-customer-purchases.reader.js';
import { DrizzleProfitReader } from './modules/commerce/reporting/infrastructure/drizzle-profit.reader.js';
import { CostService } from './modules/commerce/costs/application/cost.service.js';
import { DrizzleCostRepository } from './modules/commerce/costs/infrastructure/drizzle-cost.repository.js';
import { LuckyWheelEconomicsService } from './modules/commerce/lucky-wheel/application/lucky-wheel-economics.service.js';
import { LuckyWheelTestService } from './modules/commerce/lucky-wheel/application/lucky-wheel-test.service.js';
import { LuckyWheelCurrencyGuard } from './modules/commerce/lucky-wheel/application/lucky-wheel-currency.guard.js';
import { LuckyWheelService } from './modules/commerce/lucky-wheel/application/lucky-wheel.service.js';
import { LuckyWheelFulfillment } from './modules/commerce/lucky-wheel/application/lucky-wheel-fulfillment.js';
import type { WheelCopy } from './modules/commerce/lucky-wheel/application/ports.js';
import { DrizzleLuckyWheelStore } from './modules/commerce/lucky-wheel/infrastructure/drizzle-lucky-wheel.store.js';
import {
  SupportSessionOutcomeLoop,
  SUPPORT_OUTCOMES_INTERVAL_MS,
} from './modules/control/support-ai/application/support-session-outcome-loop.js';
import { refreshSupportSessionOutcomes } from './modules/control/support-ai/infrastructure/drizzle-support-session-outcomes.js';
import { SupportHandoffRateAlert } from './modules/control/support-ai/application/handoff-rate-alert.js';
import { SupportAutoResumePolicy } from './modules/control/support-ai/infrastructure/support-auto-resume.policy.js';
import { DrizzleSupportAiTicketRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-ticket.repository.js';
import { SupportTicketAiTrigger } from './modules/control/support-ai/application/support-ticket-ai.trigger.js';
import { SupportTicketAiService } from './modules/control/support-ai/application/support-ticket-ai.service.js';
import { SupportTroubleshootingOperatorViewService } from './modules/control/support-ai/application/support-troubleshooting-operator-view.js';
import { SupportTroubleshootingObserver } from './modules/control/support-ai/application/support-troubleshooting-observer.js';
import { CustomerDirectMessageService } from './modules/commerce/direct-messages/application/customer-direct-message.service.js';
import { LegacyMaterializeService } from './modules/platform/legacy-materialize/application/materialize.service.js';
import { CustomerSourceStep } from './modules/platform/legacy-materialize/application/customers-source.step.js';
import { DrizzleCustomerSourceMarker } from './modules/platform/legacy-materialize/infrastructure/drizzle-customer-source-marker.js';
import {
  LegacyBotLinkPort,
  LegacyMaterializePort,
} from './modules/platform/legacy-materialize/infrastructure/materialize-ports.js';
import { DrizzleDirectMessageRepository } from './modules/commerce/direct-messages/infrastructure/drizzle-direct-message.repository.js';
import { fileURLToPath } from 'node:url';
import {
  BROADCAST_RETRY_FLOOR_MS,
  DIGITAL_REFUND_REVIEW_REQUIRED_CODE,
  DIGITAL_REFUND_REVIEW_RESOLVED_CODE,
  refundIdSchema,
  SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
  type ConnectionFileCaptionMode,
  type ConnectionFileCaptionPlacement,
  ADMIN_MENU_BUTTON,
  ADMIN_MENU_COMMAND,
  OWNER_ROLE_KEY,
  BACKUP_LEASE_STALE_AFTER_MS,
  BACKUP_ARCHIVE_KEEP_COUNT_DEFAULT,
  BACKUP_ARCHIVE_KEEP_DAYS_DEFAULT,
  BACKUP_ARCHIVE_RETENTION_SETTING_KEYS,
  BACKUP_PART_SIZE_MIB_DEFAULT,
  BACKUP_PART_SIZE_SETTING_KEY,
  DATA_COMPACTION_BATCH_SIZE,
  DATA_RETENTION_SETTING_KEYS,
  IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_DEFAULT,
  OUTBOX_PUBLISHED_RETENTION_DAYS_DEFAULT,
  BACKUP_CPU_LIMIT_DEFAULT,
  BACKUP_CPU_LIMIT_SETTING_KEY,
  BACKUP_LOCAL_COPIES_DEFAULT,
  BACKUP_LOCAL_COPIES_SETTING_KEY,
  BACKUP_ARCHIVE_KEEP_ON_HOST_DEFAULT,
  BACKUP_ARCHIVE_KEEP_ON_HOST_SETTING_KEY,
  CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
  type CustomEmojiLibraryEntry,
  BACKUP_SCHEDULE_SETTING_KEYS,
  LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS,
  LEGACY_IMPORT_ADOPTION_CONCURRENCY_SETTING_KEY,
  REMINDER_RATE_SETTING_KEYS,
  CUSTOM_GATEWAY_MAX_RESPONSE_BYTES,
  CUSTOM_GATEWAY_TIMEOUT_MS,
  LATE_CREDIT_WINDOW_SETTING_KEY,
  PAYMENT_GATEWAY_DESCRIPTORS,
  CAMPAIGN_SCHEDULE_INTERVAL_MS,
  CHANNEL_MEMBERSHIP_TIMEOUT_MS,
  COUNTER_CAP,
  MAIN_MENU_BUTTONS,
  RESELLER_PANEL_MENU_LABEL,
  RESELLER_REQUEST_MENU_COMMAND,
  REPLACED_MAIN_MENU_LABELS,
  mainMenuButton,
  MAX_REQUESTS_PER_PROBE,
  OPERATION_LEASE_SECONDS_MIN,
  TICKET_REPLY_FILE_RETENTION_DAYS,
  NOTIFICATION_RULES,
  DIRECT_MESSAGE_FILE_RETENTION_DAYS,
  INCIDENT_SCHEDULER_INTERVAL_MS,
  RICKPANEL_SUPPORT_INTERVAL_MS,
  asId,
  canAdjustDeviceLimit,
  canChangeLocation,
  // Round N: the mass credit's notification renders the amount the ledger holds.
  money,
  faqNumberMarker,
  isSystemContext,
  systemJobActor,
  CUSTOMER_NOTIFICATION_AUTOMATED,
  CUSTOMER_NOTIFICATION_KINDS,
  CUSTOMER_NOTICES_PAUSE_SETTING_KEY,
  TONPAYS_PACING_BURST_SETTING_KEY,
  TONPAYS_PACING_SETTING_KEYS,
  type PanelBalancingStrategy,
} from '@nexa/contracts';
import type {
  AdminId,
  OrderId,
  OrderPurpose,
  TemplateKey,
  ProductDisplay,
  AuditWriter,
  TelegramChannel,
  Clock,
  CurrencyCode,
  IdGenerator,
  IdempotencyStore,
  Logger,
  OperationalEventRecorder,
  PasswordHasher,
  SecretCipher,
  TenantId,
} from '@nexa/contracts';
import {
  CATALOGUE_FA,
  OPS_LOG_BUTTON_LABELS_FA,
  createTranslator,
  DEFAULT_TEMPLATE_PRESENTATION,
  formatDateTime,
  formatRelativePast,
  LEDGER_REASON_LABELS_FA,
  rejectReasonFa,
  tonPaysV2RejectReasonFa,
  restrictionCategoryFa,
  restrictionCooldownFa,
  restrictionCopyFa,
  SUPPORT_HANDOFF_REASON_LABELS_FA,
  formatMoney,
  formatBytes,
  formatDurationDays,
} from '@nexa/i18n';
import type {
  OperationType,
  BotInstanceId,
  PaymentGatewayProvider,
  ProductId,
  TenantContext,
  TenantKind,
  Translator,
  // Round N: the audience's balance range is written in the selling currency.
  SalesCurrencyCode,
} from '@nexa/contracts';

import { InstallationTenantGuard } from './infrastructure/lifecycle/installation-tenant-guard.js';
import { TenantFanOut } from './infrastructure/lifecycle/tenant-pass.js';
import { acceptsV1, type AppConfig } from './infrastructure/config/config.schema.js';
import { readFileSync } from 'node:fs';
import { rename, stat } from 'node:fs/promises';
import { panelUrlPolicy } from './infrastructure/net/installation-policy.js';
import {
  OutboundAllowList,
  settingAllowListSource,
} from './infrastructure/net/outbound-allow-list.js';
import { SafeHttpClient } from './infrastructure/net/safe-http.js';
import { checkUrl } from './infrastructure/net/url-policy.js';
import { matchesTrustedEntry } from './infrastructure/trusted-proxy.js';
import {
  DrizzlePanelMonitorRepository,
  DrizzlePanelRepository,
} from './modules/platform/panels/infrastructure/drizzle-panel.repository.js';
import { DrizzlePanelCapacityRepository } from './modules/platform/panels/infrastructure/drizzle-panel-capacity.repository.js';
import { PanelSalesGate } from './modules/platform/panels/application/panel-sales-gate.js';
import {
  effectiveProbeCooldownMs,
  schedulerFreshPanelUpperBound,
  tenantBudgetFreshPanelUpperBound,
} from './modules/platform/panels/domain/monitor-cadence.js';
import type { MonitorCadence } from './modules/platform/panels/domain/monitor-cadence.js';
import { DrizzlePanelCredentialStore } from './modules/platform/panels/infrastructure/drizzle-panel-credentials.js';
import { PanelDeletionService } from './modules/platform/panels/application/panel-deletion.service.js';
import { DrizzlePanelDeletionRepository } from './modules/platform/panels/infrastructure/drizzle-panel-deletion.repository.js';
import { PanelService } from './modules/platform/panels/application/panel.service.js';
import { PanelPlacementService } from './modules/platform/panels/application/panel-placement.js';
import { DrizzleOrderPlacementRepository } from './modules/platform/panels/infrastructure/drizzle-order-placement.repository.js';
import { PanelHealthDashboardService } from './modules/platform/panels/application/panel-health-dashboard.js';
import { DrizzlePanelFleetStatsReader } from './modules/platform/panels/infrastructure/drizzle-panel-fleet-stats.js';
import { PanelMonitorService } from './modules/platform/panels/application/panel-monitor.service.js';
import type { ProbeCoreDeps } from './modules/platform/panels/application/probe-core.js';
import {
  IMPLEMENTED_PROVIDER_TYPES,
  SERVICE_PROVIDER_TYPES,
  providerAdapter,
  providerServiceAdapter,
} from './modules/platform/providers/infrastructure/adapter-registry.js';
import { RickpanelUsageLoop } from './modules/commerce/provisioning/application/rickpanel-usage-loop.js';
import { DrizzleRickpanelUsageRepository } from './modules/commerce/provisioning/infrastructure/drizzle-rickpanel-usage.repository.js';
import {
  ProviderBearerSessions,
  type ProviderSessionObservation,
} from './modules/platform/providers/infrastructure/provider-bearer-sessions.js';
import {
  RedisProviderDiagnostics,
  type ProviderDiagnosticCounter,
} from './modules/platform/providers/infrastructure/redis-provider-diagnostics.js';
import { panelAuthenticationScope } from './modules/platform/panels/application/probe-core.js';
// WP-A8: advanced provider settings.
import { PanelAdvancedService } from './modules/platform/panels/application/panel-advanced.service.js';
import { PanelPolicyReader } from './modules/platform/panels/application/panel-policy.js';
import {
  PanelFilesOnlyReader,
  PanelQrOptionsReader,
} from './modules/platform/panels/application/panel-files-only.js';
import { DrizzlePanelPolicyRepository } from './modules/platform/panels/infrastructure/drizzle-panel-policy.repository.js';
import { PROVIDER_RULES } from './modules/platform/providers/infrastructure/provider-rules.js';
import { SystemClock } from './infrastructure/clock.js';
import { Uuidv7IdGenerator } from './infrastructure/ids.js';
import { AesGcmSecretCipher } from './infrastructure/crypto/secret-cipher.js';
import { SecretReentryService } from './modules/platform/recovery/application/secret-reentry.service.js';
import { DrizzleSecretReentryReader } from './modules/platform/recovery/infrastructure/drizzle-secret-reentry.reader.js';
import { hostname } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { resolveKeyring } from './infrastructure/crypto/resolve-keyring.js';
import { InstallationKeyring } from './infrastructure/crypto/installation-keyring.js';
import { FAST_KDF, PRODUCTION_KDF } from './infrastructure/crypto/kek.js';
import { RecoveryUploadSweeper } from './modules/platform/recovery/application/upload-sweeper.js';
import { DrizzleInstallationKeyRepository } from './modules/platform/recovery/infrastructure/drizzle-installation-key.repository.js';
import {
  InstallationKeyLoader,
  KeyringRecoveryKeyCoverage,
  PgCandidateKeyStore,
} from './modules/platform/recovery/infrastructure/installation-key-adapters.js';
import { blocksReadiness } from './modules/platform/system/application/readiness.service.js';
import {
  createLogger,
  newCorrelationId,
  stderrLogDestination,
} from './infrastructure/logging/logger.js';
import {
  POOL_CONNECTION_TIMEOUT_MS,
  createDatabase,
  type DatabaseHandle,
} from './infrastructure/persistence/database.js';
import {
  databaseProfileFor,
  isImportRole,
  LEASE_POOL_MAX,
  leaseDatabaseProfile,
} from './infrastructure/persistence/database-profile.js';
import { createRedis, type RedisHandle } from './infrastructure/redis/redis.js';
import { TelegramRestrictionDrafts } from './infrastructure/redis/telegram-restriction-drafts.js';
import { RedisInteractionCounter } from './infrastructure/redis/redis-interaction-counter.js';
import { AntiSpamService } from './modules/commerce/customers/application/anti-spam.service.js';
import { ChannelMembershipService } from './modules/commerce/customers/application/channel-membership.service.js';
import { checkTelegramChannelReadiness } from './infrastructure/telegram/channel-readiness.js';
import { TelegramChatMemberReader } from './modules/commerce/customers/infrastructure/telegram-chat-member.reader.js';
import {
  DrizzleUnitOfWork,
  type TransactionScope,
} from './infrastructure/persistence/unit-of-work.js';

import {
  DrizzleBotInstanceRepository,
  DrizzleTenantRepository,
} from './modules/platform/tenancy/infrastructure/drizzle-tenant.repository.js';
import { OutboxWriter } from './modules/platform/eventing/infrastructure/outbox-writer.js';
import { OutboxRelay } from './modules/platform/eventing/infrastructure/outbox-relay.js';
import { ReadinessService } from './modules/platform/system/application/readiness.service.js';
import { DrizzleReadinessProbes } from './modules/platform/system/infrastructure/readiness-probes.js';
import {
  INVENTORY_MAX_PAGE_SIZE,
  walkRickpanelUsage,
} from './modules/platform/providers/infrastructure/rickpanel-inventory.js';
import { abortableSleep } from './modules/platform/legacy-importer/infrastructure/rickpanel-read-session.js';
import { DrizzleAuditWriter } from './modules/platform/audit/infrastructure/drizzle-audit-writer.js';
import { DrizzleBootstrapRecordReader } from './modules/platform/identity/infrastructure/drizzle-bootstrap-record.reader.js';
import { DrizzleOperationalEventRecorder } from './modules/platform/opslog/infrastructure/drizzle-operational-events.js';
import {
  DrizzleIdempotencyStore,
  hashRequest,
} from './modules/platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { PermissionGuard } from './modules/platform/access/application/permission-guard.js';
import { PublicLabelService } from './modules/commerce/public-codes/application/public-labels.js';
import { DrizzlePublicLabelReader } from './modules/commerce/public-codes/infrastructure/drizzle-public-label.reader.js';
import { AdminPermissionResolver } from './modules/platform/access/infrastructure/admin-permission-resolver.js';
import { ScryptPasswordHasher, scryptParamsFor } from './infrastructure/crypto/password-hasher.js';
import { operationIdFor, sha256Hex } from './infrastructure/crypto/operation-id.js';
import { DrizzleAdminRepository } from './modules/platform/identity/infrastructure/drizzle-admin.repository.js';
import { DrizzleRoleRepository } from './modules/platform/identity/infrastructure/drizzle-role.repository.js';
import { DrizzleSessionRepository } from './modules/platform/identity/infrastructure/drizzle-session.repository.js';
import { DrizzleLoginThrottleRepository } from './modules/platform/identity/infrastructure/drizzle-login-throttle.repository.js';
import { AuthenticationService } from './modules/platform/identity/application/authentication.service.js';
import { CredentialThrottle } from './modules/platform/identity/application/credential-throttle.js';
import { AdminManagementService } from './modules/platform/identity/application/admin-management.service.js';
import { TelegramAdminService } from './modules/platform/identity/application/telegram-admin.service.js';
import { BootstrapOwnerService } from './modules/platform/identity/application/bootstrap-owner.service.js';
import { BotBootstrapService } from './modules/platform/tenancy/application/bot-bootstrap.service.js';
import { TelegramBotBootstrapGateway } from './modules/platform/tenancy/infrastructure/telegram-bot-bootstrap.gateway.js';
import { DrizzleBotManagementRepository } from './modules/platform/tenancy/infrastructure/drizzle-bot-management.repository.js';
import { BotManagementService } from './modules/platform/tenancy/application/bot-management.service.js';
import { BotCommandSyncService } from './modules/platform/tenancy/application/bot-command-sync.service.js';
import { BotCommandSyncConsumer } from './modules/platform/tenancy/application/bot-command-sync.consumer.js';
import { BotCommandSyncLoop } from './modules/platform/tenancy/application/bot-command-sync-loop.js';
import { BotMenuService } from './modules/platform/tenancy/application/bot-menu.service.js';
import { BotMenuBuilderService } from './modules/control/bot-menu-builder/application/bot-menu-builder.service.js';
import { CustomMenuButtonRuntime } from './modules/control/bot-menu-builder/application/custom-menu-button-runtime.js';
import { CustomMenuButtonService } from './modules/control/bot-menu-builder/application/custom-menu-button.service.js';
import { MainMenuSettingGuard } from './modules/control/bot-menu-builder/application/main-menu-setting-guard.js';
import { PublishedMainMenuSource } from './modules/control/bot-menu-builder/application/main-menu-source.js';
import { DrizzleCustomMenuButtonRepository } from './modules/control/bot-menu-builder/infrastructure/drizzle-custom-menu-button.repository.js';
import { DrizzleMainMenuBuilderRepository } from './modules/control/bot-menu-builder/infrastructure/drizzle-main-menu-builder.repository.js';
import {
  CommandMenu,
  miniAppUrl,
  type MiniAppButtonSource,
} from './modules/platform/tenancy/application/command-menu.js';
import { DrizzleBotCommandSyncRepository } from './modules/platform/tenancy/infrastructure/drizzle-bot-command-sync.repository.js';
import { RetentionSweeper } from './modules/platform/identity/application/retention-sweeper.js';
import { AccountSecurityService } from './modules/platform/identity/application/account-security.service.js';
import {
  DrizzleLoginChallengeRepository,
  DrizzleSecondFactorRepository,
  DrizzleSecurityEventReader,
} from './modules/platform/identity/infrastructure/drizzle-second-factor.repository.js';
import { RecordPingService } from './modules/platform/system/application/record-ping.service.js';
import { PingLogConsumer } from './modules/platform/opslog/application/ping-log.consumer.js';
import {
  ReportingSecretCipher,
  UnreadableSecretReporter,
} from './modules/platform/opslog/application/unreadable-secret-reporter.js';
import {
  DrizzleOperationalConditionReader,
  DrizzleOperationalEventReader,
} from './modules/platform/opslog/infrastructure/drizzle-operational-event.reader.js';
import { MonitorProfileService } from './modules/platform/panels/application/monitor-profile.service.js';
import { DiagnosticsService } from './modules/platform/system/application/diagnostics.service.js';
import { DrizzleDiagnosticsReader } from './modules/platform/system/infrastructure/drizzle-diagnostics.reader.js';
import { BackupService, realSleep } from './modules/platform/backup/application/backup.service.js';
import { BackupRedelivery } from './modules/platform/backup/application/backup-redelivery.js';
import { BackupScheduler } from './modules/platform/backup/application/backup-scheduler.js';
import {
  BackupHousekeeping,
  requiredFreeBytes,
} from './modules/platform/backup/application/backup-housekeeping.js';
import { DrizzleBackupRunRepository } from './modules/platform/backup/infrastructure/drizzle-backup-run.repository.js';
import { BackupOrphanSweep } from './modules/platform/backup/application/backup-orphan-sweep.js';
import { FilesystemBackupRunDirectories } from './modules/platform/backup/infrastructure/run-directories.js';
import { DrizzleRecoveryRequestRepository } from './modules/platform/recovery/infrastructure/drizzle-recovery-request.repository.js';
import { FilesystemRecoveryWorkspaces } from './modules/platform/recovery/infrastructure/recovery-workspace.js';
import { FileCutoverJournal } from './modules/platform/recovery/infrastructure/cutover-journal.js';
import { RecoveryService } from './modules/platform/recovery/application/recovery.service.js';
import { BackupAdminService } from './modules/platform/recovery/application/backup-admin.service.js';
import { RecoveryExecutor } from './modules/platform/recovery/application/recovery-executor.js';
import { LegacyMigrationService } from './modules/platform/legacy-migration/application/legacy-migration.service.js';
import { LegacyMigrationExecutor } from './modules/platform/legacy-migration/application/legacy-migration-executor.js';
import { DrizzleLegacyNxpkgImportRepository } from './modules/platform/legacy-migration/infrastructure/drizzle-legacy-nxpkg-import.repository.js';
import { isTransientDatabaseFailure } from './modules/platform/legacy-migration/infrastructure/transient-database-failure.js';
import { FilesystemMigrationWorkspaces } from './modules/platform/legacy-migration/infrastructure/filesystem-migration-workspaces.js';
import { PipelineBackupPort } from './modules/platform/legacy-migration/infrastructure/migration-adapters.js';
import { NxpkgMigrationAdapters } from './modules/platform/legacy-migration/infrastructure/nxpkg-migration-adapters.js';
import {
  classifyTarget,
  TARGET_ACK_ENV,
  targetAcknowledgement,
  type TargetIdentity,
} from './modules/platform/legacy-importer/application/production-guard.js';
import { expectedMigrations } from './infrastructure/persistence/migration-state.js';
import {
  takeRestoreExclusionLock,
  withRestoreExclusion,
} from './infrastructure/persistence/restore-exclusion.js';
import {
  legacyMigrationQuiesceId,
  runAsLegacyMigration,
  type InstallationWriteGate,
} from './infrastructure/persistence/write-gate.js';
import { DualFormatBackupArchiver } from './modules/platform/backup/infrastructure/archiver.js';
import { readMemAvailableMb } from './modules/platform/backup/infrastructure/seven-zip-levels.js';
import { readAllowedCores } from './modules/platform/backup/infrastructure/cgroup-limits.js';
import {
  backupArchivePasswordSource,
  DrizzleBackupPasswordStore,
} from './modules/platform/backup/infrastructure/drizzle-backup-password.store.js';
import {
  planArchiveParts,
  resolvePartBytes,
} from './modules/platform/backup/infrastructure/archive-parts.js';
import { purgePublishedOutboxBefore } from './modules/platform/eventing/infrastructure/outbox-retention.js';
import { MINIAPP_NOTIFICATION_TEXT_RETENTION_DAYS } from '@nexa/contracts';
import { clearExpiredNotificationText } from './modules/commerce/messaging/infrastructure/customer-notification-text-retention.js';
import { purgeExpiredIdempotencyBefore } from './modules/platform/idempotency/infrastructure/idempotency-retention.js';
import { DataCompactionService } from './modules/platform/data-compaction/application/data-compaction.service.js';
import {
  DATA_COMPACTION_INITIAL_DELAY_MS,
  DATA_COMPACTION_INTERVAL_MS,
  DataCompactionLoop,
} from './modules/platform/data-compaction/application/data-compaction-loop.js';
import { DrizzleDataCompactionRepository } from './modules/platform/data-compaction/infrastructure/drizzle-data-compaction.repository.js';
import { BackupPasswordService } from './modules/platform/backup/application/backup-password.service.js';
import { LegacyCompactionService } from './modules/platform/legacy-compaction/application/legacy-compaction.service.js';
import { LegacyCompactionExecutor } from './modules/platform/legacy-compaction/application/legacy-compaction.executor.js';
import { readNexaCutoverState } from './modules/platform/legacy-cutover/infrastructure/pg-cutover-reconciliation.reader.js';
import { LegacyCleanupScheduler } from './modules/platform/legacy-compaction/application/legacy-cleanup.scheduler.js';
import {
  DrizzleLegacyCompactionRepository,
  ownerMaintenanceConnector,
} from './modules/platform/legacy-compaction/infrastructure/drizzle-legacy-compaction.repository.js';
import { PostgresDatabaseTools } from './modules/platform/backup/infrastructure/pg-tools.js';
import { TelegramBackupDelivery } from './modules/platform/backup/infrastructure/telegram-backup-delivery.js';
import { S3OffsiteUploader } from './modules/platform/backup/infrastructure/s3-offsite-uploader.js';
import { OwnerSecurityAlerts } from './modules/platform/owner-alerts/application/owner-security-alerts.js';
import { DrizzleOwnerAlertStore } from './modules/platform/owner-alerts/infrastructure/drizzle-owner-alert.store.js';
import {
  RoutedBackupDelivery,
  type RoutedBackupDeliveryDeps,
} from './modules/platform/backup/application/routed-backup-delivery.js';
import { BackupSchedulePolicy } from './modules/platform/backup/application/backup-schedule.js';
import { OpsGroupBackupTopicAdapter } from './modules/control/ops-group/application/backup-topic.js';
import {
  FilesystemBackupDebris,
  FilesystemBackupWorkspaces,
  runArchivePath,
} from './modules/platform/backup/infrastructure/workspace.js';
import { OpsLogService } from './modules/platform/opslog/application/opslog.service.js';
import { createIncidentMessages } from './modules/commerce/support-context/domain/incident-messages.js';
import { OperationsAssistant } from './modules/control/support-ops/application/operations-assistant.js';
import { RickpanelSupportAdapter } from './modules/platform/providers/infrastructure/rickpanel-support.adapter.js';
import { DrizzleRickpanelSupportRepository } from './modules/commerce/rickpanel-support/infrastructure/drizzle-rickpanel-support.repository.js';
import { RickpanelConnector } from './modules/commerce/rickpanel-support/application/rickpanel-connector.js';
import { RickpanelDeskService } from './modules/commerce/rickpanel-support/application/rickpanel-desk.service.js';
import { RickpanelDraftService } from './modules/commerce/rickpanel-support/application/rickpanel-draft.service.js';
import { RickpanelSyncService } from './modules/commerce/rickpanel-support/application/rickpanel-sync.service.js';
import { RickpanelWordsService } from './modules/commerce/rickpanel-support/application/rickpanel-words.service.js';
import { TicketAiControl } from './modules/commerce/rickpanel-support/application/rickpanel-ticket-control.js';
import { EmergencyRechargeService } from './modules/commerce/rickpanel-support/application/emergency-recharge.service.js';
import { SupportToolPreparer } from './modules/control/support-ai/application/support-tool-preparer.js';
import { RICKPANEL_MESSAGE_KEY } from './modules/commerce/rickpanel-support/application/rickpanel-ticket-rules.js';
import { ReplySimulator } from './modules/control/support-ops/application/reply-simulator.js';
import { SupportOpsInsightsService } from './modules/control/support-ops/application/support-ops-insights.service.js';
import { DrizzleSupportOpsInsightsRepository } from './modules/control/support-ops/infrastructure/drizzle-support-ops-insights.repository.js';
import { AdminInterpretationService } from './modules/control/support-ops/application/admin-interpretation.service.js';
import { IncidentCareService } from './modules/control/support-ops/application/incident-care.service.js';
import { IncidentFollowupService } from './modules/control/support-ops/application/incident-followup.service.js';
import { IncidentReminderService } from './modules/control/support-ops/application/incident-reminder.service.js';
import { SupportOpsLoop } from './modules/control/support-ops/application/support-ops-loop.js';
import { pausableSupportConfigs } from './modules/control/support-ops/application/pausable-configs.js';
import { DrizzleIncidentCareRepository } from './modules/control/support-ops/infrastructure/drizzle-incident-care.repository.js';
import { DrizzleSupportOpsRepository } from './modules/control/support-ops/infrastructure/drizzle-support-ops.repository.js';
import { TelegramInterpretationDelivery } from './modules/control/support-ops/infrastructure/telegram-interpretation-delivery.js';
import { IncidentAssistant } from './modules/platform/incidents/application/incident-assistant.js';
import { IncidentService } from './modules/platform/incidents/application/incident.service.js';
import { IncidentSchedulerLoop } from './modules/platform/incidents/application/incident-scheduler-loop.js';
import { DrizzleIncidentRepository } from './modules/platform/incidents/infrastructure/drizzle-incident.repository.js';
import { SupportContextBuilder } from './modules/commerce/support-context/application/support-context.builder.js';
import {
  SUPPORT_KNOWLEDGE_REFRESH_INTERVAL_MS,
  SupportKnowledgeRefreshLoop,
} from './modules/control/support-knowledge/application/support-knowledge-refresh.js';
import { I18nSupportFactFormatter } from './modules/commerce/support-context/infrastructure/i18n-support-fact-formatter.js';
import { SupportCatalogueReader } from './modules/commerce/support-context/application/support-catalogue.js';
import { DrizzleSupportContextReader } from './modules/commerce/support-context/infrastructure/drizzle-support-context.reader.js';
import { ModuleIncidentEffects } from './modules/platform/incidents/infrastructure/incident-effects.js';
import { NotificationCenterService } from './modules/platform/opslog/application/notification-center.service.js';
import { DrizzleNotificationInboxRepository } from './modules/platform/opslog/infrastructure/drizzle-notification-inbox.repository.js';
import { DrizzleSettingRepository } from './modules/control/settings/infrastructure/drizzle-settings.repository.js';
import { SettingsResolver } from './modules/control/settings/application/settings-resolver.js';
import { unorderableReason } from './modules/commerce/catalog/application/catalog-visibility.js';
import {
  resolveLatePaymentPolicy,
  settingsLateCreditPolicy,
} from './modules/commerce/payments/application/late-credit-policy.js';
import { SettingsService } from './modules/control/settings/application/settings.service.js';
import { ReminderThresholdsGuard } from './modules/control/settings/application/reminder-thresholds.guard.js';
import { QuietHoursGuard } from './modules/control/settings/application/quiet-hours.guard.js';
import { DrizzleQuietHoursLock } from './modules/control/settings/infrastructure/drizzle-quiet-hours.lock.js';
import { SignupGiftTermsGuard } from './modules/control/settings/application/signup-gift-terms.guard.js';
import { SignupGiftActivationGuard } from './modules/control/features/application/signup-gift-activation.guard.js';
import { normalizeSupportJpeg } from './infrastructure/support-images/normalize-jpeg.js';
import { MiniAppAppearanceService } from './modules/control/miniapp-appearance/application/miniapp-appearance.service.js';
import { DrizzleMiniAppAppearanceRepository } from './modules/control/miniapp-appearance/infrastructure/drizzle-miniapp-appearance.repository.js';
import { TenantMediaService } from './modules/control/media/application/tenant-media.service.js';
import { DrizzleTenantMediaRepository } from './modules/control/media/infrastructure/drizzle-tenant-media.repository.js';
import {
  QrTemplateGuard,
  QrTemplatePreviewService,
} from './modules/control/media/application/qr-template.service.js';
import { ReferralSignupGiftService } from './modules/commerce/referrals/application/referral-signup-gift.service.js';
import { StartCaptchaService } from './modules/commerce/customers/application/start-captcha.service.js';
import { PNG_CAPTCHA_IMAGE_RENDERER } from './modules/commerce/customers/infrastructure/captcha-image.js';
import { DrizzleStartCaptchaRepository } from './modules/commerce/customers/infrastructure/drizzle-start-captcha.repository.js';
import { DrizzleReferralSignupGiftRepository } from './modules/commerce/referrals/infrastructure/drizzle-referral-signup-gift.repository.js';
import { TenantReferralDayCalendar } from './modules/commerce/referrals/infrastructure/tenant-referral-day.calendar.js';
import { DigitalAdminOrdersService } from './modules/commerce/digital-orders/application/digital-admin-orders.service.js';
import { DrizzleDigitalAdminOrdersRepository } from './modules/commerce/digital-orders/infrastructure/drizzle-digital-admin-orders.repository.js';
import { DigitalInventoryService } from './modules/commerce/digital-inventory/application/digital-inventory.service.js';
import { DrizzleDigitalInventory } from './modules/commerce/digital-inventory/infrastructure/drizzle-digital-inventory.js';
import { GiftCardAdminService } from './modules/commerce/gift-cards/application/gift-card-admin.service.js';
import { GiftCardRedemptionService } from './modules/commerce/gift-cards/application/gift-card-redemption.service.js';
import {
  GIFT_CARD_SWEEP_INITIAL_DELAY_MS,
  GIFT_CARD_SWEEP_INTERVAL_MS,
  GiftCardSweepLoop,
} from './modules/commerce/gift-cards/application/gift-card-sweep.js';
import { DrizzleGiftCardRepository } from './modules/commerce/gift-cards/infrastructure/drizzle-gift-card.repository.js';
import { PresentationGiftCardCsvRenderer } from './modules/commerce/gift-cards/infrastructure/gift-card-csv.js';
import { SecretCipherGiftCardSealer } from './modules/commerce/gift-cards/infrastructure/secret-cipher-gift-card-sealer.js';
import {
  CONTROL_ERROR_CODES,
  SERVICE_REMINDER_DEFAULTS,
  TERMS_ENFORCEMENT_FLAG,
  isNexaError,
  MINIAPP_ERROR_CODES,
} from '@nexa/contracts';
import { DrizzleFeatureFlagRepository } from './modules/control/features/infrastructure/drizzle-feature-flags.repository.js';
import {
  FeatureFlagResolver,
  FeatureFlagsService,
} from './modules/control/features/application/feature-flags.service.js';
import { DrizzleTemplateRepository } from './modules/control/templates/infrastructure/drizzle-template.repository.js';
import {
  DEFAULT_TEMPLATE_LOCALE,
  TemplateResolver,
} from './modules/control/templates/application/template-resolver.js';
import { CustomerService } from './modules/commerce/customers/application/customer.service.js';
import { CustomerControlService } from './modules/commerce/customers/application/customer-control.service.js';
import { PhoneVerificationService } from './modules/commerce/customers/application/phone-verification.service.js';
import { CustomerCrmService } from './modules/commerce/customers/application/customer-crm.service.js';
import { DrizzleCustomerCrmRepository } from './modules/commerce/customers/infrastructure/drizzle-customer-crm.repository.js';
import { CustomerInsightService } from './modules/commerce/customers/application/customer-insight.service.js';
import { CustomerAccountTransferService } from './modules/commerce/customers/application/customer-account-transfer.service.js';
import { DrizzleCustomerInsightReader } from './modules/commerce/customers/infrastructure/drizzle-customer-insight.reader.js';
import { DrizzleCustomerAccountTransferRepository } from './modules/commerce/customers/infrastructure/drizzle-customer-account-transfer.repository.js';
import { ManualOrderService } from './modules/commerce/orders/application/manual-order.service.js';
import { CustomerServicesToggleService } from './modules/commerce/provisioning/application/customer-services-toggle.service.js';
import { DrizzleCustomerRepository } from './modules/commerce/customers/infrastructure/drizzle-customer.repository.js';
import { DrizzlePersonalDiscountRepository } from './modules/commerce/customers/infrastructure/drizzle-personal-discount.repository.js';
import { DrizzleCustomerLocationOverrideRepository } from './modules/commerce/locations/infrastructure/drizzle-customer-location-override.repository.js';
import { TelegramCustomerMessenger } from './modules/commerce/messaging/infrastructure/telegram-customer-messenger.js';
import { TelegramOutboundAppearance } from './modules/commerce/messaging/infrastructure/telegram-outbound-appearance.js';
import type { RichMessageSupport } from './modules/commerce/messaging/application/rich-messages.js';
import { ProductService } from './modules/commerce/catalog/application/product.service.js';
import { ProductDescriptionCaptureService } from './modules/commerce/catalog/application/product-description-capture.service.js';
import { DrizzleProductDescriptionCaptureRepository } from './modules/commerce/catalog/infrastructure/drizzle-product-description-capture.repository.js';
import { LegacyProductService } from './modules/commerce/catalog/application/legacy-product.service.js';
import { LegacyProductReviewService } from './modules/commerce/legacy-product-review/application/legacy-product-review.service.js';
import { LegacyServiceReviewService } from './modules/platform/legacy-service-review/application/legacy-service-review.service.js';
import { DrizzleLegacyServiceCandidateRepository } from './modules/platform/legacy-service-review/infrastructure/drizzle-legacy-service-candidate.repository.js';
import { LegacyCutoverService } from './modules/platform/legacy-cutover/application/legacy-cutover.service.js';
import { DrizzleLegacyCutoverRepository } from './modules/platform/legacy-cutover/infrastructure/drizzle-legacy-cutover.repository.js';
import { DrizzleLegacyProductReviewRepository } from './modules/commerce/legacy-product-review/infrastructure/drizzle-legacy-product-review.repository.js';
import { LegacyInvoiceArchiveService } from './modules/platform/legacy-invoice-archive/application/legacy-invoice-archive.service.js';
import { DrizzleLegacyInvoiceArchiveRepository } from './modules/platform/legacy-invoice-archive/infrastructure/drizzle-legacy-invoice-archive.repository.js';
import { LegacyHistoryIngest } from './modules/platform/legacy-history/application/legacy-history-ingest.js';
import { LegacyHistoryReadService } from './modules/platform/legacy-history/application/legacy-history-read.service.js';
import { ProductsMaterializeStep } from './modules/platform/legacy-materialize/application/products-step.js';
import { ResellersMaterializeStep } from './modules/platform/legacy-materialize/application/resellers-step.js';
import { DiscountsMaterializeStep } from './modules/platform/legacy-materialize/application/discounts-step.js';
import { DrizzleCatalogMaterializeRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-catalog-materialize.repository.js';
import { DrizzleLegacyHistoryRepository } from './modules/platform/legacy-history/infrastructure/drizzle-legacy-history.repository.js';
// legacy-materialize: history steps
import { DiscountUsageHistoryStep } from './modules/platform/legacy-materialize/application/discount-usage-history.step.js';
import { PaymentHistoryStep } from './modules/platform/legacy-materialize/application/payment-history.step.js';
import { ReferralHistoryStep } from './modules/platform/legacy-materialize/application/referral-history.step.js';
import { TicketHistoryStep } from './modules/platform/legacy-materialize/application/ticket-history.step.js';
import { WalletHistoryStep } from './modules/platform/legacy-materialize/application/wallet-history.step.js';
import type { MaterializeStep } from './modules/platform/legacy-materialize/application/ports.js';
import { DrizzleDiscountUsageHistoryRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-discount-usage-history.repository.js';
import { DrizzleHistoryRecordReader } from './modules/platform/legacy-materialize/infrastructure/drizzle-history-record.reader.js';
import { DrizzlePaymentHistoryRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-payment-history.repository.js';
import { DrizzleReferralHistoryRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-referral-history.repository.js';
import { DrizzleTicketHistoryRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-ticket-history.repository.js';
import { DrizzleWalletHistoryRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-wallet-history.repository.js';
import { LegacyRecordsReadService } from './modules/platform/legacy-history/application/legacy-records-read.service.js';
import { DrizzleLegacyRecordsRepository } from './modules/platform/legacy-history/infrastructure/drizzle-legacy-records.repository.js';
import { LegacyMoneyHistoryService } from './modules/platform/legacy-history/application/legacy-money-history.service.js';
import { DrizzleLegacyMoneyHistoryReader } from './modules/platform/legacy-history/infrastructure/drizzle-legacy-money-history.reader.js';
import { LegacyTrialEligibilityService } from './modules/commerce/trials/application/legacy-trial-eligibility.service.js';
import { DrizzleLegacyTrialEligibilityRepository } from './modules/commerce/trials/infrastructure/drizzle-legacy-trial-eligibility.repository.js';
import { DrizzleLegacyProductShapeRepository } from './modules/commerce/catalog/infrastructure/drizzle-legacy-product-shape.repository.js';
import { DigitalCatalogService } from './modules/commerce/digital-catalog/application/digital-catalog.service.js';
import { DrizzleDigitalCatalogRepository } from './modules/commerce/digital-catalog/infrastructure/drizzle-digital-catalog.repository.js';
import { ProductCategoryService } from './modules/commerce/catalog/application/product-category.service.js';
import { ServiceAddonService } from './modules/commerce/catalog/application/addon.service.js';
import { CommercialActionService } from './modules/commerce/commercial/application/commercial-action.service.js';
import { TrialService } from './modules/commerce/trials/application/trial.service.js';
import { TrialProductGuard } from './modules/commerce/trials/application/trial-product.guard.js';
import { MainMenuLayout } from './modules/commerce/messaging/application/main-menu.js';
import { DrizzlePanelTrialConfigRepository } from './modules/commerce/trials/infrastructure/drizzle-panel-trial-config.repository.js';
import { PanelTrialService } from './modules/commerce/trials/application/panel-trial.service.js';
import { trialOffersFor } from './modules/commerce/trials/application/trial-offers.js';
import { DrizzleTrialGrantRepository } from './modules/commerce/trials/infrastructure/drizzle-trial-grant.repository.js';
import { DrizzleTrialOverrideRepository } from './modules/commerce/trials/infrastructure/drizzle-trial-override.repository.js';
import { DrizzleTrialResetRepository } from './modules/commerce/trials/infrastructure/drizzle-trial-reset.repository.js';
import { TrialAdminService } from './modules/commerce/trials/application/trial-admin.service.js';
import { AudienceService } from './modules/commerce/audience/application/audience.service.js';
import { DrizzleAudienceReader } from './modules/commerce/audience/infrastructure/drizzle-audience.reader.js';
import { DrizzleFrozenAudienceRepository } from './modules/commerce/audience/infrastructure/drizzle-frozen-audience.repository.js';
import { BroadcastService } from './modules/commerce/broadcasts/application/broadcast.service.js';
import { BroadcastDispatcher } from './modules/commerce/broadcasts/application/broadcast-dispatcher.js';
import {
  BROADCAST_INTERVAL_MS,
  BroadcastLoop,
} from './modules/commerce/broadcasts/application/broadcast-loop.js';
import { DrizzleBroadcastRepository } from './modules/commerce/broadcasts/infrastructure/drizzle-broadcast.repository.js';
import { DrizzleRecipientFactsReader } from './modules/commerce/broadcasts/infrastructure/drizzle-recipient-facts.reader.js';
import { TelegramBroadcastTransport } from './modules/commerce/broadcasts/infrastructure/telegram-broadcast.transport.js';
import { BulkOperationService } from './modules/commerce/bulk-operations/application/bulk-operation.service.js';
import { BulkOperationProcessor } from './modules/commerce/bulk-operations/application/bulk-operation-processor.js';
import {
  BULK_OPERATION_INTERVAL_MS,
  BulkOperationLoop,
} from './modules/commerce/bulk-operations/application/bulk-operation-loop.js';
import { DrizzleBulkOperationRepository } from './modules/commerce/bulk-operations/infrastructure/drizzle-bulk-operation.repository.js';
import { DrizzleCommercialActionRepository } from './modules/commerce/commercial/infrastructure/drizzle-commercial-action.repository.js';
import {
  displayedServiceLocation,
  initialLocationOf,
  LocationChangePolicy,
} from './modules/commerce/locations/application/location-change-policy.js';
import { LocationChangeService } from './modules/commerce/locations/application/location-change.service.js';
import { ServiceLocationAdminService } from './modules/commerce/locations/application/service-location-admin.service.js';
import {
  DrizzleLocationChangeRepository,
  DrizzleServiceLocationRepository,
} from './modules/commerce/locations/infrastructure/drizzle-service-location.repository.js';
import { DrizzleServiceAddonRepository } from './modules/commerce/catalog/infrastructure/drizzle-addon.repository.js';
import {
  DrizzlePanelDirectory,
  DrizzleProductCategoryRepository,
  DrizzleProductRepository,
} from './modules/commerce/catalog/infrastructure/drizzle-product.repository.js';
import { DrizzleWalletRepository } from './modules/commerce/wallet/infrastructure/drizzle-wallet.repository.js';
import { WalletService } from './modules/commerce/wallet/application/wallet.service.js';
import { MigrationOpeningBalanceService } from './modules/commerce/wallet/application/migration-opening-balance.service.js';
import { CustomerBotLinkService } from './modules/commerce/customers/application/customer-bot-link.service.js';
import { DrizzleCustomerBotLinkRepository } from './modules/commerce/customers/infrastructure/drizzle-customer-bot-link.repository.js';
import { CustomerPruneService } from './modules/commerce/customers/application/customer-prune.service.js';
import { DrizzleCustomerPruneRepository } from './modules/commerce/customers/infrastructure/drizzle-customer-prune.repository.js';
import { LegacyReviewQueueService } from './modules/platform/legacy-import/application/legacy-review-queue.service.js';
import { LegacyAdoptionService } from './modules/commerce/legacy-adoption/application/legacy-adoption.service.js';
// legacy-materialize: ended services
import { TerminatedServicesStep } from './modules/platform/legacy-materialize/application/terminated-services.step.js';
import { DrizzleEndedServicesRepository } from './modules/platform/legacy-materialize/infrastructure/drizzle-ended-services.repository.js';
import { DrizzleLegacyAdoptionStore } from './modules/commerce/legacy-adoption/infrastructure/drizzle-legacy-adoption.store.js';
import { LegacyImporterService } from './modules/platform/legacy-importer/application/legacy-importer.service.js';
import { adoptionConcurrency } from './modules/platform/legacy-importer/application/adoption-pool.js';
import type {
  LegacyAdoptionPort,
  LegacyInventoryPort,
} from './modules/platform/legacy-importer/application/ports.js';
import { DrizzleLegacyImporterRepository } from './modules/platform/legacy-importer/infrastructure/drizzle-legacy-importer.repository.js';
import { PgLegacyImportProcessLock } from './modules/platform/legacy-importer/infrastructure/pg-legacy-import-process-lock.js';
import {
  INVENTORY_READ_ATTEMPTS,
  RickpanelInventorySource,
} from './modules/platform/legacy-importer/infrastructure/rickpanel-inventory-source.js';
import { PgPanelReadGate } from './modules/platform/legacy-importer/infrastructure/panel-read-gate.js';
import { DrizzleLegacyImportRepository } from './modules/platform/legacy-import/infrastructure/drizzle-legacy-import.repository.js';
import { DrizzlePaymentRepository } from './modules/commerce/payments/infrastructure/drizzle-payment.repository.js';
import {
  DrizzlePaymentAccountRepository,
  DrizzlePaymentDestinationRepository,
} from './modules/commerce/payments/infrastructure/drizzle-payment-account.repository.js';
import {
  DrizzlePaymentReceiptRepository,
  DrizzleReceiptCaptureRepository,
} from './modules/commerce/payments/infrastructure/drizzle-receipt.repository.js';
import { PaymentDestinationRenderer } from './modules/commerce/payments/infrastructure/destination-renderer.js';
import {
  DrizzleGatewayAudienceReader,
  DrizzlePaymentGatewayRepository,
} from './modules/commerce/payments/infrastructure/drizzle-payment-gateway.repository.js';
import { PaymentAccountService } from './modules/commerce/payments/application/payment-account.service.js';
import {
  PAYMENT_GATEWAY_EDIT_PERMISSION,
  PaymentGatewayService,
} from './modules/commerce/payments/application/payment-gateway.service.js';
import {
  DIGITAL_MANUAL_DELIVERY_HOURS_SETTING,
  DIGITAL_RESERVATION_MINUTES_SETTING,
  DIGITAL_STORE_ACCESS_MODE_SETTING,
  FUTURE_COST_RULES_SETTING,
  GATEWAY_COST_RATES_SETTING,
  formatLatinPercent,
  TELEGRAM_STARS_PRE_CHECKOUT_MARGIN_MS,
  VIRTUAL_SERVICES_FLAG,
  type Money,
  type PermissionKey,
  miniAppShopPath,
  type DigitalPaymentMethod,
  type FutureCostRules,
  type GatewayCostRates,
  type PaymentId,
  type SalesChannel,
  type UserId,
} from '@nexa/contracts';
import { DigitalOrderConfirmService } from './modules/commerce/digital-orders/application/digital-order-confirm.service.js';
import { DrizzleDigitalOrderConfirmRepository } from './modules/commerce/digital-orders/infrastructure/drizzle-digital-order-confirm.repository.js';
import { DrizzleDigitalOrderStock } from './modules/commerce/digital-order-stock/stock.repository.js';
import type { PaymentRepository } from './modules/commerce/payments/application/ports.js';
import type { OrderRepository } from './modules/commerce/orders/application/ports.js';
import { DigitalOrderSettlement } from './modules/commerce/digital-orders/application/digital-order-settlement.js';
import { DigitalGatewayAccounts } from './modules/commerce/payments/application/digital-gateway-accounts.js';
import {
  digitalConditionKey,
  digitalGatewayCallbackUrl,
  digitalGatewayReturnUrl,
  digitalLaneGatewayDeps,
  digitalLaneOpsLog,
  digitalLanePaymentDeps,
  digitalPaymentWindow,
  digitalReceivingAccounts,
} from './modules/commerce/payments/application/digital-payment-lane.js';
import { DigitalShopService } from './modules/commerce/digital-shop/application/digital-shop.service.js';
import { DrizzleDigitalShopRepository } from './modules/commerce/digital-shop/infrastructure/drizzle-digital-shop.repository.js';
import { DigitalProviderReceiptService } from './modules/commerce/miniapp/application/digital-provider-receipt.service.js';
import { DigitalRefundDeskService } from './modules/commerce/payments/application/digital-refund-desk.service.js';
import { DrizzleDigitalRefundDeskRepository } from './modules/commerce/payments/infrastructure/drizzle-digital-refund-desk.repository.js';
import { DigitalWebCheckoutService } from './modules/commerce/payments/application/digital-web-checkout.service.js';
import {
  DrizzleDigitalDestinations,
  DrizzleDigitalPayableOrders,
} from './modules/commerce/payments/infrastructure/drizzle-digital-order-payments.js';
import { DrizzleDigitalWebOrders } from './modules/commerce/payments/infrastructure/drizzle-digital-web-orders.js';
import { DigitalFulfillmentService } from './modules/commerce/digital-fulfillment/application/digital-fulfillment.service.js';
import { DrizzleDigitalFulfillmentRepository } from './modules/commerce/digital-fulfillment/infrastructure/drizzle-digital-fulfillment.repository.js';
import { DigitalOrderCancellationService } from './modules/commerce/payments/application/digital-order-cancellation.service.js';
import { DigitalCheckoutReviewService } from './modules/commerce/payments/application/digital-checkout-review.service.js';
import { DigitalStarsLifecycle } from './modules/commerce/payments/application/digital-stars-lifecycle.js';
import { DrizzleDigitalStarsRepository } from './modules/commerce/payments/infrastructure/drizzle-digital-stars.repository.js';
import { digitalRouteBlockers } from './modules/commerce/payments/domain/digital-payment-routes.js';
import {
  DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION,
  DigitalPaymentsService,
} from './modules/commerce/payments/application/digital-payments.service.js';
import { DrizzleDigitalPaymentsRepository } from './modules/commerce/payments/infrastructure/drizzle-digital-payments.repository.js';
import type { PaymentGatewayRepository } from './modules/commerce/payments/application/gateway-ports.js';
import { DrizzleSupportFaqRepository } from './modules/control/support/infrastructure/drizzle-support-faq.repository.js';
import { SupportFaqService } from './modules/control/support/application/support-faq.service.js';
import { DrizzleSupportKnowledgeRepository } from './modules/control/support-knowledge/infrastructure/drizzle-support-knowledge.repository.js';
import { SupportKnowledgeService } from './modules/control/support-knowledge/application/support-knowledge.service.js';
import { SupportLearningService } from './modules/control/support-knowledge/application/support-learning.service.js';
import { SupportKnowledgeBuildService } from './modules/control/support-knowledge/application/support-knowledge-build.service.js';
import { NexaKnowledgeSources } from './modules/control/support-knowledge/infrastructure/nexa-knowledge-sources.js';
import { DrizzleTermsRepository } from './modules/control/terms/infrastructure/drizzle-terms.repository.js';
import { TermsService } from './modules/control/terms/application/terms.service.js';
import { TermsAcceptanceService } from './modules/control/terms/application/terms-acceptance.service.js';
import { ClientAppVideoService } from './modules/control/client-apps/application/client-app-video.service.js';
import { ClientAppVideoWebService } from './modules/control/client-apps/application/client-app-video-web.service.js';
import { DeliveryTutorialService } from './modules/control/client-apps/application/delivery-tutorial.service.js';
import { DeliveryTutorialSender } from './modules/control/client-apps/application/delivery-tutorial-sender.js';
import { DrizzleDeliveryTutorialRepository } from './modules/control/client-apps/infrastructure/drizzle-delivery-tutorial.repository.js';
import { DrizzleClientAppVideoRepository } from './modules/control/client-apps/infrastructure/drizzle-client-app-video.repository.js';
import { ClientAppService } from './modules/control/client-apps/application/client-app.service.js';
import { ClientAppCatalog } from './modules/control/client-apps/application/client-app-catalog.js';
import { ProvisionedServiceFacts } from './modules/control/client-apps/application/customer-service-facts.js';
import { DrizzleClientAppRepository } from './modules/control/client-apps/infrastructure/drizzle-client-app.repository.js';
import {
  SupportFaqSeeder,
  SupportScreenReader,
} from './modules/control/support/application/support-screen.reader.js';
import type {
  CustomerContactReader,
  DeliveryQrRenderer,
} from './modules/commerce/provisioning/application/ports.js';
import { ReceiptService } from './modules/commerce/payments/application/receipt.service.js';
import { TelegramReceiptFiles } from './modules/commerce/payments/infrastructure/telegram-receipt-files.js';
import {
  PaymentService,
  type PaymentServiceDeps,
} from './modules/commerce/payments/application/payment.service.js';
import { CardSwitchService } from './modules/commerce/payments/application/card-switch.service.js';
import {
  CustomerFactNoticeConsumer,
  WALLET_ADMIN_NOTICE,
} from './modules/commerce/messaging/application/customer-fact-notice.consumer.js';
import { RefundService } from './modules/commerce/payments/application/refund.service.js';
import { ServiceRefundRequestService } from './modules/commerce/payments/application/service-refund-request.service.js';
import { ServiceRefundDecisionService } from './modules/commerce/payments/application/service-refund-decision.service.js';
import { ServiceRefundPushConsumer } from './modules/commerce/payments/application/service-refund-push.consumer.js';
import { ServiceRefundPushService } from './modules/commerce/payments/application/service-refund-push.service.js';
import { DrizzleServiceRefundRequestRepository } from './modules/commerce/payments/infrastructure/drizzle-service-refund-request.repository.js';
import { DrizzleServiceRefundPushRepository } from './modules/commerce/payments/infrastructure/drizzle-service-refund-push.repository.js';
import { ReceiptDispositionService } from './modules/commerce/payments/application/receipt-disposition.service.js';
import { PaymentTimelineService } from './modules/commerce/payments/application/payment-timeline.service.js';
import { DrizzlePaymentTimelineReader } from './modules/commerce/payments/infrastructure/drizzle-payment-timeline.reader.js';
import { ReceiptCreditCaptureService } from './modules/commerce/payments/application/receipt-credit-capture.service.js';
import {
  receiptBlockCaptures,
  receiptRejectCaptures,
  type ReceiptBlockCaptureService,
  type ReceiptRejectCaptureService,
} from './modules/commerce/payments/application/receipt-reason-policies.js';
import { customerBlockCaptures } from './modules/commerce/customers/application/customer-block-capture.js';
import { ReceiptReviewCaption } from './modules/commerce/payments/application/receipt-review-caption.js';
import { FinancialLogConsumer } from './modules/commerce/payments/application/financial-log.consumer.js';
import { DrizzleOpsLogFacts } from './modules/commerce/ops-log/infrastructure/drizzle-ops-log-facts.js';
import { i18nOpsLogWords } from './modules/commerce/ops-log/infrastructure/i18n-ops-log-words.js';
import { LedgerLogConsumer } from './modules/commerce/ops-log/application/ledger-log.consumer.js';
import { CustomerLogConsumer } from './modules/commerce/ops-log/application/customer-log.consumer.js';
import { ServiceLogConsumer } from './modules/commerce/ops-log/application/service-log.consumer.js';
import { AdminLogConsumer } from './modules/commerce/ops-log/application/admin-log.consumer.js';
import { DigitalSubscriptionConsumer } from './modules/commerce/digital-subscriptions/application/digital-subscription.consumer.js';
import { DigitalSubscriptionService } from './modules/commerce/digital-subscriptions/application/digital-subscription.service.js';
import { DrizzleDigitalSubscriptionRepository } from './modules/commerce/digital-subscriptions/infrastructure/drizzle-digital-subscription.repository.js';
import { DigitalWarrantyTicketService } from './modules/commerce/digital-warranty/application/warranty-ticket.service.js';
import { DrizzleOrderWarrantyReader } from './modules/commerce/digital-warranty/infrastructure/drizzle-order-warranty.reader.js';
import { DigitalLogConsumer } from './modules/commerce/ops-log/application/digital-log.consumer.js';
import { FailureLogConsumer } from './modules/commerce/ops-log/application/failure-log.consumer.js';
import { OperationalEventPresenter } from './modules/commerce/ops-log/application/event-presenter.js';
import { NightlyReportService } from './modules/commerce/ops-log/application/nightly-report.service.js';
import {
  NIGHTLY_REPORT_INTERVAL_MS,
  NightlyReportLoop,
} from './modules/commerce/ops-log/application/nightly-report-loop.js';
import { DrizzleNightlyReportReader } from './modules/commerce/ops-log/infrastructure/drizzle-nightly-report.reader.js';
import { IntlTimePeriodResolver } from './infrastructure/time/report-calendar.js';
import { backupCaptionRenderer } from './modules/commerce/ops-log/application/backup-caption.js';
import { decorateLeadingIcons } from './modules/commerce/messaging/application/appearance-render.js';
import { OperationLog } from './modules/commerce/ops-log/application/operation-log.js';
import { ServiceAlertLog } from './modules/commerce/ops-log/application/service-alert-log.js';
import type { OpsLogLane } from './modules/commerce/ops-log/application/ports.js';
import { WebAdminButtonResolver } from './modules/control/notifications/application/ops-button-resolver.js';
import { ReceiptReviewPushConsumer } from './modules/commerce/payments/application/receipt-review-push.consumer.js';
import { ReceiptReviewPushService } from './modules/commerce/payments/application/receipt-review-push.service.js';
import {
  RECEIPT_PUSH_INTERVAL_MS,
  ReceiptReviewPushLoop,
} from './modules/commerce/payments/application/receipt-review-push-loop.js';
import { DrizzleReceiptReviewPushRepository } from './modules/commerce/payments/infrastructure/drizzle-receipt-review-push.repository.js';
import { DrizzleReceiptReviewFactsReader } from './modules/commerce/payments/infrastructure/drizzle-receipt-review-facts.reader.js';
// WP-A7: the support ticket system.
import { TicketService } from './modules/commerce/tickets/application/ticket.service.js';
import { TicketCategoryService } from './modules/commerce/tickets/application/ticket-category.service.js';
import { TicketScreenComposer } from './modules/commerce/tickets/application/ticket-screens.js';
import { TicketSupportNotifyConsumer } from './modules/commerce/tickets/application/ticket-support-notify.consumer.js';
import { ResellerRequestService } from './modules/commerce/reseller-requests/application/reseller-request.service.js';
import { ResellerRequestLogConsumer } from './modules/commerce/reseller-requests/application/reseller-request-log.consumer.js';
import { DrizzleResellerRequestRepository } from './modules/commerce/reseller-requests/infrastructure/drizzle-reseller-request.repository.js';
import { DrizzleTicketRepository } from './modules/commerce/tickets/infrastructure/drizzle-ticket.repository.js';
import { DrizzleTicketCategoryRepository } from './modules/commerce/tickets/infrastructure/drizzle-ticket-category.repository.js';
import { moneyMatterOf } from './modules/control/support-ai/domain/auto-reply-guards.js';
import { DrizzleTicketContextReader } from './modules/commerce/tickets/infrastructure/drizzle-ticket-context.reader.js';
import {
  notificationButtons,
  receiptReviewButtons,
  refundRequestReviewButtons,
} from './surfaces/telegram/bot-runtime.js';
import {
  PHONE_OTHER_GATEWAY_COMMAND,
  PHONE_VERIFY_CANCEL_COMMAND,
} from './surfaces/telegram/runtime/callbacks.js';
import { DrizzleAdminAmountCaptureRepository } from './modules/commerce/payments/infrastructure/drizzle-admin-amount-capture.repository.js';
import { DrizzleReceiptCreditRepository } from './modules/commerce/payments/infrastructure/drizzle-receipt-credit.repository.js';
import { DrizzleRefundRepository } from './modules/commerce/payments/infrastructure/drizzle-refund.repository.js';
import { DigitalRefundAttemptExecution } from './modules/commerce/payments/application/digital-refund-attempt.js';
import { DigitalRefundOperatorService } from './modules/commerce/payments/application/digital-refund-operator.service.js';
import { ManualFulfillmentService } from './modules/commerce/digital-fulfillment/application/manual-fulfillment.service.js';
import { DrizzleManualFulfillmentRepository } from './modules/commerce/digital-fulfillment/infrastructure/drizzle-manual-fulfillment.repository.js';
import {
  SupplierRehearsalService,
  SUPPLIER_JOB,
} from './modules/commerce/digital-fulfillment/application/supplier-rehearsal.service.js';
import {
  SupplierRehearsalLoop,
  REHEARSAL_INTERVAL_MS,
} from './modules/commerce/digital-fulfillment/application/supplier-rehearsal-loop.js';
import { DrizzleSupplierRehearsal } from './modules/commerce/digital-fulfillment/infrastructure/drizzle-supplier-rehearsal.js';
import { SupplierPurchasesService } from './modules/commerce/digital-fulfillment/application/supplier-purchases.service.js';
import { DrizzleSupplierPurchases } from './modules/commerce/digital-fulfillment/infrastructure/drizzle-supplier-purchases.js';
import {
  DIGITAL_REFUND_RECONCILIATION_INTERVAL_MS,
  DIGITAL_REFUND_RECONCILIATION_JOB,
  DigitalRefundReconciliationLoop,
} from './modules/commerce/payments/application/digital-refund-reconciliation-loop.js';
import { DrizzleDigitalRefundAttemptStore } from './modules/commerce/payments/infrastructure/drizzle-digital-refund-attempt.store.js';
import { DrizzleDigitalRefundStatusReader } from './modules/commerce/payments/infrastructure/drizzle-digital-refund-status.reader.js';
import { TelegramDigitalStarsRefundTransport } from './modules/commerce/payments/infrastructure/telegram-digital-stars-refund.transport.js';
import {
  assertSessionStillLive,
  recordMutationDenial,
} from './modules/platform/access/application/authorized-mutation.js';
import { SalesCurrencyChangeGuard } from './modules/commerce/payments/application/sales-currency-change.guard.js';
import { PaymentExpiryService } from './modules/commerce/payments/application/payment-expiry.service.js';
import {
  PaymentExpiryLoop,
  PAYMENT_EXPIRY_INTERVAL_MS,
} from './modules/commerce/payments/application/payment-expiry-loop.js';
import {
  TONPAYS_TIMEOUT_MS,
  TonPaysAdapter,
} from './modules/commerce/payments/infrastructure/tonpays-adapter.js';
import {
  TONPAYS_PACING_MAX_WAIT_MS,
  TonPaysRateLimiter,
} from './modules/commerce/payments/infrastructure/tonpays-rate-limiter.js';
import { DrizzleGatewayInvoiceRepository } from './modules/commerce/payments/infrastructure/drizzle-gateway-invoice.repository.js';
import type {
  CardTransferGatewayAdapter,
  ExternalGatewayAdapter,
} from './modules/commerce/payments/application/gateway-invoice-ports.js';
import { GatewayReceiptCaptureService } from './modules/commerce/payments/application/gateway-receipt-capture.service.js';
import { DrizzleGatewayCardTransferRepository } from './modules/commerce/payments/infrastructure/drizzle-gateway-card-transfer.repository.js';
import {
  GATEWAY_PROVIDER_REQUEST_BATCH,
  GatewayExpiryCancels,
} from './modules/commerce/payments/application/gateway-provider-request.lane.js';
import { DrizzleGatewayProviderRequestRepository } from './modules/commerce/payments/infrastructure/drizzle-gateway-provider-request.repository.js';
import { SecretCipherRefundCardSealer } from './modules/commerce/payments/infrastructure/refund-card-sealer.js';
import { TonPaysTelegramAdapter } from './modules/commerce/payments/infrastructure/tonpays-telegram-adapter.js';
import { TonPaysV2Adapter } from './modules/commerce/payments/infrastructure/tonpays-v2-adapter.js';
import { DrizzleTonPaysV2CallbackInbox } from './modules/commerce/payments/infrastructure/drizzle-tonpays-v2-callback-inbox.js';
import { authenticateTonPaysV2Callback } from './modules/commerce/payments/infrastructure/tonpays-v2-callback-authenticator.js';
import {
  TonPaysV2CallbackIngress,
  tonPaysV2CallbackPath,
} from './modules/commerce/payments/application/tonpays-v2-callback-ingress.js';
import { TonPaysV2CallbackWorker } from './modules/commerce/payments/application/tonpays-v2-callback-worker.js';
import { TonPaysV2RefundReconciliation } from './modules/commerce/payments/application/tonpays-v2-refund-reconciliation.js';
import { DrizzleTonPaysV2RefundReconciliationRepository } from './modules/commerce/payments/infrastructure/drizzle-tonpays-v2-refund-reconciliation.js';
import { readTonPaysV2Refund } from './modules/commerce/payments/infrastructure/tonpays-v2-refund-reader.js';
import { NowPaymentsAdapter } from './modules/commerce/payments/infrastructure/nowpayments-adapter.js';
import { CentralPayAdapter } from './modules/commerce/payments/infrastructure/centralpay-adapter.js';
import {
  TETRAPAY_TIMEOUT_MS,
  TetraPayAdapter,
} from './modules/commerce/payments/infrastructure/tetrapay-adapter.js';
import { DrizzleTetraPayRepository } from './modules/commerce/payments/infrastructure/drizzle-tetrapay.repository.js';
import { TetraPayService } from './modules/commerce/payments/application/tetrapay.service.js';
import { RialitAdapter } from './modules/commerce/payments/infrastructure/rialit-adapter.js';
import { CustomGatewayAdapter } from './modules/commerce/payments/infrastructure/custom-gateway-adapter.js';
import { TelegramStarsAdapter } from './modules/commerce/payments/infrastructure/telegram-stars-adapter.js';
import { FxService } from './modules/commerce/fx/application/fx.service.js';
import type { FxSourceAdapter } from './modules/commerce/fx/application/ports.js';
import type {
  CategoryColors,
  CategoryIcons,
  ButtonEmojiAppearance,
  FxSource,
  InlineButtonIcons,
  InlineButtonStyles,
  PaymentButtonLayouts,
  PaymentMethodAppearances,
  QrTemplate,
} from '@nexa/contracts';
import {
  FX_REFRESH_INTERVAL_MS,
  FxRefreshLoop,
} from './modules/commerce/fx/application/fx-refresh-loop.js';
import {
  StarsPerUsdtGuard,
  StarsPricingModeGuard,
} from './modules/commerce/fx/application/stars-pricing.guards.js';
import { DrizzleFxQuoteRepository } from './modules/commerce/fx/infrastructure/drizzle-fx.repository.js';
import {
  FX_BITPIN_MAX_RESPONSE_BYTES,
  FX_WALLEX_MAX_RESPONSE_BYTES,
  FX_SOURCE_MAX_RESPONSE_BYTES,
  FX_SOURCE_TIMEOUT_MS,
} from './modules/commerce/fx/infrastructure/fx-source-parsing.js';
import { NobitexFxSource } from './modules/commerce/fx/infrastructure/nobitex-source.js';
import { WallexFxSource } from './modules/commerce/fx/infrastructure/wallex-source.js';
import { TabdealFxSource } from './modules/commerce/fx/infrastructure/tabdeal-source.js';
import { BitpinFxSource } from './modules/commerce/fx/infrastructure/bitpin-source.js';
import { RamzinexFxSource } from './modules/commerce/fx/infrastructure/ramzinex-source.js';
import { TelegramStarsCheckoutAnswerer } from './modules/commerce/payments/infrastructure/telegram-stars-checkout-answerer.js';
import { StarsPaymentService } from './modules/commerce/payments/application/telegram-stars-payment.service.js';
import {
  DrizzleGatewayCallBudget,
  DrizzleGatewayCredentialStore,
  DrizzlePublicOriginReader,
} from './modules/commerce/payments/infrastructure/drizzle-gateway-credentials.js';
import {
  GATEWAY_CREATE_BATCH,
  GATEWAY_INQUIRY_BATCH,
  GATEWAY_CARD_CHANGE_BATCH,
  GATEWAY_RECEIPT_BATCH,
  GatewayPaymentService,
  type GatewayAttemptView,
  type GatewayPaymentServiceDeps,
  gatewayCallbackUrl,
  gatewayReturnUrl,
} from './modules/commerce/payments/application/gateway-payment.service.js';
import {
  GATEWAY_PAYMENT_INTERVAL_MS,
  GatewayPaymentLoop,
} from './modules/commerce/payments/application/gateway-payment-loop.js';
import { OrderService } from './modules/commerce/orders/application/order.service.js';
import { CustomServiceAdminService } from './modules/commerce/custom-service/application/custom-service-admin.service.js';
import { CustomServiceFlowService } from './modules/commerce/custom-service/application/custom-service-flow.service.js';
import { CustomServicePricer } from './modules/commerce/custom-service/application/custom-service-pricer.js';
import {
  DrizzleCustomServiceLocationRepository,
  DrizzleCustomServiceRuleRepository,
  DrizzleOrderCustomServiceTermsRepository,
} from './modules/commerce/custom-service/infrastructure/drizzle-custom-service.repository.js';
import { DrizzleOrderRepository } from './modules/commerce/orders/infrastructure/drizzle-order.repository.js';
import { DiscountAdminService } from './modules/commerce/pricing/application/discount-admin.service.js';
import { CashbackRuleAdminService } from './modules/commerce/pricing/application/cashback-rule-admin.service.js';
import { PricingReadService } from './modules/commerce/pricing/application/pricing-read.service.js';
import { PricingService } from './modules/commerce/pricing/application/pricing.service.js';
import { CashbackService } from './modules/commerce/pricing/application/cashback.service.js';
import { ReferralReconciliation } from './modules/commerce/referrals/application/referral-reconciliation.js';
import { reconciliationEvidence } from './modules/commerce/referrals/infrastructure/referral-reconciliation-evidence.js';
import { ReferralProgram } from './modules/commerce/referrals/application/referral-program.js';
import { TelegramBotUsernames } from './modules/commerce/referrals/infrastructure/telegram-bot-username.js';
import { ReferralCommissionService } from './modules/commerce/referrals/application/referral-commission.service.js';
import { ReferralReadService } from './modules/commerce/referrals/application/referral-read.service.js';
import { ReferralFriendsService } from './modules/commerce/referrals/application/referral-friends.service.js';
import { DrizzleReferralFriendsRepository } from './modules/commerce/referrals/infrastructure/drizzle-referral-friends.repository.js';
import { ReportAccess } from './modules/commerce/reporting/application/report-access.js';
import { ReportingService } from './modules/commerce/reporting/application/reporting.service.js';
import { DrizzleReportingRepository } from './modules/commerce/reporting/infrastructure/drizzle-reporting.repository.js';
import { OperationsOverviewService } from './modules/commerce/reporting/application/operations-overview.service.js';
import { DrizzleOperationsOverviewRepository } from './modules/commerce/reporting/infrastructure/drizzle-operations-overview.repository.js';
import { DefaultReportExportWriter } from './infrastructure/export/report-export-writer.js';
import { DefaultAuditLogExportWriter } from './infrastructure/export/audit-log-export-writer.js';
import { DrizzleAuditLogReader } from './modules/platform/audit/infrastructure/drizzle-audit-log.reader.js';
import { AuditLogService } from './modules/platform/audit/application/audit-log.service.js';
import {
  IntlReportPeriodResolver,
  resolveReportPeriod,
} from './infrastructure/time/report-calendar.js';
import {
  PaymentOperationsService,
  type PaymentAttentionReader,
} from './modules/commerce/payments/application/payment-operations.service.js';
import { DrizzlePaymentAttentionReader } from './modules/commerce/payments/infrastructure/drizzle-payment-attention.reader.js';
import { GatewayHealthService } from './modules/commerce/payments/application/gateway-health.service.js';
import { DrizzleGatewayHealthReader } from './modules/commerce/payments/infrastructure/drizzle-gateway-health.reader.js';
import {
  DrizzleReferralCommissionRepository,
  DrizzleReferralRepository,
} from './modules/commerce/referrals/infrastructure/drizzle-referral.repository.js';
import { DrizzleResellerRepository } from './modules/commerce/resellers/infrastructure/drizzle-reseller.repository.js';
import { ResellerService } from './modules/commerce/resellers/application/reseller.service.js';
import { ResellerAdminService } from './modules/commerce/resellers/application/reseller-admin.service.js';
import { ResellerMinimumService } from './modules/commerce/resellers/application/reseller-minimum.service.js';
import { ResellerExpiryService } from './modules/commerce/resellers/application/reseller-expiry.service.js';
import { ResellerTierProgressionService } from './modules/commerce/resellers/application/reseller-tier-progression.service.js';
import { DrizzleResellerTierProgressionRepository } from './modules/commerce/resellers/infrastructure/drizzle-reseller-tier-progression.repository.js';
import { TenantMonthlyPeriods } from './infrastructure/time/monthly-period.js';
import { ResellerWebAccessService } from './modules/commerce/reseller-panel/application/reseller-web-access.service.js';
import { ResellerWebServicesService } from './modules/commerce/reseller-panel/application/reseller-web-services.service.js';
import { ResellerWebDashboardService } from './modules/commerce/reseller-panel/application/reseller-web-dashboard.service.js';
import { ResellerWebLoginRateLimiter } from './modules/commerce/reseller-panel/application/reseller-web-rate-limiter.js';
import { DrizzleResellerWebRepository } from './modules/commerce/reseller-panel/infrastructure/drizzle-reseller-web.repository.js';
import { DrizzleResellerSellingRepository } from './modules/commerce/reseller-panel/infrastructure/drizzle-reseller-selling.repository.js';
import { ResellerWebPurchaseService } from './modules/commerce/reseller-panel/application/reseller-web-purchase.service.js';
import { ResellerWebClientsService } from './modules/commerce/reseller-panel/application/reseller-web-clients.service.js';
import {
  ResellerWebDailyReportsService,
  localDate,
} from './modules/commerce/reseller-panel/application/reseller-web-daily-reports.service.js';
import { ResellerWebTrialsService } from './modules/commerce/reseller-panel/application/reseller-web-trials.service.js';
import { ResellerWebTierProgressService } from './modules/commerce/reseller-panel/application/reseller-web-tier-progress.service.js';
import { DrizzleAuditHistoryReader } from './modules/platform/audit/infrastructure/drizzle-audit-history.reader.js';
import { DrizzleDiscountRepository } from './modules/commerce/pricing/infrastructure/drizzle-discount.repository.js';
// Round N, C1: campaigns.
import { CampaignService } from './modules/commerce/campaigns/application/campaign.service.js';
import { CampaignScheduleLoop } from './modules/commerce/campaigns/application/campaign-schedule-loop.js';
import { DrizzleCampaignRepository } from './modules/commerce/campaigns/infrastructure/drizzle-campaign.repository.js';
import { IntlCampaignCalendar } from './modules/commerce/campaigns/infrastructure/intl-campaign-calendar.js';
import {
  DrizzleCashbackRuleRepository,
  DrizzleOrderCashbackRepository,
} from './modules/commerce/pricing/infrastructure/drizzle-cashback.repository.js';
import { DrizzleDiscountCodeCaptureRepository } from './modules/commerce/pricing/infrastructure/drizzle-discount-code-capture.repository.js';
import { DrizzleServiceRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service.repository.js';
import { DrizzleServiceOriginReader } from './modules/platform/legacy-invoice-archive/infrastructure/drizzle-service-origin.reader.js';
import {
  DrizzleServiceReminderRepository,
  DrizzleServiceReminderSnapshotReader,
} from './modules/commerce/provisioning/infrastructure/drizzle-service-reminder.repository.js';
import { ServiceReminderService } from './modules/commerce/provisioning/application/service-reminder.service.js';
import { PendingPaymentReminderService } from './modules/commerce/payments/application/pending-payment-reminder.service.js';
import { DrizzlePendingPaymentReminderRepository } from './modules/commerce/payments/infrastructure/drizzle-pending-payment-reminder.repository.js';
import { WalletLowBalanceService } from './modules/commerce/wallet/application/wallet-low-balance.service.js';
import { DrizzleWalletThresholdAlertRepository } from './modules/commerce/wallet/infrastructure/drizzle-wallet-threshold-alert.repository.js';
import {
  CUSTOMER_REMINDER_INTERVAL_MS,
  CustomerReminderLoop,
} from './modules/commerce/messaging/application/customer-reminder-loop.js';
import { DrizzleCustomerReminderFactsReader } from './modules/commerce/messaging/infrastructure/drizzle-customer-reminder-facts.reader.js';
// R2: the Telegram messages edited in place, and the renewal result's facts.
import { TelegramMessageStateService } from './modules/commerce/messaging/application/telegram-message-state.js';
import { DrizzleTelegramMessageStateRepository } from './modules/commerce/messaging/infrastructure/drizzle-telegram-message-state.repository.js';
import {
  TelegramMessageRetentionLoop,
  TELEGRAM_MESSAGE_RETENTION_BATCH,
  TELEGRAM_MESSAGE_RETENTION_INITIAL_DELAY_MS,
  TELEGRAM_MESSAGE_RETENTION_INTERVAL_MS,
  TELEGRAM_MESSAGE_RETENTION_MAX_BATCHES,
} from './modules/commerce/messaging/application/telegram-message-retention-loop.js';
import { DrizzleRenewalFactsReader } from './modules/commerce/messaging/infrastructure/drizzle-renewal-facts.reader.js';
import { WizardInvoiceScreens } from './surfaces/telegram/wizard-invoice-screens.js';
import { SettingsQuietHoursReader } from './modules/commerce/messaging/infrastructure/settings-quiet-hours.reader.js';
import {
  ServiceReminderLoop,
  SERVICE_REMINDER_INTERVAL_MS,
} from './modules/commerce/provisioning/application/service-reminder-loop.js';
import { serviceSecrets } from './infrastructure/crypto/service-secrets.js';
import { UsernameAllocator } from './modules/commerce/provisioning/application/username-allocator.js';
import { PanelUsernameLane } from './modules/commerce/provisioning/application/username-lane.js';
import { DrizzleServiceUsernameRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service-username.repository.js';
import type { PanelNamespaceRebinder } from './modules/platform/panels/application/ports.js';
import { DrizzleUsernameCaptureRepository } from './modules/commerce/provisioning/infrastructure/drizzle-username-capture.repository.js';
import { PgAutoDeleteDispatchLock } from './modules/commerce/provisioning/infrastructure/pg-auto-delete-dispatch-lock.js';
import { DrizzleOperationRepository } from './modules/commerce/provisioning/infrastructure/drizzle-operation.repository.js';
import { ProvisioningService } from './modules/commerce/provisioning/application/provisioning.service.js';
import { SubscriptionFileService } from './modules/commerce/provisioning/application/subscription-file.service.js';
import { I18N_CAPTION_TEXT } from './modules/commerce/messaging/infrastructure/caption-markup.js';
import {
  ServiceRefreshService,
  SERVICE_LIVE_CHECK_TIMEOUT_MS,
} from './modules/commerce/provisioning/application/service-refresh.service.js';
import { VpnAttachmentService } from './modules/commerce/provisioning/application/vpn-attachment.service.js';
import { DrizzleVpnAttachmentStore } from './modules/commerce/provisioning/infrastructure/drizzle-vpn-attachment.store.js';
import { VpnAttachmentPreviewService } from './modules/commerce/provisioning/application/vpn-attachment-preview.service.js';
import { DrizzlePanelSettingRepository } from './modules/control/settings/infrastructure/drizzle-panel-settings.repository.js';
import { systemContext } from '@nexa/contracts';
import { ServiceBlocksService } from './modules/commerce/provisioning/application/service-blocks.service.js';
import { RickpanelAdapter } from './modules/platform/providers/infrastructure/rickpanel.adapter.js';
import {
  PgBlockedCategoryLock,
  RICKPANEL_LOCK_CONNECTION_LIMIT,
} from './modules/platform/providers/infrastructure/pg-blocked-category-lock.js';
import { PanelSettingsResolver } from './modules/control/settings/application/panel-settings-resolver.js';
import { PanelSettingsService } from './modules/control/settings/application/panel-settings.service.js';
import {
  OperationCardEditor,
  type ServiceCardRenderer,
} from './modules/commerce/provisioning/application/operation-card.js';
import { DrizzleOperationCardRepository } from './modules/commerce/provisioning/infrastructure/drizzle-operation-card.repository.js';
import { ServiceTransferService } from './modules/commerce/provisioning/application/service-transfer.service.js';
import { ServiceAutoRenewService } from './modules/commerce/provisioning/application/service-auto-renew.service.js';
import { DrizzleServiceAutoRenewRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service-auto-renew.repository.js';
import { ServiceAutoDeleteService } from './modules/commerce/provisioning/application/service-auto-delete.service.js';
import { DrizzleHistoricalCleanupRepository } from './modules/commerce/provisioning/infrastructure/drizzle-historical-cleanup.repository.js';
import { DrizzleServiceAutoDeleteRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service-auto-delete.repository.js';
import { DrizzleUsageSnapshotRepository } from './modules/commerce/provisioning/infrastructure/drizzle-usage-snapshot.repository.js';
import { UsageSnapshotService } from './modules/commerce/provisioning/application/usage-snapshots.js';
import { DrizzleServiceTransferRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service-transfer.repository.js';
import { ServiceAdminService } from './modules/commerce/provisioning/application/service-admin.service.js';
import { GlobalSearchService } from './modules/commerce/global-search/application/global-search.service.js';
import {
  ListBackedCustomerSource,
  ListBackedOrderSource,
  ListBackedServiceSource,
  ListBackedPaymentSource,
  ListBackedTicketSource,
} from './modules/commerce/global-search/application/list-backed-sources.js';
import { ServiceGrantService } from './modules/commerce/provisioning/application/service-grant.service.js';
import { decideOperability } from './modules/commerce/provisioning/application/panel-operability.js';
import {
  PURCHASED_AS,
  ProvisionerService,
} from './modules/commerce/provisioning/application/provisioner.service.js';
import {
  ProvisionerLoop,
  PROVISIONER_TENANT_PARALLELISM,
} from './modules/commerce/provisioning/application/provisioner-loop.js';
import { DeliveryService } from './modules/commerce/provisioning/application/delivery.service.js';
import { PngQrCodeEncoder } from './infrastructure/qr/qr-png.js';
import {
  PngDeliveryQrRenderer,
  QrBackgroundContentCheck,
  probeQrTemplate,
} from './infrastructure/qr/qr-template.js';
import { CustomerCaptureService } from './modules/commerce/customers/application/customer-capture.service.js';
import { DrizzleCustomerCaptureRepository } from './modules/commerce/customers/infrastructure/drizzle-customer-capture.repository.js';
import { DrizzleCustomerCountersReader } from './modules/commerce/customers/infrastructure/drizzle-customer-counters.reader.js';
import {
  CustomerScreenComposer,
  serviceStateLabelKey,
} from './modules/commerce/messaging/application/customer-screens.js';
import { TELEGRAM_MESSAGE_MAX } from './modules/commerce/messaging/application/message-split.js';
import { WalletTopupFlowService } from './modules/commerce/payments/application/wallet-topup-flow.service.js';
import { parseCustomerAmount } from './modules/commerce/payments/domain/customer-amount.js';
import { composeFaqScreen } from './modules/control/support/application/faq-screen.js';
import { CustomerNotificationService } from './modules/commerce/messaging/application/customer-notification.service.js';
import { orderScreenSettleMs } from './modules/commerce/messaging/application/order-screen-answer.js';
import { orderEndScreen } from './modules/commerce/messaging/application/order-end-screen.js';
import {
  CustomerNotificationLoop,
  CUSTOMER_NOTIFICATION_INTERVAL_MS,
} from './modules/commerce/messaging/application/customer-notification-loop.js';
import {
  DrizzleReminderRaiseCounter,
  DrizzleReminderRateWindowStore,
} from './modules/commerce/messaging/infrastructure/drizzle-reminder-rate-window.store.js';
import { DrizzleCustomerNotificationRepository } from './modules/commerce/messaging/infrastructure/drizzle-customer-notification.repository.js';
import { CustomerNotifier } from './modules/commerce/messaging/application/customer-notifier.js';
import { OperationOutcomeAnnouncer } from './modules/commerce/messaging/application/operation-outcome-announcer.js';
import { DrizzleNotificationSubjectReader } from './modules/commerce/messaging/infrastructure/drizzle-notification-subject.reader.js';
import { BotRuntime } from './surfaces/telegram/bot-runtime.js';
import type { BotRuntimeDeps } from './surfaces/telegram/bot-runtime.js';
import { I18nTemplateCatalogue } from './modules/control/templates/infrastructure/i18n-template-catalogue.js';
import { CachedTenantPresentationReader } from './modules/control/templates/infrastructure/cached-tenant-presentation.reader.js';
import { TemplateManagementService } from './modules/control/templates/application/template-management.service.js';
import { DrizzleNotificationRepository } from './modules/control/notifications/infrastructure/drizzle-notification.repository.js';
import { NotificationService } from './modules/control/notifications/application/notification.service.js';
import { UndeliverableOrderRefunder } from './modules/commerce/orders/application/undeliverable-order-refunder.js';
import { NotificationDispatcher } from './modules/control/notifications/application/notification-dispatcher.js';
import { NotifyingOperationalEventRecorder } from './modules/control/notifications/application/operational-event-projector.js';
import { BusinessConnectionService } from './modules/commerce/business-chats/application/business-connection.service.js';
import { BusinessTransport } from './modules/commerce/business-chats/application/business-transport.js';
import { DrizzleBusinessConnectionRepository } from './modules/commerce/business-chats/infrastructure/drizzle-business-connection.repository.js';
import { TelegramBusinessGateway } from './modules/commerce/business-chats/infrastructure/telegram-business.gateway.js';
import type { SupportAiProvider } from '@nexa/contracts';
import {
  isPaymentStatusProof,
  paymentDispatchProofCutoff,
  readPaymentDispatchProof,
} from './modules/control/support-ai/domain/payment-dispatch-proof.js';
import { SupportAiChain } from './modules/control/support-ai/application/support-ai-chain.js';
import { SupportAiBudgetAttemptService } from './modules/control/support-ai/application/support-ai-budget-attempt.service.js';
import { SupportAiRuntimeBudget } from './modules/control/support-ai/application/support-ai-runtime-budget.js';
import { DrizzleSupportAiBudgetRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-budget.repository.js';
import { SupportAiAttemptCapacity } from './modules/control/support-ai/application/support-ai-attempt-capacity.js';
import { DrizzleSupportAiSlotRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-slot.repository.js';
import { SupportAssistService } from './modules/control/support-ai/application/support-assist.service.js';
import {
  SupportAutoEnqueuer,
  SupportAutoReplyService,
} from './modules/control/support-ai/application/support-auto-reply.service.js';
import { SupportHandoffContext } from './modules/control/support-ai/application/support-handoff-context.js';
import { SupportAiCallbackService } from './modules/control/support-ai/application/support-ai-callback.service.js';
import {
  DrizzleSupportAiToolReader,
  SettingsSupportAiToolSettings,
} from './modules/control/support-ai/infrastructure/drizzle-support-ai-tools.reader.js';
import { BusinessEscalationService } from './modules/commerce/business-chats/application/business-escalation.service.js';
import {
  AssistantLoop,
  ASSISTANT_INTERVAL_MS,
} from './modules/control/support-ai/application/assistant-loop.js';
import {
  SUPPORT_ASSISTANT_WATCH_INTERVAL_MS,
  SupportAssistantLiveness,
  SupportAssistantWatch,
  SupportAssistantWatchLoop,
} from './modules/control/support-ai/application/assistant-watch.js';
import { DrizzleSupportAiJobRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-job.repository.js';
import { DrizzleSupportTroubleshootingRepository } from './modules/control/support-ai/infrastructure/drizzle-support-troubleshooting.repository.js';
import { DrizzleSupportAiImageNoteRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-image-note.repository.js';
import { DrizzleSupportTicketImageNotes } from './modules/control/support-ai/infrastructure/drizzle-support-ticket-image-notes.repository.js';
import { TelegramSupportImageSource } from './modules/control/support-ai/infrastructure/telegram-support-image-source.js';
import { SupportImageReviewService } from './modules/control/support-ai/application/support-image-review.service.js';
import { DrizzleSupportImageReviewRepository } from './modules/control/support-ai/infrastructure/drizzle-support-image-review.repository.js';
import { ReviewedSupportMediaAuthority } from './modules/control/support-ai/application/reviewed-support-media.js';
import { TbSupportContextSource } from './modules/control/support-ai/infrastructure/support-context-source.js';
import { SupportAnalyticsService } from './modules/control/support-ai/application/support-analytics.service.js';
import { SupportInsightsService } from './modules/control/support-ai/application/support-insights.service.js';
import { SupportTestConsoleService } from './modules/control/support-ai/application/support-test-console.service.js';
import { DrizzleSupportInsightsReader } from './modules/control/support-ai/infrastructure/drizzle-support-insights.reader.js';
import { DrizzleSupportKnowledgeEffectivenessReader } from './modules/control/support-ai/infrastructure/drizzle-support-knowledge-effectiveness.reader.js';
import { DrizzleSupportAnalyticsReader } from './modules/control/support-ai/infrastructure/drizzle-support-analytics.reader.js';
import { SupportHandoffQualityService } from './modules/control/support-ai/application/support-handoff-quality.service.js';
import { DrizzleBusinessHandoffQualityRepository } from './modules/control/support-ai/infrastructure/drizzle-business-handoff-quality.repository.js';
import { DrizzleTicketHandoffQualityRepository } from './modules/control/support-ai/infrastructure/drizzle-ticket-handoff-quality.repository.js';
import { SupportAiPricingService } from './modules/control/support-ai/application/support-ai-pricing.service.js';
import { DrizzleSupportAiPriceRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai-price.repository.js';
import { SupportAiConfigService } from './modules/control/support-ai/application/support-ai-config.service.js';
import type { SupportAiAdapter } from './modules/control/support-ai/application/ports.js';
import {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiCredentialStore,
  DrizzleSupportAiRunRecorder,
} from './modules/control/support-ai/infrastructure/drizzle-support-ai.repository.js';
import { OpenAiAdapter } from './infrastructure/ai/openai-adapter.js';
import { GeminiAdapter } from './infrastructure/ai/gemini-adapter.js';
import { AnthropicAdapter } from './infrastructure/ai/anthropic-adapter.js';
import { ZaiAdapter } from './infrastructure/ai/zai-adapter.js';
import { BusinessConversationService } from './modules/commerce/business-chats/application/business-conversation.service.js';
import {
  BusinessOutboundService,
  FOLLOWUP_KEY_PREFIX,
} from './modules/commerce/business-chats/application/business-outbound.service.js';
import {
  BUSINESS_OUTBOUND_INTERVAL_MS,
  BusinessOutboundLoop,
} from './modules/commerce/business-chats/application/business-outbound-loop.js';
import {
  DrizzleBusinessConversationRepository,
  DrizzleBusinessEscalationRepository,
  DrizzleBusinessCustomerLookup,
  DrizzleBusinessMessageRepository,
  DrizzleBusinessOutboundRepository,
} from './modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository.js';
// WP-A4: the Telegram operations log group.
import {
  OpsGroupRouter,
  OpsGroupService,
} from './modules/control/ops-group/application/ops-group.service.js';
import {
  OPS_GROUP_MAINTAIN_INTERVAL_MS,
  OpsGroupMaintainer,
} from './modules/control/ops-group/application/ops-group-maintainer.js';
import { OpsTopicProvisioner } from './modules/control/ops-group/application/topic-provisioner.js';
import { DrizzleOpsGroupRepository } from './modules/control/ops-group/infrastructure/drizzle-ops-group.repository.js';
// Premium UI: appearance slots, the messenger's decoration reader and the page's service.
import {
  CachedAppearanceReader,
  DrizzleAppearanceRepository,
} from './modules/control/appearance/infrastructure/drizzle-appearance.repository.js';
import { AppearanceService } from './modules/control/appearance/application/appearance.service.js';
import {
  OpsGroupBotSource,
  TelegramOpsGroup,
} from './modules/control/ops-group/infrastructure/telegram-ops-group.js';
import { TelegramNotificationTransport } from './modules/control/notifications/infrastructure/telegram-transport.js';
import { RecordingTransport } from './modules/control/notifications/infrastructure/recording-transport.js';
import type { NotificationTransport } from './modules/control/notifications/application/ports.js';
import { MiniAppSessionService } from './modules/commerce/miniapp/application/miniapp-session.service.js';
import { MiniAppReceiptService } from './modules/commerce/miniapp/application/miniapp-receipt.service.js';
import { TonPaysV2CustomerService } from './modules/commerce/miniapp/application/tonpays-v2-customer.service.js';
import { MiniAppRenewalReceiptService } from './modules/commerce/miniapp/application/miniapp-renewal-receipt.service.js';
import { MiniAppStarsInvoiceService } from './modules/commerce/miniapp/application/miniapp-stars-invoice.service.js';
import { TelegramStarsInvoiceLinkCreator } from './modules/commerce/miniapp/infrastructure/telegram-stars-invoice-link.js';
import { MiniAppRateLimiter } from './modules/commerce/miniapp/application/miniapp-rate-limiter.js';
import { NotificationCentreService } from './modules/commerce/miniapp/application/notification-centre.service.js';
import { DrizzleNotificationCentreRepository } from './modules/commerce/miniapp/infrastructure/drizzle-notification-centre.repository.js';
import { CheckoutService } from './modules/commerce/checkout/application/checkout.service.js';
import { DrizzleMiniAppSessionRepository } from './modules/commerce/miniapp/infrastructure/drizzle-miniapp-session.repository.js';
import { TelegramReceiptUploader } from './modules/commerce/miniapp/infrastructure/telegram-receipt-uploader.js';
// Phase 6A PR-2: capacity guards.
import { CapacityLimitResolver } from './modules/platform/capacity/application/capacity-limit-resolver.js';
import { CapacityLimitsService } from './modules/platform/capacity/application/capacity-limits.service.js';
import { LimitPressureReporter } from './modules/platform/capacity/application/limit-pressure.js';
import {
  BOT_UPDATE_MAX_WAIT_MS,
  BOT_UPDATE_QUEUE_MAX,
  BotTurnGuard,
} from './modules/platform/capacity/application/bot-turn-guard.js';
import { NewCustomerGate } from './modules/platform/capacity/application/new-customer-gate.js';
import { HeavyJobGate } from './modules/platform/capacity/application/heavy-job-gate.js';
import { CapacityMonitor } from './modules/platform/capacity/application/capacity-monitor.js';
// Phase 6A PR-3: the creator panel.
import { buildHosting } from './modules/platform/hosting/infrastructure/build-hosting.js';
import { buildHostedBackups } from './modules/platform/hosting/infrastructure/build-hosted-backups.js';
import { buildDataExport } from './modules/platform/data-export/infrastructure/build-data-export.js';
import type { DataExportService } from './modules/platform/data-export/application/data-export.service.js';
import type { DataExportRunner } from './modules/platform/data-export/application/data-export.runner.js';
import {
  buildHostedActivation,
  reservedHostsOf,
} from './modules/platform/hosting/infrastructure/build-hosted-activation.js';
import { ResellerBotFeeService } from './modules/commerce/reseller-bots/application/reseller-bot-fee.service.js';
import { ResellerBotRequestService } from './modules/commerce/reseller-bots/application/reseller-bot-request.service.js';
import { DrizzleResellerBotRepository } from './modules/commerce/reseller-bots/infrastructure/drizzle-reseller-bot.repository.js';
import type { HostedActivationService } from './modules/platform/hosting/application/hosted-activation.service.js';
import type { HostedOwnerActivationService } from './modules/platform/hosting/application/hosted-owner-activation.service.js';
import { HostingEnterService } from './modules/platform/hosting/application/hosting-enter.service.js';
import { DrizzleHostingEnterRepository } from './modules/platform/hosting/infrastructure/drizzle-hosting-enter.repository.js';
import { DrizzleHostedActivationRepository } from './modules/platform/hosting/infrastructure/drizzle-hosted-activation.repository.js';
import type {
  HostedDnsResolver,
  HostedTlsProbe,
} from './modules/platform/hosting/application/activation-ports.js';
import type { HostingSectionService } from './modules/platform/hosting/application/hosting-section.service.js';
import type { HostingService } from './modules/platform/hosting/application/hosting.service.js';
import type { HostedBotExpiryService } from './modules/platform/hosting/application/hosted-bot-expiry.service.js';
import {
  CAPACITY_MONITOR_INTERVAL_MS,
  CapacityMonitorLoop,
} from './modules/platform/capacity/application/capacity-monitor-loop.js';
import { KeyedConcurrencyLimiter } from './modules/platform/capacity/domain/keyed-limiter.js';
import {
  NIGHTLY_REPORT_SPREAD_MS,
  SCHEDULE_PURPOSES,
  scheduleOffsetMs,
} from './modules/platform/capacity/domain/schedule-offset.js';
import { PoolShare } from './modules/platform/capacity/infrastructure/pool-share.js';
import {
  DrizzleCapacityLimitRepository,
  DrizzleHeavyJobQueueRepository,
} from './modules/platform/capacity/infrastructure/drizzle-capacity.repository.js';
import {
  InstallationOwnerOpsLog,
  ProcSystemProbe,
} from './modules/platform/capacity/infrastructure/system-probe.js';

/**
 * The composition root.
 *
 * Ports are declared in `@nexa/contracts` and in each module's application
 * layer; adapters live in infrastructure. This is the single place they are
 * bound together, which is what keeps the dependency-inversion rule real rather
 * than aspirational — nothing else in the codebase constructs an adapter.
 */

/**
 * Which entrypoint of the SAME image this process is.
 *
 * Not three images and not a flag that turns a subsystem on inside another
 * process: one module graph, three `main` files, and the container's `command`
 * chooses. `monitor` earns its own role because unattended outbound calls to
 * an operator's panels must not share an event loop with the webhook — a slow
 * panel would then be a slow Telegram response — and must not be woken by a
 * request at all.
 */
/**
 * The process roles, one entrypoint each, one module graph.
 *
 * `recovery` is the fourth and it is not the worker, deliberately. A restore
 * QUIESCES the outbox relay and the notification dispatcher, and a loop that
 * shares an event loop with the things it is shutting down has to reason about
 * its own shutdown — which is the one place that reasoning must be simple,
 * because it is the place that renames the production database. ADR-0028.
 */
/**
 * Which `main` this process is running.
 *
 * `provisioner` is the fifth, and it exists for the same reason `monitor` does not
 * live inside `worker`: its calls are outbound HTTPS to somebody else's machine with a
 * timeout measured in seconds. It is separate from `monitor` for the mirror of that
 * argument — the monitor's own comment says a monitor stuck on a hanging panel would
 * delay notification delivery, and a customer waiting for the configuration they paid
 * for must not queue behind a sweep of every panel in the installation.
 */
/*
 * `migration` is the seventh: the Mirza `.nxpkg` Fresh Migration lane
 * (`docs/legacy-migration/nxpkg-importer.md` §4). Its own role for the recovery role's reason —
 * a long job that writes a whole tenant's customers must not share an event loop with the
 * webhook or the outbox, and no HTTP request may run it.
 */
export type ProcessRole =
  'api' | 'worker' | 'monitor' | 'recovery' | 'provisioner' | 'assistant' | 'migration';

/** How the importer's read-only RickPanel inventory walks a panel. */
export interface LegacyInventoryOptions {
  readonly inventoryPageSize?: number;
  /** Double walks per panel read (one when absent; the Web Admin asks `INVENTORY_READ_ATTEMPTS`). */
  readonly inventoryAttempts?: number;
  /** A seam for the pause between attempts (tests); the real one waits. */
  readonly inventorySleep?: (ms: number) => Promise<void>;
  /** The executor step's signal: a lost lease ends an inventory read before another attempt. */
  readonly inventorySignal?: AbortSignal;
  /** Overrides `RICKPANEL_INVENTORY_REQUEST_INTERVAL_MS` for this importer (tests). */
  readonly inventoryRequestIntervalMs?: number;
  /**
   * Per-name resolution of a panel that is not one complete snapshot (a live panel that keeps
   * selling): the Web Admin's `.nxpkg` importer only. Absent: the read is exactly as before.
   */
  readonly inventoryTargeted?: boolean;
  readonly inventoryBackground?: boolean;
  readonly inventoryBeforeRequest?: (assertReady: () => void) => Promise<void>;
}

/** What the mini-app surface is handed beyond the shared services (Round 9, C5). */
export interface MiniAppSurfaceDeps {
  readonly sessions: MiniAppSessionService;
  readonly rateLimit: MiniAppRateLimiter;
  readonly receipts: MiniAppReceiptService;
  readonly renewals: MiniAppRenewalReceiptService;
  /** Round 11, B1: the customer's notification centre (feature `notification_centre`). */
  readonly notificationCentre: NotificationCentreService;
  readonly checkout: CheckoutService;
  readonly paymentMethodAppearancesFor: (scope: TenantContext) => Promise<PaymentMethodAppearances>;
  /** R11 B5: Telegram Stars paid inside the mini app (`openInvoice`). */
  readonly starsInvoice: MiniAppStarsInvoiceService;
  readonly topup: WalletTopupFlowService;
  readonly productDisplay: {
    displayFor(
      scope: TenantContext,
      productId: ProductId | null,
    ): Promise<(ProductDisplay & { readonly description: string | null }) | null>;
  };
  readonly purchaseTitle: (scope: TenantContext, orderId: OrderId) => Promise<string | null>;
  readonly purchaseTitles: (
    scope: TenantContext,
    orderIds: readonly OrderId[],
  ) => Promise<ReadonlyMap<string, string>>;
  /**
   * A platform's own connection guide (`bot.tutorial.<platform>`), the tenant's template, for
   * a platform with no app configured — what the bot shows then. Rendered here, the composition
   * root, as the bot's guide is rendered by the messenger: a surface holds no resolver.
   */
  readonly tutorialText: (scope: TenantContext, key: TemplateKey) => Promise<string>;
}

export interface Container {
  readonly config: AppConfig;
  /**
   * The panel sales gate and the capacity repository, exposed for the same
   * reason `uow` and `tenants` are: a test that must drive two tenants builds
   * the service itself, and it has to be given the SAME collaborators
   * production uses or it proves nothing about production.
   */
  readonly panelSales: PanelSalesGate;
  readonly panelCapacity: DrizzlePanelCapacityRepository;
  readonly paymentExpirySweep: PaymentExpiryService;
  /**
   * The username reservation lane.
   *
   * Exposed because a test that builds its own `PaymentExpiryService` — the two-tenant
   * isolation cases in `payments.test.ts` do — still needs the real lane, and a second
   * `PanelUsernameLane` wired by hand would be a second answer to what a hold is.
   */
  readonly usernameLane: PanelUsernameLane;
  /**
   * The same repository, as the narrow port `PanelService` takes.
   *
   * Exposed so a test building its own `PanelService` wires the REAL rebinder rather
   * than a stub — a stub here would let a panel move without its holds and the suite
   * would not notice, which is the defect this port exists for.
   */
  readonly usernameNamespace: PanelNamespaceRebinder;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly cipher: SecretCipher;
  readonly translator: Translator;
  readonly database: DatabaseHandle;
  readonly redis: RedisHandle;
  readonly uow: DrizzleUnitOfWork;
  readonly tenants: DrizzleTenantRepository;
  readonly botInstances: DrizzleBotInstanceRepository;
  readonly outbox: OutboxWriter;
  readonly relay: OutboxRelay;
  /**
   * The readiness computation, in the application layer.
   *
   * Surfaces ask this; they do not ask the database, the cache or the relay.
   * See `ReadinessService` and `check-boundaries.sh`.
   */
  readonly readiness: ReadinessService;
  readonly throttleSweeper: RetentionSweeper;
  readonly sessionSweeper: RetentionSweeper;
  readonly backupRunSweeper: RetentionSweeper;
  /**
   * Archive-file retention, the plaintext-debris sweep, and the disk-space and
   * overdue conditions (E5). Constructed in every role, started in the worker.
   */
  readonly backupHousekeeping: BackupHousekeeping;
  /**
   * Phase 6B PR-2 (ADR-0039 § 7): hosted-bot backups — the owner's per-bot schedule,
   * password and archives in «میزبانی‌ها», the tenant archive and restore services over
   * PR-1's engine, and the worker's loop (started in the worker only).
   */
  readonly hostedBackups: ReturnType<typeof buildHostedBackups>['hostedBackups'];
  readonly hostedBackupLoop: ReturnType<typeof buildHostedBackups>['hostedBackupLoop'];
  readonly tenantArchives: ReturnType<typeof buildHostedBackups>['tenantArchives'];
  readonly tenantRestores: ReturnType<typeof buildHostedBackups>['tenantRestores'];
  readonly tenantRestoreRequests: ReturnType<typeof buildHostedBackups>['tenantRestoreRequests'];
  readonly tenantRestoreAdmin: ReturnType<typeof buildHostedBackups>['tenantRestoreAdmin'];
  /**
   * Round 8 (B1): removes what killed backup runs left in their directories. Inside every
   * run, and once at worker start.
   */
  readonly backupOrphanSweep: BackupOrphanSweep;
  readonly recoveryRequestSweeper: RetentionSweeper;
  /** E3: published outbox history and interactive idempotency keys. */
  readonly outboxRetentionSweeper: RetentionSweeper;
  readonly idempotencyRetentionSweeper: RetentionSweeper;
  /** R11 B1: clears the stored words of delivered customer messages after their retention. */
  readonly notificationTextRetentionSweeper: RetentionSweeper;
  /** HF-A7: clears support's reply files Telegram never took, after their retention. */
  readonly ticketReplyFileSweeper: RetentionSweeper;
  /** Phase A2: clears direct-message files Telegram never took, after their retention. */
  readonly directMessageFileSweeper: RetentionSweeper;
  /**
   * The lane that expires unpaid payments and the orders they were against.
   *
   * Started by the WORKER only. Nothing here dials anything, so it does not belong
   * beside the provisioner, whose whole reason for being a separate role is that a
   * wedged panel must not delay work that needs no panel.
   */
  readonly paymentExpiryLoop: PaymentExpiryLoop;
  /**
   * The external-gateway lane (WP11A): its reads and webhook hints serve the API and the
   * Telegram surface; its loop is started by the worker only.
   */
  readonly gatewayPayments: GatewayPaymentService;
  readonly tonPaysV2CallbackIngress: TonPaysV2CallbackIngress;
  readonly tonPaysV2Customer: TonPaysV2CustomerService;
  /** TonPays Telegram: the customer's card-change and receipt commands (database writes). */
  readonly gatewayReceiptCaptures: GatewayReceiptCaptureService;
  readonly gatewayPaymentLoop: GatewayPaymentLoop;
  /** The digital shop's lane (`PaymentLane`), beside the VPN shop's and never mixed with it. */
  readonly digitalPaymentService: PaymentService;
  readonly digitalGatewayPayments: GatewayPaymentService;
  readonly digitalGatewayPaymentLoop: GatewayPaymentLoop;
  readonly digitalReceipts: ReceiptService;
  readonly digitalTonPaysV2Callback: {
    receive(
      scope: TenantContext,
      request: Parameters<TonPaysV2CallbackIngress['receive']>[2],
    ): ReturnType<TonPaysV2CallbackIngress['receive']>;
  };
  readonly digitalShop: DigitalShopService;
  readonly digitalStarsAttempts: Pick<GatewayPaymentService, 'attemptFor'>;
  readonly digitalStarsInvoice: MiniAppStarsInvoiceService;
  readonly digitalReceiptUploads: MiniAppReceiptService;
  readonly digitalProviderReceipts: DigitalProviderReceiptService;
  readonly digitalRefundDesk: DigitalRefundDeskService;
  /** The periods of timed digital products, and their reminders. */
  readonly digitalSubscriptions: DigitalSubscriptionService;
  /** A warranty request, as a support ticket about its order. */
  readonly digitalWarrantyTickets: DigitalWarrantyTicketService;
  readonly digitalWebCheckout: DigitalWebCheckoutService;
  readonly digitalRefundOperator: DigitalRefundOperatorService;
  readonly manualFulfillment: ManualFulfillmentService;
  readonly supplierRehearsal: SupplierRehearsalService;
  readonly supplierRehearsalLoop: SupplierRehearsalLoop;
  readonly supplierPurchases: SupplierPurchasesService;
  readonly digitalRefundReconciliationLoop: DigitalRefundReconciliationLoop;
  /** Package FX: the central exchange rate, and the worker's lane that keeps it fresh. */
  readonly fx: FxService;
  readonly fxRefreshLoop: FxRefreshLoop;
  /**
   * Telegram Stars' two payment updates (Package A), answered by the webhook before the
   * customer turn: pre-checkout, and the recording and settling of `successful_payment`.
   */
  readonly starsPayments: StarsPaymentService;
  /**
   * The lane that warns a customer before their service runs out of days or traffic.
   *
   * Started by the WORKER only, for the reason above it: both halves read columns this
   * installation already maintains and neither dials a panel.
   */
  readonly serviceReminderLoop: ServiceReminderLoop;
  /** Round 4 PR-D: the nightly reports (L27-L30), posted to the REPORTS topic. */
  readonly nightlyReportLoop: NightlyReportLoop;
  readonly supportSessionOutcomeLoop: SupportSessionOutcomeLoop;
  /** The sweep itself, so a test runs one pass instead of starting a timer. */
  readonly serviceReminderSweep: ServiceReminderService;
  /**
   * WP-A9: the timer for the pending-payment and wallet low-balance reminders. Started by
   * the WORKER only, like the service reminder loop, and for the same reason.
   */
  readonly customerReminderLoop: CustomerReminderLoop;
  /** WP-A9: the two sweeps it drives, so a test runs one pass instead of a timer. */
  readonly pendingPaymentReminderSweep: PendingPaymentReminderService;
  readonly walletLowBalanceSweep: WalletLowBalanceService;
  /**
   * The customer notification lane's timer.
   *
   * In EVERY role's container and started only by `main.worker.ts`, for the reason the
   * comment above `paymentExpiryLoop` gives: a member that exists in one role's
   * container and not another's is a member whose absence is discovered at runtime.
   */
  readonly customerNotificationLoop: CustomerNotificationLoop;
  /**
   * R2 (items 3–5): the Telegram messages edited in place — the state, and the invoice screens
   * the gateway worker edits. Exposed so a test drives the SAME instances the roles use.
   */
  readonly telegramMessageState: TelegramMessageStateService;
  readonly wizardScreens: WizardInvoiceScreens;
  /** Retention for the two tables above (`docs/telegram-retention.md`); the worker starts it. */
  readonly telegramMessageRetentionLoop: TelegramMessageRetentionLoop;
  /** The lane's repository, shared so producers enqueue through the same object. */
  readonly customerNotifications: DrizzleCustomerNotificationRepository;
  /** HF-A9: the quiet window the lane defers reminders by — the instance it is given. */
  readonly reminderQuietHours: SettingsQuietHoursReader;
  /** R5A-2 item 5: the emergency switch, as the worker's lane reads it. */
  readonly automatedNoticesPaused: (scope: TenantContext) => Promise<boolean>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  /**
   * The recorder WITHOUT the notification projection.
   *
   * Exposed because two collaborators must not go through the façade: the
   * settings resolver the projection itself reads, and the dispatcher that
   * drains the queue the projection writes into. Both would otherwise be
   * producers of the work they consume.
   */
  readonly opsLogWriter: OperationalEventRecorder;
  readonly idempotency: IdempotencyStore;
  readonly guard: PermissionGuard;
  readonly hasher: PasswordHasher;
  readonly admins: DrizzleAdminRepository;
  readonly roles: DrizzleRoleRepository;
  readonly sessions: DrizzleSessionRepository;
  readonly loginThrottle: DrizzleLoginThrottleRepository;
  readonly auth: AuthenticationService;
  /**
   * Phase 6A D0: the installation owner's security alerts (`auth.login_new_ip`,
   * `access.data_exported`, `access.bulk_read`), recorded only in the installation tenant's
   * scope so they reach the owner's operations group and never a hosted tenant's.
   */
  readonly ownerAlerts: OwnerSecurityAlerts;
  readonly adminManagement: AdminManagementService;
  /** Phase D2: an administrator's own second factor, sessions and history; owner recovery. */
  readonly accountSecurity: AccountSecurityService;
  readonly secondFactors: DrizzleSecondFactorRepository;
  readonly loginChallenges: DrizzleLoginChallengeRepository;
  /**
   * The Telegram admin seam (Phase 5T): a binding resolved to the SAME administrator
   * identity the Web Admin authenticates, with no second role model behind it.
   */
  readonly telegramAdmins: TelegramAdminService;
  readonly bootstrapOwner: BootstrapOwnerService;
  /**
   * The fresh-install Telegram bootstrap. A CLI provisioning step like
   * `bootstrapOwner`, and fenced the same way: `check-boundaries.sh` fails the
   * build if a surface reaches either.
   */
  readonly bootstrapBot: BotBootstrapService;
  /**
   * The primary tenant this installation serves.
   *
   * Resolved once at boot rather than taken from a request: one install serves
   * one customer (ADR-0001), and a caller-supplied tenant id on the login
   * surface would let anyone choose which tenant to attack. Null until a tenant
   * is provisioned, which the login surface reports as a configuration error
   * rather than authenticating against nothing.
   */
  readonly installationTenantId: TenantId | null;
  /** Phase 6A PR-2: the owner's per-bot capacity limits (owner-only admin service). */
  readonly capacityLimits: CapacityLimitsService;
  /** Phase 6A PR-2: the per-bot limits as the hot paths read them (cached). */
  readonly capacityResolver: CapacityLimitResolver;
  /** Phase 6A PR-2: a customer turn inside its bot's fair share (webhook). */
  readonly botTurnGuard: BotTurnGuard;
  /** Phase 6A PR-2: the one installation-wide heavy-job queue. */
  readonly heavyJobs: HeavyJobGate;
  /** Phase 6A PR-2: the owner's disk, memory and worker-lag alerts (worker loop). */
  readonly capacityMonitorLoop: CapacityMonitorLoop;
  /** Phase 6A PR-3: the creator panel (owner only, behind its own second factor). */
  readonly hostingSection: HostingSectionService;
  /** Phase 6B PR-3: the open data export (`data.export`, and «میزبانی‌ها» for the host). */
  readonly dataExport: DataExportService;
  /** Phase 6B PR-3: its worker loop, started in the worker role. */
  readonly dataExportRunner: DataExportRunner;
  readonly hostedActivation: HostedActivationService;
  readonly hostedOwnerActivation: HostedOwnerActivationService;
  /** Phase 6B «ورود به پنل»: mint (the owner, fresh code) and redeem (the hosted domain). */
  readonly hostingEnter: HostingEnterService;
  readonly hosting: HostingService;
  readonly hostedBotExpiry: HostedBotExpiryService;
  /**
   * Reseller-phase PR-6: a reseller's dedicated bot — the request (both sides, the reseller
   * panel's controller included) and the monthly fee's renewal job.
   */
  readonly resellerBots: ResellerBotRequestService;
  readonly resellerBotFees: ResellerBotFeeService;
  /**
   * Sets the role's installation tenant and records its kind with the tenant guard, at the
   * moment the scope is set (PR #411). `kind` is the resolved tenant's own kind; omitted, it
   * is recorded as UNKNOWN, and a tenant of unknown kind that vanishes fails closed.
   */
  setInstallationTenant(tenantId: TenantId | null, kind?: TenantKind | null): void;
  readonly recordPing: RecordPingService;
  /**
   * Phase 4 — the customer-facing commerce lane.
   *
   * `botRuntime` is the only thing the Telegram surface needs: it owns the order of
   * operations (commit the state change, then reply outside the transaction) so a
   * controller cannot get it wrong.
   */
  readonly customers: CustomerService;
  /** Customer 360 (§11.4): the per-customer controls an operator sets. */
  readonly customerControls: CustomerControlService;
  /** Program §8: operator-only customer notes and tags. Never held by a customer surface. */
  readonly customerCrm: CustomerCrmService;
  /** Customer 360 (§11.7, §11.10): exact aggregates and the management timeline. */
  readonly customerInsights: CustomerInsightService;
  /** One customer's VPN and digital purchases together. */
  readonly customerPurchases: CustomerPurchasesService;
  /** Customer 360 (§11.5): moving a customer's holdings to another Telegram identity. */
  readonly customerAccountTransfers: CustomerAccountTransferService;
  /** Phase A2: «ارسال پیام» — one operator-written message to one customer. */
  readonly customerDirectMessages: CustomerDirectMessageService;
  /** Customer 360 (§11.6): an operator's order for a customer, through the customer's path. */
  readonly manualOrders: ManualOrderService;
  readonly vpnAttachmentPreview: VpnAttachmentPreviewService;
  /** Customer 360: attach an account that already exists on the panel. No money, no panel write. */
  readonly vpnAttachments: VpnAttachmentService;
  /** Customer 360 (§11.4): suspend or resume all of one customer's configurations. */
  readonly customerServicesToggle: CustomerServicesToggleService;
  readonly products: ProductService;
  /** «ارسال توضیح از تلگرام»: the Web Admin's capture request and the bot's reading of it. */
  readonly productDescriptionCapture: ProductDescriptionCaptureService;
  /**
   * Program Item 14: hidden legacy product shapes and their current tariff. Migration
   * prerequisites only — no surface calls it yet (P6/P7 are on hold).
   */
  readonly legacyProducts: LegacyProductService;
  /**
   * Mirza migration PR2: the legacy product review (`docs/legacy-product-review-design.md`).
   * The Web Admin reads and decides under `legacy.products.*`; the CLI ingest and export run
   * under `maintenance.run`. Never a price, a panel or a sale.
   */
  readonly legacyProductReviews: LegacyProductReviewService;
  /** Mirza PR3: the append-only legacy invoice archive (Web Admin reads; CLI ingest steps). */
  readonly legacyInvoiceArchive: LegacyInvoiceArchiveService;
  /**
   * Mirza `.nxpkg` importer (design §5): the append-only history archive. The ingest is the
   * migration role's SYSTEM_JOB step (`maintenance.run`); the read is Customer 360's card
   * (`users.view` + `legacy.history.view`). Neither touches money, orders, services or roles.
   */
  readonly legacyHistoryIngest: LegacyHistoryIngest;
  /**
   * legacy-materialize: the one-time Mirza import's catalogue steps — products (with their
   * categories), resellers and discount codes — each a `MaterializeStep` the coordinator runs.
   */
  readonly legacyMaterializeCatalog: {
    readonly products: ProductsMaterializeStep;
    readonly resellers: ResellersMaterializeStep;
    readonly discounts: DiscountsMaterializeStep;
  };
  readonly legacyHistoryRead: LegacyHistoryReadService;
  readonly legacyRecordsRead: LegacyRecordsReadService;
  // legacy-materialize: history steps. Order: payments, wallet history, tickets, referrals, discount usage.
  readonly legacyMaterializeHistory: {
    readonly payments: MaterializeStep;
    readonly walletHistory: MaterializeStep;
    readonly tickets: MaterializeStep;
    readonly referrals: MaterializeStep;
    readonly discountUsage: MaterializeStep;
  };
  /** Mirza money history beside the opening figure, and the tenant-wide report (read only). */
  readonly legacyMoneyHistory: LegacyMoneyHistoryService;
  /**
   * Mirza PR5 (Area D; owner decision 8): the operator's review of legacy service candidates —
   * one outcome per live legacy invoice. Reads under `legacy.services.view`, decisions and ADOPT
   * approvals under `legacy.services.decide`. It adopts nothing: the importer records outcomes
   * and executes approvals through P6, never through this.
   */
  readonly legacyServiceReview: LegacyServiceReviewService;
  /**
   * Mirza PR6 (owner constraint 3): the owner's cutover approval of one legacy snapshot,
   * bound to seven exact values, and its revocation. Reads under `legacy.cutover.view`,
   * approvals under the CRITICAL `legacy.cutover.approve`. The importer reads it inside its
   * start transaction and refuses a gated import without a matching approval.
   */
  readonly legacyCutover: LegacyCutoverService;
  readonly productCategories: ProductCategoryService;
  readonly digitalCatalog: DigitalCatalogService;
  readonly serviceAddons: ServiceAddonService;
  /** Discount rules, as an operator manages them (WP8). */
  readonly discounts: DiscountAdminService;
  /** Cashback rules, as an operator manages them (WP8). */
  readonly cashbackRules: CashbackRuleAdminService;
  /** Round N, C1: campaigns composing the rules, the audience and the mass actions. */
  readonly campaigns: CampaignService;
  /** Round N, C1: the worker lane that starts and completes campaigns on their window. */
  readonly campaignScheduleLoop: CampaignScheduleLoop;
  /** Package D: the custom service's rules, locations and an order's frozen terms. */
  readonly customServiceAdmin: CustomServiceAdminService;
  /** Package D: the customer's flow — the locations, the typed volume and days, the draft. */
  readonly customServiceFlow: CustomServiceFlowService;
  /** The customer's generic text window (customer UX completion §N). */
  readonly customerCaptures: CustomerCaptureService;
  /** Package E: a panel's connection files, fetched and sent to their owner. */
  readonly subscriptionFiles: SubscriptionFileService;
  readonly serviceBlocks: ServiceBlocksService;
  /** Package F: a customer hands one of their services to another customer. */
  readonly serviceTransfers: ServiceTransferService;
  /** Round 10, D1: «تمدید خودکار» — the customer's switch and the worker's sweep. */
  readonly serviceAutoRenew: ServiceAutoRenewService;
  /** NEXA-OWNER-BATCH-1 PR-3: «حذف خودکار سرویس» — the sweep and the Web Admin's preview. */
  readonly serviceAutoDelete: ServiceAutoDeleteService;
  /** R11 B2: the usage snapshots behind the mini app's chart (`service_usage_chart`). */
  readonly usageSnapshots: UsageSnapshotService;
  /** WP-A7: support tickets, for the bot and the Web Admin alike. */
  readonly tickets: TicketService;
  /** PR-2: «درخواست نمایندگی» — the questions, the applicant's flow, the thread, the decision. */
  readonly resellerRequests: ResellerRequestService;
  /** WP-A7: the categories a customer files a ticket under. */
  readonly ticketCategories: TicketCategoryService;
  /** The operator's price preview and an order's pricing detail (WP8). */
  readonly pricingRead: PricingReadService;
  /** Cashback from promise to credit to reversal (WP8 P9); driven by the provisioner loop. */
  readonly cashback: CashbackService;
  /** WP9: attribution, the customer's invite and the commission promise. */
  readonly referrals: ReferralProgram;
  /** WP9: the commission lane, earned on delivery and reversed by refunds. */
  readonly referralCommissions: ReferralCommissionService;
  /** WP9: the operator's read-only view of attributions and commissions. */
  readonly referralsRead: ReferralReadService;
  readonly referralReconciliation: ReferralReconciliation;
  /** R11 B3: the customer's own invited-friends list (mini app), behind `referral_friends_list`. */
  readonly referralFriends: ReferralFriendsService;
  /** WP12's business reports, Super Admin only (`docs/wp12-business-analytics-audit.md`). */
  readonly reports: ReportingService;
  /** Round W: the dashboard's operational gauges and the sidebar counters, per permission. */
  readonly operationsOverview: OperationsOverviewService;
  readonly referralSignupGifts: ReferralSignupGiftService;
  /** R10 D5 (a): the optional /start captcha for new customers. */
  readonly startCaptcha: StartCaptchaService;
  /** R10 D4: gift cards — the operator's batches and the customer's redemption. */
  readonly giftCards: GiftCardAdminService;
  readonly digitalInventory: DigitalInventoryService;
  readonly digitalAdminOrders: DigitalAdminOrdersService;
  readonly giftCardRedemption: GiftCardRedemptionService;
  readonly giftCardSweepLoop: GiftCardSweepLoop;
  readonly tenantMedia: TenantMediaService;
  readonly miniAppAppearance: MiniAppAppearanceService;
  /** The `/start` greeting and its picture. */
  readonly welcomeMessage: WelcomeMessageService;
  /** Phase 2 item 4: the Web Admin's preview of the QR on the tenant's background. */
  readonly deliveryQrPreview: QrTemplatePreviewService;
  /** Phase 2 item 4: the one renderer every customer QR the delivery lane sends goes through. */
  readonly deliveryQr: DeliveryQrRenderer;
  /** WP9-B: a reseller's standing, entitlements, pricing layer, credit and purchase record. */
  readonly resellers: ResellerService;
  /** WP9-B: reseller tiers, grants and resellers, as an operator manages them. */
  readonly resellersAdmin: ResellerAdminService;
  /** Round N R2: the reseller monthly minimum — progress and the optional notices. */
  readonly resellerMinimums: ResellerMinimumService;
  readonly resellerTierProgression: ResellerTierProgressionService;
  readonly commercialActions: CommercialActionService;
  /** WP-A6: the operator's configured locations, and a customer's free location change. */
  readonly serviceLocations: ServiceLocationAdminService;
  readonly locationChanges: LocationChangeService;
  /** A customer's free trial (WP6-A): issued through the purchase path, costs nothing. */
  readonly trials: TrialService;
  /** The operator's trial overrides, global reset and view (WP6-B). */
  readonly trialAdmin: TrialAdminService;
  /**
   * Program Item 15: a migrated customer's legacy trial entitlement, preserved as an
   * ordinary override. Migration prerequisite only — no surface calls it yet (P7 is on hold).
   */
  readonly legacyTrials: LegacyTrialEligibilityService;
  /** R1: each panel's free trial, for an operator. */
  readonly panelTrials: PanelTrialService;
  /** Track 3 §2: each panel's PANEL-scoped settings, for an operator. */
  readonly panelSettings: PanelSettingsService;
  /**
   * Round N: the SHARED audience — preview for an operator, evaluation for Broadcast, the
   * mass actions and Campaigns. One query implementation (`audience-sql.ts`).
   */
  readonly audience: AudienceService;
  /** Round N (B1): «ارسال همگانی» for an operator — compose, preview, test, launch, steer. */
  readonly broadcasts: BroadcastService;
  /** Round N (B1): the broadcast dispatcher's timer, run by the WORKER role. */
  readonly broadcastLoop: BroadcastLoop;
  /** Round N (B1): the dispatcher itself, exposed so a test drives the pass production runs. */
  readonly broadcastDispatcher: BroadcastDispatcher;
  /** Round N (B2): «عملیات گروهی» — mass wallet credit and mass traffic/time. */
  readonly bulkOperations: BulkOperationService;
  /** Round N (B2): the processor, exposed so a test drives the pass production runs. */
  readonly bulkOperationProcessor: BulkOperationProcessor;
  readonly bulkOperationLoop: BulkOperationLoop;
  readonly wallet: WalletService;
  /**
   * Migration P2: the legacy opening balance. Migration-only — no surface reaches it; the
   * importer (P7, HOLD) is its one intended caller (`docs/migration-opening-balance.md`).
   */
  readonly migrationOpeningBalance: MigrationOpeningBalanceService;
  /**
   * Program 4 Item 9: the legacy-import manual review queue. Migration-only — no surface
   * reaches it; the P7 CLI is its caller (`docs/legacy-import-metadata.md`).
   */
  readonly legacyReviewQueue: LegacyReviewQueueService;
  /** OI-1: the cutover command that links imported customers to a bot (`customers-link-bot.cli.ts`). */
  readonly customerBotLink: CustomerBotLinkService;
  /** `botctl customers prune-empty` (`customers-prune.cli.ts`): never reachable from a surface. */
  readonly customerPrune: CustomerPruneService;
  /** The one-time Mirza import's MATERIALIZE and BOT_LINK phases, as the executor uses them. */
  readonly legacyMaterializePort: LegacyMaterializePort;
  readonly legacyBotLinkPort: LegacyBotLinkPort;
  /**
   * Migration P6: legacy service adoption. Migration-only — no surface reaches it; the P7
   * importer is its one caller (`docs/migration-p6-service-adoption.md`). Holds no provider
   * client: adoption is not provisioning.
   */
  readonly legacyAdoption: LegacyAdoptionService;
  // legacy-materialize: ended services
  readonly legacyEndedServices: TerminatedServicesStep;
  readonly payments: PaymentService;
  readonly paymentAccounts: PaymentAccountService;
  /** R4 A1: «🔄 تغییر شماره کارت» on the card-to-card invoice. */
  readonly cardSwitch: CardSwitchService;
  /** WP13 — the Web Admin's management of this tenant's Telegram bot instances. */
  readonly botManagement: BotManagementService;
  /** Round P — the bot's menu: items, desired commands, and every bot's sync state. */
  readonly botMenu: BotMenuService;
  readonly luckyWheel: LuckyWheelService;
  readonly luckyWheelAdmin: LuckyWheelAdminService;
  readonly luckyWheelAttention: LuckyWheelAttentionService;
  readonly luckyWheelEconomics: LuckyWheelEconomicsService;
  readonly luckyWheelTest: LuckyWheelTestService;
  readonly costs: CostService;
  /** The running costs the owner records. */
  readonly expenses: ExpenseService;
  /** W09, W10, W11: the funnel, campaign links and purchase recovery, for their owner. */
  readonly growth: GrowthService;
  readonly growthRecorder: GrowthRecorder;
  readonly purchaseRecovery: PurchaseRecoveryService;
  readonly addonRates: AddonRateService;
  readonly luckyWheelCopy: (scope: TenantContext) => WheelCopy;
  /**
   * Round T: the button builder — the draft, the publish that rewrites `bot.main_menu` as
   * its compatibility projection, and the append-only revisions.
   */
  readonly botMenuBuilder: BotMenuBuilderService;
  /** R10 D2: the owner's custom main-menu buttons (define; the builder places them). */
  readonly customMenuButtons: CustomMenuButtonService;
  /** R10 D2: what a tap on one answers, and which are drawn for a bot — read by the bot. */
  readonly customMenuRuntime: CustomMenuButtonRuntime;
  /**
   * The customer main menu's ONE evaluator (R1), read by the messenger and the runtime:
   * `keyboardFor` (round T, structured buttons), `rowsFor`, `routesFor`, `describeFor`.
   */
  readonly mainMenu: MainMenuLayout;
  /** Round P — the command-sync lane, exposed so a test drives the pass the worker runs. */
  readonly botCommandSync: BotCommandSyncService;
  readonly botCommandSyncLoop: BotCommandSyncLoop;
  /** Round P — the one desired command menu, shared by the installer, the lane and the pages. */
  readonly commandMenu: CommandMenu;
  /**
   * The payment ROUTES an operator offers (Phase 5C).
   *
   * Configuration, not settlement: a route names the `PaymentMethod` it settles through
   * and `PaymentService` still does the settling.
   */
  readonly paymentGateways: PaymentGatewayService;
  readonly digitalPayments: DigitalPaymentsService;
  readonly digitalOrderConfirm: DigitalOrderConfirmService;
  readonly digitalOrderCancellation: DigitalOrderCancellationService;
  readonly digitalCheckoutReview: DigitalCheckoutReviewService;
  readonly tetraPay: TetraPayService;
  /**
   * Money going back (Phase 5E).
   *
   * Separate from `payments` because the two are opposite decisions over one row and
   * only one of them may hold `refunds.issue`: settling a payment is `payments.*`, and
   * reversing one is a finance permission an operator can be granted on its own.
   */
  readonly refunds: RefundService;
  /**
   * WP19: customers' service refund requests — the Web Admin's list and its two decisions,
   * the provisioner tick's settlement, and the Telegram review card's values.
   */
  readonly serviceRefundRequests: ServiceRefundRequestService;
  /** WP19: the Telegram prompts behind a refund request's review card. */
  readonly serviceRefundDecisions: ServiceRefundDecisionService;
  /**
   * A card-to-card receipt's credit-to-wallet disposition (Payment File 02 §12, D2),
   * under `receipts.review` AND `users.wallet.credit`. Called by the Telegram review
   * surface; the Web Admin only READS what it recorded.
   */
  readonly receiptDispositions: ReceiptDispositionService;
  /**
   * One payment's history, assembled from facts other flows recorded (WP17). Read-only,
   * under `payments.view`, with receipts, refunds and wallet movements each behind the
   * permission that already guards them.
   */
  readonly paymentTimeline: PaymentTimelineService;
  /** The Payment Operations Center's queue list and attention counts (program §10). */
  readonly paymentOperations: PaymentOperationsService;
  /**
   * The shared "operational attention" read model (program §10–§12): per-gateway queue
   * counts over a window, with no permission of its own — Gateway Health and the
   * Notification Center read it under their own authority.
   */
  readonly paymentAttention: PaymentAttentionReader;
  /**
   * Gateway Health (program §11): every route's recorded health, and — through `signals` —
   * the typed gateway health signals the Notification Center consumes.
   */
  readonly gatewayHealth: GatewayHealthService;
  /** The Telegram half of the credit-to-wallet disposition: the reviewer's amount capture (D3). */
  readonly receiptCreditCaptures: ReceiptCreditCaptureService;
  /** Block User from the receipt message (WP10 follow-up §4): confirm, reason, block. */
  readonly receiptBlockCaptures: ReceiptBlockCaptureService;
  /** The rejection's mandatory reason (File 01 §7): reason, restated, reject. */
  readonly receiptRejectCaptures: ReceiptRejectCaptureService;
  /**
   * The administrators' receipt push (WP10 follow-up §3, ADR-0031): the lane's repository,
   * its dispatcher (one pass, for a test) and its timer, STARTED only by `main.worker.ts`.
   */
  readonly receiptReviewPushes: DrizzleReceiptReviewPushRepository;
  readonly receiptReviewPush: ReceiptReviewPushService;
  readonly receiptReviewPushLoop: ReceiptReviewPushLoop;
  /**
   * The route repository, exposed for ONE caller: the boot-time reconcile.
   *
   * `resolveInstallationTenant` creates a tenant's routes in the same transaction as
   * `ensureSystemRoles`, and it does so through the repository because there is no actor
   * at boot — see the comment there. Nothing else may reach past the service.
   */
  readonly paymentGatewayProvisioning: PaymentGatewayRepository;
  readonly receipts: ReceiptService;
  readonly receiptFiles: TelegramReceiptFiles;
  readonly orders: OrderService;
  /** PR-C: what a row prints for an id it links to — codes and names, never a uuid. */
  readonly publicLabels: PublicLabelService;
  readonly botRuntime: BotRuntime;
  /**
   * Round 9, C5: the customer's Telegram Mini App. Its sessions and gates, its receipt
   * upload, its request budget and the checkout decisions it shares with the bot; the
   * surface reaches every other service through the same container fields the Web Admin
   * and the bot's runtime hold, so there is one instance of each.
   */
  readonly miniApp: MiniAppSurfaceDeps;
  /**
   * PR-4: the reseller web panel — its access and sessions, the reseller's own services and
   * connection files, and its dashboard and price list. Every other service the panel reaches
   * is the one the bot and the mini app hold.
   */
  readonly resellerWeb: {
    readonly access: ResellerWebAccessService;
    readonly services: ResellerWebServicesService;
    readonly dashboard: ResellerWebDashboardService;
    readonly loginLimiter: ResellerWebLoginRateLimiter;
    /** PR-5: «خرید» — N ordinary orders, one wallet pre-check. */
    readonly purchases: ResellerWebPurchaseService;
    /** PR-5: «مشتری‌ها», a client's «تمدید همه», and the auto-renew switch. */
    readonly clients: ResellerWebClientsService;
    /** PR-5: the reseller's daily digest and sales report (the reminder loop runs it). */
    readonly dailyReports: ResellerWebDailyReportsService;
    /** PR-5: «سرویس تست» — the trial service's own claim, a daily quota. */
    readonly trials: ResellerWebTrialsService;
    /** PR-5: «پیشرفت تا سطح بعد» — display only. */
    readonly tierProgress: ResellerWebTierProgressService;
  };
  /** WP20: counts every Telegram interaction, including the `/ping` the runtime never sees. */
  readonly antiSpam: Pick<AntiSpamService, 'observe'>;

  // Control plane — Phase 2
  readonly panels: PanelService;
  readonly panelDeletion: PanelDeletionService;
  /** Phase C2: the live fleet's health, load and failures, read-only. */
  readonly panelHealth: PanelHealthDashboardService;
  /** WP-A8: a panel's capability registry, operator policy and diagnostics. */
  readonly panelAdvanced: PanelAdvancedService;
  /** The Telegram admin section's reminder seam. See the construction site. */
  readonly reminderConfig: BotRuntimeDeps['reminderConfig'];
  /**
   * The background health loop. Started only by the `monitor` entrypoint.
   *
   * Constructed in every role because the container is one graph, and started
   * in exactly one: an interval inside the API process would put unattended
   * outbound calls on the event loop that answers the Telegram webhook.
   */
  readonly panelMonitor: PanelMonitorService;
  /** Plans the service a settled order is owed. Held by payments, exposed for surfaces. */
  readonly provisioning: ProvisioningService;
  /**
   * Services as an OPERATOR reads them. Read-only, `services.view`.
   *
   * Separate from `provisioning` rather than a method on it, because that one plans
   * work: a read path that held it would be one call away from planning a provider
   * operation from a GET.
   */
  readonly serviceAdmin: ServiceAdminService;
  /** R11 A1: the top-bar search over customers, orders and services. */
  readonly globalSearch: GlobalSearchService;
  /** Program §13: an operator's free traffic or time grant to one service. */
  readonly serviceGrants: ServiceGrantService;
  /** The lane that creates services on panels. Driven by the `provisioner` role. */
  readonly provisioner: ProvisionerService;
  /**
   * Telling a customer their service is ready.
   *
   * Exposed beside the provisioner and NOT folded into it: the two are deliberately
   * separate objects so that a failed Telegram message cannot reach a provisioning
   * transaction. The sweep is driven by `provisionerLoop`; a customer asking for their
   * configuration again reaches `redeliver` from a surface.
   */
  readonly delivery: DeliveryService;
  /** The timer that drives it, and the readiness signal that timer earns. */
  readonly provisionerLoop: ProvisionerLoop;
  readonly rickpanelUsageLoop: RickpanelUsageLoop | null;
  /**
   * The longest one provider exchange may legitimately take: the panel HTTP timeout x
   * attempts x the most requests a registered provider makes in one exchange. The
   * provisioner's in-flight allowance and (R12 F2) the monitor's liveness slack.
   */
  readonly panelExchangeAllowanceMs: number;
  readonly settingsService: SettingsService;
  readonly settingsResolver: SettingsResolver;
  readonly featureFlags: FeatureFlagsService;
  readonly featureFlagResolver: FeatureFlagResolver;
  readonly templatesService: TemplateManagementService;
  readonly templateResolver: TemplateResolver;
  /** The tenant's FAQ as the operator maintains it (customer UX completion §J). */
  readonly supportFaqs: SupportFaqService;
  /** Program §6: the operator's terms and rules, and the customer's acceptance of them. */
  readonly terms: TermsService;
  readonly termsAcceptance: TermsAcceptanceService;
  /** The customer's support screen: active FAQ in order, and the first support account's URL. */
  readonly supportScreen: SupportScreenReader;
  /** WP-A10: the tenant's client apps as the operator maintains them. */
  readonly clientApps: ClientAppService;
  /** Spec §7: the tutorial videos set from Telegram. */
  readonly clientAppVideos: ClientAppVideoService;
  /** UX Batch 01 item 6: the Web Admin's «افزودن ویدیو از تلگرام» over the same prompt. */
  readonly clientAppVideoWeb: ClientAppVideoWebService;
  /** Phase 2 item 5: one panel's post-delivery tutorial, as the operator maintains it. */
  readonly deliveryTutorials: DeliveryTutorialService;
  /** WP-A10: the customer's read of them, filtered by what their services are. */
  readonly clientAppCatalog: ClientAppCatalog;
  /** Exposed for the tests that drive the resolver against a substituted catalogue. */
  readonly templateRepository: DrizzleTemplateRepository;
  readonly notifications: NotificationService;
  /**
   * The repository behind it.
   *
   * Exposed so a test can drive the write path directly — the case that matters
   * is a delivery attempt arriving after its lease expired, which no sequence of
   * service calls can produce on purpose.
   */
  readonly notificationRepository: DrizzleNotificationRepository;
  readonly notificationDispatcher: NotificationDispatcher;
  readonly notificationTransport: NotificationTransport;
  /** Premium UI: «ظاهر ربات» — appearance slots and the per-bot custom emoji test. */
  readonly appearance: AppearanceService;
  /** WP-A4: the Nexa-managed operations log group, and the worker pass that keeps it. */
  readonly opsGroups: OpsGroupService;
  /** TB1: Telegram Business connections (ADR-0033). */
  readonly businessConnections: BusinessConnectionService;
  readonly businessTransport: BusinessTransport;
  readonly businessConversations: BusinessConversationService;
  readonly businessOutboundLoop: BusinessOutboundLoop;
  /** D5: the worker's watch for a stalled `assistant` role. */
  readonly supportAssistantWatchLoop: SupportAssistantWatchLoop;
  /** Phase 4 PR-2: the debounced and nightly refresh of the knowledge built from owner content. */
  readonly supportKnowledgeRefreshLoop: SupportKnowledgeRefreshLoop;
  /** TB3: the support agent's read-only, allowlisted context for one conversation. */
  readonly supportContext: SupportContextBuilder;
  /** TB4: the support AI's configuration, keys and provider chain (ADR-0034). */
  readonly supportAiConfig: SupportAiConfigService;
  readonly supportAiPricing: SupportAiPricingService;
  readonly supportAiChain: SupportAiChain;
  readonly supportImageReview: SupportImageReviewService;
  /** TB10: read-only support analytics over a half-open report window. */
  readonly supportAnalytics: SupportAnalyticsService;
  readonly supportHandoffQuality: SupportHandoffQualityService;
  /** TB5: Assist Mode — drafts an operator may edit and send (ADR-0034 §7). */
  readonly supportAssist: SupportAssistService;
  /** Phase 4 PR-5: readiness card, handoff questions and knowledge gaps (read-only). */
  readonly supportInsights: SupportInsightsService;
  /** Phase 4 PR-5: «امتحان یک سؤال» — the real config through the real guards, sends nothing. */
  readonly supportTestConsole: SupportTestConsoleService;
  /** TB5: produces drafts. Built in every role, STARTED only by the `assistant` role. */
  readonly assistantLoop: AssistantLoop;
  /** TB7: AUTO_REPLY_SAFE's producer (the `assistant` role runs it through the loop). */
  readonly supportAutoReply: SupportAutoReplyService;
  readonly supportTroubleshootingView: SupportTroubleshootingOperatorViewService;
  /** Phase 4 PR-4: the support AI's producer for tickets, and its trigger. */
  readonly supportTicketAi: SupportTicketAiService;
  readonly supportAiTickets: DrizzleSupportAiTicketRepository;
  /** Phase 4 PR-3: taps on the support AI's buttons under a Business message. */
  readonly supportAiCallbacks: SupportAiCallbackService;
  /** TB8: support knowledge and its review, and controlled learning (ADR-0035). */
  readonly supportKnowledge: SupportKnowledgeService;
  readonly supportLearning: SupportLearningService;
  /** TB9: the one-click knowledge build from NEXA (ADR-0035 §5). */
  readonly supportKnowledgeBuild: SupportKnowledgeBuildService;
  readonly opsGroupMaintainer: OpsGroupMaintainer;
  readonly opsLogService: OpsLogService;
  /** Phase B3: the administrator's notification inbox, a projection of the operations log. */
  readonly notificationCenter: NotificationCenterService;
  /** Phase D1: the audit log browser and its export (`docs/audit-log.md`). */
  readonly auditLog: AuditLogService;
  /** Phase E3: incidents and maintenance windows. */
  readonly incidentAssistant: IncidentAssistant;
  /** Conversational support operations: one engine for Web Admin and private Telegram. */
  readonly operationsAssistant: OperationsAssistant;
  readonly supportOpsRepository: DrizzleSupportOpsRepository;
  readonly adminInterpretations: AdminInterpretationService;
  readonly adminInterpretationLoop: SupportOpsLoop;
  /** RickPanel in the support workspace. Every capability is off until a panel opts in. */
  readonly rickpanelDesk: RickpanelDeskService;
  readonly rickpanelSync: RickpanelSyncService;
  readonly rickpanelDrafts: RickpanelDraftService;
  readonly rickpanelWords: RickpanelWordsService;
  readonly emergencyRecharge: EmergencyRechargeService;
  readonly rickpanelSupportLoop: SupportOpsLoop;
  readonly supportOpsInsights: SupportOpsInsightsService;
  readonly replySimulator: ReplySimulator;
  readonly incidentFollowups: IncidentFollowupService;
  readonly incidentReminders: IncidentReminderService;
  readonly incidents: IncidentService;
  /** Phase E3: starts scheduled maintenance windows. Started by the WORKER only. */
  readonly incidentSchedulerLoop: IncidentSchedulerLoop;
  /**
   * What the background monitor is configured to do, and what that
   * configuration can carry. A read of installation configuration plus two
   * pure capacity functions; it touches no repository and not the monitor.
   */
  readonly monitorProfileService: MonitorProfileService;

  /** WP16: outbox backlog and stuck provisioning operations, read-only (`opslog.view`). */
  readonly diagnostics: DiagnosticsService;

  /**
   * The backup pipeline. ONE service, for the scheduler and the operator alike.
   *
   * Constructed in every role, like the monitor, because the container is one
   * graph. Started — by `backupScheduler` — in exactly one: a dump on the API's
   * event loop would be a two-hour subprocess beside the webhook.
   */
  readonly backup: BackupService;
  /**
   * Phase 6A D0: the write-only off-site copy of verified archives (`docs/backup.md` § Off-site
   * copy). Unconfigured — the default — it sends nothing; `botctl backup offsite test` uses it.
   */
  readonly backupOffsite: S3OffsiteUploader;
  readonly backupScheduler: BackupScheduler;
  /**
   * Whether a recovery holds the installation quiesced right now.
   *
   * THE predicate every backup trigger asks before it starts — the scheduler, the
   * CLI's `backup run`, and the backup housekeeping — read from the same row the
   * write gate and the Web Admin's button read. `backup_runs` writes bypass both
   * quiesce chokepoints, so a trigger that does not ask dumps a database that is
   * about to be renamed away. One function, so the callers cannot come to ask
   * three different questions.
   */
  readonly recoveryQuiesced: () => Promise<boolean>;
  /** Disaster recovery: the operator's service, and the destructive executor. */
  readonly recoveryService: RecoveryService;
  /** NEXA-FIX-RESTORE-SECRETS §2.3: the attention strip of secrets to re-enter. */
  readonly secretReentry: SecretReentryService;
  readonly backupAdmin: BackupAdminService;
  readonly recoveryExecutor: RecoveryExecutor;
  readonly recoveryRequests: DrizzleRecoveryRequestRepository;
  readonly recoveryWorkspaces: FilesystemRecoveryWorkspaces;
  /** SFR A3: removes refused and orphaned restore uploads (the recovery role runs it). */
  readonly recoveryUploadSweeper: RecoveryUploadSweeper;
  /**
   * Mirza `.nxpkg` importer (`docs/legacy-migration/nxpkg-importer.md`): the operator's
   * service (the Web Admin «مهاجرت از میرزا»), and the executor that ONLY the `migration`
   * role starts. Built in every role, like the recovery executor.
   */
  readonly legacyMigration: LegacyMigrationService;
  readonly migrationExecutor: LegacyMigrationExecutor;
  readonly legacyNxpkgImports: DrizzleLegacyNxpkgImportRepository;
  readonly migrationWorkspaces: FilesystemMigrationWorkspaces;
  /** Exposed so a test can drive the lock directly, and so `botctl` can list runs. */
  readonly backupRuns: DrizzleBackupRunRepository;
  /**
   * The archive reader and the PostgreSQL tools, for the restore command.
   *
   * The SAME instances the pipeline uses, which is the point: an operator's
   * restore goes through the decryption path the verification proved, not a
   * second one written for the CLI.
   */
  readonly backupArchiver: DualFormatBackupArchiver;
  /** The owner-set backup password (E4): set and status. Never returns the password. */
  readonly backupPasswords: BackupPasswordService;
  /** E1: the owner's compaction of the imported legacy data, and the worker that runs it. */
  readonly legacyCompaction: LegacyCompactionService;
  readonly legacyCompactionExecutor: LegacyCompactionExecutor;
  /**
   * Round 9 C3: the data compaction — the allow-listed finished notifications and closed
   * receipt windows past their retention. The service serves the CLI and the Web Admin's
   * preview; the loop runs in the worker. DRY_RUN until the owner sets APPLY.
   */
  readonly dataCompaction: DataCompactionService;
  readonly dataCompactionLoop: DataCompactionLoop;
  readonly backupTools: PostgresDatabaseTools;
  /**
   * The Recovery Kit (ADR-0032): the keyring every cipher in this process reads
   * — configured keys plus imported decrypt-only ones — its loader, and the
   * lifecycle service the Web Admin calls.
   */
  readonly keyring: InstallationKeyring;
  readonly installationKeyLoader: InstallationKeyLoader;
  /**
   * What a recovery asks about keys: the trial decryption and the pre-cutover rewrap
   * of a NON-live database. Exposed for `backup restore`, which does the same to its
   * explicit target.
   */
  readonly recoveryKeyCoverage: KeyringRecoveryKeyCoverage;
  /**
   * Keeps this role's cached installation tenant true after the database under it is
   * replaced by a restore. Started by `resolveInstallationTenant`, stopped by `shutdown`.
   */
  readonly installationTenantGuard: InstallationTenantGuard;
  /** R12 F2: the owner's outbound allow-list the URL policy consults (refreshed per role). */
  readonly outboundAllowList: OutboundAllowList;
  readonly installationKeyRepository: DrizzleInstallationKeyRepository;
  /**
   * Migration P7: the legacy importer (`docs/legacy-migration/importer.md`). A factory,
   * because two of its inputs are the CLI's: the P6 adoption port (null until agent
   * ADOPT's service is wired) and the inventory page size. Its provider surface is the
   * read-only RickPanel inventory and nothing else; no surface reaches it.
   */
  readonly legacyImporter: (
    options?: {
      readonly adoption?: LegacyAdoptionPort | null;
      /** NEXA v096 PR-2: eligible invoices per adoption transaction (tests); default 50. */
      readonly adoptionBatch?: number;
    } & LegacyInventoryOptions,
  ) => LegacyImporterService;

  /**
   * WP-D4: the read-only inventory port alone, for the rehearsal's panel-state walk
   * (tests/support/legacy-rehearsal-panel-state.ts). Reads only; no surface reaches it.
   */
  readonly legacyPanelInventory: (options?: LegacyInventoryOptions) => LegacyInventoryPort;
  /**
   * The same read-only source, as itself: for the G6 probe CLI (`rickpanel-probe.cli.ts`),
   * which reads through `withReadSession` — the importer's gate, pacing and one login.
   */
  readonly rickpanelInventorySource: (options?: LegacyInventoryOptions) => RickpanelInventorySource;

  shutdown(): Promise<void>;
}

/**
 * Retries the panel HTTP client is allowed. Zero, and it is a NAMED zero.
 *
 * `SafeHttpClient` starts its deadline per attempt, so `maxRetries` multiplies
 * the wall time a probe can occupy — and the per-panel claim window is floored
 * on that wall time. Written as a literal in both places, raising one and not
 * the other would let a second probe start while the first is still on the
 * wire, which is precisely what the claim exists to prevent. One constant, two
 * readers.
 */
const PANEL_HTTP_RETRIES = 0;

/**
 * How much of a tenant's bucket the monitor must leave for its operator.
 *
 * Rounded UP, and never down to zero. A percentage of a small capacity floors
 * to nothing — forty percent of two is zero — and a zero reserve is the
 * invariant switched off exactly where it matters most: on a tenant with two
 * tokens, background monitoring would take both and an operator diagnosing an
 * outage would find no capacity to test their own panel with.
 *
 * The consequence at capacity 1 is deliberate and is the right way round: the
 * reserve is 1, the monitor is refused every time, and the single token belongs
 * to the operator. Monitoring is a convenience; being locked out of your own
 * panel is not.
 *
 * Zero percent means zero, and only zero percent does. It is the operator
 * saying they do not want the reserve, which is not the same as a rounding
 * accident producing none.
 *
 * `Math.max(1, ...)` is a floor for a capacity of ZERO, and nothing else:
 * `Math.ceil` of any positive fraction is already at least one, so for every
 * capacity the configuration permits the two are the same number. Mutation says
 * so — removing it changes no answer any test can produce — and it is recorded
 * as that rather than described as the rule. The rule is `ceil`.
 *
 * EXPORTED so it can be tested. It was an expression inside `createContainer`,
 * where every rule above was stated in this comment and enforced by arithmetic
 * that nothing named: the monitor suite passes `budgetReserve` as a literal, so
 * replacing `ceil` with `floor`, or dropping the `max(1, ...)`, left the whole
 * suite green.
 */
export function monitorBudgetReserveFor(capacity: number, percent: number): number {
  if (percent === 0) return 0;
  return Math.max(1, Math.ceil((capacity * percent) / 100));
}

/**
 * Migration P1 (H5): the share of a tenant's probe bucket the SCHEDULED usage sweep must
 * leave behind, as a percentage. Half.
 *
 * A legacy migration brings a fleet (~27k services) whose figures are all stale at once,
 * and the sweep's reads come out of the same bucket a paid create spends from. Without a
 * floor that backlog drains the bucket to zero on every refill, and the customer who has
 * just paid meets `BUDGET_EXHAUSTED`. With a floor of half, the sweep still gets every
 * token above it — its throughput is whatever the refill leaves — and a paid create, a
 * customer's own tap or an operator's "Test connection" always finds the other half.
 *
 * A constant rather than a new environment variable: the knob an operator already has is
 * `PANEL_PROBE_TENANT_LIMIT`/`_WINDOW_MS`, which raises the sweep's throughput and the
 * headroom together. `docs/migration-p1-usage-sync.md` has the arithmetic.
 */
export const USAGE_SYNC_BUDGET_RESERVE_PERCENT = 50;

/**
 * The scheduled sweep's floor in TOKENS: half the capacity, rounded up, and never below
 * the monitor's own floor.
 *
 * The second clause is the ordering: paid and interactive work (floor 0) outrank the
 * monitor (its floor), which outranks the sweep (this). A sweep allowed to dig below the
 * monitor's floor would starve the health checks that decide whether a panel may be
 * sold onto, which is a worse failure than a usage figure that is an hour old.
 *
 * At a capacity of 1 the floor is the whole bucket and the sweep never runs. That is the
 * same direction the monitor's floor takes, for the same reason: housekeeping may lag;
 * a customer who paid must not wait behind it.
 *
 * EXPORTED so the rule has a test (`tests/unit/usage-sync-budget.test.ts`).
 */
export function usageSyncBudgetReserveFor(capacity: number, monitorReserve: number): number {
  const half = Math.max(1, Math.ceil((capacity * USAGE_SYNC_BUDGET_RESERVE_PERCENT) / 100));
  return Math.max(monitorReserve, half);
}

/**
 * Short-lived panel commands need the boot-time network scope without starting
 * background tasks or changing roles. The target slug never confers ownership.
 */
export async function preparePanelCommand(
  container: Pick<Container, 'tenants' | 'setInstallationTenant' | 'outboundAllowList'>,
): Promise<void> {
  const primary = await container.tenants.findPrimary();
  if (primary?.kind !== 'PRIMARY') {
    container.setInstallationTenant(null, null);
    return;
  }
  container.setInstallationTenant(primary.id, primary.kind);
  await container.outboundAllowList.refreshQuietly();
}

export interface ContainerOptions {
  /** Detached network boundary for the isolated TonPays V2 acceptance fixture. */
  readonly tonPaysV2Fetch?: ConstructorParameters<typeof TonPaysV2Adapter>[0];
  /**
   * Phase 6A PR-4: the hosted-domain checks' network, replaceable by tests (a fake resolver and
   * a fake HTTPS probe). Production passes nothing and gets `node:dns` and a verified-HTTPS probe.
   */
  readonly hostedNetwork?: {
    readonly dns?: HostedDnsResolver;
    readonly tls?: HostedTlsProbe;
  };
  /**
   * Where the process's log lines go: stdout (the default, what a service's log collector
   * reads) or stderr — for a CLI whose stdout IS its output (`--format json` is a document,
   * and one log line in it makes the document unreadable). Never "off": the lines are kept.
   */
  readonly logTo?: 'stdout' | 'stderr';
  /**
   * Which role the process's pool connects as (ADR-0037). `application` — the default, and
   * what every serving process (`main*.ts`, the API) uses — is `DATABASE_APP_URL`, as
   * nexa_app, bound by row-level security. `owner` is `DATABASE_URL`, for the OPERATOR's
   * CLIs (`*.cli.ts`): run by root through `botctl`, installation-wide by design (a rewrap
   * of every secret column, a bootstrap, a backup), and holding the owner's credential for
   * their dumps and restores anyway. Named at each call, never inferred.
   */
  readonly connection?: 'application' | 'owner';
}

export function createContainer(
  config: AppConfig,
  role: ProcessRole,
  options: ContainerOptions = {},
): Container {
  const logger = createLogger(
    config.LOG_LEVEL,
    role,
    options.logTo === 'stderr' ? stderrLogDestination() : undefined,
  );
  const clock = new SystemClock();
  const ids = new Uuidv7IdGenerator();
  // One resolution of the keyring, used for both the cipher's keys and the
  // v1-acceptance default that depends on which spelling configured them.
  // Resolving it twice would let the two answers come from different parses.
  //
  // Wrapped in the INSTALLATION keyring (ADR-0032), which adds the decrypt-only
  // keys imported from Recovery Kits and changes nothing about which key
  // encrypts: `activeKeyId` is the configured one, read-only. The cipher and the
  // archive read `keys` at the moment of use, so a kit imported later is usable
  // by both without either knowing kits exist.
  const configuredKeyring = resolveKeyring(config);
  const keyring = new InstallationKeyring(configuredKeyring);
  const cipher = new AesGcmSecretCipher(keyring, acceptsV1(config, configuredKeyring));
  const translator = createTranslator();

  // Through the process logger rather than the default stderr line, so a
  // connection death is one structured record beside everything else this
  // process says. See `PoolErrorListener`: without a listener at all, `pg`
  // turns this into an uncaught exception and the process dies.
  const onPoolError = (error: Error): void => {
    logger.error({ err: error.message }, 'a pooled PostgreSQL connection was closed by the server');
  };
  // The request path's bounds for every role but the two that run the Mirza import, whose
  // one long import gets bounds sized for it (`database-profile.ts`).
  const databaseProfile = databaseProfileFor(role, config);
  // As nexa_app when the installation has been given its credential, so row-level
  // security binds every statement this process makes (ADR-0037); on the owner until
  // then, where the policies are inert and nothing behaves differently.
  const applicationDatabaseUrl =
    options.connection === 'owner'
      ? config.DATABASE_URL
      : (config.DATABASE_APP_URL ?? config.DATABASE_URL);
  const database = createDatabase(
    applicationDatabaseUrl,
    config.DATABASE_POOL_MAX,
    databaseProfile.timeouts,
    onPoolError,
    { ...databaseProfile.pool, measureCheckout: role === 'worker' },
  );
  /*
   * The import roles' LEASE connection: the executor's heartbeat and release, on a pool the
   * import's own work never holds, so they never queue behind it (field, v0.9.3: both waited
   * behind the import for a connection and failed with it). Lazy: `pg` connects on first use.
   * Other roles run no executor step and pass none (the executor then uses `repository`).
   */
  const leaseDatabase = isImportRole(role)
    ? (() => {
        const profile = leaseDatabaseProfile(config);
        return createDatabase(
          applicationDatabaseUrl,
          LEASE_POOL_MAX,
          profile.timeouts,
          onPoolError,
          profile.pool,
        );
      })()
    : null;
  const redis = createRedis(config.REDIS_URL);
  /*
   * Anti-spam's counter (WP20), on its own connection: the shared client waits for ever on
   * a dead Redis, and a webhook turn must never wait on a counter. This one fails fast, and
   * anti-spam fails open.
   */
  const interactionCounter = new RedisInteractionCounter(config.REDIS_URL);
  // Round 9, C5: the mini app's request budget, in the same store under its own prefix.
  const miniAppCounter = new RedisInteractionCounter(config.REDIS_URL, 'nexa:miniapp-rate');

  /*
   * The recovery repository is built HERE, above the unit of work, because the
   * unit of work's write gate reads it.
   *
   * That is the only unusual ordering in this container, and it is the shape of
   * the dependency rather than a convenience: the quiesce has to be enforced
   * where transactions are opened (ADR-0028 § 5), so the thing that answers
   * "is the installation quiesced" must exist before the thing that opens them.
   * It takes only the database handle, so there is nothing circular about it.
   */
  const recoveryRequests = new DrizzleRecoveryRequestRepository(database.db);
  /*
   * ONE gate implementation, shared by both chokepoints.
   *
   * The unit of work and the outbox relay both consult it, and they consult the
   * SAME object rather than two closures over the same repository — because two
   * closures is two places the predicate could be written, and the predicate is
   * "are durable writes refused". A relay that answered that question
   * differently from the unit of work would be a relay publishing during a
   * cutover.
   */
  /*
   * Phase 7: the Mirza `.nxpkg` import's lifecycle table, built here for the same reason — the
   * gate reads it. An APPLYING import freezes the installation exactly as a quiescing recovery
   * does (`legacy-migration:<id>`); only that import's own executor writes through it
   * (`runAsLegacyMigration`). The recovery is asked FIRST: the two are mutually exclusive, and
   * if both ever held, the restore's answer is the one an operator must see.
   */
  const legacyNxpkgImports = new DrizzleLegacyNxpkgImportRepository(database.db);
  const writeGate: InstallationWriteGate = {
    async quiescedBy(tx) {
      const lock = await recoveryRequests.installationLock(tx);
      if (lock !== null && lock.quiescing) return lock.recoveryId;
      const applying = await legacyNxpkgImports.applyingImportId(tx);
      return applying === null ? null : legacyMigrationQuiesceId(applying);
    },
  };
  const uow = new DrizzleUnitOfWork(database.db, writeGate);
  const tenants = new DrizzleTenantRepository(database.db);

  const outbox = new OutboxWriter(ids, clock);
  const audit = new DrizzleAuditWriter(database.db, ids, clock);
  const idempotency = new DrizzleIdempotencyStore(database.db, ids);

  // The recorder everything writes through. It is wrapped further down, once
  // the notification service exists, so that recording an operational event and
  // announcing it are one call rather than two things a call site must remember
  // to do in the right order.
  const opsLogWriter = new DrizzleOperationalEventRecorder(database.db, ids, clock);
  const opsLogRef: { current: OperationalEventRecorder } = { current: opsLogWriter };
  // A stable façade, so everything constructed before the projector still ends
  // up going through it. Without this the guard, the throttle and the resolver
  // would each hold the bare writer and their events would never be announced.
  const opsLog: OperationalEventRecorder = {
    // Every parameter forwarded, `tx` included. Dropping it here silently
    // un-did the atomicity the projector exists to provide: the recorder would
    // open its own connection, and an event written inside a caller's
    // transaction survived that transaction rolling back.
    record: (scope, event, tx) => opsLogRef.current.record(scope, event, tx),
  };
  /*
   * NEXA-FIX-RESTORE-SECRETS §2.6: the cipher every credential the background lanes read
   * goes through — bot tokens, panel credentials, gateway keys, the backup password, the
   * support AI key. The same cipher, with each decrypt reported: a secret that stops
   * decrypting is ONE log line and ONE Web Admin alert per kind (`secrets.read_failed`),
   * closed when it reads again, instead of a stack trace on every tick of every loop. The
   * keyring, recovery and CLI paths keep the bare cipher: their failures are their own.
   */
  const unreadableSecrets = new UnreadableSecretReporter({
    recorder: opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    clock,
    logger,
  });
  const credentialCipher = new ReportingSecretCipher(cipher, unreadableSecrets);
  const botInstances = new DrizzleBotInstanceRepository(database.db, credentialCipher);
  /*
   * WP20: the one anti-spam counter. Shared by the bot runtime and by the webhook's
   * `/ping` branch, which answers before the runtime runs: an interaction the runtime
   * never sees is still an interaction.
   */
  const antiSpam = new AntiSpamService({
    counter: interactionCounter,
    opsEvents: opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    clock,
    logger,
  });

  const hasher = new ScryptPasswordHasher(scryptParamsFor(config.PASSWORD_HASH_PROFILE));
  const admins = new DrizzleAdminRepository(database.db);
  const roles = new DrizzleRoleRepository(database.db, ids);
  const sessions = new DrizzleSessionRepository(database.db);
  const loginThrottle = new DrizzleLoginThrottleRepository(database.db);
  const secondFactors = new DrizzleSecondFactorRepository(database.db);
  const loginChallenges = new DrizzleLoginChallengeRepository(database.db);

  // The real resolver replaces Phase 0's placeholder, which granted nothing
  // because there were no admins. `SYSTEM_JOB` still holds only its explicit
  // contract set: nothing here reintroduces an actor-type bypass.
  const permissionResolver = new AdminPermissionResolver(admins, roles, clock);
  // ADR-0039 F1: the installation-only keys are held in the installation tenant only. The
  // closure reads `installationTenantId` (declared below) at call time, never at construction.
  const guard = new PermissionGuard(permissionResolver, opsLog, () => installationTenantId);

  // One counter per subject for every path that checks a password: login and
  // `changeOwnPassword` both go through this, so an attacker locked out of one
  // cannot keep guessing the same credential on the other.
  const credentialThrottle = new CredentialThrottle(
    loginThrottle,
    opsLog,
    clock,
    {
      windowSeconds: config.LOGIN_THROTTLE_WINDOW_SECONDS,
      maxAttemptsPerUsername: config.LOGIN_MAX_ATTEMPTS_PER_USERNAME,
      maxAttemptsPerIp: config.LOGIN_MAX_ATTEMPTS_PER_IP,
      lockoutSeconds: config.LOGIN_LOCKOUT_SECONDS,
    },
    uow,
  );

  const ownerAlertStore = new DrizzleOwnerAlertStore(database.db);
  const ownerAlerts = new OwnerSecurityAlerts({
    opsLog,
    knownIps: ownerAlertStore,
    readWindows: ownerAlertStore,
    // Lazily: the resolver is built further down, and is only asked at request time.
    settings: { valueOf: (scope, key, tx) => settingsResolver.valueOf(scope, key, tx) },
    uow,
    installationScope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    clock,
    logger,
  });

  // Phase 6B «ورود به پنل»: entered sessions' liveness, asked by every authenticated request.
  const hostingEnterRepository = new DrizzleHostingEnterRepository(database.db);
  const auth = new AuthenticationService(
    admins,
    roles,
    sessions,
    loginThrottle,
    uow,
    hasher,
    audit,
    opsLog,
    clock,
    ids,
    config.SESSION_TTL_SECONDS,
    credentialThrottle,
    tenants,
    guard,
    { factors: secondFactors, challenges: loginChallenges, cipher },
    ownerAlerts,
    hostingEnterRepository,
  );

  const adminManagement = new AdminManagementService(
    guard,
    uow,
    admins,
    roles,
    sessions,
    hasher,
    audit,
    opsLog,
    outbox,
    clock,
    ids,
    credentialThrottle,
    idempotency,
    secondFactors,
    cipher,
  );

  const accountSecurity = new AccountSecurityService({
    uow,
    admins,
    sessions,
    factors: secondFactors,
    events: new DrizzleSecurityEventReader(database.db),
    cipher,
    // The same dependency-free encoder the subscription QR uses; no second QR path.
    qr: new PngQrCodeEncoder(),
    audit,
    opsLog,
    clock,
    ids,
    throttle: credentialThrottle,
    verifyOwnPassword: (scope, actor, password, context, action) =>
      adminManagement.verifyOwnPassword(scope, actor, password, context, action),
  });

  /*
   * The Telegram admin seam (Phase 5T).
   *
   * It shares the resolver the guard uses and delegates every write to
   * `AdminManagementService`, so there is exactly one place that decides what an
   * administrator may do and exactly one that changes their roles or their binding.
   * The Mirza research is why that matters: its Telegram panel and its web panel hold
   * four role names against seven for one column, and whether either is enforced is
   * still NOT_TESTED.
   */

  /** The administrators' receipt push lane, shared by its consumer and its dispatcher. */
  const receiptReviewPushRepository = new DrizzleReceiptReviewPushRepository(database.db);
  const serviceRefundPushRepository = new DrizzleServiceRefundPushRepository(database.db);

  const telegramAdmins = new TelegramAdminService({
    admins,
    permissions: permissionResolver,
    management: adminManagement,
  });

  const bootstrapOwner = new BootstrapOwnerService(
    uow,
    admins,
    roles,
    hasher,
    audit,
    outbox,
    clock,
    ids,
    new DrizzleBootstrapRecordReader(database.db),
  );

  const telegramBotGateway = new TelegramBotBootstrapGateway(
    config.TELEGRAM_API_BASE_URL,
    config.NOTIFICATION_SEND_TIMEOUT_MS,
  );
  /*
   * Round P (COMMAND-MENU) — the ONE answer to "what slash-command menu does this tenant
   * want": `BOT_COMMANDS` rendered through the tenant's own texts, and its digest. The
   * installer's reconcile (below), the Web Admin's bot view, the sync lane and the menu
   * page all read it, so "current" means one thing everywhere.
   *
   * The template resolver is built much later in this function (it needs the feature
   * resolver and the presentation reader), so the menu reaches it through a reference
   * filled in there — the shape `opsLogRef` already uses. Nothing calls the menu before
   * the container is complete.
   */
  const templateResolverRef: { current: TemplateResolver | null } = { current: null };
  const botManagementRepository = new DrizzleBotManagementRepository(
    database.db,
    cipher,
    botInstances,
  );
  const miniAppButtonSource: MiniAppButtonSource = {
    buttonFor: async (scope, tx) => {
      if (isSystemContext(scope) || scope.botInstanceId === null) return null;
      const tenantScope: TenantContext = { tenantId: scope.tenantId, botInstanceId: null };
      if (!(await featureFlagResolver.isEnabled(tenantScope, 'mini_app', tx))) return null;
      const origin = await publicOrigins.originForBot(tenantScope, scope.botInstanceId, tx);
      if (origin === null) return null;
      const resolver = templateResolverRef.current;
      if (resolver === null) {
        throw new Error('CommandMenu was read before the container finished composing.');
      }
      const text = (
        await resolver.render(scope, 'bot.menu.miniapp_button', {}, DEFAULT_TEMPLATE_LOCALE, tx)
      ).trim();
      return text === '' ? null : { text, origin };
    },
  };
  const miniAppLaunchUrl = async (scope: TenantContext, botInstanceId: BotInstanceId) => {
    const button = await miniAppButtonSource.buttonFor({ ...scope, botInstanceId });
    return button === null ? null : miniAppUrl(button.origin, botInstanceId);
  };
  const commandMenu = new CommandMenu({
    /*
     * Round 9, C5: the mini app's chat menu button — wanted while `mini_app` is on and the
     * tenant has a public origin (its registered webhook's). Late-bound like the templates:
     * the flag resolver and the origin reader are built further down.
     */
    miniApp: miniAppButtonSource,
    modeFor: async (scope, tx) =>
      isSystemContext(scope) || scope.botInstanceId === null
        ? null
        : ((await botManagementRepository.telegramMenuFor(scope, scope.botInstanceId, tx))?.mode ??
          null),
    templates: {
      render: (scope, key, values, tx) => {
        if (templateResolverRef.current === null) {
          throw new Error('CommandMenu was read before the container finished composing.');
        }
        return templateResolverRef.current.render(scope, key, values, DEFAULT_TEMPLATE_LOCALE, tx);
      },
    },
  });
  /*
   * The command-sync lane: per bot, idempotent by digest, retried with back-off, and a
   * WARN in the operations log after repeated failure — through the façade, so it is
   * announced. The SAME gateway as the installer and bot management: one `setMyCommands`.
   */
  const botCommandSync = new BotCommandSyncService({
    repository: new DrizzleBotCommandSyncRepository(database.db),
    bots: botInstances,
    telegram: telegramBotGateway,
    menu: commandMenu,
    uow,
    scopeActivity: tenants,
    audit,
    opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    clock,
    ids,
    telegramCallTimeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
    logger,
  });
  const bootstrapBot = new BotBootstrapService({
    uow,
    bots: botInstances,
    scopeActivity: tenants,
    audit,
    clock,
    ids,
    telegram: telegramBotGateway,
    commandMenu,
    webhookSecret: () => config.TELEGRAM_WEBHOOK_SECRET,
    webhookEnabled: () => config.TELEGRAM_WEBHOOK_ENABLED,
    telegramCallTimeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
    // Roadmap D3 (PR #238 review N2): a rename that could not be recorded is logged.
    logger,
  });

  /*
   * WP13 — the Web Admin's management of the same bots. The SAME gateway instance, so a
   * token is judged by one `identify` for both the installer and the Web Admin, and the
   * same `CommandMenu`, so the menu state on the bots page is the lane's answer.
   */
  const botManagement = new BotManagementService({
    repository: botManagementRepository,
    telegram: telegramBotGateway,
    channelReadiness: async (scope, token, botTelegramId) =>
      checkTelegramChannelReadiness(
        {
          token,
          botTelegramId,
          apiBaseUrl: config.TELEGRAM_API_BASE_URL,
          timeoutMs: Math.min(CHANNEL_MEMBERSHIP_TIMEOUT_MS, config.NOTIFICATION_SEND_TIMEOUT_MS),
        },
        await settingsResolver.valueOf<TelegramChannel[]>(scope, 'telegram.channels'),
      ),
    commandMenu,
    commandSync: botCommandSync,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
    webhookSecret: () => config.TELEGRAM_WEBHOOK_SECRET,
    webhookEnabled: () => config.TELEGRAM_WEBHOOK_ENABLED,
    telegramCallTimeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
  });

  let installationTenantId: TenantId | null = null;

  /*
   * Phase 6A PR-6: the worker serves every ACTIVE tenant, not only the installation's.
   * Each per-tenant loop below is given `tenantFanOut.pass(<loop>, …)` as its `scope`
   * instead of the one fixed installation scope, and runs its SAME pass once per active
   * tenant (`infrastructure/lifecycle/tenant-pass.ts`). Installation-wide work (backups,
   * recovery, compaction, the owner's restart and stall reports) keeps the installation
   * scope. Nothing is served before the installation has a tenant, and there is no
   * fallback to it: a tenant that is not ACTIVE is not served.
   *
   * Each pass's `budgetMs` is its loop's own interval: the fan-out stops STARTING tenants
   * after it, so a pass lasts at most one interval plus one tenant's own bounded batch,
   * inside every loop's stall tolerance (three intervals, or more — the gateway and FX
   * loops add their pass bound). The tenants not reached go first next pass.
   */
  const tenantFanOut = new TenantFanOut({
    activeTenants: () => tenants.activeTenantIds(),
    allTenants: () => tenants.allTenantIds(),
    installationTenantId: () => installationTenantId,
    now: () => clock.now().getTime(),
    logger,
  });

  /*
   * Phase 6A PR-2: capacity guards. The per-bot limits (`tenant_capacity_limits`, cached per
   * tenant), the owner's operations log (always the INSTALLATION tenant's group), the
   * pressure alert, the per-bot update queue and database share of the webhook, the
   * new-customer rate, the heavy-job queue and the server monitor. The database share is
   * installed on the API's pool only: it is the process that runs customer turns.
   */
  const capacityRepository = new DrizzleCapacityLimitRepository(database.db);
  const capacityResolver = new CapacityLimitResolver({
    repository: capacityRepository,
    clock,
    installationTenantId: () => installationTenantId,
    onReadFailure: (tenantId, error) =>
      logger.warn(
        { tenantId, err: error instanceof Error ? error.message : String(error) },
        'capacity limits could not be read; the defaults apply',
      ),
  });
  const capacityConditions = new DrizzleOperationalConditionReader(database.db);
  const ownerOpsLog = new InstallationOwnerOpsLog({
    recorder: opsLog,
    installationTenantId: () => installationTenantId,
    conditionIsOpen: (tenantId, code) => capacityConditions.tenantConditionIsOpen(tenantId, code),
  });
  const limitPressure = new LimitPressureReporter({
    clock,
    ownerOpsLog,
    onFailure: (error) =>
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'a capacity pressure alert could not be recorded',
      ),
  });
  const poolShare = new PoolShare({ maxWaitMs: POOL_CONNECTION_TIMEOUT_MS });
  if (role === 'api') poolShare.install(database.pool);
  const botTurnGuard = new BotTurnGuard({
    limits: capacityResolver,
    limiter: new KeyedConcurrencyLimiter({
      maxQueuedPerKey: BOT_UPDATE_QUEUE_MAX,
      maxWaitMs: BOT_UPDATE_MAX_WAIT_MS,
    }),
    dbShare: poolShare,
    pressure: limitPressure,
  });
  const newCustomerGate = new NewCustomerGate({
    clock,
    limits: capacityResolver,
    pressure: limitPressure,
  });
  const systemProbe = new ProcSystemProbe();
  const heavyJobs = new HeavyJobGate({
    repository: new DrizzleHeavyJobQueueRepository(database.db),
    limits: capacityResolver,
    probe: systemProbe,
    ownerOpsLog,
    clock,
    ids,
    installationTenantId: () => installationTenantId,
  });
  const turnWeightOf = async (tenantId: string | null): Promise<number> => {
    const id = tenantId ?? installationTenantId;
    return id === null ? 1 : capacityResolver.numberOf(id, 'JOB_TURN_WEIGHT');
  };
  const capacityLimits = new CapacityLimitsService({
    uow,
    guard,
    audit,
    opsLog,
    sessions,
    clock,
    repository: capacityRepository,
    tenants: capacityRepository,
    idempotency,
    scopeActivity: tenants,
    resolver: capacityResolver,
    installationTenantId: () => installationTenantId,
  });

  /*
   * Phase 6A PR-3: the creator panel, «میزبانی‌ها» — the installation owner's hosted bots,
   * behind their own TOTP factor and 12-hour section session; the expiry sweep runs in the
   * installation-scoped sweep loop below. The disks are the capacity monitor's two.
   */
  const {
    hostingSection,
    hosting,
    hostedBotExpiry,
    hostingRepository,
    hostingOwner,
    hostingSystemPath,
  } = buildHosting({
    db: database.db,
    // Late-bound: settings are assembled below; provisioning runs after assembly.
    salesCurrency: (scope, tx) =>
      settingsResolver.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx),
    config,
    uow,
    guard,
    audit,
    opsLog,
    outbox,
    idempotency,
    scopeActivity: tenants,
    cipher,
    hasher,
    clock,
    ids,
    qr: new PngQrCodeEncoder(),
    admins,
    roles,
    sessions,
    verifyOwnPassword: (scope, actor, password, context, action) =>
      adminManagement.verifyOwnPassword(scope, actor, password, context, action),
    capacityLimits,
    capacityResolver,
    systemProbe,
    diskPaths: ['/', config.BACKUP_WORK_DIR],
    installationTenantId: () => installationTenantId,
    enter: hostingEnterRepository,
    // Reseller-phase PR-6: late-bound — the request service is built further down.
    resellerBots: {
      linkCreated: (installation, actor, requestId, hostedTenantId, now, tx) =>
        resellerBots.linkCreated(installation, actor, requestId, hostedTenantId, now, tx),
    },
  });
  // Phase 6A PR-4: the activation of a hosted bot (token, domain, SSL, webhook, one-time link)
  // and the Host → hosted-tenant resolution, over the same Telegram gateway and bootstrap.
  const { hostedActivation, hostedOwnerActivation } = buildHostedActivation({
    db: database.db,
    config,
    uow,
    hostingRepository,
    section: hostingSection,
    owner: hostingOwner,
    idempotency,
    scopeActivity: tenants,
    audit,
    outbox,
    hasher,
    clock,
    ids,
    bots: botInstances,
    bootstrap: bootstrapBot,
    telegram: telegramBotGateway,
    ...(options.hostedNetwork?.dns === undefined ? {} : { dns: options.hostedNetwork.dns }),
    ...(options.hostedNetwork?.tls === undefined ? {} : { tls: options.hostedNetwork.tls }),
    // Reseller-phase PR-6: a link issued for a reseller's bot is sent to the reseller.
    onLinkIssued: (installation, actor, link, now, tx) =>
      resellerBots.activationLinkIssued(installation, actor, link, now, tx),
  });
  // Phase 6B «ورود به پنل» (ADR-0039 § 9): the owner's entry into a hosted bot's Web Admin.
  const hostingEnter = new HostingEnterService({
    repository: hostingRepository,
    activations: new DrizzleHostedActivationRepository(database.db),
    enter: hostingEnterRepository,
    section: hostingSection,
    owner: hostingOwner,
    sessions,
    idempotency,
    scopeActivity: tenants,
    audit,
    uow,
    clock,
    ids,
    sessionTtlSeconds: config.SESSION_TTL_SECONDS,
    resolveHost: (host) => hostedOwnerActivation.resolveHost(host),
  });

  /*
   * Round 4 PR-D: the operations log group's facts and its lane. The lane is a closure over
   * `notifications`, which is built further down: it is called only once the relay (or a
   * sweep) runs, never during construction.
   */
  const opsLogFacts = new DrizzleOpsLogFacts(database.db);
  const opsLogLane: OpsLogLane<{ readonly created: boolean }> = {
    queue: (scope, input, tx) => notifications.queue(scope, input, tx),
  };

  const relay = new OutboxRelay(
    database.db,
    [
      new PingLogConsumer(opsLog),
      {
        name: 'reseller-tier-progression',
        subscribesTo: ['OrderSettled'],
        handle: (event, tx) => resellerTierProgression.applyDeferred(event, tx),
      },
      // Round P: a changed `bot.command.*` text, a menu setting, a flag, or a bot that
      // became ACTIVE queues a command-menu sync. A DB write with the relay's claim; the
      // Telegram call is the lane's, on its own tick.
      new BotCommandSyncConsumer(botCommandSync),
      /*
       * R4 A5: an administrator's manual wallet credit or debit, and an unblock, told to the
       * customer — a lane row written with the relay's claim, so only a committed fact is
       * told. Both collaborators are built further down; the closures run only once the relay
       * does.
       */
      new CustomerFactNoticeConsumer({
        notifier: {
          notify: (scope, customerId, kind, subjectId, now, tx, notBefore) =>
            customerNotifier.notify(scope, customerId, kind, subjectId, now, tx, notBefore),
        },
        flags: {
          isEnabled: (scope, key, tx) => featureFlagResolver.isEnabled(scope, key, tx),
        },
        clock,
      }),
      /*
       * WHO is pushed a new receipt (WP10 follow-up §3, ADR-0031). A consumer, so the fan-out
       * commits with the relay's claim and never inside the transaction that filed the
       * receipt. Its repositories are built here for the relay alone: stateless, over the
       * same pool.
       */
      new ReceiptReviewPushConsumer({
        pushes: receiptReviewPushRepository,
        payments: new DrizzlePaymentRepository(database.db),
        receipts: new DrizzlePaymentReceiptRepository(database.db),
        reviewers: telegramAdmins,
        clock,
        ids,
      }),
      /*
       * The refund-request review cards (WP19): the receipt push's consumer for a
       * different subject — enqueue one row per administrator holding both decision keys.
       */
      new ServiceRefundPushConsumer({
        pushes: serviceRefundPushRepository,
        requests: new DrizzleServiceRefundRequestRepository(database.db),
        reviewers: telegramAdmins,
        clock,
        ids,
      }),
      /*
       * The financial log (WP18): a committed payment or refund fact, into the operator
       * notification lane's payments topic. A consumer, so no log can reach the money's
       * transaction. The lane is resolved lazily — it is built further down, and this
       * closure is called only once the relay runs.
       */
      new FinancialLogConsumer({
        lane: {
          financialDestination: (scope, tx) => notifications.financialDestination(scope, tx),
          queue: (scope, input, tx) => notifications.queue(scope, input, tx),
        },
        payments: new DrizzlePaymentRepository(database.db),
        customers: new DrizzleCustomerRepository(database.db),
        invoices: new DrizzleGatewayInvoiceRepository(database.db),
        facts: opsLogFacts,
        words: i18nOpsLogWords,
        refundRequests: new DrizzleServiceRefundRequestRepository(database.db),
        // R8 A3: who cancelled an invoice, and the gateway's reasons for a rejected receipt.
        providerRequests: new DrizzleGatewayProviderRequestRepository(database.db),
      }),
      /*
       * WP-A7: a new ticket or a customer's reply → a support notification in the operator
       * notification lane: the operations destination, and each Telegram-bound administrator
       * who may reply. A consumer, so nothing about it can reach the customer's message. The
       * lane is resolved lazily, as the financial log's is.
       */
      /*
       * Round 4 PR-D: the rest of the operations log group's messages, each a consumer of
       * the domain event that is its fact, so none can reach the transaction that did the
       * work. Imports are excluded twice: by the events they do not emit, and by the
       * provenance each consumer checks.
       */
      new LedgerLogConsumer({
        lane: opsLogLane,
        facts: opsLogFacts,
        words: i18nOpsLogWords,
        // R8 A4: the same switch `CustomerFactNoticeConsumer` reads for the customer's message.
        customerNotified: (scope, reason, tx) => {
          const notice = WALLET_ADMIN_NOTICE[reason];
          return notice === undefined
            ? Promise.resolve(false)
            : featureFlagResolver.isEnabled(scope, notice.flag, tx);
        },
      }),
      new CustomerLogConsumer({ lane: opsLogLane, facts: opsLogFacts, words: i18nOpsLogWords }),
      new ServiceLogConsumer({ lane: opsLogLane, facts: opsLogFacts, words: i18nOpsLogWords }),
      new AdminLogConsumer({ lane: opsLogLane, facts: opsLogFacts, words: i18nOpsLogWords }),
      new FailureLogConsumer({ lane: opsLogLane, facts: opsLogFacts, words: i18nOpsLogWords }),
      new DigitalSubscriptionConsumer({
        repository: new DrizzleDigitalSubscriptionRepository(database.db),
        clock,
      }),
      // The digital shop's orders, payments, deliveries, refunds and warranty tickets.
      new DigitalLogConsumer({ lane: opsLogLane, facts: opsLogFacts, words: i18nOpsLogWords }),
      /*
       * PR-2: «درخواست نمایندگی» — a request filed, the applicant's reply and the decision →
       * the operations log group, with the approve / reject / message buttons.
       */
      new ResellerRequestLogConsumer({
        lane: { queue: (scope, input, tx) => notifications.queue(scope, input, tx) },
        requests: new DrizzleResellerRequestRepository(database.db),
        tierName: async (scope, tierId, tx) =>
          (await new DrizzleResellerRepository(database.db).findTier(scope, tierId, tx))?.name ??
          null,
        facts: opsLogFacts,
        words: i18nOpsLogWords,
      }),
      new TicketSupportNotifyConsumer({
        lane: { queue: (scope, input, tx) => notifications.queue(scope, input, tx) },
        tickets: new DrizzleTicketRepository(database.db),
        reviewers: telegramAdmins,
        facts: opsLogFacts,
        words: i18nOpsLogWords,
      }),
    ],
    clock,
    logger,
    {
      batchSize: config.OUTBOX_RELAY_BATCH_SIZE,
      pollIntervalMs: config.OUTBOX_RELAY_POLL_INTERVAL_MS,
      maxLagMs: config.OUTBOX_RELAY_MAX_LAG_MS,
      turnWeightOf,
    },
    database,
    writeGate,
    // WP20: an exhausted message is announced once in the operations log.
    opsLog,
  );

  // The readiness computation and the adapters that answer its questions. The
  // composition happens HERE, which is the only place that may know both.
  const readiness = new ReadinessService({
    probes: new DrizzleReadinessProbes(database, redis, relay),
    logger,
    clock,
    maxOutboxLagMs: config.OUTBOX_RELAY_MAX_LAG_MS,
    verdictCacheMs: config.READINESS_CACHE_MS,
  });

  // Comfortably past the longest window plus lockout the schema permits, so a
  // sweep can never remove a row something is still counting.
  const throttleRetentionSeconds =
    config.LOGIN_THROTTLE_WINDOW_SECONDS + config.LOGIN_LOCKOUT_SECONDS + 3_600;

  const throttleSweeper = new RetentionSweeper(
    {
      name: 'login-throttle',
      purge: (now, limit) => loginThrottle.purgeExpired(now, throttleRetentionSeconds, limit),
    },
    clock,
    logger,
    {
      // Hourly is ample: the rows this removes are already expired, and each
      // tick now drains the backlog rather than taking one batch off it.
      intervalMs: 3_600_000,
      // A minute after the worker starts, so a short-lived process still
      // sweeps once and a restart loop does not disable housekeeping.
      initialDelayMs: 60_000,
      batchSize: 5_000,
      // 5m rows in one pass is far past any plausible backlog; the ceiling
      // exists so housekeeping is bounded, not to ration it.
      maxBatchesPerTick: 1_000,
    },
  );

  const sessionSweeper = new RetentionSweeper(
    {
      name: 'admin-sessions',
      // Phase D2: the pending sign-ins share this sweep and this cutoff. Sessions first;
      // challenges take whatever is left of the batch, so the sum never exceeds `limit`
      // and the sweeper's "a full batch means keep going" rule still holds.
      purge: async (now, limit) => {
        const cutoff = new Date(now.getTime() - config.SESSION_RETENTION_SECONDS * 1000);
        const ended = await sessions.purgeExpiredBefore(cutoff, limit);
        if (ended >= limit) return ended;
        return ended + (await loginChallenges.purgeExpiredBefore(cutoff, limit - ended));
      },
    },
    clock,
    logger,
    { intervalMs: 3_600_000, initialDelayMs: 60_000, batchSize: 5_000, maxBatchesPerTick: 1_000 },
  );

  const recordPing = new RecordPingService(
    guard,
    uow,
    outbox,
    audit,
    idempotency,
    clock,
    tenants,
    opsLog,
  );

  /**
   * Customers, and the bot turn that resolves them.
   *
   * Built here rather than inline in the returned object because `BotRuntime` and the
   * container's own `customers` slot must be the SAME instance: two would each hold
   * their own idempotency view, and a replay handled by one would not be seen by the
   * other.
   */
  const personalDiscountRepository = new DrizzlePersonalDiscountRepository(database.db);
  const customerRepository = new DrizzleCustomerRepository(database.db, {
    fillFirstBotOnContact: config.CUSTOMER_FIRST_BOT_FILL_ON_CONTACT,
  });
  const productRepository = new DrizzleProductRepository(database.db);
  /*
   * A reseller's standing (WP9-B), built here because the catalogue asks it too: whose
   * catalogue a customer browses is a reseller question, and there is one service for it.
   */
  const resellerRepository = new DrizzleResellerRepository(database.db);
  const resellerService = new ResellerService({
    resellers: resellerRepository,
    products: productRepository,
  });
  const trialGrantRepository = new DrizzleTrialGrantRepository(database.db);
  // R1: the per-panel trial configuration a trial is issued from.
  const panelTrialConfigRepository = new DrizzlePanelTrialConfigRepository(database.db);
  const trialOverrideRepository = new DrizzleTrialOverrideRepository(database.db);
  const trialResetRepository = new DrizzleTrialResetRepository(database.db);

  const settingRepository = new DrizzleSettingRepository(database.db);
  const settingsResolver = new SettingsResolver(settingRepository, opsLog);
  // R12 F2 item 4: the owner's outbound allow-list, read on the installation tenant and kept
  // in memory for the synchronous URL policy (refreshed by `resolveInstallationTenant`).
  const outboundAllowList = new OutboundAllowList(
    settingAllowListSource({
      installationTenant: () =>
        installationTenantId === null
          ? null
          : { tenantId: installationTenantId, botInstanceId: null },
      valueOf: (scope, key) => settingsResolver.valueOf(scope, key),
    }),
    logger,
  );
  // Track 3 §2: the PANEL-scoped settings (a panel's connection-file caption).
  const panelSettingRepository = new DrizzlePanelSettingRepository(database.db);
  const panelSettingsResolver = new PanelSettingsResolver(panelSettingRepository, opsLog);
  /*
   * Round T: the button builder's rows. Built here, beside the settings it projects into,
   * because three things read it — the `bot.main_menu` change guard, the keyboard's source
   * and the builder service.
   */
  const mainMenuBuilderRepository = new DrizzleMainMenuBuilderRepository(database.db);
  // R10 D2: the owner's custom main-menu buttons, their bot filter and their media.
  const customMenuButtonRepository = new DrizzleCustomMenuButtonRepository(database.db);
  /*
   * Package B — mandatory channel membership. `getChatMember` through the receiving bot's
   * own token, bounded well under the send timeout because a customer's turn waits on it,
   * failing OPEN into an operations condition when Telegram cannot say.
   */
  const channelMembership = new ChannelMembershipService({
    reader: new TelegramChatMemberReader({
      bots: botInstances,
      apiBaseUrl: config.TELEGRAM_API_BASE_URL,
      timeoutMs: Math.min(CHANNEL_MEMBERSHIP_TIMEOUT_MS, config.NOTIFICATION_SEND_TIMEOUT_MS),
    }),
    channels: (scope) => settingsResolver.valueOf<TelegramChannel[]>(scope, 'telegram.channels'),
    opsEvents: opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    clock,
    logger,
  });
  // Read by provisioning (WP6-C) as well as by the trial, so it is built with the
  // settings resolver rather than beside the service that first needed it.
  const featureFlagRepository = new DrizzleFeatureFlagRepository(database.db);
  const featureFlagResolver = new FeatureFlagResolver(featureFlagRepository);

  /*
   * The referral program (WP9, `docs/wp9-referral-audit.md`). Built before the customer
   * service because attribution happens INSIDE the transaction that registers a
   * customer, and before pricing because a confirmation promises the commission.
   */
  const referralRepository = new DrizzleReferralRepository(database.db);
  const referralCommissionRepository = new DrizzleReferralCommissionRepository(database.db);
  const referralReconciliation = new ReferralReconciliation({
    evidence: reconciliationEvidence,
    isOwner: async (scope, actor, tx) =>
      actor.type === 'WEB_ADMIN' &&
      actor.id !== null &&
      actor.impersonation === undefined &&
      (await admins.roleKeysFor(scope, actor.id as AdminId, tx)).includes(OWNER_ROLE_KEY),
    commissions: referralCommissionRepository,
    scopeActivity: tenants,
    uow,
    guard,
    sessions,
    audit,
    opsLog,
    clock,
    ids,
    idempotency,
  });
  const referralProgram = new ReferralProgram({
    referrals: referralRepository,
    commissions: referralCommissionRepository,
    customers: customerRepository,
    settings: settingsResolver,
    features: featureFlagResolver,
    bots: botInstances,
    // The invite link's bot name, from Telegram rather than the row (a rename leaves the
    // row stale). The send timeout is reused: it is one Telegram call under a customer's
    // nose, and a second knob for the same bound is a second thing to get wrong.
    botUsernames: new TelegramBotUsernames({
      bots: botInstances,
      apiBaseUrl: config.TELEGRAM_API_BASE_URL,
      timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
    }),
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });
  const referralReadService = new ReferralReadService({
    referrals: referralRepository,
    commissions: referralCommissionRepository,
    customers: customerRepository,
    guard,
  });

  /*
   * R10 D5 (a): the optional `/start` captcha for NEW customers. Its row is written by the
   * customer service's registration hook below and read by the bot's gate and the mini app's.
   */
  const startCaptchaService = new StartCaptchaService({
    captchas: new DrizzleStartCaptchaRepository(database.db),
    features: featureFlagResolver,
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
    images: PNG_CAPTCHA_IMAGE_RENDERER,
  });
  const customerService = new CustomerService({
    newCustomers: newCustomerGate,
    referrals: referralProgram,
    captcha: startCaptchaService,
    repository: customerRepository,
    guard,
    audit,
    opsLog,
    sessions,
    // The same reader every other write path uses. Panels was the one module that
    // skipped it, which let a stopped tenant be given new panels.
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
    // Spec §9: whether a customer may stop promotional messages at all.
    features: featureFlagResolver,
    // FIX-05: where an anti-spam block's operational event goes when it cannot be written.
    logger,
  });

  /**
   * Products, under the FROZEN `catalog.*` permissions.
   *
   * The same platform dependencies every other write path takes, `scopeActivity`
   * included — the reader panels once skipped, which let a stopped tenant be given new
   * rows. No outbox: the event catalogue declares no product event and
   * `AGGREGATE_TYPES` has no `Product`, so a product mutation's evidence is its audit
   * row.
   */
  /*
   * The panel stack's two repositories and the sales gate, constructed HERE
   * because this is the first place they are needed: the customer catalogue
   * hides a product whose panel cannot take one more service, and an order
   * confirmation takes the slot before any money moves.
   */
  const panelRepository = new DrizzlePanelRepository(database.db);
  const panelCapacity = new DrizzlePanelCapacityRepository(database.db);
  /*
   * WP-A8: a panel's operator policy. ONE reader, handed to every customer-action
   * decision — commercial actions, customer operations, subscription files, delivery —
   * so the question "may a customer do this on this panel" has one answer.
   */
  const panelPolicyRepository = new DrizzlePanelPolicyRepository(database.db);
  const panelPolicyReader = new PanelPolicyReader(panelPolicyRepository);
  // R11 A4: «فقط فایل، بدون لینک ساب» — the one reader every link-showing place asks.
  const rickpanelSupportRepository = new DrizzleRickpanelSupportRepository(database.db);
  const wordsInsteadOfLink = async (scope: TenantContext, panelId: string, tx?: unknown) => {
    const config = await rickpanelSupportRepository.config(scope, panelId, tx);
    return config?.wordsEnabled === true && config.deliveryChoice === 'PHRASE';
  };
  const panelFilesOnlyReader = new PanelFilesOnlyReader(panelRepository, wordsInsteadOfLink);
  const panelQrOptionsReader = new PanelQrOptionsReader(panelRepository);
  const panelSalesGate = new PanelSalesGate({
    panels: panelRepository,
    capacity: panelCapacity,
    ids,
    clock,
    /*
     * The SERVICE list, and the same one `panelOperability` below passes for the
     * same reason: a provider can legitimately have a connection adapter — enough
     * to probe it and report it healthy — and no code that can create a user.
     *
     * Sharing the constant rather than the closure keeps the two evaluators
     * independent, which they must stay; sharing the LIST is what stops them
     * disagreeing about which providers this release can actually deliver on.
     */
    serviceAdapterExists: (providerType) =>
      SERVICE_PROVIDER_TYPES.includes(providerType as (typeof SERVICE_PROVIDER_TYPES)[number]),
  });
  /*
   * Phase C3: automatic balancing over the SAME sales gate — its verdicts are the only
   * "may place here" — read by the draft (where an account goes) and by the catalogue
   * (what may be offered). The flag and the strategy are read in the caller's transaction.
   */
  const panelPlacement = new PanelPlacementService({
    panels: panelRepository,
    sales: panelSalesGate,
    enabled: (scope, tx) => featureFlagResolver.isEnabled(scope, 'panel_auto_balancing', tx),
    strategy: async (scope, tx) =>
      (await settingsResolver.resolve(scope, 'panels.balancing.strategy', tx))
        .value as PanelBalancingStrategy,
    clock,
  });
  const orderPlacementRepository = new DrizzleOrderPlacementRepository(database.db);

  /*
   * Constructed HERE rather than beside `OrderService`, which was its only reader
   * until the admin surfaces existed. Two consumers now share this one instance for
   * the reason the Telegram wiring states below: two repositories are two views of
   * the same rows, and nothing in the type system would notice them diverging.
   */
  const productCategoryRepository = new DrizzleProductCategoryRepository(database.db);

  /*
   * Built before the catalogue (R11 A9): `ProductService` lists a customer's personal
   * discount through `personalListPrices`, the same boundary every draft is priced at.
   */
  const discountRepository = new DrizzleDiscountRepository(database.db);
  const cashbackRuleRepository = new DrizzleCashbackRuleRepository(database.db);
  const orderCashbackRepository = new DrizzleOrderCashbackRepository(database.db);
  const pricingService = new PricingService({
    referrals: referralProgram,
    resellers: resellerService,
    discounts: discountRepository,
    cashbackRules: cashbackRuleRepository,
    orderCashback: orderCashbackRepository,
    outbox,
    ids,
    // R10 D3: the customer's personal discount, behind `personal_discount`.
    personalDiscounts: personalDiscountRepository,
    featureFlags: featureFlagResolver,
  });
  const productService = new ProductService({
    resellers: resellerService,
    pricing: pricingService,
    panelSales: panelSalesGate,
    placement: panelPlacement,
    repository: productRepository,
    /*
     * Membership only, never a panel projection.
     *
     * A product may not name another tenant's panel. `products_tenant_panel_fk`
     * (migration 0037) is what makes that true; this is what makes the refusal a
     * named 404 rather than an integrity violation reported as a 500.
     */
    panels: new DrizzlePanelDirectory(database.db),
    /* The category a product names, checked to exist in the tenant under a SHARE lock. */
    categories: productCategoryRepository,
    /* `sales.currency`. A product is priced in what the tenant sells in, or refused. */
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });

  const legacyInvoiceArchiveService = new LegacyInvoiceArchiveService({
    repository: new DrizzleLegacyInvoiceArchiveRepository(database.db),
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
    codeVersion: config.BUILD_VERSION,
  });

  const legacyProductReviewService = new LegacyProductReviewService({
    repository: new DrizzleLegacyProductReviewRepository(database.db),
    products: productService,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  /**
   * Program Item 14 (`docs/legacy-migration/hidden-legacy-products.md`): one hidden product
   * per legacy tariff shape, on the same product repository, so a migrated service renews
   * through the ordinary renewal path and the one pricing boundary.
   */
  const legacyProductService = new LegacyProductService({
    shapes: new DrizzleLegacyProductShapeRepository(database.db),
    products: productRepository,
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  const digitalCatalog = new DigitalCatalogService({
    repository: new DrizzleDigitalCatalogRepository(database.db),
    guard,
    audit,
    outbox,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });

  /**
   * Categories, under the SAME `catalog.*` permissions as products.
   *
   * `permissions.ts` labels those two keys "View products and categories" and "Create
   * or edit products and categories", so an operator holding them can already do this
   * by the product's own promise. A `categories.edit` invented here would have meant a
   * contracts change and a migration backfilling grants into every existing role, to
   * deliver a separation nobody asked for.
   *
   * It takes `productRepository` as well, for the one write that moves a product
   * between categories — the CATEGORY owns that, because what it has to be atomic with
   * is the destination category's continued existence.
   */
  const productCategoryService = new ProductCategoryService({
    categories: productCategoryRepository,
    products: productRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });

  /**
   * Service add-ons, under the SAME `catalog.*` permissions as products.
   *
   * The same kind of thing — a priced offer an operator curates — so the same pair.
   * Its own permissions would have meant a contracts change, a migration backfilling
   * grants into every existing role, and an operator who can edit the catalogue
   * discovering they cannot edit half of it.
   *
   * No `panels` dependency, and that is not an omission: an add-on names no panel. What
   * decides whether a customer may buy one is the SERVICE's panel and its declared
   * capability, asked by `decideOperability` where the operation is planned.
   */
  const serviceAddonRepository = new DrizzleServiceAddonRepository(database.db);

  const addonRateRepository = new DrizzleAddonRateRepository(database.db);
  // WP-A5, W01: a rate's panel / product scope, checked against THIS tenant.
  const addonScopeTargets = {
    panelExists: async (scope: TenantContext, panelId: string, tx: TransactionScope) =>
      (await panelRepository.find(scope, panelId, tx)) !== null,
    productExists: async (scope: TenantContext, productId: string, tx: TransactionScope) =>
      (await productRepository.findById(scope, productId as ProductId, tx)) !== null,
  };
  const addonRateService = new AddonRateService({
    repository: addonRateRepository,
    settings: settingsResolver,
    scopeTargets: addonScopeTargets,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });

  const serviceAddonService = new ServiceAddonService({
    repository: serviceAddonRepository,
    /* `sales.currency`. An add-on is priced in what the tenant sells in, or refused. */
    settings: settingsResolver,
    scopeTargets: addonScopeTargets,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });

  /**
   * The invoice line a commercial order carries.
   *
   * ONE instance, shared by the service that writes it and the settlement path that
   * reads it, so a replay handled by either is seen by both — the same reason
   * `customerRepository` is built here rather than inline.
   */
  const commercialActionRepository = new DrizzleCommercialActionRepository(database.db);

  /**
   * WP-A6: the operator's configured locations and the customers' frozen change requests,
   * and the ONE evaluator of what a service may be moved to. One instance of each, shared
   * by the admin surface, the quote, the confirmation, the free request, settlement and
   * the provisioner, so none of them can read a different answer.
   */
  const serviceLocationRepository = new DrizzleServiceLocationRepository(database.db);
  /**
   * Pre-support A6: the operator's label for the initial location of the panel a service
   * is on NOW — what the card and the delivery card say a never-moved service is in.
   */
  const panelInitialLocationLabel = async (
    scope: TenantContext,
    panelId: string,
  ): Promise<string | null> =>
    initialLocationOf(await serviceLocationRepository.forPanel(scope, panelId))?.label ?? null;
  const locationChangeRepository = new DrizzleLocationChangeRepository(database.db);
  const customerLocationOverrides = new DrizzleCustomerLocationOverrideRepository(database.db);
  const locationChangePolicy = new LocationChangePolicy({
    locations: serviceLocationRepository,
    changes: locationChangeRepository,
    overrides: customerLocationOverrides,
    settings: settingsResolver,
    clock,
  });
  const serviceLocationAdminService = new ServiceLocationAdminService({
    repository: serviceLocationRepository,
    targets: {
      panelExists: async (scope, panelId, tx) =>
        (await panelRepository.find(scope, panelId, tx)) !== null,
      productPanel: async (scope, productId, tx) => {
        const product = await productRepository.findById(scope, productId as ProductId, tx);
        return product === null ? undefined : product.panelId;
      },
    },
    /*
     * Where a panel's never-moved services are frozen before its initial location changes.
     * A closure, because the service repository is built further down: it is read when a
     * write runs, never at construction.
     */
    services: {
      recordLocationForUnmoved: (scope, panelId, location, legalFrom, now, tx) =>
        serviceRepository.recordLocationForUnmoved(scope, panelId, location, legalFrom, now, tx),
    },
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });

  /**
   * The wallet, under the FROZEN `users.wallet.*` permissions.
   *
   * `operationId` is bound HERE and not inside the service, for the reason
   * `operation.ts` gives: `packages/contracts` depends on nothing, so the hash is a
   * port the composition root supplies. One binding, so every movement's reference is
   * derived the same way in every process.
   */
  const walletRepository = new DrizzleWalletRepository(database.db);
  const walletService = new WalletService({
    repository: walletRepository,
    customers: customerRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    settings: settingsResolver,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
    operationId: (key) => operationIdFor('payment', key),
  });
  const legacyServiceCandidateRepository = new DrizzleLegacyServiceCandidateRepository(database.db);
  const legacyServiceReview = new LegacyServiceReviewService({
    repository: legacyServiceCandidateRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
  });
  const legacyCutover = new LegacyCutoverService({
    repository: new DrizzleLegacyCutoverRepository(database.db),
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const migrationOpeningBalance = new MigrationOpeningBalanceService({
    repository: walletRepository,
    customers: customerRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    settings: settingsResolver,
    uow,
    outbox,
    clock,
    ids,
  });
  const legacyReviewQueue = new LegacyReviewQueueService({
    repository: new DrizzleLegacyImportRepository(database.db),
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    outbox,
    idempotency,
    clock,
  });
  const customerBotLink = new CustomerBotLinkService({
    repository: new DrizzleCustomerBotLinkRepository(database.db),
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    clock,
    scopeActivity: tenants,
  });
  const customerPrune = new CustomerPruneService({
    repository: new DrizzleCustomerPruneRepository(database.db),
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    clock,
    scopeActivity: tenants,
  });

  // ---------------------------------------------------------------------------
  // Control plane
  // ---------------------------------------------------------------------------

  /**
   * Orders, up to the boundary where money begins.
   *
   * Constructed HERE, after the settings resolver, because the draft's hold is an
   * operator setting (`sales.order_expiry_minutes`) and a service that hard-coded a
   * window would be a service the setting silently does not configure.
   *
   * It takes the same product and customer repositories the two services above hold —
   * one instance each, so there is one statement of each tenancy rule rather than two
   * that can drift. It takes the outbox because `OrderConfirmed` is a declared event
   * with a declared aggregate, which is exactly what products did not have.
   */
  /*
   * ONE payment repository for the order service, the payment service and the expiry lane.
   *
   * It used to be constructed inline at the payment service. Two instances would work
   * and would be two places for a later change to reach one of, which is how the probe
   * core came to have a copy — and this one is the object holding the conditional
   * UPDATEs that make the whole module's concurrency claims true.
   *
   * Constructed HERE, above the order service, because 4H gives a customer's own order
   * cancellation a narrow lane into it: a cancelled order must not leave a live
   * transfer instruction behind.
   */
  const paymentRepository = new DrizzlePaymentRepository(database.db);
  const paymentAccountRepository = new DrizzlePaymentAccountRepository(database.db);
  const paymentDestinationRepository = new DrizzlePaymentDestinationRepository(database.db);
  const receiptCaptureRepository = new DrizzleReceiptCaptureRepository(database.db);
  const paymentReceiptRepository = new DrizzlePaymentReceiptRepository(database.db);

  const orderRepository = new DrizzleOrderRepository(database.db);
  /*
   * The username lane, built before the order service that takes it.
   *
   * Three pieces, and each is a different question: the repository holds the rows, the
   * allocator decides the name, and the lane is the narrow port the orders module sees
   * — so `OrderService` does not acquire a panel repository to answer a question that
   * is not about orders. Same argument as `PanelSalesGate` beside it.
   */
  const serviceUsernameRepository = new DrizzleServiceUsernameRepository(database.db);
  const usernameLane = new PanelUsernameLane({
    allocator: new UsernameAllocator({
      repository: serviceUsernameRepository,
      ids,
      secrets: serviceSecrets,
      // The SAME hasher the operation ids use. `{customer4}` and `{order4}` have to
      // be stable across processes and replays, and two hashers is two answers.
      hash: sha256Hex,
    }),
    repository: serviceUsernameRepository,
    captures: new DrizzleUsernameCaptureRepository(database.db),
    ids,
    panels: panelRepository,
    customers: customerRepository,
  });
  /*
   * The pricing engine's door (WP8), built before the two services that price through
   * it. `docs/wp8-pricing-audit.md` P1: checkout, a customer's code, the commercial
   * actions and the operator's preview all come through this one object.
   */
  /*
   * Resellers (WP9-B, `docs/wp9-reseller-audit.md`): one runtime service every commercial
   * path asks — standing, entitlements, pricing layer, credit, purchase record — and the
   * operator's administration beside it.
   */
  const resellerAdminService = new ResellerAdminService({
    resellers: resellerRepository,
    customers: customerRepository,
    products: productRepository,
    categories: productCategoryRepository,
    panels: panelRepository,
    bots: botInstances,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
    wallet: walletRepository,
    settings: settingsResolver,
    auditHistory: new DrizzleAuditHistoryReader(database.db),
    outbox,
  });
  /*
   * The operator's half of pricing (P12): the two rule catalogues and the read-only
   * preview. The preview is handed `pricingService` itself, so what an operator is
   * shown is what checkout would charge.
   */
  const discountAdminService = new DiscountAdminService({
    discounts: discountRepository,
    products: productRepository,
    categories: productCategoryRepository,
    customers: customerRepository,
    /* `sales.currency`: a fixed amount in any other currency would never apply. */
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });
  const cashbackRuleAdminService = new CashbackRuleAdminService({
    rules: cashbackRuleRepository,
    products: productRepository,
    categories: productCategoryRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });
  const pricingReadService = new PricingReadService({
    pricing: pricingService,
    products: productRepository,
    addons: serviceAddonRepository,
    customers: customerRepository,
    orders: orderRepository,
    discounts: discountRepository,
    orderCashback: orderCashbackRepository,
    resellerTerms: resellerRepository,
    guard,
    clock,
  });
  const discountCodeCaptureRepository = new DrizzleDiscountCodeCaptureRepository(database.db);
  const customerCaptureRepository = new DrizzleCustomerCaptureRepository(database.db);
  /*
   * Package D — the custom service. One pricer, asked by the location list, the typed
   * volume, the draft and the confirmation alike, so none of them can price differently.
   */
  const customServiceRuleRepository = new DrizzleCustomServiceRuleRepository(database.db);
  const customServiceLocationRepository = new DrizzleCustomServiceLocationRepository(database.db);
  const orderCustomServiceTermsRepository = new DrizzleOrderCustomServiceTermsRepository(
    database.db,
  );
  const customServicePricer = new CustomServicePricer({
    rules: customServiceRuleRepository,
    locations: customServiceLocationRepository,
    panelSales: panelSalesGate,
    resellers: resellerService,
    features: featureFlagResolver,
    settings: settingsResolver,
  });
  const customServiceAdminService = new CustomServiceAdminService({
    rules: customServiceRuleRepository,
    locations: customServiceLocationRepository,
    terms: orderCustomServiceTermsRepository,
    panels: panelRepository,
    customers: customerRepository,
    tiers: resellerRepository,
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });
  const orderService = new OrderService({
    wallet: walletRepository,
    customService: { pricer: customServicePricer, terms: orderCustomServiceTermsRepository },
    placement: panelPlacement,
    placements: orderPlacementRepository,
    pricing: pricingService,
    resellers: resellerService,
    discountCodes: discountCodeCaptureRepository,
    captures: customerCaptureRepository,
    panelSales: panelSalesGate,
    categories: productCategoryRepository,
    usernames: usernameLane,
    repository: orderRepository,
    /*
     * The NARROW payment lane, not the repository.
     *
     * Two methods, both scoped to one order. Handing the order service the payment
     * repository would also hand it `confirm`, and an order command able to mark money
     * as received is exactly the boundary `OrderPaymentLane` exists to draw.
     */
    payments: {
      claimedPendingFor: (scope, orderId, tx) =>
        paymentRepository.hasClaimedPendingForOrder(scope, orderId, tx),
      checkoutHeldFor: (scope, orderId, now, tx) =>
        paymentRepository.hasCheckoutHeldPendingForOrder(scope, orderId, now, tx),
      providerReviewFor: (scope, orderId, tx) =>
        paymentRepository.hasProviderReviewOrUnknownForOrder(scope, orderId, tx),
      withdrawPendingFor: (scope, orderId, now, tx) =>
        paymentRepository.cancelPendingForOrder(scope, orderId, now, tx),
    },
    products: productRepository,
    customers: customerRepository,
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    outbox,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
  });
  /**
   * Payments, and the one place `SETTLE` is taken.
   *
   * It holds the ORDER and WALLET repositories rather than their services, and that is
   * deliberate: the debit, the confirmation and the order transition commit in ONE
   * transaction, and a service call would open its own. A payment that moved money but
   * left the order unpaid is the state this wiring makes unrepresentable.
   *
   * The same `operationId` binding the wallet uses, so a reference derived from one
   * idempotency key is the same value in every process.
   */
  /**
   * Services and the operations that create them.
   *
   * Constructed BEFORE payments, because payments holds it: the service a settled
   * order is owed is written in the settling transaction, which is what makes
   * exactly-once a unique index rather than a worker's discipline.
   *
   * The executor that acts on what this plans is built further down, after the panel
   * stack it needs exists.
   */
  /*
   * Constructed here rather than beside the rest of the panel stack, because this is
   * where it is first needed: the provisioning service asks whether a panel can be
   * operated before it plans a retry, and that question must be answerable without
   * decrypting anything.
   */
  const serviceRepository = new DrizzleServiceRepository(database.db);
  const renewalFacts = new DrizzleRenewalFactsReader(database.db);
  const purchaseTitle = async (scope: TenantContext, orderId: string) =>
    (await serviceRepository.purchaseTitles(scope, [orderId])).get(orderId) ?? null;
  const operationRepository = new DrizzleOperationRepository(database.db);
  // R3 item 10: the service card a customer's disable or enable was asked from.
  const operationCardRepository = new DrizzleOperationCardRepository(database.db);
  /**
   * A narrow closure, not the panel repository, and ONE of it.
   *
   * It answers from the panel's own fields and a credential SUMMARY — three timestamps,
   * no values — so a surface asking "can this be retried" cannot materialise a password
   * to find out. `decideOperability` is the single place that decision is made, here, in
   * the executor, and now in the commercial path that refuses before any money moves.
   *
   * Shared rather than copied, because two copies would be two chances for a Sanaei
   * service to be refused by one caller and charged by the other.
   */
  const panelOperability = {
    operability: async (
      scope: TenantContext,
      panelId: string,
      type: OperationType,
      tx?: unknown,
    ) => {
      const view = await panelRepository.find(scope, panelId, tx as never);
      const decided = decideOperability({
        panel:
          view === null
            ? null
            : {
                status: view.panel.status,
                providerType: view.panel.providerType,
                baseUrl: view.panel.baseUrl,
                archivedAt: view.panel.archivedAt,
                activation: view.panel.activation,
              },
        credentials: view?.credentials ?? null,
        type,
        // The SERVICE list, not the connection one. `panel-operability.ts` documents
        // this field as "code exists that can create a user", and a provider can
        // legitimately have a connection adapter and no service half.
        serviceAdapterExists:
          view !== null && SERVICE_PROVIDER_TYPES.includes(view.panel.providerType),
      });
      /*
       * WP-A5: extra users are offered, drafted, confirmed and settled only where the
       * adapter has BOTH device-limit methods as well as the declaration the descriptor
       * check above just read — the same three-question guard the executor applies — so a
       * declaration that outran its methods can never draw a button or take money.
       */
      if (
        decided.ok &&
        type === 'ADD_DEVICES' &&
        !canAdjustDeviceLimit(providerServiceAdapter(decided.providerType))
      ) {
        return { ok: false as const, reason: 'CAPABILITY_UNSUPPORTED' as const };
      }
      /*
       * WP-A6: the same three-question guard for a move — the read, the write and the
       * declaration — so a declaration that outran its methods can never draw «🌍 تغییر
       * لوکیشن», quote a price or plan an operation.
       */
      if (
        decided.ok &&
        type === 'CHANGE_LOCATION' &&
        !canChangeLocation(providerServiceAdapter(decided.providerType))
      ) {
        return { ok: false as const, reason: 'CAPABILITY_UNSUPPORTED' as const };
      }
      return decided;
    },
  };

  const provisioningService = new ProvisioningService({
    panelSales: panelSalesGate,
    services: serviceRepository,
    operations: operationRepository,
    panels: panelOperability,
    uow,
    guard,
    audit,
    clock,
    ids,
    idempotency,
    operationId: (key) => operationIdFor('provider', key),
    // The same tenant kill switch every other write path reads.
    scopeActivity: tenants,
    // From the system CSPRNG, never from the id generator: see the binding's own note.
    secrets: serviceSecrets,
    usernames: serviceUsernameRepository,
    // A customer's own rotation (WP6-C): its flag, its cooldown, and the block check.
    features: featureFlagResolver,
    settings: settingsResolver,
    customers: customerRepository,
    panelPolicy: panelPolicyReader,
    cards: operationCardRepository,
    // WP-A6: a paid move's frozen target, read at settlement by its order.
    locationChanges: locationChangeRepository,
  });

  /**
   * Buying something for a service that already exists.
   *
   * It takes the SAME `panelOperability` closure the executor does, so a Sanaei-backed
   * service is refused here — before an order exists and before any money moves — with
   * the same answer the executor would have given after it. Two copies of that decision
   * would be two chances for a service to be refused by one and charged by the other.
   *
   * It writes the order and the invoice line and nothing else: payment is
   * `PaymentService`, unchanged, because a commercial order is an ordinary
   * `AWAITING_PAYMENT` order and wallet settlement works on it without knowing it is one.
   */
  const customAddonPolicy = new CustomAddonPolicy({
    rates: addonRateRepository,
    panelPolicy: panelPolicyReader,
    settings: settingsResolver,
    features: featureFlagResolver,
  });
  const commercialActionService = new CommercialActionService({
    customAddons: customAddonPolicy,
    wallet: walletRepository,
    resellers: resellerService,
    pricing: pricingService,
    services: serviceRepository,
    operations: operationRepository,
    products: productRepository,
    categories: productCategoryRepository,
    addons: serviceAddonRepository,
    orders: orderRepository,
    actions: commercialActionRepository,
    panels: panelOperability,
    panelPolicy: panelPolicyReader,
    settings: settingsResolver,
    // R11 B4: `location_remaining_display` gates the remaining location changes line.
    features: featureFlagResolver,
    // WP-A6: the paid location change's evaluator and its frozen change request.
    locations: locationChangePolicy,
    locationChanges: locationChangeRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });

  /** WP-A6: a customer's FREE location change — asked for, not bought. */
  const locationChangeService = new LocationChangeService({
    services: serviceRepository,
    policy: locationChangePolicy,
    changes: locationChangeRepository,
    provisioning: provisioningService,
    resellers: resellerService,
    panels: panelOperability,
    panelPolicy: panelPolicyReader,
    guard,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });

  /**
   * The one way any producer queues a customer notification.
   *
   * Built here rather than per-producer so that the three parts that are easy to get
   * wrong — the id existing before the insert, the bot being the customer's OWN, and
   * the write landing inside the caller's transaction — have one implementation.
   *
   * The repository is constructed here too and shared with the dispatcher below, so a
   * producer and the lane that drains it cannot disagree about the table.
   */
  const customerNotificationRepository = new DrizzleCustomerNotificationRepository(database.db);
  // Codex review of PR #296: the burst alarm counts reminders as they are raised.
  const reminderRaiseCounter = new DrizzleReminderRaiseCounter();
  const customerNotifier = new CustomerNotifier({
    notifications: customerNotificationRepository,
    raises: reminderRaiseCounter,
    bots: {
      /*
       * The bot the customer FIRST wrote to, which is the only durable link this
       * release records. `OQ-PROV-02` carries the column that would let a purchase name
       * the bot it came through; until then this is the honest answer rather than an
       * invented one, and it is the same value `DeliveryService` uses.
       */
      botFor: async (scope, customerId, tx) => {
        const found = await customerRepository.findById(scope, customerId, tx);
        return found?.firstBotInstanceId ?? null;
      },
    },
    ids,
  });
  /*
   * Reseller-phase PR-6 (§5.9): a reseller's dedicated bot. The fee service debits each period
   * under the wallet lock and stops/resumes through the expiry sweep's lifecycle step; the
   * request service is both sides of the request and the two hosting hooks above.
   */
  const resellerBotRepository = new DrizzleResellerBotRepository(database.db);
  const resellerBotFees = new ResellerBotFeeService({
    repository: resellerBotRepository,
    hosting: hostingRepository,
    system: hostingSystemPath,
    wallet: walletRepository,
    notifier: customerNotifier,
    settings: settingsResolver,
    scopeActivity: tenants,
    audit,
    opsLog,
    outbox,
    uow,
    clock,
    ids,
  });
  const resellerBots = new ResellerBotRequestService({
    repository: resellerBotRepository,
    resellers: resellerRepository,
    wallet: walletRepository,
    fees: resellerBotFees,
    telegram: telegramBotGateway,
    cipher,
    section: hostingSection,
    owner: hostingOwner,
    activation: hostedActivation,
    notifier: customerNotifier,
    settings: settingsResolver,
    scopeActivity: tenants,
    guard,
    sessions,
    idempotency,
    audit,
    opsLog,
    outbox,
    uow,
    clock,
    ids,
    installationTenantId: () => installationTenantId,
    reservedHosts: reservedHostsOf(config),
  });

  const paymentGatewayRepository = new DrizzlePaymentGatewayRepository(database.db);

  /*
   * WP11A — the external gateway. ONE adapter per provider, and TonPays is the only one:
   * the only code that speaks its HTTP. Everything else asks through the provider-neutral
   * port. The callback URL is generated from the tenant's registered public origin.
   */
  /*
   * Round 11 A8: ONE rate limiter for both TonPays adapters — a token bucket per API key, inside
   * the TonPays HTTP client, so every TonPays endpoint (create, check, card change, receipt,
   * cancel, refund) is paced and a 429 pauses the key. Its pace is the installation tenant's
   * settings (the tenant the worker serves), re-read at most once a minute; until a tenant is
   * provisioned, or if a read fails, the conservative defaults.
   */
  const tonpaysLimiter = new TonPaysRateLimiter({
    clock,
    logger,
    pacingFor: async (route) => {
      if (installationTenantId === null) return {};
      const scope = { tenantId: installationTenantId, botInstanceId: null };
      const [callsPerMinute, burst] = await Promise.all([
        settingsResolver.valueOf<number>(scope, TONPAYS_PACING_SETTING_KEYS[route]),
        settingsResolver.valueOf<number>(scope, TONPAYS_PACING_BURST_SETTING_KEY),
      ]);
      return { callsPerMinute, burst };
    },
  });
  const tonpaysAdapter = new TonPaysAdapter({ limiter: tonpaysLimiter });
  const tonPaysV2Adapter = new TonPaysV2Adapter(options.tonPaysV2Fetch);
  const scopedTonPaysV2Adapter = (scope: TenantContext | undefined) => {
    if (scope === undefined) return tonPaysV2Adapter;
    return new TonPaysV2Adapter(options.tonPaysV2Fetch, (elapsedMs) =>
      providerDiagnostics.recordTonPaysV2ResponseTime(scope.tenantId, elapsedMs),
    );
  };
  /*
   * TonPays Telegram (`docs/tonpays-telegram-gateway-audit.md`): a SEPARATE adapter for the
   * custom API — its own paths, its own key, a payee card instead of a link, a card change
   * and a receipt upload. It shares the website adapter's request and classifier, never a
   * key. Not accepted against the real provider yet (`OQ-WP10-01`).
   */
  const tonpaysTelegramAdapter = new TonPaysTelegramAdapter({ limiter: tonpaysLimiter });
  /*
   * NOWPayments (`docs/nowpayments-gateway-audit.md`): the hosted crypto invoice. Its own
   * adapter, the only code that speaks its HTTP; priced from the central USDT quote; its IPN
   * verified against the tenant's stored secret and still only a hint. Not accepted against
   * the real provider yet (`OQ-NP-01`).
   */
  const nowpaymentsAdapter = new NowPaymentsAdapter();
  /*
   * CentralPay (`docs/centralpay-gateway-audit.md`): redirect + verify. Its own adapter, the
   * only code that speaks its HTTP; `getLink` with the API key, `verify` with the SEPARATE
   * verify key; no webhook. Not accepted against the real provider yet (`OQ-CP-01`).
   */
  const centralpayAdapter = new CentralPayAdapter();
  /*
   * TetraPay (`docs/tetrapay-gateway-audit.md`): create in rial, settle ONLY by
   * `POST /payments/{token}/verify`. Its own adapter, the only code that speaks its HTTP. Its
   * host is not yet known (`OQ-TP-01`), so until the contract constant names it every call is
   * refused as configuration and nothing is sent. Not accepted against the real provider yet.
   */
  const tetrapayAdapter = new TetraPayAdapter();
  const tetrapaySandboxAdapter = new TetraPayAdapter({ environment: 'SANDBOX' });
  /*
   * Rialit (`docs/rialit-gateway-audit.md`): create in Toman with the customer's Telegram id,
   * settle ONLY by `GET /status/{token}`; its unsigned webhook is a hint. Not accepted against
   * the real provider yet (`OQ-RL-01`); the route starts DISABLED.
   */
  const rialitAdapter = new RialitAdapter();
  /*
   * Round 10 C1 — the custom gateway (`docs/protocols/custom-gateway.md`): Nexa's OWN bridge
   * protocol, at a base URL the OPERATOR typed. So never `fetch`: every call goes through a
   * `SafeHttpClient` under the installation's URL policy (the panels' one — DNS pinned, no
   * redirect, no loopback, link-local or own-network target, https enforced by the adapter), the
   * same CA bundle as the panel calls, the protocol's 15 s budget and 64 KiB cap, and no retry
   * (a create is never re-sent; an inquiry is re-asked by the lane's own schedule).
   */
  const customGatewayUrlPolicy = panelUrlPolicy(
    config,
    outboundAllowList,
    () => installationTenantId,
  );
  const customGatewayHttp = new SafeHttpClient({
    ...customGatewayUrlPolicy,
    ...(config.PANEL_HTTP_CA_FILE === undefined
      ? {}
      : { caCertificates: [readFileSync(config.PANEL_HTTP_CA_FILE, 'utf8')] }),
    totalTimeoutMs: CUSTOM_GATEWAY_TIMEOUT_MS,
    maxResponseBytes: CUSTOM_GATEWAY_MAX_RESPONSE_BYTES,
    maxRetries: 0,
  });

  /*
   * Package A — Telegram Stars. The invoice is sent with the ATTEMPT's bot token through
   * the one Telegram call module, bounded by the same send timeout every customer message
   * uses.
   */
  const starsAdapter = new TelegramStarsAdapter({
    apiBaseUrl: config.TELEGRAM_API_BASE_URL,
    timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
  });
  const gatewayAdapters = (
    provider: PaymentGatewayProvider,
    scope?: TenantContext,
  ): ExternalGatewayAdapter | null => {
    switch (provider) {
      case 'TONPAYS':
        return tonpaysAdapter;
      case 'TELEGRAM_STARS':
        return starsAdapter;
      case 'TONPAYS_TELEGRAM':
        return tonpaysTelegramAdapter;
      case 'TONPAYS_V2':
        return scopedTonPaysV2Adapter(scope);
      case 'NOWPAYMENTS':
        return nowpaymentsAdapter;
      case 'CENTRALPAY':
        return centralpayAdapter;
      case 'TETRAPAY':
        return tetrapayAdapter;
      case 'RIALIT':
        return rialitAdapter;
      case 'CUSTOM':
        return new CustomGatewayAdapter({
          http:
            scope === undefined ? customGatewayHttp : customGatewayHttp.forTenant(scope.tenantId),
        });
      case 'MANUAL_TRANSFER':
        return null;
      default:
        // A provider a LATER release added (seen after a rollback): no adapter, never undefined.
        return null;
    }
  };
  /**
   * The card-transfer capability (audit §5.2), resolved by DESCRIPTOR, never by `instanceof`:
   * only a route whose `invoiceForm` is `CARD_TRANSFER` has one.
   */
  const cardTransferAdapters = (
    provider: PaymentGatewayProvider,
    scope?: TenantContext,
  ): CardTransferGatewayAdapter | null =>
    provider === 'TONPAYS_V2'
      ? scopedTonPaysV2Adapter(scope)
      : PAYMENT_GATEWAY_DESCRIPTORS[provider].invoiceForm === 'CARD_TRANSFER' &&
          provider === 'TONPAYS_TELEGRAM'
        ? tonpaysTelegramAdapter
        : null;
  const gatewayCardTransferRepository = new DrizzleGatewayCardTransferRepository(database.db);
  // Round 6: cancels, refunds and the provider's latest word on what the customer owes.
  const gatewayProviderRequestRepository = new DrizzleGatewayProviderRequestRepository(database.db);
  const refundCardSealer = new SecretCipherRefundCardSealer(credentialCipher);
  const gatewayInvoiceRepository = new DrizzleGatewayInvoiceRepository(database.db);
  const gatewayCredentialStore = new DrizzleGatewayCredentialStore(
    database.db,
    credentialCipher,
    () => ids.uuid(),
  );
  const tonPaysV2Inbox = new DrizzleTonPaysV2CallbackInbox(database.db);
  const tonPaysV2CallbackIngress = new TonPaysV2CallbackIngress({
    clock,
    uow,
    scopeActivity: tenants,
    inbox: tonPaysV2Inbox,
    authenticate: authenticateTonPaysV2Callback,
    readKeys: (scope, accountId, tx) =>
      gatewayCredentialStore.readTonPaysV2CallbackKeys(scope, accountId, clock.now(), tx),
    countCallback: (scope, outcome) =>
      providerDiagnostics.countTonPaysV2Callback(scope.tenantId, outcome),
  });
  const tonPaysV2CallbackWorker = new TonPaysV2CallbackWorker({
    clock,
    uow,
    scopeActivity: tenants,
    inbox: tonPaysV2Inbox,
    invoices: gatewayInvoiceRepository,
    logger,
  });
  const publicOrigins = new DrizzlePublicOriginReader(database.db);
  const gatewayCallbackUrlFor = async (
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: TransactionScope,
  ): Promise<string | null> => {
    if (gatewayAdapters(provider) === null || scope.tenantId === null) return null;
    const origin = await publicOrigins.originFor(scope, tx);
    if (provider === 'TONPAYS_V2') {
      if (origin === null || !origin.startsWith('https://')) return null;
      const accountId = await gatewayCredentialStore.accountIdFor(scope, provider, tx);
      return accountId === null
        ? null
        : `${origin}${tonPaysV2CallbackPath(scope.tenantId, accountId)}`;
    }
    // A browser-return route (CentralPay) is sent its RETURN URL base; it takes no webhook.
    return PAYMENT_GATEWAY_DESCRIPTORS[provider].browserReturn
      ? gatewayReturnUrl(origin, provider, scope.tenantId)
      : gatewayCallbackUrl(origin, provider, scope.tenantId);
  };

  const gatewayCallBudget = new DrizzleGatewayCallBudget(database.db);
  const tonPaysV2Refunds = new TonPaysV2RefundReconciliation({
    clock,
    uow,
    scopeActivity: tenants,
    logger,
    refunds: new DrizzleTonPaysV2RefundReconciliationRepository(database.db),
    lookup: async (scope, claim) => {
      const credential = await gatewayCredentialStore.readVersioned(scope, 'TONPAYS_V2');
      if (credential?.id !== claim.providerAccountId)
        return { kind: 'UNKNOWN', reason: 'ACCOUNT_UNAVAILABLE' };
      const invoice = await gatewayInvoiceRepository.findByPayment(scope, claim.paymentId);
      if (
        invoice?.tonPaysV2?.accountId !== credential.id ||
        invoice.providerInvoiceId !== claim.invoiceId
      ) {
        return { kind: 'UNKNOWN', reason: 'ACCOUNT_UNAVAILABLE' };
      }
      if (
        !(await gatewayCallBudget.take(
          scope,
          'TONPAYS_V2',
          tonPaysV2Adapter.inquiryBudgetPerMinute,
          clock.now(),
        ))
      ) {
        return { kind: 'UNKNOWN', reason: 'RATE_LIMITED', retryAfterMs: 60_000 };
      }
      const adapter = scopedTonPaysV2Adapter(scope);
      if (invoice.tonPaysV2.credentialSetAt !== credential.setAt.toISOString()) {
        if (invoice.providerUserId == null)
          return { kind: 'UNKNOWN', reason: 'ACCOUNT_UNAVAILABLE' };
        const proof = await adapter.probeCredential(credential.apiKey, {
          invoiceId: claim.invoiceId,
          orderId: invoice.providerOrderId,
          payer: invoice.providerUserId,
          requestAmount: invoice.sentAmount,
          finalAmount: invoice.finalAmount,
          paymentMode: claim.paymentMode,
        });
        if (proof.kind !== 'ACCEPTED' || proof.ownership !== 'MATCHED_INVOICE') {
          return { kind: 'UNKNOWN', reason: 'ACCOUNT_UNAVAILABLE' };
        }
        if (
          !(await gatewayCallBudget.take(
            scope,
            'TONPAYS_V2',
            tonPaysV2Adapter.inquiryBudgetPerMinute,
            clock.now(),
          ))
        ) {
          return { kind: 'UNKNOWN', reason: 'RATE_LIMITED', retryAfterMs: 60_000 };
        }
      }
      return readTonPaysV2Refund(
        adapter.client(credential.apiKey, claim.paymentMode),
        claim.invoiceId,
        claim.paymentMode,
      );
    },
  });
  const tetraPayRepository = new DrizzleTetraPayRepository(database.db);
  const tetraPay = new TetraPayService({
    repository: tetraPayRepository,
    invoices: gatewayInvoiceRepository,
    production: tetrapayAdapter,
    sandbox: tetrapaySandboxAdapter,
    budget: gatewayCallBudget,
    credentials: gatewayCredentialStore,
    originFor: (scope) => publicOrigins.originFor(scope),
    botLinkFor: (scope, id) => publicOrigins.botLinkFor(scope, id),
    activity: tenants,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    clock,
    ids,
  });

  const isAuthorizedGatewayPilotAdmin = async (
    scope: TenantContext,
    customerId: UserId,
    permission: PermissionKey,
    tx?: unknown,
  ): Promise<boolean> => {
    const buyer = await customerRepository.findById(scope, customerId, tx);
    if (buyer?.status !== 'ACTIVE') return false;
    const admin = await telegramAdmins.resolve(
      scope,
      buyer.telegramUserId,
      newCorrelationId(ids.uuid()),
      tx,
    );
    return admin?.permissions.has(permission) === true;
  };

  const digitalShopMode = async (scope: TenantContext, tx?: TransactionScope) => {
    if (!(await featureFlagResolver.isEnabled(scope, VIRTUAL_SERVICES_FLAG.key, tx)))
      return 'DISABLED';
    const setting = await settingsResolver.resolve(
      scope,
      DIGITAL_STORE_ACCESS_MODE_SETTING,
      tx,
      tx !== undefined,
    );
    return setting.storedValueInvalid ? 'DISABLED' : setting.value;
  };

  const canShopDigitally = async (
    scope: TenantContext,
    customerId: string,
    tx?: TransactionScope,
  ): Promise<boolean> => {
    const mode = await digitalShopMode(scope, tx);
    return (
      mode === 'PUBLIC' ||
      (mode === 'AUTHORIZED_ADMINS' &&
        (await isAuthorizedGatewayPilotAdmin(
          scope,
          customerId as UserId,
          'digital.catalog.edit',
          tx,
        )))
    );
  };

  /*
   * The digital shop's own payment accounts. Its lane is a second instance of the services the
   * VPN shop uses, over its own keys, settings, invoices and callbacks (`PaymentLane`); neither
   * instance can read a row or a key of the other.
   */
  const digitalRouteRepository = new DrizzleDigitalPaymentsRepository(database.db);
  const digitalCredentialStore = new DrizzleGatewayCredentialStore(
    database.db,
    credentialCipher,
    () => ids.uuid(),
    'DIGITAL',
  );
  const digitalStoredRoute = (
    scope: TenantContext,
    provider: DigitalPaymentMethod,
    tx?: TransactionScope,
  ) =>
    tx === undefined
      ? digitalRouteRepository.stored(scope).then((routes) => routes.get(provider) ?? null)
      : digitalRouteRepository.readSettings(scope, provider, tx);
  const digitalCallbackUrlFor = async (
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: TransactionScope,
  ): Promise<string | null> => {
    if (gatewayAdapters(provider) === null || scope.tenantId === null) return null;
    const origin = await publicOrigins.originFor(scope, tx);
    if (origin === null) return null;
    return PAYMENT_GATEWAY_DESCRIPTORS[provider].browserReturn
      ? digitalGatewayReturnUrl(origin, provider, scope.tenantId)
      : digitalGatewayCallbackUrl(origin, provider, scope.tenantId);
  };
  const digitalGatewayAccounts = new DigitalGatewayAccounts({
    credentials: digitalCredentialStore,
    adapters: gatewayAdapters,
    callbackUrlFor: digitalCallbackUrlFor,
    shopUrl: (scope, tx) => publicOrigins.shopUrlFor(scope, tx),
    centralRateOn: (scope) => featureFlagResolver.isEnabled(scope, 'central_fx'),
    endpointRefusal: (baseUrl, tenantId) => {
      const verdict = checkUrl(baseUrl, customGatewayUrlPolicy, tenantId);
      return verdict.allowed ? null : verdict.refusal;
    },
    stored: digitalStoredRoute,
    saleAllowed: canShopDigitally,
    buyer: (scope, customerId, tx) =>
      digitalRouteRepository.buyer(scope, customerId, clock.now(), tx),
    mayPilot: (scope, customerId, tx) =>
      isAuthorizedGatewayPilotAdmin(
        scope,
        customerId,
        DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION,
        tx,
      ),
    clock,
  });
  const digitalPayments = new DigitalPaymentsService({
    repository: digitalRouteRepository,
    accounts: digitalGatewayAccounts,
    recordCheck: (...args) => digitalCredentialStore.recordCheck(...args),
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    outbox,
    scopeActivity: tenants,
    clock,
    salesEnabled: (scope) => featureFlagResolver.isEnabled(scope, VIRTUAL_SERVICES_FLAG.key),
  });

  const digitalStock = new DrizzleDigitalOrderStock();
  const digitalFulfillmentRepository = new DrizzleDigitalFulfillmentRepository();
  const digitalFulfillment = new DigitalFulfillmentService(
    digitalFulfillmentRepository,
    digitalStock,
    ids,
    (scope, tx) =>
      settingsResolver.valueOf<number>(scope, DIGITAL_MANUAL_DELIVERY_HOURS_SETTING, tx),
  );
  const eligibleDigitalStarsSettings = async (
    scope: TenantContext,
    channel: SalesChannel,
    facts: { amount: Money; accountAgeDays: number; confirmedPayments: number },
    tx: TransactionScope,
    options?: { readonly issuedAttempt: boolean },
  ) => {
    await digitalRouteRepository.lockSettings(scope, 'TELEGRAM_STARS', tx);
    const settings =
      (await digitalRouteRepository.readSettings(scope, 'TELEGRAM_STARS', tx))?.settings ?? null;
    const blockers = digitalRouteBlockers('TELEGRAM_STARS', settings, channel, facts, options);
    return blockers.length === 0 ? settings : null;
  };
  // W12: both settlement paths copy the stated costs through this one.
  const costRepository = new DrizzleCostRepository(database.db);
  // W09, W11: what is watched, and the campaign link a paid order counts for.
  const growthRepository = new DrizzleGrowthRepository(database.db);
  const growthRecorder = new GrowthRecorder({ repository: growthRepository, uow, clock, logger });
  const costCapture = new CostCaptureService({
    repository: costRepository,
    futureRules: (scope, tx) =>
      settingsResolver.valueOf<FutureCostRules>(scope, FUTURE_COST_RULES_SETTING, tx),
    feeRates: (scope, tx) =>
      settingsResolver.valueOf<GatewayCostRates>(scope, GATEWAY_COST_RATES_SETTING, tx),
    giftCurrency: (scope, tx) =>
      settingsResolver.valueOf<CurrencyCode>(scope, 'sales.currency', tx),
    fx: { quoteFor: (...args) => fxService.quoteFor(...args) },
    uow,
    logger,
  });
  const digitalStars = new DigitalStarsLifecycle({
    costs: costCapture,
    attribution: growthRecorder,
    repository: new DrizzleDigitalStarsRepository(),
    invoices: gatewayInvoiceRepository,
    stock: digitalStock,
    fulfillment: digitalFulfillment,
    audit,
    outbox,
    notifier: customerNotifier,
    ids,
    clock,
    uow,
    guard,
    sessions,
    scopeActivity: tenants,
    opsLog: opsLogWriter,
    enabled: canShopDigitally,
    eligible: async (scope, channel, facts, tx, issuedAttempt) => {
      const settings = await eligibleDigitalStarsSettings(scope, channel, facts, tx, {
        issuedAttempt,
      });
      if (settings === null) return false;
      return (
        issuedAttempt ||
        settings.rolloutAudience !== 'AUTHORIZED_ADMINS' ||
        (await isAuthorizedGatewayPilotAdmin(
          scope,
          facts.customerId,
          DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION,
          tx,
        ))
      );
    },
  });
  const digitalOrderRepository = new DrizzleDigitalOrderConfirmRepository();
  const digitalRate = async (scope: TenantContext, when: Date, tx?: unknown) => {
    const answer = await fxService.quoteFor(scope, 'USDT', when, tx);
    return answer.kind === 'QUOTE' ? answer.quote : null;
  };
  const digitalOrderConfirm = new DigitalOrderConfirmService({
    digitalRate,
    recordStaleUse: (scope, quote, tx) => fxService.recordStaleUse(scope, quote, tx),
    repository: digitalOrderRepository,
    resellerTier: async (scope, customerId, tx) => {
      const tier = (await resellerService.standing(scope, customerId, tx))?.tier;
      return tier === undefined ? null : { id: tier.id, name: tier.name };
    },
    webPaymentMinutes: async (scope, customerId, amount, tx) => {
      const offered = await digitalGatewayAccounts.offered(
        scope,
        customerId,
        amount,
        'EXTERNAL_WEB',
        tx,
      );
      return offered.length === 0
        ? null
        : Math.max(...offered.map(({ route }) => route.settings.pendingLifetimeMinutes));
    },
    wallet: walletRepository,
    uow,
    clock,
    ids,
    audit,
    outbox,
    cipher: credentialCipher,
    idempotency,
    scopeActivity: tenants,
    guard,
    opsLog: opsLogWriter,
    sessions,
    enabled: canShopDigitally,
    reservationPolicy: async (scope, tx) => {
      const setting = await settingsResolver.resolve(
        scope,
        DIGITAL_RESERVATION_MINUTES_SETTING,
        tx,
      );
      if (typeof setting.value !== 'number')
        throw new Error('Invalid digital reservation minutes.');
      return { minutes: setting.value, marginMs: TELEGRAM_STARS_PRE_CHECKOUT_MARGIN_MS };
    },
    reserve: (scope, claim, tx) => digitalStock.reserve(scope, claim, tx),
    starsEligible: async (scope, channel, facts, tx) => {
      const settings = await eligibleDigitalStarsSettings(scope, channel, facts, tx);
      if (settings === null) return false;
      return (
        settings.rolloutAudience !== 'AUTHORIZED_ADMINS' ||
        (await isAuthorizedGatewayPilotAdmin(
          scope,
          facts.customerId,
          DIGITAL_PAYMENT_SETTINGS_EDIT_PERMISSION,
          tx,
        ))
      );
    },
    openAttempt: (scope, order, tx) => digitalStars.open(scope, order, tx),
  });

  const digitalCheckoutReview = new DigitalCheckoutReviewService({
    stars: digitalStars,
    idempotency,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    scopeActivity: tenants,
  });
  const digitalOrderCancellation = new DigitalOrderCancellationService({
    stars: digitalStars,
    idempotency,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    scopeActivity: tenants,
  });

  const paymentGatewayService = new PaymentGatewayService({
    repository: paymentGatewayRepository,
    audience: new DrizzleGatewayAudienceReader(database.db),
    isAuthorizedPilotAdmin: (scope, customerId, tx) =>
      isAuthorizedGatewayPilotAdmin(scope, customerId, PAYMENT_GATEWAY_EDIT_PERMISSION, tx),
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    settings: settingsResolver,
    accounts: paymentAccountRepository,
    credentials: gatewayCredentialStore,
    adapters: gatewayAdapters,
    tonPaysV2Rotation: {
      isOwner: async (scope, actor, tx) =>
        actor.type === 'WEB_ADMIN' &&
        actor.id !== null &&
        actor.impersonation === undefined &&
        (await admins.roleKeysFor(scope, actor.id as AdminId, tx)).includes(OWNER_ROLE_KEY),
      probe: async (scope, apiKey, witness) => {
        if (
          !(await gatewayCallBudget.take(
            scope,
            'TONPAYS_V2',
            tonPaysV2Adapter.inquiryBudgetPerMinute,
            clock.now(),
          ))
        ) {
          return { kind: 'UNAVAILABLE', code: 'rate_limited' };
        }
        return scopedTonPaysV2Adapter(scope).probeCredential(apiKey, witness);
      },
    },
    callbackUrlFor: gatewayCallbackUrlFor,
    // A `returnToBot` route's page shows the bot username the customer is returned to.
    botLinkFor: (scope) => publicOrigins.botLinkFor(scope),
    // Spec §8: a route priced only by the central rate cannot be enabled while it is off.
    features: featureFlagResolver,
    // Round 10 C1: a bridge URL the installation's URL policy refuses is refused when SET.
    endpointRefusal: (baseUrl, tenantId) => {
      const verdict = checkUrl(baseUrl, customGatewayUrlPolicy, tenantId);
      return verdict.allowed ? null : verdict.refusal;
    },
  });

  /**
   * The reporter that says this installation took money it could not deliver for.
   *
   * Its notification lane is reached through a REF for the reason `opsLogRef` above
   * is: `NotificationService` is constructed further down — it needs the projection
   * settings and the feature resolver — and payment settlement is constructed here.
   * A façade with a stable identity is what lets both hold the same lane without
   * reordering half this file. The forwarding drops nothing, `tx` included, because
   * dropping it is exactly how a notification queued inside a settling transaction
   * came to survive that transaction rolling back.
   */
  const notificationsRef: { current: NotificationService | null } = { current: null };

  /*
   * One instance, shared by the refund service and the `sales.currency` guard.
   *
   * The guard asks it how much money could still go back in the currency an operator
   * is trying to leave; the service is what would write those credits. Same reader,
   * same answer.
   */
  const refundRepository = new DrizzleRefundRepository(database.db);
  const digitalRefundStore = new DrizzleDigitalRefundAttemptStore();
  const refundReviewKey = (refundId: string) =>
    `${DIGITAL_REFUND_REVIEW_REQUIRED_CODE}:${refundId}`;
  const digitalRefundExecution = new DigitalRefundAttemptExecution({
    uow,
    store: digitalRefundStore,
    transport: new TelegramDigitalStarsRefundTransport(
      {
        tokenForBotInstance: (scope, botInstanceId) =>
          botInstances.tokenForBotInstance(scope, botInstanceId as BotInstanceId),
      },
      clock,
      config.TELEGRAM_API_BASE_URL,
      config.NOTIFICATION_SEND_TIMEOUT_MS,
    ),
    clock,
    scopeActivity: tenants,
    authorize: async (scope, actor, permission, tx) => {
      if (actor.type === 'WEB_ADMIN') {
        await assertSessionStillLive({ sessions, clock }, scope, actor, tx);
      } else if (actor.type !== 'SYSTEM_JOB') {
        return false;
      }
      await guard.check(scope, actor, permission, tx);
      return true;
    },
    onCompleted: async (scope, actor, attempt, evidence, at, tx) => {
      const refund = await refundRepository.findById(
        scope,
        refundIdSchema.parse(attempt.refundId),
        tx,
      );
      if (refund === null || refund.orderId === null || refund.state !== 'COMPLETED') {
        throw new Error('Locked digital refund was not completed.');
      }
      await audit.record(
        scope,
        actor,
        {
          action: 'digital_refund.complete',
          entityType: 'Refund',
          entityId: refund.id,
          before: { refundState: 'AWAITING_EXTERNAL' },
          after: { refundState: 'COMPLETED', attemptNumber: attempt.n, evidence },
          result: 'SUCCESS',
        },
        tx,
      );
      await customerNotifier.notifyThrough(
        scope,
        refund.customerId,
        attempt.charge.botInstanceId as BotInstanceId,
        'DIGITAL_STARS_REFUND_COMPLETED',
        refund.id,
        at,
        tx,
      );
      await outbox.write(tx, actor, {
        eventType: 'RefundCompleted',
        aggregateType: 'Payment',
        aggregateId: refund.paymentId,
        payload: {
          refundId: refund.id,
          paymentId: refund.paymentId,
          orderId: refund.orderId,
          customerId: refund.customerId,
          channel: refund.channel,
          amountMinor: refund.amount.amountMinor.toString(),
          currency: refund.amount.currency,
        },
      });
      if (attempt.escalatedAt !== null) {
        await opsLogWriter.record(
          scope,
          {
            code: DIGITAL_REFUND_REVIEW_RESOLVED_CODE,
            severity: 'INFO',
            message: 'نتیجهٔ بازپرداخت سفارش دیجیتال با شاهد معتبر مشخص شد.',
            recoversCode: DIGITAL_REFUND_REVIEW_REQUIRED_CODE,
            recoversDedupeKey: refundReviewKey(refund.id),
            correlationId: actor.correlationId,
          },
          tx,
        );
      }
    },
    onEscalated: async (scope, actor, attempt, _at, tx) => {
      await audit.record(
        scope,
        actor,
        {
          action: 'digital_refund.review',
          entityType: 'Refund',
          entityId: attempt.refundId,
          before: null,
          after: { status: 'UNKNOWN', attemptNumber: attempt.n },
          result: 'SUCCESS',
        },
        tx,
      );
      await opsLogWriter.record(
        scope,
        {
          code: DIGITAL_REFUND_REVIEW_REQUIRED_CODE,
          severity: 'WARN',
          message: 'نتیجهٔ بازپرداخت سفارش دیجیتال هنوز مشخص نیست و به بررسی مجاز نیاز دارد.',
          context: { refundId: attempt.refundId },
          dedupeKey: refundReviewKey(attempt.refundId),
          correlationId: actor.correlationId,
        },
        tx,
      );
    },
    onDefinitiveFailure: async (scope, actor, attempt, _at, tx) => {
      await audit.record(
        scope,
        actor,
        {
          action: 'digital_refund.fail',
          entityType: 'Refund',
          entityId: attempt.refundId,
          before: { refundState: 'AWAITING_EXTERNAL' },
          after: {
            refundState: 'FAILED',
            attemptNumber: attempt.n,
            evidence: 'PROVEN_NOT_EXECUTED',
          },
          result: 'SUCCESS',
        },
        tx,
      );
      await opsLogWriter.record(
        scope,
        {
          code: DIGITAL_REFUND_REVIEW_REQUIRED_CODE,
          severity: 'WARN',
          message: 'شکست بازپرداخت سفارش دیجیتال تأیید شد و پرونده به بررسی مجاز نیاز دارد.',
          context: { refundId: attempt.refundId },
          dedupeKey: refundReviewKey(attempt.refundId),
          correlationId: actor.correlationId,
        },
        tx,
      );
    },
  });
  const digitalRefundOperator = new DigitalRefundOperatorService({
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    scopeActivity: tenants,
    ids,
    repository: digitalRefundStore,
    statusReader: new DrizzleDigitalRefundStatusReader(),
    execution: digitalRefundExecution,
    idempotency,
  });
  const digitalRefundDesk = new DigitalRefundDeskService({
    repository: new DrizzleDigitalRefundDeskRepository(),
    starsWallet: digitalRefundStore,
    settings: settingsResolver,
    refunds: refundRepository,
    wallet: walletRepository,
    notifier: customerNotifier,
    outbox,
    idempotency,
    scopeActivity: tenants,
    ids,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
  });
  const manualRepository = new DrizzleManualFulfillmentRepository();
  const manualFulfillment = new ManualFulfillmentService({
    cipher: credentialCipher,
    suppliers: { plan: (...args) => supplierPurchases.plan(...args) },
    outbox,
    notifier: customerNotifier,
    releaseAllocations: (scope, lineId, at, tx) =>
      digitalFulfillmentRepository.releaseAllocations(scope, lineId, at, tx),
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    scopeActivity: tenants,
    ids,
    repository: manualRepository,
    idempotency,
  });
  const digitalRefundReconciliationLoop = new DigitalRefundReconciliationLoop(
    {
      reconcileDue: async (scope, actor, refundId) => {
        try {
          return await digitalRefundExecution.reconcileDue(scope, actor, refundId);
        } catch (error) {
          await recordMutationDenial(
            { guard, audit, opsLog: opsLogWriter },
            scope,
            actor,
            'digital.reconcile',
            { action: 'digital_refund.reconcile', entityType: 'Refund', entityId: refundId },
            error,
          );
          throw error;
        }
      },
    },
    {
      scope: tenantFanOut.pass(DIGITAL_REFUND_RECONCILIATION_JOB, {
        budgetMs: DIGITAL_REFUND_RECONCILIATION_INTERVAL_MS,
      }),
      now: () => clock.now(),
      correlationId: () => newCorrelationId(ids.uuid()),
      findDue: (scope, at, limit) =>
        uow.run(scope, (tx) => digitalRefundStore.findDue(scope, at, limit, tx)),
      logger,
    },
  );

  /*
   * The cashback lane (WP8 P9): earned by the provisioner loop on delivery, reversed by
   * a refund in the refund's own transaction. Built here, before the refund service that
   * takes it.
   */
  const cashbackService = new CashbackService({
    orderCashback: orderCashbackRepository,
    wallet: walletRepository,
    payments: paymentRepository,
    refunds: refundRepository,
    outbox,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /*
   * The referral commission lane (WP9 F7, F8): the cashback lane's twin, decided for the
   * REFERRER's wallet — earned by the provisioner loop on delivery, reversed by a refund
   * in the refund's own transaction.
   */
  /* R10 D5 (b): the referral caps' local day, from the one period resolver. */
  const referralDays = new TenantReferralDayCalendar(database.db);
  const referralCommissionService = new ReferralCommissionService({
    commissions: referralCommissionRepository,
    wallet: walletRepository,
    payments: paymentRepository,
    refunds: refundRepository,
    outbox,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
    // R10 D5 (b): the daily commission cap, while `referral_abuse_guard` is on.
    abuse: { features: featureFlagResolver, settings: settingsResolver, days: referralDays },
  });
  /*
   * The signup gift (customer UX §I): one credit per side of a referral, from the terms
   * in settings, independent of the commission lane above.
   */
  const referralSignupGiftService = new ReferralSignupGiftService({
    gifts: new DrizzleReferralSignupGiftRepository(database.db),
    referrals: referralRepository,
    customers: customerRepository,
    wallet: walletRepository,
    settings: settingsResolver,
    features: featureFlagResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
    days: referralDays,
  });
  /** R11 B3: read-only; the flag is read inside the service, not in the surface. */
  const referralFriendsService = new ReferralFriendsService({
    friends: new DrizzleReferralFriendsRepository(database.db),
    features: featureFlagResolver,
    guard,
    clock,
  });

  /*
   * R10 D4: gift cards. One repository for the batches, the codes and the refused attempts;
   * the sealer is the only place a batch's plaintext codes are encrypted or opened.
   */
  const giftCardRepository = new DrizzleGiftCardRepository(database.db);
  const digitalAdminOrders = new DigitalAdminOrdersService(
    guard,
    uow,
    new DrizzleDigitalAdminOrdersRepository(),
  );
  const digitalInventory = new DigitalInventoryService({
    repository: new DrizzleDigitalInventory(),
    cache: {
      put: async (key, value, ttlSeconds) => {
        await redis.client.set(key, value, 'EX', ttlSeconds);
      },
      get: (key) => redis.client.get(key),
    },
    cipher,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });
  const giftCardAdminService = new GiftCardAdminService({
    ownerAlerts,
    repository: giftCardRepository,
    sealer: new SecretCipherGiftCardSealer(cipher),
    csv: new PresentationGiftCardCsvRenderer(new CachedTenantPresentationReader(tenants, clock)),
    settings: settingsResolver,
    features: featureFlagResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });
  const giftCardRedemptionService = new GiftCardRedemptionService({
    repository: giftCardRepository,
    wallet: walletRepository,
    settings: settingsResolver,
    features: featureFlagResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });

  const miniAppAppearance = new MiniAppAppearanceService({
    normalizeCatalogImage: (bytes) => normalizeSupportJpeg(bytes, undefined, true),
    repository: new DrizzleMiniAppAppearanceRepository(database.db),
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
  });

  /* The tenant's media slots (customer UX §I): the referral banner, bytes in the database. */
  const tenantMediaRepository = new DrizzleTenantMediaRepository(database.db);
  const tenantMediaService = new TenantMediaService({
    repository: tenantMediaRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    // Phase 2 item 4: a QR background must decode, within its bounds, before it is stored.
    contentCheck: new QrBackgroundContentCheck(),
  });

  /*
   * Phase 2 item 4: every customer QR NEXA delivers, drawn on the tenant's QR background when
   * `delivery.qr_template` places it — else exactly the plain QR. A template that cannot be
   * used is logged and the plain QR is sent; a delivery never fails on decoration.
   */
  const deliveryQrRenderer = new PngDeliveryQrRenderer(
    {
      template: (scope) =>
        settingsResolver.valueOf<QrTemplate | null>(scope, 'delivery.qr_template'),
      backgroundDigest: async (scope) =>
        (await tenantMediaRepository.find(scope, 'QR_BACKGROUND'))?.sha256 ?? null,
      background: (scope) => tenantMediaRepository.content(scope, 'QR_BACKGROUND'),
    },
    (scope, reason, error) =>
      logger.warn(
        { tenantId: scope.tenantId, reason, err: error },
        'The QR template was not used; the plain QR was sent.',
      ),
  );
  const deliveryQrPreview = new QrTemplatePreviewService(guard, deliveryQrRenderer);

  /** R12 F1 item 3: the service a refund of this order concerns — the purchase's, or the renewal's. */
  const refundServiceIdOf = async (
    scope: TenantContext,
    input: { readonly orderId: OrderId; readonly purpose: OrderPurpose },
    tx: TransactionScope,
  ): Promise<string | null> =>
    input.purpose === 'RENEW'
      ? ((await commercialActionRepository.findByOrderId(scope, input.orderId, tx))?.serviceId ??
        null)
      : ((await serviceRepository.findByOrderId(scope, input.orderId, tx))?.id ?? null);
  const refundService = new RefundService({
    cashback: cashbackService,
    referrals: referralCommissionService,
    repository: refundRepository,
    /*
     * The payment READ only, narrowed by `RefundServiceDeps`.
     *
     * A refund is bounded by what a payment says was paid, and a module that could also
     * write a payment could move that bound — so the one thing this module must not
     * reach is the write half of the repository it derives its limit from.
     */
    payments: paymentRepository,
    /*
     * The ledger, `append`, `lockCustomer` and `findByReference` only. No balance read: a
     * customer who has already spent a refunded payment is still owed the refund, so
     * nothing here may consult what the wallet currently holds. `findByReference` asks
     * whether one refund's own credit exists, never how much the wallet holds.
     */
    wallet: walletRepository,
    /*
     * The order's lock, read and one edge (P3): an operator's refund that completes the
     * payment moves the order `PAID -> REFUNDED`.
     */
    orders: orderRepository,
    /*
     * Whether the operation that DELIVERS what the order bought is still undecided. The
     * type comes from `PURCHASED_AS`, the table the cashback earner and the provisioner
     * already share, so "the purchase operation" means one thing everywhere.
     */
    guide: {
      purposes: (scope, ids) => orderRepository.purposesForGuide(scope, ids),
      pending: (scope, orders) =>
        operationRepository.pendingPurchases(
          scope,
          new Map([...orders].map(([id, purpose]) => [id, PURCHASED_AS[purpose]])),
        ),
      refunds: (scope, ids) => refundRepository.refundsForGuide(scope, ids),
    },
    deliveries: {
      purchaseInProgress: (scope, order, tx) =>
        operationRepository.hasUnresolvedForOrder(scope, order.id, PURCHASED_AS[order.purpose], tx),
    },
    outbox,
    notifier: customerNotifier,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    /*
     * R12 F1 item 3: a FULL refund of a purchase or renewal suspends the order's service —
     * planned in the refund's transaction by the operator's own suspend planner. The service
     * is the order's (a purchase) or its commercial action's (a renewal), and only while the
     * refunded customer still owns it.
     */
    serviceSuspension: {
      suspendForFullRefund: async (scope, actor, input, now, tx) => {
        const serviceId = await refundServiceIdOf(scope, input, tx);
        if (serviceId === null) {
          return { outcome: 'NOT_PLANNED', serviceId: null, reason: 'NO_SERVICE' };
        }
        /*
         * Codex on #360: the service's ROW, the lock a transfer holds from its first statement
         * to its commit — taken WITHOUT waiting. Held, it serialises this refund with any
         * transfer: one committed before is seen (the owner `planStatusWithin` re-reads below,
         * under this lock, is the one that holds), and none can commit before this refund does.
         * Not waiting is what keeps it from a lock cycle: this transaction already holds the
         * payment (and on a wallet refund the customer), and a transfer, a refund request's
         * filing or its approval take the row first and the payment or the customer after. A
         * row someone else holds right now is left alone and the audit says so (`SERVICE_BUSY`):
         * an operator suspends it by hand rather than the refund guessing whose it is.
         */
        if (!(await serviceRepository.tryLockForUpdate(scope, serviceId, tx))) {
          return { outcome: 'NOT_PLANNED', serviceId, reason: 'SERVICE_BUSY' };
        }
        const planned = await provisioningService.planStatusWithin(
          scope,
          actor,
          {
            serviceId,
            customerId: input.customerId,
            type: 'SUSPEND',
            key: `refund:${input.refundId}:suspend`,
          },
          now,
          tx,
        );
        return planned.outcome === 'PLANNED'
          ? { outcome: 'PLANNED', serviceId, operationId: planned.operation.id }
          : { outcome: 'NOT_PLANNED', serviceId, reason: planned.reason };
      },
    },
  });

  /**
   * A customer's request to cancel a service for money back (WP19). An administrator
   * approves an amount; the approval reserves it against the source payment and plans the
   * deletion in one transaction, and the provisioner's tick credits the wallet only once the
   * provider account is gone (`settleDue`).
   */
  const serviceRefundRequests = new ServiceRefundRequestService({
    repository: new DrizzleServiceRefundRequestRepository(database.db),
    services: serviceRepository,
    orders: orderRepository,
    payments: paymentRepository,
    refundLedger: refundRepository,
    refunds: refundService,
    termination: provisioningService,
    panels: panelOperability,
    features: featureFlagResolver,
    customers: customerRepository,
    notifier: customerNotifier,
    outbox,
    audit,
    opsLog,
    guard,
    sessions,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
    systemActor: () => systemJobActor('service-refunds', newCorrelationId(ids.uuid())),
    logger,
    idempotency,
  });
  /** The Telegram prompts behind a refund request's review card (WP19). */
  const serviceRefundDecisions = new ServiceRefundDecisionService({
    captures: new DrizzleAdminAmountCaptureRepository(database.db),
    requests: serviceRefundRequests,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
    idempotency,
  });

  /**
   * The order's second terminal outcome, wired once and used by both lanes.
   *
   * After `refundService`, because it calls the one credit path rather than writing
   * a ledger entry of its own, and before `paymentService`, because settlement is
   * the first of the two lanes that reaches it. The provisioner is the second.
   */
  const undeliverableOrders = new UndeliverableOrderRefunder({
    /*
     * The order READ and the one edge, narrowed by the dependency's own type, so the
     * lane that gives money back cannot become a second place orders are managed
     * from.
     */
    orders: orderRepository,
    // `refundUndeliverable` alone: the money, and nothing about the order.
    refunds: refundService,
    // `release` alone. A refunded order holds no capacity.
    panelSales: panelSalesGate,
    usernames: usernameLane,
    // `release` alone: an undelivered trial stops counting against its customer.
    trials: trialGrantRepository,
    notifier: customerNotifier,
    opsLog,
    outbox,
    clock,
  });

  const paymentTimelineService = new PaymentTimelineService({
    guard,
    reader: new DrizzlePaymentTimelineReader(database.db),
  });

  /** The append-only record of a receipt's credit-to-wallet disposition (D2). */
  const receiptCreditRepository = new DrizzleReceiptCreditRepository(database.db);

  /** Filled once the FX service exists (package FX); see the `fx` dependency below. */
  const fxRef: { current: FxService } = { current: null as unknown as FxService };

  const resellerTierProgression = new ResellerTierProgressionService({
    repository: new DrizzleResellerTierProgressionRepository(),
    orders: orderRepository,
    resellers: resellerRepository,
    sales: new DrizzleReportingRepository(database.db),
    periods: new TenantMonthlyPeriods(),
    guard,
    scopeActivity: tenants,
    uow,
    audit,
    outbox,
    clock,
    ids,
  });
  const paymentServiceDeps: PaymentServiceDeps = {
    isOwner: async (scope, actor, tx) =>
      actor.type === 'WEB_ADMIN' &&
      actor.id !== null &&
      actor.impersonation === undefined &&
      (await admins.roleKeysFor(scope, actor.id as AdminId, tx)).includes(OWNER_ROLE_KEY),
    operatorCancels: gatewayProviderRequestRepository,
    resellers: resellerService,
    resellerTiers: resellerTierProgression,
    costs: costCapture,
    attribution: growthRecorder,
    /*
     * NEXA-OWNER-BATCH-1 PR-5: whether a late approval's order is still sellable to its
     * customer — the catalogue's own rule (`unorderableReason`), the audience as the reseller
     * standing decides it, read inside the delivery's transaction.
     */
    lateDeliveryCatalog: {
      sellable: async (scope, order, tx) => {
        if (order.line.productId === null) return false;
        const product = await productRepository.findById(scope, order.line.productId, tx);
        if (product === null) return false;
        const category =
          product.categoryId === null
            ? null
            : await productCategoryRepository.findForShare(scope, product.categoryId, tx);
        const standing = await resellerService.standing(scope, order.customerId, tx);
        return (
          unorderableReason(product, category, standing === null ? 'CUSTOMER' : 'RESELLER') === null
        );
      },
    },
    undeliverable: undeliverableOrders,
    // The one credit path, for a reconciliation whose order another payment settled.
    refunds: refundService,
    logger,
    repository: paymentRepository,
    /*
     * The two READ methods only. This module consults a route and cannot configure one
     * — `payments.gateways.edit` is Finance's, and a customer-initiated command must
     * not reach the tenant's own eligibility rules.
     */
    gateways: paymentGatewayService,
    notifier: customerNotifier,
    orders: orderRepository,
    provisioning: provisioningService,
    /*
     * The READ half of the account repository, narrowed by the dependency's own type.
     *
     * A payment path that could create or edit an account would put a card number within
     * reach of a customer-initiated command. Managing them is
     * `PaymentAccountService`'s, under `payments.accounts.edit`.
     */
    accounts: paymentAccountRepository,
    destinations: paymentDestinationRepository,
    /*
     * The window a customer's "I have sent it" opens, in that tap's own transaction.
     *
     * Here rather than in `ReceiptService` because the tap and the window are one fact:
     * the reply asks for a file, and a reply that asked with no window on record would
     * be answered with `RECEIPT_NOT_EXPECTED` — the refusal for a file nobody asked
     * for, given to a customer who was asked.
     */
    receiptCaptures: receiptCaptureRepository,
    // The COUNT only. `PaymentServiceDeps` narrows it, so this module cannot file one.
    receipts: paymentReceiptRepository,
    // The READ only: a rejection's loser is told a credit won (D2).
    receiptCredits: receiptCreditRepository,
    /*
     * The READ alone, narrowed here rather than by the type.
     *
     * Settlement needs to know which service a commercial order acts on and must never
     * write an invoice line — that happens once, when the order is created, and the
     * table refuses an UPDATE anyway. Passing the whole repository would put the write
     * within reach of the one path that must not take it.
     */
    commercialActions: commercialActionRepository,
    wallet: walletRepository,
    customers: customerRepository,
    guard,
    // Reads `sales.payment_window_minutes` and nothing else — see `PaymentServiceDeps`.
    settings: settingsResolver,
    audit,
    opsLog,
    outbox,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    clock,
    ids,
    operationId: (key) => operationIdFor('payment', key),
    // WP11A: the gateway invoice's FIRST state, the adapter's pre-call facts, and
    // whether a key is stored — never the key.
    gatewayInvoices: gatewayInvoiceRepository,
    gatewayAdapters,
    gatewayCredentials: gatewayCredentialStore,
    // TonPays Telegram (§9.6.3 c): what the acknowledgement's own transaction also writes.
    cardTransfer: gatewayCardTransferRepository,
    /*
     * Package FX: the central rate, LATE-BOUND. The FX service is built further down,
     * beside the HTTP client its sources dial through; nothing calls these before the
     * container has finished, and the attempt that does reads a stored quote only.
     */
    fx: {
      quoteFor: (scope, baseAsset, now, tx) => fxRef.current.quoteFor(scope, baseAsset, now, tx),
      recordStaleUse: (scope, quote, tx) => fxRef.current.recordStaleUse(scope, quote, tx),
    },
  };
  const paymentService = new PaymentService(paymentServiceDeps);
  /*
   * R4 A1: «🔄 تغییر شماره کارت». Reads the accounts and the payment, writes a switch row and
   * an audit row — never an account, never the payment.
   */
  const cardSwitchService = new CardSwitchService({
    payments: paymentRepository,
    accounts: paymentAccountRepository,
    destinations: paymentDestinationRepository,
    receipts: paymentReceiptRepository,
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  /*
   * The external-gateway lane (WP11A): creates invoices, asks the provider what happened,
   * and hands an APPROVED inquiry to `PaymentService.confirmGatewayPayment`. Built in
   * every role — the API's webhook and the Telegram surface use its reads and hints — and
   * its loop STARTED only by the worker, the one role that dials the provider.
   */
  /*
   * R2 (v0.3.5 real-test items 3–5): which Telegram message shows a customer's wizard or an
   * administrator's receipt review. One writer for the turn and the gateway worker alike.
   */
  const telegramMessageState = new TelegramMessageStateService({
    repository: new DrizzleTelegramMessageStateRepository(database.db),
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /*
   * Retention for those two tables (docs/telegram-retention.md). Every rule that makes a
   * deletion safe is in the repository's query and the gates' purge horizon; the loop only
   * paces it — hourly, bounded batches, one condition for a failure streak.
   */
  const telegramMessageRetentionLoop = new TelegramMessageRetentionLoop(telegramMessageState, {
    scope: tenantFanOut.pass('telegram-message-retention', {
      budgetMs: TELEGRAM_MESSAGE_RETENTION_INTERVAL_MS,
    }),
    intervalMs: TELEGRAM_MESSAGE_RETENTION_INTERVAL_MS,
    initialDelayMs: TELEGRAM_MESSAGE_RETENTION_INITIAL_DELAY_MS,
    batchSize: TELEGRAM_MESSAGE_RETENTION_BATCH,
    maxBatchesPerTick: TELEGRAM_MESSAGE_RETENTION_MAX_BATCHES,
    now: () => clock.now().getTime(),
    ids,
    // The façade, never the bare writer: only it is wrapped by the notifying recorder, so a
    // failure streak and its recovery reach the operations log group, not just the table.
    opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    logger,
  });
  /* R10 D4: hourly, purge expired gift-card exports and old refused attempts. */
  const giftCardSweepLoop = new GiftCardSweepLoop(
    { repository: giftCardRepository, uow, guard, audit, opsLog, sessions, clock },
    {
      // Every tenant, stopped ones too: the purge keeps the 24-hour plaintext promise even
      // for a bot an operator stopped (`gift-card-sweep.ts`).
      scope: tenantFanOut.pass('gift-card-sweep', {
        budgetMs: GIFT_CARD_SWEEP_INTERVAL_MS,
        tenants: 'all',
      }),
      intervalMs: GIFT_CARD_SWEEP_INTERVAL_MS,
      initialDelayMs: GIFT_CARD_SWEEP_INITIAL_DELAY_MS,
      ids,
      logger,
    },
  );
  /*
   * The Stars invoice's own text, from the tenant's templates — never a literal. One function
   * for the worker's chat invoice and the mini app's invoice link (R11 B5), so the two can
   * never be two different invoices.
   */
  const starsInvoicePresentation = async (scope: TenantContext) => ({
    title: await templateResolver.render(scope, 'bot.payment.stars_invoice_title', {}),
    description: await templateResolver.render(scope, 'bot.payment.stars_invoice_description', {}),
    priceLabel: await templateResolver.render(scope, 'bot.payment.stars_price_label', {}),
  });
  const gatewayPaymentDeps: GatewayPaymentServiceDeps = {
    digitalStars,
    invoices: gatewayInvoiceRepository,
    payments: paymentService,
    paymentRecords: paymentRepository,
    adapters: gatewayAdapters,
    credentials: gatewayCredentialStore,
    tonPaysV2Inbox,
    tonPaysV2CallbackWorker,
    tonPaysV2Refunds,
    tonPaysV2LateReceiptWindow: async (scope) =>
      (await settingsResolver.valueOf<number>(scope, LATE_CREDIT_WINDOW_SETTING_KEY)) * 3_600_000,
    // TonPays Telegram: the card-change and receipt lanes, and the window sweep.
    cardTransfer: gatewayCardTransferRepository,
    // R8 A2: the owner's card-switch limits, for the card-change button.
    cardSwitchSettings: settingsResolver,
    providerRequests: gatewayProviderRequestRepository,
    refundCards: refundCardSealer,
    cardAdapters: cardTransferAdapters,
    /*
     * A receipt's bytes, with the token of the bot the photo was sent to, bounded at the
     * provider's 10 MB while streaming. Late-bound: `receiptFiles` is built further down;
     * only the worker's pass calls this, after the container has finished.
     */
    receiptFiles: {
      download: (scope, binding, options) =>
        receiptFiles.download(
          scope,
          { botInstanceId: binding.botInstanceId as BotInstanceId, fileId: binding.fileId },
          options,
        ),
    },
    // The bot the customer is talking to sends a Stars invoice (`BOT_TOKEN` routes).
    botTokens: {
      tokenForBotInstance: (scope, botInstanceId) =>
        botInstances.tokenForBotInstance(scope, botInstanceId as BotInstanceId),
    },
    // The Stars invoice's own text, from the tenant's templates — never a literal.
    presentation: starsInvoicePresentation,
    budget: gatewayCallBudget,
    tetraPay: tetraPayRepository,
    callbackUrlFor: gatewayCallbackUrlFor,
    customers: customerRepository,
    conditions: new DrizzleOperationalConditionReader(database.db),
    scopeActivity: tenants,
    uow,
    audit,
    opsLog,
    outbox,
    clock,
    ids,
    logger,
    /*
     * R2 (item 4): the worker edits the customer's invoice message the moment the invoice is
     * ready (or refused, or settled). Late-bound: the screens share `customerMessenger`,
     * built further down; nothing calls this before the container has finished.
     */
    invoiceScreens: {
      refresh: (scope, paymentId): Promise<void> => wizardScreens.refresh(scope, paymentId),
      // R9 C1: a next step the customer owes (a remainder, a refund card) — a new message.
      announce: (scope, paymentId): Promise<void> => wizardScreens.announce(scope, paymentId),
    },
    // R9 C1: a provider rejection reason that is a documented code, in Persian.
    rejectReasonText: rejectReasonFa,
    tonPaysV2RejectReasonText: tonPaysV2RejectReasonFa,
    // CentralPay's browser return goes back to the tenant's bot (stored username, no call);
    // TetraPay's `callback_url` is the same bot's start link.
    botLinkFor: (scope, botInstanceId) => publicOrigins.botLinkFor(scope, botInstanceId),
    // TetraPay's `DAILY_LIMIT_REACHED` hides the route until 00:00 Tehran (the provider's word).
    routeVisibility: paymentGatewayRepository,
    // Round 10 C1: the custom route's callback IP allow-list, matched exact or CIDR bit by bit.
    webhookSources: {
      allowlistFor: async (scope, provider) =>
        (await paymentGatewayRepository.find(scope, provider))?.webhookIpAllowlist ?? null,
      matches: matchesTrustedEntry,
    },
    /*
     * FIX10 R1: the longest one row may take — a provider call at its timeout (every
     * provider's is TONPAYS_TIMEOUT_MS) and up to three Telegram calls around it (a
     * receipt's getFile and file, the invoice screen's edit). The lease covers it.
     */
    // Round 11 A8: plus the longest a TonPays call waits for its token.
    rowBoundMs:
      TONPAYS_PACING_MAX_WAIT_MS + TONPAYS_TIMEOUT_MS + 3 * config.NOTIFICATION_SEND_TIMEOUT_MS,
    /*
     * R5A item 4: a late approval the provider's inquiry re-verified is credited to the
     * customer's wallet, by the payment service's one path, when the route's switch is on.
     */
    lateCredit: {
      policyFor: settingsLateCreditPolicy(settingsResolver),
      credit: (scope, actor, id, input) =>
        paymentService.creditLateGatewayApproval(scope, actor, id, input),
      // NEXA-OWNER-BATCH-1 PR-5: the one policy resolver, and the delivery DELIVER asks for.
      latePolicy: (scope, provider) => resolveLatePaymentPolicy(settingsResolver, scope, provider),
      deliver: (scope, actor, id, input) =>
        paymentService.deliverLateGatewayApproval(scope, actor, id, input),
    },
  };
  const gatewayPayments = new GatewayPaymentService(gatewayPaymentDeps);

  /** The digital shop's lane: the same two services over its own accounts, orders and invoices. */
  const digitalPaymentRepository = new DrizzlePaymentRepository(database.db, 'DIGITAL');
  const digitalInvoiceRepository = new DrizzleGatewayInvoiceRepository(database.db, 'DIGITAL');
  const digitalCardTransferRepository = new DrizzleGatewayCardTransferRepository(
    database.db,
    'DIGITAL',
  );
  const digitalProviderRequestRepository = new DrizzleGatewayProviderRequestRepository(
    database.db,
    'DIGITAL',
  );
  const digitalOpsLog = digitalLaneOpsLog(opsLog);
  const digitalOrderSettlement = new DigitalOrderSettlement({
    repository: digitalOrderRepository,
    fulfillment: digitalFulfillment,
    costs: costCapture,
    attribution: growthRecorder,
    notifier: customerNotifier,
    audit,
    outbox,
  });
  const digitalPaymentService = new PaymentService({
    ...digitalLanePaymentDeps(paymentServiceDeps),
    settleDigital: async (scope, actor, { payment, order, now }, tx) => {
      await digitalOrderSettlement.settle(
        scope,
        actor,
        { orderId: order.id, paymentId: payment.id, customerId: order.customerId, now },
        tx,
      );
    },
    repository: digitalPaymentRepository,
    orders: new DrizzleDigitalPayableOrders(database.db) as unknown as OrderRepository,
    gateways: digitalGatewayAccounts.forPayments,
    accounts: digitalReceivingAccounts(digitalStoredRoute, clock),
    destinations: new DrizzleDigitalDestinations(database.db),
    gatewayInvoices: digitalInvoiceRepository,
    gatewayCredentials: digitalCredentialStore,
    cardTransfer: digitalCardTransferRepository,
    settings: digitalPaymentWindow(settingsResolver, digitalStoredRoute),
    opsLog: digitalOpsLog,
  });
  const digitalTonPaysV2Inbox = new DrizzleTonPaysV2CallbackInbox(database.db, 'DIGITAL');
  const digitalTonPaysV2Ingress = new TonPaysV2CallbackIngress({
    clock,
    uow,
    scopeActivity: tenants,
    inbox: digitalTonPaysV2Inbox,
    authenticate: authenticateTonPaysV2Callback,
    readKeys: (scope, accountId, tx) =>
      digitalCredentialStore.readTonPaysV2CallbackKeys(scope, accountId, clock.now(), tx),
  });
  const digitalTonPaysV2Callback = {
    /** The shop's address names the tenant alone: it has one account per provider. */
    receive: async (
      scope: TenantContext,
      request: Parameters<TonPaysV2CallbackIngress['receive']>[2],
    ) => {
      const accountId = await digitalCredentialStore.accountIdFor(scope, 'TONPAYS_V2');
      return accountId === null
        ? ('UNVERIFIED' as const)
        : digitalTonPaysV2Ingress.receive(scope, accountId, request);
    },
  };
  const digitalConditions = new DrizzleOperationalConditionReader(database.db);
  const digitalGatewayPayments = new GatewayPaymentService({
    ...digitalLaneGatewayDeps(gatewayPaymentDeps),
    lane: 'DIGITAL',
    invoices: digitalInvoiceRepository,
    payments: digitalPaymentService,
    paymentRecords: digitalPaymentRepository,
    credentials: digitalCredentialStore,
    cardTransfer: digitalCardTransferRepository,
    providerRequests: digitalProviderRequestRepository,
    callbackUrlFor: digitalCallbackUrlFor,
    conditions: {
      conditionIsOpen: (scope, key) =>
        digitalConditions.conditionIsOpen(scope, digitalConditionKey(key)),
    },
    tonPaysV2Inbox: digitalTonPaysV2Inbox,
    tonPaysV2CallbackWorker: new TonPaysV2CallbackWorker({
      clock,
      uow,
      scopeActivity: tenants,
      inbox: digitalTonPaysV2Inbox,
      invoices: digitalInvoiceRepository,
      logger,
    }),
    // A web customer returns to the shop, not to the bot.
    botLinkFor: (scope) => publicOrigins.shopUrlFor(scope),
    opsLog: digitalOpsLog,
  });
  const digitalReceiptCaptures = new GatewayReceiptCaptureService({
    guard,
    uow,
    audit,
    opsLog: digitalOpsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
    payments: digitalPaymentRepository,
    invoices: digitalInvoiceRepository,
    cardTransfer: digitalCardTransferRepository,
    providerRequests: digitalProviderRequestRepository,
    refundCards: refundCardSealer,
    settings: settingsResolver,
  });
  const digitalWebCheckout = new DigitalWebCheckoutService({
    orders: new DrizzleDigitalWebOrders(database.db),
    accounts: digitalGatewayAccounts,
    payments: digitalPaymentService,
    records: digitalPaymentRepository,
    gatewayCancels: new GatewayExpiryCancels({
      requests: digitalProviderRequestRepository,
      audit,
      ids,
    }),
    stock: digitalStock,
    outbox,
    notifier: customerNotifier,
    scopeActivity: tenants,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    clock,
    ids,
  });
  /*
   * TonPays Telegram (§8.2, §8.3): the customer's three commands — another card, the receipt
   * window, a photo for it. Database writes under the guard; the worker makes every call.
   */
  const gatewayReceiptCaptures = new GatewayReceiptCaptureService({
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
    payments: paymentRepository,
    invoices: gatewayInvoiceRepository,
    cardTransfer: gatewayCardTransferRepository,
    providerRequests: gatewayProviderRequestRepository,
    refundCards: refundCardSealer,
    settings: settingsResolver,
  });
  const tonPaysV2Customer = new TonPaysV2CustomerService({
    clock,
    idempotency,
    payments: paymentRepository,
    invoices: gatewayInvoiceRepository,
    requests: gatewayProviderRequestRepository,
    customers: customerRepository,
    captures: gatewayReceiptCaptures,
    refund: (scope, paymentId) => tonPaysV2Refunds.find(scope, paymentId),
    uploader: new TelegramReceiptUploader({
      bots: botInstances,
      apiBaseUrl: config.TELEGRAM_API_BASE_URL,
      timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
      logger,
    }),
  });
  const starsPayments = new StarsPaymentService({
    digital: digitalStars,
    invoices: gatewayInvoiceRepository,
    payments: paymentRepository,
    customers: customerRepository,
    orders: orderRepository,
    settlement: gatewayPayments,
    answerer: new TelegramStarsCheckoutAnswerer(
      { render: (scope, key, values) => templateResolver.render(scope, key, values) },
      {
        tokenForBotInstance: (scope, botInstanceId) =>
          botInstances.tokenForBotInstance(scope, botInstanceId as BotInstanceId),
      },
      config.TELEGRAM_API_BASE_URL,
      config.NOTIFICATION_SEND_TIMEOUT_MS,
    ),
    scopeActivity: tenants,
    uow,
    audit,
    opsLog,
    clock,
    ids,
    logger,
  });
  const gatewayLoopOptions = {
    intervalMs: GATEWAY_PAYMENT_INTERVAL_MS,
    // Every call a pass may make, one after another, each allowed its whole timeout — and,
    // since R2, the Telegram edit of the invoice message each of them may be followed by.
    passBoundMs:
      (GATEWAY_CREATE_BATCH +
        GATEWAY_INQUIRY_BATCH +
        GATEWAY_CARD_CHANGE_BATCH +
        GATEWAY_PROVIDER_REQUEST_BATCH +
        GATEWAY_RECEIPT_BATCH) *
        (TONPAYS_PACING_MAX_WAIT_MS + TONPAYS_TIMEOUT_MS + config.NOTIFICATION_SEND_TIMEOUT_MS) +
      // TonPays Telegram: each receipt is first fetched from Telegram (getFile, then the file).
      GATEWAY_RECEIPT_BATCH * 2 * config.NOTIFICATION_SEND_TIMEOUT_MS +
      TETRAPAY_TIMEOUT_MS,
    now: () => clock.now().getTime(),
    logger,
  };
  const gatewayPaymentLoop = new GatewayPaymentLoop(gatewayPayments, {
    ...gatewayLoopOptions,
    scope: tenantFanOut.pass('gateway-payments', { budgetMs: GATEWAY_PAYMENT_INTERVAL_MS }),
    sandbox: tetraPay,
  });
  const digitalGatewayPaymentLoop = new GatewayPaymentLoop(digitalGatewayPayments, {
    ...gatewayLoopOptions,
    scope: tenantFanOut.pass('digital-gateway-payments', {
      budgetMs: GATEWAY_PAYMENT_INTERVAL_MS,
    }),
  });

  /*
   * A receipt's third disposition (D2). The payment's read, lock and `resolve` edge, the
   * receipt COUNT, the ledger's `append` and `lockCustomer`, and its own table — narrowed
   * by its dependency type, so it cannot confirm a payment or file a receipt.
   */
  const receiptDispositionService = new ReceiptDispositionService({
    payments: paymentRepository,
    receipts: paymentReceiptRepository,
    credits: receiptCreditRepository,
    wallet: walletRepository,
    settings: settingsResolver,
    notifier: customerNotifier,
    outbox,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  /*
   * The reviewer's amount capture (D3). It holds the payment READ, the receipt COUNT and
   * the customer READ, and reaches money only through `creditToWallet` above.
   */
  const receiptCreditCaptureService = new ReceiptCreditCaptureService({
    captures: new DrizzleAdminAmountCaptureRepository(database.db),
    payments: paymentRepository,
    receipts: paymentReceiptRepository,
    customers: customerRepository,
    dispositions: receiptDispositionService,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  /*
   * The expiry lane, built in every role and STARTED only by the worker.
   *
   * Built everywhere for the reason the recovery executor is: construction is cheap
   * and a member that exists in one role's container and not another's is a member
   * whose absence is discovered at runtime. Starting is the role's decision, and
   * `main.worker.ts` is the only file that calls `start()`.
   */
  /*
   * Named, so a test can run ONE sweep rather than start a timer.
   *
   * The loop owns the schedule and the progress bookkeeping; the service is the
   * work. A suite that wants the work has no business starting a timer it then
   * has to stop.
   */
  const paymentExpirySweep = new PaymentExpiryService({
    digitalStars: {
      sweep: async (scope, limit) => {
        const stars = await digitalStars.sweep(scope, limit);
        const web = await digitalWebCheckout.sweep(scope, limit);
        return { expired: stars.expired + web.expired, review: stars.review + web.review };
      },
    },
    panelSales: panelSalesGate,
    usernames: usernameLane,
    payments: paymentRepository,
    notifier: customerNotifier,
    orders: orderRepository,
    uow,
    audit,
    scopeActivity: tenants,
    clock,
    ids,
    // R9 C1: an expired TonPays Telegram attempt asks the provider to cancel its open invoice.
    gatewayCancels: new GatewayExpiryCancels({
      requests: gatewayProviderRequestRepository,
      audit,
      ids,
    }),
  });
  const paymentExpiryLoop = new PaymentExpiryLoop(paymentExpirySweep, {
    // Every active tenant, resolved per pass (Phase 6A PR-6): the tenants are rows, so
    // they are not known while this object is being built, and a pass with no tenant yet
    // is a healthy pass that had nothing to do.
    scope: tenantFanOut.pass('payment-expiry', { budgetMs: PAYMENT_EXPIRY_INTERVAL_MS }),
    intervalMs: PAYMENT_EXPIRY_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  /**
   * One HTTP client for every provider call this process makes.
   *
   * Built here with the installation's policy and budgets bound in, so an
   * adapter receives a client it cannot widen. Nothing else in the process
   * constructs one.
   */
  // One policy object, shared by the client and the service, so the URL a
  // panel is created with and the address the socket goes to are judged by
  // exactly the same rules. Two copies would be two things to keep in step.
  // The installation's own data network first and always, then whatever
  // extra networks the operator listed — see `panelUrlPolicy`, which the
  // deployment smoke test runs inside the real container against the real
  // environment.
  const urlPolicy = panelUrlPolicy(config, outboundAllowList, () => installationTenantId);

  const panelCredentials = new DrizzlePanelCredentialStore(database.db, credentialCipher);

  const providerSessionRedis = redis.client.duplicate({
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 500,
  });
  providerSessionRedis.on('error', () => undefined);
  void providerSessionRedis.connect().catch(() => undefined);
  const providerDiagnostics = new RedisProviderDiagnostics(providerSessionRedis);
  const providerCounters: Readonly<Record<ProviderSessionObservation, ProviderDiagnosticCounter>> =
    {
      hit: 'sessionHits',
      miss: 'sessionMisses',
      login: 'loginRequests',
      refresh: 'tokenRefreshes',
      'rate-limited': 'rateLimits',
      unavailable: 'cacheUnavailable',
      'bulk-read': 'bulkRequests',
      'account-read': 'individualLookups',
    };
  const providerSessionKey = configuredKeyring.keys.get(configuredKeyring.activeKeyId);
  if (providerSessionKey === undefined) throw new Error('Missing active installation key');
  const providerCA =
    config.PANEL_HTTP_CA_FILE === undefined
      ? null
      : readFileSync(config.PANEL_HTTP_CA_FILE, 'utf8');
  const providerPolicy = sha256Hex(JSON.stringify([urlPolicy, providerCA]));
  const providerSessions = new ProviderBearerSessions(
    providerSessionRedis,
    providerSessionKey,
    // One hard-deadline grant plus Redis headroom. Pacing and capacity waits
    // take place before claiming the lease.
    Math.max(config.PANEL_HTTP_TIMEOUT_MS, config.RICKPANEL_INVENTORY_PAGE_TIMEOUT_FLOOR_MS) +
      5_000,
    () => JSON.stringify([providerPolicy, [...outboundAllowList.current()].sort()]),
    (provider, event, tenantId) => {
      providerDiagnostics.count(tenantId, providerCounters[event]);
      logger.debug({ provider, event }, 'provider request or session observation');
    },
  );

  const panelHttp = new SafeHttpClient({
    ...urlPolicy,
    // Read once, at construction. A per-request read would put a filesystem
    // call on every probe, and a bundle that vanished mid-run would turn a
    // configuration mistake into an intermittent TLS failure.
    ...(config.PANEL_HTTP_CA_FILE === undefined
      ? {}
      : { caCertificates: [readFileSync(config.PANEL_HTTP_CA_FILE, 'utf8')] }),
    totalTimeoutMs: config.PANEL_HTTP_TIMEOUT_MS,
    maxResponseBytes: config.PANEL_HTTP_MAX_RESPONSE_BYTES,
    // No retry, on either lane. The background monitor owns its own backoff —
    // a shorter interval after a retryable failure, doubling to a bound — and a
    // client that retried underneath it would multiply the two, turning one
    // configured cadence into an unconfigured one.
    maxRetries: PANEL_HTTP_RETRIES,
  });
  /*
   * Track 3 §1: the client the live check on opening a service card dials through — the
   * same policy, CA bundle and size cap, with each request bounded by the check's own hard
   * deadline, so a read the deadline gave up on does not run on for the full panel timeout.
   */
  const panelLiveHttp = new SafeHttpClient({
    ...urlPolicy,
    ...(config.PANEL_HTTP_CA_FILE === undefined
      ? {}
      : { caCertificates: [readFileSync(config.PANEL_HTTP_CA_FILE, 'utf8')] }),
    totalTimeoutMs: Math.min(config.PANEL_HTTP_TIMEOUT_MS, SERVICE_LIVE_CHECK_TIMEOUT_MS),
    maxResponseBytes: config.PANEL_HTTP_MAX_RESPONSE_BYTES,
    maxRetries: 0,
  });

  /*
   * The legacy importer's RickPanel INVENTORY reads (list pages only, read-only): the same
   * client class, URL policy and CA bundle as every panel call, with a response cap sized to
   * the reader's largest page instead of the provider calls' default. RickPanel answers about
   * 1.5 KB a row (the G6 probe, `docs/rickpanel-inventory.md`), so a 2000-row page is ~3 MB;
   * the cap allows 4 KiB a row (8 MiB at 2000) and never less than the operator's own cap.
   * A page past it still fails the read, closed. The timeout is the operator's, and at least
   * 30 s for a page that large; the read session's pacing still slows down after a slow page.
   */
  const inventoryHttp = new SafeHttpClient({
    ...urlPolicy,
    ...(config.PANEL_HTTP_CA_FILE === undefined
      ? {}
      : { caCertificates: [readFileSync(config.PANEL_HTTP_CA_FILE, 'utf8')] }),
    totalTimeoutMs: Math.max(
      config.PANEL_HTTP_TIMEOUT_MS,
      config.RICKPANEL_INVENTORY_PAGE_TIMEOUT_FLOOR_MS,
    ),
    maxResponseBytes: Math.max(
      config.PANEL_HTTP_MAX_RESPONSE_BYTES,
      INVENTORY_MAX_PAGE_SIZE * INVENTORY_ROW_BYTES_BOUND,
    ),
    maxRetries: PANEL_HTTP_RETRIES,
  });

  /*
   * Package FX: the central exchange rate. Its two sources dial through the SAME client
   * class and URL policy as every provider call, with their own tighter bounds; the
   * base URLs are configuration only so the integration suite can stub them. The
   * service is what the payment core was handed above through `fxRef`.
   */
  const fxHttp = new SafeHttpClient({
    ...urlPolicy,
    totalTimeoutMs: FX_SOURCE_TIMEOUT_MS,
    maxResponseBytes: FX_SOURCE_MAX_RESPONSE_BYTES,
    maxRetries: 0,
  });
  const wallexHttp = new SafeHttpClient({
    ...urlPolicy,
    totalTimeoutMs: FX_SOURCE_TIMEOUT_MS,
    maxResponseBytes: FX_WALLEX_MAX_RESPONSE_BYTES,
    maxRetries: 0,
  });
  const bitpinHttp = new SafeHttpClient({
    ...urlPolicy,
    totalTimeoutMs: FX_SOURCE_TIMEOUT_MS,
    maxResponseBytes: FX_BITPIN_MAX_RESPONSE_BYTES,
    maxRetries: 0,
  });
  const fxService = new FxService({
    repository: new DrizzleFxQuoteRepository(database.db),
    sources: (tenantId) =>
      new Map<FxSource, FxSourceAdapter>([
        ['NOBITEX', new NobitexFxSource(fxHttp.forBase(config.FX_NOBITEX_BASE_URL, { tenantId }))],
        ['WALLEX', new WallexFxSource(wallexHttp.forBase(config.FX_WALLEX_BASE_URL, { tenantId }))],
        ['TABDEAL', new TabdealFxSource(fxHttp.forBase(config.FX_TABDEAL_BASE_URL, { tenantId }))],
        ['BITPIN', new BitpinFxSource(bitpinHttp.forBase(config.FX_BITPIN_BASE_URL, { tenantId }))],
        [
          'RAMZINEX',
          new RamzinexFxSource(fxHttp.forBase(config.FX_RAMZINEX_BASE_URL, { tenantId })),
        ],
      ]),
    settings: settingsResolver,
    features: featureFlagResolver,
    gateways: paymentGatewayRepository,
    conditions: new DrizzleOperationalConditionReader(database.db),
    guard,
    audit,
    opsLog,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
    logger,
  });
  fxRef.current = fxService;
  const fxRefreshLoop = new FxRefreshLoop(fxService, {
    scope: tenantFanOut.pass('fx-refresh', { budgetMs: FX_REFRESH_INTERVAL_MS }),
    baseAsset: 'USDT',
    intervalMs: FX_REFRESH_INTERVAL_MS,
    // Both sources, each allowed its whole timeout, back to back.
    passBoundMs: 2 * FX_SOURCE_TIMEOUT_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  /**
   * The cadence every probe writes, whoever asked for it.
   *
   * Built once, here, and handed to both the panel service and the monitor, so
   * an operator's connection test and a background probe schedule the panel
   * the same way. Two constructions of this object would be two policies.
   */
  const monitorCadence: MonitorCadence = {
    healthyIntervalMs: config.PANEL_MONITOR_HEALTHY_INTERVAL_MS,
    retryableIntervalMs: config.PANEL_MONITOR_RETRYABLE_INTERVAL_MS,
    nonRetryableIntervalMs: config.PANEL_MONITOR_NONRETRYABLE_INTERVAL_MS,
  };

  /**
   * Everything a probe needs, built once and shared by both lanes.
   *
   * The operator's connection test and the background monitor are two callers
   * of one implementation, so they are two references to one dependency set —
   * not two constructions that could drift.
   */
  const probeCore: ProbeCoreDeps = {
    repository: panelRepository,
    credentials: panelCredentials,
    uow,
    clock,
    http: panelHttp,
    urlPolicy,
    adapters: (providerType) => providerAdapter(providerType, providerSessions),
    // Floored at the HTTP budget a probe can actually spend. A cooldown shorter
    // than a probe can run would let a second request start while the first is
    // still on the wire, which is the case the window exists to prevent — and
    // the two values are configured independently, so nothing else keeps them
    // in a sane order.
    //
    // `PANEL_HTTP_RETRIES` is in the arithmetic rather than assumed to be zero.
    // `totalTimeoutMs` bounds ONE attempt — the deadline is started inside the
    // retry loop — so a client allowed two retries can be on the wire for three
    // times the budget, and a floor written as one budget would silently stop
    // being a floor. It is the same constant the client is built with, so the
    // two cannot drift.
    //
    // And `MAX_REQUESTS_PER_PROBE`, because a probe is not one request. That
    // was the assumption this floor was built on and it was wrong: the deadline
    // is per REQUEST, Marzban's probe makes two and 3X-UI's session probe makes
    // four, so at the defaults the floor was ten seconds while a session probe
    // could occupy forty. A second probe of the same panel could therefore be
    // granted while the first login sequence was still on the wire — against a
    // panel that counts failed logins per address and username, which is the
    // account lockout this window exists to prevent. Derived from the
    // descriptors so a new adapter cannot quietly falsify it.
    probeCooldownMs: effectiveProbeCooldownMs({
      configuredMs: config.PANEL_PROBE_COOLDOWN_MS,
      timeoutMs: config.PANEL_HTTP_TIMEOUT_MS,
      retries: PANEL_HTTP_RETRIES,
      requestsPerProbe: MAX_REQUESTS_PER_PROBE,
    }),
    probeBudget: {
      capacity: config.PANEL_PROBE_TENANT_LIMIT,
      refillPerMs: config.PANEL_PROBE_TENANT_LIMIT / config.PANEL_PROBE_TENANT_WINDOW_MS,
    },
    cadence: monitorCadence,
  };

  /*
   * The panel operations service, constructed HERE rather than inline in the
   * container literal.
   *
   * It has TWO consumers now: the Web Admin's controller reads `container.panels`, and
   * the Telegram runtime is handed the same instance as `panelAdmin` (narrowed by a
   * `Pick` that excludes `setCredentials`). Two `new PanelService({...})` calls would be
   * two probe cooldown decisions and two idempotency stores over one panel — which is
   * the shape of defect the monitor's own comment warns about — so there is one.
   */
  const panelService = new PanelService({
    repository: panelRepository,
    panelPolicy: panelPolicyReader,
    capacity: panelCapacity,
    credentials: panelCredentials,
    /*
     * The same repository the allocator writes through, given to panels as the
     * narrow port it declares. One implementation, so the namespace key an address
     * change moves rows TO is derived by the function that derived the key they were
     * written with.
     */
    usernameNamespace: serviceUsernameRepository,
    guard,
    // The same reader settings, templates, feature flags and the ping
    // recorder are given. The panels module was the one write path that did
    // not check whether its scope was still accepting work.
    scopeActivity: tenants,
    audit,
    opsLog,
    // Whether a probe limit is open, so a recovery is recorded when one ends
    // and not after every successful test.
    conditions: new DrizzleOperationalConditionReader(database.db),
    sessions,
    uow,
    idempotency,
    clock,
    ids,
    http: probeCore.http,
    urlPolicy: probeCore.urlPolicy,
    probeCooldownMs: probeCore.probeCooldownMs,
    probeBudget: probeCore.probeBudget,
    adapters: probeCore.adapters,
    serviceAdapterExists: (providerType) =>
      SERVICE_PROVIDER_TYPES.includes(providerType as (typeof SERVICE_PROVIDER_TYPES)[number]),
    cadence: probeCore.cadence,
  });

  const panelDeletion = new PanelDeletionService({
    repository: new DrizzlePanelDeletionRepository(),
    credentials: panelCredentials,
    guard,
    scopeActivity: tenants,
    audit,
    opsLog,
    sessions,
    uow,
    idempotency,
    clock,
  });

  /*
   * WP-A8: the registry, the policy write and the diagnostics over the panel service
   * above — its read, so the diagnostics and the sellability card cannot disagree.
   */
  const panelAdvanced = new PanelAdvancedService({
    panels: panelService,
    repository: panelRepository,
    policies: panelPolicyRepository,
    adapters: (providerType) =>
      IMPLEMENTED_PROVIDER_TYPES.includes(
        providerType as (typeof IMPLEMENTED_PROVIDER_TYPES)[number],
      )
        ? providerAdapter(providerType)
        : null,
    providerRules: (providerType) => PROVIDER_RULES[providerType],
    features: featureFlagResolver,
    guard,
    audit,
    opsLog,
    sessions,
    uow,
    idempotency,
    scopeActivity: tenants,
    clock,
  });

  const monitorBudgetReserve = monitorBudgetReserveFor(
    config.PANEL_PROBE_TENANT_LIMIT,
    config.PANEL_MONITOR_BUDGET_RESERVE_PERCENT,
  );
  /**
   * The background floor: the scheduled usage sweep's, and (pre-support A2) a card's
   * opportunistic read on open. One number on the one bucket, never a second budget.
   */
  const usageSyncBackgroundReserve = usageSyncBudgetReserveFor(
    config.PANEL_PROBE_TENANT_LIMIT,
    monitorBudgetReserve,
  );

  const panelMonitor = new PanelMonitorService(
    {
      discovery: new DrizzlePanelMonitorRepository(database.db),
      // How full each panel is, so the tick can say so. The SAME repository the
      // sales gate and the Web Admin's capacity card read — one set of counts,
      // three readers, so an alert cannot disagree with the card beside it.
      capacity: panelCapacity,
      // The tenant kill switch the monitor reads before it dials and again
      // before it writes. Same reader the control-plane services use.
      scopeActivity: tenants,
      // Which capacity conditions are open, read from the rows rather than
      // from process memory, so a restart does not strand one open for ever.
      conditions: new DrizzleOperationalConditionReader(database.db),
      probe: probeCore,
      guard,
      audit,
      opsLog,
      sessions,
      uow,
      clock,
      ids,
      logger,
      batchSize: config.PANEL_MONITOR_BATCH_SIZE,
      tenantsPerTick: config.PANEL_MONITOR_TENANTS_PER_TICK,
      concurrency: config.PANEL_MONITOR_CONCURRENCY,
      budgetReserve: monitorBudgetReserve,
      tenantBudgetUpperBound: tenantBudgetFreshPanelUpperBound(
        config.PANEL_PROBE_TENANT_LIMIT,
        config.PANEL_PROBE_TENANT_WINDOW_MS,
        config.PANEL_MONITOR_HEALTHY_INTERVAL_MS,
      ),
      schedulerUpperBound: schedulerFreshPanelUpperBound(
        config.PANEL_MONITOR_BATCH_SIZE,
        config.PANEL_MONITOR_TICK_MS,
        config.PANEL_MONITOR_HEALTHY_INTERVAL_MS,
      ),
      capacityAssessmentIntervalMs: config.PANEL_MONITOR_CAPACITY_INTERVAL_MS,
    },
    config.PANEL_MONITOR_TICK_MS,
  );

  const wheelStore = new DrizzleLuckyWheelStore(database.db);
  const settingsService = new SettingsService(
    guard,
    uow,
    settingRepository,
    settingsResolver,
    audit,
    outbox,
    idempotency,
    clock,
    ids,
    tenants,
    // The RAW recorder: a repair closes the condition the resolver opened, and
    // the projecting decorator reads settings to decide whether to notify.
    opsLogWriter,
    // For the mutation-time session-revocation check.
    sessions,
    /*
     * The vetoes other modules hold over one key each.
     *
     * `control` declares the port and knows nothing about money; commerce knows why
     * `sales.currency` cannot move while refundable payments are denominated in it.
     * Here is the only place the two meet, which is what keeps the dependency
     * pointing inward.
     */
    [
      new SalesCurrencyChangeGuard(refundRepository),
      new LuckyWheelCurrencyGuard(wheelStore),
      // Spec §8: the Stars pricing mode is retired (every change refused), and the ratio
      // cannot be cleared while the Stars route is switched on.
      new StarsPricingModeGuard(),
      new StarsPerUsdtGuard(paymentGatewayRepository),
      // Phase 2 item 4: a QR template needs a background its region lies inside.
      new QrTemplateGuard(tenantMediaRepository, probeQrTemplate),
      // The trial product must be a product of this tenant (WP6-A).
      new TrialProductGuard(productRepository),
      // One per reminder threshold. The five have to agree with one another, and no
      // per-key schema can say so — see `ReminderThresholdsGuard`.
      // WP-A9: plus the week-out slot's own guard, asked only when that key is written.
      ...ReminderThresholdsGuard.withEarly(settingsResolver),
      // HF-A9: the quiet window's start and end may not be equal.
      ...QuietHoursGuard.all(settingsResolver, new DrizzleQuietHoursLock()),
      // The signup gift's three terms have to make a whole while the gift is on.
      ...SignupGiftTermsGuard.all(settingsResolver, featureFlagResolver),
      // Round T: once a layout is published, `bot.main_menu` is the builder's projection and
      // the publish is its one writer.
      new MainMenuSettingGuard(mainMenuBuilderRepository),
    ],
    // R5A-2 item 5: the emergency switch's announcement is projected to the operations group.
    opsLog,
    // R5A-2 (Codex, PR #306): switching it OFF supersedes the automated rows still queued.
    async (scope, at, tx) => {
      if (isSystemContext(scope)) return;
      await customerNotificationRepository.supersedePendingOfKinds(
        scope,
        CUSTOMER_NOTIFICATION_KINDS.filter((kind) => CUSTOMER_NOTIFICATION_AUTOMATED[kind]),
        at,
        at,
        tx,
      );
    },
    (scope, key) => {
      if (key === 'bot.button_emoji_appearance' && !isSystemContext(scope)) {
        appearanceReader.forget(scope);
      }
    },
  );

  /**
   * The trial (WP6-A). After the flag resolver, which it reads, and after provisioning,
   * which it hands the granted order to — a trial is provisioned by the purchase path
   * and by nothing of its own. `docs/wp6-audit.md` §2.
   */
  const trialService = new TrialService({
    telegramAdmins,
    grants: trialGrantRepository,
    overrides: trialOverrideRepository,
    orders: orderRepository,
    configs: panelTrialConfigRepository,
    panels: panelRepository,
    customers: customerRepository,
    wallet: walletRepository,
    usernames: usernameLane,
    panelSales: panelSalesGate,
    provisioning: provisioningService,
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
  });
  /**
   * The operator's side of trials (WP6-B): ADR-0015's override, its global reset and
   * the view of both. It reads the same allowance evaluator `trialService` decides with,
   * and takes the same customer lock. `docs/wp6-audit.md` §7.
   */
  const trialAdminService = new TrialAdminService({
    grants: trialGrantRepository,
    overrides: trialOverrideRepository,
    resets: trialResetRepository,
    customers: customerRepository,
    wallet: walletRepository,
    settings: settingsResolver,
    configs: panelTrialConfigRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /**
   * Program Item 15 (`docs/legacy-migration/trial-eligibility.md`): the same override
   * repository and the same customer lock as `trialAdminService`, so a migrated customer's
   * claim is decided by the one allowance evaluator like anyone's.
   */
  const legacyTrialEligibilityService = new LegacyTrialEligibilityService({
    records: new DrizzleLegacyTrialEligibilityRepository(database.db),
    overrides: trialOverrideRepository,
    wallet: walletRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
  });
  /**
   * R1: each panel's trial, for an operator — and the overview that asks the SAME offer
   * evaluator the bot does (`trialPanelVerdicts`), read-only.
   */
  const panelTrials = new PanelTrialService({
    configs: panelTrialConfigRepository,
    panels: panelRepository,
    panelSales: panelSalesGate,
    usernames: usernameLane,
    guard,
    audit,
    opsLog,
    sessions,
    uow,
    idempotency,
    scopeActivity: tenants,
    clock,
  });
  // Track 3 §2: a panel's PANEL-scoped settings, for an operator.
  const panelSettings = new PanelSettingsService({
    guard,
    uow,
    settings: panelSettingRepository,
    resolver: panelSettingsResolver,
    panels: panelRepository,
    audit,
    outbox,
    idempotency,
    clock,
    ids,
    scopeActivity: tenants,
    // The RAW recorder, as `SettingsService` takes it.
    opsLog: opsLogWriter,
    sessions,
  });
  /** Round N: the shared audience (`docs/round-n-broadcast-audit.md` §3). */
  const audienceService = new AudienceService({
    reader: new DrizzleAudienceReader(database.db),
    // Round N close (§A): the durable member sets a campaign's confirmation freezes.
    frozen: new DrizzleFrozenAudienceRepository(database.db),
    guard,
    clock,
    sellingCurrency: (scope) =>
      settingsResolver.valueOf<SalesCurrencyCode>(scope, 'sales.currency'),
    ids,
  });
  /*
   * Round N (B2): safe mass actions over the shared audience. The processor writes ledger
   * entries through the wallet repository and PLANS free ADD_TRAFFIC / ADD_TIME operations
   * through `ProvisioningService.planGrant`, which the provisioner executes as it executes a
   * purchased add-on — no new provider write path.
   */
  const bulkOperationRepository = new DrizzleBulkOperationRepository(database.db);
  const bulkSellingCurrency = (scope: TenantContext, tx?: unknown) =>
    settingsResolver.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx as never);
  const bulkOperationService = new BulkOperationService({
    repository: bulkOperationRepository,
    audience: audienceService,
    panels: panelOperability,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    sellingCurrency: bulkSellingCurrency,
    clock,
    ids,
  });
  const bulkOperationProcessor = new BulkOperationProcessor({
    repository: bulkOperationRepository,
    wallet: walletRepository,
    grants: provisioningService,
    notifier: customerNotifier,
    outbox,
    uow,
    scopeActivity: tenants,
    sellingCurrency: bulkSellingCurrency,
    clock,
    ids,
    logger,
  });
  const bulkOperationLoop = new BulkOperationLoop(bulkOperationProcessor, {
    scope: tenantFanOut.pass('bulk-operations', { budgetMs: BULK_OPERATION_INTERVAL_MS }),
    intervalMs: BULK_OPERATION_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });
  const featureFlags = new FeatureFlagsService(
    guard,
    uow,
    featureFlagRepository,
    featureFlagResolver,
    settingsResolver,
    audit,
    outbox,
    idempotency,
    clock,
    ids,
    tenants,
    // The RAW recorder. A denial's event is written after its transaction has
    // rolled back, so it must not travel through the projector's transaction.
    opsLogWriter,
    // For the mutation-time session-revocation check.
    sessions,
    // The vetoes over a flag turning on: the signup gift needs coherent terms first.
    [new SignupGiftActivationGuard(settingsResolver)],
    // R5C-1 item 1: the flag turning on stamps when the rules were first enforced, in the
    // flag's own transaction (a no-op until a version is published; publishing stamps then).
    [
      {
        key: TERMS_ENFORCEMENT_FLAG,
        afterEnabled: async (scope, now, tx) => {
          await termsRepository.stampFirstEnforced(scope, now, tx);
        },
      },
    ],
  );

  const serviceReminderSweep = new ServiceReminderService({
    reminders: new DrizzleServiceReminderRepository(database.db),
    notifier: customerNotifier,
    // The RESOLVERS, not the services. A background loop that could write a setting or
    // a flag is a background loop that could turn itself on, and the write paths are
    // where the permission check, the audit row and the combination validation live.
    settings: settingsResolver,
    features: featureFlagResolver,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
    audit,
    // Round 4 PR-D (L21): one operations-log message per service the customer was told about.
    opsLog: new ServiceAlertLog({
      lane: opsLogLane,
      facts: opsLogFacts,
      words: i18nOpsLogWords,
      clock,
    }),
    opsLogFailed: (error, serviceId) =>
      logger.warn(
        { err: error instanceof Error ? error.message : String(error), serviceId },
        'Could not write the operations log message for a service reminder',
      ),
  });
  /*
   * Migration P6. After the reminder sweep, whose burst seed it runs inside its own
   * transaction. Deliberately handed NO provider client, adapter or transport.
   */
  const legacyAdoption = new LegacyAdoptionService({
    store: new DrizzleLegacyAdoptionStore(database.db),
    map: new DrizzleLegacyImportRepository(database.db),
    products: productRepository,
    shapes: new DrizzleLegacyProductShapeRepository(database.db),
    capacity: panelCapacity,
    reminders: serviceReminderSweep,
    settings: settingsResolver,
    secrets: serviceSecrets,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    outbox,
    idempotency,
    clock,
    ids,
  });
  // legacy-materialize: ended services
  // The one-time Mirza import's ENDED services: a TERMINATED service and a LEGACY_HISTORY order
  // per invoice whose account is not on the panel. Like the adoption it holds no provider
  // client; it writes only orders and services, and never the outbox, a notice or the ledger.
  const legacyEndedServices = new TerminatedServicesStep({
    repository: new DrizzleEndedServicesRepository(database.db),
    guard,
    uow,
    audit,
    scopeActivity: tenants,
    secrets: serviceSecrets,
    clock,
    ids,
  });
  const supportSessionOutcomeLoop = new SupportSessionOutcomeLoop({
    scope: tenantFanOut.pass('support-session-outcomes', {
      budgetMs: SUPPORT_OUTCOMES_INTERVAL_MS,
    }),
    now: () => clock.now().getTime(),
    refresh: (scope) =>
      uow.run(
        scope,
        async (tx) => {
          if (await tenants.scopeIsActive(scope, tx))
            await refreshSupportSessionOutcomes(scope, tx);
        },
        { isolationLevel: 'repeatable read' },
      ),
    logger,
  });
  const nightlyReportLoop = new NightlyReportLoop(
    new NightlyReportService({
      scheduleOffsetMs: (scope) =>
        scheduleOffsetMs(
          scope.tenantId,
          SCHEDULE_PURPOSES.nightlyReport,
          NIGHTLY_REPORT_SPREAD_MS,
          capacityResolver.tierOf(scope.tenantId),
        ),
      uow,
      scopeActivity: tenants,
      reader: new DrizzleNightlyReportReader(database.db),
      lane: opsLogLane,
      words: i18nOpsLogWords,
      settings: settingsResolver,
      features: featureFlagResolver,
      periods: new IntlTimePeriodResolver(clock),
      clock,
    }),
    {
      scope: tenantFanOut.pass('nightly-reports', { budgetMs: NIGHTLY_REPORT_INTERVAL_MS }),
      intervalMs: NIGHTLY_REPORT_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );
  const serviceReminderLoop = new ServiceReminderLoop(serviceReminderSweep, {
    // Every active tenant, resolved per pass (Phase 6A PR-6), as the payment expiry loop.
    scope: tenantFanOut.pass('service-reminders', { budgetMs: SERVICE_REMINDER_INTERVAL_MS }),
    intervalMs: SERVICE_REMINDER_INTERVAL_MS,
    now: () => clock.now().getTime(),
    // Round 5A-2: the worker-start reconcile of imported services' baselines and notices,
    // the whole backlog, in the background. Every pass reconciles again before it sweeps.
    reconcileAtStart: async (scope, shouldStop) => {
      await serviceReminderSweep.reconcileImportedNotices(scope, { unbounded: true, shouldStop });
      if (shouldStop()) return;
      await resellerMinimumService.reconcileImportedPeriodNotices(scope);
    },
    logger,
  });

  /*
   * WP-A9: the two reminders that are not about a service. Readers, not services, for the
   * settings and flags — the reason `serviceReminderSweep` gives above.
   */
  const pendingPaymentReminderSweep = new PendingPaymentReminderService({
    reminders: new DrizzlePendingPaymentReminderRepository(database.db),
    settings: settingsResolver,
    features: featureFlagResolver,
    notifier: customerNotifier,
    scopeActivity: tenants,
    uow,
    clock,
  });
  const digitalSubscriptions = new DigitalSubscriptionService({
    repository: new DrizzleDigitalSubscriptionRepository(database.db),
    notifier: customerNotifier,
    settings: settingsResolver,
    features: featureFlagResolver,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });
  const walletLowBalanceSweep = new WalletLowBalanceService({
    alerts: new DrizzleWalletThresholdAlertRepository(database.db),
    settings: settingsResolver,
    features: featureFlagResolver,
    notifier: customerNotifier,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });
  /*
   * Round N R2: the reseller monthly minimum. Readers, not services, for the settings and
   * flags — the reason `serviceReminderSweep` gives above. Its sales figure is the reports'
   * own statement (`resellerSalesStatement`) and its months the reports' own resolver.
   */
  const resellerMinimumService = new ResellerMinimumService({
    resellers: resellerRepository,
    sales: new DrizzleReportingRepository(database.db),
    periods: new TenantMonthlyPeriods(),
    presentation: new CachedTenantPresentationReader(tenants, clock),
    settings: settingsResolver,
    features: featureFlagResolver,
    notifier: customerNotifier,
    guard,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
    audit,
  });
  /*
   * Round 11, C2: the reseller expiry sweep. A SYSTEM_JOB that suspends ACTIVE resellers
   * whose own expiry date has passed; no setting or flag is read — an empty date is "none".
   */
  const resellerExpiryService = new ResellerExpiryService({
    resellers: resellerRepository,
    notifier: customerNotifier,
    audit,
    outbox,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });
  /*
   * Round 10, D1: automatic renewal. Not a new money path: the sweep runs the customer's own
   * RENEW draft, confirmation and wallet settlement as a SYSTEM_JOB in the SCHEDULER
   * namespace — the same services the bot and the mini app call.
   */
  const serviceAutoRenewService = new ServiceAutoRenewService({
    repository: new DrizzleServiceAutoRenewRepository(database.db),
    services: serviceRepository,
    // PR-5 (OQ-R10-D1-01): only an ACTIVE reseller may auto-renew an imported service.
    resellers: resellerService,
    commercial: commercialActionService,
    orders: orderService,
    payments: paymentService,
    wallet: walletRepository,
    features: featureFlagResolver,
    settings: settingsResolver,
    notifier: customerNotifier,
    guard,
    audit,
    opsLog,
    sessions,
    idempotency,
    outbox,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
    logger,
  });
  /*
   * NEXA-OWNER-BATCH-1 PR-3: automatic deletion. Not a new deletion path: the sweep plans the
   * provisioning TERMINATE an operator's «پایان سرویس» plans (`planAutoDeleteWithin`) as a
   * SYSTEM_JOB, and the provisioner carries it out with its own claim and backoff.
   */
  const serviceAutoDeleteService = new ServiceAutoDeleteService({
    idempotency,
    repository: new DrizzleServiceAutoDeleteRepository(database.db),
    historical: new DrizzleHistoricalCleanupRepository(database.db, guard),
    services: serviceRepository,
    provisioning: provisioningService,
    features: featureFlagResolver,
    settings: settingsResolver,
    notifier: customerNotifier,
    guard,
    audit,
    outbox,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
    logger,
  });
  /*
   * PR-5 (carried from PR-4): the reseller's two daily reports, read from their own panel
   * preferences. A closure reaches the panel's access service, built further down.
   */
  const resellerWebDailyReports = new ResellerWebDailyReportsService({
    resellers: resellerRepository,
    preferences: (scope, customerId) => resellerWebAccess.preferencesIn(scope, customerId),
    services: provisioningService,
    sales: new DrizzleReportingRepository(database.db),
    days: (now, presentation) => {
      const day = (range: 'TODAY' | 'YESTERDAY') => {
        const { current } = resolveReportPeriod({ range }, now, presentation);
        return {
          start: current.start,
          end: current.end,
          date: localDate(current.start, presentation.timezone),
        };
      };
      return { today: day('TODAY'), yesterday: day('YESTERDAY') };
    },
    presentation: new CachedTenantPresentationReader(tenants, clock),
    sellingCurrency: (scope) => settingsResolver.valueOf(scope, 'sales.currency'),
    repository: new DrizzleResellerSellingRepository(database.db),
    notifier: customerNotifier,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });
  const purchaseRecovery = new PurchaseRecoveryService({
    digitalAllowed: canShopDigitally,
    digitalOfferAvailable: async (scope, channel, variantId, customerId) => {
      try {
        const { variant } = await digitalShop.variant(scope, channel, variantId, customerId);
        return variant.available;
      } catch (error) {
        if (!isNexaError(error) || error.code !== MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND) {
          logger.warn({ tenantId: scope.tenantId }, 'Could not verify a digital recovery offer');
        }
        return false;
      }
    },
    digitalAudience: async (scope, tx) => {
      const mode = await digitalShopMode(scope, tx);
      if (mode === 'PUBLIC') return 'PUBLIC' as const;
      if (mode !== 'AUTHORIZED_ADMINS') return [];
      // Bound the permission lookups by the Telegram admin roster, not the customer base.
      const pilots = await telegramAdmins.reviewers(
        scope,
        'digital.catalog.edit',
        newCorrelationId(ids.uuid()),
        tx,
      );
      return pilots.flatMap(({ admin }) =>
        admin.telegramUserId === null ? [] : [admin.telegramUserId],
      );
    },
    repository: growthRepository,
    notifier: customerNotifier,
    scopeActivity: tenants,
    uow,
    clock,
  });
  const customerReminderLoop = new CustomerReminderLoop(
    [
      {
        // W10: queues nothing until the owner has configured it and switched it on.
        name: 'purchase-recovery',
        everyMs: RECOVERY_SWEEP_INTERVAL_MS,
        runOnce: async (scope) => purchaseRecovery.runOnce(scope),
      },
      {
        // W09: what is older than the owner keeps it. It tells nobody anything.
        name: 'growth-retention',
        everyMs: GROWTH_PURGE_INTERVAL_MS,
        runOnce: async (scope) => {
          await purchaseRecovery.purge(scope);
          return 0;
        },
      },
      {
        name: 'pending-payments',
        everyMs: 0,
        runOnce: async (scope) => {
          const report = await pendingPaymentReminderSweep.runOnce(scope);
          return report.payments + report.orders;
        },
      },
      {
        name: 'digital-subscriptions',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: (scope) => digitalSubscriptions.runOnce(scope),
      },
      {
        name: 'wallet-low-balance',
        // The service reminder cadence: a fall below a threshold is not a deadline.
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => (await walletLowBalanceSweep.runOnce(scope)).alerts,
      },
      {
        // Round N R2: a month-end reminder is not a deadline to the minute either.
        name: 'reseller-monthly-minimum',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => resellerMinimumService.runOnce(scope),
      },
      {
        // PR-5: once per reseller per tenant-local day; the day's row is the guard.
        name: 'reseller-web-daily-reports',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => resellerWebDailyReports.runOnce(scope),
      },
      {
        // Round 11, C2: an expiry date is a deadline; checked on every pass.
        name: 'reseller-expiry',
        everyMs: 0,
        runOnce: async (scope) => resellerExpiryService.runOnce(scope),
      },
      {
        name: 'reseller-tier-progression',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => resellerTierProgression.runOnce(scope),
      },
      {
        // Phase 6A PR-3: a hosted bot's expiry date is a deadline too. Installation-wide
        // (phase 6B D7): only the installation's own pass runs it — its tenant owns the
        // register of hosted bots — and every other tenant's pass skips it (PR-6).
        name: 'hosted-bot-expiry',
        everyMs: 0,
        runOnce: async (scope) =>
          scope.tenantId === installationTenantId ? hostedBotExpiry.runOnce(scope) : 0,
      },
      {
        // Reseller-phase PR-6: a dedicated bot's monthly fee. Installation-wide, like the expiry
        // sweep: only the installation's own pass runs it.
        name: 'reseller-bot-renewal',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => {
          if (scope.tenantId !== installationTenantId) return 0;
          const report = await resellerBotFees.runOnce(scope);
          return report.charged + report.noticed + report.stopped;
        },
      },
      {
        /*
         * Round 10, D1: the service reminder cadence. The lead time is at least an hour, so a
         * fifteen-minute pass always lands inside it; the flag is read inside the pass.
         */
        name: 'service-auto-renew',
        everyMs: SERVICE_REMINDER_INTERVAL_MS,
        runOnce: async (scope) => {
          const report = await serviceAutoRenewService.runOnce(scope);
          return report.renewed + report.short + report.refused;
        },
      },
      {
        /*
         * NEXA-OWNER-BATCH-1 PR-3: every pass (each minute), because the per-panel rate limit
         * is per minute: a backlog drains at `max_per_minute` and never in a burst. The flag
         * is read inside the pass; with it off only unknown clocks are stamped.
         */
        name: 'service-auto-delete',
        everyMs: 0,
        runOnce: async (scope) => {
          const report = await serviceAutoDeleteService.runOnce(scope);
          return report.scheduled + report.planned;
        },
      },
    ],
    {
      scope: tenantFanOut.pass('customer-reminders', { budgetMs: CUSTOMER_REMINDER_INTERVAL_MS }),
      intervalMs: CUSTOMER_REMINDER_INTERVAL_MS,
      now: () => clock.now().getTime(),
      // Phase 6A PR-2: each bot's sweeps in its own slot of their interval.
      offsetMs: (scope, sweep, everyMs) =>
        scheduleOffsetMs(
          scope.tenantId,
          `${SCHEDULE_PURPOSES.customerReminders}:${sweep}`,
          everyMs,
          capacityResolver.tierOf(scope.tenantId),
        ),
      logger,
    },
  );

  const templateRepository = new DrizzleTemplateRepository(database.db);
  const templateCatalogue = new I18nTemplateCatalogue();
  // One reader for the resolver and the preview, so both show a tenant's dates the
  // same way and share one cache.
  const templatePresentation = new CachedTenantPresentationReader(tenants, clock);

  // The Payment Operations Center (program §10): the reports' own range resolver, in the
  // tenant's timezone and calendar, so a queue's date filter means what a report's does.
  const paymentOpsPeriods = new IntlReportPeriodResolver();
  const paymentAttentionReader = new DrizzlePaymentAttentionReader(database.db);
  const paymentOperationsService = new PaymentOperationsService({
    guard,
    attention: paymentAttentionReader,
    payments: paymentService,
    windows: {
      resolve: async (scope, input) => {
        const resolved = paymentOpsPeriods.resolve(
          input,
          clock.now(),
          await templatePresentation.presentationFor(scope),
        );
        return { start: resolved.current.start, end: resolved.current.end };
      },
    },
  });

  // Gateway Health (program §11): read-only, over the route service's own readiness reads,
  // the recorded facts, and the Payment Operations Center's queues and window.
  const gatewayHealthService = new GatewayHealthService({
    tonPaysV2Traffic: (scope) => providerDiagnostics.readTonPaysV2CallbackTraffic(scope.tenantId),
    tonPaysV2ResponseTime: (scope) => providerDiagnostics.readTonPaysV2ResponseTime(scope.tenantId),
    guard,
    routes: {
      routes: (scope) => paymentGatewayRepository.list(scope),
      readinessFacts: (scope, gateway) => paymentGatewayService.readinessFacts(scope, gateway),
      checkSupported: (provider) => paymentGatewayService.checkSupported(provider),
      lastCheck: (scope, provider) => gatewayCredentialStore.lastCheck(scope, provider),
    },
    reader: new DrizzleGatewayHealthReader(database.db),
    attention: paymentAttentionReader,
    operations: paymentOperationsService,
    clock,
  });

  const reportAccess = new ReportAccess(guard, admins, opsLog);
  const supplierRehearsal = new SupplierRehearsalService({
    repository: new DrizzleSupplierRehearsal(manualRepository, clock),
    shopEnabled: (scope, tx) => featureFlagResolver.isEnabled(scope, VIRTUAL_SERVICES_FLAG.key, tx),
    access: reportAccess,
    admins,
    scopeActivity: tenants,
    idempotency,
    ids,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
  });
  const supplierRehearsalLoop = new SupplierRehearsalLoop(supplierRehearsal, {
    scope: tenantFanOut.pass(SUPPLIER_JOB, { budgetMs: REHEARSAL_INTERVAL_MS }),
    clock,
    correlationId: () => newCorrelationId(ids.uuid()),
    logger,
  });
  const supplierPurchases = new SupplierPurchasesService({
    repository: new DrizzleSupplierPurchases(),
    costs: { recordSupplierCharge: (...args) => costService.recordSupplierCharge(...args) },
    access: reportAccess,
    scopeActivity: tenants,
    idempotency,
    ids,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
  });
  const costService = new CostService({
    repository: costRepository,
    access: reportAccess,
    fx: fxService,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    ids,
    idempotency,
    outbox,
    scopeActivity: tenants,
  });
  const growthService = new GrowthService({
    repository: growthRepository,
    access: reportAccess,
    periods: new IntlReportPeriodResolver(),
    presentation: templatePresentation,
    miniApp: { enabled: (scope) => featureFlagResolver.isEnabled(scope, 'mini_app') },
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    ids,
    idempotency,
    scopeActivity: tenants,
  });
  const expenseRepository = new DrizzleExpenseRepository(database.db);
  const customerPurchasesReader = new DrizzleCustomerPurchasesReader(database.db);
  const reportingService = new ReportingService({
    ownerAlerts,
    access: reportAccess,
    repository: new DrizzleReportingRepository(database.db),
    periods: new IntlReportPeriodResolver(),
    presentation: templatePresentation,
    salesCurrency: {
      salesCurrency: (scope) => settingsResolver.valueOf<CurrencyCode>(scope, 'sales.currency'),
    },
    writer: new DefaultReportExportWriter(),
    profit: new DrizzleProfitReader(database.db),
    profitCapacity: {
      poolSize: config.DATABASE_POOL_MAX,
      waitMs: Math.min(POOL_CONNECTION_TIMEOUT_MS * 2, config.DATABASE_STATEMENT_TIMEOUT_MS),
    },
    customerPurchases: customerPurchasesReader,
    expenses: expenseRepository,
    clock,
  });
  const expenseService = new ExpenseService({
    repository: expenseRepository,
    access: reportAccess,
    periods: new IntlReportPeriodResolver(),
    presentation: templatePresentation,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    uow,
    clock,
    ids,
  });
  const operationsOverview = new OperationsOverviewService({
    permissions: guard,
    repository: new DrizzleOperationsOverviewRepository(database.db),
    clock,
    counterCap: COUNTER_CAP,
  });
  const templateResolver = new TemplateResolver(
    templateRepository,
    featureFlagResolver,
    templateCatalogue,
    templatePresentation,
  );
  // Round P: the command menu renders through the tenant's resolver from here on.
  templateResolverRef.current = templateResolver;
  /*
   * Composes the destination block behind the application layer.
   *
   * Built after the resolver because it renders through it — four frozen keys, each a
   * tenant override away from being the tenant's own wording. `bot-runtime.ts` is handed
   * this rather than the resolver, so the surface can compose a destination and nothing
   * else.
   */
  const paymentDestinationRenderer = new PaymentDestinationRenderer(templateResolver);

  /*
   * The support FAQ (customer UX completion §J). Built after the template resolver
   * because the seeder renders the nine defaults through it — a tenant override of
   * `bot.faq.default_<n>_*` is the tenant's default. Two objects over one repository:
   * the operator's service, and the customer's reader that charges no permission.
   */
  const supportFaqRepository = new DrizzleSupportFaqRepository(database.db);
  const supportFaqSeeder = new SupportFaqSeeder({
    repository: supportFaqRepository,
    uow,
    templates: templateResolver,
    scopeActivity: tenants,
    ids,
    clock,
  });
  const supportFaqService = new SupportFaqService({
    repository: supportFaqRepository,
    seeder: supportFaqSeeder,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    ids,
    clock,
  });
  const supportScreenReader = new SupportScreenReader({
    repository: supportFaqRepository,
    seeder: supportFaqSeeder,
    settings: settingsResolver,
  });

  /*
   * The customer UX completion's application services (docs/customer-ux-completion-
   * audit.md). The capture service closes the ORDER windows when it opens, through the
   * two lanes that own them; `OrderService` closes captures when it opens its own. One
   * open prompt per customer, across three tables.
   */
  const customerCaptureService = new CustomerCaptureService({
    captures: customerCaptureRepository,
    windows: {
      closeOpenFor: async (scope, botInstanceId, customerId, at, tx) => {
        // The lane types its transaction; the capture port carries it opaquely, as
        // every other repository port does.
        const scoped = tx as TransactionScope;
        const usernameWindow = await usernameLane.openWindowFor(
          scope,
          botInstanceId,
          customerId,
          scoped,
        );
        if (usernameWindow !== null) {
          await usernameLane.closeWindow(scope, usernameWindow.id, 'SUPERSEDED', at, scoped);
        }
        const discountWindow = await discountCodeCaptureRepository.findOpen(
          scope,
          botInstanceId,
          customerId,
          tx,
        );
        if (discountWindow !== null) {
          await discountCodeCaptureRepository.close(scope, discountWindow.id, 'SUPERSEDED', at, tx);
        }
      },
    },
    customers: customerRepository,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const customServiceFlowService = new CustomServiceFlowService({
    pricer: customServicePricer,
    captures: customerCaptureService,
    orders: orderService,
    terms: orderCustomServiceTermsRepository,
    guard,
  });
  const customAddonFlowService = new CustomAddonFlowService({
    commercial: commercialActionService,
    captures: customerCaptureService,
  });
  const customerScreens = new CustomerScreenComposer(
    templateResolver,
    LEDGER_REASON_LABELS_FA,
    formatRelativePast,
  );
  /**
   * Package F — a customer hands one of their services to another customer of the tenant.
   * Only ownership moves: no provider is called, and the order, payment and ledger are left
   * as written. The recipient is told through the notification lane, in the transaction
   * that commits the transfer.
   */
  const serviceTransferService = new ServiceTransferService({
    repository: new DrizzleServiceTransferRepository(database.db),
    services: serviceRepository,
    orders: orderRepository,
    usageSnapshots: new DrizzleUsageSnapshotRepository(database.db),
    customers: customerRepository,
    captures: customerCaptureService,
    screens: customerScreens,
    /*
     * The location the service card shows, and for a custom service (Package D) the label
     * its order's frozen terms recorded — the one location that order was sold for.
     */
    locationOf: async (scope, service) => {
      // WP-A6: a service that has moved is where it moved to, whatever its product says.
      if (service.locationLabel !== null) return service.locationLabel;
      if (service.productId === null) {
        const terms = await orderCustomServiceTermsRepository.findByOrder(scope, service.orderId);
        return terms?.locationLabel ?? null;
      }
      const product = await productRepository.findById(scope, service.productId);
      return product?.display.serviceLocationLabel ?? null;
    },
    notifier: customerNotifier,
    outbox,
    audit,
    opsLog,
    guard,
    sessions,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /*
   * Customer 360 (spec §11, `docs/customer-account-transfer-audit.md`). Each is a thin
   * composition of the services above: the controls write the customer row and the
   * location override, the transfer reuses Package F's ownership rows and evaluator and the
   * wallet ledger, the manual order runs the customer's own four commands under the
   * operator's authority, and the toggle plans each service through the operator's
   * per-service request.
   */
  /*
   * Program §6 — the terms and rules. Two services over one repository: the operator's
   * (versions, publication, statistics) and the customer's (the gate's one question, the
   * accept button, and the standing Customer 360 shows).
   */
  const termsRepository = new DrizzleTermsRepository(database.db);
  const termsService = new TermsService({
    repository: termsRepository,
    flags: featureFlagResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    ids,
    clock,
  });
  const termsAcceptanceService = new TermsAcceptanceService({
    repository: termsRepository,
    flags: featureFlagResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    ids,
    clock,
  });
  const customerControlService = new CustomerControlService({
    customers: customerRepository,
    personalDiscounts: personalDiscountRepository,
    featureFlags: featureFlagResolver,
    locationOverrides: customerLocationOverrides,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    terms: termsAcceptanceService,
    // NEXA v099: the allowed numbers, for the overview's not-accepted number.
    settings: settingsResolver,
  });
  // R11 B7: a customer verifies their OWN phone number by sharing their Telegram contact.
  const phoneVerificationService = new PhoneVerificationService({
    customers: customerRepository,
    features: featureFlagResolver,
    // NEXA v095 PR-4 B: phone_verification.allowed_numbers, read in the write's transaction.
    settings: settingsResolver,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
  });
  const customerCrmService = new CustomerCrmService({
    crm: new DrizzleCustomerCrmRepository(database.db),
    customers: customerRepository,
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });
  const customerInsightService = new CustomerInsightService({
    reader: new DrizzleCustomerInsightReader(database.db),
    customers: customerRepository,
    auditHistory: new DrizzleAuditHistoryReader(database.db),
    guard,
  });
  const legacyHistoryRepository = new DrizzleLegacyHistoryRepository(database.db);
  const legacyHistoryIngest = new LegacyHistoryIngest({
    repository: legacyHistoryRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  });
  // legacy-materialize: catalogue steps (products, resellers, discount codes)
  const catalogMaterializeRepository = new DrizzleCatalogMaterializeRepository(database.db);
  const catalogMaterializeDeps = { guard, uow, scopeActivity: tenants, ids };
  const legacyMaterializeCatalog = {
    products: new ProductsMaterializeStep(catalogMaterializeRepository, catalogMaterializeDeps),
    resellers: new ResellersMaterializeStep(catalogMaterializeRepository, catalogMaterializeDeps),
    discounts: new DiscountsMaterializeStep(catalogMaterializeRepository, catalogMaterializeDeps),
  } as const;
  const legacyHistoryRead = new LegacyHistoryReadService({
    repository: legacyHistoryRepository,
    customers: customerRepository,
    guard,
    audit,
  });
  // legacy-materialize: history steps (payments, wallet history, tickets, referrals, discount usage)
  const legacyMaterializeDeps = {
    records: new DrizzleHistoryRecordReader(database.db),
    uow,
    scopeActivity: tenants,
    ids,
  };
  const legacyMaterializeHistory = {
    payments: new PaymentHistoryStep(
      legacyMaterializeDeps,
      new DrizzlePaymentHistoryRepository(database.db, ids),
    ),
    walletHistory: new WalletHistoryStep(
      legacyMaterializeDeps,
      new DrizzleWalletHistoryRepository(database.db, ids),
    ),
    tickets: new TicketHistoryStep(
      legacyMaterializeDeps,
      new DrizzleTicketHistoryRepository(database.db, ids),
    ),
    referrals: new ReferralHistoryStep(
      legacyMaterializeDeps,
      new DrizzleReferralHistoryRepository(database.db, ids),
    ),
    discountUsage: new DiscountUsageHistoryStep(
      legacyMaterializeDeps,
      new DrizzleDiscountUsageHistoryRepository(database.db, ids),
    ),
  };
  // End legacy-materialize: history steps
  const legacyRecordsRead = new LegacyRecordsReadService({
    repository: new DrizzleLegacyRecordsRepository(database.db),
    guard,
    audit,
  });
  const legacyMoneyHistory = new LegacyMoneyHistoryService({
    reader: new DrizzleLegacyMoneyHistoryReader(database.db),
    customers: customerRepository,
    guard,
  });
  const customerAccountTransferService = new CustomerAccountTransferService({
    repository: new DrizzleCustomerAccountTransferRepository(database.db),
    customers: customerRepository,
    services: serviceRepository,
    serviceTransfers: new DrizzleServiceTransferRepository(database.db),
    transferability: serviceTransferService,
    wallet: walletRepository,
    sellingCurrency: (scope, tx) =>
      settingsResolver.valueOf<CurrencyCode>(scope, 'sales.currency', tx),
    guard,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    uow,
    idempotency,
    outbox,
    clock,
    ids,
  });
  const manualOrderService = new ManualOrderService({
    orders: orderService,
    payments: paymentService,
    guard,
    audit,
    opsLog,
  });
  const customerServicesToggleService = new CustomerServicesToggleService({
    services: serviceRepository,
    provisioning: provisioningService,
    guard,
    audit,
    uow,
    idempotency,
  });
  /*
   * WP-A7 — support tickets. ONE service for the bot and the Web Admin. An administrator's
   * reply enqueues `TICKET_REPLY` on the customer lane in the transaction that writes it,
   * through the same notifier every other producer uses.
   */
  const ticketRepository = new DrizzleTicketRepository(database.db);
  const ticketCategoryRepository = new DrizzleTicketCategoryRepository(database.db);
  const ticketCategoryService = new TicketCategoryService({
    categories: ticketCategoryRepository,
    templates: templateResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  // TB7: the business-chat handoffs a ticket carries (written by business-chats below).
  const businessEscalationRepository = new DrizzleBusinessEscalationRepository(database.db);
  // Phase 4 PR-4: the support AI's ticket trigger, bound once the support AI is built below.
  const ticketAiRef: { current: SupportTicketAiTrigger | null } = { current: null };
  const rickpanelDeskRef: { current: RickpanelDeskService | null } = { current: null };
  const incidentCareRepository = new DrizzleIncidentCareRepository(database.db);
  const incidentCare = new IncidentCareService(incidentCareRepository);
  const ticketService = new TicketService({
    customerText: (scope, customerId, text, tx) =>
      incidentCare.recordOptOut(scope, customerId, text, clock.now(), tx),
    channel: {
      accepts: async (scope, input, tx) =>
        (await rickpanelDeskRef.current?.accepts(scope, input, tx)) ?? 'NATIVE',
      enqueue: async (scope, input, tx) => {
        await rickpanelDeskRef.current?.enqueue(scope, input, tx);
      },
    },
    /*
     * PR-5 (reseller web panel «پاسخ تیکت»): an ACTIVE reseller who switched it off reads the
     * reply in the panel instead. A closure: the panel's access service is built further down.
     */
    replyNotices: {
      wanted: async (scope, customerId, tx) =>
        (await resellerService.standing(scope, customerId, tx)) === null ||
        (await resellerWebAccess.preferencesIn(scope, customerId, tx)).ticketReply,
    },
    supportAi: {
      customerMessagePosted: async (scope, input, tx) => {
        // A RickPanel message is answered by the assistant only where its panel allows it.
        if (
          input.message.idempotencyKey?.startsWith(RICKPANEL_MESSAGE_KEY) === true &&
          (await rickpanelDeskRef.current?.automatic(
            scope,
            input.ticket.id,
            tx as TransactionScope,
          )) !== true
        )
          return;
        await ticketAiRef.current?.customerMessagePosted(scope, input, tx);
      },
      shouldNotifyAiReply: async (scope, input, tx) =>
        (await ticketAiRef.current?.shouldNotifyAiReply(scope, input, tx)) ?? false,
    },
    intentRouting: {
      enabled: (scope, tx) => settingsResolver.valueOf(scope, 'tickets.intent_routing', tx),
      autoCloseHours: async (scope, tx) =>
        (await settingsResolver.valueOf<boolean>(scope, 'tickets.auto_close_enabled', tx))
          ? settingsResolver.valueOf<number>(scope, 'tickets.auto_close_hours', tx)
          : null,
      reopenWindowDays: async (scope, tx) =>
        (await settingsResolver.valueOf<boolean>(scope, 'tickets.intent_routing', tx))
          ? settingsResolver.valueOf<number>(scope, 'tickets.reopen_window_days', tx)
          : 0,
      pendingHumanWork: async (scope, ticketId, tx) =>
        (await ticketAiRef.current?.pendingHumanWork(scope, ticketId, tx)) ?? true,
      moneyMatter: moneyMatterOf,
    },
    tickets: ticketRepository,
    categories: ticketCategoryRepository,
    escalations: businessEscalationRepository,
    categorySeeder: ticketCategoryService,
    customers: customerRepository,
    context: new DrizzleTicketContextReader(database.db),
    admins,
    permissions: permissionResolver,
    notifier: customerNotifier,
    outbox,
    audit,
    opsLog,
    guard,
    sessions,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
    idempotency,
  });
  const ticketScreens = new TicketScreenComposer(templateResolver);
  const resellerRequestService = new ResellerRequestService({
    requests: new DrizzleResellerRequestRepository(database.db),
    resellers: resellerRepository,
    registrar: resellerAdminService,
    customers: customerRepository,
    features: featureFlagResolver,
    settings: settingsResolver,
    notifier: customerNotifier,
    outbox,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /**
   * Phase A2 (`docs/direct-message-audit.md`): a direct message from Customer 360. Its own
   * row and permission; delivered by the customer notification lane below, as
   * `DIRECT_MESSAGE` / `DIRECT_MESSAGE_MEDIA` — no second transport.
   */
  const directMessageRepository = new DrizzleDirectMessageRepository(database.db);
  const customerDirectMessageService = new CustomerDirectMessageService({
    repository: directMessageRepository,
    notifier: customerNotifier,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
  });
  /** Phase A2: the direct-message files Telegram never took, cleared after retention. */
  const directMessageFileSweeper = new RetentionSweeper(
    {
      name: 'direct-message-files',
      purge: (now, limit) =>
        directMessageRepository.purgeFileContentBefore(
          new Date(now.getTime() - DIRECT_MESSAGE_FILE_RETENTION_DAYS * 24 * 3_600_000),
          now,
          limit,
        ),
    },
    clock,
    logger,
    { intervalMs: 3_600_000, initialDelayMs: 95_000, batchSize: 50, maxBatchesPerTick: 100 },
  );
  /**
   * HF-A7: retention for support's staged reply files. A delivered file's bytes are cleared
   * by the delivery itself; this clears what Telegram never took — a customer who blocked
   * the bot, an unconfirmed upload — once it is `TICKET_REPLY_FILE_RETENTION_DAYS` old. The
   * row, and the message it belongs to, stay. Hourly: a held file counts against the
   * tenant's staging bound until it is cleared.
   */
  const ticketReplyFileSweeper = new RetentionSweeper(
    {
      name: 'ticket-reply-files',
      purge: (now, limit) =>
        ticketRepository.purgeReplyFileContentBefore(
          new Date(now.getTime() - TICKET_REPLY_FILE_RETENTION_DAYS * 24 * 3_600_000),
          now,
          limit,
        ),
    },
    clock,
    logger,
    {
      intervalMs: 3_600_000,
      initialDelayMs: 90_000,
      // Small batches: each row cleared can release up to ten megabytes of bytea.
      batchSize: 50,
      maxBatchesPerTick: 100,
    },
  );
  const customerCounters = new DrizzleCustomerCountersReader(database.db);
  /**
   * The FAQ screen, rendered into message parts HERE — application code holds the
   * resolver, the surface does not — and split at item boundaries by `composeFaqScreen`.
   */
  const supportScreenParts = async (
    scope: TenantContext,
  ): Promise<{ readonly parts: readonly string[]; readonly supportUrl: string | null }> => {
    const screen = await supportScreenReader.screenFor(scope);
    if (screen.faqs.length === 0) return { parts: [], supportUrl: screen.supportUrl };
    const heading = await templateResolver.render(scope, 'bot.faq.heading', {});
    const footer = await templateResolver.render(scope, 'bot.faq.footer', {});
    const items = new Map<string, string>();
    for (const [index, faq] of screen.faqs.entries()) {
      const number = faqNumberMarker(index + 1);
      items.set(
        number,
        await templateResolver.render(scope, 'bot.faq.item', {
          number,
          question: faq.question,
          answer: faq.answer,
        }),
      );
    }
    const parts = composeFaqScreen(
      screen.faqs,
      { heading, footer, item: (number) => items.get(number) ?? '' },
      TELEGRAM_MESSAGE_MAX,
    );
    return { parts, supportUrl: screen.supportUrl };
  };

  const paymentAccountService = new PaymentAccountService({
    repository: paymentAccountRepository,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });

  /**
   * The receipt lane.
   *
   * It holds the WHOLE capture port, because it closes a window the payment path opens;
   * the payment READ alone, narrowed by its own type, because nothing here may confirm,
   * reject or settle anything — the addendum's own words, enforced by the dependency
   * rather than only by the permission.
   */
  /*
   * The reviewer's caption (File 01 §4): ONE builder, shared by the pull item and the push.
   * The balance through the ledger's own SUM, gated by the guard's one resolution rule; the
   * labels through the tenant's own template overrides.
   */
  const receiptReviewFacts = new DrizzleReceiptReviewFactsReader(database.db);
  const receiptReviewCaption = new ReceiptReviewCaption({
    facts: receiptReviewFacts,
    balances: walletRepository,
    guard,
    labels: templateResolver,
    // F1 (round N): the payment's own wallet movement, for the review message's final record.
    movements: receiptReviewFacts,
  });

  const receiptServiceDeps = {
    captures: receiptCaptureRepository,
    receipts: paymentReceiptRepository,
    payments: paymentRepository,
    credits: receiptCreditRepository,
    outbox,
    caption: receiptReviewCaption,
    customers: customerRepository,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  };
  const receiptService = new ReceiptService(receiptServiceDeps);

  const digitalReceiptService = new ReceiptService({
    ...receiptServiceDeps,
    payments: digitalPaymentRepository,
  });

  const templatesService = new TemplateManagementService(
    guard,
    uow,
    templateRepository,
    featureFlagResolver,
    templateCatalogue,
    audit,
    outbox,
    idempotency,
    clock,
    ids,
    tenants,
    // The RAW recorder, for the same reason as above: a denial is recorded
    // after its transaction has already rolled back.
    opsLogWriter,
    // For the mutation-time session-revocation check.
    sessions,
    templatePresentation,
  );

  /**
   * The customer-facing messenger, built ONCE and shared.
   *
   * Two instances would be two copies of the send-failure condition logic reading the
   * same rows, which is harmless, and two different renderer configurations, which is
   * not: a tenant's template override has to land in every message a customer reads,
   * including the one a background sweep sends about a service they have paid for.
   *
   * Built here rather than inline in `botRuntime` because the provisioner role needs it
   * too and does not construct a bot runtime.
   */
  /**
   * R1: the customer main menu as each tenant has it — «دکمه‌های ربات». ONE object read by
   * the messenger (the keyboard it draws) and the runtime (the labels a tap is matched
   * against), so the two cannot disagree about a renamed or hidden button.
   */
  /*
   * Round T: the PUBLISHED layout while its projection is current, else the legacy path
   * over `bot.main_menu` — never the draft. One statement per decision; the builder's read
   * shares it (`fromState`).
   */
  const mainMenuSource = new PublishedMainMenuSource(
    mainMenuBuilderRepository,
    settingsResolver,
    opsLog,
  );
  /*
   * R10 D2: what the customer side reads of the owner's custom buttons — which are drawn on a
   * bot's keyboard, which labels route a tap, and the answer to a tap. Decided from state
   * (flag, archive, bot, the PUBLISHED layout), never from the route.
   */
  const customMenuRuntime = new CustomMenuButtonRuntime({
    repository: customMenuButtonRepository,
    features: featureFlagResolver,
    source: mainMenuSource,
    isTelegramAdmin: async (scope, telegramUserId, correlationId) =>
      (await telegramAdmins.resolve(scope, telegramUserId, correlationId)) !== null,
    audit,
    opsLog,
    guard,
  });
  const mainMenuLayout = new MainMenuLayout({
    activeResellerFor: async (scope, chatId) => {
      if (isSystemContext(scope) || !/^\d+$/.test(chatId)) return false;
      const { items } = await customerRepository.list(scope, { telegramUserId: chatId }, 1, null);
      const customer = items[0];
      return (
        customer !== undefined &&
        (await resellerRepository.findByCustomer(scope, customer.id))?.status === 'ACTIVE'
      );
    },
    source: mainMenuSource,
    customButtons: customMenuRuntime,
    settings: settingsResolver,
    features: featureFlagResolver,
    templates: templateResolver,
    historyFor: (scope, candidate) =>
      mainMenuBuilderRepository.recentRouteHistory(scope, candidate),
    hasConflictingLabelOwner: (scope, ownership) =>
      mainMenuBuilderRepository.hasConflictingLabelOwner(scope, ownership),
    miniAppShortcutFor: async (scope, id) => {
      if (isSystemContext(scope)) return null;
      const botId = id as BotInstanceId;
      const menu = await botManagementRepository.telegramMenuFor(scope, botId);
      return menu?.showMiniAppInMainMenu === true && (await miniAppLaunchUrl(scope, botId)) !== null
        ? CATALOGUE_FA['bot.menu.miniapp_button']
        : null;
    },
    /*
     * F5: the trial button is drawn while `trialOffersFor` — the evaluator the claim and
     * the operator's overview use — names at least one panel. The keyboard is a tenant's,
     * so this is the tenant-wide answer; the claim decides the customer's own allowance.
     */
    trials: {
      // A system scope draws no customer's keyboard, so it offers no trial.
      anyOffered: async (scope) =>
        !isSystemContext(scope) &&
        (
          await trialOffersFor(
            {
              configs: panelTrialConfigRepository,
              panelSales: panelSalesGate,
              panels: panelRepository,
              usernames: usernameLane,
            },
            scope,
          )
        ).length > 0,
    },
  });
  /*
   * Premium UI: the slot rows and each bot's test verdict, as the messenger reads them —
   * cached per bot for thirty seconds, forgotten at once by this process on a save or a
   * test (`AppearanceService.invalidate`).
   */
  const appearanceRepository = new DrizzleAppearanceRepository(database.db);
  const appearanceReader = new CachedAppearanceReader(appearanceRepository, clock, (scope) =>
    settingsResolver.valueOf(scope, 'bot.button_emoji_appearance'),
  );
  /*
   * Round P: the Web Admin's view of the whole menu — the items with the keyboard's own
   * decision about each, the desired command list, and every bot's sync state — and the
   * two actions on that state. Reads `MainMenuLayout` (one evaluator) and writes the
   * arrangement through nothing of its own.
   */
  const botMenu = new BotMenuService({
    guard,
    audit,
    opsLog,
    idempotency,
    clock,
    settings: settingsResolver,
    mainMenu: mainMenuLayout,
    templates: templateResolver,
    defaultLabel: (key) => templateCatalogue.defaultBody(key, DEFAULT_TEMPLATE_LOCALE),
    commandMenu,
    commandSync: botCommandSync,
  });
  /*
   * Round T: the button builder. Reads the SAME evaluator (`describeFor` for the gate
   * answers, `rowsFor` for the live keyboard) and the SAME appearance rows for per-bot icon
   * eligibility; writes the projection through the setting repository's own conditional
   * write, inside the publish's transaction.
   */
  const botMenuBuilder = new BotMenuBuilderService({
    repository: mainMenuBuilderRepository,
    guard,
    uow,
    audit,
    outbox,
    // The RAW recorder: a denial is written after the transaction, a recovery inside it.
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    settings: settingsResolver,
    settingRepository,
    mainMenu: mainMenuLayout,
    source: mainMenuSource,
    templates: templateResolver,
    defaultLabel: (key) => templateCatalogue.defaultBody(key, DEFAULT_TEMPLATE_LOCALE),
    bots: appearanceRepository,
    customButtons: customMenuButtonRepository,
    features: featureFlagResolver,
  });
  /*
   * R10 D2: the Web Admin's custom main-menu buttons. A custom label may not take a label the
   * keyboard already routes: the registry buttons as this tenant renders them, their shared
   * default labels (a keyboard drawn before a rename still routes by them) and the management
   * panel's.
   */
  const customMenuButtons = new CustomMenuButtonService({
    repository: customMenuButtonRepository,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    features: featureFlagResolver,
    reservedLabels: async (scope) => {
      const keys = [
        ...MAIN_MENU_BUTTONS.map((button) => button.label),
        ADMIN_MENU_BUTTON.label,
        RESELLER_PANEL_MENU_LABEL,
      ] as const;
      const rendered = await Promise.all(
        keys.map((key) => templateResolver.render(scope, key, {})),
      );
      return [
        ...rendered,
        ...keys.map((key) => CATALOGUE_FA[key]),
        CATALOGUE_FA['bot.menu.miniapp_button'],
        ...REPLACED_MAIN_MENU_LABELS.map((replaced) => replaced.label),
      ].map((label) => label.trim());
    },
  });
  const botCommandSyncLoop = new BotCommandSyncLoop(botCommandSync, {
    now: () => clock.now(),
    logger,
  });
  // R4 PR-F: «دکمه‌های داخل پیام» and «ایموجی پریمیوم» (+ R5C-2 B2's «نمایش پلن‌ها به‌صورت جدول»),
  // the tenant's feature flags; ONE object, read by the customer messenger and the broadcast transport.
  const richMessageSupport: RichMessageSupport = {
    modeFor: async (scope) => {
      // The second switch is inert without the first, so it is read only behind it.
      const enabled = await featureFlagResolver.isEnabled(scope, 'rich_messages');
      return {
        enabled,
        premiumEmoji: enabled && (await featureFlagResolver.isEnabled(scope, 'rich_premium_emoji')),
        // R5C-2 B2: the plan table is its own switch, inert without the first.
        planTable: enabled && (await featureFlagResolver.isEnabled(scope, 'rich_plan_table')),
      };
    },
    now: () => clock.now(),
  };
  const customerMessenger = new TelegramCustomerMessenger(
    // The tenant's own renderer, so an override lands in exactly the messages a
    // customer reads. It validates values against the key's declaration on the way
    // out, which is what stops a literal `{token}` reaching a customer.
    templateResolver,
    // The token of the bot the customer WROTE to, never the tenant's active bot.
    // `botInstances` owns that lookup; `tenants` would be the wrong object and the
    // wrong question.
    botInstances,
    opsLog,
    // Whether this bot's send-failure condition is still open, read from the
    // row. It decides whether a successful send writes a recovery, so it must
    // not be a field this process set on itself: a replica that restarted, or
    // a second replica, could not then close a condition it did not open.
    new DrizzleOperationalConditionReader(database.db),
    config.TELEGRAM_API_BASE_URL,
    config.NOTIFICATION_SEND_TIMEOUT_MS,
    mainMenuLayout,
    appearanceReader,
    // Owner spec §6: the inline buttons' styles, the tenant's `bot.inline_buttons`.
    {
      stylesFor: (scope) =>
        settingsResolver.valueOf<InlineButtonStyles>(scope, 'bot.inline_buttons'),
      paymentLayoutFor: async (scope, botInstanceId) =>
        (await settingsResolver.valueOf<PaymentButtonLayouts>(scope, 'bot.payment_button_layout'))
          .bots[botInstanceId] ?? null,
      paymentMethodAppearancesFor: (scope) =>
        settingsResolver.valueOf<PaymentMethodAppearances>(scope, 'bot.payment_method_appearance'),
      // UX Batch 01, item 2: each category's own colour, the tenant's `bot.category_colors`.
      categoryColorsFor: (scope) =>
        settingsResolver.valueOf<CategoryColors>(scope, 'bot.category_colors'),
      // Phase 2 Item 3: each inline button's optional premium icon, `bot.inline_button_icons`.
      iconsFor: (scope) =>
        settingsResolver.valueOf<InlineButtonIcons>(scope, 'bot.inline_button_icons'),
      // Phase 2 Item 2: each category's premium icon and after-emoji, `bot.category_icons`.
      categoryIconsFor: (scope) =>
        settingsResolver.valueOf<CategoryIcons>(scope, 'bot.category_icons'),
    },
    // Roadmap D4: best-effort bookkeeping around a send is logged, never thrown.
    logger,
    richMessageSupport,
    // B3: «منوی پایین همیشه نمایش داده شود» — off by default, so the menu keyboard is not
    // `is_persistent` and a customer who hides it is not shown it again.
    { enabled: (scope) => featureFlagResolver.isEnabled(scope, 'persistent_bottom_menu') },
    async (scope, telegramUserId) =>
      (await telegramAdmins.resolve(scope, telegramUserId, newCorrelationId(ids.uuid()))) !== null,
  );
  const appearance = new AppearanceService({
    repository: appearanceRepository,
    // The SAME messenger every customer message goes through: the test message is decorated
    // by the same renderer, sent by the same transport, and read by the same classification.
    probe: customerMessenger,
    libraryEmoji: (scope) =>
      settingsResolver.valueOf<CustomEmojiLibraryEntry[]>(scope, CUSTOM_EMOJI_LIBRARY_SETTING_KEY),
    buttonEmojiIds: async (scope) => {
      const [inline, categories, paymentMethods, overrides, published] = await Promise.all([
        settingsResolver.valueOf<InlineButtonIcons>(scope, 'bot.inline_button_icons'),
        settingsResolver.valueOf<CategoryIcons>(scope, 'bot.category_icons'),
        settingsResolver.valueOf<PaymentMethodAppearances>(scope, 'bot.payment_method_appearance'),
        settingsResolver.valueOf<ButtonEmojiAppearance>(scope, 'bot.button_emoji_appearance'),
        mainMenuSource.snapshotFor(scope),
      ]);
      const layout = published.source.kind === 'EXPLICIT' ? published.source.layout : undefined;
      const menu =
        layout === undefined
          ? []
          : [...layout.buttons, ...(layout.v === 2 ? layout.customButtons : [])];
      return [
        ...menu.flatMap(({ directIcon }) => (directIcon === undefined ? [] : [directIcon.id])),
        ...[...Object.values(overrides.inline), ...Object.values(overrides.categories)].flatMap(
          (override) => (override?.mode === 'CUSTOM' ? [override.icon.id] : []),
        ),
        ...Object.values(paymentMethods).flatMap(({ customEmojiId }) =>
          typeof customEmojiId === 'string' ? [customEmojiId] : [],
        ),
        ...Object.values(inline).filter((id) => id !== undefined),
        ...Object.values(categories).flatMap(({ before }) =>
          before === undefined ? [] : [before],
        ),
      ];
    },
    admins: {
      telegramUserIdOf: async (scope, adminId, tx) =>
        (await admins.findById(scope, adminId as AdminId, tx))?.telegramUserId ?? null,
    },
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    // The condition rows, read from the database as the messenger reads them.
    conditions: new DrizzleOperationalConditionReader(database.db),
    clock,
    ids,
    invalidate: (scope) => appearanceReader.forget(scope),
  });
  /*
   * R2 (items 4 and 11): the invoice screens the gateway worker and the turn both edit, and
   * the renewal's payment screens the notification lane closes before the result.
   */
  const wizardScreens: WizardInvoiceScreens = new WizardInvoiceScreens({
    state: telegramMessageState,
    payments: paymentRepository,
    invoices: gatewayPayments,
    messenger: customerMessenger,
    clock,
    actor: () => systemJobActor('telegram-wizard-screens', newCorrelationId(ids.uuid())),
    // R9 C1: the customer's chat for a next step told in a new message. Declared below, read
    // at call time (the worker's first pass is long after this object graph is built).
    contacts: {
      contactFor: (scope, customerId, tx) => customerContacts.contactFor(scope, customerId, tx),
    },
  });

  /**
   * The bytes of a receipt, fetched with the token of the bot that received it.
   *
   * INFRASTRUCTURE injected into the controller, so the surface holds no network sink
   * and no token: what it gets back is bytes or `UNAVAILABLE`, and it cannot ask for
   * anything else.
   *
   * `botInstances` is the token lookup for the reason the messenger states two objects
   * up — a `file_id` is scoped to the bot that received it, and the receipt row records
   * which one that was. `NOTIFICATION_SEND_TIMEOUT_MS` is reused rather than given a key
   * of its own: both are one Telegram HTTP call under an operator's or a customer's
   * nose, and a second knob for the same bound is a second thing to get wrong. The FILE
   * base is the same configured origin, which is what Telegram itself uses and what lets
   * a local stand-in serve both in a test.
   */
  const receiptFiles = new TelegramReceiptFiles({
    bots: botInstances,
    apiBaseUrl: config.TELEGRAM_API_BASE_URL,
    fileBaseUrl: config.TELEGRAM_API_BASE_URL,
    timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
  });

  /**
   * Telling a customer their service is ready, and nothing else.
   *
   * `contacts` is a NARROW closure over the customer repository for the reason
   * `purchases` is one over the order repository: handing the delivery sweep
   * `CustomerRepository` would hand a background worker `setStatus`, and therefore the
   * ability to block a customer.
   *
   * It refuses rather than guesses when `firstBotInstanceId` is null. That column is the
   * only durable record of which bot a customer actually wrote to, and `CustomerMessage`
   * forbids substituting another one: for a tenant running a public bot beside a
   * reseller bot, a message from the wrong account leaks the relationship between them.
   *
   * ## What this is NOT, stated because the sentence above invites the wrong reading
   *
   * `first_bot_instance_id` is the bot the customer FIRST contacted, not the bot they
   * bought through. For a tenant with one bot those are the same and the announcement is
   * correct. For a tenant with two, a customer who first wrote to the public bot and
   * later ordered through the reseller bot is announced to from the public one — the
   * very leak the paragraph above says must not happen.
   *
   * It is not fixed here because there is nothing to fix it WITH: `orders` carries no
   * bot instance, so this release genuinely does not record which bot a purchase came
   * through, and inventing an answer is worse than using the only recorded one. Carried
   * as `OQ-PROV-02` in `docs/open-questions.md` with the column that would close it.
   */
  /*
   * HF-A9: the quiet window, from the flag, its two settings and the tenant's display
   * timezone. Readers only — the reason `serviceReminderSweep` gives — and the same cached
   * presentation reader every rendered date uses, so the window and "expires today" agree
   * about the tenant's local day. Exposed on the container so a test drives the lane with
   * the very reader production uses.
   */
  const reminderQuietHours = new SettingsQuietHoursReader({
    settings: settingsResolver,
    features: featureFlagResolver,
    presentation: templatePresentation,
  });
  /** R5A-2 item 5: whether the owner's emergency switch is on; read per row, never cached. */
  const automatedNoticesPaused = async (scope: TenantContext): Promise<boolean> =>
    (await settingsResolver.valueOf<boolean>(scope, CUSTOMER_NOTICES_PAUSE_SETTING_KEY)) === true;
  /**
   * The customer notification lane: repository, dispatcher and timer.
   *
   * Built after `customerMessenger` because it shares it — one messenger for every
   * customer-facing send in the process, so the bot-token resolution, the template
   * rendering and the 429 classification cannot diverge between the reply path and the
   * background one.
   */
  /**
   * Phase E3 (`docs/incidents.md`): incidents and maintenance. The record is this module's;
   * every effect goes through its owning module's existing write path, as the operator.
   */
  const incidentRepository = new DrizzleIncidentRepository(database.db);
  const incidentService = new IncidentService({
    repository: incidentRepository,
    effects: new ModuleIncidentEffects({
      panels: {
        drainOf: async (scope, panelId) => {
          const view = await panelRepository.find(scope as TenantContext, panelId);
          if (view === null) return undefined;
          return view.panel.drain === null ? null : { reason: view.panel.drain.reason };
        },
        setDrain: (scope, actor, panelId, input) =>
          panelService.setDrain(scope, actor, panelId, input),
      },
      locations: {
        find: async (scope, id) => {
          const row = await serviceLocationRepository.findById(scope, id);
          return row === null ? null : { enabled: row.enabled, panelId: row.panelId };
        },
        // The location module's own narrow switch, under its lock (Codex, #162): never a
        // full update rebuilt from a row read before the lock.
        setEnabled: (scope, actor, input) =>
          serviceLocationAdminService.setEnabled(scope, actor, input),
      },
      products: {
        statusOf: async (scope, id) =>
          (await productRepository.findById(scope, id))?.status ?? null,
        activate: (scope, actor, input) => productService.activate(scope, actor, input),
        deactivate: (scope, actor, input) => productService.deactivate(scope, actor, input),
      },
      gateways: {
        statusOf: async (scope, provider) =>
          (await paymentGatewayRepository.find(scope, provider as PaymentGatewayProvider))
            ?.status ?? null,
        setStatus: (scope, actor, input) => paymentGatewayService.setStatus(scope, actor, input),
      },
    }),
    notifier: customerNotifier,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
    logger,
    conditions: new DrizzleOperationalConditionReader(database.db),
  });
  const incidentMessages = createIncidentMessages(translator);
  const incidentAssistant = new IncidentAssistant({
    incidentMessages,
    repository: incidentRepository,
    incidents: incidentService,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    settings: settingsResolver,
  });
  const supportOpsRepository = new DrizzleSupportOpsRepository(database.db);
  const incidentReminders = new IncidentReminderService({
    repository: supportOpsRepository,
    incidents: incidentService,
    incidentRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    settings: settingsResolver,
    clock,
    ids,
  });
  const incidentSchedulerLoop = new IncidentSchedulerLoop(incidentService, {
    after: async (scope) => {
      await incidentReminders.remindDue(scope);
      await incidentFollowups.pass(scope);
      await uow.run(scope, async (tx) => {
        await supportOpsRepository.purge(scope, clock.now(), tx);
        await rickpanelSupportRepository.purge(scope, clock.now(), tx);
      });
    },
    scope: tenantFanOut.pass('incident-scheduler', { budgetMs: INCIDENT_SCHEDULER_INTERVAL_MS }),
    intervalMs: INCIDENT_SCHEDULER_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  const broadcastRepository = new DrizzleBroadcastRepository(database.db);
  const welcomeMessage = new WelcomeMessageService({
    media: tenantMediaRepository,
    features: featureFlagResolver,
    render: (scope, key, values) => templateResolver.render(scope, key, values),
    messenger: customerMessenger,
    testTargetFor: (scope, adminId) => broadcastRepository.testTargetFor(scope, adminId),
    salesCurrency: (scope) => settingsResolver.valueOf<CurrencyCode>(scope, 'sales.currency'),
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    uow,
    clock,
  });
  const customerNotificationLoop = new CustomerNotificationLoop(
    new CustomerNotificationService({
      notifications: customerNotificationRepository,
      holdBroadcasts: (scope, botInstanceId, retryAfterMs, at) =>
        uow.run(scope, (tx) =>
          broadcastRepository.holdBot(
            scope,
            botInstanceId,
            new Date(at.getTime() + Math.max(retryAfterMs, BROADCAST_RETRY_FLOOR_MS)),
            at,
            tx,
          ),
        ),
      // The refund-request sentences (WP19), read from the request row the kind names.
      serviceRefunds: serviceRefundRequests,
      /*
       * Package F: the recipient's sentence, read from the transfer row, and its one button
       * — derived from the subject by the surface that owns the callback vocabulary.
       */
      serviceTransfers: serviceTransferService,
      // Round 10, D1: the two automatic-renewal notices, read from the run row they name.
      autoRenew: serviceAutoRenewService,
      // PR-3: the automatic-deletion warning, read from the run row it names.
      autoDelete: serviceAutoDeleteService,
      // WP-A7: support's reply, read from the ticket message the notification names.
      tickets: ticketService,
      // PR-2: an operator's message to an applicant, and the decision, read from their rows.
      resellerRequests: resellerRequestService,
      // Reseller-phase PR-6: the dedicated bot's activation link and fee notice.
      resellerBots,
      // Phase A2: an operator's direct message, read from the message row it names.
      directMessages: customerDirectMessageService,
      // Phase E3: an incident notice's words, read from its communication row.
      incidents: incidentService,
      buttonsFor: notificationButtons,
      /*
       * R11 A11: an ended order's screen — its summary and where re-ordering leads — read from
       * the order the notification names, with the state the lane checks against the kind.
       */
      orderEnds: {
        screenFor: async (scope, orderId) => {
          const order = await orderRepository.findById(scope, orderId as OrderId);
          return order === null ? null : { state: order.state, screen: orderEndScreen(order) };
        },
      },
      /*
       * The ledger reader the refund sentence renders from. The wallet repository
       * itself, because both figures are derived from `wallet_entries` and a
       * second implementation would be a second answer to "how much did we give
       * back" — which is the thing `RefundService`'s one credit path exists to
       * prevent, applied to the reading side.
       */
      refundFigures: walletRepository,
      // R4 A5: an administrator's adjustment, read from its own ledger entry.
      adminAdjustments: walletRepository,
      referralCommission: async (scope, customerId, orderId) => {
        if (!(await featureFlagResolver.isEnabled(scope, 'referral_commission_notice')))
          return null;
        const commission = await referralCommissionRepository.findByOrder(scope, orderId);
        if (
          commission?.state !== 'EARNED' ||
          commission.notifyOnEarn !== true ||
          commission.referrerId !== customerId ||
          commission.earnedEntryId === null
        )
          return null;
        const entry = await walletRepository.findByReference(scope, `${orderId}:referral`);
        if (
          entry === null ||
          entry.id !== commission.earnedEntryId ||
          entry.customerId !== customerId ||
          entry.reason !== 'REFERRAL_COMMISSION' ||
          entry.direction !== 'CREDIT'
        )
          return null;
        const balance = await walletRepository.balanceOf(scope, customerId, entry.amount.currency);
        return {
          purchase: commission.basis,
          percent: commission.percent,
          amount: entry.amount,
          balance: money(balance.amountMinor, balance.currency),
        };
      },
      // The rejection's reason (File 01 §7), from the payment's own row.
      rejectionReasons: paymentRepository,
      // The same repository, for the same reason: the three payment-credit sentences
      // (Payment File 02 §18) read their figure from the entries the payment names.
      paymentCredits: walletRepository,
      // R5A item 4: the balance the late-credit sentence names, derived from the ledger now.
      walletBalances: {
        balanceNow: async (scope, customerId, currency) => {
          const balance = await walletRepository.balanceOf(scope, customerId, currency);
          return money(balance.amountMinor, balance.currency);
        },
      },
      // B14: a wallet credit's tracking code (receipt or gateway), from the payment's own row.
      paymentReferences: paymentRepository,
      editGatewayTerminal: (scope, paymentId) => wizardScreens.refreshTerminal(scope, paymentId),
      /*
       * R11 B1: the mini app's notification centre keeps the words of a delivered message.
       * The tenant's own resolver, so an edited template is what is stored, exactly as it is
       * what the messenger sent.
       */
      centreText: { render: (scope, key, values) => templateResolver.render(scope, key, values) },
      contacts: {
        contactFor: async (scope, customerId, tx) => {
          const customer = await customerRepository.findById(scope, customerId, tx);
          if (customer === null) return { kind: 'NONE' };
          /*
           * The status of the row just read, not the one the claim matched.
           *
           * `claimDue` joins `customers` and requires `ACTIVE`, which settles the
           * ordinary case and cannot settle the race: an operator blocking a customer
           * between that claim and this read left a leased row whose customer is now
           * blocked. Checked here because here is the last read before the send.
           */
          if (customer.status !== 'ACTIVE') return { kind: 'BLOCKED' };
          return { kind: 'CONTACT', contact: { chatId: customer.telegramUserId } };
        },
      },
      subjects: new DrizzleNotificationSubjectReader(database.db, purchaseRecovery),
      messenger: customerMessenger,
      uow,
      clock,
      // The same tenant kill switch every other path reads. A stopped tenant is a
      // healthy pass that did nothing, never a throw — see `deliverDue`.
      scopeIsActive: (scope) => uow.run(scope, async (tx) => tenants.scopeIsActive(scope, tx)),
      reminderSnapshots: new DrizzleServiceReminderSnapshotReader(database.db),
      // WP-A9: the wallet alert's and the two pending reminders' send-time values.
      reminderFacts: new DrizzleCustomerReminderFactsReader(database.db),
      // R2 (item 11): the renewal result's facts, and the payment screens closed before it.
      renewals: renewalFacts,
      /*
       * FIX-08: and the order's outcome edited onto its payment message, once nothing else
       * can still be editing it — the messenger's own request timeout plus a margin.
       */
      orderScreens: {
        close: (scope, orderId) => wizardScreens.closeOrder(scope, orderId),
        readiness: (scope, orderId, destination, steps) =>
          wizardScreens.orderReadiness(
            scope,
            orderId,
            destination,
            orderScreenSettleMs(config.NOTIFICATION_SEND_TIMEOUT_MS),
            steps,
          ),
        answer: (scope, orderId, destination, content, steps) =>
          wizardScreens.answerOrder(
            scope,
            orderId,
            destination,
            orderScreenSettleMs(config.NOTIFICATION_SEND_TIMEOUT_MS),
            content,
            steps,
          ),
      },
      // HF-A9: reminders claimed inside the tenant's quiet window wait for its end.
      quietHours: reminderQuietHours,
      // R5A-2 item 5: the owner's emergency switch for automated customer messages.
      automatedPaused: async (scope) =>
        (await settingsResolver.valueOf<boolean>(scope, CUSTOMER_NOTICES_PAUSE_SETTING_KEY)) ===
        true,
      /*
       * Round 4 PR-H: the ceiling on automatic reminders and the burst alarm. The settings
       * are read in the claim's own transaction; the alarm goes through the one recorder.
       */
      reminderRate: {
        windows: new DrizzleReminderRateWindowStore(),
        limits: async (scope, tx) => ({
          perMinute: await settingsResolver.valueOf<number>(
            scope,
            REMINDER_RATE_SETTING_KEYS.maxPerMinute,
            tx,
          ),
          burstPerHour: await settingsResolver.valueOf<number>(
            scope,
            REMINDER_RATE_SETTING_KEYS.burstAlarmPerHour,
            tx,
          ),
        }),
        opsLog,
        raises: reminderRaiseCounter,
        // Codex review of PR #296: a reminder family switched off is not claimed.
        isEnabled: (scope, key, tx) => featureFlagResolver.isEnabled(scope, key, tx),
      },
      // Round N (B2): the mass credit's amount and the grant's service, read from the item.
      massActions: {
        notificationValues: async (scope, kind, itemId) => {
          const facts = await bulkOperationRepository.notificationValues(scope, kind, itemId);
          if (facts === null) return null;
          if (kind === 'WALLET_MASS_CREDITED') {
            return facts.amountMinor === null || facts.currency === null
              ? null
              : { amount: money(facts.amountMinor, facts.currency) };
          }
          if (facts.serviceLabel === null) return null;
          return {
            service: facts.serviceLabel,
            ...(facts.trafficBytes === null ? {} : { traffic: facts.trafficBytes }),
            ...(facts.durationDays === null ? {} : { days: facts.durationDays }),
          };
        },
      },
      logger,
    }),
    {
      scope: tenantFanOut.pass('customer-notifications', {
        // Overlap two different tenants. A single tenant still owns one
        // serial delivery loop, including reminder quotas and retry leases.
        rotateInstallation: true,
        parallelism: 2,
        budgetMs: CUSTOMER_NOTIFICATION_INTERVAL_MS,
      }),
      intervalMs: CUSTOMER_NOTIFICATION_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );

  /*
   * Round N (B1): the broadcast lane. Its own tables and dispatcher — ADR-0030 closes the
   * customer notification lane to operator-authored content — sharing the one Telegram
   * transport (`telegramSend`), the tenant's template renderer and the bot-token source.
   */
  const telegramOutboundAppearance = new TelegramOutboundAppearance(appearanceReader, logger);
  const groupBackupChannel: RoutedBackupDeliveryDeps['channelFor'] = (target, scope) => {
    const botId = target.botInstanceId;
    return new TelegramBackupDelivery({
      apiBaseUrl: config.TELEGRAM_API_BASE_URL,
      token: target.token,
      chatId: target.chatId,
      messageThreadId: target.threadId,
      timeoutMs: config.BACKUP_DELIVERY_TIMEOUT_MS,
      ...(botId === undefined || isSystemContext(scope)
        ? {}
        : {
            captionEmoji: async (text) =>
              decorateLeadingIcons(
                text,
                await telegramOutboundAppearance.decorationFor(
                  scope,
                  asId<'BotInstanceId'>(botId),
                  'BACKUP',
                ),
              ).entities,
          }),
    });
  };
  const broadcastTransport = new TelegramBroadcastTransport(
    templateResolver,
    botInstances,
    config.TELEGRAM_API_BASE_URL,
    config.NOTIFICATION_SEND_TIMEOUT_MS,
    // R4 A6: `{today}` in the tenant's zone and calendar.
    templatePresentation,
    // R5C-2 B2/B3: the SAME switches the customer messenger reads, so a broadcast's buttons and
    // table sit inside its message exactly when every other inline-button screen's do.
    richMessageSupport,
    // A refused rich broadcast is recorded like a refused screen: same code, same dedupe.
    opsLog,
    telegramOutboundAppearance,
  );
  const broadcastFacts = new DrizzleRecipientFactsReader(
    database.db,
    (scope) => settingsResolver.valueOf<SalesCurrencyCode>(scope, 'sales.currency'),
    // R4 A6: `{servicesTotal}` / `{servicesActive}` from the customer list's own predicate.
    serviceRepository,
  );
  /*
   * Spec §9: a customer's stored promotional opt-out is honoured exactly while the
   * `customer_marketing_opt_out` switch is on, decided by the dispatcher's stamp alone: the
   * preview and the launch count and materialise every member (Codex review of #143).
   */
  const marketingOptOutPolicy = {
    honoured: (scope: TenantContext, tx?: unknown) =>
      featureFlagResolver.isEnabled(scope, 'customer_marketing_opt_out', tx),
  };
  const broadcastService = new BroadcastService({
    repository: broadcastRepository,
    audience: audienceService,
    transport: broadcastTransport,
    facts: broadcastFacts,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
    // Broadcast V2: the preview's opted-out estimate only; the stamp still decides.
    marketingOptOut: marketingOptOutPolicy,
    // R4 A6: the composer previews `{today}` in the zone and calendar the sender uses.
    presentation: templatePresentation,
    // Roadmap C2: the broadcast's own history card.
    auditHistory: new DrizzleAuditHistoryReader(database.db),
  });
  const broadcastDispatcher = new BroadcastDispatcher({
    sendsPerSecond: (scope) => capacityResolver.numberOf(scope.tenantId, 'BROADCAST_PER_SECOND'),
    repository: broadcastRepository,
    transport: broadcastTransport,
    facts: broadcastFacts,
    outbox,
    uow,
    clock,
    ids,
    scopeIsActive: (scope, tx) =>
      tx === undefined
        ? uow.run(scope, (bound) => tenants.scopeIsActive(scope, bound))
        : tenants.scopeIsActive(scope, tx),
    logger,
    marketingOptOut: marketingOptOutPolicy,
  });
  const broadcastLoop = new BroadcastLoop(broadcastDispatcher, {
    scope: tenantFanOut.pass('broadcasts', { budgetMs: BROADCAST_INTERVAL_MS }),
    intervalMs: BROADCAST_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  // Round N, C1: campaigns. A composition over the pricing rules' own repositories and the
  // rules pages' own reference checks; it prices, credits, sends and dials nothing itself.
  const campaignRepository = new DrizzleCampaignRepository(database.db);
  const campaignService = new CampaignService({
    campaigns: campaignRepository,
    discounts: discountRepository,
    cashbackRules: cashbackRuleRepository,
    discountAdmin: discountAdminService,
    cashbackAdmin: cashbackRuleAdminService,
    calendar: new IntlCampaignCalendar(templatePresentation),
    audience: audienceService,
    broadcasts: broadcastService,
    massActions: bulkOperationService,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const campaignScheduleLoop = new CampaignScheduleLoop(campaignService, campaignRepository, {
    scope: tenantFanOut.pass('campaign-schedule', { budgetMs: CAMPAIGN_SCHEDULE_INTERVAL_MS }),
    intervalMs: CAMPAIGN_SCHEDULE_INTERVAL_MS,
    now: () => clock.now(),
    ids,
    logger,
  });

  /*
   * Block User from the receipt message (WP10 follow-up §4). The payment READ, the customer
   * READ, the capture table and the customers section's own block — nothing that decides a
   * payment, and no blocking of its own. Its reason is read through the same capture
   * mechanics as the rejection's, below.
   */
  const reasonCaptureDeps = {
    captures: new DrizzleAdminAmountCaptureRepository(database.db),
    payments: paymentRepository,
    receipts: paymentReceiptRepository,
    customers: customerRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  };
  const receiptBlockCaptureService = receiptBlockCaptures(reasonCaptureDeps, customerService);
  /*
   * The customers section's block (WP10G, closing OQ-WP10F-03): the same capture deps and the
   * same block, with a CUSTOMER as the capture's target. No path blocks without a typed reason.
   */
  const customerBlockCaptureService = customerBlockCaptures(reasonCaptureDeps, customerService);
  /*
   * The rejection's mandatory reason (File 01 §7). It rejects only through
   * `PaymentService.rejectManualTransfer` — the conditional PENDING→FAILED edge approve and
   * credit race on — so the three dispositions stay mutually exclusive.
   */
  const receiptRejectCaptureService = receiptRejectCaptures(reasonCaptureDeps, paymentService);

  /*
   * The administrators' receipt push (WP10 follow-up §3, ADR-0031): the send half. Built in
   * every role and STARTED only by the worker, like `customerNotificationLoop`. It shares the
   * customer messenger — one `sendFile`, one 429 classification — and takes the pull item's
   * own keyboard builder, so the two messages cannot offer different buttons.
   */
  const receiptReviewPush = new ReceiptReviewPushService({
    pushes: receiptReviewPushRepository,
    payments: paymentRepository,
    receipts: paymentReceiptRepository,
    customers: customerRepository,
    reviewers: telegramAdmins,
    caption: receiptReviewCaption,
    keyboard: (paymentId, permissions) =>
      receiptReviewButtons(paymentId, permissions, { credit: true, block: true }),
    messenger: customerMessenger,
    opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    uow,
    clock,
    scopeIsActive: (scope) => uow.run(scope, async (tx) => tenants.scopeIsActive(scope, tx)),
    correlationId: () => newCorrelationId(ids.uuid()),
    logger,
    // R2 (item 3): a delivered push is a review message the decision edits in place.
    reviewMessages: {
      record: (scope, input) =>
        telegramMessageState.recordReview(
          scope,
          systemJobActor('receipt-push', newCorrelationId(ids.uuid())),
          { ...input, role: 'REVIEW' },
        ),
    },
  });
  /** The refund-request review cards' send half (WP19), in the receipt push's tick. */
  const serviceRefundPush = new ServiceRefundPushService({
    pushes: serviceRefundPushRepository,
    requests: new DrizzleServiceRefundRequestRepository(database.db),
    reviewers: telegramAdmins,
    card: (scope, requestId) => serviceRefundRequests.cardValues(scope, requestId),
    keyboard: refundRequestReviewButtons,
    messenger: customerMessenger,
    opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    uow,
    clock,
    scopeIsActive: (scope) => uow.run(scope, async (tx) => tenants.scopeIsActive(scope, tx)),
    correlationId: () => newCorrelationId(ids.uuid()),
    logger,
  });
  const receiptReviewPushLoop = new ReceiptReviewPushLoop(receiptReviewPush, {
    refundRequests: serviceRefundPush,
    scope: tenantFanOut.pass('receipt-review-push', { budgetMs: RECEIPT_PUSH_INTERVAL_MS }),
    intervalMs: RECEIPT_PUSH_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  /**
   * Where one customer's service announcement goes, or nothing.
   *
   * ONE definition, shared by the delivery lane that sends automatically and by
   * `ServiceAdminService`, which needs the same answer to decide whether to OFFER a
   * resend. Two copies would let the screen promise a send the sweep's own rule refuses
   * — and the rule that would drift is the `BLOCKED` one, which exists because an
   * operator blocking a customer between the claim and the send is a real race.
   */
  const customerContacts: CustomerContactReader = {
    contactFor: async (scope, customerId, tx) => {
      const customer = await customerRepository.findById(scope, customerId, tx);
      if (customer === null || customer.firstBotInstanceId === null) return { kind: 'NONE' };
      /*
       * The status of the row just read, not the one the claim matched.
       *
       * `claimDeliveryDue` joins `customers` and requires `ACTIVE`, which settles the
       * ordinary case. It cannot settle the race: an operator blocking a customer
       * between that claim and this read left the sweep holding a leased row whose
       * customer is now blocked, and the announcement went out anyway because nothing
       * looked again. Checked here because here is the last read before the send.
       */
      if (customer.status !== 'ACTIVE') return { kind: 'BLOCKED' };
      return {
        kind: 'CONTACT',
        contact: {
          chatId: customer.telegramUserId,
          botInstanceId: customer.firstBotInstanceId,
        },
      };
    },
  };

  /**
   * The operator's READ of a service, with its action verdicts.
   *
   * A local rather than an inline construction, because TWO surfaces hold it now: the
   * Web Admin's HTTP controller and the Telegram management panel. One instance, so the
   * two cannot disagree about which actions a service allows — which is the whole point
   * of the verdicts being computed in one evaluator.
   */
  const serviceAdmin = new ServiceAdminService({
    services: serviceRepository,
    operations: operationRepository,
    guard,
    // Read-only, both: "can this panel do X" and "is there anywhere to send this".
    panels: panelOperability,
    contacts: customerContacts,
    // Program §13: whether an operator could move a service anywhere (a read).
    locationTargets: locationChangeService,
    // Owner rule 2026-10-18: an imported service's original product and price (display).
    origins: new DrizzleServiceOriginReader(database.db),
  });
  // Program §13: an operator's free grant to one service, through `planGrant`.
  const serviceGrantService = new ServiceGrantService({
    provisioning: provisioningService,
    services: serviceRepository,
    operations: operationRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
  });

  const walletTopupFlow = new WalletTopupFlowService({
    captures: customerCaptureService,
    routes: paymentGatewayService,
    payments: paymentService,
    parseAmount: parseCustomerAmount,
    settings: settingsResolver,
    uow,
  });

  const deliveryService = new DeliveryService({
    services: serviceRepository,
    contacts: customerContacts,
    messenger: customerMessenger,
    /*
     * The QR is encoded from the EXACT link the row holds at send time; the encoder is
     * a pure function of that string and nothing else (customer UX completion §B). Phase 2
     * item 4: drawn on the tenant's QR background when one is configured.
     */
    qr: deliveryQrRenderer,
    /*
     * The card's facts: the product name frozen on the ORDER (a historical fact), the
     * plan's duration and allowance from the same snapshot, and the product's
     * service-location label read LIVE — marketing display data, never routing. A
     * service whose order or product cannot be read gets the plain link message.
     */
    card: {
      factsFor: async (scope, service) => {
        const order = await orderRepository.findById(scope, service.orderId);
        if (order === null) return null;
        const product =
          service.productId === null
            ? null
            : await productRepository.findById(scope, service.productId);
        return {
          productName: order.line.title,
          // Pre-support A6: the same precedence the service card uses.
          serviceLocation: displayedServiceLocation(
            service.locationLabel,
            service.locationLabel !== null
              ? null
              : await panelInitialLocationLabel(scope, service.panelId),
            product?.display.serviceLocationLabel ?? null,
          ),
          durationDays: order.line.specification.durationDays,
          trafficBytes: order.line.specification.trafficBytes,
        };
      },
    },
    // The same tenant kill switch every other write path reads.
    scopeActivity: tenants,
    uow,
    clock,
    guard,
    panelPolicy: panelPolicyReader,
    filesOnly: panelFilesOnlyReader,
    wordsOnly: wordsInsteadOfLink,
    qrOptions: panelQrOptionsReader,
    /*
     * R3 item 6: every connection file, right after a delivered link, for any purchase
     * kind. `subscriptionFileService` is built further down (it needs the provisioning
     * service); this closure is only called by the sweep, long after the container is.
     */
    files: {
      afterDelivery: (scope, service, contact) =>
        subscriptionFileService.sendAfterDelivery(
          scope,
          systemJobActor('delivery-files', newCorrelationId(ids.uuid())),
          service,
          contact,
        ),
    },
    // R3 item 9: a pending link after a SUCCEEDED rotation is a changed link, not a new service.
    rotations: {
      hasRotated: (scope, serviceId) =>
        operationRepository.hasSucceeded(scope, serviceId, 'ROTATE_SUBSCRIPTION'),
    },
    // Round N (F4): a customer's link change is answered on the card it was asked from.
    cards: operationCardRepository,
    /*
     * Phase 2 item 5: the panel's tutorial after a first delivery. A closure because the
     * sender is built further down, beside the client-app video service it reads.
     */
    tutorial: {
      afterDelivery: (scope, service, contact) =>
        deliveryTutorialSender.afterDelivery(scope, service, contact),
    },
    /*
     * Pre-support A9: the QR under the link view is claimed by the tap's update key, in the
     * TELEGRAM namespace and suffixed so it can never meet the turn's own key.
     */
    linkQr: {
      claim: (scope, key, tx) =>
        idempotency.remember(
          scope,
          'TELEGRAM',
          `${key}:link_qr`,
          hashRequest({ command: 'service.link_qr' }),
          { claimed: true },
          tx,
        ),
    },
  });

  /**
   * The lane that actually creates services on panels.
   *
   * Built HERE and not beside `ProvisioningService`, because it needs the panel stack:
   * the repository, the credential store, the SafeHttpClient bound to the
   * installation's URL policy, and the SAME tenant probe budget the monitor spends
   * from. That shared bucket is the point — a second one would raise a tenant's total
   * outbound rate, which is the bound's whole purpose.
   *
   * `purchases` is a narrow closure over the order repository rather than the
   * repository itself. The executor needs two numbers from a frozen snapshot; handing
   * it `OrderRepository` would also hand a background worker `transition`, and
   * therefore the ability to settle an order.
   *
   * `workerId` names the process instance in a claim, so an operator reading a stuck
   * `IN_FLIGHT` row can tell which replica holds it.
   */
  /*
   * R11 B2: kept beside the usage reads below (the provisioner's sync and renewal, the live
   * check) and read by the mini app's chart. No panel client in it.
   */
  const usageSnapshotService = new UsageSnapshotService({
    store: new DrizzleUsageSnapshotRepository(database.db),
    features: featureFlagResolver,
    scopeActivity: tenants,
    clock,
  });

  const bulkRickpanelUsage = role === 'provisioner' && config.RICKPANEL_BULK_USAGE_SYNC_ENABLED;
  const provisioner = new ProvisionerService({
    captureTrialCost: (...args) => costCapture.trialDelivered(...args),
    captureTrafficGiftCost: (...args) => costCapture.trafficGift(...args),
    bulkRickpanelUsage,
    isWheelDeliveryOperation: (scope, operationId, tx) =>
      wheelStore.ownsDeliveringOperation(scope, operationId, tx),
    // P0b (2026-12 audit): the automatic deletion's last check before any TERMINATE runs.
    autoDeleteGuard: serviceAutoDeleteService,
    autoDeleteDispatchLock: new PgAutoDeleteDispatchLock(applicationDatabaseUrl),
    operations: operationRepository,
    services: serviceRepository,
    purchases: {
      specificationFor: async (scope, orderId, tx) => {
        const order = await orderRepository.findById(scope, orderId, tx);
        return order === null
          ? null
          : { ...order.line.specification, durationHours: order.line.durationHours ?? null };
      },
    },
    /*
     * The order READ and the confirmed payment READ, both narrowed.
     *
     * The provisioner asks two questions when a paid operation definitively fails —
     * what was bought, and what was paid for it — and answers them by giving the
     * money back through the same collaborator settlement uses. It must not be able
     * to settle an order or confirm a payment: nothing a panel says is evidence that
     * money arrived.
     */
    orders: orderRepository,
    payments: paymentRepository,
    undeliverable: undeliverableOrders,
    panels: panelRepository,
    credentials: panelCredentials,
    adapters: (providerType) => providerServiceAdapter(providerType, providerSessions),
    implementedProviderTypes: SERVICE_PROVIDER_TYPES,
    http: panelHttp,
    urlPolicy,
    probeBudget: probeCore.probeBudget,
    backgroundBudgetReserve: usageSyncBackgroundReserve,
    uow,
    clock,
    ids,
    hash: sha256Hex,
    operationId: (key) => operationIdFor('provider', key),
    audit,
    opsLog,
    // Track 3 §1: a successful usage read closes a missing-account condition.
    conditions: new DrizzleOperationalConditionReader(database.db),
    outbox,
    scopeActivity: tenants,
    usageSnapshots: usageSnapshotService,
    settings: settingsResolver,
    workerId: `${role}:${ids.uuid()}`,
    // Renew halfway through the claim, leaving a full request deadline plus headroom.
    leaseMs: OPERATION_LEASE_SECONDS_MIN * 1000 + 2 * config.PANEL_HTTP_TIMEOUT_MS,
    // WP-A6: the frozen change request a move carries out, for the name it records.
    locationChanges: locationChangeRepository,
  });

  const rickpanelWords = new RickpanelWordsService({
    repository: rickpanelSupportRepository,
    connector: new RickpanelConnector({
      panels: panelRepository,
      credentials: panelCredentials,
      http: panelHttp,
      budget: probeCore.probeBudget,
      backgroundReserve: usageSyncBackgroundReserve,
      uow,
      clock,
    }),
    adapter: new RickpanelSupportAdapter(providerSessions),
    clock,
  });
  const serviceBlocks = new ServiceBlocksService({
    services: provisioningService,
    serviceRecords: serviceRepository,
    panels: panelRepository,
    credentials: panelCredentials,
    settings: panelSettingsResolver,
    adapter: new RickpanelAdapter({}, providerSessions),
    lock: new PgBlockedCategoryLock(
      applicationDatabaseUrl,
      Math.min(RICKPANEL_LOCK_CONNECTION_LIMIT, config.DATABASE_POOL_MAX),
    ),
    budgetReserve: usageSyncBackgroundReserve,
    logger,
    http: panelHttp,
    budget: probeCore.probeBudget,
    guard,
    activity: tenants,
    ambiguousUsername: (serviceId, username) =>
      serviceRepository.ambiguousRickpanelUsername(
        systemContext('Check for an ambiguous RickPanel service username'),
        serviceId,
        username,
      ),
    sessions,
    mayWriteGlobal: async (scope) => {
      if (config.HOSTED_BOTS_CREATE_ENABLED) return false;
      const ids = await tenants.allTenantIds();
      return ids.length === 1 && ids[0] === scope.tenantId;
    },
    audit,
    opsLog,
    idempotency,
    uow,
    clock,
  });
  /*
   * Package E: a panel's ready-made connection files, fetched on a customer's tap and
   * sent straight to them. The same panel client, URL policy and tenant probe budget as
   * every other panel read, and the same messenger as every other customer send.
   */
  const subscriptionFileService = new SubscriptionFileService({
    wordsInsteadOfLink,
    miniAppDelivery: { idempotency, activity: tenants },
    services: provisioningService,
    serviceRecords: serviceRepository,
    panels: panelRepository,
    credentials: panelCredentials,
    adapters: (providerType) => providerServiceAdapter(providerType, providerSessions),
    implementedProviderTypes: SERVICE_PROVIDER_TYPES,
    http: panelHttp,
    urlPolicy,
    probeBudget: probeCore.probeBudget,
    messenger: customerMessenger,
    guard,
    uow,
    clock,
    panelPolicy: panelPolicyReader,
    /*
     * UX Batch 01 item 4: the caption facts the service row does not hold, read the way the
     * service card reads them — the order line's title, the location the customer was
     * shown, the status as the card words it (derived from the facts, item 3). Never the
     * panel's operator-facing name.
     */
    captionFacts: {
      factsFor: async (scope, service) => {
        const [order, product] = await Promise.all([
          orderRepository.findById(scope, service.orderId),
          service.productId === null
            ? Promise.resolve(null)
            : productRepository.findById(scope, service.productId),
        ]);
        return {
          serviceName: order?.line.title ?? null,
          location: service.locationLabel ?? product?.display?.serviceLocationLabel ?? null,
          status: await templateResolver.render(
            scope,
            serviceStateLabelKey({ ...service, now: clock.now() }),
            {},
          ),
          product: product?.title ?? null,
        };
      },
    },
    /*
     * Track 3 §2: the panel's caption settings (PANEL-scoped keys), the default key's RAW
     * body (the tenant's wording or the catalogue's), the tenant's zone, and its first
     * support account — everything a CUSTOM caption is rendered with at send time.
     */
    // The caption grammar and renderer (`@nexa/i18n`), behind the application's port.
    captionText: I18N_CAPTION_TEXT,
    connectionCaptions: {
      policyFor: async (scope, panelId) => {
        const values = await panelSettingsResolver.valuesOf(scope, panelId);
        return {
          mode: values.get('panel.connection_files.caption_mode') as ConnectionFileCaptionMode,
          template: values.get('panel.connection_files.caption_template') as string | null,
          placement: values.get(
            'panel.connection_files.caption_placement',
          ) as ConnectionFileCaptionPlacement,
        };
      },
      defaultTemplate: async (scope) =>
        (await templateResolver.resolve(scope, 'bot.service.connection_files_caption')).body,
      presentationFor: (scope) => templatePresentation.presentationFor(scope),
      supportHandle: async (scope) =>
        (await settingsResolver.valueOf<readonly string[]>(scope, 'support.accounts'))[0] ?? null,
    },
  });

  /*
   * WP-A10: client apps and connection guides. Built after Package E's service because
   * the customer's read asks it — through its own `offered`, the check that draws the
   * files button — whether a service can hand over connection files.
   */
  const clientAppRepository = new DrizzleClientAppRepository(database.db);
  const clientAppService = new ClientAppService({
    repository: clientAppRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    ids,
    clock,
  });
  // Spec §7: the tutorial video set from Telegram («تنظیم ویدیو»), one per app and bot.
  const clientAppVideoRepository = new DrizzleClientAppVideoRepository(database.db);
  const clientAppVideoCaptures = new DrizzleAdminAmountCaptureRepository(database.db);
  const clientAppVideoService = new ClientAppVideoService({
    videos: clientAppVideoRepository,
    apps: clientAppRepository,
    captures: clientAppVideoCaptures,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    ids,
    clock,
  });
  /*
   * Phase 2 item 5: a panel's post-delivery tutorial. Its video is a client app's tutorial
   * video above — the same bot-scoped `file_id`, read through `videoFor` — so there is one
   * video capture flow, not two. The sender is what the delivery sweep calls (a closure
   * there: the sweep is built before this).
   */
  const deliveryTutorialRepository = new DrizzleDeliveryTutorialRepository(database.db);
  const deliveryTutorialService = new DeliveryTutorialService({
    tutorials: deliveryTutorialRepository,
    apps: clientAppRepository,
    panels: panelRepository,
    guard,
    audit,
    opsLog,
    sessions,
    uow,
    idempotency,
    scopeActivity: tenants,
    clock,
  });
  const deliveryTutorialSender = new DeliveryTutorialSender({
    tutorials: deliveryTutorialRepository,
    videos: clientAppVideoService,
    messenger: customerMessenger,
    idempotency,
    scopeActivity: tenants,
    uow,
  });
  const clientAppVideoWebService = new ClientAppVideoWebService({
    videos: clientAppVideoRepository,
    apps: clientAppRepository,
    captures: clientAppVideoCaptures,
    bots: botInstances,
    admins,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    ids,
    clock,
  });
  const productDescriptionCaptureService = new ProductDescriptionCaptureService({
    captures: new DrizzleProductDescriptionCaptureRepository(database.db),
    products: productRepository,
    bots: botInstances,
    admins,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    ids,
    clock,
  });
  const provisionedServiceFacts = new ProvisionedServiceFacts({
    services: provisioningService,
    panels: panelRepository,
    subscriptionFiles: subscriptionFileService,
  });
  const clientAppCatalog = new ClientAppCatalog({
    repository: clientAppRepository,
    facts: provisionedServiceFacts,
  });
  /*
   * TB3 (ADR-0034 §4): the support agent's read-only context, from customer-scoped readers
   * only. Nothing here charges a permission and nothing here writes — the FAQ is read
   * straight from its repository, never through `SupportScreenReader`, which seeds.
   */
  /** TB8: the one home of support knowledge; the context reads only what was approved. */
  const supportKnowledgeRepository = new DrizzleSupportKnowledgeRepository(database.db);
  const supportContextReader = new DrizzleSupportContextReader(database.db);
  /** Phase 4 PR-2: the bot's own formatters for the support context's figures. */
  const supportFactFormatter = new I18nSupportFactFormatter();
  const supportContextSources = {
    incidentMessages,
    clientApps: clientAppRepository,
    serviceFacts: provisionedServiceFacts,
    faqs: supportFaqRepository,
    knowledge: supportKnowledgeRepository,
    settings: settingsResolver,
    /*
     * Phase 4 PR-2: the live catalogue, priced by `PricingService.quoteListPrices` — the
     * checkout's own boundary (personal discount, promotions, reseller tiers) — read-only.
     */
    catalogue: new SupportCatalogueReader({
      catalogue: productService,
      products: productRepository,
      addons: serviceAddonRepository,
      pricing: pricingService,
      settings: settingsResolver,
      format: supportFactFormatter,
    }),
    presentation: templatePresentation,
    format: supportFactFormatter,
  };
  const supportContext = new SupportContextBuilder({
    ...supportContextSources,
    customers: customerRepository,
    services: provisioningService,
    reader: supportContextReader,
    clock,
  });

  /**
   * How a customer learns that the thing they asked for happened.
   *
   * Reads the operation's type and the service's customer with two narrow queries, so
   * the loop never holds a repository that could mutate either.
   */
  const outcomeAnnouncer = new OperationOutcomeAnnouncer({
    reader: {
      subjectFor: async (scope, operationId, tx) => {
        const operation = await operationRepository.findById(scope, operationId, tx);
        if (operation === null) return null;
        // The operation's OWN service, not one the caller supplied: an announcement
        // keyed to a service the operation does not belong to is the mismatch this
        // signature removes rather than documents.
        const service = await serviceRepository.findById(scope, operation.serviceId, tx);
        if (service === null) return null;
        return {
          type: operation.type,
          state: operation.state,
          serviceId: operation.serviceId,
          customerId: service.customerId,
          requestedByCustomerId: operation.requestedByCustomerId,
          nextAttemptAt: operation.nextAttemptAt,
          // R3 item 10: asked from a service card, whose own edit is the answer.
          answeredOnCard: await operationCardRepository.hasCard(scope, operationId, tx),
          // R5C-1 item 4 (`PURCHASED_AS`): the operation's type is what its order BOUGHT, so
          // it is answered with a receipt. A SUSPEND carries the order that created its
          // service, and never matches.
          purchasedAsType:
            operation.orderId !== null &&
            (operation.type === 'ADD_TRAFFIC' || operation.type === 'ADD_TIME') &&
            (await orderRepository.findById(scope, operation.orderId, tx))?.purpose ===
              operation.type,
        };
      },
      /*
       * Delegated straight through, unlike `subjectFor` above.
       *
       * That one composes two narrow reads so the loop never holds a repository;
       * this is a single bounded query over one table and there is nothing to
       * compose. Passing it through keeps the predicate — terminal, unannounced,
       * past the grace — in the repository where the columns are, rather than
       * splitting it across a layer that would then need the schema.
       */
      dueForAnnouncement: async (scope, before, limit, tx) =>
        operationRepository.dueForAnnouncement(scope, before, limit, tx),
    },
    /*
     * The write, in its own dependency because the reader promises it cannot
     * mutate. `OperationOutcomeReader`'s docblock is that promise, and the
     * arrangement here is what keeps it true rather than aspirational.
     */
    announcements: {
      markAnnounced: async (scope, operationId, now, tx) =>
        operationRepository.markAnnounced(scope, operationId, now, tx),
    },
    notifier: customerNotifier,
    uow,
    clock,
    // Round 4 PR-D (L12-L14): a renewal or an addition is told to the operations log group.
    opsLog: new OperationLog({
      lane: opsLogLane,
      facts: opsLogFacts,
      words: i18nOpsLogWords,
      clock,
    }),
    opsLogFailed: (error, operationId) =>
      logger.warn(
        { err: error instanceof Error ? error.message : String(error), operationId },
        'Could not write the operations log message for an operation',
      ),
  });

  /*
   * R3 item 10: the card a disable or enable was asked from, edited to the result in the
   * provisioner's own tick. The card is drawn by the bot runtime itself — the same
   * `serviceDetail` the customer's tap draws — which the container builds last, so the
   * renderer is bound once the container exists (`serviceCardRenderer.current`, below).
   */
  const serviceCardRenderer: { current: ServiceCardRenderer | null } = { current: null };
  const operationCardEditor = new OperationCardEditor({
    cards: operationCardRepository,
    renderer: {
      cardFor: async (scope, customerId, serviceId, notice) =>
        serviceCardRenderer.current === null
          ? null
          : serviceCardRenderer.current.cardFor(scope, customerId, serviceId, notice),
    },
    messenger: customerMessenger,
    scopeActivity: tenants,
    uow,
    clock,
  });

  const panelExchangeAllowanceMs =
    config.PANEL_HTTP_TIMEOUT_MS * (1 + PANEL_HTTP_RETRIES) * MAX_REQUESTS_PER_PROBE;
  const wheelFulfillment = new LuckyWheelFulfillment({
    clock,
    ids,
    settings: settingsResolver,
    outbox,
    audit,
    uow,
    wallet: walletRepository,
    products: productRepository,
    orders: orderRepository,
    usernames: usernameLane,
    services: serviceRepository,
    operations: operationRepository,
    panels: panelOperability,
    provisioning: provisioningService,
  });
  const wheelConditions = new DrizzleOperationalConditionReader(database.db);
  const luckyWheelEconomics = new LuckyWheelEconomicsService({
    store: wheelStore,
    guard,
    settings: settingsResolver,
    clock,
  });
  const luckyWheelCopy = (scope: TenantContext): WheelCopy => ({
    render: (key, values) => templateResolver.render(scope, key, values ?? {}),
    money: formatMoney,
    bytes: formatBytes,
    days: formatDurationDays,
  });
  const luckyWheelTest = new LuckyWheelTestService({
    store: wheelStore,
    idempotency,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    ids,
    scopeActivity: tenants,
    drawTicket: randomInt,
  });
  const luckyWheel = new LuckyWheelService({
    store: wheelStore,
    uow,
    guard,
    admins: telegramAdmins,
    audit,
    opsLog: opsLogWriter,
    conditions: wheelConditions,
    outbox,
    clock,
    ids,
    scopeActivity: tenants,
    fulfillment: wheelFulfillment,
    economics: luckyWheelEconomics,
    drawTicket: randomInt,
    logger,
  });
  const luckyWheelAttention = new LuckyWheelAttentionService({
    store: wheelStore,
    wheel: luckyWheel,
    economics: luckyWheelEconomics,
    fulfillment: wheelFulfillment,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    conditions: wheelConditions,
    sessions,
    clock,
    outbox,
    idempotency,
    scopeActivity: tenants,
  });
  const luckyWheelAdmin = new LuckyWheelAdminService({
    store: wheelStore,
    uow,
    guard,
    audit,
    opsLog: opsLogWriter,
    sessions,
    clock,
    outbox,
    idempotency,
    settings: settingsResolver,
    scopeActivity: tenants,
    fulfillment: wheelFulfillment,
  });
  const provisionerLoop = new ProvisionerLoop(provisioner, deliveryService, outcomeAnnouncer, {
    cards: operationCardEditor,
    cashback: cashbackService,
    referrals: referralCommissionService,
    serviceRefunds: serviceRefundRequests,
    wheel: luckyWheel,
    /*
     * Every ACTIVE tenant, the installation's own first (Phase 6A PR-6), resolved per tick
     * rather than captured, so a process that started before provisioning was resolved
     * does not hold a stale context for its lifetime.
     *
     * No tenant yet: a fresh installation boots before `pnpm provision` runs, and the loop
     * must not invent a tenant id to keep itself busy. `noTenant: 'throw'` makes that pass
     * throw, which the tick catches and records no progress for — so readiness stays false
     * until the installation has a tenant, which is the truth (as before PR-6).
     */
    /*
     * EVERY tenant, stopped ones too — as the installation's tenant was always passed here
     * whether stopped or not. The provisioner's `OperationOutcomeAnnouncer` is the stated
     * exception to "a stopped scope accepts no work" (`docs/conventions.md`): it tells a
     * customer what became of work already done. Every other lane of the pass refuses a
     * stopped scope inside its own transaction, as before.
     */
    scope: tenantFanOut.pass('provisioner', {
      // A slow panel on the installation tenant must not occupy the only tenant slot.
      parallelism: PROVISIONER_TENANT_PARALLELISM,
      budgetMs: config.PROVISIONER_TICK_MS,
      noTenant: 'throw',
      tenants: 'all',
    }),
    tickMs: config.PROVISIONER_TICK_MS,
    /*
     * Stall REPORTING only (Codex P2 on #258): one step of a tick may be a provider
     * exchange, and that is bounded by the panel HTTP timeout per request. The same
     * product the per-panel probe claim is floored on — timeout x attempts x the most
     * requests a registered provider makes in one exchange — so a call still inside its
     * own deadline is never reported as a stalled provisioner.
     */
    inFlightAllowanceMs: panelExchangeAllowanceMs,
    now: () => clock.now().getTime(),
    logger,
  });

  const notificationRepository = new DrizzleNotificationRepository(database.db, ids, (tenantId) =>
    turnWeightOf(tenantId),
  );

  /*
   * TB1 (ADR-0033): Telegram Business connections and the send-on-behalf transport. The
   * notifying recorder, so a connection that stops being able to send reaches an operator.
   */
  const businessConnectionRepository = new DrizzleBusinessConnectionRepository(database.db);
  const businessTelegram = new TelegramBusinessGateway(
    { apiBaseUrl: config.TELEGRAM_API_BASE_URL, timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS },
    telegramOutboundAppearance,
  );
  const businessConnections = new BusinessConnectionService({
    repository: businessConnectionRepository,
    telegram: businessTelegram,
    tokens: botInstances,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const businessTransport = new BusinessTransport({
    repository: businessConnectionRepository,
    connections: businessConnections,
    telegram: businessTelegram,
    tokens: botInstances,
    opsLog,
    clock,
  });

  /*
   * TB4 (ADR-0034): the support AI's provider foundation. Three adapters behind one port,
   * the tenant's configuration and keys, and the fallback chain with its breaker. Nothing
   * here sends a customer anything; TB5 and TB7 are the callers.
   */
  const supportAiAdapters = new Map<SupportAiProvider, SupportAiAdapter>([
    ['OPENAI', new OpenAiAdapter()],
    ['ANTHROPIC', new AnthropicAdapter()],
    ['ZAI', new ZaiAdapter()],
    ['GOOGLE', new GeminiAdapter()],
  ]);
  const supportAiCredentials = new DrizzleSupportAiCredentialStore(
    database.db,
    credentialCipher,
    () => ids.uuid(),
  );
  const supportAiConfigs = new DrizzleSupportAiConfigRepository(database.db);
  /** What the automatic paths read: a store that paused its automation is not in AUTO mode. */
  const liveSupportConfigs = pausableSupportConfigs(supportAiConfigs, settingsResolver);
  const supportAiRuns = new DrizzleSupportAiRunRecorder(database.db);
  const supportAiConditions = new DrizzleOperationalConditionReader(database.db);
  const supportAiSlots = new DrizzleSupportAiSlotRepository(database.db);
  const supportAiCapacity = new SupportAiAttemptCapacity(
    supportAiSlots,
    ids,
    providerSessionKey,
    config.ASSISTANT_CONCURRENCY,
  );
  const supportAiBudgetRepository = new DrizzleSupportAiBudgetRepository(database.db);
  const supportAiRuntimeBudget = new SupportAiRuntimeBudget({
    installation: () => installationTenantId,
    generationPolicy: 'ALL',
    policy: supportAiBudgetRepository,
    tenants,
    settings: settingsResolver,
    prices: supportAiRuns,
    attempts: new SupportAiBudgetAttemptService(supportAiBudgetRepository, clock),
    clock,
    ids,
  });
  const supportAiPricing = new SupportAiPricingService({
    owner: hostingOwner,
    credentials: supportAiCredentials,
    rates: new DrizzleSupportAiPriceRepository(database.db),
    uow,
    guard,
    audit,
    opsLog,
    sessions,
    clock,
    idempotency,
    scopeActivity: tenants,
    ids,
  });
  const supportAiConfig = new SupportAiConfigService({
    generationBudget: supportAiRuntimeBudget,
    reviewedImageEgressEnabled: config.SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED,
    reviewedImageReady: async (scope) => {
      if (isSystemContext(scope)) return false;
      const policy = await supportImageReview.policy(scope);
      return (
        policy !== null && (await supportAiRuntimeBudget.reviewedImageReady(scope, policy.step))
      );
    },
    budget: supportAiRuntimeBudget,
    capacity: supportAiCapacity,
    configs: supportAiConfigs,
    credentials: supportAiCredentials,
    runs: supportAiRuns,
    adapters: supportAiAdapters,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    conditions: supportAiConditions,
    clock,
    ids,
  });
  const supportHandoffQuality = new SupportHandoffQualityService({
    business: new DrizzleBusinessHandoffQualityRepository(database.db),
    ticket: new DrizzleTicketHandoffQualityRepository(database.db),
    settings: settingsResolver,
    idempotency,
    scopeActivity: tenants,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    clock,
  });
  // TB10: support analytics, over the reports' own window resolver (tenant timezone/calendar).
  const supportAnalytics = new SupportAnalyticsService({
    guard,
    reader: new DrizzleSupportAnalyticsReader(database.db),
    budget: {
      clock,
      tenantTotals: (scope, now) => supportAiBudgetRepository.tenantTotals(scope, now),
    },
    windows: {
      resolve: async (scope, query) => {
        const resolved = paymentOpsPeriods.resolve(
          query,
          clock.now(),
          await templatePresentation.presentationFor(scope),
        );
        return { start: resolved.current.start, end: resolved.current.end };
      },
    },
  });
  const supportImageReviewStore = new DrizzleSupportImageReviewRepository(database.db);
  const supportTicketImageNotes = new DrizzleSupportTicketImageNotes(supportImageReviewStore);
  const supportAiChain = new SupportAiChain({
    reviewedMedia: {
      available: () => config.SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED,
      policy: (scope, tx) =>
        isSystemContext(scope) ? Promise.resolve(null) : supportImageReview.policy(scope, tx),
      authority: new ReviewedSupportMediaAuthority(supportImageReviewStore, clock),
    },
    screenshotTransferConsented: (scope, tx) =>
      settingsResolver.valueOf<boolean>(
        scope,
        SUPPORT_AI_SCREENSHOT_TRANSFER_CONSENT_KEY,
        tx,
        tx !== undefined,
      ),
    budget: supportAiRuntimeBudget,
    capacity: supportAiCapacity,
    scopeActivity: tenants,
    adapters: supportAiAdapters,
    credentials: supportAiCredentials,
    configs: supportAiConfigs,
    runs: supportAiRuns,
    conditions: supportAiConditions,
    opsLog,
    clock,
    ids,
    formatMoney: (value) => supportFactFormatter.money(value),
  });

  /*
   * TB2 (ADR-0033 §4–§8): conversations, the human takeover, and the outbound lane. The lane
   * is BUILT in every role and STARTED only by the worker, like the customer notification lane.
   */
  const businessConversationRepository = new DrizzleBusinessConversationRepository(database.db);
  const businessOutboundRepository = new DrizzleBusinessOutboundRepository(database.db);
  const businessMessageRepository = new DrizzleBusinessMessageRepository(database.db);
  const supportAiJobs = new DrizzleSupportAiJobRepository(database.db);
  /*
   * TB7: AUTO_REPLY_SAFE. The enqueuer runs inside the webhook's transaction (it only writes a
   * job row); the escalation runs inside every handoff's transaction (record, ticket, signal).
   */
  const supportAutoEnqueuer = new SupportAutoEnqueuer({
    configs: liveSupportConfigs,
    jobs: supportAiJobs,
    ids,
    dispatch: {
      messages: businessMessageRepository,
      settings: new SettingsSupportAiToolSettings(settingsResolver),
    },
  });
  const businessEscalation = new BusinessEscalationService({
    escalations: businessEscalationRepository,
    conversations: businessConversationRepository,
    tickets: ticketService,
    // Roadmap A5: every handoff's safe operator context, from the support AI's records.
    context: new SupportHandoffContext({ jobs: supportAiJobs }),
    opsLog,
    ids,
  });
  /*
   * TB8: controlled learning. A handback enqueues (inside its transaction); the `assistant`
   * role extracts; only a reviewer's approval publishes.
   */
  const supportLearning = new SupportLearningService({
    repository: supportKnowledgeRepository,
    configs: supportAiConfigs,
    chain: supportAiChain,
    privacy: supportContext,
    conversations: businessConversationRepository,
    messages: businessMessageRepository,
    outbound: businessOutboundRepository,
    // Review of PR #367: a handback learns only from the current episode (since its handoff).
    escalations: businessEscalationRepository,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const supportKnowledge = new SupportKnowledgeService({
    effectiveness: new DrizzleSupportKnowledgeEffectivenessReader(database.db),
    repository: supportKnowledgeRepository,
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /*
   * TB9: the build reads ONLY the allowlisted sources, customer-facing fields only, and
   * proposes; a reviewer applies.
   */
  const supportKnowledgeBuild = new SupportKnowledgeBuildService({
    repository: supportKnowledgeRepository,
    sources: new NexaKnowledgeSources({
      catalogue: productService,
      locations: serviceLocationRepository,
      clientApps: clientAppRepository,
      templates: templateResolver,
      faqs: supportFaqRepository,
      terms: termsRepository,
      settings: settingsResolver,
      gateways: paymentGatewayRepository,
    }),
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
  });
  /*
   * Phase 4 PR-2: the automatic refresh, in the worker (`support.knowledge.auto_refresh`, off
   * by default): two minutes after the owner's content stops changing, and nightly.
   */
  const supportKnowledgeRefreshLoop = new SupportKnowledgeRefreshLoop(supportKnowledgeBuild, {
    scope: tenantFanOut.pass('support-knowledge-refresh', {
      budgetMs: SUPPORT_KNOWLEDGE_REFRESH_INTERVAL_MS,
    }),
    intervalMs: SUPPORT_KNOWLEDGE_REFRESH_INTERVAL_MS,
    now: () => clock.now(),
    correlationId: () => ids.uuid(),
    logger,
  });
  const businessConversations = new BusinessConversationService({
    conversations: businessConversationRepository,
    messages: businessMessageRepository,
    outbound: businessOutboundRepository,
    customers: new DrizzleBusinessCustomerLookup(database.db),
    connections: businessConnections,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    autoTrigger: supportAutoEnqueuer,
    customerText: async (scope, customerId, text, tx) => {
      if (!isSystemContext(scope))
        await incidentCare.recordOptOut(scope, customerId, text, clock.now(), tx);
    },
    onCustomerChange: async (scope, conversationId, now, tx) => {
      await supportAiJobs.discardOpen(scope, conversationId, now, tx, true);
      await businessOutboundRepository.supersedePendingAssist(scope, conversationId, now, tx);
    },
    escalation: businessEscalation,
    escalations: businessEscalationRepository,
    learning: supportLearning,
    // Phase 4 PR-1: a SOFT hold returns to the AI after `support.ai.resume_after_minutes`.
    autoResume: new SupportAutoResumePolicy({
      db: database.db,
      configs: supportAiConfigs,
      settings: settingsResolver,
    }),
  });
  // A8: the knowledge query also reads the conversation's earlier decisions.
  const supportContextSource = new TbSupportContextSource(supportContext, supportAiJobs);
  const supportAiTickets = new DrizzleSupportAiTicketRepository(database.db);
  const supportImages = new TelegramSupportImageSource({
    conversations: businessConversationRepository,
    messages: businessMessageRepository,
    tickets: supportAiTickets,
    bots: botInstances,
    apiBaseUrl: config.TELEGRAM_API_BASE_URL,
    fileBaseUrl: config.TELEGRAM_API_BASE_URL,
  });
  const supportImageReview = new SupportImageReviewService({
    enabled: () => config.SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED,
    configs: supportAiConfigs,
    settings: settingsResolver,
    store: supportImageReviewStore,
    images: supportImages,
    scopeActivity: tenants,
    ownerRoles: (scope, adminId, tx) => admins.roleKeysFor(scope, adminId, tx),
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    clock,
    ids,
  });
  const troubleshooting = new DrizzleSupportTroubleshootingRepository(supportAiTickets);
  const supportTroubleshootingView = new SupportTroubleshootingOperatorViewService({
    reader: troubleshooting,
    settings: settingsResolver,
    guard,
    uow,
    clock,
  });
  const troubleshootingObserver = new SupportTroubleshootingObserver({
    repository: troubleshooting,
    settings: settingsResolver,
    uow,
    activity: tenants,
    clock,
    ids,
    logger,
  });
  const supportAutoReply = new SupportAutoReplyService({
    // Built below, with the rest of RickPanel.
    emergency: {
      forComplaint: (scope, input) => emergencyRecharge.forComplaint(scope, input),
      told: (scope, input) => emergencyRecharge.told(scope, input),
    },
    care: incidentCare,
    troubleshooting: troubleshootingObserver,
    reviewedImages: supportImageReview,
    imageNotes: new DrizzleSupportAiImageNoteRepository(),
    jobs: supportAiJobs,
    configs: liveSupportConfigs,
    chain: supportAiChain,
    ids,
    context: supportContextSource,
    conversations: businessConversationRepository,
    messages: businessMessageRepository,
    outbound: businessOutboundRepository,
    facts: supportContextReader,
    control: businessConversations,
    uow,
    scopeActivity: tenants,
    clock,
    // Phase 4 PR-1: the logger (was not passed), the operations log, and the start-link message.
    logger,
    opsLog,
    templates: templateResolver,
    bots: {
      usernameOf: (scope, botInstanceId, tx) =>
        botInstances.activeUsername(scope, botInstanceId as BotInstanceId, tx),
    },
    // Phase 4 PR-3: the read-only tools, deep links and check-before-handoff (off by default).
    tools: {
      reader: new DrizzleSupportAiToolReader({
        db: database.db,
        filesOnly: panelFilesOnlyReader,
        trials: trialService,
        products: productRepository,
        settings: settingsResolver,
      }),
      settings: new SettingsSupportAiToolSettings(settingsResolver),
      jobs: supportAiJobs,
    },
  });
  /*
   * Phase 4 PR-4: the support AI inside tickets. Its own storage (`support_ai_ticket_*`), trigger
   * and producer; the pipeline's pieces — the chain, the context, the guards' facts, the tool
   * reader and the settings — are the Business auto-reply's own instances.
   */
  const ticketAiResume = new SupportAutoResumePolicy({
    db: database.db,
    configs: supportAiConfigs,
    settings: settingsResolver,
  });
  const rickpanelSupportAdapter = new RickpanelSupportAdapter(providerSessions);
  const rickpanelConnector = new RickpanelConnector({
    panels: panelRepository,
    credentials: panelCredentials,
    http: panelHttp,
    budget: probeCore.probeBudget,
    backgroundReserve: usageSyncBackgroundReserve,
    uow,
    clock,
  });
  const ticketAiControl = new TicketAiControl(supportAiTickets);
  const rickpanelSync = new RickpanelSyncService({
    repository: rickpanelSupportRepository,
    connector: rickpanelConnector,
    adapter: rickpanelSupportAdapter,
    tickets: ticketService,
    categories: {
      firstActive: async (scope) => {
        const active = () => ticketCategoryRepository.list(scope, { activeOnly: true });
        const [first] = await active();
        if (first !== undefined) return first.id;
        // As a Business escalation does: a store whose customers never opened the menu.
        await uow.run(scope, (tx) => ticketCategoryService.seedIn(scope, tx));
        return (await active())[0]?.id ?? null;
      },
    },
    customers: customerRepository,
    humanTookOver: (scope, ticketId, now, tx) => ticketAiControl.takeOver(scope, ticketId, now, tx),
    uow,
    scopeActivity: tenants,
    clock,
    ids,
    logger,
  });
  const rickpanelShared = {
    repository: rickpanelSupportRepository,
    connector: rickpanelConnector,
    adapter: rickpanelSupportAdapter,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  };
  const rickpanelDesk = new RickpanelDeskService({
    ...rickpanelShared,
    idempotency,
    sync: rickpanelSync,
    tickets: () => ticketService,
    control: ticketAiControl,
  });
  rickpanelDeskRef.current = rickpanelDesk;
  const emergencyRecharge = new EmergencyRechargeService({
    ...rickpanelShared,
    render: async (scope, key) => templateResolver.render(scope, key, {}),
  });
  const rickpanelDrafts = new RickpanelDraftService({
    ...rickpanelShared,
    configs: supportAiConfigs,
    context: supportContextSource,
    chain: () => supportAiChain,
    preparer: new SupportToolPreparer({ templates: templateResolver, clock }),
    logger,
  });
  const supportTicketAi = new SupportTicketAiService({
    automaticStillAllowed: (scope, ticketId, tx) =>
      isSystemContext(scope)
        ? Promise.resolve(true)
        : rickpanelDesk.automaticStillAllowed(scope, ticketId, tx),
    emergency: emergencyRecharge,
    care: incidentCare,
    troubleshooting: troubleshootingObserver,
    reviewedImages: supportImageReview,
    imageNotes: supportTicketImageNotes,
    tickets: supportAiTickets,
    configs: liveSupportConfigs,
    chain: supportAiChain,
    context: supportContextSource,
    facts: supportContextReader,
    ticketService,
    settings: settingsResolver,
    resume: ticketAiResume,
    audit,
    opsLog,
    templates: templateResolver,
    bots: {
      usernameOf: async (scope, botInstanceId) =>
        (await botInstances.findById(botInstanceId as BotInstanceId))?.username ?? null,
    },
    tools: {
      reader: new DrizzleSupportAiToolReader({
        db: database.db,
        filesOnly: panelFilesOnlyReader,
        trials: trialService,
        products: productRepository,
        settings: settingsResolver,
      }),
      settings: new SettingsSupportAiToolSettings(settingsResolver),
    },
    uow,
    scopeActivity: tenants,
    clock,
  });
  ticketAiRef.current = new SupportTicketAiTrigger({
    settings: settingsResolver,
    configs: liveSupportConfigs,
    tickets: supportAiTickets,
    resume: ticketAiResume,
    ids,
    clock,
    followupStillCurrent: (scope, recipientId, tx) =>
      incidentFollowups.dispatchStillCurrent(scope, recipientId, tx),
    intakeStillOpen: (scope, ticketMessageId, tx) =>
      incidentCareRepository.intakeStillOpen(scope, { ticketMessageId }, tx),
    queuedIncidentsStillCurrent: (scope, stored, customerId, tx) =>
      supportContext.queuedIncidentsStillCurrent(scope, stored, customerId, tx),
    queuedKnowledgeStillCurrent: (scope, versions, tx) =>
      supportContext.queuedKnowledgeStillCurrent(scope, versions, tx),
    troubleshootingStillCurrent: (scope, ticketId, replyId, proof, tx) =>
      supportTicketAi.troubleshootingStillCurrent(scope, ticketId, proof, tx, {
        postedReplyId: replyId,
      }),
    subscriptionStillCurrent: (scope, customerId, proof, tx) =>
      supportTicketAi.subscriptionStillCurrent(scope, customerId, proof, tx),
    paymentStatusStillCurrent: (scope, customerId, body, proof, choice, tx) =>
      supportTicketAi.paymentStatusStillCurrent(scope, customerId, body, proof, choice, tx),
    recordPaymentReviewAtDispatch: (scope, ticketId, jobId, evidence, tx) =>
      supportTicketAi.recordPaymentReviewAtDispatch(scope, ticketId, jobId, evidence, tx),
    paymentHandoffFacts: (scope, ticket, triggerMessageId, tx) =>
      supportTicketAi.paymentHandoffFacts(scope, ticket, triggerMessageId, tx),
  });
  // Phase 4 PR-3: the support AI's own buttons under a Business message (bound to their row).
  const supportAiCallbacks = new SupportAiCallbackService({
    outbound: businessOutboundRepository,
    conversations: businessConversationRepository,
    connections: businessConnectionRepository,
    jobs: supportAiJobs,
    control: businessConversations,
    acknowledge: (scope, input) =>
      customerMessenger.acknowledge(scope as TenantContext, {
        callbackQueryId: input.callbackQueryId,
        botInstanceId: input.botInstanceId as BotInstanceId,
        toast: { templateKey: input.toastKey, values: {} },
      }),
    uow,
    scopeActivity: tenants,
    clock,
  });
  // Phase 4 PR-5: the support pages' read-only insights, and the test console (no outbound port).
  const supportInsights = new SupportInsightsService({
    guard,
    reader: new DrizzleSupportInsightsReader(database.db),
    config: supportAiConfig,
    configs: supportAiConfigs,
    connections: businessConnections,
    settings: settingsResolver,
    conditions: supportAiConditions,
    clock,
  });
  const supportTestConsole = new SupportTestConsoleService({
    configs: supportAiConfigs,
    chain: supportAiChain,
    context: supportContextSource,
    knowledge: supportKnowledge,
    guard,
    uow,
    audit,
    opsLog,
    idempotency,
    scopeActivity: tenants,
    clock,
  });
  const supportAssist = new SupportAssistService({
    draftSourcesCurrent: async (scope, draft, customerId, tx) =>
      !isSystemContext(scope) &&
      (await supportContext.queuedIncidentsStillCurrent(
        scope,
        draft.incidentSnapshot,
        customerId,
        tx,
      )) &&
      (await supportContext.queuedKnowledgeStillCurrent(scope, draft.knowledgeVersions, tx)),
    jobs: supportAiJobs,
    runs: supportAiRuns,
    configs: supportAiConfigs,
    chain: supportAiChain,
    purgeTroubleshooting: (scope, cutoff, tx) =>
      isSystemContext(scope) ? Promise.resolve(0) : troubleshooting.purgeExpired(scope, cutoff, tx),
    purgePaymentChoices: async (scope, now, tx) => {
      await supportAiJobs.purgeExpiredPaymentEvidence(scope, now, tx);
      await supportAiTickets.purgeExpiredPaymentEvidence(scope, now, tx);
    },
    purgeImageReviews: async (scope, now, tx) => {
      if (isSystemContext(scope)) return;
      await supportImageReviewStore.purge(scope, now, tx);
      await supportTicketImageNotes.purge(scope, now, tx);
    },
    context: supportContextSource,
    /*
     * TB6: a customer's photo, by the token of the bot the conversation belongs to, through
     * the one Telegram file download (bounded while streaming, no redirects, outside any
     * transaction). Same configured origin for files as the receipt reader.
     */
    images: supportImages,
    conversations: businessConversationRepository,
    messages: businessMessageRepository,
    outbound: businessOutboundRepository,
    sender: businessConversations,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const assistantLoop = new AssistantLoop(supportAssist, {
    settleExpiredBudget: () => supportAiBudgetRepository.settleNextExpired(),
    noteDispatch: (scope) => supportAiSlots.noteDispatch(scope),
    runDispatch: (scope, invoke, stop) => supportAiCapacity.runDispatch(scope, invoke, stop),
    drainTimeoutMs: Math.min(5_000, Math.floor(config.SHUTDOWN_TIMEOUT_MS / 2)),
    auto: supportAutoReply,
    tickets: supportTicketAi,
    handoffRate: new SupportHandoffRateAlert({
      jobs: supportAiJobs,
      settings: settingsResolver,
      opsLog,
      clock,
      reasonLabel: (reason) => SUPPORT_HANDOFF_REASON_LABELS_FA[reason] ?? reason,
    }),
    learning: supportLearning,
    // D5: the assistant closes the worker's "stalled" condition itself.
    liveness: new SupportAssistantLiveness({
      conditions: supportAiConditions,
      opsLog,
      uow,
      scopeActivity: tenants,
    }),
    autoCloseTickets: (scope) => ticketService.autoCloseWaiting(scope),
    scope: tenantFanOut.pass('assistant', {
      budgetMs: ASSISTANT_INTERVAL_MS,
      rotateInstallation: true,
      prioritizeDue: (ids) => supportAiSlots.dueTenants(ids),
    }),
    concurrency: config.ASSISTANT_CONCURRENCY,
    perChannelBatch: 1,
    intervalMs: ASSISTANT_INTERVAL_MS,
    now: () => clock.now(),
    logger,
  });
  const incidentFollowups = new IncidentFollowupService({
    repository: incidentCareRepository,
    ops: supportOpsRepository,
    incidents: incidentRepository,
    settings: settingsResolver,
    defaultText: () => translator.translate('bot.support.ai_incident_followup'),
    stopLine: () => translator.translate('bot.support.ai_incident_optout'),
    channels: {
      send: async (scope, input, tx) => {
        if (input.channel === 'TICKET') {
          const posted = await ticketService.postAiReply(
            scope,
            {
              ticketId: input.threadId,
              customerId: input.customerId,
              body: input.text,
              jobId: input.recipientId,
              now: input.now,
              purpose: 'INCIDENT_FOLLOWUP',
            },
            tx,
          );
          return posted.outcome === 'POSTED' ? { ticketMessageId: posted.message.id } : null;
        }
        const conversation = await businessConversationRepository.lockById(
          scope,
          input.threadId,
          tx,
        );
        if (conversation?.customerId !== input.customerId) return null;
        const sent = await businessConversations.enqueueAutoSend(
          scope,
          {
            conversationId: input.threadId,
            controlEpoch: conversation.controlEpoch,
            text: input.text,
            idempotencyKey: FOLLOWUP_KEY_PREFIX + input.recipientId,
            now: input.now,
          },
          tx,
        );
        return 'refused' in sent ? null : { outboundId: sent.row.id };
      },
      automation: async (scope, tx) => {
        const { config: ai } = await liveSupportConfigs.get(scope, tx);
        const ticketsOn = await settingsResolver.valueOf<boolean>(
          scope,
          'support.ai.tickets_enabled',
          tx,
        );
        const automatic = ai.mode === 'AUTO_REPLY_SAFE';
        return { BUSINESS: automatic, TICKET: automatic && ticketsOn };
      },
    },
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const adminInterpretations: AdminInterpretationService = new AdminInterpretationService({
    repository: supportOpsRepository,
    settings: settingsResolver,
    configs: supportAiConfigs,
    runs: supportAiRuns,
    chain: () => supportAiChain,
    assistant: () => operationsAssistant,
    stores: incidentRepository,
    delivery: new TelegramInterpretationDelivery(customerMessenger),
    opsLog,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
    logger,
  });
  const operationsAssistant = new OperationsAssistant({
    repository: supportOpsRepository,
    incidentRepository,
    incidents: incidentService,
    reminders: incidentReminders,
    followups: incidentFollowups,
    knowledge: supportKnowledge,
    incidentMessages,
    settings: settingsResolver,
    settingsService,
    interpreter: adminInterpretations,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const adminInterpretationLoop = new SupportOpsLoop(
    'support-admin-interpretation',
    async (scope) => {
      await adminInterpretations.pass(scope);
      await rickpanelDrafts.pass(scope);
    },
    {
      scope: tenantFanOut.pass('support-admin-interpretation', {
        budgetMs: ASSISTANT_INTERVAL_MS,
        rotateInstallation: true,
      }),
      intervalMs: ASSISTANT_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );
  const supportOpsInsights = new SupportOpsInsightsService({
    repository: new DrizzleSupportOpsInsightsRepository(database.db),
    ops: supportOpsRepository,
    guard,
    clock,
  });
  const replySimulator = new ReplySimulator({
    context: supportContextSources,
    rules: async (scope, now) => (await supportContextReader.activeRules?.(scope, now)) ?? [],
    configs: supportAiConfigs,
    settings: settingsResolver,
    templates: templateResolver,
    clock,
    ids,
  });
  const rickpanelSupportLoop = new SupportOpsLoop(
    'rickpanel-support',
    async (scope) => {
      await rickpanelDesk.deliverDue(scope);
      await rickpanelSync.pass(scope);
    },
    {
      scope: tenantFanOut.pass('rickpanel-support', { budgetMs: RICKPANEL_SUPPORT_INTERVAL_MS }),
      intervalMs: RICKPANEL_SUPPORT_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );
  const supportAssistantWatchLoop = new SupportAssistantWatchLoop(
    new SupportAssistantWatch({
      jobs: supportAiJobs,
      opsLog,
      uow,
      scopeActivity: tenants,
      clock,
    }),
    {
      scope: tenantFanOut.pass('support-assistant-watch', {
        budgetMs: SUPPORT_ASSISTANT_WATCH_INTERVAL_MS,
      }),
      intervalMs: SUPPORT_ASSISTANT_WATCH_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );
  const businessOutboundLoop = new BusinessOutboundLoop(
    new BusinessOutboundService({
      outbound: businessOutboundRepository,
      conversations: businessConversationRepository,
      messages: businessMessageRepository,
      control: businessConversations,
      transport: businessTransport,
      autoMode: supportAutoEnqueuer,
      autoKnowledgeStillCurrent: async (scope, row, tx, customerId) => {
        if (row.origin === 'ASSIST') {
          if (
            isSystemContext(scope) ||
            !row.createdByAdminId ||
            (await supportAiConfigs.get(scope, tx)).config.mode === 'OFF'
          )
            return false;
          const actor = {
            type: 'WEB_ADMIN',
            id: row.createdByAdminId,
            label: null,
            surface: 'WEB',
            correlationId: newCorrelationId(ids.uuid()),
          } as const;
          if (
            !(await guard.has(scope, actor, 'support_ai.assist', tx)) ||
            !(await guard.has(scope, actor, 'business_chats.reply', tx))
          )
            return false;
          const draft = await supportAiJobs.sentDraft(scope, row.id, row.conversationId, tx);
          return (
            draft !== null &&
            (await supportAiJobs.draftTriggerCurrent(
              scope,
              row.conversationId,
              draft.incidentSnapshot,
              tx,
            )) &&
            (await supportContext.queuedIncidentsStillCurrent(
              scope,
              draft.incidentSnapshot,
              customerId,
              tx,
            )) &&
            (await supportContext.queuedKnowledgeStillCurrent(scope, draft.knowledgeVersions, tx))
          );
        }
        const financeRejected = { financeRejected: true } as const;
        if (isSystemContext(scope)) return financeRejected;
        if (row.idempotencyKey.startsWith(FOLLOWUP_KEY_PREFIX))
          return incidentFollowups.dispatchStillCurrent(
            scope,
            row.idempotencyKey.slice(FOLLOWUP_KEY_PREFIX.length),
            tx,
          );
        const jobId = row.idempotencyKey.match(
          /^support-ai:auto(?:-followup)?:([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/iu,
        )?.[1];
        if (jobId === undefined)
          return !row.idempotencyKey.toLowerCase().startsWith('support-ai:auto');
        const job = await supportAiJobs.autoJobOfOutbound(scope, row.id, tx, jobId);
        if (job === null) return financeRejected;
        if (
          (job.incidentSnapshot != null || job.provider != null) &&
          !(await supportContext.queuedIncidentsStillCurrent(
            scope,
            job.incidentSnapshot,
            customerId,
            tx,
          ))
        )
          return { incidentRejected: true } as const;
        if (
          job.imageSourceVersionsSqlNull === false &&
          !(await supportAutoReply.dispatchImageSourcesStillCurrent(
            scope,
            row.conversationId,
            job.imageSourceVersions,
            tx,
          ))
        ) {
          return { imageRejected: true } as const;
        }
        const dispatch = readPaymentDispatchProof(
          job.paymentDispatchProof,
          job.paymentDispatchSqlNull,
        );
        if (dispatch.kind === 'PRESENT' && dispatch.proof.kind === 'TROUBLESHOOTING') {
          return (
            (job.updatedAt > paymentDispatchProofCutoff(clock.now()) &&
              (await supportAutoReply.troubleshootingStillCurrent(
                scope,
                row.conversationId,
                dispatch.proof,
                tx,
                { finalSend: true },
              )) &&
              job.updatedAt > paymentDispatchProofCutoff(clock.now())) ||
            financeRejected
          );
        }
        if (job.toolAction === 'SEND_SUBSCRIPTION_LINK') {
          return (
            (dispatch.kind === 'PRESENT' &&
              (dispatch.proof.kind === 'SUBSCRIPTION_SERVICE' ||
                dispatch.proof.kind === 'SUBSCRIPTION_OPTIONS') &&
              job.updatedAt > paymentDispatchProofCutoff(clock.now()) &&
              (await supportContext.queuedKnowledgeStillCurrent(
                scope,
                job.knowledgeVersions,
                tx,
              )) &&
              (await supportAutoReply.subscriptionStillCurrent(
                scope,
                row.conversationId,
                dispatch.proof,
                tx,
              )) &&
              job.updatedAt > paymentDispatchProofCutoff(clock.now())) ||
            financeRejected
          );
        }
        if (dispatch.kind === 'LEGACY') {
          return job.paymentChoice == null
            ? supportContext.queuedKnowledgeStillCurrent(scope, job.knowledgeVersions, tx)
            : financeRejected;
        }
        if (
          dispatch.kind !== 'PRESENT' ||
          job.updatedAt <= paymentDispatchProofCutoff(clock.now()) ||
          job.toolAction !== 'PAYMENT_STATUS'
        )
          return financeRejected;
        if (dispatch.proof.kind === 'PAYMENT_SERVICE')
          return (
            (job.outcome === 'sent_payment_delivered' &&
              (await supportAutoReply.paymentServiceStillCurrent(scope, row, dispatch.proof, tx)) &&
              job.updatedAt > paymentDispatchProofCutoff(clock.now())) ||
            financeRejected
          );
        if (!isPaymentStatusProof(dispatch.proof)) return financeRejected;
        const decision = await supportAutoReply.paymentStatusStillCurrent(
          scope,
          row,
          dispatch.proof,
          job.paymentChoice,
          job.outcome,
          tx,
        );
        if (job.updatedAt <= paymentDispatchProofCutoff(clock.now())) return financeRejected;
        if (decision.kind === 'REVIEW') {
          return {
            paymentReview: Object.values(decision.evidence)
              .filter((value) => value !== null)
              .join(' · ')
              .slice(0, 400),
            jobId: job.id,
          };
        }
        return decision.kind === 'VERIFIED' || financeRejected;
      },
      handoffFinanceProofAccepted: async (scope, row, tx) => {
        if (isSystemContext(scope)) return false;
        const dispatch = await supportAiJobs.handoffPaymentDispatchProof(
          scope,
          row.conversationId,
          row.controlEpoch,
          tx,
        );
        if (dispatch === null) return false;
        const proof = readPaymentDispatchProof(
          dispatch.paymentDispatchProof,
          dispatch.paymentDispatchSqlNull,
        );
        if (proof.kind === 'LEGACY')
          // An overdue-incident notice is sent only while that incident is still unconfirmed.
          return incidentCareRepository.intakeStillOpen(
            scope,
            { conversationId: row.conversationId, since: dispatch.updatedAt },
            tx,
          );
        return (
          proof.kind === 'PRESENT' &&
          ((proof.proof.kind === 'VERIFIED_HANDOFF' &&
            dispatch.outcome === 'guard_handoff_topic') ||
            (proof.proof.kind === 'CHECKED_HANDOFF' &&
              dispatch.outcome === 'handoff_payment_checked')) &&
          dispatch.toolAction === 'PAYMENT_STATUS' &&
          dispatch.updatedAt > paymentDispatchProofCutoff(clock.now()) &&
          (await supportAutoReply.paymentHandoffStillCurrent(
            scope,
            row,
            proof.proof,
            dispatch,
            tx,
          )) &&
          dispatch.updatedAt > paymentDispatchProofCutoff(clock.now())
        );
      },
      // Roadmap A4: the handoff notice is a template, rendered at the send.
      templates: templateResolver,
      escalations: businessEscalationRepository,
      uow,
      scopeActivity: tenants,
      clock,
      ids,
      logger,
    }),
    {
      scope: tenantFanOut.pass('business-outbound', { budgetMs: BUSINESS_OUTBOUND_INTERVAL_MS }),
      intervalMs: BUSINESS_OUTBOUND_INTERVAL_MS,
      now: () => clock.now().getTime(),
      logger,
    },
  );

  // WP-A4: the operations log group. Built before the notification lane, which prefers
  // the connected group over the manual chat id setting, and before the dispatcher, which
  // resolves an intent routed to the group to where the group is at send time.
  const opsGroupRepository = new DrizzleOpsGroupRepository(database.db);
  const opsGroupTelegram = new TelegramOpsGroup(
    config.TELEGRAM_API_BASE_URL,
    config.NOTIFICATION_SEND_TIMEOUT_MS,
  );
  const opsGroupBots = new OpsGroupBotSource(botInstances);
  const opsGroups = new OpsGroupService({
    repository: opsGroupRepository,
    telegram: opsGroupTelegram,
    bots: opsGroupBots,
    provisioner: new OpsTopicProvisioner({
      repository: opsGroupRepository,
      telegram: opsGroupTelegram,
      templates: templateResolver,
      audit,
      // The RAW recorder: a topic event is not projected back into the group it is about.
      opsLog: opsLogWriter,
      clock,
      ids,
      logger,
    }),
    notifications: notificationRepository,
    templates: templateResolver,
    features: featureFlagResolver,
    settings: settingsResolver,
    guard,
    uow,
    audit,
    opsLog: opsLogWriter,
    sessions,
    idempotency,
    scopeActivity: tenants,
    outbox,
    clock,
    ids,
    logger,
  });
  const opsGroupSystemActor = () => systemJobActor('ops-group', newCorrelationId(ids.uuid()));
  const opsGroupRouter = new OpsGroupRouter(opsGroups, opsGroupSystemActor);
  const opsGroupMaintainer = new OpsGroupMaintainer(opsGroups, {
    scope: tenantFanOut.pass('ops-group', { budgetMs: OPS_GROUP_MAINTAIN_INTERVAL_MS }),
    actor: opsGroupSystemActor,
    intervalMs: OPS_GROUP_MAINTAIN_INTERVAL_MS,
    now: () => clock.now().getTime(),
    logger,
  });

  // A second resolver, wired to the RAW recorder rather than to the façade.
  //
  // `SettingsResolver` records an operational event when a stored value no
  // longer parses, and the projection below reads settings. Wiring the
  // projection path through the façade would therefore make one bad stored value
  // record an event, which projects, which reads settings, which records an
  // event. This removes the cycle instead of detecting it at runtime.
  const projectionSettings = new SettingsResolver(settingRepository, opsLogWriter);

  const notifications = new NotificationService(
    guard,
    notificationRepository,
    projectionSettings,
    featureFlagResolver,
    clock,
    ids,
    audit,
    idempotency,
    uow,
    // The RAW recorder: a denial is recorded after its transaction has already
    // rolled back.
    opsLogWriter,
    // For the mutation-time session-revocation check.
    sessions,
    // WP-A4: the connected group first, the manual chat id only without one.
    opsGroupRouter,
  );

  // And the stranded-order reporter's lane, for the same reason and in the same
  // breath: constructed above, wired here, used only from a request or a worker
  // tick — both of which happen after this line.
  notificationsRef.current = notifications;

  // Recording and announcing become one call from here on. Everything that
  // already holds `opsLog` holds the façade, so this reaches them too.
  opsLogRef.current = new NotifyingOperationalEventRecorder(
    opsLogWriter,
    notifications,
    uow,
    logger,
    // Round 4 PR-D: the events with a message of their own, and every title in Persian.
    new OperationalEventPresenter({ facts: opsLogFacts, words: i18nOpsLogWords }),
  );

  const notificationTransport: NotificationTransport =
    config.NOTIFICATION_TRANSPORT === 'recording'
      ? new RecordingTransport()
      : new TelegramNotificationTransport(
          botInstances,
          config.TELEGRAM_API_BASE_URL,
          config.NOTIFICATION_SEND_TIMEOUT_MS,
          telegramOutboundAppearance,
        );

  const notificationDispatcher = new NotificationDispatcher(
    notificationRepository,
    notificationTransport,
    templateResolver,
    settingsResolver,
    clock,
    ids,
    logger,
    // The RAW recorder, on the same argument as `projectionSettings` above: the
    // façade projects an event into a notification intent, and this is the
    // object that drains that queue. A withdrawn sweep would queue a message
    // for the dispatcher that withdrew it.
    opsLogWriter,
    {
      pollIntervalMs: config.NOTIFICATION_DISPATCH_INTERVAL_MS,
      batchSize: config.NOTIFICATION_DISPATCH_BATCH_SIZE,
      leaseMs: config.NOTIFICATION_CLAIM_LEASE_MS,
      baseBackoffMs: config.NOTIFICATION_BACKOFF_BASE_MS,
      maxBackoffMs: config.NOTIFICATION_BACKOFF_MAX_MS,
    },
    // WP-A4: an intent routed to the group goes where the group is NOW.
    opsGroupRouter,
    // Round 4 PR-D: the inline URL buttons, addressed to the Web Admin at send time.
    new WebAdminButtonResolver({
      settings: settingsResolver,
      defaultOrigin: config.WEB_ADMIN_ORIGINS[0] ?? null,
      labelOf: (kind) => OPS_LOG_BUTTON_LABELS_FA[kind],
    }),
  );

  const opsLogService = new OpsLogService(guard, new DrizzleOperationalEventReader(database.db));
  /**
   * Phase B3 (`docs/notification-center.md`): the Notification Center reads the same
   * `operational_events` through `NOTIFICATION_RULES`; its one table is per-admin read marks.
   */
  const notificationCenter = new NotificationCenterService({
    repository: new DrizzleNotificationInboxRepository(database.db, NOTIFICATION_RULES),
    guard,
    opsLog,
    scopeActivity: tenants,
    uow,
    clock,
  });
  const auditLogService = new AuditLogService({
    ownerAlerts,
    guard,
    reader: new DrizzleAuditLogReader(database.db),
    audit,
    opsLog,
    writer: new DefaultAuditLogExportWriter(),
    clock,
  });
  const diagnostics = new DiagnosticsService({
    guard,
    reader: new DrizzleDiagnosticsReader(database.db),
    clock,
  });
  const monitorProfileService = new MonitorProfileService(
    guard,
    {
      enabled: config.PANEL_MONITOR_ENABLED,
      tickMs: config.PANEL_MONITOR_TICK_MS,
      healthyIntervalMs: config.PANEL_MONITOR_HEALTHY_INTERVAL_MS,
      retryableIntervalMs: config.PANEL_MONITOR_RETRYABLE_INTERVAL_MS,
      nonRetryableIntervalMs: config.PANEL_MONITOR_NONRETRYABLE_INTERVAL_MS,
      batchSize: config.PANEL_MONITOR_BATCH_SIZE,
      concurrency: config.PANEL_MONITOR_CONCURRENCY,
      tenantsPerTick: config.PANEL_MONITOR_TENANTS_PER_TICK,
      probeTenantLimit: config.PANEL_PROBE_TENANT_LIMIT,
      probeTenantWindowMs: config.PANEL_PROBE_TENANT_WINDOW_MS,
      // The EFFECTIVE cooldown — the same value `probeCore` is built with, not
      // the raw setting. A deployment with `PANEL_PROBE_COOLDOWN_MS=1000` and a
      // 120s HTTP timeout holds each panel for at least 120s, and this
      // endpoint's whole contract is that it reports what the deployment is
      // actually running; publishing the raw number made it state a cooldown no
      // probe obeys.
      probeCooldownMs: probeCore.probeCooldownMs,
      budgetReservePercent: config.PANEL_MONITOR_BUDGET_RESERVE_PERCENT,
    },
    new DrizzleOperationalConditionReader(database.db),
    async (scope) => {
      if ('kind' in scope || scope.tenantId === null) return null;
      const queuedReads = await uow
        .run(scope, (tx) => operationRepository.countUntriedBackground(scope, tx))
        .catch(() => null);
      return providerDiagnostics.read(scope.tenantId, queuedReads);
    },
  );

  /**
   * This PROCESS's identity, shared by every lease it takes.
   *
   * So two replicas of the same role hold distinguishable leases and a takeover
   * can tell whose lock it is reclaiming. Role plus pid plus randomness: the role
   * alone repeats across replicas, and the pid alone repeats across containers.
   *
   * ONE value for the backup lease and the recovery lease, not two. A process
   * that held two identities could reclaim its own abandoned work under the other
   * one and believe it was taking over from somebody else — and the recovery
   * executor's restart path (`claimOwn`) depends on recognising exactly this
   * string.
   *
   * STABLE ACROSS RESTARTS, which is the whole point and which the first version
   * of this value defeated: it carried the pid and a fresh random suffix, so a
   * restarted process could never recognise its own lease and `claimOwn` matched
   * nothing, ever. The comment above said the restart path depended on this
   * string while the value made the dependency unsatisfiable. The cost was not
   * theoretical — a recovery executor that died mid-restore left the row in a
   * quiescing state with a lease nobody could reclaim for fifteen minutes, and a
   * quiescing state refuses every durable write in the installation. Fifteen
   * minutes of refused writes, on every crash, is exactly what `claimOwn` was
   * written to prevent.
   *
   * The role plus the HOST is the identity that survives a process restart and
   * still separates the four roles from each other. In the deployment each role
   * is its own container and a container's hostname is its id, so two containers
   * of one role never collide; a container REPLACED by an update gets a new
   * hostname and correctly falls through to the stale-lease path instead.
   */
  const leaseOwner = `${role}:${hostname()}`;

  /** The backup graph. */
  const backupRuns = new DrizzleBackupRunRepository(database.db);
  /**
   * Retention for the backup run table — ADR-0027.
   *
   * Constructed HERE rather than beside the other two sweepers because it needs
   * the run repository, which needs the database handle that is built above it.
   * Not gated on `BACKUP_SCHEDULE_ENABLED`: an installation with the schedule off
   * still accumulates rows from manual runs, and a table whose policy depends on
   * a feature flag is a table with no policy on half the installations.
   *
   * Every exclusion that makes this safe is in the QUERY, not here — a predicate
   * a caller has to remember is a predicate some caller will not. See
   * `purgeFinishedBefore`.
   */
  const backupRunSweeper = new RetentionSweeper(
    {
      name: 'backup-runs',
      purge: (now, limit) =>
        backupRuns.purgeFinishedBefore(
          new Date(now.getTime() - config.BACKUP_RUN_RETENTION_DAYS * 24 * 3_600_000),
          limit,
        ),
    },
    clock,
    logger,
    {
      // Daily, not hourly. The other two sweepers bound tables an unauthenticated
      // caller can grow at will; this one bounds a table that gains a row per
      // backup, so hourly would be a thousand no-op passes for every row removed.
      intervalMs: 24 * 3_600_000,
      initialDelayMs: 60_000,
      // Smaller batches than the identity sweepers, because the eligible set here
      // is small by construction and each row carries a subquery for the two
      // "most recent" exclusions.
      batchSize: 500,
      maxBatchesPerTick: 100,
    },
  );

  /**
   * Retention for the recovery request table — ADR-0027's shape, ADR-0028's
   * exclusions.
   *
   * A row that recorded a CUTOVER is excluded in the QUERY and kept for ever: it
   * is the only record of what the displaced database is called, and an operator
   * left with a `nexa_pre_restore_*` database and nothing saying what it is
   * cannot decide whether to drop it.
   */
  const recoveryRequestSweeper = new RetentionSweeper(
    {
      name: 'recovery-requests',
      purge: (now, limit) =>
        recoveryRequests.purgeFinishedBefore(
          new Date(now.getTime() - config.RECOVERY_RETENTION_DAYS * 24 * 3_600_000),
          limit,
        ),
    },
    clock,
    logger,
    {
      // Daily, like the backup run sweeper and for the same reason: the eligible
      // set grows by at most a handful of rows a year on a healthy installation,
      // so anything more frequent is a thousand no-op passes for every row
      // removed.
      intervalMs: 24 * 3_600_000,
      initialDelayMs: 120_000,
      batchSize: 500,
      maxBatchesPerTick: 100,
    },
  );

  /*
   * E3 (Round 4 PR-E): retention for the outbox's PUBLISHED history and for the
   * INTERACTIVE idempotency keys. Every exclusion is in the statement
   * (`outbox-retention.ts`, `idempotency-retention.ts`): an unpublished message and a
   * job's or the importer's key are never removed. The days are registry settings on the
   * installation tenant (defaults with no tenant). Nothing is removed while a recovery
   * holds the installation: the restore decides what the database holds.
   */
  const retentionDays = async (key: string, fallback: number): Promise<number> =>
    installationTenantId === null
      ? fallback
      : settingsResolver.valueOf<number>(
          { tenantId: installationTenantId, botInstanceId: null },
          key as never,
        );
  const outboxRetentionSweeper = new RetentionSweeper(
    {
      name: 'outbox-published',
      purge: async (now, limit) => {
        if (await recoveryQuiesced()) return 0;
        const days = await retentionDays(
          DATA_RETENTION_SETTING_KEYS.outboxPublishedDays,
          OUTBOX_PUBLISHED_RETENTION_DAYS_DEFAULT,
        );
        return purgePublishedOutboxBefore(
          database.db,
          new Date(now.getTime() - days * 24 * 3_600_000),
          limit,
        );
      },
    },
    clock,
    logger,
    { intervalMs: 3_600_000, initialDelayMs: 180_000, batchSize: 5_000, maxBatchesPerTick: 200 },
  );
  const idempotencyRetentionSweeper = new RetentionSweeper(
    {
      name: 'idempotency-interactive',
      purge: async (now, limit) => {
        if (await recoveryQuiesced()) return 0;
        const days = await retentionDays(
          DATA_RETENTION_SETTING_KEYS.idempotencyInteractiveDays,
          IDEMPOTENCY_INTERACTIVE_RETENTION_DAYS_DEFAULT,
        );
        return purgeExpiredIdempotencyBefore(
          database.db,
          new Date(now.getTime() - days * 24 * 3_600_000),
          limit,
        );
      },
    },
    clock,
    logger,
    { intervalMs: 3_600_000, initialDelayMs: 240_000, batchSize: 5_000, maxBatchesPerTick: 200 },
  );
  const notificationTextRetentionSweeper = new RetentionSweeper(
    {
      name: 'customer-notification-text',
      purge: async (now, limit) => {
        if (await recoveryQuiesced()) return 0;
        return clearExpiredNotificationText(
          database.db,
          new Date(now.getTime() - MINIAPP_NOTIFICATION_TEXT_RETENTION_DAYS * 24 * 3_600_000),
          limit,
        );
      },
    },
    clock,
    logger,
    { intervalMs: 3_600_000, initialDelayMs: 300_000, batchSize: 2_000, maxBatchesPerTick: 100 },
  );

  /*
   * Round 8 B5: the CPU share (percent of one core) the backup's 7-Zip and the verification's
   * pg_restore may use, read from the settings registry at EACH spawn so an operator's change
   * applies to the next tool, not the next deploy. Before a tenant is provisioned the registry
   * default applies; a read that throws falls back to it too (`resolveCpuLimit`).
   */
  const backupCpuLimit = async (): Promise<number> =>
    installationTenantId === null
      ? BACKUP_CPU_LIMIT_DEFAULT
      : settingsResolver.valueOf<number>(
          { tenantId: installationTenantId, botInstanceId: null },
          BACKUP_CPU_LIMIT_SETTING_KEY,
        );

  const backupTools = new PostgresDatabaseTools({
    databaseUrl: config.DATABASE_URL,
    cpuLimit: backupCpuLimit,
    dumpTimeoutMs: config.BACKUP_DUMP_TIMEOUT_MS,
    restoreTimeoutMs: config.BACKUP_RESTORE_TIMEOUT_MS,
    binDir: config.BACKUP_PG_BIN_DIR === '' ? undefined : config.BACKUP_PG_BIN_DIR,
    // v0.9.7: the verification restores on the capped `backup-verify` server when one is named.
    verifyServer:
      config.BACKUP_VERIFY_PGHOST === ''
        ? undefined
        : { host: config.BACKUP_VERIFY_PGHOST, port: String(config.BACKUP_VERIFY_PGPORT) },
    /*
     * The migrator THIS release ships, located from this module's own file.
     *
     * Used only to migrate a restored CANDIDATE forward when its schema is
     * behind (ADR-0028 § 7). Resolved relative to `container.js` rather than from
     * the working directory or a configuration value, for the reason the build
     * identity is read from the image: a path an operator could set is a path
     * that can point at a different release's migrator, and migrating a
     * candidate with the wrong release's migrations is how a recovery produces a
     * database no version of this code can serve.
     *
     * `.js` because that is what is on disk at runtime in both modes — `dist`
     * under node, and `tsx`'s loader resolves the same specifier in development.
     */
    migratorEntrypoint: fileURLToPath(
      new URL('./infrastructure/persistence/migrate.js', import.meta.url),
    ),
  });
  /*
   * E4: the password that seals 7-Zip archives, read on the INSTALLATION tenant (a backup
   * is the whole database). With none stored, archives stay the keyring `NXB` they were.
   */
  const backupPasswordStore = new DrizzleBackupPasswordStore(database.db, credentialCipher, () =>
    installationTenantId === null ? null : { tenantId: installationTenantId, botInstanceId: null },
  );
  const backupArchiver = new DualFormatBackupArchiver(
    keyring,
    backupArchivePasswordSource(backupPasswordStore),
    {
      binary: config.BACKUP_SEVEN_ZIP_BIN,
      level: config.BACKUP_SEVEN_ZIP_LEVEL,
      threads: config.BACKUP_SEVEN_ZIP_THREADS,
      allowedCores: readAllowedCores,
      cpuLimit: backupCpuLimit,
      memoryBudgetMb: config.BACKUP_SEVEN_ZIP_MEMORY_MB,
      memoryHeadroomMb: config.BACKUP_SEVEN_ZIP_HEADROOM_MB,
      readAvailableMb: readMemAvailableMb,
      sealTimeoutMs: config.BACKUP_DUMP_TIMEOUT_MS,
      openTimeoutMs: config.BACKUP_RESTORE_TIMEOUT_MS,
    },
    /*
     * Self-contained backups: a 7z carries the keys its secrets are sealed under,
     * wrapped under the backup password, so a restore needs only the file and the
     * password. Which keys: every held key under every id a stored secret names
     * (an id can name several — the incident), and the active key whatever the
     * count says, since anything written after the count is sealed under it. COPIES:
     * the archiver zeroes what it is given, and these buffers are the keyring's.
     */
    {
      profile: config.PASSWORD_HASH_PROFILE === 'fast' ? FAST_KDF : PRODUCTION_KDF,
      keys: async () => {
        const ids = new Set([
          keyring.activeKeyId,
          ...(await installationKeyRepository.secretCountsByKeyId()).keys(),
        ]);
        const keys: { keyId: string; material: Buffer }[] = [];
        for (const keyId of [...ids].sort()) {
          for (const material of keyring.candidatesFor(keyId)) {
            keys.push({ keyId, material: Buffer.from(material) });
          }
        }
        return keys;
      },
    },
  );
  /**
   * Whether the installation's backup condition of this code is open — read from
   * the rows, never from process memory, so a worker that restarts can still
   * close a condition its predecessor opened.
   */
  const backupConditions = new DrizzleOperationalConditionReader(database.db);
  const backupConditionOpen = async (code: string): Promise<boolean> =>
    installationTenantId === null
      ? false
      : backupConditions.tenantConditionIsOpen(installationTenantId, code);
  /*
   * The automatic schedule (spec §13.2): the Web Admin's registry values on the
   * installation tenant, the environment as the compatible default. One policy, read by
   * the scheduler on every tick and by the status card, so they cannot disagree.
   */
  const backupSchedule = new BackupSchedulePolicy({
    settings: {
      read: async (scope) => ({
        enabled: await settingsResolver.valueOf<boolean | null>(
          scope,
          BACKUP_SCHEDULE_SETTING_KEYS.enabled,
        ),
        intervalMinutes: await settingsResolver.valueOf<number | null>(
          scope,
          BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes,
        ),
        dailyTime: await settingsResolver.valueOf<string | null>(
          scope,
          BACKUP_SCHEDULE_SETTING_KEYS.dailyTime,
        ),
      }),
    },
    scope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    environment: {
      enabled: config.BACKUP_SCHEDULE_ENABLED,
      intervalMs: config.BACKUP_INTERVAL_MS,
      dailyTime: config.BACKUP_DAILY_TIME,
    },
  });
  /*
   * Round 8 B3: ONE view of the backup volume for the three who ask about it — the run's
   * preflight (refuse before the dump), the housekeeping pass (warn) and the Web Admin card.
   * The requirement is `requiredFreeBytes` (the last verified run's dump plus archive, times
   * 1.5), so a refusal, a warning and a card can never quote different figures.
   */
  const backupVolume = new FilesystemBackupDebris(config.BACKUP_WORK_DIR);
  const BACKUP_DISK_FLOOR_BYTES = 1024 * 1024 * 1024;
  const backupDiskState = async () => {
    const volume = await backupVolume.volume();
    if (volume === null) return null;
    const requiredBytes = requiredFreeBytes(
      await backupRuns.latestVerified(),
      BACKUP_DISK_FLOOR_BYTES,
    );
    return { ...volume, requiredBytes, low: volume.freeBytes < requiredBytes };
  };
  const backupOrphanSweep = new BackupOrphanSweep({
    directories: new FilesystemBackupRunDirectories(config.BACKUP_WORK_DIR),
    runs: backupRuns,
    clock,
    // A run an unfinished recovery names (its pre-restore backup, a local archive it is
    // restoring) is never touched.
    protectedByRecovery: () => recoveryRequests.backupIdsInUse(),
    logger,
  });
  const backupOffsite = new S3OffsiteUploader({
    endpoint: config.BACKUP_OFFSITE_ENDPOINT,
    region: config.BACKUP_OFFSITE_REGION,
    bucket: config.BACKUP_OFFSITE_BUCKET,
    accessKeyId: config.BACKUP_OFFSITE_ACCESS_KEY_ID,
    secretAccessKey: config.BACKUP_OFFSITE_SECRET_ACCESS_KEY,
    prefix: config.BACKUP_OFFSITE_PREFIX,
    retentionDays: config.BACKUP_OFFSITE_RETENTION_DAYS,
    pathStyle: config.BACKUP_OFFSITE_PATH_STYLE,
    timeoutMs: config.BACKUP_OFFSITE_TIMEOUT_MS,
    clock,
  });
  const backup = new BackupService({
    offsite: backupOffsite,
    diskPreflight: async () => {
      const state = await backupDiskState();
      return state === null
        ? null
        : { freeBytes: state.freeBytes, requiredBytes: state.requiredBytes };
    },
    afterSuccess: async (run) => {
      // Like the housekeeping pass: no file is deleted beside a recovery.
      if (await recoveryQuiesced()) return;
      // The archive rules, then the delivered copies — never a recovery's emergency backup's.
      await backupHousekeeping.afterRun(run);
    },
    // Round 4 PR-D (L31): the caption is the operator's template, short and in Persian, with
    // the time of the next automatic backup when one is scheduled.
    renderCaption: backupCaptionRenderer({
      scope: () =>
        installationTenantId === null
          ? null
          : { tenantId: installationTenantId, botInstanceId: null },
      settings: settingsResolver,
      schedule: () => backupSchedule.effective(),
      render: (scope, key, values) => templateResolver.render(scope, key, values, 'fa'),
    }),
    runs: backupRuns,
    tools: backupTools,
    // The SAME keyring the secret cipher uses. One active key encrypts, every
    // held key decrypts — so an archive taken before a rotation stays readable
    // after it, which is the property a backup needs more than anything else
    // in this installation does.
    archiver: backupArchiver,
    workspaces: new FilesystemBackupWorkspaces(config.BACKUP_WORK_DIR),
    /*
     * Spec §13.1: the connected operations log group's «💾 بکاپ‌ها» topic first, posted
     * by the group's own bot through the ONE topic provisioner; the environment's
     * dedicated chat only as the explicit fallback. Precedence: `RoutedBackupDelivery`.
     */
    delivery: new RoutedBackupDelivery({
      opsGroup: new OpsGroupBackupTopicAdapter(opsGroups, opsGroupBots, () =>
        systemJobActor('backup-delivery', newCorrelationId(ids.uuid())),
      ),
      scope: () =>
        installationTenantId === null
          ? null
          : { tenantId: installationTenantId, botInstanceId: null },
      channelFor: groupBackupChannel,
      dedicated: new TelegramBackupDelivery({
        apiBaseUrl: config.TELEGRAM_API_BASE_URL,
        token: config.BACKUP_TELEGRAM_BOT_TOKEN,
        chatId: config.BACKUP_TELEGRAM_CHAT_ID,
        timeoutMs: config.BACKUP_DELIVERY_TIMEOUT_MS,
      }),
      clock,
      logger,
    }),
    clock,
    ids,
    installationId: () => installationTenantId ?? 'unprovisioned',
    // The NOTIFYING recorder, deliberately, unlike the dispatcher's raw one.
    // A backup failure is exactly the kind of thing the projection exists to
    // put in front of a person, and nothing here consumes the queue it writes
    // to, so there is no cycle to avoid.
    opsLog,
    // Phase 7 (M2): the raw writer, NOT projected — a deliver:false run announces nothing.
    quietOpsLog: opsLogWriter,
    // Resolved per call: the installation's tenant is a row, so it is not known
    // while this object is being built.
    scope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    logger,
    leaseOwner,
    // E4: ≤ 45 MiB parts, byte ranges of the one verified archive. NEXA-BACKUP-DELIVERY: the
    // size is `backup.part_mb` (10–45), read at each split so a change applies to the next run.
    parts: {
      plan: async (input) =>
        planArchiveParts({
          ...input,
          partBytes: await resolvePartBytes(() =>
            installationTenantId === null
              ? Promise.resolve(BACKUP_PART_SIZE_MIB_DEFAULT)
              : settingsResolver.valueOf<number>(
                  { tenantId: installationTenantId, botInstanceId: null },
                  BACKUP_PART_SIZE_SETTING_KEY,
                ),
          ),
        }),
    },
    sleep: realSleep,
    restoreCommand: 'botctl restore --target <empty-db> <part.001> [<part.002> …]',
    formatTakenAt: (at) => formatDateTime(at, DEFAULT_TEMPLATE_PRESENTATION),
    conditionOpen: backupConditionOpen,
    orphanSweep: backupOrphanSweep,
  });
  /*
   * The recovery graph.
   *
   * The workspace factory and the journal are constructed in every role, because
   * the API receives uploads and the executor restores them and both need to
   * address the same directory. The EXECUTOR is constructed everywhere too and
   * STARTED in exactly one role — the same arrangement `backupScheduler` has, and
   * for a sharper version of the same reason: a restore that ran in the API
   * process would quiesce the process serving the operator watching it.
   */
  const recoveryWorkspaces = new FilesystemRecoveryWorkspaces(config.RECOVERY_WORK_DIR);
  const recoveryJournal = new FileCutoverJournal(config.RECOVERY_WORK_DIR);
  const recoveryUploadSweeper = new RecoveryUploadSweeper({
    workspaces: recoveryWorkspaces,
    requests: recoveryRequests,
    clock,
    logger,
  });
  /*
   * The decrypt-only keys an installation still holds from a Recovery Kit it imported
   * before the kit was removed (SFR A1): the loader keeps this process's keyring in step
   * with `installation_keys` (read-only now); the coverage adapter is what both halves of
   * a recovery ask about keys.
   */
  const installationKeyRepository = new DrizzleInstallationKeyRepository(database.db);
  const installationKeyLoader = new InstallationKeyLoader(
    keyring,
    installationKeyRepository,
    logger,
  );
  const recoveryKeyCoverage = new KeyringRecoveryKeyCoverage(
    keyring,
    installationKeyLoader,
    installationKeyRepository,
    new PgCandidateKeyStore(config.DATABASE_URL, backupTools.liveDatabase),
    acceptsV1(config, configuredKeyring),
  );
  const secretReentry = new SecretReentryService({
    reader: new DrizzleSecretReentryReader(database.db, cipher),
    guard,
    audit,
    opsLog,
  });
  const recoveryService = new RecoveryService({
    installationTenantId: () => installationTenantId,
    requests: recoveryRequests,
    idempotency,
    workspaces: recoveryWorkspaces,
    // The SAME archiver the backup pipeline seals with, so one keyring and one
    // `openArchive`. A recovery that decrypted through its own route would be
    // proving a path nobody restores through.
    archiver: backupArchiver,
    // E4: a verified 7-Zip upload is re-sealed under the keyring in place (a temporary
    // file renamed over it), so the executor never needs the operator's password.
    resealToKeyring: async (input) => {
      const staging = `${input.archivePath}.reseal`;
      await backupArchiver.sealKeyring({ ...input, archivePath: staging });
      await rename(staging, input.archivePath);
    },
    engine: backupTools,
    keys: recoveryKeyCoverage,
    guard,
    audit,
    opsLog,
    clock,
    ids,
    /*
     * Read LAZILY, from this release's own migration journal.
     *
     * Eager would make the container fail to construct wherever the migrations
     * directory is not beside the code — which is every unit test. The path is
     * derived from this module's location for the reason the migrator's is: a
     * configurable one could point at another release's journal, and a
     * compatibility verdict computed against the wrong journal is a confident
     * wrong answer about whether a database can be served.
     */
    expected: () => expectedMigrations(fileURLToPath(new URL('../drizzle', import.meta.url))),
    // Phase 7: a Mirza import APPROVED or APPLYING refuses a restore's confirmation — read
    // inside the confirmation's transaction, under the lock the approval takes too (M1).
    legacyMigrationActive: async (tx) => (await legacyNxpkgImports.committedImportId(tx)) !== null,
    exclusive: (fn) => withRestoreExclusion(database.db, fn),
    logger,
  });
  /**
   * The Web Admin's view of the backup pipeline: authorisation and scope only.
   *
   * It starts no backup of its own — `run` calls exactly the service the
   * scheduler and the CLI call — and it is the only place that decides whether an
   * archive is still on disk, because the repository must not touch the
   * filesystem and the surface must not build a path.
   */
  const backupPasswords = new BackupPasswordService({
    installationTenantId: () => installationTenantId,
    uow,
    guard,
    audit,
    opsLog,
    sessions,
    clock,
    ids,
    cipher,
    store: backupPasswordStore,
    idempotency,
    scopeActivity: tenants,
    verifyStepUp: (scope, actor, stepUp, context, action) =>
      adminManagement.verifyStepUp(scope, actor, stepUp, context, action),
  });
  /*
   * PR-L: the cleanup's VACUUM FULL runs as the tables' OWNER (`DATABASE_URL`), on a session
   * of its own opened for it alone. On the application pool (`nexa_app`, which owns no table)
   * PostgreSQL skipped every table with a WARNING and the run COMPLETED having vacuumed
   * nothing. The worker already holds this credential for the backup's dumps.
   */
  const legacyCompactionRepository = new DrizzleLegacyCompactionRepository(
    database.db,
    ownerMaintenanceConnector(config.DATABASE_URL, {
      lockTimeoutMs: config.DATABASE_LOCK_TIMEOUT_MS,
    }),
  );
  const legacyCompaction = new LegacyCompactionService({
    repository: legacyCompactionRepository,
    uow,
    guard,
    audit,
    opsLog,
    sessions,
    clock,
    ids,
    idempotency,
    scopeActivity: tenants,
    archiveParts: (backupId) => backupRuns.parts(backupId),
  });
  /*
   * E1: STARTED in the worker only (`main.worker.ts`), beside the backup scheduler whose
   * pipeline takes the «آرشیو ربات قبلی» archive. Never in the api process: the work is
   * long, and deletes, and VACUUM FULL locks the history tables for its duration.
   */
  /*
   * v0.9.7: the automatic cleanup once an import has finished with a clean balance
   * reconciliation — asked by the executor's tick, so it runs in the worker only.
   */
  const legacyCleanupScheduler = new LegacyCleanupScheduler({
    repository: legacyCompactionRepository,
    service: legacyCompaction,
    backupDestination: () => backup.deliveryDestination(),
    opsLog,
    clock,
    actor: () => systemJobActor('legacy-cleanup', newCorrelationId(ids.uuid())),
    logger,
  });
  /*
   * NEXA-BACKUP-DELIVERY: «ارسال دوبارهٔ بخش‌های نرسیده» and the legacy compaction's retry
   * before its gate — the pipeline's own bounded, in-order resend, over a finished run's
   * archive still on this host, under the run's re-delivery lease.
   */
  const backupRedelivery = new BackupRedelivery({
    runs: backupRuns,
    pipeline: backup,
    archivePathOf: (run) => runArchivePath(config.BACKUP_WORK_DIR, run),
    archiveExists: async (path) => {
      try {
        return (await stat(path)).isFile();
      } catch {
        return false;
      }
    },
    clock,
    sleep: realSleep,
    logger,
    owner: leaseOwner,
    // One send's deadline plus the longest pause between sends (a 429's capped wait), with room.
    leaseMs: config.BACKUP_DELIVERY_TIMEOUT_MS + 15 * 60_000,
    formatTakenAt: (at) => formatDateTime(at, DEFAULT_TEMPLATE_PRESENTATION),
  });
  const legacyCompactionExecutor = new LegacyCompactionExecutor({
    repository: legacyCompactionRepository,
    automatic: legacyCleanupScheduler,
    uow,
    audit,
    opsLog,
    scopeActivity: tenants,
    clock,
    backup: { run: (trigger, options) => backup.run(trigger, options) },
    backupParts: (backupId) => backupRuns.parts(backupId),
    redeliverArchive: (backupId, options) => backupRedelivery.redeliver(backupId, options),
    quiesced: () => recoveryQuiesced(),
    actor: () => systemJobActor('legacy-compaction', newCorrelationId(ids.uuid())),
    leaseOwner,
    batchSize: 5_000,
    tickIntervalMs: 60_000,
    logger,
  });
  /*
   * Round 9 C3: the data compaction. Nothing starts while a recovery holds the installation
   * (any active state, not only the quiesce window: the pre-restore backup is a backup) or a
   * backup is running; each batch also passes the unit of work's quiesce gate.
   */
  const dataCompactionRepository = new DrizzleDataCompactionRepository(database.db);
  const dataCompaction = new DataCompactionService({
    repository: dataCompactionRepository,
    uow,
    guard,
    audit,
    opsLog,
    scopeActivity: tenants,
    settings: settingsResolver,
    clock,
    ids,
    inFlight: async () => {
      if ((await recoveryRequests.installationLock()) !== null) return 'RECOVERY_IN_FLIGHT';
      if ((await backupRuns.active()) !== null) return 'BACKUP_IN_FLIGHT';
      return null;
    },
    batchSize: DATA_COMPACTION_BATCH_SIZE,
    maxBatchesPerPass: 200,
  });
  const dataCompactionLoop = new DataCompactionLoop(dataCompaction, dataCompactionRepository, {
    scope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    intervalMs: DATA_COMPACTION_INTERVAL_MS,
    initialDelayMs: DATA_COMPACTION_INITIAL_DELAY_MS,
    now: () => clock.now().getTime(),
    correlationId: () => newCorrelationId(ids.uuid()),
    logger,
  });
  const backupAdmin = new BackupAdminService({
    installationTenantId: () => installationTenantId,
    ownerAlerts,
    runs: backupRuns,
    archivePassword: (scope) => backupPasswords.status(scope),
    recoveries: recoveryRequests,
    backup,
    guard,
    audit,
    opsLog,
    clock,
    workRoot: config.BACKUP_WORK_DIR,
    schedule: () => backupSchedule.effective(),
    disk: backupDiskState,
    redelivery: backupRedelivery,
  });
  /*
   * Phase 6B PR-2 (ADR-0039 § 7): hosted-bot backups. Delivery is to the HOSTED bot's own
   * operations group only — the ops-group topic is asked in the hosted tenant's scope, and
   * there is no fallback chat (`BACKUP_TELEGRAM_*` is the owner's).
   */
  const {
    hostedBackups,
    hostedBackupLoop,
    tenantArchives,
    tenantRestores,
    tenantRestoreRequests,
    tenantRestoreAdmin,
  } = buildHostedBackups({
    opsLog,
    database,
    scratch: backupTools,
    sevenZip: {
      binary: config.BACKUP_SEVEN_ZIP_BIN,
      level: config.BACKUP_SEVEN_ZIP_LEVEL,
      threads: config.BACKUP_SEVEN_ZIP_THREADS,
      allowedCores: readAllowedCores,
      cpuLimit: backupCpuLimit,
      memoryBudgetMb: config.BACKUP_SEVEN_ZIP_MEMORY_MB,
      memoryHeadroomMb: config.BACKUP_SEVEN_ZIP_HEADROOM_MB,
      readAvailableMb: readMemAvailableMb,
      sealTimeoutMs: config.BACKUP_DUMP_TIMEOUT_MS,
      openTimeoutMs: config.BACKUP_RESTORE_TIMEOUT_MS,
    },
    workRoot: config.BACKUP_WORK_DIR,
    recoveryWorkRoot: config.RECOVERY_WORK_DIR,
    cipher: credentialCipher,
    kdf: config.PASSWORD_HASH_PROFILE === 'fast' ? FAST_KDF : PRODUCTION_KDF,
    release: config.BUILD_VERSION,
    installationTenantId: () => installationTenantId,
    runs: backupRuns,
    heavyJobs,
    leaseOwner,
    section: hostingSection,
    owner: hostingOwner,
    bots: hostingRepository,
    guard,
    idempotency,
    audit,
    clock,
    ids,
    ownerAlerts,
    opsGroup: new OpsGroupBackupTopicAdapter(opsGroups, opsGroupBots, () =>
      systemJobActor('hosted-backup-delivery', newCorrelationId(ids.uuid())),
    ),
    channelFor: groupBackupChannel,
    settings: settingsResolver,
    render: (scope, key, values) => templateResolver.render(scope, key, values, 'fa'),
    // Declared further down; read per tick, never at construction.
    quiesced: () => recoveryQuiesced(),
    logger,
  });

  /*
   * The installation tenant is cached once at startup, so a restore whose tenant id differs
   * from the running one leaves every role writing tenant-owned rows under an id that no
   * longer exists. The guard re-resolves it, or exits so the role restarts.
   */
  const applyInstallationTenant = (tenantId: TenantId | null): void => {
    installationTenantId = tenantId;
    // The dispatcher runs for the installation but the rate ceiling is a
    // tenant setting. One install serves one customer (ADR-0001), so the
    // primary tenant's ceiling is the installation's — stated here rather
    // than assumed somewhere further down.
    notificationDispatcher.setRateLimitScope(
      tenantId === null ? null : { tenantId, botInstanceId: null },
    );
  };
  const installationTenantGuard = new InstallationTenantGuard({
    getCurrent: () => installationTenantId,
    setCurrent: applyInstallationTenant,
    // Fail closed (PR #411): a vanished tenant not known to be the PRIMARY is never swapped
    // for the owner's. The scope stops: every `scope()` above answers null, so the loops skip
    // and the Web Admin's login scope is refused, rather than writing under anyone's tenant.
    stopScope: () => applyInstallationTenant(null),
    tenantKind: async (tenantId) => (await tenants.findById(tenantId))?.kind ?? null,
    findPrimary: async () => (await tenants.findPrimary())?.id ?? null,
    // The owner's operations log, the PR-2 mechanism, addressed to the PRIMARY tenant: the
    // cached (vanished) tenant can no longer carry the event, and a hosted tenant's group
    // must never receive it. Reading the primary here only ADDRESSES the alert.
    alertOwner: async (event) => {
      const owner = (await tenants.findPrimary())?.id ?? null;
      if (owner === null) return false;
      await new InstallationOwnerOpsLog({
        recorder: opsLog,
        installationTenantId: () => owner,
        conditionIsOpen: (tenantId, code) =>
          capacityConditions.tenantConditionIsOpen(tenantId, code),
      }).record(event);
      return true;
    },
    exit: (code) => process.exit(code),
    logger,
  });
  const setInstallationTenant = (tenantId: TenantId | null, kind?: TenantKind | null): void => {
    applyInstallationTenant(tenantId);
    installationTenantGuard.record(tenantId, kind);
  };

  const recoveryExecutor = new RecoveryExecutor({
    requests: recoveryRequests,
    // §2.3: ids for the re-entry records a clearing writes into the candidate.
    ids,
    recovery: recoveryService,
    engine: backupTools,
    workspaces: recoveryWorkspaces,
    keys: recoveryKeyCoverage,
    audit,
    journal: recoveryJournal,
    // The unmodified pipeline. `PRE_RESTORE` is a trigger VALUE, not a second
    // code path: same lock, same six stages, same mandatory verification.
    backup,
    /*
     * The SAME readiness computation the load balancer gets — MINUS the outbox
     * lag, which is the one probe that cannot mean what it usually means here.
     *
     * `outboxLagMs` is the age of the oldest unpublished message, and a restored
     * database is by construction older than `OUTBOX_RELAY_MAX_LAG_MS` (five
     * minutes by default). Any message that was unpublished when the dump was
     * taken — one written moments before it, one in backoff — comes back with
     * that age, so the lag right after a cutover is the AGE OF THE BACKUP. Worse,
     * it cannot recover while the check is being made: `RESTARTING` still
     * quiesces, so the relay is idle and the lag can only grow.
     *
     * Left in, this reports `recovery.readiness_failed` on a successful restore
     * of any backup older than five minutes — which is every backup — after the
     * renames, with a CRITICAL event, on an installation that is in fact serving.
     * A false failure at that exact point is the most dangerous wrong answer this
     * design can give: an operator reading it will try to undo a restore that
     * worked.
     *
     * The other three probes are what "can this installation serve?" means here:
     * the database answers, Redis answers, and the restored schema matches this
     * release's migration journal. Lag is a freshness metric, and freshness is
     * exactly what a restore is not claiming.
     */
    readiness: async () => {
      const { dependencies } = await readiness.run();
      const blocking = dependencies.filter((dependency) => dependency.name !== 'outbox');
      return { degraded: blocking.some(blocksReadiness) };
    },
    legacyMigrationActive: async () => (await legacyNxpkgImports.committedImportId()) !== null,
    // Phase 7 (H1): the Mirza imports a restored database carried are closed at the cutover.
    supersedeLegacyImports: (cutoverAt) =>
      legacyNxpkgImports.supersedeBefore({ before: cutoverAt, now: clock.now() }),
    clock,
    opsLog,
    scope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    leaseOwner,
    tickIntervalMs: config.RECOVERY_TICK_MS,
    tenantGuard: installationTenantGuard,
    logger,
  });

  /*
   * The same predicate the write gate and the operator's button read, from the
   * same row. Named once so the scheduler, the CLI and the housekeeping ask the
   * identical question: a second way to ask would eventually give a third answer.
   */
  const recoveryQuiesced = async (): Promise<boolean> => {
    const lock = await recoveryRequests.installationLock();
    return lock !== null && lock.quiescing;
  };
  /*
   * Phase 6A PR-2: the server's disk, memory and worker lag, told to the OWNER only. The
   * volumes are this role's root (the host's disk under an overlay) and the backup
   * directory; the lag is the outbox's oldest unpublished age.
   */
  const capacityMonitorLoop = new CapacityMonitorLoop(
    new CapacityMonitor({
      probe: systemProbe,
      ownerOpsLog,
      limits: capacityResolver,
      installationTenantId: () => installationTenantId,
      diskPaths: ['/', config.BACKUP_WORK_DIR],
      workerLagMs: async () => relay.lagMs(),
    }),
    {
      intervalMs: CAPACITY_MONITOR_INTERVAL_MS,
      now: () => clock.now().getTime(),
      quiesced: recoveryQuiesced,
      logger,
    },
  );
  /*
   * Mirza `.nxpkg` importer — Fresh Migration. The service in every role (the API serves the
   * Web Admin), the executor STARTED only by `main.migration.ts`.
   *
   * PORTS: all real. `NxpkgMigrationAdapters` is the verifier, the runner (the EXISTING
   * importer through the CLI's own `runMode`), the fresh-target guard and the history ingest;
   * `PipelineBackupPort` is the standard backup after the import, quiesce honoured.
   */
  const migrationWorkspaces = new FilesystemMigrationWorkspaces(config.LEGACY_MIGRATION_WORK_DIR);
  const legacyMigration = new LegacyMigrationService({
    installationTenantId: () => installationTenantId,
    repository: legacyNxpkgImports,
    workspaces: migrationWorkspaces,
    cipher,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    clock,
    ids,
    enabled: config.LEGACY_MIGRATION_ENABLED,
    maxUploadBytes: config.LEGACY_MIGRATION_UPLOAD_MAX_BYTES,
    productionLikeTarget: productionLikeDatabase(config.DATABASE_URL, config.NODE_ENV),
    targetAcknowledgement: (tenantId) => {
      const target = databaseTarget(config.DATABASE_URL);
      return target !== null && productionLikeDatabase(config.DATABASE_URL, config.NODE_ENV)
        ? targetAcknowledgement(target, tenantId)
        : null;
    },
    // Phase 7: the restore page's approval records the owner's cutover approval too, and is
    // refused while a disaster recovery holds the installation.
    cutover: () => legacyCutover,
    // Serialised with a restore's confirmation on one lock, then read in this transaction (M1).
    recoveryActive: async (tx) => {
      await takeRestoreExclusionLock(tx);
      return (await recoveryRequests.installationLock(tx)) !== null;
    },
    logger,
  });
  const nxpkgMigration = new NxpkgMigrationAdapters({
    db: database.db,
    // Resolved at call time: both are members of the container built below.
    // RICKPANEL_INVENTORY_PAGE_SIZE (2000, the reader's maximum): paced at one request a
    // second, a walk of ~14 000 accounts is 7 pages instead of 138; the inventory client's
    // response cap is sized for it (`inventoryHttp`) and each read reports its largest page.
    // The walk still fails closed on any change (DRY_RUN_MISMATCH). The read is TARGETED: a panel that moved
    // while read (Mirza still selling) has each backup username decided on its own evidence
    // (`inventory-resolution.ts`) instead of repeated double walks, so INVENTORY_READ_ATTEMPTS
    // does not apply to it; what stays undecided blocks approval. All of it inside the panel's
    // read gate, on one login.
    importer: (signal) =>
      container.legacyImporter({
        inventoryPageSize: config.RICKPANEL_INVENTORY_PAGE_SIZE,
        inventoryAttempts: INVENTORY_READ_ATTEMPTS,
        // A live panel (Mirza still selling) is decided per backup username, not left whole.
        inventoryTargeted: true,
        ...(signal === undefined ? {} : { inventorySignal: signal }),
      }),
    history: () => container.legacyHistoryIngest,
    cutover: () => container.legacyCutover,
    // v0.9.7: the apply's own balance reconciliation reads the wallets read-only, here.
    nexaCutoverState: (tenantId) =>
      readNexaCutoverState(database, {
        tenantSlug: null,
        tenantId,
        statementTimeoutMs: 600_000,
      }),
    uow,
    target: databaseTarget(config.DATABASE_URL),
    // THIS process's environment, as the CLI reads its own: the acknowledgement is a server
    // operator's act, never a value from the database or a request.
    guardEnv: () => ({
      NODE_ENV: config.NODE_ENV,
      [TARGET_ACK_ENV]: process.env[TARGET_ACK_ENV],
    }),
    logger,
  });
  // The one-time Mirza import's MATERIALIZE phase: its steps run in this order.
  const legacyMaterialize = new LegacyMaterializeService(
    [
      new CustomerSourceStep({
        marker: new DrizzleCustomerSourceMarker(),
        uow,
        scopeActivity: tenants,
      }),
      legacyMaterializeCatalog.products,
      legacyMaterializeCatalog.resellers,
      legacyMaterializeCatalog.discounts,
      legacyMaterializeHistory.payments,
      legacyMaterializeHistory.walletHistory,
      legacyMaterializeHistory.tickets,
      legacyMaterializeHistory.referrals,
      // Every invoice the importer did not adopt: an ended (TERMINATED) service and its order.
      legacyEndedServices,
      // After the discounts and the invoice orders it links to.
      legacyMaterializeHistory.discountUsage,
    ],
    logger,
  );
  const legacyMaterializePort = new LegacyMaterializePort(legacyMaterialize, () => clock.now());
  const legacyBotLinkPort = new LegacyBotLinkPort(customerBotLink);
  const migrationExecutor = new LegacyMigrationExecutor({
    installationTenantId: () => installationTenantId,
    materialize: legacyMaterializePort,
    botLink: legacyBotLinkPort,
    repository: legacyNxpkgImports,
    workspaces: migrationWorkspaces,
    cipher,
    verifier: nxpkgMigration,
    runner: nxpkgMigration,
    freshTarget: nxpkgMigration,
    history: nxpkgMigration,
    backup: new PipelineBackupPort(backup, recoveryQuiesced),
    // Phase 7: never started while a recovery is confirmed and unfinished; the apply runs as
    // the import's own writer, the one writer its APPLYING freeze lets through.
    recoveryActive: async () => (await recoveryRequests.installationLock()) !== null,
    latestCutoverAt: () => recoveryRequests.latestCutoverAt(),
    asImportWriter: runAsLegacyMigration,
    clock,
    correlation: () => newCorrelationId(ids.uuid()),
    leaseOwner,
    tickIntervalMs: config.LEGACY_MIGRATION_TICK_MS,
    enabled: config.LEGACY_MIGRATION_ENABLED,
    retainPackage: config.LEGACY_MIGRATION_RETAIN_PACKAGE,
    keyIdleMs: config.LEGACY_MIGRATION_KEY_IDLE_MS,
    ...(leaseDatabase === null
      ? {}
      : { leases: new DrizzleLegacyNxpkgImportRepository(leaseDatabase.db) }),
    isTransientFailure: isTransientDatabaseFailure,
    // SFR A2: the heap the import role runs in, so a dry run that dies of memory says so.
    heapProbe: () => {
      const heap = getHeapStatistics();
      return { usedBytes: heap.used_heap_size, limitBytes: heap.heap_size_limit };
    },
    logger,
  });
  const backupScheduler = new BackupScheduler({
    heavyJobs,
    installationTenantId: () => installationTenantId,
    service: backup,
    runs: backupRuns,
    quiesced: recoveryQuiesced,
    clock,
    schedule: () => backupSchedule.effective(),
    tickIntervalMs: config.BACKUP_TICK_MS,
    // A run in flight is alive while its lease heartbeat is — the same rule that decides
    // when another process may reclaim it as abandoned.
    runHeartbeatAt: () => backup.leaseHeartbeatAt(),
    runStaleAfterMs: BACKUP_LEASE_STALE_AFTER_MS,
    // Every tick closes a run whose process died, not only the next backup's start.
    reclaimAbandoned: () => backup.reclaimAbandoned(),
    logger,
  });

  // Phase 6B PR-3: the open data export — requests from the two doors, and the worker's loop
  // that makes each ZIP through the heavy-job queue.
  const { dataExport, dataExportRunner } = buildDataExport({
    database,
    db: database.db,
    workDir: config.BACKUP_WORK_DIR,
    leaseOwner,
    uow,
    guard,
    audit,
    opsLog,
    sessions,
    idempotency,
    scopeActivity: tenants,
    hostedBots: hostingRepository,
    section: hostingSection,
    owner: hostingOwner,
    heavyJobs,
    clock,
    ids,
    installationTenantId: () => installationTenantId,
    logger,
  });

  /*
   * Backup housekeeping (E5): archive retention, the plaintext-debris sweep, and
   * the disk-space and overdue conditions. In the worker, beside the scheduler,
   * asking the scheduler's own quiesce predicate and schedule policy.
   */
  const backupHousekeeping = new BackupHousekeeping({
    runs: backupRuns,
    debris: backupVolume,
    clock,
    opsLog,
    scope: () =>
      installationTenantId === null
        ? null
        : { tenantId: installationTenantId, botInstanceId: null },
    conditionOpen: backupConditionOpen,
    quiesced: recoveryQuiesced,
    leftoverExists: async (leftover) => {
      if (leftover.startsWith('/')) {
        return stat(leftover).then(
          () => true,
          (error: unknown) => (error as { code?: unknown }).code !== 'ENOENT',
        );
      }
      if (/^nexa_[a-z0-9_]+$/.test(leftover)) return backupRuns.databaseExists(leftover);
      return false;
    },
    schedule: () => backupSchedule.effective(),
    waiting: () => backupScheduler.waiting(),
    retention: async () => {
      // The registry's defaults apply when nothing is stored, and with no tenant
      // provisioned yet; the resolver validates a stored value against the schema.
      const scope =
        installationTenantId === null
          ? null
          : { tenantId: installationTenantId, botInstanceId: null };
      if (scope === null) {
        return {
          keepCount: BACKUP_ARCHIVE_KEEP_COUNT_DEFAULT,
          keepDays: BACKUP_ARCHIVE_KEEP_DAYS_DEFAULT,
        };
      }
      return {
        keepCount: await settingsResolver.valueOf<number>(
          scope,
          BACKUP_ARCHIVE_RETENTION_SETTING_KEYS.keepCount,
        ),
        keepDays: await settingsResolver.valueOf<number>(
          scope,
          BACKUP_ARCHIVE_RETENTION_SETTING_KEYS.keepDays,
        ),
      };
    },
    // E4: how many fully delivered local copies stay (default 1; 0 allowed).
    localCopies: async () =>
      installationTenantId === null
        ? BACKUP_LOCAL_COPIES_DEFAULT
        : settingsResolver.valueOf<number>(
            { tenantId: installationTenantId, botInstanceId: null },
            BACKUP_LOCAL_COPIES_SETTING_KEY,
          ),
    // Owner 2026-11-11: off, the host keeps no copy of a backup the group holds in full. Read
    // on the INSTALLATION tenant only; a hosted tenant's value changes nothing here.
    keepOnHost: async () =>
      installationTenantId === null
        ? BACKUP_ARCHIVE_KEEP_ON_HOST_DEFAULT
        : settingsResolver.valueOf<boolean>(
            { tenantId: installationTenantId, botInstanceId: null },
            BACKUP_ARCHIVE_KEEP_ON_HOST_SETTING_KEY,
          ),
    protectedByRecovery: () => recoveryRequests.backupIdsInUse(),
    // Longer than any dump plus any restore can take, plus the lease window: a
    // file untouched for that long has no live writer.
    plaintextGraceMs: Math.max(
      24 * 3_600_000,
      config.BACKUP_DUMP_TIMEOUT_MS +
        config.BACKUP_RESTORE_TIMEOUT_MS +
        BACKUP_LEASE_STALE_AFTER_MS,
    ),
    diskFloorBytes: BACKUP_DISK_FLOOR_BYTES,
    tickIntervalMs: 15 * 60_000,
    initialDelayMs: 90_000,
    logger,
  });

  /**
   * The reminder configuration seam, named so BOTH surfaces and the test can hold it.
   *
   * Both halves go through the SAME application services the Web Admin uses, so the
   * two surfaces cannot drift: `list` charges `settings.view` — the key flags are
   * read under too, see `FeatureFlagsService.FEATURES_VIEW` —
   * `set` charges `settings.edit` and runs `ReminderThresholdsGuard` inside its own
   * transaction. Nothing here re-implements a rule, and nothing here is authorized by
   * holding the port — every call still takes the caller's actor.
   *
   * A named const rather than an inline literal on `BotRuntime`, because an
   * integration test that asserts "both surfaces obey one path" has to be able to
   * read the bot's path, and reading it through a hand-built copy would assert
   * nothing about the one the bot actually uses.
   */
  const reminderConfig: BotRuntimeDeps['reminderConfig'] = {
    read: async (scope, actor) => {
      const [values, flags] = await Promise.all([
        settingsService.list(scope, actor),
        featureFlags.list(scope, actor),
      ]);
      const number = (key: string, fallback: number): number => {
        const found = values.find((one) => one.key === key);
        return typeof found?.value === 'number' ? found.value : fallback;
      };
      const on = (key: string, fallback: boolean): boolean =>
        flags.find((one) => one.key === key)?.enabled ?? fallback;
      return {
        expiryEnabled: on('service_expiry_reminders', SERVICE_REMINDER_DEFAULTS.expiryEnabled),
        expiredNoticeEnabled: on(
          'service_expired_notice',
          SERVICE_REMINDER_DEFAULTS.expiredNoticeEnabled,
        ),
        expiryDayEnabled: on(
          'service_expiry_day_reminder',
          SERVICE_REMINDER_DEFAULTS.expiryDayEnabled,
        ),
        usageEnabled: on('service_usage_reminders', SERVICE_REMINDER_DEFAULTS.usageEnabled),
        expiryEarlyDays: number(
          'reminders.expiry_early_days',
          SERVICE_REMINDER_DEFAULTS.expiryEarlyDays,
        ),
        expiryFirstDays: number(
          'reminders.expiry_first_days',
          SERVICE_REMINDER_DEFAULTS.expiryFirstDays,
        ),
        expirySecondDays: number(
          'reminders.expiry_second_days',
          SERVICE_REMINDER_DEFAULTS.expirySecondDays,
        ),
        usageFirstPercent: number(
          'reminders.usage_first_percent',
          SERVICE_REMINDER_DEFAULTS.usageFirstPercent,
        ),
        usageSecondPercent: number(
          'reminders.usage_second_percent',
          SERVICE_REMINDER_DEFAULTS.usageSecondPercent,
        ),
        usageFinalPercent: number(
          'reminders.usage_final_percent',
          SERVICE_REMINDER_DEFAULTS.usageFinalPercent,
        ),
      };
    },
    write: async (scope, actor, key, value, idempotencyKey) => {
      try {
        await settingsService.set(scope, actor, {
          idempotencyKey,
          key,
          value,
          expectedVersion: null,
        });
        return { ok: true };
      } catch (error: unknown) {
        /*
         * ONLY the combination refusal becomes a value.
         *
         * `INVALID_VALUE` is what `ReminderThresholdsGuard` raises, and its message
         * is the Persian sentence an operator has to read. Everything else — a
         * denial, a stopped tenant, a lost connection — rethrows and is handled the
         * way it is everywhere else, because swallowing those would report a write
         * that did not happen as one that did, which is `SOURCE_BUG-002` exactly.
         */
        if (isNexaError(error) && error.code === CONTROL_ERROR_CODES.INVALID_VALUE) {
          return { ok: false, reason: error.message };
        }
        throw error;
      }
    },
  };

  /**
   * The importer's read-only RickPanel inventory port (GETs and the token exchange; it has
   * no method that could send anything else). The importer reads through it, and so does
   * the rehearsal's P4 panel-state walk — which is why it is built here, outside the
   * application service, with no write path of its own.
   */
  // One migration read of a panel at a time in the whole installation (a session advisory
  // lock per panel origin, on a connection of its own for the length of the read).
  const panelReadGate = new PgPanelReadGate(config.DATABASE_URL);
  const legacyInventory = (options: LegacyInventoryOptions = {}) =>
    new RickpanelInventorySource(
      {
        panel: async (scope, panelId) => {
          const view = await panelRepository.find(scope, panelId);
          return view === null
            ? null
            : {
                baseUrl: view.panel.baseUrl,
                providerType: view.panel.providerType,
                ...panelAuthenticationScope(scope, view),
              };
        },
        credentials: (scope, panelId, expectedBaseUrl) =>
          panelCredentials.read(scope, panelId, expectedBaseUrl),
        http: (baseUrl, tenantId) => inventoryHttp.forBase(baseUrl, { tenantId }),
      },
      {
        ...(options.inventoryPageSize === undefined ? {} : { pageSize: options.inventoryPageSize }),
        ...(options.inventoryAttempts === undefined ? {} : { attempts: options.inventoryAttempts }),
        ...(options.inventorySleep === undefined ? {} : { sleep: options.inventorySleep }),
        ...(options.inventorySignal === undefined ? {} : { signal: options.inventorySignal }),
        // Every read of a panel — Web Admin, CLI, rehearsal — paced and queued installation-wide.
        requestIntervalMs:
          options.inventoryRequestIntervalMs ?? config.RICKPANEL_INVENTORY_REQUEST_INTERVAL_MS,
        gate: panelReadGate,
        authentication: providerSessions,
        ...(options.inventoryBeforeRequest === undefined
          ? {}
          : { beforeRequest: options.inventoryBeforeRequest }),
        // The list route can repair missing proxy rows. After a transport ambiguity the
        // background lane waits for its next cycle instead of replaying that request.
        ...(options.inventoryBackground === true ? { policy: { maxRetries: 0 } } : {}),
        ...(options.inventoryTargeted === true ? { targeted: true } : {}),
      },
      () => clock.now(),
    );

  const rickpanelUsageLoop = bulkRickpanelUsage
    ? new RickpanelUsageLoop({
        scope: tenantFanOut.pass('rickpanel_usage', { budgetMs: 10_000 }),
        claimCadence: async (scope, panelId, intervalMs) =>
          (await providerSessionRedis.set(
            `nexa:rickpanel-usage:v1:${scope.tenantId}:${panelId}`,
            'scheduled',
            'PX',
            intervalMs,
            'NX',
          )) === 'OK',
        startCycle: (tenantId, limitMs) => providerDiagnostics.startCycle(tenantId, limitMs),
        clock,
        uow,
        scopeActivity: tenants,
        panels: panelRepository,
        usage: new DrizzleRickpanelUsageRepository(),
        charts: usageSnapshotService,
        inventory: {
          scan: (scope, panelId, scan) =>
            legacyInventory({
              inventorySignal: scan.signal,
              inventoryBackground: true,
              inventoryBeforeRequest: async (assertReady) => {
                for (;;) {
                  assertReady();
                  const budget = await uow.run(scope, (tx) =>
                    panelRepository.takeProbeBudget(
                      scope,
                      probeCore.probeBudget,
                      clock.now(),
                      tx,
                      usageSyncBackgroundReserve,
                    ),
                  );
                  if (budget.permitted) break;
                  await abortableSleep(Math.max(1, budget.retryAfterMs), scan.signal);
                }
                // A waited request must use the current tenant and credential revision.
                await scan.beforePage();
              },
            }).withReadSession(scope, panelId, async ({ target, http }) => {
              if (target.authenticationScope?.credentialRevision !== scan.credentialRevision) {
                return null;
              }
              return walkRickpanelUsage(
                target,
                http,
                Math.max(200, config.RICKPANEL_INVENTORY_PAGE_SIZE),
                scan.beforePage,
                scan.record,
              );
            }),
        },
        intervalMinutes: (scope) =>
          settingsResolver.valueOf(scope, 'provisioning.usage_sync_minutes'),
        logger,
      })
    : null;

  /*
   * Round 9, C5: the mini app. Every service it calls is an instance built above for the
   * bot and the Web Admin; what is new is only its sessions, its receipt upload and its
   * request budget.
   */
  const miniAppProductDisplay = {
    displayFor: async (scope: TenantContext, productId: ProductId | null) => {
      if (productId === null) return null;
      const product = await productRepository.findById(scope, productId);
      return product === null ? null : { ...product.display, description: product.description };
    },
  };
  const miniAppSessions = new MiniAppSessionService({
    growth: growthRecorder,
    bots: botInstances,
    tenants,
    features: featureFlagResolver,
    settings: settingsResolver,
    customers: customerService,
    customerRecords: customerRepository,
    sessions: new DrizzleMiniAppSessionRepository(database.db),
    shopUrlFor: async (scope, botId) => {
      const origin = await publicOrigins.originForBot(scope, botId);
      return origin === null ? null : `${origin}${miniAppShopPath(botId)}`;
    },
    membership: channelMembership,
    terms: termsAcceptanceService,
    // R10 D5 (a): the bot's /start captcha, as a gate the mini app holds too.
    captcha: startCaptchaService,
    // NEXA v095 PR-4 A: the bot-wide phone gate, the same switch the bot reads.
    phoneGate: phoneVerificationService,
    telegramAdmins,
    uow,
    scopeActivity: tenants,
    audit,
    clock,
    ids,
  });
  /*
   * R10 B1: the ONE checkout both customer surfaces call — the bot's runtime and the mini
   * app are handed this same instance — so the confirm lane, the routes an order offers, the
   * wallet pre-check and the gateway a tap may start cannot drift between them again.
   */
  const checkoutService = new CheckoutService({
    orders: orderService,
    commercial: commercialActionService,
    wallet: walletService,
    routes: paymentGatewayService,
    payments: paymentService,
    screens: customerScreens,
  });
  // PR-4: the reseller web panel.
  const resellerWebRepository = new DrizzleResellerWebRepository(database.db);
  const hostedActivationReader = new DrizzleHostedActivationRepository(database.db);
  const resellerWebAccess = new ResellerWebAccessService({
    repository: resellerWebRepository,
    resellers: resellerService,
    customers: customerRepository,
    features: featureFlagResolver,
    guard,
    audit,
    uow,
    scopeActivity: tenants,
    notifier: customerNotifier,
    cipher,
    qr: new PngQrCodeEncoder(),
    clock,
    ids,
    /*
     * The tenant's own web address: the installation's admin origin, or a hosted tenant's
     * domain once its DNS and TLS are verified. Only `https://` — the link travels as a
     * Telegram URL button, which carries nothing else.
     */
    webOrigin: async (scope) => {
      const installation = installationTenantId;
      if (installation === null) return null;
      if (scope.tenantId === installation) {
        const origin = config.WEB_ADMIN_ORIGINS[0] ?? null;
        return origin !== null && origin.startsWith('https://') ? origin : null;
      }
      const activation = await hostedActivationReader.find(
        { tenantId: installation, botInstanceId: null },
        scope.tenantId,
      );
      if (
        activation === null ||
        activation.domain === null ||
        activation.dnsVerifiedAt === null ||
        activation.tlsVerifiedAt === null
      ) {
        return null;
      }
      return `https://${activation.domain}`;
    },
  });
  const resellerWebServices = new ResellerWebServicesService({
    provisioning: provisioningService,
    delivery: deliveryService,
    files: subscriptionFileService,
    commercial: commercialActionService,
    titlesOf: (scope, orderIds) => serviceRepository.purchaseTitles(scope, orderIds),
    repository: resellerWebRepository,
    audit,
    uow,
    clock,
    ids,
    // PR-5: the clients book's labels (built below; read only once a request arrives).
    clients: { labelsOf: (context) => resellerWebClients.labelsOf(context) },
  });
  // PR-5: the selling half.
  const resellerSellingRepository = new DrizzleResellerSellingRepository(database.db);
  const resellerWebPurchases = new ResellerWebPurchaseService({
    orders: orderService,
    custom: customServiceFlowService,
    checkout: checkoutService,
    wallet: walletRepository,
    listPriceOf: async (scope, productId) =>
      (await productRepository.findById(scope, productId as never))?.price ?? null,
    services: serviceRepository,
    provisioning: provisioningService,
    delivery: deliveryService,
    files: subscriptionFileService,
    repository: resellerSellingRepository,
    audit,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const resellerPresentation = new CachedTenantPresentationReader(tenants, clock);
  const resellerWebClients: ResellerWebClientsService = new ResellerWebClientsService({
    repository: resellerSellingRepository,
    services: resellerWebServices,
    purchases: resellerWebPurchases,
    autoRenew: serviceAutoRenewService,
    commercial: commercialActionService,
    orders: orderService,
    checkout: checkoutService,
    wallet: walletRepository,
    audit,
    uow,
    scopeActivity: tenants,
    clock,
    ids,
  });
  const resellerWeb = {
    access: resellerWebAccess,
    purchases: resellerWebPurchases,
    clients: resellerWebClients,
    dailyReports: resellerWebDailyReports,
    trials: new ResellerWebTrialsService({
      trials: trialService,
      settings: settingsResolver,
      trialEnabled: async (scope, panelId) =>
        (await panelTrialConfigRepository.find(scope, panelId as never))?.enabled === true,
      count: (scope, customerId, window) =>
        trialGrantRepository.countResellerTrials(scope, customerId, window),
      today: async (scope) => {
        const presentation = await resellerPresentation.presentationFor(scope);
        const { current } = resolveReportPeriod({ range: 'TODAY' }, clock.now(), presentation);
        return { from: current.start, to: current.end };
      },
      guard,
      audit,
    }),
    tierProgress: new ResellerWebTierProgressService({
      repository: resellerSellingRepository,
      tiers: resellerRepository,
      promotion: resellerTierProgression,
      features: featureFlagResolver,
      sales: new DrizzleReportingRepository(database.db),
      periods: new TenantMonthlyPeriods(),
      presentation: resellerPresentation,
      guard,
      audit,
      uow,
      scopeActivity: tenants,
      clock,
    }),
    loginLimiter: new ResellerWebLoginRateLimiter({
      // The mini app's store under its own subject key: no second Redis connection to close.
      counter: miniAppCounter,
      clock,
      ids,
    }),
    services: resellerWebServices,
    dashboard: new ResellerWebDashboardService({
      wallet: walletService,
      services: resellerWebServices,
      products: productService,
      sales: new DrizzleReportingRepository(database.db),
      periods: new TenantMonthlyPeriods(),
      presentation: new CachedTenantPresentationReader(tenants, clock),
      clock,
    }),
  };
  const digitalShop = new DigitalShopService({
    digitalRate,
    repository: new DrizzleDigitalShopRepository(database.db),
    resellerTier: async (scope, customerId) =>
      (await resellerService.standing(scope, customerId, undefined))?.tier.id ?? null,
    enabled: canShopDigitally,
    cipher: credentialCipher,
    audit,
    uow,
    clock,
  });
  const digitalWarrantyTickets = new DigitalWarrantyTicketService({
    orders: new DrizzleOrderWarrantyReader(database.db),
    tickets: ticketService,
    categories: ticketCategoryService,
    render: (scope, key, values) => templateResolver.render(scope, key, values ?? {}),
    clock,
  });
  const digitalReceiptUploader = new TelegramReceiptUploader({
    bots: botInstances,
    apiBaseUrl: config.TELEGRAM_API_BASE_URL,
    timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
    logger,
  });
  const digitalReceiptUploads = new MiniAppReceiptService({
    payments: digitalPaymentService,
    receipts: digitalReceiptService,
    uploader: digitalReceiptUploader,
    idempotency,
  });
  const digitalProviderReceipts = new DigitalProviderReceiptService({
    captures: digitalReceiptCaptures,
    uploader: digitalReceiptUploader,
    idempotency,
  });
  /** The Mini App's in-place Stars invoice, for a digital order instead of a VPN one. */
  const digitalStarsPayments: Pick<PaymentRepository, 'findById'> = new DrizzlePaymentRepository(
    database.db,
    'DIGITAL_STARS',
  );
  const digitalStarsAttempts = {
    attemptFor: async (
      scope: TenantContext,
      customerId: UserId,
      paymentId: string,
    ): Promise<GatewayAttemptView | null> => {
      const payment = await digitalStarsPayments.findById(scope, paymentId as PaymentId);
      if (payment?.customerId !== customerId) return null;
      const invoice = await gatewayInvoiceRepository.findByPayment(scope, payment.id);
      return invoice === null ? null : { payment, invoice };
    },
  };
  const digitalStarsInvoice = new MiniAppStarsInvoiceService({
    features: featureFlagResolver,
    attempts: {
      // Whether this attempt may be charged now is the Stars lane's own rule, asked every time.
      attemptFor: async (scope, customerId, paymentId) => {
        const attempt = await digitalStarsAttempts.attemptFor(scope, customerId, paymentId);
        return attempt !== null && (await digitalStars.maySend(scope, attempt.invoice))
          ? attempt
          : null;
      },
    },
    orders: {
      orderForCustomer: async (scope, _actor, { customerId, orderId }) => {
        const { order } = await digitalShop.order(scope, customerId, orderId);
        return { state: order.state, totals: { total: money(1n, 'IRT') } } as never;
      },
    },
    checkout: {
      // Decided above, for the attempt itself.
      gatewayRouteFor: () => Promise.resolve('TELEGRAM_STARS'),
    },
    links: new TelegramStarsInvoiceLinkCreator({
      bots: {
        tokenForBotInstance: (scope, botInstanceId) =>
          botInstances.tokenForBotInstance(scope, botInstanceId),
      },
      presentation: starsInvoicePresentation,
      apiBaseUrl: config.TELEGRAM_API_BASE_URL,
      timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
    }),
    idempotency,
    scopeActivity: tenants,
    guard,
    uow,
    audit,
    opsLog,
    sessions,
    clock,
    logger,
  });
  const miniApp: MiniAppSurfaceDeps = {
    async paymentMethodAppearancesFor(scope) {
      try {
        return await settingsResolver.valueOf<PaymentMethodAppearances>(
          scope,
          'bot.payment_method_appearance',
        );
      } catch {
        logger.warn({ tenantId: scope.tenantId }, 'Could not read payment button appearance');
        return {};
      }
    },
    renewals: new MiniAppRenewalReceiptService(renewalFacts),
    sessions: miniAppSessions,
    rateLimit: new MiniAppRateLimiter({ counter: miniAppCounter, clock, ids }),
    receipts: new MiniAppReceiptService({
      payments: paymentService,
      receipts: receiptService,
      uploader: new TelegramReceiptUploader({
        bots: botInstances,
        apiBaseUrl: config.TELEGRAM_API_BASE_URL,
        timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
        logger,
      }),
      idempotency,
    }),
    notificationCentre: new NotificationCentreService({
      repository: new DrizzleNotificationCentreRepository(database.db),
      features: featureFlagResolver,
      guard,
      audit,
      opsLog,
      sessions,
      scopeActivity: tenants,
      uow,
      idempotency,
      clock,
    }),
    // R10 B1: the checkout the bot is handed too — one instance, one set of rules.
    checkout: checkoutService,
    // R11 B5: the Stars invoice link of an order attempt, for `openInvoice` in the mini app.
    starsInvoice: new MiniAppStarsInvoiceService({
      features: featureFlagResolver,
      attempts: gatewayPayments,
      orders: orderService,
      checkout: checkoutService,
      links: new TelegramStarsInvoiceLinkCreator({
        bots: {
          tokenForBotInstance: (scope, botInstanceId) =>
            botInstances.tokenForBotInstance(scope, botInstanceId),
        },
        presentation: starsInvoicePresentation,
        apiBaseUrl: config.TELEGRAM_API_BASE_URL,
        timeoutMs: config.NOTIFICATION_SEND_TIMEOUT_MS,
      }),
      idempotency,
      scopeActivity: tenants,
      guard,
      uow,
      audit,
      opsLog,
      sessions,
      clock,
      logger,
    }),
    topup: walletTopupFlow,
    productDisplay: miniAppProductDisplay,
    purchaseTitle,
    purchaseTitles: (scope, orderIds) => serviceRepository.purchaseTitles(scope, orderIds),
    tutorialText: (scope, key) => templateResolver.render(scope, key, {}),
  };

  const serviceRefresh = new ServiceRefreshService({
    services: provisioningService,
    rows: serviceRepository,
    panels: panelRepository,
    credentials: panelCredentials,
    adapters: (providerType) => providerServiceAdapter(providerType, providerSessions),
    implementedProviderTypes: SERVICE_PROVIDER_TYPES,
    http: panelHttp,
    urlPolicy,
    probeBudget: probeCore.probeBudget,
    // Pre-support A2: a card being opened reads above the background floor, never from it.
    backgroundBudgetReserve: usageSyncBackgroundReserve,
    guard,
    scopeActivity: tenants,
    usageSnapshots: usageSnapshotService,
    panelPolicy: panelPolicyReader,
    uow,
    clock,
    // A read is a log-in and a look-up, each bounded by the client's timeout; three
    // of them plus a margin is comfortably longer than any read that is still alive.
    inFlightMs: 3 * config.PANEL_HTTP_TIMEOUT_MS + 30_000,
    // Track 3 §1: the live check on opening a card — its verdicts and its client.
    opsEvents: opsLog,
    conditions: new DrizzleOperationalConditionReader(database.db),
    liveHttp: panelLiveHttp,
  });

  const container: Container = {
    config,
    logger,
    clock,
    ids,
    /*
     * Exposed so a test that constructs a service directly — because the
     * container's own loop resolves one tenant and the test drives two — can
     * hand it the SAME gate production uses rather than a stand-in that agrees
     * with nothing.
     */
    panelSales: panelSalesGate,
    panelCapacity,
    cipher,
    translator,
    database,
    redis,
    uow,
    tenants,
    botInstances,
    outbox,
    relay,
    readiness,
    throttleSweeper,
    sessionSweeper,
    backupRunSweeper,
    recoveryRequestSweeper,
    outboxRetentionSweeper,
    idempotencyRetentionSweeper,
    notificationTextRetentionSweeper,
    ticketReplyFileSweeper,
    directMessageFileSweeper,
    paymentExpiryLoop,
    gatewayPayments,
    tonPaysV2CallbackIngress,
    tonPaysV2Customer,
    gatewayReceiptCaptures,
    gatewayPaymentLoop,
    digitalPaymentService,
    digitalGatewayPayments,
    digitalGatewayPaymentLoop,
    digitalReceipts: digitalReceiptService,
    digitalTonPaysV2Callback,
    digitalShop,
    digitalStarsAttempts,
    digitalStarsInvoice,
    digitalReceiptUploads,
    digitalProviderReceipts,
    digitalRefundDesk,
    digitalSubscriptions,
    digitalWarrantyTickets,
    digitalWebCheckout,
    digitalRefundOperator,
    manualFulfillment,
    supplierPurchases,
    supplierRehearsal,
    supplierRehearsalLoop,
    digitalRefundReconciliationLoop,
    fx: fxService,
    fxRefreshLoop,
    starsPayments,
    /** The sweep itself, so a test runs one pass instead of starting a timer. */
    paymentExpirySweep,
    usernameLane,
    usernameNamespace: serviceUsernameRepository,
    serviceReminderLoop,
    nightlyReportLoop,
    supportSessionOutcomeLoop,
    serviceReminderSweep,
    customerReminderLoop,
    pendingPaymentReminderSweep,
    walletLowBalanceSweep,
    customerNotificationLoop,
    telegramMessageState,
    wizardScreens,
    telegramMessageRetentionLoop,
    customerNotifications: customerNotificationRepository,
    reminderQuietHours,
    automatedNoticesPaused,
    audit,
    opsLog,
    opsLogWriter,
    idempotency,
    guard,
    hasher,
    admins,
    roles,
    sessions,
    loginThrottle,
    auth,
    ownerAlerts,
    adminManagement,
    accountSecurity,
    secondFactors,
    loginChallenges,
    telegramAdmins,
    bootstrapOwner,
    bootstrapBot,
    get installationTenantId() {
      return installationTenantId;
    },
    capacityLimits,
    capacityResolver,
    hostingSection,
    dataExport,
    dataExportRunner,
    hosting,
    hostedActivation,
    hostedOwnerActivation,
    hostingEnter,
    hostedBotExpiry,
    resellerBots,
    resellerBotFees,
    botTurnGuard,
    heavyJobs,
    capacityMonitorLoop,
    setInstallationTenant,
    installationTenantGuard,
    recordPing,
    customers: customerService,
    customerControls: customerControlService,
    customerCrm: customerCrmService,
    customerInsights: customerInsightService,
    customerPurchases: new CustomerPurchasesService({
      guard,
      customers: customerRepository,
      reader: customerPurchasesReader,
    }),
    customerAccountTransfers: customerAccountTransferService,
    customerDirectMessages: customerDirectMessageService,
    manualOrders: manualOrderService,
    vpnAttachmentPreview: new VpnAttachmentPreviewService({
      guard,
      customers: customerRepository,
      products: productRepository,
      claimed: (username) =>
        serviceRepository.ambiguousRickpanelUsername(
          systemContext('Check existing VPN account ownership before preview'),
          null,
          username,
        ),
      account: serviceRefresh,
      clock,
    }),
    vpnAttachments: new VpnAttachmentService({
      store: new DrizzleVpnAttachmentStore(),
      panels: panelRepository,
      products: productRepository,
      account: serviceRefresh,
      capacity: panelCapacity,
      reminders: serviceReminderSweep,
      settings: settingsResolver,
      secrets: serviceSecrets,
      guard,
      uow,
      audit,
      opsLog,
      sessions,
      scopeActivity: tenants,
      outbox,
      idempotency,
      clock,
      ids,
    }),
    customerServicesToggle: customerServicesToggleService,
    products: productService,
    legacyProducts: legacyProductService,
    legacyProductReviews: legacyProductReviewService,
    legacyInvoiceArchive: legacyInvoiceArchiveService,
    legacyHistoryIngest,
    legacyMaterializeCatalog,
    legacyHistoryRead,
    legacyRecordsRead,
    legacyMaterializeHistory,
    legacyMoneyHistory,
    productCategories: productCategoryService,
    digitalCatalog,
    serviceAddons: serviceAddonService,
    discounts: discountAdminService,
    cashbackRules: cashbackRuleAdminService,
    campaigns: campaignService,
    campaignScheduleLoop,
    customServiceAdmin: customServiceAdminService,
    customServiceFlow: customServiceFlowService,
    customerCaptures: customerCaptureService,
    subscriptionFiles: subscriptionFileService,
    serviceBlocks,
    serviceTransfers: serviceTransferService,
    serviceAutoRenew: serviceAutoRenewService,
    serviceAutoDelete: serviceAutoDeleteService,
    usageSnapshots: usageSnapshotService,
    tickets: ticketService,
    resellerRequests: resellerRequestService,
    ticketCategories: ticketCategoryService,
    pricingRead: pricingReadService,
    cashback: cashbackService,
    referrals: referralProgram,
    referralCommissions: referralCommissionService,
    referralsRead: referralReadService,
    referralReconciliation,
    referralFriends: referralFriendsService,
    reports: reportingService,
    operationsOverview,
    referralSignupGifts: referralSignupGiftService,
    startCaptcha: startCaptchaService,
    giftCards: giftCardAdminService,
    digitalInventory,
    digitalAdminOrders,
    giftCardRedemption: giftCardRedemptionService,
    giftCardSweepLoop,
    tenantMedia: tenantMediaService,
    miniAppAppearance,
    welcomeMessage,
    deliveryQrPreview,
    deliveryQr: deliveryQrRenderer,
    resellers: resellerService,
    resellersAdmin: resellerAdminService,
    resellerMinimums: resellerMinimumService,
    resellerTierProgression,
    commercialActions: commercialActionService,
    serviceLocations: serviceLocationAdminService,
    locationChanges: locationChangeService,
    trials: trialService,
    trialAdmin: trialAdminService,
    legacyTrials: legacyTrialEligibilityService,
    panelTrials,
    panelSettings,
    audience: audienceService,
    broadcasts: broadcastService,
    broadcastLoop,
    broadcastDispatcher,
    bulkOperations: bulkOperationService,
    bulkOperationProcessor,
    bulkOperationLoop,
    wallet: walletService,
    migrationOpeningBalance,
    legacyServiceReview,
    legacyCutover,
    legacyReviewQueue,
    customerBotLink,
    customerPrune,
    legacyMaterializePort,
    legacyBotLinkPort,
    legacyAdoption,
    legacyEndedServices,
    payments: paymentService,
    paymentAccounts: paymentAccountService,
    cardSwitch: cardSwitchService,
    botManagement,
    botMenu,
    luckyWheel,
    luckyWheelAdmin,
    luckyWheelAttention,
    luckyWheelEconomics,
    luckyWheelTest,
    costs: costService,
    expenses: expenseService,
    growth: growthService,
    growthRecorder,
    purchaseRecovery,
    addonRates: addonRateService,
    luckyWheelCopy,
    botMenuBuilder,
    customMenuButtons,
    customMenuRuntime,
    mainMenu: mainMenuLayout,
    botCommandSync,
    botCommandSyncLoop,
    commandMenu,
    paymentGateways: paymentGatewayService,
    digitalPayments,
    digitalCheckoutReview,
    digitalOrderConfirm,
    digitalOrderCancellation,
    tetraPay,
    refunds: refundService,
    serviceRefundRequests,
    serviceRefundDecisions,
    receiptDispositions: receiptDispositionService,
    paymentTimeline: paymentTimelineService,
    paymentOperations: paymentOperationsService,
    paymentAttention: paymentAttentionReader,
    gatewayHealth: gatewayHealthService,
    receiptCreditCaptures: receiptCreditCaptureService,
    receiptBlockCaptures: receiptBlockCaptureService,
    receiptRejectCaptures: receiptRejectCaptureService,
    receiptReviewPushes: receiptReviewPushRepository,
    receiptReviewPush,
    receiptReviewPushLoop,
    paymentGatewayProvisioning: paymentGatewayRepository,
    receipts: receiptService,
    receiptFiles,
    provisioning: provisioningService,
    serviceAdmin,
    globalSearch: new GlobalSearchService({
      guard,
      sources: {
        CUSTOMER: new ListBackedCustomerSource(customerService),
        ORDER: new ListBackedOrderSource(orderService),
        SERVICE: new ListBackedServiceSource(serviceAdmin),
        PAYMENT: new ListBackedPaymentSource(paymentService),
        TICKET: new ListBackedTicketSource(ticketService),
      },
    }),
    serviceGrants: serviceGrantService,
    provisioner,
    provisionerLoop,
    rickpanelUsageLoop,
    panelExchangeAllowanceMs,
    delivery: deliveryService,
    orders: orderService,
    publicLabels: new PublicLabelService({
      guard,
      reader: new DrizzlePublicLabelReader(database.db),
    }),
    antiSpam,
    miniApp,
    resellerWeb,
    botRuntime: new BotRuntime({
      luckyWheel,
      luckyWheelCopy,
      showResellerSavings: (scope) => productService.resellerSavingsVisible(scope),
      resellerSavingsText: async (scope, savings) => {
        if (savings === undefined) return null;
        const { listPrice, resellerPrice, saved } = savings;
        const percent = formatLatinPercent(saved.amountMinor, listPrice.amountMinor);
        if (percent === null) return null;
        return templateResolver.render(scope, 'bot.reseller.savings_breakdown', {
          listPrice,
          resellerPrice,
          saved,
          percent,
        });
      },
      digitalShop: {
        shop: digitalShop,
        checkout: digitalOrderConfirm,
        cancellation: digitalOrderCancellation,
        refunds: digitalRefundDesk,
        subscriptions: digitalSubscriptions,
        warranty: digitalWarrantyTickets,
        render: (scope, key, values) => templateResolver.render(scope, key, values ?? {}),
        money: formatMoney,
      },
      // PR-4: «ورود به پنل وب».
      resellerWeb: resellerWebAccess,
      // NEXA-OWNER-BATCH-1 PR-1: the services list's search row (two flags, default off).
      servicesSearchRow: async (scope) => ({
        label: await featureFlagResolver.isEnabled(scope, 'services_search_label_button'),
        search: await featureFlagResolver.isEnabled(scope, 'services_search_button'),
      }),
      // R8-C3: the service screen's button arrangement, the tenant's `bot.service_card_layout`.
      serviceCardLayout: (scope) =>
        settingsResolver.valueOf<unknown>(scope, 'bot.service_card_layout'),
      // Best-effort steps are logged here: a card's live read on open that failed
      // unexpectedly (pre-support A2), and a receipt's invoice finalisation that failed
      // after its turn's durable write (A10).
      logger,
      // WP20: more than 20 interactions in 10 s blocks the customer; fails open.
      antiSpam,
      // Package B: the REQUIRED channels, enforced before any business action; fails open.
      membership: channelMembership,
      terms: termsAcceptanceService,
      // R10 D5 (a): the /start captcha, the first check of the gate chain.
      captcha: startCaptchaService,
      // R11 B7: «تأیید شماره تلفن» and the contact the customer shares.
      phoneVerification: phoneVerificationService,
      // WP11A: the external-gateway attempt's customer reads and the check tap.
      gateway: gatewayPayments,
      // TonPays Telegram: «📤 ارسال فیش واریزی» and «🔄 تعویض کارت» (database writes only).
      gatewayReceipts: gatewayReceiptCaptures,
      /*
       * The main menu's routing table, built HERE because this is the only layer
       * that may read the catalogue on this path: the boundary check refuses
       * `@nexa/i18n` in a surface, and `TelegramCustomerMessenger` draws the same
       * keyboard from the same constant. One source, two consumers, no drift.
       */
      mainMenu: new Map([
        /*
         * NEXA-OWNER-BATCH-1 PR-1: the labels the defaults had before the Mirza-style ones. A
         * keyboard already in a chat still shows them, and a tap is only text, so they route to
         * the same commands (the older-defaults rule). First in the list: a Map keeps the LAST
         * value of a key, so a label the current table claims keeps its own route.
         */
        ...REPLACED_MAIN_MENU_LABELS.map(
          (replaced) => [replaced.label, `/${mainMenuButton(replaced.button).command}`] as const,
        ),
        ...MAIN_MENU_BUTTONS.map(
          (button) => [CATALOGUE_FA[button.label], `/${button.command}`] as const,
        ),
        [CATALOGUE_FA[RESELLER_PANEL_MENU_LABEL], `/${RESELLER_REQUEST_MENU_COMMAND}`] as const,
        [CATALOGUE_FA['bot.menu.miniapp_button'], '/miniapp'] as const,
        /*
         * The management panel's label, and it has to be HERE or the button does not
         * work at all.
         *
         * `TelegramCustomerMessenger` appends this row for a bound administrator, and
         * a tap on a reply keyboard arrives as ordinary TEXT — so without the route
         * `intentOf` cannot turn «پنل مدیریت» into `/admin` and answers
         * `bot.unknown_command`. That is precisely the failure the keyboard comment
         * warns about one constant over: a visible button matching nothing.
         *
         * The map carries NO authority. It translates a label into a command; whether
         * that command opens anything is decided by `adminTurn`, which resolves the
         * binding and finds nothing for a customer who types the same words.
         */
        [CATALOGUE_FA[ADMIN_MENU_BUTTON.label], `/${ADMIN_MENU_COMMAND}`] as const,
        /*
         * R11 B7: the phone prompt's cancel label, for the same reason as the panel's: the
         * contact keyboard draws it from this catalogue, and a tap arrives as TEXT.
         */
        [CATALOGUE_FA['bot.phone.cancel_button'], `/${PHONE_VERIFY_CANCEL_COMMAND}`] as const,
        // NEXA v095 PR-4 C: «↩️ انتخاب درگاه دیگر», drawn and matched the same way.
        [
          CATALOGUE_FA['bot.phone.other_gateway_button'],
          `/${PHONE_OTHER_GATEWAY_COMMAND}`,
        ] as const,
      ]),
      // R1: this tenant's own labels, matched BEFORE the shared ones above so a renamed
      // button routes under its new name — the same object the messenger draws from.
      menuRoutes: mainMenuLayout,
      // R10 D2: the answer to a tap on an owner-defined main-menu button.
      customMenuButtons: customMenuRuntime,
      destinations: paymentDestinationRenderer,
      // R4 A1: «🔄 تغییر شماره کارت» on the card-to-card invoice.
      cardSwitch: cardSwitchService,
      receipts: receiptService,
      receiptCredits: receiptCreditCaptureService,
      serviceRefunds: serviceRefundRequests,
      serviceRefundDecisions,
      receiptBlocks: receiptBlockCaptureService,
      receiptRejects: receiptRejectCaptureService,
      customerBlocks: customerBlockCaptureService,
      telegramAdmins,
      incidentAssistant: operationsAssistant,
      adminInterpretations,
      // The customer UX completion's seams. Each re-reads its facts on the tap.
      captures: customerCaptureService,
      topup: walletTopupFlow,
      screens: customerScreens,
      counters: customerCounters,
      routes: paymentGatewayService,
      support: { partsFor: supportScreenParts },
      miniAppLaunchUrl,
      panelLocations: { initialLabelFor: panelInitialLocationLabel },
      productDisplay: {
        displayFor: async (scope, productId) => {
          // A custom service (Package D) was bought from no product, so it has no display.
          if (productId === null) return null;
          const product = await productRepository.findById(scope, productId);
          // B1: the description travels with the display data, for the pre-invoice.
          return product === null ? null : { ...product.display, description: product.description };
        },
      },
      resellers: resellerService,
      referralGifts: referralSignupGiftService,
      giftCards: giftCardRedemptionService,
      media: tenantMediaService,
      welcome: welcomeMessage,
      /*
       * The one write the turn makes after its Telegram send, and the transaction
       * it needs, kept OUT of the surface.
       *
       * `OQ-4H-01`. A surface must not open a transaction — the runtime has no
       * unit of work and gets none here — so the composition root supplies a
       * function that opens one and calls the same notifier the background lanes
       * use. Nothing about the enqueue is different because the caller is
       * interactive; only the decision to make it is.
       *
       * No activity check, and it is the SAME stated exception
       * `OperationOutcomeAnnouncer` takes — `docs/conventions.md` names both.
       * The command this stands in for already checked activity inside its own
       * transaction and committed, so the scope was accepting work when it ran;
       * a stop landing between that commit and Telegram's 429 must not turn a
       * recorded transfer into silence. It may enqueue and nothing else.
       */
      queueRateLimitedFact: async (scope, customerId, kind, subjectId, retryAfterMs) => {
        await uow.run(scope, async (tx) => {
          const now = clock.now();
          // Telegram's own deadline becomes the row's floor. `undefined` means it
          // sent no `retry_after`, and then the row is due now like every other.
          const notBefore =
            retryAfterMs === undefined ? null : new Date(now.getTime() + retryAfterMs);
          return customerNotifier.notify(scope, customerId, kind, subjectId, now, tx, notBefore);
        });
      },
      customers: customerService,
      payments: paymentService,
      checkout: checkoutService,
      wallet: walletService,
      referrals: referralProgram,
      // The SAME instances the container exposes, not new ones. Two order services
      // would each hold their own idempotency view, and a redelivered Telegram update
      // handled by one would not be seen as a replay by the other — which is the whole
      // mechanism that stops a redelivery becoming a second order.
      products: productService,
      commercial: commercialActionService,
      // WP-A6: a customer's free location change.
      locationChanges: locationChangeService,
      trials: trialService,
      customService: customServiceFlowService,
      customAddons: customAddonFlowService,
      growth: growthRecorder,
      subscriptionFiles: subscriptionFileService,
      serviceBlocks,
      connectionWords: rickpanelWords,
      /*
       * R3 item 7: «♻️ بروزرسانی اطلاعات» as one bounded read on the tap, under the same
       * bounds as the files above — the panel budget, SafeHttpClient and the URL policy.
       */
      serviceRefresh,
      // WP-A10: «📱 دانلود برنامه و آموزش اتصال», the tenant's apps for the customer's services.
      clientApps: clientAppCatalog,
      // Spec §7: the tutorial video — the admin wizard and the customer's app screen.
      clientAppVideos: clientAppVideoService,
      // «ارسال توضیح از تلگرام»: an administrator's next message, offered to their open request.
      productDescriptionCapture: productDescriptionCaptureService,
      serviceTransfers: serviceTransferService,
      // Round 10, D1: «تمدید خودکار» on the service screen.
      autoRenew: serviceAutoRenewService,
      /*
       * WP-A7: the ticket desk. A file answers a ticket window only when that window is open
       * and newer than any open receipt window — the prompt the customer saw last — and the
       * receipt window is read here under ITS lock, inside the capture read's transaction
       * (which already holds the capture lock), so the choice cannot go stale before the read.
       */
      // R2 (items 3–5): edit-in-place state for wizards and receipt reviews.
      messageState: telegramMessageState,
      restrictionDrafts: new TelegramRestrictionDrafts(providerSessionRedis),
      restrictionLocale: {
        categoryName: restrictionCategoryFa,
        duration: restrictionCooldownFa,
        copy: restrictionCopyFa,
      },
      invoiceScreens: wizardScreens,
      // R11 A11 (Codex, #354): a cancellation edits the order's message under the lane's rule.
      orderScreenSettleMs: orderScreenSettleMs(config.NOTIFICATION_SEND_TIMEOUT_MS),
      // R2: which order an open typed-answer window names, so a refusal edits ITS wizard.
      answerWindowOrder: async (scope, botInstanceId, customerId, window) => {
        const open =
          window === 'USERNAME'
            ? await usernameLane.openWindowFor(scope, botInstanceId, customerId, {
                tx: database.db,
                scope,
              })
            : await discountCodeCaptureRepository.findOpen(
                scope,
                botInstanceId,
                customerId,
                undefined,
              );
        return open?.orderId ?? null;
      },
      // PR-2: «درخواست نمایندگی» — the applicant's flow and the operator's group actions.
      resellerRequests: resellerRequestService,
      tickets: {
        service: ticketService,
        categories: ticketCategoryService,
        screens: ticketScreens,
        receiptWindowOpenedAt: async (scope, botInstanceId, customerId, tx) => {
          await receiptCaptureRepository.lockForCustomer(scope, botInstanceId, customerId, tx);
          const receipt = await receiptCaptureRepository.findOpen(
            scope,
            botInstanceId,
            customerId,
            tx,
          );
          if (receipt === null || receipt.expiresAt.getTime() <= clock.now().getTime()) {
            return null;
          }
          return receipt.openedAt;
        },
      },
      orders: orderService,
      // The SAME messenger the delivery sweep uses, for the reason above it.
      messenger: customerMessenger,
      // And the same provisioning and delivery services, for the same reason: a
      // customer-requested resend and the automatic sweep share `markSendStarted`,
      // and two instances would share nothing.
      services: provisioningService,
      // The operator's READ of a service, for the admin panel's services section.
      serviceAdmin,
      /*
       * The panels section's four operations, Phase 6B.
       *
       * The SAME `PanelService` the Web Admin's controller holds, narrowed by the
       * `Pick` on `BotRuntimeDeps` — so the permission each operation charges, the
       * audit row it writes and the probe budget it spends are one implementation with
       * two callers. `setCredentials` is outside that `Pick`, which is how "credentials
       * are the Web Admin's" becomes a type error rather than a convention.
       */
      panelAdmin: panelService,
      /*
       * The SAME `ProductCategoryService` the Web Admin's `/product-categories`
       * controller holds, so a category has one set of rules on both surfaces.
       */
      productCategories: productCategoryService,
      clock,
      delivery: deliveryService,
      /*
       * The plan a service was SOLD as, from the order's frozen snapshot.
       *
       * The same read the provisioner's `purchases` port makes, narrowed the same way
       * and for the same reason: the runtime gets the title and not `OrderService`.
       * From the ORDER, never from the product — `nexa_orders_snapshot_guard` froze it
       * at confirmation, so it is the only copy that still says what the customer
       * agreed to.
       */
      /*
       * The reminder configuration seam for the Telegram admin section.
       *
       * Both halves go through the SAME application services the Web Admin uses, so the
       * two surfaces cannot drift: `list` charges `settings.view` — the key flags are
       * read under too, see `FeatureFlagsService.FEATURES_VIEW` —
       * `set` charges `settings.edit` and runs `ReminderThresholdsGuard` inside its own
       * transaction. Nothing here re-implements a rule, and nothing here is authorized
       * by holding the port.
       */
      reminderConfig,
      purchaseTitle,
    }),
    panels: panelService,
    panelDeletion,
    /*
     * Over the SAME panel service — its list charges `panels.view` and computes the
     * health, capacity, sellability and drain every other screen shows.
     */
    panelHealth: new PanelHealthDashboardService({
      panels: panelService,
      stats: new DrizzlePanelFleetStatsReader(database.db),
      conditions: new DrizzleOperationalConditionReader(database.db),
      clock,
    }),
    panelAdvanced,
    /*
     * The bot's own reminder-configuration seam, exposed so a test can read the path
     * the SURFACE uses rather than a copy of it. Nothing else holds it: the HTTP
     * surface reaches the same services directly.
     */
    reminderConfig,
    settingsService,
    settingsResolver,
    featureFlags,
    featureFlagResolver,
    templatesService,
    templateResolver,
    supportFaqs: supportFaqService,
    terms: termsService,
    termsAcceptance: termsAcceptanceService,
    supportScreen: supportScreenReader,
    clientApps: clientAppService,
    clientAppVideos: clientAppVideoService,
    clientAppVideoWeb: clientAppVideoWebService,
    productDescriptionCapture: productDescriptionCaptureService,
    deliveryTutorials: deliveryTutorialService,
    clientAppCatalog,
    templateRepository,
    notifications,
    notificationRepository,
    notificationDispatcher,
    notificationTransport,
    appearance,
    opsGroups,
    businessConnections,
    businessTransport,
    businessConversations,
    businessOutboundLoop,
    supportAssistantWatchLoop,
    supportKnowledgeRefreshLoop,
    supportContext,
    supportAiConfig,
    supportImageReview,
    supportAiPricing,
    supportAiChain,
    supportAnalytics,
    supportHandoffQuality,
    supportAssist,
    supportInsights,
    supportTestConsole,
    assistantLoop,
    supportAutoReply,
    supportTroubleshootingView,
    supportTicketAi,
    supportAiTickets,
    supportAiCallbacks,
    supportKnowledge,
    supportLearning,
    supportKnowledgeBuild,
    opsGroupMaintainer,
    opsLogService,
    notificationCenter,
    auditLog: auditLogService,
    incidentAssistant,
    operationsAssistant,
    supportOpsRepository,
    adminInterpretations,
    adminInterpretationLoop,
    rickpanelDesk,
    rickpanelSync,
    rickpanelDrafts,
    rickpanelWords,
    emergencyRecharge,
    rickpanelSupportLoop,
    supportOpsInsights,
    replySimulator,
    incidentFollowups,
    incidentReminders,
    incidents: incidentService,
    incidentSchedulerLoop,
    monitorProfileService,
    diagnostics,
    panelMonitor,
    backup,
    backupOffsite,
    backupScheduler,
    backupHousekeeping,
    hostedBackups,
    hostedBackupLoop,
    tenantArchives,
    tenantRestores,
    tenantRestoreRequests,
    tenantRestoreAdmin,
    backupOrphanSweep,
    recoveryQuiesced,
    backupRuns,
    backupArchiver,
    backupPasswords,
    legacyCompaction,
    legacyCompactionExecutor,
    dataCompaction,
    dataCompactionLoop,
    backupTools,
    recoveryService,
    secretReentry,
    backupAdmin,
    recoveryExecutor,
    recoveryRequests,
    recoveryWorkspaces,
    recoveryUploadSweeper,
    legacyMigration,
    migrationExecutor,
    legacyNxpkgImports,
    migrationWorkspaces,
    keyring,
    installationKeyLoader,
    recoveryKeyCoverage,
    outboundAllowList,
    installationKeyRepository,
    legacyPanelInventory: (options = {}) => legacyInventory(options),
    rickpanelInventorySource: (options = {}) => legacyInventory(options),
    legacyImporter: (options = {}) => {
      const importerRepository = new DrizzleLegacyImporterRepository(database.db, (scope) =>
        settingsResolver.valueOf<CurrencyCode>(scope, 'sales.currency'),
      );
      return new LegacyImporterService({
        processLock: new PgLegacyImportProcessLock(config.DATABASE_URL),
        destination: importerRepository,
        runs: new DrizzleLegacyImportRepository(database.db),
        runInputs: importerRepository,
        readSetRuns: importerRepository,
        productReview: legacyProductReviewService,
        invoiceArchive: legacyInvoiceArchiveService,
        customers: importerRepository,
        inventory: legacyInventory(options),
        openings: migrationOpeningBalance,
        trials: legacyTrialEligibilityService,
        products: legacyProductService,
        // P6 by default (`container.legacyAdoption.adoptCandidate`); only an explicit null
        // runs without it, and its eligible candidates are then reported PENDING.
        adoption:
          options.adoption === undefined
            ? {
                adopt: (scope, actor, candidate) =>
                  legacyAdoption.adoptCandidate(scope, actor, candidate),
                // NEXA v096 PR-2: one panel's eligible invoices, a batch per transaction.
                adoptMany: (scope, actor, candidates, batchOptions) =>
                  legacyAdoption.adoptCandidates(scope, actor, candidates, batchOptions),
              }
            : options.adoption,
        serviceCandidates: legacyServiceCandidateRepository,
        cutover: legacyCutover,
        guard,
        uow,
        audit,
        opsLog,
        sessions,
        scopeActivity: tenants,
        outbox,
        clock,
        ids,
        codeVersion: config.BUILD_VERSION,
        logger,
        // NEXA v096 PR-1: the demotion cap an apply holds a moved live panel to (owner-only).
        demotionCap: async (scope) => ({
          minServices: await settingsResolver.valueOf<number>(
            scope,
            LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.minServices,
          ),
          basisPoints: await settingsResolver.valueOf<number>(
            scope,
            LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS.basisPoints,
          ),
        }),
        ...(options.adoptionBatch === undefined ? {} : { adoptionBatch: options.adoptionBatch }),
        // NEXA v096 PR-2: the adoptions run a few at a time per panel (owner-only setting),
        // keeping one connection of this role's pool free.
        adoptionConcurrency: async (scope) =>
          adoptionConcurrency(
            await settingsResolver.valueOf<number>(
              scope,
              LEGACY_IMPORT_ADOPTION_CONCURRENCY_SETTING_KEY,
            ),
            config.DATABASE_POOL_MAX,
          ),
      });
    },
    async shutdown() {
      installationTenantGuard.stop();
      installationKeyLoader.stop();
      outboundAllowList.stop();
      // Round 8 (B1): the in-flight backup dies with this process; its plaintext goes now
      // rather than waiting for a sweep to find the run abandoned. Never its archive.
      await backup.discardInFlightPlaintext().then(
        (left) => {
          if (left.length > 0)
            logger.error({ left }, 'in-flight backup plaintext survived shutdown');
        },
        (error: unknown) =>
          logger.error(
            { reason: error instanceof Error ? error.message : String(error) },
            'could not remove the in-flight backup plaintext at shutdown',
          ),
      );
      backupScheduler.stop();
      backupHousekeeping.stop();
      await hostedBackupLoop.stop();
      dataExportRunner.stop();
      await capacityMonitorLoop.stop();
      legacyCompactionExecutor.stop();
      recoveryExecutor.stop();
      migrationExecutor.stop();
      await relay.stop();
      await panelMonitor.stop();
      await notificationDispatcher.stop();
      await throttleSweeper.stop();
      await sessionSweeper.stop();
      await backupRunSweeper.stop();
      await recoveryRequestSweeper.stop();
      await outboxRetentionSweeper.stop();
      await idempotencyRetentionSweeper.stop();
      await notificationTextRetentionSweeper.stop();
      await ticketReplyFileSweeper.stop();
      await directMessageFileSweeper.stop();
      await paymentExpiryLoop.stop();
      await gatewayPaymentLoop.stop();
      await digitalGatewayPaymentLoop.stop();
      await digitalRefundReconciliationLoop.stop();
      await supplierRehearsalLoop.stop();
      await serviceReminderLoop.stop();
      await nightlyReportLoop.stop();
      await supportSessionOutcomeLoop.stop();
      await dataCompactionLoop.stop();
      await customerReminderLoop.stop();
      await campaignScheduleLoop.stop();
      await telegramMessageRetentionLoop.stop();
      await giftCardSweepLoop.stop();
      // Round P: a claimed command sync finishes its record or lapses with its lease.
      await botCommandSyncLoop.stop();
      await customerNotificationLoop.stop();
      // TB2: a stamped business send is recorded before the pool closes.
      await businessOutboundLoop.stop();
      await supportAssistantWatchLoop.stop();
      await supportKnowledgeRefreshLoop.stop();
      // Round N: and the broadcast lane, for the same reason — a stamped send is recorded.
      await broadcastLoop.stop();
      await incidentSchedulerLoop.stop();
      await rickpanelSupportLoop.stop();
      await bulkOperationLoop.stop();
      await receiptReviewPushLoop.stop();
      await opsGroupMaintainer.stop();
      await interactionCounter.close();
      await miniAppCounter.close();
      await rickpanelUsageLoop?.stop();
      await providerDiagnostics.close();
      providerSessionRedis.disconnect();
      await redis.close();
      await database.close();
      await leaseDatabase?.close();
    },
  };
  // R3 item 10: the card renderer the provisioner's card editor draws with (above).
  serviceCardRenderer.current = {
    cardFor: (scope, customerId, serviceId, notice) =>
      container.botRuntime.serviceCardFor(
        scope,
        systemJobActor('service-card', newCorrelationId(ids.uuid())),
        customerId,
        serviceId,
        notice,
      ),
  };
  return container;
}

/**
 * Whether this installation's own database looks like production, by the legacy importer's
 * production guard (`classifyTarget`). The Web Admin links the existing cutover approval when
 * it does. An unparsable URL is production-like: the conservative answer.
 */
/** Response bytes allowed per row of a RickPanel inventory page (measured ~1.5 KB a row). */
const INVENTORY_ROW_BYTES_BOUND = 4096;

function productionLikeDatabase(databaseUrl: string, nodeEnv: string): boolean {
  const target = databaseTarget(databaseUrl);
  return target === null || classifyTarget(target, { NODE_ENV: nodeEnv }).productionLike;
}

/** The database URL as the importer's guard identifies a target (`targetIdentity`'s shape). */
function databaseTarget(databaseUrl: string): TargetIdentity | null {
  try {
    const parsed = new URL(databaseUrl);
    const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''));
    if (database === '') return null;
    return { host: parsed.hostname || 'localhost', port: parsed.port || '5432', database };
  } catch {
    return null;
  }
}

export const CONTAINER = Symbol('CONTAINER');
