import type {
  OpsPreviewSection,
  SupportInstructionKind,
  SupportInstructionLifetime,
  SupportInstructionScope,
  SupportTarget,
} from '@nexa/contracts';
import type { IncidentInput } from '../../../platform/incidents/application/incident.service.js';

/** What a confirmation applies. Written by the server; a client only ever returns its token. */
export interface InstructionDraft {
  readonly id: string;
  readonly kind: SupportInstructionKind;
  readonly body: string;
  readonly terms: readonly string[];
  readonly scope: SupportInstructionScope;
  readonly scopeLabel: string;
  readonly lifetime: SupportInstructionLifetime;
  readonly incidentId: string | null;
  readonly expiresAt: string | null;
  /** The equal-scope rule this one replaces, at the version the preview showed. */
  readonly replaces: { readonly id: string; readonly version: number } | null;
}
export type OpsOperation =
  | {
      readonly op: 'INCIDENT_CREATE';
      readonly id: string;
      readonly fields: IncidentInput;
      readonly labels: readonly string[];
      readonly instructions: readonly InstructionDraft[];
      /** Incidents the preview listed as similar. A new one since then makes it stale. */
      readonly similar: readonly string[];
    }
  | {
      readonly op: 'INCIDENT_EDIT';
      readonly id: string;
      readonly version: number;
      readonly fields: IncidentInput;
      readonly labels: readonly string[];
      readonly instructions: readonly InstructionDraft[];
    }
  | { readonly op: 'INCIDENT_RESOLVE'; readonly id: string; readonly version: number }
  | {
      readonly op: 'INCIDENT_REVIEW';
      readonly id: string;
      readonly version: number;
      readonly action: 'STILL_ACTIVE' | 'SNOOZE';
      readonly minutes: number;
      /** When it was previewed, so a repeated confirmation is exactly the same request. */
      readonly at: string;
    }
  | { readonly op: 'INSTRUCTION_CREATE'; readonly draft: InstructionDraft }
  | { readonly op: 'INSTRUCTION_WITHDRAW'; readonly id: string; readonly version: number }
  | {
      readonly op: 'KNOWLEDGE_CREATE';
      readonly title: string;
      readonly body: string;
      readonly category: string;
      readonly tags: readonly string[];
      readonly publish: boolean;
    }
  | {
      readonly op: 'KNOWLEDGE_EDIT';
      readonly id: string;
      readonly version: number;
      readonly title: string;
      readonly body: string;
      readonly category: string;
      readonly tags: readonly string[];
    }
  | { readonly op: 'KNOWLEDGE_RETIRE'; readonly id: string; readonly version: number }
  | {
      readonly op: 'ALIAS_SAVE';
      readonly name: string;
      readonly targets: readonly SupportTarget[];
    }
  | { readonly op: 'AUTOMATION'; readonly paused: boolean; readonly version: number | null }
  /** `count` is set only on the second confirmation a large list needs. */
  | { readonly op: 'FOLLOWUP_SEND'; readonly followupId: string; readonly count: number | null };

export interface ProposalPayload {
  readonly operations: readonly OpsOperation[];
  readonly preview: readonly OpsPreviewSection[];
  /** «… خبر بده» said together with a resolution: preview the recipients after it commits. */
  readonly thenFollowup: string | null;
  /** Offered after the change is stored. Remembering a name is its own confirmation. */
  readonly aliasOffer?: { readonly name: string; readonly targets: readonly SupportTarget[] };
}

/** What «همون», «قبلی» and «اون آموزش» may refer to. Confirmed records only. */
export interface SessionSubject {
  readonly kind: 'INCIDENT' | 'INSTRUCTION' | 'KNOWLEDGE';
  readonly id: string;
  readonly label: string;
  readonly at: string;
}
export const SESSION_SUBJECT_LIMIT = 8;
