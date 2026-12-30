import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { PaymentGatewayProvider, PaymentOpsQueue, TimePeriod } from '@nexa/contracts';
import { payments } from '../../../../infrastructure/persistence/schema.js';
import {
  PARTIAL_PAYMENT_STATUSES,
  reconciliationVocabularies,
} from '../domain/gateway-reconciliation.js';
import { TONPAYS_V2_ORDER_NOT_FOUND } from '../domain/tonpays-v2.js';
import { PAYMENT_LOSE_TRACK_ACTION } from '../application/gateway-payment.service.js';

/**
 * The Payment Operations Center's queues as SQL (program §10, `payment-operations.ts` in the
 * contracts, which states each definition in words).
 *
 * ONE predicate per queue, correlated on the `payments` row, used by BOTH the list filter
 * (`DrizzlePaymentRepository.listStatement`) and the attention counts
 * (`DrizzlePaymentAttentionReader`) — so a count and the list it opens are the same
 * question. Every one is a read of what some flow has already recorded; none of them is a
 * state, and none of them is written anywhere.
 */
export function paymentOpsQueueCondition(queue: PaymentOpsQueue): SQL {
  switch (queue) {
    case 'PENDING':
      return sql`${payments.state} = 'PENDING'`;
    case 'UNKNOWN':
      return sql`${payments.state} = 'UNKNOWN'`;
    case 'NEEDS_RECONCILIATION':
      return sql`(${payments.state} = 'UNKNOWN' AND ${payments.method} = 'GATEWAY' AND ${invoiceWhere(reconcilableEvidence())})`;
    case 'MISMATCH':
      /*
       * The lane's own record of a mismatch hold: the `payment.lose_track` audit row with a
       * machine `reason` (`GatewayPaymentService.holdMismatch`). A lapsed provider review
       * writes the same action WITHOUT a reason, and is UNKNOWN but not a mismatch.
       */
      return sql`EXISTS (
        SELECT 1 FROM audit_logs a
         WHERE a.tenant_id = ${payments.tenantId}
           AND a.entity_type = 'Payment'
           AND a.entity_id = ${payments.id}::text
           AND ${mismatchHoldAudit()})`;
    case 'PARTIAL':
      return invoiceWhere(partialStatus());
    case 'LATE_COMPLETION':
      return invoiceWhere(lateCompletionInvoice());
    case 'PROVIDER_ERROR':
      return invoiceWhere(providerErrorInvoice());
    case 'REFUND_RELATED':
      return sql`EXISTS (
        SELECT 1 FROM refunds r
         WHERE r.tenant_id = ${payments.tenantId}
           AND r.payment_id = ${payments.id})`;
    case 'NEEDS_ACTION':
      return needsActionCondition();
    case 'RECEIPT_REVIEW':
      return receiptReviewCondition();
  }
}

/**
 * Only a canonical (lowercase) uuid can equal `payments.id::text`, which is what MISMATCH
 * compares; anything else names no payment. The CASE, rather than a WHERE beside the cast,
 * is what guarantees the cast never sees a malformed id — PostgreSQL does not promise the
 * order it evaluates ANDed quals in.
 */
const CANONICAL_UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/**
 * The ids of the tenant's payments that CAN be in some queue: a superset of every queue's
 * rows, read from the rows that make a payment eligible rather than from every payment the
 * tenant ever took (FIX-11: the attention counts scanned all of them, 2.5 s at 400k).
 *
 * Every queue's predicate implies one of these arms, which is what makes it a superset:
 *
 * - PENDING, NEEDS_ACTION's receipt arm         → `state = 'PENDING'`;
 * - UNKNOWN, NEEDS_RECONCILIATION, NEEDS_ACTION → `state = 'UNKNOWN'`;
 * - PARTIAL, LATE_COMPLETION, PROVIDER_ERROR    → an invoice satisfying that queue's own
 *   invoice condition (the same functions, not a restatement);
 * - REFUND_RELATED, NEEDS_ACTION's refund arm   → any refund against the payment;
 * - MISMATCH                                    → the lane's audited hold.
 *
 * It only narrows the rows the queue predicates are then asked about; it never decides a
 * count. A new queue whose predicate implies none of these arms must add one here, and
 * `payment-operations.test.ts` compares the counts with the full scan to catch it.
 */
