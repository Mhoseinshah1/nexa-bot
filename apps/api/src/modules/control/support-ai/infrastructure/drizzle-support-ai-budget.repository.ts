import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  SUPPORT_AI_TECHNICAL_ROUTE_KEY,
  type SupportAnalyticsResponse,
  type TenantContext,
} from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  ScopeBound,
  withDatabaseScope,
  withSystemScope,
} from '../../../../infrastructure/persistence/database-scope.js';
import {
  settingValues,
  tenants,
  supportAiBudgetControl,
  supportAiBudgetPeriods,
  supportAiBudgetReservations,
} from '../../../../infrastructure/persistence/schema.js';

import { supportAiBudgetDay } from '../application/support-ai-budget.port.js';
import type {
  BudgetAdmission,
  BudgetAdmissionBlocked,
  BudgetAttemptAdmission,
  BudgetCalendars,
  BudgetAttemptSettlement,
  SupportAiBudgetPort,
} from '../application/support-ai-budget.port.js';

type BudgetSettlement = BudgetAttemptSettlement | { readonly state: 'RELEASED' };

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Period = Pick<
  typeof supportAiBudgetPeriods.$inferInsert,
  'scopeKey' | 'cadence' | 'periodStart'
>;

class BudgetCapacityExceeded extends Error {}
class BudgetReconciliationRequired extends Error {}

/** Stores installation and tenant estimates in a single, system-scoped transaction per attempt. */
@ScopeBound()
export class DrizzleSupportAiBudgetRepository implements SupportAiBudgetPort {
  constructor(private readonly db: Pick<Database, 'transaction'>) {}

