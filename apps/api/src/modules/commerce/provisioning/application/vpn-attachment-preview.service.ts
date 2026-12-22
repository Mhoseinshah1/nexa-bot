import {
  customerVpnAttachmentPreviewRequestSchema,
  productIdSchema,
  userIdSchema,
  type ActorContext,
  type Clock,
  type CustomerVpnAttachmentPreviewResponse,
  type TenantContext,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { ProductRepository } from '../../catalog/application/ports.js';
import type { CustomerRepository } from '../../customers/application/ports.js';
import type { ServiceRefreshService } from './service-refresh.service.js';

interface PreviewDeps {
  readonly guard: Pick<PermissionGuard, 'check'>;
  readonly customers: Pick<CustomerRepository, 'findById'>;
  readonly products: Pick<ProductRepository, 'findById'>;
  readonly claimed: (username: string) => Promise<boolean>;
  readonly account: Pick<ServiceRefreshService, 'readExistingPanelAccount'>;
  readonly clock: Clock;
}

export class VpnAttachmentPreviewService {
  constructor(private readonly deps: PreviewDeps) {}

  async preview(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    body: unknown,
  ): Promise<CustomerVpnAttachmentPreviewResponse> {
    await this.deps.guard.check(scope, actor, 'users.view');
    await this.deps.guard.check(scope, actor, 'services.edit');
    await this.deps.guard.check(scope, actor, 'catalog.view');
    await this.deps.guard.check(scope, actor, 'panels.view');
    const input = customerVpnAttachmentPreviewRequestSchema.parse(body);

    // Unmanaged provider accounts have no bot custody to prove in a bot-scoped desk.
    if (scope.botInstanceId !== null) return { outcome: 'UNAVAILABLE' };
    const parsedCustomer = userIdSchema.safeParse(customerId);
    if (!parsedCustomer.success) return { outcome: 'NOT_FOUND' };
    const [customer, product] = await Promise.all([
      this.deps.customers.findById(scope, parsedCustomer.data),
      this.deps.products.findById(scope, productIdSchema.parse(input.productId)),
    ]);
    if (customer === null || product === null) return { outcome: 'NOT_FOUND' };
    if (customer.status !== 'ACTIVE' || product.status !== 'ACTIVE')
      return { outcome: 'UNAVAILABLE' };

    // Host aliases can share an account, so an existing claim is checked across the
    // installation and no owner or panel identity comes out of that check.
    if (await this.deps.claimed(input.username)) return { outcome: 'UNAVAILABLE' };
    const result = await this.deps.account.readExistingPanelAccount(
      scope,
      input.panelId,
      input.username,
    );
    if (result.outcome !== 'FOUND') return result;
    if (await this.deps.claimed(input.username)) return { outcome: 'UNAVAILABLE' };

    const { usage } = result;
    const plan = product.specification;
    const observedAt = this.deps.clock.now();
    const trafficKnown = !usage.omittedAllowanceFields?.includes('totalBytes');
    const expiryKnown = !usage.omittedAllowanceFields?.includes('expiresAt');
    const planTotal = plan.trafficBytes === 0n ? null : plan.trafficBytes;
    const remaining =
      !trafficKnown || usage.totalBytes === null
        ? null
        : usage.usedBytes >= usage.totalBytes
          ? 0n
          : usage.totalBytes - usage.usedBytes;
    const differences: Extract<
      CustomerVpnAttachmentPreviewResponse,
      { outcome: 'FOUND' }
    >['differences'] = [];
    if (product.panelId !== input.panelId) differences.push('PANEL');
    if (!trafficKnown || usage.totalBytes !== planTotal) differences.push('TRAFFIC');
    const daysLeft =
      usage.expiresAt === null
        ? null
        : Math.max(0, Math.ceil((usage.expiresAt.getTime() - observedAt.getTime()) / 86_400_000));
    if (!expiryKnown || daysLeft !== (plan.durationDays === 0 ? null : plan.durationDays))
      differences.push('EXPIRY');
    if (plan.deviceLimit !== null) differences.push('DEVICE_LIMIT_UNVERIFIED');
    return {
      outcome: 'FOUND',
      panelRevision: result.panelRevision,
      observedAt: observedAt.toISOString(),
      status: result.status,
      usedBytes: usage.usedBytes.toString(),
      totalBytes: trafficKnown ? (usage.totalBytes?.toString() ?? null) : null,
      remainingBytes: remaining?.toString() ?? null,
      trafficKnown,
      expiresAt: expiryKnown ? (usage.expiresAt?.toISOString() ?? null) : null,
      expiryKnown,
      planTrafficBytes: plan.trafficBytes.toString(),
      planDurationDays: plan.durationDays,
      differences,
    };
  }
}