export function paymentOpsCandidateIds(tenantId: string, window: TimePeriod | null): SQL {
  // The caller bounds `payments.created_at` itself; repeating the window on the payment arm
  // only lets that arm use it too. The other arms carry no `created_at` of the payment.
  const inWindow =
    window === null
      ? sql``
      : sql` AND p.created_at >= ${window.start.toISOString()}::timestamptz AND p.created_at < ${window.end.toISOString()}::timestamptz`;
  return sql`(
    SELECT p.id FROM (SELECT * FROM payments WHERE business_domain = 'VPN') p
     WHERE p.tenant_id = ${tenantId}::uuid AND p.state IN ('PENDING', 'UNKNOWN')${inWindow}
    UNION ALL
    SELECT gi.payment_id FROM gateway_invoices gi
     WHERE gi.tenant_id = ${tenantId}::uuid
       AND (${partialStatus()} OR ${lateCompletionInvoice()} OR ${providerErrorInvoice()})
    UNION ALL
    SELECT r.payment_id FROM refunds r WHERE r.tenant_id = ${tenantId}::uuid
    UNION ALL
    SELECT CASE WHEN a.entity_id ~ ${CANONICAL_UUID} THEN a.entity_id::uuid END
      FROM audit_logs a
     WHERE a.tenant_id = ${tenantId}::uuid
       AND a.entity_type = 'Payment'
       AND ${mismatchHoldAudit()}
  )`;
}

/** The lane's audited mismatch hold (`a` is the `audit_logs` row). */
function mismatchHoldAudit(): SQL {
  return sql`a.action = ${PAYMENT_LOSE_TRACK_ACTION} AND a.after ->> 'reason' IS NOT NULL`;
}

/**
 * The durable marker as well as the outcome (review of PR #243, CX1): an attempt the
 * provider refused first (UNSUCCESSFUL) and approved later keeps its first outcome, and only
 * `late_completion_observed_at` says the money arrived. `gi` is the invoice.
 *
 * R5A item 4: not once the late approval was CREDITED to the wallet (`LATE_CREDITED`, which may
 * overwrite an earlier `LATE_COMPLETION` outcome): nobody has anything left to decide.
 */
function lateCompletionInvoice(): SQL {
  return sql`(gi.outcome = 'LATE_COMPLETION'
    OR (gi.late_completion_observed_at IS NOT NULL AND gi.outcome IS DISTINCT FROM 'LATE_CREDITED'))`;
}

function providerErrorInvoice(): SQL {
  return sql`(gi.creation_state IN ('CREATE_FAILED', 'CREATE_UNKNOWN') OR gi.last_inquiry_error_code IS NOT NULL)`;
}

export function pendingPayout(): SQL {
  return sql`(EXISTS (SELECT 1 FROM refunds r WHERE r.tenant_id = ${payments.tenantId}
   AND r.payment_id = ${payments.id} AND r.state IN ('REQUESTED', 'AWAITING_EXTERNAL'))
   OR EXISTS (SELECT 1 FROM tonpays_v2_refund_reconciliations r WHERE r.tenant_id = ${payments.tenantId}
   AND r.payment_id = ${payments.id} AND r.status <> 'paid')
   OR ${invoiceWhere(sql`gi.provider = 'TONPAYS_V2' AND
    (gi.tonpays_v2_refund_url IS NOT NULL OR gi.tonpays_v2_overpayment_amount > 0
     OR (gi.outcome='UNSUCCESSFUL' AND gi.tonpays_v2_paid_amount > 0
       AND NOT (gi.provider_status='rejected' AND gi.last_successful_inquiry_at IS NOT NULL AND EXISTS (
         SELECT 1 FROM gateway_invoice_provider_facts f WHERE f.tenant_id=gi.tenant_id
           AND f.payment_id=gi.payment_id AND f.reject_reasons='["other"]'::jsonb)))) AND NOT EXISTS
    (SELECT 1 FROM tonpays_v2_refund_reconciliations r WHERE r.tenant_id = gi.tenant_id AND r.payment_id = gi.payment_id AND r.status = 'paid')`)})`;
}

