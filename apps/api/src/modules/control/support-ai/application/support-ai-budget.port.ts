import type { TenantContext } from '@nexa/contracts';

export interface BudgetCalendars {
  readonly installationLocalDay: string;
  readonly tenantLocalDay: string;
}

export function supportAiBudgetDay(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

type InitialCaps = Readonly<{
  installationMonth: bigint | null;
  installationDay: bigint | null;
  tenantMonth: bigint | null;
  tenantDay: bigint | null;
}>;

export interface BudgetAdmission extends BudgetCalendars {
  readonly id: string;
  readonly priceId: string;
  readonly reservedMicros: bigint;
  readonly expiresAt: Date;
  /** Used only when creating a new period. An existing cap is changed by the owner path. */
  /** Server-selected installation whose reviewed settings are locked for runtime admissions. */
  readonly limitsFromInstallationTenant?: string;
  readonly technical?: boolean;
  readonly initialCaps: InitialCaps;
}

export type BudgetAdmissionBlocked = 'DUPLICATE' | 'EXHAUSTED' | 'RECONCILIATION_REQUIRED';

export type BudgetAttemptSettlement =
  { readonly state: 'SETTLED'; readonly actualMicros: bigint } | { readonly state: 'UNCERTAIN' };

export type BudgetAttemptAdmission =
  | { readonly kind: BudgetAdmissionBlocked }
  | {
      readonly kind: 'RESERVED';
      /** Each returned reservation can either begin or abandon egress once. */
      readonly beginEgress: () => boolean;
      readonly abandonBeforeEgress: () => Promise<void>;
    };

export interface SupportAiBudgetPort {
  admitAttempt(scope: TenantContext, attempt: BudgetAdmission): Promise<BudgetAttemptAdmission>;
  settle(
    scope: TenantContext,
    id: string,
    outcome: BudgetAttemptSettlement,
  ): Promise<{ readonly chargedMicros: bigint; readonly overageMicros: bigint } | null>;
}
