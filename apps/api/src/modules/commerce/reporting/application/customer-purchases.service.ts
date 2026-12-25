import {
  BUSINESS_DOMAINS,
  COMMERCE_ERROR_CODES,
  CUSTOMER_PURCHASE_PERMISSIONS,
  CUSTOMER_PURCHASES_PAGE,
  customerPurchasesQuerySchema,
  errors,
  userIdSchema,
  type ActorContext,
  type CustomerPurchasesPage,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { CustomerPurchaseReader } from './ports.js';
import { positionOf } from './reporting.service.js';

/**
 * One customer's purchases from the whole shop. `users.view` is charged; a section is read only
 * for a viewer who may open its orders, and is otherwise named in `withheld`.
 */
export class CustomerPurchasesService {
  constructor(
    private readonly deps: {
      readonly guard: PermissionGuard;
      readonly customers: { findById(scope: TenantContext, id: UserId): Promise<object | null> };
      readonly reader: Pick<CustomerPurchaseReader, 'purchases' | 'totals'>;
    },
  ) {}

  async list(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: unknown,
  ): Promise<CustomerPurchasesPage> {
    await this.deps.guard.check(scope, actor, 'users.view');
    const { section, cursor } = customerPurchasesQuerySchema.parse(input);
    const customer = userIdSchema.safeParse(id);
    if (!customer.success || (await this.deps.customers.findById(scope, customer.data)) === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }
    const held = await this.deps.guard.permissionsOf(scope, actor);
    const readable = BUSINESS_DOMAINS.filter((one) => held.has(CUSTOMER_PURCHASE_PERMISSIONS[one]));
    const [rows, totals] = await Promise.all([
      this.deps.reader.purchases(
        scope,
        customer.data,
        {
          sections: readable.filter((one) => section === 'ALL' || one === section),
          after: positionOf(cursor),
        },
        CUSTOMER_PURCHASES_PAGE + 1,
      ),
      this.deps.reader.totals(scope, customer.data, readable),
    ]);
    const page = rows.slice(0, CUSTOMER_PURCHASES_PAGE);
    return {
      items: page.map(({ cursor: _cursor, ...item }) => item),
      nextCursor: rows.length > CUSTOMER_PURCHASES_PAGE ? (page.at(-1)?.cursor ?? null) : null,
      totals,
      withheld: BUSINESS_DOMAINS.filter((one) => !readable.includes(one)),
    };
  }
}