// A late marker survives the wallet credit. Only an unreversed exact principal
// linked to this customer and payment resolves it for archival. Partial credits
// stay visible until their own reconciliation is complete.
export function matchingLateCredit(requirePrincipal: boolean): SQL {
  return sql`EXISTS (SELECT 1 FROM wallet_entries w
    WHERE w.tenant_id = ${payments.tenantId} AND w.payment_id = ${payments.id}
      AND w.reference = ${payments.id}::text || ':late-credit'
      AND w.customer_id = ${payments.customerId} AND w.order_id IS NULL
      AND w.direction = 'CREDIT' AND w.reason = 'GATEWAY_LATE_CREDIT'
      AND w.currency = ${payments.currency} ${requirePrincipal ? sql`AND w.amount = ${payments.amount}` : sql``}
      AND NOT EXISTS (SELECT 1 FROM wallet_entries reversal
        WHERE reversal.tenant_id=w.tenant_id AND reversal.customer_id=w.customer_id
          AND reversal.reverses_entry_id=w.id))`;
}

// A signed approval may arrive even after the case was archived. Include
// unprocessed deliveries, since only a verified inquiry can resolve a conflict.
function noConflictingApproval(): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM tonpays_v2_callback_inbox c
    WHERE c.tenant_id=gi.tenant_id AND c.provider_account_id=gi.tonpays_v2_account_id
      AND c.invoice_id=gi.provider_invoice_id AND c.order_id=gi.provider_order_id
      AND c.event='invoice.approved')`;
}

// Re-evaluate on every read so a later obligation resurfaces even a previously archived row.
export function archivable(): SQL {
  return sql`(${payments.state} IN ('CONFIRMED','FAILED','CANCELLED','EXPIRED')
   AND NOT ${pendingPayout()}
   AND (${payments.method} <> 'GATEWAY' OR ${invoiceWhere(sql`
     (gi.creation_state = 'CREATE_FAILED' OR gi.outcome IN ('SETTLED','ALREADY_SETTLED','UNSUCCESSFUL','LATE_CREDITED'))
     AND NOT COALESCE((gi.provider='TONPAYS_V2' AND gi.outcome='UNSUCCESSFUL'
       AND (gi.provider_status IN ('processing','approved','need_action_more')
         OR NOT ${noConflictingApproval()})),false)
     AND CASE WHEN gi.outcome = 'LATE_CREDITED' THEN ${matchingLateCredit(true)}
              ELSE gi.late_completion_observed_at IS NULL END
     AND CASE WHEN gi.provider='TONPAYS_V2' AND gi.outcome='UNSUCCESSFUL'
                   AND ${payments.state}='EXPIRED' AND ${auditedAbsence()}
              THEN ${uncontestedMissingInvoice()} AND NOT ${receiptFiledCondition()}
                   AND ${payments.customerSignalledAt} IS NULL AND ${payments.providerReviewUntil} IS NULL
                   AND ${payments.evidenceKind} IS NULL
              WHEN gi.provider='TONPAYS_V2' AND gi.outcome='UNSUCCESSFUL'
                   AND gi.creation_state='CREATE_UNKNOWN'
              THEN gi.provider_invoice_id IS NOT NULL AND gi.last_inquiry_error_code IS NULL
                   AND gi.last_successful_inquiry_at=gi.last_inquiry_at
                   AND gi.provider_status IN ('cancelled','rejected') AND gi.provider_paid IS FALSE
              ELSE gi.last_inquiry_error_code IS NULL END
     AND NOT COALESCE(${partialStatus()},false)
     AND NOT EXISTS (SELECT 1 FROM gateway_receipt_submissions s WHERE s.tenant_id=gi.tenant_id AND s.payment_id=gi.payment_id
       AND (s.state IN ('QUEUED','SENDING') OR (s.state='UNKNOWN' AND s.inquiry_resolved_at IS NULL)))`)})
   AND (${payments.method} <> 'MANUAL_TRANSFER' OR ${payments.state} IN ('CONFIRMED','FAILED')
     OR (${payments.customerSignalledAt} IS NULL AND NOT ${receiptFiledCondition()})))`;
}

export function operationallyArchived(): SQL {
  return sql`(${payments.archivedAt} IS NOT NULL AND ${archivable()})`;
}

/**
 * An OPERATOR's refund still open against the payment: REQUESTED or AWAITING_EXTERNAL, and not
 * a service refund request's reservation — that one is settled by its own workflow, and
 * `RefundService.complete`/`fail` refuse it (review of PR #243, CX3). The classifier's
 * `refundOpen` fact, and the `REFUND_IN_PROGRESS` arm of `NEEDS_ACTION`. A reservation is
 * still `REFUND_RELATED`.
 */
export function openRefundCondition(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM refunds r
     WHERE r.tenant_id = ${payments.tenantId}
       AND r.payment_id = ${payments.id}
       AND r.state IN ('REQUESTED', 'AWAITING_EXTERNAL')
       AND NOT EXISTS (
         SELECT 1 FROM service_refund_requests s
          WHERE s.tenant_id = r.tenant_id AND s.refund_id = r.id))`;
}

