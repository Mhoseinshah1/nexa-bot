import { sql } from 'drizzle-orm';
import type { MigrationDatabase } from './database.js';

const constraints = [
  ['ticket_messages', 'ticket_messages_reply_intent_check'],
  ['ticket_messages', 'ticket_messages_intent_version_check'],
  ['ticket_messages', 'ticket_messages_system_event_check'],
  ['tickets', 'tickets_resolution_signal_check'],
  ['customer_text_captures', 'customer_text_captures_previous_ticket_check'],
  ['tickets', 'tickets_previous_not_self'],
  ['support_ai_runs', 'support_ai_runs_cache_accounting_check'],
  ['support_ai_runs', 'support_ai_runs_usage_source_check'],
  ['support_ai_runs', 'support_ai_runs_channel_check'],
  ['support_ai_runs', 'support_ai_runs_route_check'],
  ['support_ai_runs', 'support_ai_runs_usage_detail_nonnegative_check'],
  ['support_ai_runs', 'support_ai_runs_cost_shape_check'],
  ['support_ai_runs', 'support_ai_runs_unbilled_lookup_check'],
  ['support_ai_budget_periods', 'support_ai_budget_periods_scope_check'],
  ['business_conversation_escalations', 'business_conversation_escalations_quality_label_check'],
  ['support_ai_ticket_jobs', 'support_ai_ticket_jobs_quality_label_check'],
  ['orders', 'orders_business_domain_check'],
  ['orders', 'orders_business_domain_purpose_check'],
  ['orders', 'orders_domain_line_shape_check'],
  ['orders', 'orders_purpose_check'],
  ['orders', 'orders_wheel_prize_is_free_check'],
  ['orders', 'orders_product_purpose_check'],
  ['secret_reentry_items', 'secret_reentry_items_purpose_check'],
  ['payments', 'payments_business_domain_check'],
  ['payments', 'payments_digital_order_required_check'],
  ['payments', 'payments_order_business_domain_fk'],
  ['payments', 'payments_gateway_provider_check'],
  ['payments', 'payments_provider_review_check'],
  ['gateway_invoices', 'gateway_invoices_conversion_policy_check'],
  ['gateway_invoices', 'gateway_invoices_stars_snapshot_check'],
  ['gateway_invoices', 'gateway_invoices_digital_policy_check'],
  ['gateway_invoices', 'gateway_invoices_tonpays_v2_account_fk'],
  ['gateway_invoices', 'gateway_invoices_tonpays_v2_scope_check'],
  ['gateway_invoices', 'gateway_invoices_provider_check'],
  ['gateway_invoices', 'gateway_invoices_provider_user_id_check'],
  ['gateway_invoices', 'gateway_invoices_tonpays_v2_verification_check'],
  ['tonpays_v2_callback_inbox', 'tonpays_v2_callback_event_check'],
  ['lucky_wheel_awards', 'lucky_wheel_awards_forfeited_check'],
  ['lucky_wheel_awards', 'lucky_wheel_awards_status_check'],
  ['lucky_wheel_test_awards', 'lucky_wheel_test_awards_status_check'],
  ['gateway_invoices', 'gateway_invoices_card_check'],
  ['gateway_invoices', 'gateway_invoices_digital_account_fk'],
  ['gateway_invoices', 'gateway_invoices_payment_lane_check'],
  ['customer_notifications', 'customer_notifications_kind_check'],
  ['refund_provider_attempts', 'refund_provider_attempts_inquiries_check'],
  ['refund_provider_attempts', 'refund_provider_attempts_evidence_check'],
  ['refund_provider_attempts', 'refund_provider_attempts_execution_check'],
  ['gift_card_redemption_attempts', 'gift_card_redemption_attempts_outcome_check'],
  ['dp_supplier_mappings', 'dp_supplier_mappings_priority_check'],
  ['dp_supplier_purchases', 'dp_supplier_purchases_simulation_check'],
] as const;

/** Validate after the migration commits and releases its stronger DDL locks. */
export async function validateOnlineConstraints(handle: MigrationDatabase): Promise<void> {
  for (const [table, constraint] of constraints) {
    const result = await handle.db.execute(sql`
      SELECT convalidated FROM pg_catalog.pg_constraint
      WHERE conrelid = to_regclass(${`public.${table}`}) AND conname = ${constraint}
    `);
    if (result.rows[0]?.convalidated !== true) {
      await handle.db.execute(sql`
        ALTER TABLE ${sql.identifier('public')}.${sql.identifier(table)}
        VALIDATE CONSTRAINT ${sql.identifier(constraint)}
      `);
    }
  }
}
