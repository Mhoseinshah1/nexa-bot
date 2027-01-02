import type { SupportInstructionKind } from '@nexa/contracts';

/**
 * What one administrator sentence asks for. The same shape is produced by the deterministic
 * rules and by an opted-in model. It holds words and dictionary codes only: no identifier,
 * no permission, no command. The server resolves every name and previews every change.
 */
export const OPS_REQUEST_KINDS = [
  'INCIDENT_REPORT',
  'INCIDENT_NARROW',
  'INCIDENT_RESOLVE',
  'INCIDENT_STILL_ACTIVE',
  'INCIDENT_SNOOZE',
  'NOTIFY_WAITING',
  'INSTRUCTION',
  'INSTRUCTION_WITHDRAW',
  'KNOWLEDGE_TEACH',
  'KNOWLEDGE_REPLACE',
  'KNOWLEDGE_RETIRE',
  'KNOWLEDGE_RESTORE',
  'ALIAS_SAVE',
  'AUTOMATION_PAUSE',
  'AUTOMATION_RESUME',
  'QUERY_INSTRUCTIONS',
  'QUERY_TOPICS',
  'QUERY_WAITING',
  'QUERY_INCIDENTS',
] as const;
export type OpsRequestKind = (typeof OPS_REQUEST_KINDS)[number];

export interface OpsScopeWords {
  readonly countries: readonly string[];
  readonly networks: readonly string[];
  readonly apps: readonly string[];
  readonly platforms: readonly string[];
  /** Plan lengths, in months. */
  readonly months: readonly number[];
}
export const NO_SCOPE: OpsScopeWords = {
  countries: [],
  networks: [],
  apps: [],
  platforms: [],
  months: [],
};

export type OpsLifetime =
  | { readonly kind: 'INCIDENT' }
  | { readonly kind: 'UNTIL'; readonly at: string }
  | { readonly kind: 'PERMANENT' }
  /** Nothing was said, or the words can be read two ways. The administrator is asked «تا کی؟». */
  | { readonly kind: 'UNCLEAR' };

export interface OpsRequest {
  readonly kind: OpsRequestKind;
  /** Exact pieces of the administrator's own sentence that support this request. */
  readonly spans: readonly string[];
  /** Words that may name a product, location, panel, gateway or saved group. */
  readonly names: string;
  readonly include: OpsScopeWords;
  readonly exclude: OpsScopeWords;
  readonly excludedNames: string;
  readonly lifetime: OpsLifetime;
  readonly instruction?: {
    readonly kind: SupportInstructionKind;
    /** As the customer will read it, already converted from the administrator's request. */
    readonly text: string;
    /** False when the wording could not be turned into a polite customer sentence. */
    readonly polished: boolean;
    readonly terms: readonly string[];
  };
  /** «همون», «قبلی», an id or «یک ساعت پیش». */
  readonly reference?: {
    readonly same: boolean;
    readonly code: string | null;
    readonly hoursAgo: number | null;
  };
  readonly minutes?: number;
  /** Body of a lesson, or the exact customer text the administrator typed after a label. */
  readonly text?: string;
  readonly note?: string;
  readonly day?: 'TODAY' | 'YESTERDAY' | null;
}

export interface OpsInterpretation {
  readonly requests: readonly OpsRequest[];
  /** Every clause that changed nothing. Shown under «استفاده نشد», never dropped. */
  readonly unused: readonly string[];
  /** Requests beyond the limit of five, in the administrator's words. */
  readonly overflow: readonly string[];
  readonly source: 'RULES' | 'MODEL';
}