/** At least one receipt filed against the payment: the classifier's `receiptFiled` fact. */
export function receiptFiledCondition(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM payment_receipts pr
     WHERE pr.tenant_id = ${payments.tenantId}
       AND pr.payment_id = ${payments.id})`;
}

/**
 * Something is left to refund: the principal exceeds what the consuming refunds (REQUESTED,
 * AWAITING_EXTERNAL, COMPLETED) hold — `refundableMinor` in SQL. The classifier's
 * `refundRemaining` fact; the server still decides the amount under the payment's lock.
 */
export function refundRemainingCondition(): SQL {
  return sql`${payments.amount} > coalesce((
    SELECT sum(r.amount) FROM refunds r
     WHERE r.tenant_id = ${payments.tenantId}
       AND r.payment_id = ${payments.id}
       AND r.state IN ('REQUESTED', 'AWAITING_EXTERNAL', 'COMPLETED')), 0)`;
}

/** A refund COMPLETED against the payment: the classifier's `refundCompleted` fact. */
export function completedRefundCondition(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM refunds r
     WHERE r.tenant_id = ${payments.tenantId}
       AND r.payment_id = ${payments.id}
       AND r.state = 'COMPLETED')`;
}

/**
 * `paymentNeedsAction` of `paymentSituationOf` (contracts, `payment-situations.ts`) in SQL,
 * arm by arm, each one a payment with an existing command as its exit:
 *
 * - `RECEIPT_UNDER_REVIEW`: a PENDING manual transfer holding a filed receipt, with no late
 *   approval, provider review or partial ahead of it in the classifier's precedence;
 * - every UNKNOWN (reconciliation);
 * - `REFUND_IN_PROGRESS`: CONFIRMED with an operator's refund still open.
 *
 * Late or partial money on a payment that already ended is deliberately absent: nothing in
 * the domain resolves it (`OQ-WP11A-03`), so here it would never leave. It stays in its own
 * facet. `payment-situations.test.ts` (integration) holds this and the classifier to the same
 * answer over every arm.
 */
function needsActionCondition(): SQL {
  return sql`(
    ${receiptReviewCondition()}
    OR ${payments.state} = 'UNKNOWN'
    OR (${payments.state} = 'CONFIRMED' AND ${openRefundCondition()})
  )`;
}

/**
 * R12 F3 item 8: a card-to-card transfer waiting for its receipt to be decided — PENDING, a
 * receipt filed, not in a provider review, not late or partial. The receipt arm of
 * `NEEDS_ACTION`, written ONCE: that queue, the `RECEIPT_REVIEW` queue and the Web Admin's nav
 * counter are all this predicate, so none of them can disagree about what is waiting.
 */
export function receiptReviewCondition(): SQL {
  return sql`(${payments.state} = 'PENDING'
      AND ${payments.method} = 'MANUAL_TRANSFER'
      AND ${receiptFiledCondition()}
      AND ${payments.providerReviewUntil} IS NULL
      AND NOT ${paymentOpsQueueCondition('LATE_COMPLETION')}
      AND NOT ${paymentOpsQueueCondition('PARTIAL')})`;
}

