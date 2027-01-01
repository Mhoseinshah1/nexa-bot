import {
  COMMERCE_ERROR_CODES,
  digitalAdminOrderIdSchema,
  errors,
  type ActorContext,
  type DigitalAdminOrderDetail,
  type DigitalAdminOrderFilters,
  type DigitalAdminOrderListRow,
  type DigitalAdminOrderPage,
  type DigitalAdminOrderRow,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';

export interface DigitalOrderPosition {
  readonly id: string;
  readonly createdAt: string;
}

/** What an order is called, came to and was bought by: read for a page at once. */
export type DigitalOrderSummary = Pick<
  Required<DigitalAdminOrderListRow>,
  'lineTitle' | 'total' | 'customer'
>;

export interface DigitalAdminOrdersRepository {
  /** One read of the lines and one of the orders with their customers, never one per row. */
  summaries(
    scope: TenantContext,
    ids: readonly string[],
    tx: TransactionScope,
  ): Promise<ReadonlyMap<string, DigitalOrderSummary>>;
  list(
    scope: TenantContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    filters: DigitalAdminOrderFilters,
    tx: TransactionScope,
  ): Promise<DigitalAdminOrderRow[]>;
  totals(
    scope: TenantContext,
    filters: DigitalAdminOrderFilters,
    tx: TransactionScope,
  ): Promise<DigitalAdminOrderPage['totals']>;
  detail(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<Omit<DigitalAdminOrderDetail, 'uncertainPaymentId'> | null>;
  uncertainPayment(
    scope: TenantContext,
    orderId: string,
    tx: TransactionScope,
  ): Promise<string | null>;
}

export class DigitalAdminOrdersService {
  constructor(
    private readonly guard: Pick<PermissionGuard, 'check' | 'has'>,
    private readonly uow: Pick<UnitOfWork<TransactionScope>, 'runSnapshot'>,
    private readonly repository: DigitalAdminOrdersRepository,
  ) {}

  async list(
    scope: TenantContext,
    actor: ActorContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    filters: DigitalAdminOrderFilters,
    includeSummary = false,
  ) {
    await this.guard.check(scope, actor, 'digital.orders.view');
    if (filters.customerTelegramId !== undefined)
      await this.guard.check(scope, actor, 'users.view');
    // The keys the digital payment list and the customer pages charge for the same facts.
    const mayAmounts =
      includeSummary && (await this.guard.has(scope, actor, 'digital.payments.view'));
    const mayUsers = includeSummary && (await this.guard.has(scope, actor, 'users.view'));
    const { items, totals, summaries } = await this.uow.runSnapshot(scope, async (tx) => {
      const items = await this.repository.list(scope, limit + 1, cursor, filters, tx);
      const ids = items.slice(0, limit).map((item) => item.id);
      return {
        items,
        totals: await this.repository.totals(scope, filters, tx),
        summaries: includeSummary ? await this.repository.summaries(scope, ids, tx) : null,
      };
    });
    const page = items.slice(0, limit);
    const restricted: NonNullable<DigitalAdminOrderListRow['restricted']> = [
      ...(mayAmounts ? [] : (['TOTAL'] as const)),
      ...(mayUsers ? [] : (['CUSTOMER'] as const)),
    ];
    return {
      items: page.map((item): DigitalAdminOrderListRow => {
        if (summaries === null) return item;
        const found = summaries.get(item.id);
        return {
          ...item,
          lineTitle: found?.lineTitle ?? null,
          ...(mayAmounts && found !== undefined ? { total: found.total } : {}),
          ...(mayUsers && found !== undefined ? { customer: found.customer } : {}),
          restricted,
        };
      }),
      next: items.length > limit ? (page.at(-1) ?? null) : null,
      totals,
    };
  }

  async detail(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalAdminOrderDetail> {
    await this.guard.check(scope, actor, 'digital.orders.view');
    const id = digitalAdminOrderIdSchema.parse(input);
    // Offered only to somebody the close command would accept.
    const maySettle = await this.guard.has(scope, actor, 'digital.reconcile');
    const result = await this.uow.runSnapshot(scope, async (tx) => {
      const found = await this.repository.detail(scope, id, tx);
      if (found === null) return null;
      return {
        ...found,
        uncertainPaymentId: maySettle
          ? await this.repository.uncertainPayment(scope, id, tx)
          : null,
      };
    });
    if (result === null)
      throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
    return result;
  }
}
