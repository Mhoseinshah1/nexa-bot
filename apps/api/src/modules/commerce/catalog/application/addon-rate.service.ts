import {
  ADDON_QUANTITY_STEP,
  ADDON_RATES_MAX,
  COMMERCE_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  errors,
  productStatusRequestSchema,
  saveAddonRateRequestSchema,
  type ActorContext,
  type AddonRate,
  type AddonRateKind,
  type CatalogItemDeletedResponse,
  type IdGenerator,
  type IdempotencyStore,
  type SalesCurrencyCode,
  type TenantContext,
  uuidV7Schema,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { PRODUCT_EDIT_PERMISSION, PRODUCT_VIEW_PERMISSION } from './product.service.js';
import type { ServiceAddonServiceDeps } from './addon.service.js';

export interface AddonRateRecord {
  readonly id: string;
  readonly kind: AddonRateKind;
  readonly title: string;
  readonly active: boolean;
  readonly panelId: string | null;
  readonly productId: string | null;
  readonly unitPrice: bigint;
  readonly currency: SalesCurrencyCode;
  readonly min: number;
  readonly max: number;
  readonly version: number;
  readonly updatedAt: Date;
}

export interface AddonRateRepository {
  list(scope: TenantContext): Promise<AddonRateRecord[]>;
  count(scope: TenantContext, tx: TransactionScope): Promise<number>;
  findById(scope: TenantContext, id: string, tx?: unknown): Promise<AddonRateRecord | null>;
  insert(scope: TenantContext, rate: AddonRateRecord, tx: TransactionScope): Promise<void>;
  /** False when the row is not at `expected` any more. */
  update(
    scope: TenantContext,
    rate: AddonRateRecord,
    expected: number,
    tx: TransactionScope,
  ): Promise<boolean>;
  /** Withdraws it for good and keeps the row. False when there was nothing left to delete. */
  delete(scope: TenantContext, id: string, now: Date, tx: TransactionScope): Promise<boolean>;
  /** The one active rate for a service: its product's before its panel's before everybody's. */
  rateFor(
    scope: TenantContext,
    kind: AddonRateKind,
    service: { readonly panelId: string; readonly productId: string | null },
    currency: string,
    tx?: unknown,
  ): Promise<AddonRateRecord | null>;
}

const view = ({ unitPrice, updatedAt, ...rate }: AddonRateRecord): AddonRate => ({
  ...rate,
  step: ADDON_QUANTITY_STEP,
  unitPriceMinor: unitPrice.toString(),
  updatedAt: updatedAt.toISOString(),
});

/** W01: the owner's per-GB and per-day rates, under the catalogue's own two permissions. */
export class AddonRateService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly repository: AddonRateRepository;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly scopeTargets: ServiceAddonServiceDeps['scopeTargets'];
      readonly idempotency: IdempotencyStore;
      readonly scopeActivity: ScopeActivityReader;
      readonly ids: IdGenerator;
    },
  ) {}

  async list(scope: TenantContext, actor: ActorContext): Promise<{ rates: AddonRate[] }> {
    await this.deps.guard.check(scope, actor, PRODUCT_VIEW_PERMISSION);
    return { rates: (await this.deps.repository.list(scope)).map(view) };
  }

  async save(scope: TenantContext, actor: ActorContext, body: unknown): Promise<AddonRate> {
    const {
      idempotencyKey,
      current,
      unitPriceMinor,
      step: _step,
      ...fields
    } = saveAddonRateRequestSchema.parse(body);
    const { repository, idempotency, audit, clock, ids } = this.deps;
    const action = current === null ? 'addon_rate.create' : 'addon_rate.update';
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    const hash = hashRequest({ current, unitPriceMinor, ...fields });
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PRODUCT_EDIT_PERMISSION,
      { action, entityType: 'ServiceAddonRate', entityId: current?.id ?? null },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        const replay = await idempotency.find<AddonRate>(scope, 'WEB', key, hash, tx);
        if (replay !== null) return replay.result;
        await this.assertSellable(scope, fields, tx);
        const before = current === null ? null : await repository.findById(scope, current.id, tx);
        if (current !== null && before === null) {
          throw unknownRate();
        }
        if (before !== null && before.kind !== fields.kind) {
          throw invalid('A rate keeps the kind it was made for.');
        }
        const after: AddonRateRecord = {
          ...fields,
          id: before?.id ?? ids.uuid(),
          unitPrice: BigInt(unitPriceMinor),
          version: (current?.version ?? 0) + 1,
          updatedAt: clock.now(),
        };
        if (current === null) {
          if ((await repository.count(scope, tx)) >= ADDON_RATES_MAX) {
            throw invalid('Edit one of the existing rates instead of adding another.');
          }
          await repository.insert(scope, after, tx);
        } else if (!(await repository.update(scope, after, current.version, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This rate has changed since it was read.',
          );
        }
        const result = view(after);
        await audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'ServiceAddonRate',
            entityId: after.id,
            before: before === null ? null : { ...view(before) },
            after: { ...result },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      },
    );
  }

  /**
   * Deletes a rate. A purchase already confirmed carries its own price and is delivered as sold; a
   * draft made from it is refused at confirmation, as for a rate that was switched off.
   */
  async remove(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<CatalogItemDeletedResponse> {
    const { idempotencyKey } = productStatusRequestSchema.parse(body);
    if (!uuidV7Schema.safeParse(id).success) throw unknownRate();
    const { repository, idempotency, audit, clock } = this.deps;
    const action = 'addon_rate.delete';
    const denial = { action, entityType: 'ServiceAddonRate', entityId: id };
    const key = `${action}:${actor.id}:${idempotencyKey}`;
    const hash = hashRequest({ id });
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PRODUCT_EDIT_PERMISSION,
      denial,
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        const result = { deleted: true } as const;
        if ((await idempotency.find(scope, 'WEB', key, hash, tx)) !== null) return result;
        const before = await repository.findById(scope, id, tx);
        if (before === null || !(await repository.delete(scope, id, clock.now(), tx))) {
          throw unknownRate();
        }
        await audit.record(
          scope,
          actor,
          { ...denial, before: { ...view(before) }, after: { ...result }, result: 'SUCCESS' },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      },
    );
  }

  private async assertSellable(
    scope: TenantContext,
    rate: Pick<AddonRateRecord, 'currency' | 'panelId' | 'productId'>,
    tx: TransactionScope,
  ) {
    const selling = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    if (rate.currency !== selling) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PRODUCT_CURRENCY_UNSUPPORTED,
        `This installation sells in ${selling}.`,
      );
    }
    const { scopeTargets } = this.deps;
    if (rate.panelId !== null && !(await scopeTargets.panelExists(scope, rate.panelId, tx))) {
      throw invalid('There is no such panel.', 'panelId');
    }
    if (rate.productId !== null && !(await scopeTargets.productExists(scope, rate.productId, tx))) {
      throw invalid('There is no such product.', 'productId');
    }
  }
}

function unknownRate() {
  return errors.notFound(COMMERCE_ERROR_CODES.ADDON_NOT_FOUND, 'Unknown rate.');
}

function invalid(message: string, field?: string) {
  return errors.validation(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    message,
    field === undefined ? {} : { field },
  );
}