/** The payment's own `gateway_invoices` row satisfies `condition` (aliased `gi`). */
function invoiceWhere(condition: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM gateway_invoices gi
     WHERE gi.tenant_id = ${payments.tenantId}
       AND gi.payment_id = ${payments.id}
       AND ${condition})`;
}

function textList(values: readonly string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

function statusIn(values: readonly string[]): SQL {
  return values.length === 0 ? sql`false` : sql`gi.provider_status IN (${textList(values)})`;
}

/**
 * `reconcilableNow` (`domain/gateway-reconciliation.ts`) in SQL, one arm per provider in the
 * evidence table. A provider with no vocabulary has no arm, so it is never reconcilable —
 * exactly the TypeScript's answer.
 */
function reconcilableEvidence(): SQL {
  const arms = reconciliationVocabularies().map((v) => {
    const approving = statusIn(v.confirmed);
    const confirmable = v.confirmRequiresReference
      ? sql`(${approving} AND gi.provider_paid IS TRUE AND gi.provider_charge_id IS NOT NULL)`
      : sql`(${approving} AND gi.provider_paid IS TRUE)`;
    const failable = v.failsUnpaidApproval
      ? sql`(${statusIn(v.failed)} OR (${approving} AND gi.provider_paid IS NOT TRUE))`
      : statusIn(v.failed);
    return sql`(gi.provider = ${v.provider} AND gi.provider_status IS NOT NULL AND (${confirmable} OR ${failable}))`;
  });
  arms.push(closedV2Failure());
  return sql`(CASE WHEN gi.outcome='LATE_CREDITED' THEN ${matchingLateCredit(true)}
    WHEN gi.outcome IN ('SETTLED','ALREADY_SETTLED') THEN false
    ELSE (${sql.join(arms, sql` OR `)}) END)`;
}

/**
 * A provider receipt the customer has SENT for this payment that the provider has not yet
 * answered, or whose answer is still being decided (`docs/tonpays-telegram-gateway-audit.md`
 * §9.6.3 f; independent review F3): queued, on the wire, accepted, or lost and not yet
 * resolved by an inquiry. Money the customer has very probably moved — the manual-transfer
 * precedent is `customer_signalled_at`. Raw SQL over the submissions table, correlated on
 * the payment row, so the predicate composes into any payments query.
 */
export function receiptInFlight(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM gateway_receipt_submissions s
     WHERE s.tenant_id = ${payments.tenantId}
       AND s.payment_id = ${payments.id}
       AND (s.state IN ('QUEUED', 'SENDING', 'ACCEPTED')
            OR (s.state = 'UNKNOWN' AND s.inquiry_resolved_at IS NULL)))`;
}

function historicalOther(): SQL {
  return sql`(gi.provider_status='rejected' AND gi.tonpays_v2_paid_amount > 0
        AND gi.tonpays_v2_refund_url IS NULL AND gi.last_successful_inquiry_at=gi.last_inquiry_at
        AND COALESCE(gi.tonpays_v2_overpayment_amount,0)=0
        AND gi.creation_state='CREATED' AND gi.provider_invoice_id IS NOT NULL AND gi.tonpays_v2_account_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM gateway_invoice_provider_facts f WHERE f.tenant_id=gi.tenant_id
          AND f.payment_id=gi.payment_id AND f.observed_at=gi.outcome_at
          AND f.observed_at <= gi.last_successful_inquiry_at
          AND f.reject_reasons='["other"]'::jsonb))`;
}

export function historicalV2Rejection(): SQL {
  return invoiceWhere(sql`gi.provider='TONPAYS_V2' AND ${historicalOther()}`);
}

// Only a terminal unpaid attempt, an explicit closed rejection, or a verified full return.
function closedV2Failure(): SQL {
  return sql`(gi.provider='TONPAYS_V2' AND gi.outcome='UNSUCCESSFUL'
    AND ${noConflictingApproval()} AND NOT ${receiptInFlight()} AND NOT ${pendingPayout()}
    AND gi.provider_paid IS FALSE AND gi.last_inquiry_at IS NOT NULL AND gi.last_inquiry_error_code IS NULL
    AND (gi.last_webhook_at IS NULL OR gi.last_webhook_at <= gi.last_inquiry_at)
    AND gi.late_completion_observed_at IS NULL AND gi.provider_status IN ('rejected','cancelled')
    AND ((gi.tonpays_v2_paid_amount=0 AND gi.tonpays_v2_refund_url IS NULL)
      OR ${historicalOther()}
      OR (gi.provider_status='rejected' AND gi.tonpays_v2_paid_amount > 0 AND EXISTS (
        SELECT 1 FROM tonpays_v2_refund_reconciliations r WHERE r.tenant_id=gi.tenant_id
        AND r.payment_id=gi.payment_id AND r.provider_account_id=gi.tonpays_v2_account_id
        AND r.invoice_id=gi.provider_invoice_id AND r.amount=gi.tonpays_v2_paid_amount
        AND r.currency='IRR' AND r.status='paid'))))`;
}

// A 404 is a reason to consult support, never evidence to close automatically.
// Only a lost create with a post-expiry lookup under the original account can
// accept the owner's separate attestation. Include unprocessed signed events.
export function canConfirmTonPaysAbsence(): SQL {
  return invoiceWhere(sql`gi.outcome IS NULL AND ${uncontestedMissingInvoice()}`);
}

