import { describe, expect, it } from 'vitest';
import {
  OPS_ERROR_EVENTS,
  opsErrorClassOf,
  opsLogTopicForCode,
  type OpsLogTopicCategory,
} from '@nexa/contracts';
import {
  DETAIL_KEYS,
  operationalEventDetails,
} from '../../apps/api/src/modules/control/notifications/application/event-details';

/**
 * FIX-03 (batch 2026-10-10): "a message reaches its own topic", pinned for EVERY code the
 * taxonomy classifies.
 *
 * The audit found two codes in the wrong topic that nothing caught: five `support.` codes
 * fell through to SYSTEM, and `payments.gateway_webhook_unverified` was presented as
 * SECURITY while routed to PAYMENTS — the class policy's comment said otherwise. A route
 * moved or deleted, or a code added to `OPS_ERROR_EVENTS` without a decision about its
 * topic, now fails here by name. A family code (`prefix: true`) is checked with a member.
 */
const EXPECTED: Readonly<Record<string, OpsLogTopicCategory>> = {
  'payments.gateway_link_create_failed': 'PAYMENTS',
  'payments.gateway_create_unknown': 'PAYMENTS',
  'payments.gateway_misconfigured': 'PAYMENTS',
  'payments.gateway_configured': 'PAYMENTS',
  'payments.gateway_late_completion': 'PAYMENTS',
  'payments.tonpays_v2_late_approval_unverified': 'PAYMENTS',
  'payments.gateway_identity_mismatch': 'PAYMENTS',
  'payments.gateway_charge_unmatched': 'PAYMENTS',
  'payments.gateway_charge_refunded': 'PAYMENTS',
  'payments.gateway_receipt_unknown': 'PAYMENTS',
  'payments.gateway_card_change_unknown': 'PAYMENTS',
  'payments.gateway_request_unknown': 'PAYMENTS',
  'payments.gateway_review_unresolved': 'PAYMENTS',
  'payments.gateway_review_reconciled': 'PAYMENTS',
  'digital_refund.review_required': 'PAYMENTS',
  'digital_refund.review_resolved': 'PAYMENTS',
  'payments.gateway_settlement_failed': 'PAYMENTS',
  'payments.gateway_settlement_decided': 'PAYMENTS',
  'payments.gateway_inquiry_failing': 'PAYMENTS',
  'payments.gateway_inquiry_ok': 'PAYMENTS',
  'payments.gateway_row_failing': 'PAYMENTS',
  'payments.gateway_row_recovered': 'PAYMENTS',
  'payments.gateway_webhook_unverified': 'SECURITY',
  'payments.gateway_webhook_verified': 'SECURITY',
  'tonpays.webhook.signature_rejected': 'ERRORS',
  'tonpays.webhook.signature_verified': 'ERRORS',
  'payments.receipt_push_failed': 'PAYMENTS',
  'payments.receipt_push_ok': 'PAYMENTS',
  'payments.refund_request_push_failed': 'PAYMENTS',
  'payments.refund_request_push_ok': 'PAYMENTS',
  'fx.quote_unavailable': 'PAYMENTS',
  'fx.quote_rejected': 'PAYMENTS',
  'fx.source_unavailable': 'PAYMENTS',
  'fx.fallback_in_use': 'PAYMENTS',
  'fx.single_source': 'PAYMENTS',
  'fx.stale_quote_used': 'PAYMENTS',
  'order.refunded_undeliverable': 'PAYMENTS',
  'provisioning.stalled': 'SERVICES',
  'lucky_wheel.award_needs_attention': 'SERVICES',
  'lucky_wheel.award_settled': 'SERVICES',
  'provisioning.delivered': 'SERVICES',
  'provisioning.usage_sync_failed': 'SERVICES',
  'provisioning.usage_sync_restored': 'SERVICES',
  'provisioning.legacy_usage_sync_restored': 'SERVICES',
  'provisioning.authentication_deferred': 'SERVICES',
  'service.panel_account_missing': 'SERVICES',
  'service.auto_delete_held': 'SERVICES',
  'service.panel_account_found': 'SERVICES',
  'panel.health.': 'PANELS',
  'panel.capacity.full': 'PANELS',
  'panel.capacity.warning': 'PANELS',
  'panel.capacity.recovered': 'PANELS',
  'panel.monitor.tenant_budget_exceeded': 'PANELS',
  'panel.monitor.tenant_budget_ok': 'PANELS',
  'panel.monitor.scheduler_capacity_exceeded': 'PANELS',
  'panel.monitor.scheduler_capacity_ok': 'PANELS',
  'panel.rickpanel_restriction_lock_lost': 'PANELS',
  'panel.probe.limited': 'PANELS',
  'panel.probe.ok': 'PANELS',
  'telegram.customer_send_failed': 'BOT',
  'telegram.customer_send_ok': 'BOT',
  'telegram.appearance_decoration_failed': 'BOT',
  'telegram.appearance_decoration_ok': 'BOT',
  // R4 PR-F: a refused rich message is an error report, not the bot's own topic.
  'telegram.rich_message_refused': 'ERRORS',
  'telegram.turn_failed': 'BOT',
  'telegram.ops_group_update_failed': 'BOT',
  'telegram.message_retention_failing': 'BOT',
  'telegram.message_retention_recovered': 'BOT',
  'channels.membership_customer_unresolved': 'BOT',
  'channels.membership_unavailable': 'BOT',
  'channels.membership_recovered': 'BOT',
  'support.business_update_failed': 'BOT',
  'support.business_connection.unusable': 'BOT',
  'support.business_connection.usable': 'BOT',
  'support.handoff_required': 'BOT',
  'support.handoff_resolved': 'BOT',
  'antispam.customer_blocked': 'SECURITY',
  'antispam.unavailable': 'SECURITY',
  'antispam.recovered': 'SECURITY',
  'bot.token_replacement_incomplete': 'BOT',
  'bot.token_replacement_completed': 'BOT',
  'bot.command_sync_failing': 'BOT',
  'bot.command_sync_recovered': 'BOT',
  'bot_menu.published_unreadable': 'BOT',
  'bot_menu.published_readable': 'BOT',
  'settings.stored_value_invalid': 'SYSTEM',
  'settings.stored_value_valid': 'SYSTEM',
  'secrets.read_failed': 'SYSTEM',
  'secrets.read_ok': 'SYSTEM',
  'access.permission_denied': 'SECURITY',
  'auth.login_locked_out': 'SECURITY',
  'auth.login_new_ip': 'SECURITY',
  'access.data_exported': 'SECURITY',
  'access.bulk_read': 'SECURITY',
  'admin.': 'SECURITY',
  'customer_notices.paused': 'SYSTEM',
  'customer_notices.resumed': 'SYSTEM',
  'outbox.message_exhausted': 'SYSTEM',
  'notification.sweep_withdrawn': 'SYSTEM',
  'notification.reminder_burst': 'ERRORS',
  'notification.reminder_burst_cleared': 'ERRORS',
  'ops_group.topic_recreated': 'SYSTEM',
  'ops_group.topic_unknown': 'SYSTEM',
  'job.loop_stalled': 'SYSTEM',
  'job.loop_recovered': 'SYSTEM',
  'process.restart_storm': 'SYSTEM',
  'process.restart_storm_ended': 'SYSTEM',
  'internal.unhandled': 'ERRORS',
  'backup.run_failed': 'BACKUPS',
  'backup.run_ok': 'BACKUPS',
  'backup.delivery_failed': 'BACKUPS',
  'backup.delivery_ok': 'BACKUPS',
  // E4: a split archive delivered only in part is reported in ERRORS, not beside its parts.
  'backup.delivery_partial': 'ERRORS',
  'backup.delivery_partial_ok': 'ERRORS',
  'backup.cleanup_failed': 'BACKUPS',
  'backup.cleanup_ok': 'BACKUPS',
  // Owner 2026-11-11: an archive removed from the host once the group holds it in full.
  'backup.archive_removed_after_delivery': 'BACKUPS',
  'backup.disk_threshold_exceeded': 'BACKUPS',
  'backup.disk_threshold_ok': 'BACKUPS',
  'backup.interval_exceeded': 'BACKUPS',
  'backup.interval_ok': 'BACKUPS',
  'backup.offsite_failed': 'BACKUPS',
  'backup.offsite_ok': 'BACKUPS',
  'recovery.run_failed': 'BACKUPS',
  'recovery.run_ok': 'BACKUPS',
  'incident.': 'SYSTEM',
  'maintenance.': 'SYSTEM',
  // v0.9.7: the automatic cleanup after an import — SYSTEM, beside the other maintenance facts.
  'maintenance.legacy_cleanup_awaiting_backup_destination': 'SYSTEM',
  'maintenance.legacy_cleanup_backup_destination_ready': 'SYSTEM',
  'maintenance.legacy_cleanup_reconciliation_differs': 'SYSTEM',
  'maintenance.legacy_cleanup_services_unsettled': 'SYSTEM',
  'support_ops.admin_ai_budget_warning': 'SYSTEM',
  'system.ping': 'SYSTEM',
  // Phase 6A PR-2: capacity guards, beside the other installation facts.
  'capacity.bot_limit_pressure': 'SYSTEM',
  'capacity.heavy_job_deferred': 'SYSTEM',
  'capacity.disk_warning': 'SYSTEM',
  'capacity.disk_warning_cleared': 'SYSTEM',
  'capacity.disk_critical': 'SYSTEM',
  'capacity.disk_critical_cleared': 'SYSTEM',
  'capacity.memory_low': 'SYSTEM',
  'capacity.memory_ok': 'SYSTEM',
  'capacity.worker_lag_growing': 'SYSTEM',
  'capacity.worker_lag_ok': 'SYSTEM',
  // Phase 6A PR-3: the creator panel's expiry sweep, beside them.
  'hosting.bot_expired': 'SYSTEM',
  // Reseller-phase PR-6: a reseller's dedicated bot (approval, fee, stop, resume).
  'hosting.reseller_bot.': 'SYSTEM',
  // PR #411: a vanished non-primary cached tenant, the owner's group only.
  'tenancy.cached_tenant_vanished': 'SYSTEM',
};