  async installationPolicy(tenantId: TenantContext['tenantId']) {
    return withDatabaseScope({ tenantId, botInstanceId: null }, () =>
      this.db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            status: tenants.status,
            displayTimezone: tenants.displayTimezone,
            required: settingValues.value,
          })
          .from(tenants)
          .leftJoin(
            settingValues,
            and(
              eq(settingValues.tenantId, tenants.id),
              eq(settingValues.settingKey, SUPPORT_AI_BUDGET_SETTING_KEYS.required),
            ),
          )
          .where(and(eq(tenants.id, tenantId), eq(tenants.kind, 'PRIMARY')))
          .limit(1);
        return row ?? null;
      }),
    );
  }

  /** The report reads only day and month totals for the authenticated tenant. */
  async tenantTotals(scope: TenantContext, now: Date): Promise<SupportAnalyticsResponse['budget']> {
    const { tenantId } = scope;
    return withSystemScope('read current support AI budget totals for one tenant', () =>
      this.db.transaction(
        async (tx) => {
          const [tenant] = await tx
            .select({ timezone: tenants.displayTimezone })
            .from(tenants)
            .where(eq(tenants.id, tenantId))
            .limit(1);
          if (tenant === undefined) return undefined;
          const tenantDay = supportAiBudgetDay(now, tenant.timezone);
          const { day, month, technicalDay } = SUPPORT_AI_BUDGET_SETTING_KEYS;
          const periods = [
            { cadence: 'DAY' as const, periodStart: tenantDay, scopeKey: tenantId, setting: day },
            {
              cadence: 'MONTH' as const,
              periodStart: tenantDay.slice(0, 7) + '-01',
              scopeKey: tenantId,
              setting: month,
            },
          ];
          const technical = {
            cadence: 'DAY' as const,
            periodStart: tenantDay,
            scopeKey: technicalBudgetKey(tenantId),
          };
          const table = supportAiBudgetPeriods;
          const amounts = await tx
            .select({
              cadence: table.cadence,
              scopeKey: table.scopeKey,
              spent: table.spentMicros,
              reserved: table.reservedMicros,
            })
            .from(table)
            .where(or(...periods.map(periodMatches), periodMatches(technical)));
          const settings = await tx
            .select({ key: settingValues.settingKey, value: settingValues.value })
            .from(settingValues)
            .where(
              and(
                eq(settingValues.tenantId, tenantId),
                inArray(settingValues.settingKey, [day, month, technicalDay]),
              ),
            );
          return {
            asOf: now.toISOString(),
            timezone: tenant.timezone,
            periods: periods.map(({ cadence, periodStart, setting }) => {
              const total = amounts.find(
                (one) => one.cadence === cadence && one.scopeKey === tenantId,
              );
              return {
                cadence,
                startsOn: periodStart,
                configuredCapMicros: runtimeBudgetCap(
                  settings.find(({ key }) => key === setting)?.value,
                ).toString(),
                countedSpendMicros: (total?.spent ?? 0n).toString(),
                reservedMicros: (total?.reserved ?? 0n).toString(),
              };
            }),
            technicalDay: {
              startsOn: tenantDay,
              configuredCapMicros: runtimeBudgetCap(
                settings.find(({ key }) => key === technicalDay)?.value,
              ).toString(),
              countedSpendMicros: (
                amounts.find((one) => one.scopeKey === technical.scopeKey)?.spent ?? 0n
              ).toString(),
              reservedMicros: (
                amounts.find((one) => one.scopeKey === technical.scopeKey)?.reserved ?? 0n
              ).toString(),
            },
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
    );
  }

  async reserve(
    scope: TenantContext,
    admission: BudgetAdmission,
  ): Promise<'RESERVED' | BudgetAdmissionBlocked> {
    const { initialCaps, limitsFromInstallationTenant, ...reservation } = admission;
    if (reservation.technical === true && limitsFromInstallationTenant === undefined)
      return 'EXHAUSTED';
    const periods = budgetPeriodsOf(scope.tenantId, reservation);
    const initial = [
      initialCaps.installationMonth,
      initialCaps.installationDay,
      initialCaps.tenantMonth,
      initialCaps.tenantDay,
    ];
    try {
      return await withSystemScope(
        'reserve support AI attempt cost in installation and tenant periods',
        () =>
          this.db.transaction(async (tx) => {
            const inserted = await tx
              .insert(supportAiBudgetReservations)
              .values({ ...reservation, tenantId: scope.tenantId })
              .onConflictDoNothing({ target: supportAiBudgetReservations.id })
              .returning({ id: supportAiBudgetReservations.id });
            if (inserted.length === 0) return 'DUPLICATE';
            // The reservation row comes first on both paths, including duplicate admissions.
            if ((await this.lockControl(tx)).haltedAt !== null)
              throw new BudgetReconciliationRequired();

            const table = supportAiBudgetPeriods;
            const configured = limitsFromInstallationTenant !== undefined;
            const caps = configured
              ? await this.runtimeCaps(
                  tx,
                  limitsFromInstallationTenant,
                  scope.tenantId,
                  reservation.technical === true,
                  true,
                )
              : initial;
            if (configured && caps.some((cap) => cap === 0n)) throw new BudgetCapacityExceeded();
            const insert = tx
              .insert(table)
              .values(
                periods.map((period, index) => ({ ...period, capMicros: caps[index] ?? null })),
              );
            if (configured) {
              await insert.onConflictDoUpdate({
                target: [table.scopeKey, table.cadence, table.periodStart],
                set: { capMicros: sql`excluded.cap_micros` },
              });
            } else {
              await insert.onConflictDoNothing();
            }
            // Admission, settlement, and reconciliation share the control lock. Update
            // all applicable periods together and roll back the reservation if any cap refuses it.
            const held = await tx
              .update(table)
              .set({
                reservedMicros: sql`${table.reservedMicros} + ${reservation.reservedMicros}::bigint`,
              })
              .where(
                and(
                  or(...periods.map(periodMatches)),
                  sql`
                  (${table.capMicros} IS NULL OR
                  ${table.spentMicros} + ${table.reservedMicros} + ${reservation.reservedMicros}::bigint <= ${table.capMicros})
              `,
                ),
              )
              .returning({ scopeKey: table.scopeKey });
            if (held.length !== periods.length) throw new BudgetCapacityExceeded();
            return 'RESERVED';
          }),
      );
    } catch (error) {
      if (error instanceof BudgetCapacityExceeded) return 'EXHAUSTED';
      if (error instanceof BudgetReconciliationRequired) return 'RECONCILIATION_REQUIRED';
      throw error;
    }
  }

  async reviewedImageCapsReady(
    scope: TenantContext,
    installationId: string,
    reservedMicros: bigint,
  ): Promise<boolean> {
    if (reservedMicros <= 0n) return false;
    return withSystemScope('check configured reviewed image budget without reserving spend', () =>
      this.db.transaction(
        async (tx) => {
          const [control] = await tx
            .select({ haltedAt: supportAiBudgetControl.haltedAt })
            .from(supportAiBudgetControl)
            .where(eq(supportAiBudgetControl.singleton, true));
          if (control?.haltedAt != null) return false;
          const caps = await this.runtimeCaps(tx, installationId, scope.tenantId, false, false);
          return caps.every((cap) => cap >= reservedMicros);
        },
        { accessMode: 'read only' },
      ),
    );
  }

  private async runtimeCaps(
    tx: Transaction,
    root: string,
    tenant: string,
    technical: boolean,
    lock: boolean,
  ) {
    const { day, month, technicalDay } = SUPPORT_AI_BUDGET_SETTING_KEYS;
    const query = tx
      .select({
        tenantId: settingValues.tenantId,
        key: settingValues.settingKey,
        value: settingValues.value,
      })
      .from(settingValues)
      .where(
        and(
          inArray(settingValues.tenantId, [...new Set([root, tenant])]),
          inArray(
            settingValues.settingKey,
            technical ? [day, month, technicalDay, SUPPORT_AI_TECHNICAL_ROUTE_KEY] : [day, month],
          ),
        ),
      )
      .orderBy(asc(settingValues.tenantId), asc(settingValues.settingKey));
    const rows = await (lock ? query.for('share') : query);
    const cap = (id: string, key: string) =>
      runtimeBudgetCap(rows.find((row) => row.tenantId === id && row.key === key)?.value);
    const standard = [cap(root, month), cap(root, day), cap(tenant, month), cap(tenant, day)];
    if (!technical) return standard;
    const enabled = rows.some(
      (row) =>
        row.tenantId === tenant && row.key === SUPPORT_AI_TECHNICAL_ROUTE_KEY && row.value === true,
    );
    return [...standard, enabled ? cap(tenant, technicalDay) : 0n];
  }

  async admitAttempt(
    scope: TenantContext,
    attempt: BudgetAdmission,
  ): Promise<BudgetAttemptAdmission> {
    const admittedScope = { ...scope };
    const id = attempt.id;
    const expiresAt = new Date(attempt.expiresAt.getTime());
    const admission = await this.reserve(admittedScope, {
      ...attempt,
      id,
      expiresAt,
      initialCaps: { ...attempt.initialCaps },
    });
    if (admission !== 'RESERVED') return { kind: admission };
    let available = true;
    const take = () => {
      const wasAvailable = available;
      available = false;
      return wasAvailable;
    };
    return {
      kind: 'RESERVED',
      beginEgress: take,
      abandonBeforeEgress: async () => {
        if (!take()) return;
        await this.#settleHeld(admittedScope, id, { state: 'RELEASED' }, expiresAt);
      },
    };
  }

  async settle(scope: TenantContext, id: string, outcome: BudgetAttemptSettlement) {
    return this.#settleHeld(scope, id, outcome);
  }

  async #settleHeld(
    scope: TenantContext,
    id: string,
    outcome: BudgetSettlement,
    unstartedReservationExpiry?: Date,
  ): Promise<{ readonly chargedMicros: bigint; readonly overageMicros: bigint } | null> {
    if (outcome.state === 'RELEASED' && unstartedReservationExpiry === undefined) return null;
    return withSystemScope('settle support AI attempt cost in its original periods', async () =>
      this.db.transaction(async (tx) => {
        const table = supportAiBudgetReservations;
        const [held] = await tx
          .select()
          .from(table)
          .where(and(eq(table.tenantId, scope.tenantId), eq(table.id, id)))
          .for('update');
        if (held === undefined) return null;
        if (
          held.state !== 'RESERVED' &&
          !(
            held.state === 'UNCERTAIN' &&
            (outcome.state === 'SETTLED' || unstartedReservationExpiry !== undefined)
          )
        )
          return null;
        if (
          unstartedReservationExpiry !== undefined &&
          held.expiresAt.getTime() !== unstartedReservationExpiry.getTime()
        )
          return null;
        return this.complete(tx, held, outcome);
      }),
    );
  }

  /** Guarded periodic work may call this once per expired reservation; races are harmless. */
  async settleNextExpired(): Promise<boolean> {
    return withSystemScope('account for one expired support AI attempt as uncertain', () =>
      this.db.transaction(async (tx) => {
        const table = supportAiBudgetReservations;
        const [held] = await tx
          .select()
          .from(table)
          .where(and(eq(table.state, 'RESERVED'), sql`${table.expiresAt} <= statement_timestamp()`))
          .orderBy(table.expiresAt, table.id)
          .limit(1)
          .for('update', { skipLocked: true });
        if (held === undefined) return false;
        await this.complete(tx, held, { state: 'UNCERTAIN' });
        return true;
      }),
    );
  }

  private async complete(
    tx: Transaction,
    held: typeof supportAiBudgetReservations.$inferSelect,
    outcome: BudgetSettlement,
  ) {
    const chargedMicros =
      outcome.state === 'SETTLED'
        ? outcome.actualMicros
        : outcome.state === 'UNCERTAIN'
          ? held.reservedMicros
          : 0n;
    // A late usage record replaces the conservative charge without releasing the reserve twice.
    const releasedMicros = held.state === 'RESERVED' ? held.reservedMicros : 0n;
    const spendChangeMicros = chargedMicros - (held.chargedMicros ?? 0n);
    const overageMicros =
      chargedMicros > held.reservedMicros ? chargedMicros - held.reservedMicros : 0n;
    const control = await this.lockControl(tx);
    if (overageMicros > 0n && control.haltedAt === null) {
      await tx
        .update(supportAiBudgetControl)
        .set({ haltedAt: sql`statement_timestamp()`, haltedByAttempt: held.id })
        .where(eq(supportAiBudgetControl.singleton, true));
    }
    const table = supportAiBudgetPeriods;
    const periods = budgetPeriodsOf(held.tenantId, held);
    const changed = await tx
      .update(table)
      .set({
        reservedMicros: sql`${table.reservedMicros} - ${releasedMicros}::bigint`,
        spentMicros: sql`${table.spentMicros} + ${spendChangeMicros}::bigint`,
      })
      .where(or(...periods.map(periodMatches)))
      .returning({ scopeKey: table.scopeKey });
    if (changed.length !== periods.length)
      throw new Error('Support AI budget period missing during settlement.');
    await tx
      .update(supportAiBudgetReservations)
      .set({ state: outcome.state, chargedMicros, completedAt: sql`statement_timestamp()` })
      .where(eq(supportAiBudgetReservations.id, held.id));
    return {
      chargedMicros,
      overageMicros,
    };
  }

  private async lockControl(tx: Transaction) {
    const table = supportAiBudgetControl;
    const lock = () =>
      tx
        .select({ haltedAt: table.haltedAt })
        .from(table)
        .where(eq(table.singleton, true))
        .for('update');
    const [existing] = await lock();
    if (existing !== undefined) return existing;
    await tx.insert(table).values({ singleton: true }).onConflictDoNothing();
    const [control] = await lock();
    if (control === undefined) throw new Error('Support AI budget admission control is missing.');
    return control;
  }
}

function runtimeBudgetCap(value: unknown): bigint {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 1_000_000_000_000
    ? BigInt(value)
    : 0n;
}

function technicalBudgetKey(tenantId: string) {
  return `technical:${tenantId}`;
}

function budgetPeriodsOf(
  tenantId: string,
  days: BudgetCalendars & { readonly technical?: boolean | null },
): readonly Period[] {
  const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
  return [
    { scopeKey: 'installation', cadence: 'MONTH', periodStart: monthOf(days.installationLocalDay) },
    { scopeKey: 'installation', cadence: 'DAY', periodStart: days.installationLocalDay },
    { scopeKey: tenantId, cadence: 'MONTH', periodStart: monthOf(days.tenantLocalDay) },
    { scopeKey: tenantId, cadence: 'DAY', periodStart: days.tenantLocalDay },
    ...(days.technical === true
      ? [
          {
            scopeKey: technicalBudgetKey(tenantId),
            cadence: 'DAY' as const,
            periodStart: days.tenantLocalDay,
          },
        ]
      : []),
  ];
}

function periodMatches(period: Period) {
  const table = supportAiBudgetPeriods;
  return and(
    eq(table.scopeKey, period.scopeKey),
    eq(table.cadence, period.cadence),
    eq(table.periodStart, period.periodStart),
  );
}