// Older workers cleared the original send timestamp to schedule a same-order
// retry. Recover the uncertainty from the original audit, never invent a timestamp.
export function lostV2CreateAudit(tenant: SQLWrapper, payment: SQLWrapper, order: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=${tenant}
    AND a.entity_type='Payment' AND a.entity_id=${payment}::text
    AND a.action='gateway_invoice.create_unknown' AND a.result='SUCCESS'
    AND a.actor_type='SYSTEM_JOB' AND a.after->>'provider'='TONPAYS_V2'
    AND a.after->>'providerOrderId'=${order})`;
}

// The retained CREATE_UNKNOWN and order-ID 404 are historical evidence. Only a
// successful, order-bound owner declaration can qualify them for archival.
function auditedAbsence(): SQL {
  return sql`EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=gi.tenant_id
    AND a.entity_type='Payment' AND a.entity_id=gi.payment_id::text
    AND a.action='payment.operations.confirm_absence' AND a.result='SUCCESS'
    AND a.actor_type='WEB_ADMIN' AND a.actor_id IS NOT NULL
    AND a.after->>'providerOrderId'=gi.provider_order_id
    AND a.after->>'noObligation'='true' AND length(a.after->>'supportReference')>0
    AND a.after->>'confirmedAt'=to_char(gi.outcome_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
}

// Every signed event for this order contradicts an absence declaration,
// including events still in the inbox before an invoice ID has been adopted.
function uncontestedMissingInvoice(): SQL {
  return sql`gi.provider='TONPAYS_V2' AND gi.payment_lane='ORDINARY'
    AND gi.bot_instance_id IS NOT NULL AND gi.creation_state='CREATE_UNKNOWN'
    AND (gi.creation_sent_at IS NOT NULL OR (gi.creation_attempts > 0 AND
      ${lostV2CreateAudit(sql`gi.tenant_id`, sql`gi.payment_id`, sql`gi.provider_order_id`)}))
    AND gi.creation_claimed_until IS NULL
    AND gi.creation_error_code IS DISTINCT FROM 'order_id_already_used'
    AND gi.provider_invoice_id IS NULL AND gi.hinted_invoice_id IS NULL
    AND gi.provider_charge_id IS NULL
    AND gi.inquiry_claimed_until IS NULL AND gi.next_inquiry_at IS NULL
    AND gi.last_inquiry_at >= ${payments.expiresAt} AND gi.last_inquiry_error_code=${TONPAYS_V2_ORDER_NOT_FOUND}
    AND gi.last_successful_inquiry_at IS NULL AND gi.provider_status IS NULL
    AND gi.provider_paid IS NOT TRUE AND COALESCE(gi.tonpays_v2_paid_amount,0)=0
    AND gi.tonpays_v2_refund_url IS NULL AND COALESCE(gi.tonpays_v2_overpayment_amount,0)=0
    AND gi.late_completion_observed_at IS NULL AND gi.last_webhook_at IS NULL
    AND EXISTS (SELECT 1 FROM payment_gateway_credentials k WHERE k.tenant_id=gi.tenant_id
      AND k.id=gi.tonpays_v2_account_id AND k.provider=gi.provider
      AND k.api_key_set_at=(gi.tonpays_v2_mode->>'credentialSetAt')::timestamptz)
    AND NOT EXISTS (SELECT 1 FROM tonpays_v2_callback_inbox c WHERE c.tenant_id=gi.tenant_id
      AND c.provider_account_id=gi.tonpays_v2_account_id AND c.order_id=gi.provider_order_id)
    AND NOT EXISTS (SELECT 1 FROM gateway_receipt_submissions s WHERE s.tenant_id=gi.tenant_id AND s.payment_id=gi.payment_id)
    AND NOT EXISTS (SELECT 1 FROM gateway_provider_requests r WHERE r.tenant_id=gi.tenant_id AND r.payment_id=gi.payment_id)
    AND NOT EXISTS (SELECT 1 FROM wallet_entries w WHERE w.tenant_id=gi.tenant_id AND w.payment_id=gi.payment_id)`;
}

export function canCloseV2Failure(): SQL {
  return invoiceWhere(closedV2Failure());
}

function partialStatus(): SQL {
  const arms = (
    Object.entries(PARTIAL_PAYMENT_STATUSES) as [PaymentGatewayProvider, readonly string[]][]
  ).map(([provider, statuses]) => sql`(gi.provider = ${provider} AND ${statusIn(statuses)})`);
  return arms.length === 0 ? sql`false` : sql`(${sql.join(arms, sql` OR `)})`;
}
