import {
  COMMERCE_ERROR_CODES,
  digitalAdminOrderIdSchema,
  errors,
  type ActorContext,
  type DigitalAdminOrderDetail,
  type DigitalAdminOrderFilters,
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

export interface DigitalAdminOrdersRepository {
  list(
    scope: TenantContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    filters: DigitalAdminOrderFilters,
    tx: TransactionScope,
  ): Promise<DigitalAdminOrderRow[]>;
  detail(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<DigitalAdminOrderDetail | null>;
}

export class DigitalAdminOrdersService {
  constructor(
    private readonly guard: Pick<PermissionGuard, 'check'>,
    private readonly uow: Pick<UnitOfWork<TransactionScope>, 'runSnapshot'>,
    private readonly repository: DigitalAdminOrdersRepository,
  ) {}

  async list(
    scope: TenantContext,
    actor: ActorContext,
    limit: number,
    cursor: DigitalOrderPosition | null,
    filters: DigitalAdminOrderFilters,
  ) {
    await this.guard.check(scope, actor, 'digital.orders.view');
    if (filters.customerTelegramId !== undefined)
      await this.guard.check(scope, actor, 'users.view');
    const items = await this.uow.runSnapshot(scope, (tx) =>
      this.repository.list(scope, limit + 1, cursor, filters, tx),
    );
    const page = items.slice(0, limit);
    return { items: page, next: items.length > limit ? (page.at(-1) ?? null) : null };
  }

  async detail(scope: TenantContext, actor: ActorContext, input: unknown) {
    await this.guard.check(scope, actor, 'digital.orders.view');
    const id = digitalAdminOrderIdSchema.parse(input);
    const result = await this.uow.runSnapshot(scope, (tx) => this.repository.detail(scope, id, tx));
    if (result === null)
      throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
    return result;
  }
}