/** A family code is routed by its members; the family prefix itself is not a code. */
const member = (code: string, prefix: boolean | undefined): string =>
  prefix === true ? `${code}example` : code;

describe('every classified code reaches its own topic (FIX-03)', () => {
  it('lists exactly the codes the taxonomy classifies', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(OPS_ERROR_EVENTS.map((e) => e.code).sort());
  });

  it.each(OPS_ERROR_EVENTS.map((entry) => [entry.code, entry.prefix] as const))(
    '%s',
    (code, prefix) => {
      expect(opsLogTopicForCode(member(code, prefix))).toBe(EXPECTED[code]);
    },
  );

  it('sends every code PRESENTED as SECURITY to the SECURITY topic', () => {
    for (const entry of OPS_ERROR_EVENTS) {
      if (entry.eventClass !== 'SECURITY') continue;
      expect(opsLogTopicForCode(member(entry.code, entry.prefix)), entry.code).toBe('SECURITY');
    }
    expect(opsErrorClassOf('payments.gateway_webhook_unverified', 'WARN')).toBe('SECURITY');
  });

  it('keeps a recovery in the same topic as the failure it closes', () => {
    for (const entry of OPS_ERROR_EVENTS) {
      if (entry.recovers === undefined) continue;
      expect(opsLogTopicForCode(entry.code), entry.code).toBe(opsLogTopicForCode(entry.recovers));
    }
  });

  it('keeps the support assistant role’s stall in SYSTEM, beside the other roles’ stalls', () => {
    expect(opsLogTopicForCode('support.assistant.stalled')).toBe('SYSTEM');
  });

  it('keeps the support AI provider’s health in SYSTEM, not with customer conversations', () => {
    // Recorded by credential-alert.ts and support-ai-chain.ts, outside OPS_ERROR_EVENTS, so the
    // exhaustive list above cannot see them (Codex review of the routing PR).
    for (const code of [
      'support.ai_provider.credential_rejected',
      'support.ai_provider.credential_accepted',
      'support.ai_provider.credential_changed',
      'support.ai_provider.unavailable',
      'support.ai_provider.available',
    ]) {
      expect(opsLogTopicForCode(code), code).toBe('SYSTEM');
    }
    expect(opsLogTopicForCode('support.business_update_failed')).toBe('BOT');
  });
});

describe('operationType is an allow-listed detail (FIX-03)', () => {
  it('prints the operation type an event names, after its id', () => {
    expect(DETAIL_KEYS.indexOf('operationType')).toBe(DETAIL_KEYS.indexOf('operationId') + 1);
    expect(
      operationalEventDetails({ serviceId: 'svc-1', operationType: 'RENEW', secret: 'x' }),
    ).toBe('serviceId: svc-1\noperationType: RENEW');
  });
});
