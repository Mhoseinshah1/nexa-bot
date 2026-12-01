import { sql } from 'drizzle-orm';
import type { TenantContext, UserId } from '@nexa/contracts';
import type { Container } from '../../container.js';
import { DrizzleCustomerRepository } from '../../modules/commerce/customers/infrastructure/drizzle-customer.repository.js';
import { services, serviceListButton } from '../../surfaces/telegram/runtime/service-card-flow.js';
import { ADOPT_AUDIT } from './apply.js';
import { readonly, serviceSnapshot, type Plan } from './plan.js';
import { sha256 } from './report.js';

export async function verify(
  container: Container,
  scope: TenantContext,
  plan: Plan,
  planSha256: string,
  approvalsSha256: string,
  invoiceKeys: readonly string[],
) {
  if (plan.tenantId !== scope.tenantId) throw new Error('APPROVAL_MISMATCH');
  const facts = await readonly(
    container,
    scope,
    async (tx) =>
      (
        await tx.execute<{
          service_id: string;
          key: string;
          actual: Record<string, unknown> | null;
          recorded: Record<string, unknown>;
          other_customer: string | null;
        }>(sql`
    SELECT a.entity_id AS service_id, a.after->>'invoiceKey' AS key, a.after AS recorded,
           CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
            'customerId', s.customer_id, 'panelId', s.panel_id, 'productId', o.product_id,
            'sourceRef', s.source_ref, 'state', s.state, 'isTest', s.is_test, 'username', s.provider_username,
            'subscriptionUrl', s.subscription_url, 'deliveryState', s.delivery_state,
            'usedBytes', s.traffic_used_bytes::text, 'limitBytes', s.traffic_limit_bytes::text,
            'expiresAt', s.expires_at, 'soldAt', o.settled_at, 'orderOrigin', o.origin, 'orderTotal', o.total_amount::text
           ) END AS actual,
           (SELECT c.id FROM customers c WHERE c.tenant_id = a.tenant_id
              AND c.id <> s.customer_id ORDER BY c.id LIMIT 1) AS other_customer
    FROM audit_logs a LEFT JOIN services s ON s.id::text = a.entity_id AND s.tenant_id = a.tenant_id
    LEFT JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
    WHERE a.tenant_id = ${scope.tenantId} AND a.action = ${ADOPT_AUDIT} AND a.result = 'SUCCESS'
      AND a.after->>'planSha256' = ${planSha256} AND a.after->>'approvalsSha256' = ${approvalsSha256}
  `)
      ).rows,
  );

  const verified: { key: string; serviceId?: string; outcome: string }[] = [];
  const repo = new DrizzleCustomerRepository(container.database.db);
  const byKey = new Map(facts.map((fact) => [fact.key, fact]));
  const restoredIds = new Set(facts.map((fact) => fact.service_id));
  for (const key of invoiceKeys) {
    const item = plan.items.find((row) => row.key === key);
    const fact = byKey.get(key);
    if (item === undefined || fact?.actual == null) {
      verified.push({ key, outcome: 'MISSING_ADOPTION_EVIDENCE' });
      continue;
    }
    const actual = fact.actual;
    const expected = item.row;
    const acceptedUsage = fact.recorded.usage as {
      usedBytes: string;
      limitBytes: string;
      expiresAt: string | null;
    };
    const fieldMatches = [
      'username',
      'panelId',
      'customerId',
      'productId',
      'sourceRef',
      'state',
      'deliveryState',
      'orderOrigin',
      'orderTotal',
      'isTest',
    ].every((field) => actual[field] === expected[field as keyof typeof expected]);
    const linkMatches =
      (typeof actual.subscriptionUrl === 'string' ? sha256(actual.subscriptionUrl) : null) ===
      expected.subscriptionUrlSha256;
    const expiry =
      typeof actual.expiresAt === 'string' ? new Date(actual.expiresAt).toISOString() : null;
    const soldAt = typeof actual.soldAt === 'string' ? new Date(actual.soldAt).toISOString() : null;
    const figuresMatch =
      soldAt === expected.soldAt &&
      actual.usedBytes === acceptedUsage.usedBytes &&
      actual.limitBytes === acceptedUsage.limitBytes &&
      expiry === acceptedUsage.expiresAt;
    const customer = await repo.findById(scope, item.customerId as UserId);
    let listMatches = false;
    let pages = 1;
    if (customer !== null) {
      for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
        const page = await container.provisioning.pageForCustomer(scope, customer.id, pageNumber);
        pages = page.pages;
        const service = page.items.find((row) => row.id === fact.service_id);
        if (service !== undefined) {
          const expectedButton = serviceListButton(service, container.clock.now());
          const reply = await services(container.botRuntime, scope, customer, pageNumber);
          listMatches = reply.buttons.some(
            (button) =>
              'data' in button && 'data' in expectedButton && button.data === expectedButton.data,
          );
          break;
        }
      }
    }
    let otherListMatches = true;
    if (fact.other_customer !== null) {
      const other = await container.provisioning.pageForCustomer(
        scope,
        fact.other_customer as UserId,
        1,
        expected.username,
      );
      otherListMatches = !other.items.some((service) => service.id === fact.service_id);
    }
    const snapshotMatches = await readonly(container, scope, async (tx) => {
      const current =
        (await serviceSnapshot(tx, scope, [item.customerId])).get(item.customerId) ?? {};
      const allowedChanges = new Set(restoredIds);
      // A superseded ended row keeps its original state and amounts. Only this specific
      // source-ref change is expected on a previous row of the owner.
      for (const sibling of plan.items.filter(
        (row) => row.customerId === item.customerId && row.row.supersedeEnded && byKey.has(row.key),
      )) {
        const superseded = await tx.execute<{ id: string; original_hash: string }>(sql`
          SELECT s.id, (to_jsonb(s) || jsonb_build_object('source_ref', ${sibling.row.sourceRef}))::text AS original_hash
          FROM services s WHERE tenant_id = ${scope.tenantId} AND customer_id = ${item.customerId}
            AND state = 'TERMINATED' AND source_ref = ${`invoice-superseded:${sibling.key}`}
        `);
        const ended = superseded.rows[0];
        if (ended !== undefined && item.beforeServices[ended.id] === sha256(ended.original_hash))
          allowedChanges.add(ended.id);
      }
      return (
        Object.entries(item.beforeServices).every(
          ([id, hash]) => allowedChanges.has(id) || current[id] === hash,
        ) &&
        Object.keys(current).every(
          (id) => allowedChanges.has(id) || Object.hasOwn(item.beforeServices, id),
        )
      );
    });
    verified.push({
      key,
      serviceId: fact.service_id,
      outcome:
        fieldMatches &&
        linkMatches &&
        figuresMatch &&
        listMatches &&
        otherListMatches &&
        snapshotMatches
          ? 'VERIFIED'
          : 'VERIFY_FAILED',
    });
  }
  return verified;
}
