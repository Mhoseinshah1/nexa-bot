import {
  COMMERCE_ERROR_CODES,
  LEGACY_IMPORT_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  errors,
  isNexaError,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type CurrencyCode,
  type IdGenerator,
  type LegacyImportMapStatus,
  isLegacyImportKey,
  LEGACY_SERVICE_OUTCOMES,
  LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS,
  type LegacyReadSetName,
  type LegacyServiceApprovalRefusal,
  type LegacyServiceOutcome,
  type OperationalEventRecorder,
  type PermissionKey,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../access/application/permission-guard.js';
import { runAuthorizedMutation } from '../../access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../eventing/infrastructure/outbox-writer.js';
import type { SessionRepository } from '../../identity/application/ports.js';
import type { ScopeActivityReader } from '../../system/application/record-ping.service.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  LegacyImportMapRecord,
  LegacyImportRepository,
  LegacyImportRunRecord,
} from '../../legacy-import/application/legacy-import-ports.js';
import {
  buildUsersWalletsSection,
  type UsersWalletsSection,
} from './users-wallets-reconciliation.js';
import {
  SECTION_TIMING_MESSAGE,
  timedSection,
  type SectionTimingLogger,
} from './section-timing.js';
import { runPerPanel, SEQUENTIAL_ADOPTION, type AdoptionConcurrency } from './adoption-pool.js';
import { recordAuditMany } from '../../audit/application/record-audit-many.js';
import {
  isReviewClosedToRerun,
  resumeDecision,
} from '../../legacy-import/application/legacy-import-ports.js';
import type {
  MigrationOpeningBalanceCommand,
  MigrationOpeningBalanceService,
} from '../../../commerce/wallet/application/migration-opening-balance.service.js';
import type { LegacyTrialEligibilityService } from '../../../commerce/trials/application/legacy-trial-eligibility.service.js';
import type { LegacyProductService } from '../../../commerce/catalog/application/legacy-product.service.js';
import type { LegacyProductReviewService } from '../../../commerce/legacy-product-review/application/legacy-product-review.service.js';
import {
  readLegacyProducts,
  type ProductsReadInput,
  type ProductsReadOutcome,
} from './products-ingest.js';
import {
  readLegacyInvoiceArchive,
  type InvoiceArchiveIngest,
  type InvoicesReadInput,
  type InvoicesReadOutcome,
} from './invoice-archive-ingest.js';
import {
  decideLegacyUser,
  legacyProfileUsername,
  legacyTelegramId,
  type ServiceCandidateCategory,
} from './decisions.js';
import { legacyShapeKey } from '../../../commerce/catalog/application/legacy-shape.js';
import { crossCheckEvidence, type LegacyEvidence } from './evidence-runner.js';
import {
  PanelMappingRefused,
  panelMappingCompleteness,
  parsePanelMapping,
  type PanelMappingCompleteness,
  validatePanelMappingAgainstTenant,
  validateProductMappingAgainstTenant,
  type PanelFacts,
  type PanelMapping,
} from './panel-mapping.js';
import { isExportable } from '../../../commerce/legacy-product-review/domain/review-transitions.js';
import {
  decideAllServices,
  importableLegacyUserIds,
  inventoryHoldDigest,
  inventoryIndexes,
  inventoryReadFailed,
  planLegacyImport,
  PLAN_DIGEST_FORMAT_OUTDATED,
  planTalliesDigest,
  planTalliesDigestV1,
  planTalliesRefusalCounts,
  type LegacyPlan,
} from './plan.js';
import { freshTargetProblems, type FreshTargetCheck } from './fresh-target.js';
import { laneNeededNamesByPanel, neededNamesByPanel } from './inventory-resolution.js';
import { canonicalLegacyUsername } from '../../legacy-import/application/legacy-service-matching.js';
import { NxpkgImportRefused } from './nxpkg-panel-binding.js';
import { ownershipHoldDigest } from './nxpkg-ownership.js';
import { mirzaCustomerNote } from '../domain/mirza-customer-note.js';
import type {
  LegacyAdoptionCandidate,
  LegacyAdoptionOutcome,
  LegacyAdoptionPort,
  LegacyCustomerWriter,
  LegacyImporterDestination,
  LegacyInventoryPort,
  LegacyImportProcessLease,
  LegacyImportProcessLock,
  LegacyInventoryRead,
  LegacyReadSetRun,
  LegacyReadSetRunRepository,
  LegacyRunInputs,
  LegacyRunInputsRepository,
  StoredDemotions,
} from './ports.js';
import {
  DEFAULT_DEMOTION_CAP,
  approvedAdoptionsOf,
  demotionCap,
  demotionsAgainst,
  demotionsSection,
  type ApprovedAdoption,
  type DemotionCapSetting,
} from './demotions.js';
import { buildFinalReport } from './final-report.js';
import { buildFinalReportV2 } from './final-report-v2.js';
import type { LegacyInventory } from './legacy-inventory.js';
import { decideEvidenceClass, type EvidenceClass } from './production-guard.js';
import { LEGACY_REPORT_FORMAT, type LegacyImportReport, type LegacyReportMode } from './report.js';
import {
  isLiveInvoiceStatus,
  serviceCandidateInvoices,
  sha256Hex,
  type LegacySnapshot,
} from './source-snapshot.js';
import { productMapAgainstReview, productMapRefusalMessage } from './product-map-review.js';
import {
  approvalGate,
  buildServiceOutcomesSection,
  candidateEvidence,
  candidateOutcome,
  claimsByName,
  observedAtFor,
  recordableCode,
  recordableKey,
  type ApprovalGate,
  type EligibleResult,
  type ServiceOutcomesSection,
} from './service-outcomes.js';
import type { ServiceReviewInputs } from './plan.js';
import type {
  LegacyServiceCandidateRecord,
  LegacyServiceCandidateStore,
} from '../../legacy-service-review/application/ports.js';
import {
  evidenceHash,
  initialReviewState,
  isAdoptedOutcome,
  isMaterialChange,
  reviewStateAfterRun,
} from '../../legacy-service-review/domain/candidate-rules.js';
import type { LegacyCutoverService } from '../../legacy-cutover/application/legacy-cutover.service.js';
import {
  LegacyCutoverRefused,
  stopSalesHolds,
  type CutoverDecision,
  type CutoverExpectation,
} from '../../legacy-cutover/domain/cutover-rules.js';
import { USER_STATUS_READ_SET } from './read-set.js';
import {
  backfillLegacyTerms,
  type TermsBackfillInput,
  type TermsBackfillOutcome,
} from './terms-backfill.js';

/** The `user-status` read set's recorded name (OQ-LWD-07). */
const USER_STATUS_READ_SET_NAME: LegacyReadSetName = 'user-status';

/**
 * Migration P7 — the legacy importer (`docs/legacy-migration/importer.md`).
 *
 * Six modes over one snapshot of the legacy source:
 *
 * - `audit` — reads the source, NEXA and the provider (read-only inventory) and reports
 *   the plan and the SQL evidence. Writes NOTHING, not even a run row.
 * - `dryRun` — the complete decision logic, counted on a `DRY_RUN` run row
 *   (`recordDryRunDecision`). No business write.
 * - `apply` — `import` (a new `APPLY` run) and `resume` (the RUNNING one, same source
 *   fingerprint, same panel mapping). Phases in the program's order: customers → opening
 *   balances → trial state → products → P6 adoption → summary. Each phase writes through
 *   the existing service that owns its rows, every one idempotent by a key derived from
 *   the legacy identity, so a resume re-walks every phase and duplicates nothing.
 * - `reconcile` — the source against NEXA against the provider, with the wallet equation.
 * - `report` — Item 16's aggregate report from what NEXA now holds.
 *
 * The provider is touched only through `LegacyInventoryPort`, which can only read.
 *
 * Interruptions: an error inside a phase leaves the run RUNNING and is rethrown naming the
 * run. That is the same state a killed process leaves, so there is ONE recovery for both:
 * `resume`. Nothing is half-written in a way a resume cannot finish — every phase's writes
 * are idempotent and the customer phase writes its customers and their map rows in one
 * transaction per batch.
 */

/** What the importer's own writes are charged to: `SYSTEM_JOB` holds exactly this. */
export const LEGACY_IMPORT_PERMISSION: PermissionKey = 'maintenance.run';

/** NEXA's currency for a legacy Toman balance. Any other selling currency is refused. */
export const LEGACY_BALANCE_CURRENCY = 'IRT';

/** Keys per read (and rows per transaction) of the phases that still write row by row. */
const CUSTOMER_BATCH = 200;
/**
 * Rows per transaction of the bulk phases (customers, openings, trials): the first batch is
 * `BULK_BATCH_FIRST` rows and each next one twice the last, up to `BULK_BATCH_MAX`. Each
 * statement inside stays under PostgreSQL's 65 535 bind parameters (the writers chunk their
 * own multi-row inserts). The ramp keeps the early batches small — a crash in the first few
 * hundred rows leaves a committed prefix, as the per-row phases did — and costs a 200 000-row
 * phase five extra transactions.
 */
const BULK_BATCH_FIRST = 200;
const BULK_BATCH_MAX = 5000;

/** The size of the bulk batch after one of `size` rows. */
function nextBulkBatch(size: number): number {
  return Math.min(size * 2, BULK_BATCH_MAX);
}
/** Rows per transaction of the services section's bulk writes (map rows, candidates). */
const SERVICE_WRITE_BATCH = 5000;
/**
 * NEXA v096 PR-2: eligible invoices of one panel adopted per transaction
 * (`LegacyAdoptionPort.adoptMany`). Small: the batch holds the panel's row lock from its first
 * adoption to its commit, and a failed batch is re-run one invoice at a time.
 */
export const ADOPTION_BATCH = 50;
/**
 * The candidates' audit slice: one `legacy.service_candidate.recorded` row per this many
 * candidates, the batch the per-batch audit has always counted (CUSTOMER_BATCH, 200).
 */
const CANDIDATE_AUDIT_SLICE = 200;
const DRY_RUN_BATCH = 10_000;

export interface LegacyImporterDeps {
  readonly destination: LegacyImporterDestination;
  readonly runs: LegacyImportRepository;
  readonly runInputs: LegacyRunInputsRepository;
  /** Mirza migration PR1: read set observations (`legacy_read_set_runs`). */
  readonly readSetRuns: LegacyReadSetRunRepository;
  /** Mirza migration PR2: the legacy product review the `products` read set is ingested into. */
  readonly productReview: Pick<LegacyProductReviewService, 'ingestBatch' | 'markAbsent'>;
  /** Mirza PR3: the legacy invoice archive's ingest steps (`invoices-read`). */
  readonly invoiceArchive: InvoiceArchiveIngest;
  readonly customers: LegacyCustomerWriter;
  readonly inventory: LegacyInventoryPort;
  readonly openings: Pick<MigrationOpeningBalanceService, 'postMany'>;
  readonly trials: Pick<LegacyTrialEligibilityService, 'preserveManyForImport'>;
  readonly products: Pick<
    LegacyProductService,
    'ensureShapeForImport' | 'resolveTariffMatchForImport'
  >;
  /** P6. Null until agent ADOPT's service is wired; eligible candidates are then PENDING. */
  readonly adoption: LegacyAdoptionPort | null;
  /** Mirza PR5: the service candidates — one outcome per live invoice, and the review's approvals. */
  readonly serviceCandidates: LegacyServiceCandidateStore;
  /**
   * Mirza PR6: the owner's cutover approvals, read inside the start transaction of a gated
   * import (`decideImport`), and the facts the final report v2 reads (`reportFacts`).
   */
  readonly cutover: Pick<LegacyCutoverService, 'decideImport' | 'reportFacts' | 'stopSalesFacts'>;
  /** WP-D3: one applying process per tenant; a second import or resume is refused. */
  readonly processLock: LegacyImportProcessLock;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly codeVersion: string | null;
  /**
   * NEXA v096 PR-1: the demotion cap setting (`LEGACY_IMPORT_DEMOTION_CAP_SETTING_KEYS`), read
   * only by an apply whose fresh read demoted approved adoptions. Absent: the registry default.
   */
  readonly demotionCap?: (scope: TenantContext) => Promise<DemotionCapSetting>;
  /**
   * NEXA v096 PR-2: how many adoptions an apply runs at once (`adoption-pool.ts`): the
   * owner-only per-panel setting and the role's pool size. Absent: one at a time.
   */
  readonly adoptionConcurrency?: (scope: TenantContext) => Promise<AdoptionConcurrency>;
  /** NEXA v096 PR-2: eligible invoices of one panel per adoption batch. Absent: `ADOPTION_BATCH`. */
  readonly adoptionBatch?: number;
  /** Per-section timing lines (`section-timing.ts`): counts and milliseconds only. */
  readonly logger?: SectionTimingLogger;
}

export interface LegacyImportInput {
  readonly scope: TenantContext;
  readonly actor: ActorContext;
  readonly snapshot: LegacySnapshot;
  readonly mapping: PanelMapping;
  /**
   * Mirza PR5: whether the target is production-like (the CLI's guard decides it). A STORED
   * approval is resumed without the source that made it, so its synthetic flag is checked
   * against this before any run acts on it. Absent = production-like: fail closed.
   */
  readonly productionLikeTarget?: boolean;
  /**
   * Mirza `.nxpkg` importer: live invoice keys the package's ownership evidence holds back from
   * adoption (`nxpkg-ownership.ts`, `ServiceReviewInputs.ownershipHold`). Absent for every
   * other source. The SAME set must be given to dry run, import, resume, reconcile and report
   * of one package, as the mapping is.
   */
  readonly ownershipHold?: ReadonlySet<string>;
  /**
   * Mirza `.nxpkg` importer: the verified ownership decisions file's `entries_digest`, or null
   * / absent without one. With `ownershipHold` it makes the run's hold digest
   * (`ownershipHoldDigest`), recorded when a run starts and required equal by its resume,
   * reconcile and report.
   */
  readonly ownershipDecisionsDigest?: string | null;
  /**
   * Mirza `.nxpkg` inventory hold (`InventoryHold`): the APPROVED dry run's hold, as its report
   * carries it (`inventoryHold`: how many invoices, the digest of their keys). Given to import,
   * resume, reconcile and report; never to a dry run, which computes its own. The keys are read
   * back from the run inputs the dry run recorded and accepted only when they hash to `digest`.
   * Absent: nothing is held, and an import that finds a needed name unresolved refuses
   * `DRY_RUN_MISMATCH` exactly as before (the CLI, and an approval from before the hold).
   */
  readonly inventoryHold?: { readonly digest: string; readonly invoices: number };
  /** The invoice-archive read set bound to the approved source, including private cells. */
  readonly invoiceArchiveFingerprint?: string;
}

/**
 * Mirza `.nxpkg` importer — what an import (`apply`, mode IMPORT) is given beyond the common
 * input. Both checks run only when a NEW APPLY run starts; a resume is never refused by its
 * own writes.
 */
export interface LegacyFreshMigrationInput {
  /**
   * Re-check the fresh target (`fresh-target.ts`) inside the transaction that starts the run,
   * with the tenant row locked: `FRESH_TARGET_NOT_EMPTY` otherwise. Always applied to a source
   * of engine `NXPKG` whatever this says; `true` applies it to any other engine as well.
   */
  readonly freshTarget?: boolean;
  /**
   * The approved dry run's `planTalliesDigest` (its report's `sections.planTalliesDigest`).
   * The import recomputes the plan's tallies at its start and refuses another value
   * (`DRY_RUN_MISMATCH`), before any write.
   */
  readonly dryRunTalliesDigest?: string;
}

/**
 * Mirza PR6 — the cutover gate, as an import is given it: every `--expected-*` value (null
 * where none was given). The gate APPLIES to an import or resume whenever the target is
 * explicitly production-like (`productionLikeTarget: true`) or this is present (the CLI's
 * `--cutover-gate`, to rehearse it on staging); where it applies, an absent expectation is
 * an incomplete one and is refused.
 */
export interface LegacyCutoverGateInput {
  readonly expectation: CutoverExpectation;
}

/**
 * The "adopt approved" lane's input (`LegacyImporterService.adoptApproved`): the source, the
 * mapping and the holds an import is given, and nothing that decides WHAT is imported.
 */
export interface LegacyAdoptApprovedInput extends LegacyImportInput {
  /**
   * The COMPLETED import run the caller binds the lane to (the restore page names the import
   * whose package was uploaded again). Another latest APPLY run refuses.
   */
  readonly expectedApplyRunId?: string;
}

/** Test seam: called after each phase of `apply`. A throw here is an interruption. */
export type ApplyPhase = 'customers' | 'openings' | 'trials' | 'products' | 'adoption';

export class LegacyImportInterrupted extends Error {
  constructor(
    readonly runId: string,
    readonly phase: ApplyPhase,
    override readonly cause: unknown,
  ) {
    super(
      `Legacy import run ${runId} was interrupted in the ${phase} phase and is still RUNNING. ` +
        'Re-run with --mode resume against the same source and mapping.',
    );
  }
}

/** Mirza PR5: the operator's review of service candidates, as this run read it. */
interface PreparedReview {
  /** Candidate rows of this snapshot's live invoices, by invoice key. */
  readonly candidates: ReadonlyMap<string, LegacyServiceCandidateRecord>;
  /** Every approval waiting (ADOPT_APPROVED) or claimed (ADOPTING), live or not. */
  readonly approvals: readonly LegacyServiceCandidateRecord[];
  /** Each approval's gate, by candidate id. */
  readonly gates: ReadonlyMap<string, ApprovalGate>;
  /** What the plan uses: accepted approvals' panels; invoices kept as history. */
  readonly inputs: ServiceReviewInputs;
}

interface Prepared {
  readonly plan: LegacyPlan;
  readonly review: PreparedReview;
  readonly inventories: ReadonlyMap<string, LegacyInventoryRead>;
  readonly salesCurrency: string;
  /** What NEXA had recorded when the plan was made: signed openings. */
  readonly existingOpenings: ReadonlyMap<string, bigint>;
}

export interface ApplyTallies {
  customers: {
    created: number;
    /** Of `created`: blocked in MirzaBot, so created BLOCKED (OQ-LWD-07). */
    createdBlocked: number;
    matchedExisting: number;
    manualReviewRecorded: number;
    sourceChanged: number;
    entityMismatch: number;
    reviewClosed: number;
  };
  openings: {
    POSTED: number;
    ALREADY_POSTED: number;
    ZERO_NO_ENTRY: number;
    CONFLICT: number;
    /** Σ signed amount THIS run posted: credits minus debits. */
    postedSumMinor: bigint;
    /** Σ of the CREDIT openings THIS run posted (positive Mirza balances). */
    creditPostedSumMinor: bigint;
    /** Σ magnitude of the DEBIT openings THIS run posted (negative Mirza balances). */
    debitPostedSumMinor: bigint;
    /** How many of `POSTED` were DEBITs (negative Mirza balances). */
    debitPosted: number;
    /**
     * Importable users whose customer the customers phase did NOT write this run (its map row
     * refused it: a closed review, a changed source, another entity). No opening and no debt
     * is written for them — counted here with their money by sign, never skipped silently.
     * Each one is already a customers-phase count (`reviewClosed`, `sourceChanged`,
     * `entityMismatch`), so it is reported, not added to the attention total twice.
     */
    CUSTOMER_NOT_IMPORTED: number;
    customerNotImportedPositiveSumMinor: bigint;
    /** Magnitude. */
    customerNotImportedNegativeSumMinor: bigint;
  };
  trials: {
    APPLIED: number;
    REPLAYED: number;
    CONFLICT: number;
    decisions: Record<string, number>;
  };
  products: {
    created: number;
    existing: number;
    unmappable: number;
    tariff: Record<string, number>;
  };
  services: {
    categories: Record<ServiceCandidateCategory, number>;
    /** The invoice map rows the importer wrote, by outcome; and what it could not write yet. */
    map: {
      INSERTED: number;
      UPDATED: number;
      UNCHANGED: number;
      REFUSED: number;
      reviewClosed: number;
      keyInvalid: number;
    };
    adoption: {
      wired: boolean;
      ADOPTED: number;
      ALREADY_ADOPTED: number;
      REVIEW_CLOSED: number;
      MANUAL_REVIEW: number;
      SKIPPED: number;
      FAILED: number;
      /** ALREADY_ADOPTED whose source row changed since adoption: a person's question. */
      alreadyAdoptedSourceChanged: number;
      reviewReasons: Record<string, number>;
      PENDING: number;
      /** Mirza PR5: eligible, and a person kept it as history — never handed to (or by) P6. */
      KEPT_AS_HISTORY: number;
      /**
       * ADOPTED this run with the panel's state `on_hold` or unrecognised, adopted as ACTIVE
       * for a person to look at (`adoptionReviewFlag`). Informational: not an attention item.
       */
      flaggedForReview: number;
      notesOverLimit?: number;
    };
    /** Mirza PR5: the ONE outcome each live invoice got this run (Σ = live invoices). */
    outcomes: Record<LegacyServiceOutcome, number>;
    /** Mirza PR5: the candidate rows this run wrote. */
    candidates: {
      INSERTED: number;
      UPDATED: number;
      UNCHANGED: number;
      /** A row of the other source class (synthetic vs real): never written over. */
      sourceClassMismatch: number;
      /** A key no row can hold (a NUL, or beyond the archive's bound). */
      unrecordable: number;
    };
    /** Mirza PR5: the operators' ADOPT approvals this run met. */
    approvals: {
      executed: number;
      refused: Record<string, number>;
      /** Not acted on and not changed (synthetic on a production-like target; other class). */
      left: Record<string, number>;
      /** Reopened by a person between the run's read and its claim: not executed. */
      claimLost: number;
      /**
       * A refusal the run decided but did not record: a person reopened the approval first
       * (the version-guarded settle lost). Never counted as a refusal.
       */
      withdrawnDuringRun: number;
      /** P6 said "adopted" and the map does not hold the service: settled OPEN, attention. */
      unconfirmed: number;
      /** A claim (ADOPTING) this run could not execute, released back to ADOPT_APPROVED. */
      released: number;
    };
  };
}

/** What a run did with the operators' ADOPT approvals (an APPLY run's, and the lane's). */
export type ApprovalTallies = ApplyTallies['services']['approvals'];

/**
 * What an APPLY run left unapplied, failed or in conflict. Any of it makes the verdict
 * `COMPLETED_WITH_FAILURES` (exit 3): a run that leaves money, a trial or a service undone
 * is never reported as success. A row a person closed (REVIEW_CLOSED) and a row recorded
 * for review are decisions, not failures, and are not counted here.
 */
export function applyAttention(tallies: ApplyTallies) {
  const counts = {
    customerSourceChanged: tallies.customers.sourceChanged,
    customerEntityMismatch: tallies.customers.entityMismatch,
    openingConflict: tallies.openings.CONFLICT,
    trialConflict: tallies.trials.CONFLICT,
    invoiceMapRefused: tallies.services.map.REFUSED,
    adoptionFailed: tallies.services.adoption.FAILED,
    adoptedSourceChanged: tallies.services.adoption.alreadyAdoptedSourceChanged,
    // Mirza PR5: an outcome that could not be recorded, or an approval a person must look at.
    candidateSourceClassMismatch: tallies.services.candidates.sourceClassMismatch,
    candidateUnrecordable: tallies.services.candidates.unrecordable,
    approvalLeft: Object.values(tallies.services.approvals.left).reduce((a, b) => a + b, 0),
    approvalUnconfirmed: tallies.services.approvals.unconfirmed,
  };
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { ...counts, total };
}

/**
 * Mirza PR6 — what an APPLY run left for a person, as its finish audit row records it and the
 * final report v2 reads it back: the approval counters (PR5, `withdrawnDuringRun` and
 * `unconfirmed` among them) and every attention count. Counts only.
 */
export function applyOutcomeRecord(
  tallies: ApplyTallies,
  attention: ReturnType<typeof applyAttention>,
) {
  const a = tallies.services.approvals;
  return {
    serviceApprovals: {
      executed: a.executed,
      refused: Object.values(a.refused).reduce((x, y) => x + y, 0),
      left: Object.values(a.left).reduce((x, y) => x + y, 0),
      claimLost: a.claimLost,
      withdrawnDuringRun: a.withdrawnDuringRun,
      unconfirmed: a.unconfirmed,
      released: a.released,
    },
    attention,
    ...(tallies.services.adoption.notesOverLimit
      ? { notesOverLimit: tallies.services.adoption.notesOverLimit }
      : {}),
  };
}

/** G10's blocker sentence, or null when every live real code_panel is accounted for. */
export function incompletePanelMapMessage(completeness: PanelMappingCompleteness): string | null {
  const unmapped = Object.entries(completeness.unmapped);
  if (unmapped.length === 0) return null;
  return (
    `the panel map does not account for ${unmapped.length} live code_panel value(s) ` +
    `(${unmapped.map(([code, n]) => `${JSON.stringify(code)}: ${n} invoice(s)`).join(', ')}); ` +
    'map each, list it as a test or missing panel, or declare it in unresolvedPanels with a reason'
  );
}

/** The run's hold digest (`ownershipHoldDigest`), or null for an input without a hold. */
function holdDigestOf(input: LegacyImportInput): string | null {
  return input.ownershipHold === undefined
    ? null
    : ownershipHoldDigest(input.ownershipHold, input.ownershipDecisionsDigest ?? null);
}

function importedCustomerNote(
  archive: { readonly owner: string; readonly note: string } | undefined,
  invoice: { readonly idUser: string | null },
  customer: { readonly telegramUserId: string },
) {
  const ownsInvoice =
    archive?.owner === invoice.idUser && archive.owner === customer.telegramUserId;
  return mirzaCustomerNote(ownsInvoice ? archive.note : null);
}

/** A resumed run still reports notes it skipped before the interruption. */
function matchesAdoption(outcome: LegacyAdoptionOutcome): boolean {
  return (
    outcome.kind === 'ADOPTED' || (outcome.kind === 'ALREADY_ADOPTED' && !outcome.sourceChanged)
  );
}

/** The `.nxpkg` ownership hold, as `prepare` takes it; absent for every other source. */
function holdOf(input: LegacyImportInput): { readonly ownershipHold?: ReadonlySet<string> } {
  return input.ownershipHold === undefined ? {} : { ownershipHold: input.ownershipHold };
}

/** M7 for the inventory hold: a run is decided under ONE inventory hold; any other is refused. */
function inventoryHoldMismatch(runId: string, purpose: string) {
  return errors.conflict(
    LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
    `INVENTORY_HOLD_MISMATCH: run ${runId} was started under a different inventory hold ` +
      `(another approved dry run); ${purpose} needs the same one.`,
  );
}

/**
 * NEXA v096 PR-1: `sections.demotions` of an apply or report — the demotions the apply run
 * accepted, as its run inputs recorded them. Absent when it demoted nothing. Operator-only.
 */
function storedDemotionsSection(stored: StoredDemotions | null) {
  return stored === null
    ? {}
    : { demotions: demotionsSection(stored.entries, stored.cap, stored.approvedAdoptable) };
}

/** The accepted demotions as one comparable string (invoice and target, sorted). */
function demotionKeys(stored: StoredDemotions | null): string {
  return (stored?.entries ?? [])
    .map((d) => `${d.invoice}:${d.to}`)
    .sort()
    .join(',');
}

/** `sections.inventoryHold` of a report: how many invoices are held, and the digest of which. */
function inventoryHoldSection(plan: Pick<LegacyPlan, 'inventoryHold'>) {
  return {
    inventoryHold: {
      invoices: plan.inventoryHold.keys.size,
      digest: plan.inventoryHold.digest,
      given: plan.inventoryHold.given,
      unheld: plan.inventoryHold.unheld,
    },
  };
}

/** `sections.ownershipHold` of a report, for an input with a hold; nothing otherwise. */
function ownershipHoldSection(
  input: LegacyImportInput,
  plan: Pick<LegacyPlan, 'ownershipHoldChanged'>,
): { readonly ownershipHold?: { readonly invoices: number; readonly changedCategory: number } } {
  if (input.ownershipHold === undefined) return {};
  // `invoices`: live invoices held back; `changedCategory`: of those, the ones NEXA would
  // otherwise have adopted (ADOPTION_ELIGIBLE → AMBIGUOUS_OWNERSHIP).
  return {
    ownershipHold: {
      invoices: input.ownershipHold.size,
      changedCategory: plan.ownershipHoldChanged,
    },
  };
}

/** M7: a run is decided under ONE ownership hold; any other is refused. */
function ownershipHoldMismatch(runId: string, purpose: string) {
  return errors.conflict(
    LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
    `OWNERSHIP_HOLD_MISMATCH: run ${runId} was started under a different ownership hold ` +
      `(package records or ownership decisions); ${purpose} needs the same one.`,
  );
}

export class LegacyImporterService {
  constructor(private readonly deps: LegacyImporterDeps) {}

  // --- shared preparation ---------------------------------------------------------------

  /**
   * Everything a mode decides from: the tenant's panels checked against the mapping, NEXA's
   * current state for the snapshot's users and shapes, and each production panel's
   * inventory (read-only). No write.
   */
  async prepare(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    productionLikeTarget = true,
    options: {
      readonly forApply?: boolean;
      readonly ownershipHold?: ReadonlySet<string>;
      readonly inventoryHold?: ReadonlySet<string>;
      /** The demotions the run being resumed, reconciled or reported accepted (`plan.ts`). */
      readonly demoted?: StoredDemotions | null;
    } = {},
  ): Promise<Prepared> {
    const { destination } = this.deps;
    if (!(await destination.tenantExists(scope))) {
      throw errors.notFound(PLATFORM_ERROR_CODES.TENANT_NOT_FOUND, 'No such tenant.');
    }
    validateProductMappingAgainstTenant(
      mapping,
      await destination.productIds(scope, [...mapping.products.values()]),
    );
    // aud5 F5 = aud6 F1 (PR2 Departure 9): an APPLY never attaches an invoice or a service
    // to a product the approved legacy product review does not export for this source's
    // CURRENT products read. Decided before any provider read and before any write.
    if (options.forApply === true && mapping.products.size > 0) {
      const verdict = productMapAgainstReview(
        mapping.products,
        await destination.productReviewRows(scope),
        await destination.latestProductsReadFingerprint(scope, snapshot.fingerprint),
      );
      const refusal = productMapRefusalMessage(verdict);
      if (refusal !== null) throw new PanelMappingRefused([refusal]);
    }
    validatePanelMappingAgainstTenant(
      mapping,
      await destination.panels(scope, mapping.policy.productionPanelIds),
    );
    const salesCurrency = await destination.salesCurrency(scope);

    const telegramIds = snapshot.users
      .map((u) => u.id)
      .filter((id) => /^[1-9][0-9]{0,18}$/u.test(id));
    const existingCustomers = await destination.customersByTelegramIds(scope, telegramIds);
    const existingIds = [...existingCustomers.values()];
    const [existingOpenings, trialOverrides, trialDecided, tariffCandidates] = await Promise.all([
      destination.openingsByTelegramId(scope),
      destination.trialOverrides(scope, existingIds),
      destination.trialDecided(scope, existingIds),
      destination.tariffCandidates(scope),
    ]);

    // The review first (it reads no panel): an operator's ADOPT approval names a panel the
    // matcher will ask, so its name is one the panel read must be able to decide.
    const review = await this.prepareReview(
      scope,
      snapshot,
      mapping,
      productionLikeTarget,
      options.ownershipHold,
      options.inventoryHold,
      options.demoted ?? null,
    );
    // Per panel, exactly the names the matcher may ask of it. A source that resolves per name
    // (the Web Admin's) decides these when the panel is not one complete snapshot — a live
    // panel that keeps selling — and only these; any other source ignores them.
    const needed = neededNamesByPanel(
      serviceCandidateInvoices(snapshot),
      importableLegacyUserIds(snapshot.users, existingCustomers),
      mapping.policy,
      review.inputs.operatorPanels ?? new Map(),
      canonicalLegacyUsername,
      (key) => isLegacyImportKey('invoice', key),
    );
    const inventories = new Map<string, LegacyInventoryRead>();
    for (const panelId of mapping.policy.productionPanelIds) {
      inventories.set(
        panelId,
        await this.deps.inventory.read(scope, panelId, {
          needed: needed.get(panelId) ?? new Map(),
        }),
      );
    }

    // Shape keys first (from a plan with no shapes known), then the real plan.
    const draft = planLegacyImport({
      snapshot,
      mapping,
      salesCurrency,
      existingCustomers,
      existingOpenings,
      trialOverrides,
      trialDecided,
      existingShapes: new Map(),
      tariffCandidates,
      inventories,
      review: review.inputs,
    });
    const existingShapes = await destination.shapesByKey(
      scope,
      draft.shapes.map((s) => s.key),
    );
    const plan = planLegacyImport({
      snapshot,
      mapping,
      salesCurrency,
      existingCustomers,
      existingOpenings,
      trialOverrides,
      trialDecided,
      existingShapes,
      tariffCandidates,
      inventories,
      review: review.inputs,
    });
    return { plan, review, inventories, salesCurrency, existingOpenings };
  }

  /**
   * Mirza PR5 — the candidates of this snapshot's live invoices and every stored approval,
   * each approval through its gate (synthetic against the target first; bound to this row;
   * the panel mapped explicitly). Reads only: claiming is the apply's, under its lock.
   */
  private async prepareReview(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    productionLikeTarget: boolean,
    ownershipHold: ReadonlySet<string> | undefined,
    inventoryHold: ReadonlySet<string> | undefined,
    demoted: StoredDemotions | null,
  ): Promise<PreparedReview> {
    const live = new Map(serviceCandidateInvoices(snapshot).map((i) => [i.idInvoice, i]));
    const keys = [...live.keys()].filter(recordableKey);
    const candidates = new Map(
      (await this.deps.serviceCandidates.findByInvoiceKeys(scope, keys)).map((c) => [
        c.invoiceKey,
        c,
      ]),
    );
    const approvals = await this.deps.serviceCandidates.listApprovals(scope);
    const gates = new Map<string, ApprovalGate>();
    const operatorPanels = new Map<string, string>();
    for (const approval of approvals) {
      const gate = approvalGate(approval, live.get(approval.invoiceKey), {
        mapping,
        productionLikeTarget,
        snapshotSynthetic: snapshot.synthetic,
      });
      gates.set(approval.id, gate);
      if (gate.kind === 'ACCEPT' && gate.panelId !== null) {
        operatorPanels.set(approval.invoiceKey, gate.panelId);
      }
    }
    const keptAsHistory = new Set(
      [...candidates.values()]
        // A row of another source class is never acted on (nor its decision taken over).
        .filter((c) => c.reviewState === 'KEPT_AS_HISTORY' && c.synthetic === snapshot.synthetic)
        .map((c) => c.invoiceKey),
    );
    return {
      candidates,
      approvals,
      gates,
      inputs: {
        operatorPanels,
        keptAsHistory,
        ...(ownershipHold === undefined ? {} : { ownershipHold }),
        ...(inventoryHold === undefined ? {} : { inventoryHold }),
        ...(demoted === null
          ? {}
          : { demoted: new Map(demoted.entries.map((d) => [d.invoice, d.to] as const)) }),
      },
    };
  }

  /**
   * The approved dry run's inventory hold, as a set of invoice keys: read back from the run
   * inputs that recorded it for THIS source and accepted only when the keys hash to the
   * approved digest and number what the approval says. Anything else is a plan the owner did
   * not approve (`DRY_RUN_MISMATCH`), refused before any read of a panel and before any write.
   */
  private async inventoryHoldKeys(
    scope: TenantContext,
    input: LegacyImportInput,
  ): Promise<ReadonlySet<string> | undefined> {
    const approved = input.inventoryHold;
    if (approved === undefined) return undefined;
    const keys =
      approved.invoices === 0
        ? []
        : await this.deps.runInputs.findInventoryHold(
            scope,
            input.snapshot.fingerprint,
            approved.digest,
          );
    if (
      keys === null ||
      keys.length !== approved.invoices ||
      new Set(keys).size !== keys.length ||
      inventoryHoldDigest(keys) !== approved.digest
    ) {
      throw new NxpkgImportRefused(
        'DRY_RUN_MISMATCH',
        [
          "the approved dry run's inventory hold is not recorded for this source (or does not match its digest): nothing can be held that the owner did not approve. Nothing was written; run and approve a new dry run.",
        ],
        // Paired by the adapter with the approved report's `dryrun:inventory_hold:verified` 1.
        { 'apply:inventory_hold:verified': 0 },
      );
    }
    return new Set(keys);
  }

  private providerSection(prepared: Prepared) {
    const counts = this.deps.inventory.requestCounts();
    return {
      panels: prepared.plan.inventories,
      reads: counts.reads,
      refusedWrites: counts.refusedWrites,
      /** Rows per list page the double walk asked for (clamped as the walk clamps it). */
      inventoryPageSize: this.deps.inventory.pageSize(),
      /** Sent writes. Zero by construction: the port holds no method that can send one. */
      writes: 0,
    };
  }

  private sourceSection(snapshot: LegacySnapshot) {
    return {
      label: snapshot.label,
      engine: snapshot.descriptor.engine,
      version: snapshot.descriptor.version,
      readOnlyProof: snapshot.descriptor.readOnlyProof,
      fingerprint: snapshot.fingerprint,
      schemaHash: snapshot.schemaHash,
      tables: snapshot.tables,
      /** OQ-LWD-07: the `user-status` read set this snapshot decided statuses from. */
      userStatus: snapshot.userStatus,
    };
  }

  private mappingSection(mapping: PanelMapping) {
    return {
      fingerprint: mapping.fingerprint,
      mappedCodes: mapping.file.panels.length,
      testCodes: mapping.file.testPanels.length,
      declaredMissingCodes: mapping.file.missingPanels.length,
      declaredUnresolvedCodes: mapping.unresolved.size,
      productionPanels: mapping.policy.productionPanelIds,
    };
  }

  private report(
    mode: LegacyReportMode,
    scope: TenantContext,
    snapshot: LegacySnapshot | null,
    startedAt: Date,
    sections: Record<string, unknown>,
    verdict: string | null,
  ): LegacyImportReport {
    const now = this.deps.clock.now();
    return {
      format: LEGACY_REPORT_FORMAT,
      mode,
      synthetic: snapshot?.synthetic === true,
      generatedAt: now.toISOString(),
      durationMs: Math.max(0, now.getTime() - startedAt.getTime()),
      tenantId: scope.tenantId,
      codeVersion: this.deps.codeVersion,
      sections,
      verdict,
    };
  }

  // --- audit ---------------------------------------------------------------------------

  async audit(
    input: LegacyImportInput & { readonly evidence: LegacyEvidence },
  ): Promise<LegacyImportReport> {
    const startedAt = this.deps.clock.now();
    const prepared = await this.prepare(
      input.scope,
      input.snapshot,
      input.mapping,
      input.productionLikeTarget,
      holdOf(input),
    );
    const blockers: string[] = [];
    if (prepared.salesCurrency !== LEGACY_BALANCE_CURRENCY) {
      blockers.push(`sales currency is ${prepared.salesCurrency}; legacy balances are Toman (IRT)`);
    }
    for (const panel of prepared.plan.inventories) {
      // A read that held and left names unresolved is the inventory hold's (quarantined),
      // never a blocker; a read that failed is.
      if (inventoryReadFailed(panel))
        blockers.push(`inventory of panel ${panel.panelId} is incomplete (${panel.reason ?? '?'})`);
    }
    // WP-D2 / G10: every live real code_panel is mapped, a test panel, declared missing,
    // or declared unresolved with a reason. A code the map does not account for blocks.
    const completeness = panelMappingCompleteness(input.snapshot.liveInvoices, input.mapping);
    const incomplete = incompletePanelMapMessage(completeness);
    if (incomplete !== null) blockers.push(incomplete);
    return this.report(
      'AUDIT',
      input.scope,
      input.snapshot,
      startedAt,
      {
        source: this.sourceSection(input.snapshot),
        panelMapping: { ...this.mappingSection(input.mapping), completeness },
        provider: this.providerSection(prepared),
        plan: prepared.plan.tallies,
        evidence: input.evidence,
        crossChecks: crossCheckEvidence(input.evidence, input.snapshot, prepared.plan),
        blockers,
      },
      blockers.length === 0 ? 'READY_FOR_DRY_RUN' : 'BLOCKED',
    );
  }

  // --- dry run -------------------------------------------------------------------------

  async dryRun(input: LegacyImportInput): Promise<LegacyImportReport> {
    const { scope, actor, snapshot, mapping } = input;
    const startedAt = this.deps.clock.now();
    const prepared = await timedSection(
      this.deps.logger,
      'dry_run.prepare',
      () => this.prepare(scope, snapshot, mapping, input.productionLikeTarget, holdOf(input)),
      (p) => p.plan.users.length + p.plan.services.length,
    );
    const runId = this.deps.ids.uuid();
    await this.mutate(scope, actor, 'legacy_import.run.start', runId, async (tx) => {
      const outcome = await this.deps.runs.startOrResume(
        scope,
        {
          id: runId,
          mode: 'DRY_RUN',
          sourceFingerprint: snapshot.fingerprint,
          codeVersion: this.deps.codeVersion,
          now: this.deps.clock.now(),
        },
        tx,
      );
      await this.recordInputs(
        scope,
        runId,
        snapshot,
        mapping,
        prepared.salesCurrency,
        holdDigestOf(input),
        tx,
        undefined,
        prepared.plan.inventoryHold,
        // NEXA v096 PR-1: what an apply bound to this digest compares a demotion with.
        {
          approval: {
            planTalliesDigest: planTalliesDigest(prepared.plan),
            adoptions: approvedAdoptionsOf(prepared.plan.services),
          },
        },
      );
      await this.auditRun(scope, actor, 'legacy_import.run.start', outcome.run, mapping, tx);
    });

    const statuses: LegacyImportMapStatus[] = [];
    for (const u of prepared.plan.users) {
      statuses.push(u.decision.kind === 'IMPORT' ? 'IMPORTED' : 'MANUAL_REVIEW');
    }
    for (const s of prepared.plan.services) {
      // The status the import would record: P6's IMPORTED for an eligible row, the map
      // decision otherwise, and MANUAL_REVIEW for a key the map cannot hold.
      const d = s.decision;
      statuses.push(
        d.category === 'ADOPTION_ELIGIBLE' ? 'IMPORTED' : (d.map?.status ?? 'MANUAL_REVIEW'),
      );
    }
    await timedSection(
      this.deps.logger,
      'dry_run.decisions',
      async () => {
        for (let i = 0; i < statuses.length; i += DRY_RUN_BATCH) {
          const batch = statuses.slice(i, i + DRY_RUN_BATCH);
          await this.mutate(scope, actor, 'legacy_import.run.dry_run_batch', runId, async (tx) => {
            const now = this.deps.clock.now();
            // The batch's counts in one conditional UPDATE: the counters end where one
            // increment per decision would have left them.
            const counts: Partial<Record<LegacyImportMapStatus, number>> = {};
            for (const status of batch) counts[status] = (counts[status] ?? 0) + 1;
            await this.deps.runs.recordDryRunDecisions(scope, runId, counts, now, tx);
            await this.deps.runs.checkpoint(scope, runId, i + batch.length, now, tx);
          });
        }
      },
      () => statuses.length,
    );
    const finished = await this.finish(scope, actor, runId, mapping, { status: 'COMPLETED' });
    return this.report(
      'DRY_RUN',
      scope,
      snapshot,
      startedAt,
      {
        run: runSection(finished),
        source: this.sourceSection(snapshot),
        panelMapping: this.mappingSection(mapping),
        provider: this.providerSection(prepared),
        plan: prepared.plan.tallies,
        heldLiveServices: prepared.plan.services.filter(
          ({ invoice, decision }) =>
            isLiveInvoiceStatus(invoice.status) && decision.category !== 'ADOPTION_ELIGIBLE',
        ).length,
        // What an import is given back as `dryRunTalliesDigest` (DRY_RUN_MISMATCH).
        planTalliesDigest: planTalliesDigest(prepared.plan),
        ...ownershipHoldSection(input, prepared.plan),
        ...inventoryHoldSection(prepared.plan),
      },
      'NO_BUSINESS_WRITE',
    );
  }

  // --- import / resume -----------------------------------------------------------------

  async apply(
    input: LegacyImportInput &
      LegacyFreshMigrationInput & {
        readonly mode: 'IMPORT' | 'RESUME';
        readonly afterPhase?: (phase: ApplyPhase) => Promise<void> | void;
        readonly cutoverGate?: LegacyCutoverGateInput;
      },
  ): Promise<LegacyImportReport> {
    // Claimed BEFORE anything is read, held until the last write: a second process is
    // refused at once instead of walking the same rows beside this one.
    const lease = await this.deps.processLock.tryAcquire(input.scope.tenantId);
    if (lease === null) {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        "Another importer process is applying this tenant's import right now. Wait for it to finish. " +
          'A process that died holds nothing: its claim ended with its database connection, so a resume after a crash is never refused here.',
      );
    }
    try {
      return await this.applyClaimed(input, lease);
    } finally {
      await lease.release();
    }
  }

  private async applyClaimed(
    input: LegacyImportInput &
      LegacyFreshMigrationInput & {
        readonly mode: 'IMPORT' | 'RESUME';
        readonly afterPhase?: (phase: ApplyPhase) => Promise<void> | void;
        readonly cutoverGate?: LegacyCutoverGateInput;
      },
    lease: LegacyImportProcessLease,
  ): Promise<LegacyImportReport> {
    const { scope, actor, snapshot, mapping } = input;
    const startedAt = this.deps.clock.now();
    // Mirza PR6: the cutover gate, decided FIRST — before the inventory walk reads a single
    // provider page — and again inside the start transaction, where it is authoritative.
    const gate = cutoverGateOf(input);
    if (gate !== null) {
      await this.deps.uow.run(scope, async (tx) => {
        await this.requireCutover(input, gate, tx);
        await this.requireStopSales(scope, 'START', tx);
      });
    }
    const inventoryHold = await this.inventoryHoldKeys(scope, input);
    // NEXA v096 PR-1 (Codex review on #392): a resume plans with the demotions its run's start
    // accepted, so an approved adoption demoted then is never adopted now — not when its name
    // resolves again, nor when the account is back on the panel. Checked against the stored
    // row again inside the start transaction, below.
    const carried =
      input.mode === 'RESUME' ? await this.runningApplyDemotions(scope, snapshot) : null;
    let prepared = await timedSection(
      this.deps.logger,
      'apply.prepare',
      () =>
        this.prepare(scope, snapshot, mapping, input.productionLikeTarget, {
          forApply: true,
          ...holdOf(input),
          ...(inventoryHold === undefined ? {} : { inventoryHold }),
          demoted: carried,
        }),
      (p) => p.plan.users.length + p.plan.services.length,
    );
    // G10, the same predicate as the audit, decided again NOW: an import never starts on
    // a map that forgets a live code_panel — whatever the audit said earlier.
    const incomplete = incompletePanelMapMessage(
      panelMappingCompleteness(snapshot.liveInvoices, mapping),
    );
    if (incomplete !== null) throw new PanelMappingRefused([incomplete]);
    if (prepared.salesCurrency !== LEGACY_BALANCE_CURRENCY) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        `The tenant sells in ${prepared.salesCurrency}; legacy balances are Toman (IRT) and are never converted.`,
      );
    }
    // Production-like `.nxpkg` (or any import bound to a dry run's digest): an import plans
    // only on a COMPLETE read of every production panel — the rule the owner's approval of the
    // dry run met. Refused as itself, before the digest and whether or not a digest was given
    // (the CLI's flag is optional), even where it would not move a tally: what the import
    // adopts from must be a read that held. A resume is not refused: its own writes stand.
    //
    // A per-name read that HELD but left needed names unresolved is not a failed read: those
    // invoices are the inventory hold's. Only the approved hold may cover them — an invoice this
    // read leaves unresolved that the approval did not hold (one it found eligible, missing, …,
    // or any at all when no hold was given) is a plan the owner never saw.
    const unread = prepared.plan.inventories.filter(inventoryReadFailed).length;
    const hold = prepared.plan.inventoryHold;
    const unheldAll = hold.given ? hold.unheld : hold.keys.size;
    const bound =
      input.mode === 'IMPORT' &&
      input.productionLikeTarget !== false &&
      (input.dryRunTalliesDigest !== undefined || snapshot.descriptor.engine === 'NXPKG');
    // NEXA v096 PR-1: the approved dry run's adoptions, read once and only when a demotion could
    // explain a difference (`demotions.ts`). Null: none recorded under the approved digest.
    let approvedAdoptions: readonly ApprovedAdoption[] | null | undefined;
    const approvedOf = async (digest: string) => {
      // Codex review on #392: only a dry run decided under THIS panel mapping approved these
      // adoptions. Under another one (a code moved to another panel) a "gone" account is the
      // remap's doing, not the panel's, and is no demotion: none found, DRY_RUN_MISMATCH.
      approvedAdoptions ??= await this.deps.runInputs.findApprovedAdoptions(
        scope,
        snapshot.fingerprint,
        digest,
        mapping.fingerprint,
      );
      return approvedAdoptions;
    };
    // An unresolved name the approved hold does not cover may be a DEMOTION — but only of an
    // invoice the approved dry run adopted, and only under the approved hold (whose digest the
    // plan binds, unchanged). Every other one is still a plan the owner never saw. Whether the
    // demotions are ALL that moved is the digest's question, below.
    let unheld = unheldAll;
    if (
      bound &&
      unread === 0 &&
      unheld > 0 &&
      hold.given &&
      input.dryRunTalliesDigest !== undefined
    ) {
      const approved = await approvedOf(input.dryRunTalliesDigest);
      if (approved !== null) {
        const adopted = new Set(approved.map((a) => a[0]));
        unheld = [...hold.unheldKeys].filter((key) => !adopted.has(key)).length;
      }
    }
    if (bound && (unread > 0 || unheld > 0)) {
      throw new NxpkgImportRefused(
        'DRY_RUN_MISMATCH',
        [
          unread > 0
            ? `${String(unread)} production panel(s) had no complete RickPanel inventory when the import read them: the plan cannot be compared with the approved dry run. Nothing was written; run and approve a new dry run.`
            : `${String(unheld)} live invoice(s) have a username the import's RickPanel read left unresolved that the approved dry run did not hold: the plan is not the approved one. Nothing was written; run and approve a new dry run.`,
        ],
        planTalliesRefusalCounts(prepared.plan),
      );
    }
    // `.nxpkg`: an import starts only from the plan the owner approved in its dry run. A
    // resume is not compared: its own earlier writes are part of NEXA's state now.
    let demotions: StoredDemotions | null = null;
    if (input.mode === 'IMPORT' && input.dryRunTalliesDigest !== undefined) {
      const approvedDigest = input.dryRunTalliesDigest;
      const now = planTalliesDigest(prepared.plan);
      if (now !== approvedDigest) {
        // A dry run approved before v2 carries the v1 digest of the same tallies: said as
        // that, not as a plan that moved. The owner runs and approves a new dry run.
        const outdated = planTalliesDigestV1(prepared.plan) === approvedDigest;
        // NEXA v096 PR-1: a plan that differs from the approved one by DEMOTIONS only (an
        // approved adoption whose account the live panel lost since, or whose name is now
        // unresolved) is applied with them, up to the cap. Anything else refuses below.
        const approved = outdated ? null : await approvedOf(approvedDigest);
        const verdict =
          approved === null ? null : demotionsAgainst(prepared.plan, approved, approvedDigest);
        if (approved !== null && verdict?.kind === 'DEMOTED') {
          const cap = demotionCap(approved.length, await this.demotionCapSetting(scope));
          if (verdict.demotions.length > cap) {
            throw new NxpkgImportRefused(
              'DRY_RUN_MISMATCH',
              [
                `${String(verdict.demotions.length)} approved adoptable service(s) are gone from the live panel or unresolved since the approved dry run — more than the demotion cap of ${String(cap)}: the panel or its read is probably broken, not just moving. Nothing was written; run and approve a new dry run.`,
              ],
              {
                ...planTalliesRefusalCounts(prepared.plan),
                'demotions:count': verdict.demotions.length,
                'demotions:cap': cap,
              },
            );
          }
          // The adoption phase decides again from the review inputs: it is handed the
          // demotions too, so this start and its resume decide them alike.
          prepared = {
            ...prepared,
            plan: verdict.plan,
            review: {
              ...prepared.review,
              inputs: {
                ...prepared.review.inputs,
                demoted: new Map(verdict.demotions.map((d) => [d.invoice, d.to] as const)),
              },
            },
          };
          demotions = { cap, approvedAdoptable: approved.length, entries: verdict.demotions };
          // The one summary line (counts only): the list is the operator's, in the report.
          this.deps.logger?.info(
            { demotions: verdict.demotions.length, cap, approvedAdoptable: approved.length },
            'the import demoted approved adoptable services the live panel lost since the approved dry run',
          );
        } else {
          // The import's own tallies go with the refusal (counts only): which one moved is
          // the diagnosis, and the message itself is never shown past the adapter (L3).
          throw new NxpkgImportRefused(
            'DRY_RUN_MISMATCH',
            [
              outdated
                ? 'the approved dry run carries a digest of an earlier format; run and approve a new dry run. Nothing was written.'
                : `the plan's tallies digest is ${now}, not the approved dry run's ${approvedDigest}: NEXA's state or the input changed since the dry run, beyond any demotion. Nothing was written.`,
            ],
            outdated
              ? { [PLAN_DIGEST_FORMAT_OUTDATED]: 1 }
              : {
                  ...planTalliesRefusalCounts(prepared.plan),
                  ...(verdict?.kind === 'NOT_DEMOTIONS' && verdict.demotions > 0
                    ? { 'demotions:beside_other_changes': verdict.demotions }
                    : {}),
                },
          );
        }
      }
    }
    const holdDigest = holdDigestOf(input);
    const freshGuard = input.freshTarget === true || snapshot.descriptor.engine === 'NXPKG';
    const preImport = await this.deps.destination.walletTotals(scope, prepared.salesCurrency, {
      excludeOpenings: true,
    });
    const runId = this.deps.ids.uuid();
    let recordedDemotions: StoredDemotions | null = null;
    const run = await this.mutate(scope, actor, 'legacy_import.run.start', runId, async (tx) => {
      const cutover = gate === null ? null : await this.requireCutover(input, gate, tx);
      // aud6 F2: the freeze is measured in the import window itself, inside the transaction
      // that starts (or resumes) the run — not only by the gate after it.
      if (gate !== null) await this.requireStopSales(scope, 'START', tx);
      const outcome = await this.deps.runs.startOrResume(
        scope,
        {
          id: runId,
          mode: 'APPLY',
          sourceFingerprint: snapshot.fingerprint,
          codeVersion: this.deps.codeVersion,
          now: this.deps.clock.now(),
        },
        tx,
      );
      if (input.mode === 'IMPORT' && outcome.kind === 'RESUMED') {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          `Run ${outcome.run.id} from this source is still RUNNING (interrupted). Use --mode resume.`,
        );
      }
      if (input.mode === 'RESUME' && outcome.kind === 'STARTED') {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          'There is no RUNNING import of this source to resume. Use --mode import.',
        );
      }
      // `.nxpkg` (H1): the fresh target, decided again HERE — in the transaction that starts
      // the run, with the tenant row locked so nothing lands in it until this commits. A new
      // run only: a resume's tenant holds the run's own writes.
      if (freshGuard && outcome.kind === 'STARTED') {
        const fresh = await this.deps.destination.freshTargetCounts(
          scope,
          {
            sourceFingerprint: snapshot.fingerprint,
            excludeRunId: outcome.run.id,
            lockTenant: true,
          },
          tx,
        );
        if (!fresh.fresh) {
          throw new NxpkgImportRefused(
            'FRESH_TARGET_NOT_EMPTY',
            [
              'the tenant already holds operational data; nothing is deleted to make room',
              ...freshTargetProblems(fresh),
            ],
            fresh.counts,
          );
        }
      }
      await this.bindUserStatus(scope, actor, snapshot, tx);
      const stored = await this.recordInputs(
        scope,
        outcome.run.id,
        snapshot,
        mapping,
        prepared.salesCurrency,
        holdDigest,
        tx,
        preImport,
        inventoryHold === undefined ? null : prepared.plan.inventoryHold,
        { demotions },
      );
      // A resume reports what its first start accepted (insert-or-nothing keeps that row).
      recordedDemotions = stored.demotions;
      // …and was planned with exactly those (read before the panel read, outside this
      // transaction): anything else is not the run being resumed.
      if (input.mode === 'RESUME' && demotionKeys(stored.demotions) !== demotionKeys(carried)) {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          `Run ${outcome.run.id} records other demotions than the resume planned with; run the resume again.`,
        );
      }
      if (stored.panelMappingFingerprint !== mapping.fingerprint) {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          `Run ${outcome.run.id} was started under a different panel mapping; resume needs the same mapping file.`,
        );
      }
      if (stored.ownershipHoldDigest !== holdDigest) {
        throw ownershipHoldMismatch(outcome.run.id, 'resume');
      }
      if (stored.inventoryHoldDigest !== (input.inventoryHold?.digest ?? null)) {
        throw inventoryHoldMismatch(outcome.run.id, 'resume');
      }
      await this.auditRun(
        scope,
        actor,
        outcome.kind === 'RESUMED' ? 'legacy_import.run.resume' : 'legacy_import.run.start',
        outcome.run,
        mapping,
        tx,
        cutover === null
          ? undefined
          : {
              cutover: {
                cutoverApprovalId: cutover.approvalId,
                rerunApprovalIds: cutover.rerunApprovalIds,
                supersededSources: cutover.supersededSources,
              },
            },
      );
      return outcome.run;
    });

    const tallies: ApplyTallies = {
      customers: {
        created: 0,
        createdBlocked: 0,
        matchedExisting: 0,
        manualReviewRecorded: 0,
        sourceChanged: 0,
        entityMismatch: 0,
        reviewClosed: 0,
      },
      openings: {
        POSTED: 0,
        ALREADY_POSTED: 0,
        ZERO_NO_ENTRY: 0,
        CONFLICT: 0,
        postedSumMinor: 0n,
        creditPostedSumMinor: 0n,
        debitPostedSumMinor: 0n,
        debitPosted: 0,
        CUSTOMER_NOT_IMPORTED: 0,
        customerNotImportedPositiveSumMinor: 0n,
        customerNotImportedNegativeSumMinor: 0n,
      },
      trials: { APPLIED: 0, REPLAYED: 0, CONFLICT: 0, decisions: {} },
      products: { created: 0, existing: 0, unmappable: 0, tariff: {} },
      services: {
        categories: {} as Record<ServiceCandidateCategory, number>,
        map: {
          INSERTED: 0,
          UPDATED: 0,
          UNCHANGED: 0,
          REFUSED: 0,
          reviewClosed: 0,
          keyInvalid: 0,
        },
        adoption: {
          wired: this.deps.adoption !== null,
          ADOPTED: 0,
          ALREADY_ADOPTED: 0,
          REVIEW_CLOSED: 0,
          MANUAL_REVIEW: 0,
          SKIPPED: 0,
          FAILED: 0,
          alreadyAdoptedSourceChanged: 0,
          reviewReasons: {},
          PENDING: 0,
          KEPT_AS_HISTORY: 0,
          flaggedForReview: 0,
          notesOverLimit: 0,
        },
        outcomes: Object.fromEntries(LEGACY_SERVICE_OUTCOMES.map((o) => [o, 0])) as Record<
          LegacyServiceOutcome,
          number
        >,
        candidates: {
          INSERTED: 0,
          UPDATED: 0,
          UNCHANGED: 0,
          sourceClassMismatch: 0,
          unrecordable: 0,
        },
        approvals: {
          executed: 0,
          refused: {},
          left: {},
          claimLost: 0,
          withdrawnDuringRun: 0,
          unconfirmed: 0,
          released: 0,
        },
      },
    };
    let phase: ApplyPhase = 'customers';
    const hook = async (p: ApplyPhase) => {
      if (input.afterPhase !== undefined) await input.afterPhase(p);
      // Between phases: a claim whose session ended may already be someone else's.
      // Stopping here leaves the run RUNNING — the ordinary interruption a resume finishes.
      if (lease.isLost()) {
        throw new Error('the process claim was lost (its database session ended); stopping');
      }
    };
    try {
      if (lease.isLost()) {
        throw new Error('the process claim was lost (its database session ended); stopping');
      }
      const log = this.deps.logger;
      const users = prepared.plan.users.length;
      const imported = await timedSection(
        log,
        'apply.customers',
        () => this.customersPhase(scope, actor, run.id, prepared.plan, tallies),
        () => users,
      );
      await hook('customers');
      phase = 'openings';
      await timedSection(
        log,
        'apply.wallet_openings',
        () => this.openingsPhase(scope, actor, run.id, snapshot, prepared, imported, tallies),
        () => users,
      );
      await hook('openings');
      phase = 'trials';
      await timedSection(
        log,
        'apply.trials',
        () => this.trialsPhase(scope, actor, run.id, prepared, snapshot, imported, tallies),
        () => users,
      );
      await hook('trials');
      phase = 'products';
      const shapeIds = await timedSection(
        log,
        'apply.products',
        () => this.productsPhase(scope, actor, run.id, prepared, tallies),
        () => prepared.plan.shapes.length,
      );
      await hook('products');
      phase = 'adoption';
      await timedSection(
        log,
        'apply.services',
        () =>
          this.adoptionPhase(
            scope,
            actor,
            run.id,
            prepared,
            snapshot,
            mapping,
            imported,
            shapeIds,
            tallies,
            gate?.expectation.invoiceArchiveFingerprint ?? input.invoiceArchiveFingerprint ?? null,
          ),
        () => prepared.plan.services.length,
      );
      await hook('adoption');
    } catch (error) {
      throw new LegacyImportInterrupted(run.id, phase, error);
    }
    const attention = applyAttention(tallies);
    // Mirza PR6: the counts a person must see are recorded with the run's finish, so the
    // final report v2 READS them (`applyRun` section) instead of assuming a clean run.
    const finished = await this.finish(
      scope,
      actor,
      run.id,
      mapping,
      { status: 'COMPLETED' },
      { applyOutcome: applyOutcomeRecord(tallies, attention) },
      // aud6 F2: and again in the transaction that finishes it. A run whose sales were
      // reopened meanwhile is never COMPLETED: it stays RUNNING, and a resume under a
      // restored freeze finishes it.
      gate === null ? undefined : (tx) => this.requireStopSales(scope, 'FINISH', tx),
    );
    const adoptionPending = tallies.services.adoption.PENDING > 0;
    return this.report(
      input.mode,
      scope,
      snapshot,
      startedAt,
      {
        run: runSection(finished),
        source: this.sourceSection(snapshot),
        panelMapping: this.mappingSection(mapping),
        provider: this.providerSection(prepared),
        plan: prepared.plan.tallies,
        ...ownershipHoldSection(input, prepared.plan),
        ...storedDemotionsSection(recordedDemotions),
        applied: tallies,
        attention,
      },
      attention.total > 0
        ? 'COMPLETED_WITH_FAILURES'
        : adoptionPending
          ? 'COMPLETED_ADOPTION_PENDING_P6'
          : 'COMPLETED',
    );
  }

  // --- adopt approved (`service-review.md` §4b) -------------------------------------------

  /**
   * The "adopt approved" lane (`docs/legacy-migration/service-review.md` §4b).
   *
   * After a `.nxpkg` import COMPLETED, an operator may approve the ADOPT of a candidate the
   * import quarantined (an `INVENTORY_INCOMPLETE` name under the inventory hold, `NO_PANEL`,
   * `PROVIDER_MISSING`, …). No new APPLY run can start on that tenant (`FRESH_TARGET_NOT_EMPTY`),
   * so the approval would wait for ever. This lane executes it — and nothing else:
   *
   * 1. It is a RUN (`ADOPT_APPROVED`): started only while no other run is RUNNING (its own
   *    interrupted run of this source is resumed), only for a tenant whose latest APPLY run
   *    COMPLETED from THIS `.nxpkg` source, under the same panel map, ownership hold and
   *    inventory hold (recorded on its own run inputs and compared as a resume compares them).
   *    The fresh-target guard is not asked BY MODE; the guard itself is unchanged and still
   *    refuses every IMPORT. Every write is `mutate`'s: `maintenance.run` through the guard,
   *    `ScopeActivityReader` inside the transaction, the installation write gate (a recovery
   *    or another import APPLYING refuses it) — and P6's own, which does the same.
   * 2. It touches ONLY the ADOPT_APPROVED / ADOPTING candidates: each passes `approvalGate`
   *    and is claimed by version exactly as in an APPLY run (`claimApprovals`). No other
   *    candidate, customer, wallet, debt, trial, shape or map row is written.
   * 3. It reads only the panels those claims name, with the existing per-name read, `needed`
   *    being exactly their names (`laneNeededNamesByPanel`). Read-only by construction.
   * 4. It decides again: `decideServiceCandidate` on the operator's panel, the ownership rule
   *    over ALL live invoices of the snapshot (another owner's invoice naming the same account
   *    makes the approved one `AMBIGUOUS_OWNERSHIP`; the inventory hold is deliberately NOT
   *    applied, so a held invoice the read now resolves is a claim again), the ownership hold,
   *    then P6 — runtime state, customer, product, panel lock and type, the name not a NEXA
   *    service or reservation — under the invoice lock. An approved name the read still cannot
   *    decide settles back to OPEN with `last_approval_refusal = INVENTORY_INCOMPLETE`.
   * 5. Every claimed approval is settled (`settleClaims`) and every execution and refusal is
   *    audited, codes and ids only.
   *
   * Refusals before anything is written are `NxpkgImportRefused('ADOPT_REFUSED')`; another run
   * RUNNING, or another importer process, is the importer's transient `RUN_CONFLICT`.
   */
  async adoptApproved(input: LegacyAdoptApprovedInput): Promise<LegacyImportReport> {
    const lease = await this.deps.processLock.tryAcquire(input.scope.tenantId);
    if (lease === null) {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        "Another importer process is applying this tenant's import right now. Wait for it to finish. " +
          'A process that died holds nothing: its claim ended with its database connection, so a resume after a crash is never refused here.',
      );
    }
    try {
      return await this.adoptApprovedClaimed(input, lease);
    } finally {
      await lease.release();
    }
  }

  private async adoptApprovedClaimed(
    input: LegacyAdoptApprovedInput,
    lease: LegacyImportProcessLease,
  ): Promise<LegacyImportReport> {
    const { scope, actor, snapshot, mapping: importMapping } = input;
    const startedAt = this.deps.clock.now();
    const refuse = (why: string) =>
      new NxpkgImportRefused('ADOPT_REFUSED', [`${why} Nothing was read from a panel or written.`]);
    if (this.deps.adoption === null)
      throw refuse('The adoption step is not wired in this process.');
    // Only after a `.nxpkg` import: the lane exists for the inventory hold's quarantine, and
    // the source it re-reads is the package that import was made from.
    if (snapshot.descriptor.engine !== 'NXPKG') {
      throw refuse('The adopt-approved lane follows a .nxpkg import only.');
    }
    // The targeted re-read covers only the claimed names' own panels. An invoice of another
    // owner whose panel code is declared MISSING is matched across every production panel, so
    // here it would be UNDECIDABLE — not a claim — and the approved invoice adopted beside it.
    // A `.nxpkg` map never declares a missing panel; a map that does is refused, not trusted
    // (adopt-lane review P2-1).
    if (importMapping.policy.missingPanels.size > 0) {
      throw refuse('The adopt-approved lane needs a panel map that declares no missing panel.');
    }
    // Never beside another run. A lane run of THIS source left RUNNING by a crash is resumed:
    // its claims are executed again (P6 is idempotent per invoice) and settled.
    const runningId = await this.deps.destination.runningRun(scope);
    if (runningId !== null) {
      const running = await this.deps.runs.findRun(scope, runningId);
      if (
        running === null ||
        running.mode !== 'ADOPT_APPROVED' ||
        running.sourceFingerprint !== snapshot.fingerprint
      ) {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          `Another legacy import run is RUNNING for this tenant (${runningId}); the adopt-approved lane never runs beside one. Nothing was written.`,
          { runId: runningId },
        );
      }
    }
    const holdDigest = holdDigestOf(input);
    let made: { readonly run: LegacyImportRunRecord; readonly inputs: LegacyRunInputs };
    try {
      made = await this.runMadeFrom(
        scope,
        snapshot,
        importMapping,
        'adopt-approved',
        holdDigest,
        input.inventoryHold?.digest ?? null,
      );
    } catch (error) {
      // Not COMPLETED, another source, another map or hold: the lane's own refusal.
      if (isNexaError(error)) throw refuse(error.message);
      throw error;
    }
    const importRun = made.run;
    if (made.inputs.sourceEngine !== 'NXPKG') {
      throw refuse(`Run ${importRun.id} was not made from a .nxpkg package.`);
    }
    if (input.expectedApplyRunId !== undefined && input.expectedApplyRunId !== importRun.id) {
      throw refuse(
        `The tenant's latest import run is ${importRun.id}, not the one this lane was asked for.`,
      );
    }
    // Bound to the import's own map above; decided under it plus the owner's approved legacy
    // product review (`withReviewedProducts`), which `prepareLane` holds to the review again.
    const mapping = await this.withReviewedProducts(scope, snapshot, importMapping);
    const inventoryHold = await this.inventoryHoldKeys(scope, input);
    const lane = await this.prepareLane(
      scope,
      snapshot,
      mapping,
      input.productionLikeTarget !== false,
      input.ownershipHold,
    );

    const approvals: ApprovalTallies = {
      executed: 0,
      refused: {},
      left: {},
      claimLost: 0,
      withdrawnDuringRun: 0,
      unconfirmed: 0,
      released: 0,
    };
    let notesOverLimit = 0;
    // A lane run of this source left RUNNING (a crash after its approvals settled) is resumed
    // and finished even when nothing waits any more: never left RUNNING, never reported as
    // NOTHING_TO_ADOPT over adoptions it made (adopt-lane review P2-4).
    if (lane.review.approvals.length === 0 && runningId === null) {
      // Nothing waits: no run, no read, no write.
      return this.report(
        'ADOPT_APPROVED',
        scope,
        snapshot,
        startedAt,
        {
          importRun: { id: importRun.id },
          source: this.sourceSection(snapshot),
          panelMapping: this.mappingSection(mapping),
          provider: { panelsRead: 0, reads: 0, refusedWrites: 0, writes: 0 },
          approvals: { met: 0, claimed: 0, stillUnresolved: 0, ...approvals },
        },
        'NOTHING_TO_ADOPT',
      );
    }

    const runId = this.deps.ids.uuid();
    const run = await this.mutate(scope, actor, 'legacy_import.run.start', runId, async (tx) => {
      const outcome = await this.deps.runs.startOrResume(
        scope,
        {
          id: runId,
          mode: 'ADOPT_APPROVED',
          sourceFingerprint: snapshot.fingerprint,
          codeVersion: this.deps.codeVersion,
          now: this.deps.clock.now(),
        },
        tx,
      );
      const stored = await this.recordInputs(
        scope,
        outcome.run.id,
        snapshot,
        mapping,
        made.inputs.walletCurrency,
        holdDigest,
        tx,
        undefined,
        inventoryHold === undefined || input.inventoryHold === undefined
          ? null
          : { keys: inventoryHold, digest: input.inventoryHold.digest },
      );
      // A resumed lane is decided under the inputs it started with, or not at all.
      if (stored.panelMappingFingerprint !== mapping.fingerprint) {
        throw errors.conflict(
          LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
          `Run ${outcome.run.id} was started under a different panel mapping; the adopt-approved lane needs the same mapping.`,
        );
      }
      if (stored.ownershipHoldDigest !== holdDigest) {
        throw ownershipHoldMismatch(outcome.run.id, 'the adopt-approved lane');
      }
      if (stored.inventoryHoldDigest !== (input.inventoryHold?.digest ?? null)) {
        throw inventoryHoldMismatch(outcome.run.id, 'the adopt-approved lane');
      }
      await this.auditRun(
        scope,
        actor,
        outcome.kind === 'RESUMED' ? 'legacy_import.run.resume' : 'legacy_import.run.start',
        outcome.run,
        mapping,
        tx,
        { adoptApproved: { importRunId: importRun.id } },
      );
      return outcome.run;
    });

    const inventories = new Map<string, LegacyInventoryRead>();
    const claimedCount = { n: 0 };
    try {
      if (lease.isLost()) {
        throw new Error('the process claim was lost (its database session ended); stopping');
      }
      // 1. The gate and the claim, exactly an APPLY run's.
      const claims = await this.claimApprovals(scope, actor, run.id, lane.review, approvals);
      claimedCount.n = claims.executing.size;
      if (lease.isLost()) {
        throw new Error('the process claim was lost (its database session ended); stopping');
      }
      // 2. The targeted re-read: only the panels the claims name, only their names.
      const needed = laneNeededNamesByPanel(
        serviceCandidateInvoices(snapshot).filter((i) => claims.executing.has(i.idInvoice)),
        new Set(lane.imported.keys()),
        mapping.policy,
        claims.operatorPanels,
        canonicalLegacyUsername,
        (key) => isLegacyImportKey('invoice', key),
      );
      for (const [panelId, names] of needed) {
        inventories.set(panelId, await this.deps.inventory.read(scope, panelId, { needed: names }));
      }
      // 3. Decide again — every live invoice, so the ownership rule sees every claim on an
      //    account; the inventory hold is NOT applied (the operator's approval is the decision
      //    about a held invoice, and a held invoice of another owner is a claim again).
      // A per-name read that found no gap-free decision walk decided NOTHING on its panel
      // (review H P1): never an index here, so every name on it stays INVENTORY_INCOMPLETE.
      const deciding = new Map(
        [...inventories].filter(
          ([, read]) =>
            !(
              read.ok &&
              read.complete &&
              read.resolution !== undefined &&
              !read.resolution.gapFree
            ),
        ),
      );
      const decided = decideAllServices(
        snapshot,
        mapping,
        inventoryIndexes(mapping, deciding),
        new Map([...lane.imported].map(([legacyId, who]) => [legacyId, who.telegramUserId])),
        (key) => (lane.shapes.get(key)?.resolved === true ? 'RESOLVED' : 'UNRESOLVED'),
        {
          operatorPanels: claims.operatorPanels,
          keptAsHistory: lane.review.inputs.keptAsHistory ?? new Set<string>(),
          ...(input.ownershipHold === undefined ? {} : { ownershipHold: input.ownershipHold }),
        },
      );
      const mine = decided.services.filter(({ invoice }) =>
        claims.executing.has(invoice.idInvoice),
      );
      const prior = new Map<string, LegacyImportMapRecord>();
      const keys = mine
        .map((s) => s.invoice.idInvoice)
        .filter((k) => isLegacyImportKey('invoice', k));
      for (let i = 0; i < keys.length; i += CUSTOMER_BATCH) {
        const rows = await this.deps.runs.findByLegacyKeys(
          scope,
          'invoice',
          keys.slice(i, i + CUSTOMER_BATCH),
        );
        for (const row of rows) prior.set(row.legacyId, row);
      }
      // 4. P6, for the claimed invoices still eligible, and for nothing else.
      const eligibleResults = new Map<string, EligibleResult>();
      const laneSoldAt = await this.deps.serviceCandidates.latestArchiveSoldAt(
        scope,
        mine.flatMap(({ invoice, decision }) =>
          decision.category === 'ADOPTION_ELIGIBLE' ? [invoice.idInvoice] : [],
        ),
      );
      const archiveNotes = await this.archiveNotes(
        scope,
        snapshot.fingerprint,
        input.invoiceArchiveFingerprint ?? null,
        keys,
      );
      for (const { invoice, decision } of mine) {
        if (decision.category !== 'ADOPTION_ELIGIBLE') continue;
        const before = prior.get(invoice.idInvoice);
        if (before !== undefined && isReviewClosedToRerun(before)) continue;
        const who = invoice.idUser === null ? undefined : lane.imported.get(invoice.idUser);
        if (who === undefined) continue;
        const note = importedCustomerNote(archiveNotes.get(invoice.idInvoice), invoice, who);
        const outcome = await this.adoptEligible(
          scope,
          actor,
          run.id,
          invoice,
          decision,
          who,
          lane.shapes,
          inventories,
          laneSoldAt.get(invoice.idInvoice) ?? null,
          note.note,
          claims.executing.get(invoice.idInvoice),
        );
        if (note.overLimit && matchesAdoption(outcome)) notesOverLimit += 1;
        eligibleResults.set(invoice.idInvoice, { kind: 'ADOPTION', outcome });
      }
      // 5. Each claimed approval settled: ADOPTED with the service the map names, or OPEN
      //    with the code that refused it.
      const outcomes = await this.outcomesOf(scope, mine, prior, eligibleResults);
      await this.settleClaims(scope, actor, run.id, claims.executing, outcomes, approvals);
    } catch (error) {
      throw new LegacyImportInterrupted(run.id, 'adoption', error);
    }
    const left = Object.values(approvals.left).reduce((a, b) => a + b, 0);
    // An approval the targeted read still could not decide (a panel read that failed, or held
    // no gap-free walk) is not done: the lane says so in its verdict, never a plain COMPLETED.
    const stillUnresolved = approvals.refused['INVENTORY_INCOMPLETE'] ?? 0;
    const attention = {
      approvalLeft: left,
      approvalUnconfirmed: approvals.unconfirmed,
      approvalStillUnresolved: stillUnresolved,
      total: left + approvals.unconfirmed + stillUnresolved,
    };
    const tallies = {
      met: lane.review.approvals.length,
      claimed: claimedCount.n,
      stillUnresolved,
      notesOverLimit,
      ...approvals,
    };
    const finished = await this.finish(
      scope,
      actor,
      run.id,
      mapping,
      { status: 'COMPLETED' },
      { adoptApproved: { importRunId: importRun.id, approvals: tallies, attention } },
    );
    const counts = this.deps.inventory.requestCounts();
    return this.report(
      'ADOPT_APPROVED',
      scope,
      snapshot,
      startedAt,
      {
        run: runSection(finished),
        importRun: { id: importRun.id },
        source: this.sourceSection(snapshot),
        panelMapping: this.mappingSection(mapping),
        provider: {
          panelsRead: inventories.size,
          reads: counts.reads,
          refusedWrites: counts.refusedWrites,
          /** Sent writes. Zero by construction: the port holds no method that can send one. */
          writes: 0,
        },
        approvals: tallies,
        attention,
      },
      attention.total > 0 ? 'COMPLETED_WITH_FAILURES' : 'COMPLETED',
    );
  }

  /**
   * The adopt-approved lane's map: the import's own map, its `products` extended by the
   * owner's APPROVED legacy product review — exactly the entries `products-export` writes
   * (`isExportable` under this source's CURRENT products read), for codes the import's map
   * does not name. An entry the import's map names is never replaced; if the review no longer
   * exports it, `prepareLane`'s review check refuses the lane, as it always did.
   *
   * Why (test server, real Mirza package, 2026-10-16): on the restore page the review rows are
   * written by the import's own products read, at the apply's start, so an import's map can
   * never carry them, and the lane — bound to that map's fingerprint — could never adopt a
   * service of a NAMED legacy product (~N of ~M candidates on the real panel's code),
   * whatever the owner decided on `/legacy-products`. The binding to the import's map is
   * unchanged (`runMadeFrom`); a product the review does not approve is never used.
   */
  private async withReviewedProducts(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
  ): Promise<PanelMapping> {
    const { destination } = this.deps;
    const readFingerprint = await destination.latestProductsReadFingerprint(
      scope,
      snapshot.fingerprint,
    );
    if (readFingerprint === null) return mapping;
    const added = (await destination.productReviewRows(scope)).flatMap((row) =>
      !mapping.products.has(row.codeProduct) &&
      row.approvedProductId !== null &&
      isExportable(row, readFingerprint)
        ? [{ codeProduct: row.codeProduct, productId: row.approvedProductId }]
        : [],
    );
    if (added.length === 0) return mapping;
    return parsePanelMapping(
      JSON.stringify({ ...mapping.file, products: [...mapping.file.products, ...added] }),
      scope.tenantId,
    );
  }

  /**
   * The lane's read-only preparation: the mapping checked against the tenant as an APPLY
   * checks it (the product map against the approved product review included), the approvals
   * and their gates, the customers the import made (a user's map row IMPORTED as THIS
   * customer, from THIS row's checksum — what the lane may hand P6), and the hidden shapes as
   * the import left them. Nothing is written; no panel is read.
   */
  private async prepareLane(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    productionLikeTarget: boolean,
    ownershipHold: ReadonlySet<string> | undefined,
  ): Promise<{
    readonly review: PreparedReview;
    readonly imported: ReadonlyMap<string, { telegramUserId: string; customerId: string }>;
    readonly shapes: ReadonlyMap<string, { id: string; resolved: boolean }>;
  }> {
    const { destination } = this.deps;
    if (!(await destination.tenantExists(scope))) {
      throw errors.notFound(PLATFORM_ERROR_CODES.TENANT_NOT_FOUND, 'No such tenant.');
    }
    validateProductMappingAgainstTenant(
      mapping,
      await destination.productIds(scope, [...mapping.products.values()]),
    );
    if (mapping.products.size > 0) {
      const refusal = productMapRefusalMessage(
        productMapAgainstReview(
          mapping.products,
          await destination.productReviewRows(scope),
          await destination.latestProductsReadFingerprint(scope, snapshot.fingerprint),
        ),
      );
      if (refusal !== null) throw new PanelMappingRefused([refusal]);
    }
    validatePanelMappingAgainstTenant(
      mapping,
      await destination.panels(scope, mapping.policy.productionPanelIds),
    );
    const review = await this.prepareReview(
      scope,
      snapshot,
      mapping,
      productionLikeTarget,
      ownershipHold,
      undefined,
      null,
    );

    const users = new Map(snapshot.users.map((u) => [u.id, u]));
    const telegramIds = snapshot.users
      .map((u) => u.id)
      .filter((id) => /^[1-9][0-9]{0,18}$/u.test(id));
    const existing = await destination.customersByTelegramIds(scope, telegramIds);
    const mappedUsers = new Set<string>();
    const imported = new Map<string, { telegramUserId: string; customerId: string }>();
    for (let i = 0; i < telegramIds.length; i += CUSTOMER_BATCH) {
      const rows = await this.deps.runs.findByLegacyKeys(
        scope,
        'user',
        telegramIds.slice(i, i + CUSTOMER_BATCH),
      );
      for (const row of rows) {
        if (row.status === 'IMPORTED') mappedUsers.add(row.legacyId);
        const user = users.get(row.legacyId);
        if (
          user === undefined ||
          row.status !== 'IMPORTED' ||
          row.entityType !== 'CUSTOMER' ||
          row.entityId === null ||
          row.checksum !== user.checksum
        ) {
          continue;
        }
        const decision = decideLegacyUser(user, existing.has(user.id));
        if (decision.kind !== 'IMPORT') continue;
        // The customer the map names must be the one this Telegram id is now.
        if (existing.get(decision.telegramUserId) !== row.entityId) continue;
        imported.set(user.id, {
          telegramUserId: decision.telegramUserId,
          customerId: row.entityId,
        });
      }
    }

    for (const user of snapshot.users) {
      if (mappedUsers.has(user.id)) continue;
      const telegramUserId = legacyTelegramId(user.id);
      if (telegramUserId === null) continue;
      const customerId = existing.get(telegramUserId);
      if (customerId !== undefined) imported.set(user.id, { telegramUserId, customerId });
    }

    const shapeKeys = new Set<string>();
    for (const invoice of serviceCandidateInvoices(snapshot)) {
      const keyed = legacyShapeKey({
        codePanel: invoice.codePanel,
        volume: invoice.volume,
        serviceTime: invoice.serviceTime,
        timeUnit: invoice.timeUnit,
        isCustom: invoice.isCustom,
      });
      if (keyed.ok) shapeKeys.add(keyed.key);
    }
    const shapes = new Map(
      [...(await destination.shapesByKey(scope, [...shapeKeys]))].map(([key, shape]) => [
        key,
        { id: shape.id, resolved: shape.tariffStatus === 'RESOLVED' },
      ]),
    );
    return { review, imported, shapes };
  }

  /** The tenant's panels among `panelIds` (read only), as the `.nxpkg` binding checks them. */
  panelFacts(scope: TenantContext, panelIds: readonly string[]): Promise<readonly PanelFacts[]> {
    return this.deps.destination.panels(scope, panelIds);
  }

  /**
   * `.nxpkg`: the fresh-target counts, read only (`fresh-target.ts`), not counting the read sets
   * of `sourceFingerprint`. A courtesy before a dry run or an import; an import decides again
   * inside its start transaction with the tenant locked.
   */
  freshTarget(scope: TenantContext, sourceFingerprint: string | null): Promise<FreshTargetCheck> {
    return this.deps.destination.freshTargetCounts(scope, { sourceFingerprint });
  }

  resolveTenant(ref: string): Promise<string | null> {
    return this.deps.destination.resolveTenantId(ref);
  }

  runningRun(scope: TenantContext): Promise<string | null> {
    return this.deps.destination.runningRun(scope);
  }

  /** The tenant's RUNNING run, with its mode and source (read only), or null. */
  async runningRunRecord(scope: TenantContext): Promise<LegacyImportRunRecord | null> {
    const id = await this.deps.destination.runningRun(scope);
    return id === null ? null : this.deps.runs.findRun(scope, id);
  }

  /**
   * Mirza migration PR1 — records one read set observation (`legacy_read_set_runs`): the
   * read set's fingerprint and the v1 source fingerprint the SAME read-only session
   * recomputed and found equal to the approved value. The caller has already compared
   * them; this writes nothing else, and observing the same thing twice writes no second row.
   * Charged to `maintenance.run` like every importer write; the tenant must still accept
   * work, read inside the transaction.
   */
  async recordReadSetRun(
    scope: TenantContext,
    actor: ActorContext,
    observation: Omit<LegacyReadSetRun, 'id' | 'recordedAt' | 'codeVersion'>,
  ): Promise<{ readonly run: LegacyReadSetRun; readonly created: boolean }> {
    const id = this.deps.ids.uuid();
    return this.mutate(
      scope,
      actor,
      'legacy_import.read_set.record',
      id,
      async (tx) => {
        const outcome = await this.deps.readSetRuns.recordReadSetRun(
          scope,
          {
            ...observation,
            id,
            codeVersion: this.deps.codeVersion,
            recordedAt: this.deps.clock.now(),
          },
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'legacy_import.read_set.record',
            entityType: 'LegacyReadSetRun',
            entityId: outcome.run.id,
            before: null,
            after: {
              readSet: outcome.run.readSet,
              fingerprintVersion: outcome.run.fingerprintVersion,
              readSetFingerprint: outcome.run.readSetFingerprint,
              sourceFingerprint: outcome.run.sourceFingerprint,
              created: outcome.created,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        return outcome;
      },
      'LegacyReadSetRun',
    );
  }

  /**
   * Mirza migration PR2 — `legacy-import products-read` (`products-ingest.ts`): digest the
   * `products` read set for approval, or, with that approval, ingest it into the legacy
   * product review under this tenant's importer claim and record the read set run.
   */
  readProducts(input: ProductsReadInput): Promise<ProductsReadOutcome> {
    return readLegacyProducts(
      {
        processLock: this.deps.processLock,
        review: this.deps.productReview,
        recordReadSetRun: (scope, actor, observation) =>
          this.recordReadSetRun(scope, actor, observation),
      },
      input,
    );
  }

  /**
   * Mirza migration PR3 — `legacy-import invoices-read` (`invoice-archive-ingest.ts`): digest
   * the `invoice-archive` read set for approval, or, with that approval, stage it, verify it
   * and append its revisions to the legacy invoice archive under this tenant's importer
   * claim, and record the read set run.
   */
  readInvoiceArchive(input: InvoicesReadInput): Promise<InvoicesReadOutcome> {
    return readLegacyInvoiceArchive(
      {
        processLock: this.deps.processLock,
        archive: this.deps.invoiceArchive,
        recordReadSetRun: (scope, actor, observation) =>
          this.recordReadSetRun(scope, actor, observation),
      },
      input,
    );
  }

  /**
   * R4 A4 — `legacy-import terms-backfill` (`terms-backfill.ts`): the previous bot's rules
   * acceptance, for an installation imported before the import carried it. Digest-only
   * without the read set's approval; with it, idempotent batches of one conditional UPDATE
   * each, under this tenant's importer claim. Sends nothing.
   */
  backfillTerms(input: TermsBackfillInput): Promise<TermsBackfillOutcome> {
    return backfillLegacyTerms(
      {
        processLock: this.deps.processLock,
        customers: this.deps.customers,
        mutate: (scope, actor, action, entityId, fn) =>
          this.mutate(scope, actor, action, entityId, fn, 'LegacyReadSet'),
        audit: (scope, actor, after, tx) =>
          this.deps.audit.record(
            scope,
            actor,
            {
              action: 'legacy_import.terms_backfill',
              entityType: 'LegacyReadSet',
              entityId: String(after['readSetFingerprint']),
              before: null,
              after,
              result: 'SUCCESS',
            },
            tx,
          ),
        now: () => this.deps.clock.now(),
      },
      input,
    );
  }

  /** Aborts the tenant's RUNNING run (any mode). The operator's exit from a stuck run. */
  async abortRunning(scope: TenantContext, actor: ActorContext, runId: string): Promise<void> {
    await this.mutate(scope, actor, 'legacy_import.run.abort', runId, async (tx) => {
      const run = await this.deps.runs.finish(
        scope,
        runId,
        { status: 'ABORTED' },
        this.deps.clock.now(),
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'legacy_import.run.abort',
          entityType: 'LegacyImportRun',
          entityId: run.id,
          before: { status: 'RUNNING' },
          after: { status: run.status },
          result: 'SUCCESS',
        },
        tx,
      );
    });
  }

  private async customersPhase(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    plan: LegacyPlan,
    tallies: ApplyTallies,
  ): Promise<Map<string, { telegramUserId: string; customerId: string }>> {
    const imported = new Map<string, { telegramUserId: string; customerId: string }>();
    const rows = plan.users.filter((u) => u.decision.kind !== 'INVALID_IDENTITY');
    let seen = 0;
    for (
      let i = 0, size = BULK_BATCH_FIRST;
      i < rows.length;
      i += size, size = nextBulkBatch(size)
    ) {
      const batch = rows.slice(i, i + size);
      const written = await this.mutate(
        scope,
        actor,
        'legacy_import.customers',
        runId,
        async (tx) => {
          const local: { legacyId: string; telegramUserId: string; customerId: string }[] = [];
          const priors = new Map(
            (
              await this.deps.runs.findByLegacyKeys(
                scope,
                'user',
                batch.map((b) => b.row.id),
                tx,
              )
            ).map((r) => [r.legacyId, r]),
          );
          const now = this.deps.clock.now();
          // The batch's writes, many rows a statement: first the customers (a refused row is
          // decided BEFORE any write, so it leaves no customer behind), then every map row,
          // then the audit rows and events of the customers this batch created. One
          // transaction, as before: a refusal that must roll back a new customer rolls back
          // the batch.
          type Planned = (typeof batch)[number];
          const reviews: {
            row: Planned['row'];
            decision: Extract<Planned['decision'], { kind: 'MANUAL_REVIEW' }>;
          }[] = [];
          const importing: {
            row: Planned['row'];
            decision: Extract<Planned['decision'], { kind: 'IMPORT' }>;
            prior: LegacyImportMapRecord | undefined;
          }[] = [];
          for (const planned of batch) {
            const { row, decision } = planned;
            if (decision.kind === 'MANUAL_REVIEW') {
              reviews.push({ row, decision });
              continue;
            }
            if (decision.kind !== 'IMPORT') continue;
            const prior = priors.get(row.id);
            // Decided BEFORE any write, so a refused row leaves no customer behind: a row a
            // person closed is counted and never retried; source drift under an imported row
            // is a person's question.
            const resume = resumeDecision(prior ?? null, row.checksum);
            if (resume === 'REVIEW_CLOSED') {
              tallies.customers.reviewClosed += 1;
              continue;
            }
            if (resume === 'SOURCE_CHANGED') {
              tallies.customers.sourceChanged += 1;
              continue;
            }
            importing.push({ row, decision, prior });
          }
          const customers = await this.deps.customers.insertManyIfAbsent(
            scope,
            importing.map(({ row, decision }) => ({
              id: this.deps.ids.uuid(),
              telegramUserId: decision.telegramUserId,
              username: legacyProfileUsername(row.username),
              // OQ-LWD-07: a MirzaBot ban survives the cutover. Applies only to a customer
              // this statement creates; an existing customer's status is never touched.
              status: decision.blocked ? 'BLOCKED' : 'ACTIVE',
              now,
            })),
            tx,
          );
          const outcomes = await this.deps.runs.recordDecisions(
            scope,
            [
              ...reviews.map(({ row, decision }) => ({
                runId,
                legacyTable: 'user',
                legacyId: row.id,
                checksum: row.checksum,
                decision: { status: 'MANUAL_REVIEW' as const, reasonCode: decision.mapReason },
                now,
              })),
              ...importing.map(({ row, decision, prior }, i) => {
                const { customerId, created } = customers[i] as (typeof customers)[number];
                return {
                  runId,
                  legacyTable: 'user',
                  legacyId: row.id,
                  checksum: row.checksum,
                  decision: {
                    status: 'IMPORTED' as const,
                    entityType: 'CUSTOMER' as const,
                    entityId: customerId,
                    reasonCode: created
                      ? decision.openingKind === 'NEGATIVE'
                        ? ('NEGATIVE_BALANCE' as const)
                        : null
                      : // A rerun meets the customer it created itself: keep that row's own
                        // reason, or a rerun would relabel every created customer "existing".
                        prior?.status === 'IMPORTED' && prior.entityId === customerId
                        ? prior.reasonCode
                        : ('EXISTING_CUSTOMER' as const),
                  },
                  now,
                };
              }),
            ],
            tx,
          );
          reviews.forEach((_, i) => {
            const outcome = outcomes[i] as (typeof outcomes)[number];
            if (outcome.kind === 'REFUSED' && outcome.reason === 'REVIEW_CLOSED') {
              tallies.customers.reviewClosed += 1;
            } else if (outcome.kind === 'REFUSED') {
              tallies.customers.entityMismatch += 1;
            } else {
              tallies.customers.manualReviewRecorded += 1;
            }
          });
          const created: { customerId: string; blocked: boolean }[] = [];
          // R4 A4: the users whose previous-bot rules acceptance this batch carries over.
          const rulesAccepted: string[] = [];
          importing.forEach(({ row, decision }, i) => {
            const outcome = outcomes[reviews.length + i] as (typeof outcomes)[number];
            const customer = customers[i] as (typeof customers)[number];
            if (outcome.kind === 'REFUSED') {
              // Provenance is never rewritten. A customer this statement just created must
              // not outlive the refusal, so the batch rolls back and the run is interrupted.
              if (customer.created) {
                throw errors.conflict(
                  LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
                  `A legacy user's map row refused its new customer (${outcome.reason}).`,
                );
              }
              if (outcome.reason === 'REVIEW_CLOSED') tallies.customers.reviewClosed += 1;
              else if (outcome.reason === 'IMPORTED_SOURCE_CHANGED')
                tallies.customers.sourceChanged += 1;
              else tallies.customers.entityMismatch += 1;
              return;
            }
            if (customer.created) {
              tallies.customers.created += 1;
              if (decision.blocked) tallies.customers.createdBlocked += 1;
              created.push({ customerId: customer.customerId, blocked: decision.blocked });
            } else {
              tallies.customers.matchedExisting += 1;
            }
            local.push({
              legacyId: row.id,
              telegramUserId: decision.telegramUserId,
              customerId: customer.customerId,
            });
            if (row.termsAccepted) rulesAccepted.push(row.id);
          });
          /*
           * R4 A4: a user who accepted the previous bot's rules is imported as having accepted
           * them, through the map rows this transaction just wrote — a conditional UPDATE
           * (`IS NULL`), so a resume or a rerun sets nothing twice. No message, no event.
           */
          await this.deps.customers.markLegacyTermsAccepted(scope, rulesAccepted, now, tx);
          /*
           * ONE summary audit row per batch (Round 4 PR-E, E2), not one per customer: the
           * real import wrote ~200k identical rows here. The batch's counts and the first
           * and last customer it created; each customer's own provenance stays where it
           * always was — its `legacy_import_map` row and its `CustomerImported` event.
           */
          if (created.length > 0) {
            await recordAuditMany(
              this.deps.audit,
              scope,
              actor,
              [
                {
                  action: 'customer.legacy_imported',
                  entityType: 'LegacyImportRun',
                  entityId: runId,
                  before: null,
                  after: {
                    source: 'LEGACY_MIGRATION',
                    runId,
                    created: created.length,
                    blocked: created.filter((entry) => entry.blocked).length,
                    firstCustomerId: created[0]?.customerId ?? null,
                    lastCustomerId: created.at(-1)?.customerId ?? null,
                  },
                  result: 'SUCCESS' as const,
                },
              ],
              tx,
            );
          }
          await this.deps.outbox.writeMany(
            tx,
            actor,
            created.map(({ customerId }) => ({
              eventType: 'CustomerImported' as const,
              aggregateType: 'Customer' as const,
              aggregateId: customerId,
              payload: {
                source: 'LEGACY_MIGRATION' as const,
                runId,
              },
            })),
          );
          seen += batch.length;
          await this.deps.runs.checkpoint(scope, runId, seen, now, tx);
          return local;
        },
      );
      for (const w of written)
        imported.set(w.legacyId, { telegramUserId: w.telegramUserId, customerId: w.customerId });
    }
    return imported;
  }

  private async openingsPhase(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    snapshot: LegacySnapshot,
    prepared: Prepared,
    imported: ReadonlyMap<string, { telegramUserId: string; customerId: string }>,
    tallies: ApplyTallies,
  ): Promise<void> {
    // Every opening is idempotent by its reference (`legacy:opening:<tg>`), so a batch that
    // a crash interrupts is written again, exactly once, by the resume.
    let batch: MigrationOpeningBalanceCommand[] = [];
    let size = BULK_BATCH_FIRST;
    let inBatch = new Set<string>();
    const flush = async () => {
      if (batch.length === 0) return;
      const commands = batch;
      batch = [];
      inBatch = new Set();
      const outcomes = await this.deps.openings.postMany(scope, actor, commands);
      for (const outcome of outcomes) {
        tallies.openings[outcome.kind] += 1;
        if (outcome.kind === 'POSTED') {
          // A negative Mirza balance is a DEBIT of its magnitude (owner decision 2026-10-17).
          tallies.openings.postedSumMinor += outcome.signedAmountMinor;
          if (outcome.signedAmountMinor < 0n) {
            tallies.openings.debitPosted += 1;
            tallies.openings.debitPostedSumMinor += -outcome.signedAmountMinor;
          } else {
            tallies.openings.creditPostedSumMinor += outcome.signedAmountMinor;
          }
        }
      }
    };
    for (const planned of prepared.plan.users) {
      if (planned.decision.kind !== 'IMPORT') continue;
      const who = imported.get(planned.row.id);
      if (who === undefined) {
        // The customers phase refused this user's map row: nothing is written for their
        // money, and that is COUNTED, with the amount by sign — never a silent skip.
        const balance = planned.decision.balanceMinor;
        tallies.openings.CUSTOMER_NOT_IMPORTED += 1;
        if (balance > 0n) tallies.openings.customerNotImportedPositiveSumMinor += balance;
        else if (balance < 0n) tallies.openings.customerNotImportedNegativeSumMinor += -balance;
        continue;
      }
      // Two legacy rows matched to one customer: the second waits for the first's batch to
      // commit and then meets its opening, as two calls in that order would.
      if (inBatch.has(who.telegramUserId)) await flush();
      inBatch.add(who.telegramUserId);
      batch.push({
        customerId: who.customerId,
        telegramUserId: who.telegramUserId,
        legacyBalanceMinor: planned.decision.balanceMinor,
        currency: prepared.salesCurrency as CurrencyCode,
      });
      if (batch.length >= size) {
        await flush();
        size = nextBulkBatch(size);
      }
    }
    await flush();
  }

  private async trialsPhase(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    prepared: Prepared,
    snapshot: LegacySnapshot,
    imported: ReadonlyMap<string, { telegramUserId: string; customerId: string }>,
    tallies: ApplyTallies,
  ): Promise<void> {
    // Each decision is idempotent by its key (and the record is written once per customer),
    // so a batch that a crash interrupts is decided again, exactly once, by the resume.
    type TrialInput = Parameters<LegacyImporterDeps['trials']['preserveManyForImport']>[2][number];
    let batch: TrialInput[] = [];
    let size = BULK_BATCH_FIRST;
    let inBatch = new Set<string>();
    const flush = async () => {
      if (batch.length === 0) return;
      const inputs = batch;
      batch = [];
      inBatch = new Set();
      for (const answer of await this.deps.trials.preserveManyForImport(scope, actor, inputs)) {
        if (answer.kind === 'PAYLOAD_MISMATCH') {
          tallies.trials.CONFLICT += 1;
          continue;
        }
        const result = answer.result;
        tallies.trials[result.outcome] += 1;
        tallies.trials.decisions[result.record.decision] =
          (tallies.trials.decisions[result.record.decision] ?? 0) + 1;
      }
    };
    for (const planned of prepared.plan.users) {
      if (planned.decision.kind !== 'IMPORT') continue;
      const who = imported.get(planned.row.id);
      if (who === undefined) continue;
      // One customer twice: the second decision is made after the first commits, as before.
      if (inBatch.has(who.customerId)) await flush();
      inBatch.add(who.customerId);
      batch.push({
        idempotencyKey: `legacy-import:trial:${runId}:${who.customerId}`,
        customerId: who.customerId,
        legacy: {
          limitUsertest: planned.row.limitUsertest,
          hadTrial: snapshot.trialUsers.has(planned.row.id),
        },
      });
      if (batch.length >= size) {
        await flush();
        size = nextBulkBatch(size);
      }
    }
    await flush();
  }

  private async productsPhase(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    prepared: Prepared,
    tallies: ApplyTallies,
  ): Promise<Map<string, { id: string; resolved: boolean }>> {
    const shapes = new Map<string, { id: string; resolved: boolean }>();
    for (const planned of prepared.plan.shapes) {
      const ensured = await this.deps.products.ensureShapeForImport(scope, actor, {
        idempotencyKey: `legacy-import:shape:${sha256Hex(planned.key)}`,
        legacy: planned.input,
      });
      if (ensured.outcome === 'UNMAPPABLE') {
        tallies.products.unmappable += 1;
        continue;
      }
      if (ensured.outcome === 'CREATED') tallies.products.created += 1;
      else tallies.products.existing += 1;
      // Every run resolves again (once per run: the key carries it), so a public tariff
      // that changed since the last run refreshes the hidden product's price. The #177
      // rules are the shape service's: MATCH only, purchasable tariffs only, and no tariff
      // or several leave a RESOLVED shape as it is (reported, never withdrawn here). A
      // tariff an OPERATOR stated is a decision, never overwritten by a match.
      let resolved = ensured.shape.tariffStatus === 'RESOLVED';
      if (ensured.shape.resolution === 'OPERATOR_STATED') {
        tallies.products.tariff['OPERATOR_STATED_KEPT'] =
          (tallies.products.tariff['OPERATOR_STATED_KEPT'] ?? 0) + 1;
      } else {
        const result = await this.deps.products.resolveTariffMatchForImport(scope, actor, {
          idempotencyKey: `legacy-import:tariff:${ensured.shape.id}:${runId}`,
          shapeId: ensured.shape.id,
        });
        tallies.products.tariff[result.finding] =
          (tallies.products.tariff[result.finding] ?? 0) + 1;
        resolved = result.shape.tariffStatus === 'RESOLVED';
      }
      shapes.set(planned.key, { id: ensured.shape.id, resolved });
    }
    return shapes;
  }

  private async adoptionPhase(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    prepared: Prepared,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    imported: ReadonlyMap<string, { telegramUserId: string; customerId: string }>,
    shapes: ReadonlyMap<string, { id: string; resolved: boolean }>,
    tallies: ApplyTallies,
    invoiceArchiveFingerprint: string | null,
  ): Promise<void> {
    const importedUsers = new Map(
      [...imported.entries()].map(([legacyId, w]) => [legacyId, w.telegramUserId]),
    );
    const review = prepared.review;
    const keptAsHistory = review.inputs.keptAsHistory ?? new Set<string>();

    // Mirza PR5, step 1: the operators' ADOPT approvals, left, refused or CLAIMED
    // (`claimApprovals`, the one implementation the "adopt approved" lane shares).
    const executing = new Map<string, LegacyServiceCandidateRecord>();
    const operatorPanels = new Map<string, string>();
    if (this.deps.adoption === null) {
      // No adoption step: nothing can be executed. A claim an earlier run left ADOPTING is
      // released back to ADOPT_APPROVED, so it is never stuck where no person can reopen it.
      for (const approval of review.approvals) {
        if (approval.reviewState !== 'ADOPTING') continue;
        if (await this.releaseClaim(scope, actor, runId, approval, 'ADOPTION_NOT_WIRED')) {
          tallies.services.approvals.released += 1;
        }
      }
    } else {
      const claims = await this.claimApprovals(
        scope,
        actor,
        runId,
        review,
        tallies.services.approvals,
      );
      for (const [key, claimed] of claims.executing) executing.set(key, claimed);
      for (const [key, panelId] of claims.operatorPanels) operatorPanels.set(key, panelId);
    }

    // Step 2: decide every live invoice — the claimed approvals on the operator's panel,
    // everything else exactly as before (owner decision 8: no panel is never searched).
    const decided = decideAllServices(
      snapshot,
      mapping,
      inventoryIndexes(mapping, prepared.inventories),
      importedUsers,
      (key) => (shapes.get(key)?.resolved === true ? 'RESOLVED' : 'UNRESOLVED'),
      {
        operatorPanels,
        keptAsHistory,
        ...(review.inputs.ownershipHold === undefined
          ? {}
          : { ownershipHold: review.inputs.ownershipHold }),
        ...(review.inputs.inventoryHold === undefined
          ? {}
          : { inventoryHold: review.inputs.inventoryHold }),
        // Codex review on #392: the demotions the run's start accepted decide their invoices
        // here too — the adoption phase of a resume never adopts what the start demoted.
        ...(review.inputs.demoted === undefined ? {} : { demoted: review.inputs.demoted }),
      },
    );
    tallies.services.categories = { ...decided.categories };

    // What the map said BEFORE this run wrote anything: an adopted invoice stays adopted.
    const prior = new Map<string, LegacyImportMapRecord>();
    const mapKeys = decided.services
      .map((s) => s.invoice.idInvoice)
      .filter((k) => isLegacyImportKey('invoice', k));
    for (let i = 0; i < mapKeys.length; i += SERVICE_WRITE_BATCH) {
      const rows = await this.deps.runs.findByLegacyKeys(
        scope,
        'invoice',
        mapKeys.slice(i, i + SERVICE_WRITE_BATCH),
      );
      for (const row of rows) prior.set(row.legacyId, row);
    }

    // Every decision the importer itself made is recorded on the invoice's map row, in
    // batches, each batch one transaction with its checkpoint.
    const toRecord = decided.services.flatMap(({ invoice, decision }) => {
      if (decision.category === 'ADOPTION_ELIGIBLE') return [];
      if (decision.map === null) {
        // INVOICE_KEY_INVALID: the map cannot hold the key, so it is counted, not a row.
        tallies.services.map.keyInvalid += 1;
        return [];
      }
      return [{ invoice, rule: decision.map }];
    });
    const mapStarted = performance.now();
    for (let i = 0; i < toRecord.length; i += SERVICE_WRITE_BATCH) {
      const batch = toRecord.slice(i, i + SERVICE_WRITE_BATCH);
      await this.mutate(scope, actor, 'legacy_import.invoices', runId, async (tx) => {
        const now = this.deps.clock.now();
        // One multi-row write of the batch's map rows; a key that already has a row takes
        // `recordDecision`'s own path, so the outcomes are exactly the per-row ones.
        const written = await this.deps.runs.recordDecisions(
          scope,
          batch.map(({ invoice, rule }) => ({
            runId,
            legacyTable: 'invoice',
            legacyId: invoice.idInvoice,
            checksum: invoice.checksum,
            decision: rule,
            now,
          })),
          tx,
        );
        for (const outcome of written) {
          // A row a person closed (DISMISSED, or RESOLVED other than RETRY_AFTER_FIX) is
          // refused REVIEW_CLOSED: counted, never retried, never overwritten.
          if (outcome.kind === 'REFUSED' && outcome.reason === 'REVIEW_CLOSED') {
            tallies.services.map.reviewClosed += 1;
          } else {
            tallies.services.map[outcome.kind] += 1;
          }
        }
      });
    }

    this.deps.logger?.info(
      {
        section: 'apply.services.map_rows',
        rows: toRecord.length,
        ms: Math.round(performance.now() - mapStarted),
      },
      SECTION_TIMING_MESSAGE,
    );

    // An eligible invoice whose map row a person closed is not handed to P6, nor one a
    // person kept as history (P6 also re-reads that under the invoice lock).
    const adoptStarted = performance.now();
    let adoptions = 0;
    const eligibleResults = new Map<string, EligibleResult>();
    // The ORIGINAL purchase dates, from the invoice archive the apply recorded before writing
    // anything: an attached service's order is settled when the customer bought it.
    const eligibleKeys = decided.services.flatMap(({ invoice, decision }) =>
      decision.category === 'ADOPTION_ELIGIBLE' ? [invoice.idInvoice] : [],
    );
    const soldAt = await this.deps.serviceCandidates.latestArchiveSoldAt(scope, eligibleKeys);
    /*
     * NEXA v096 PR-2: the order of the decisions is fixed first (closed, kept, pending, no
     * customer — nothing written), then the adoptions run a few at a time per panel
     * (`adoption-pool.ts`), then every result is recorded in the SAME order as before, so the
     * tallies and `eligibleResults` are what the one-at-a-time loop produced.
     */
    type EligibleStep =
      | { readonly kind: 'SET'; readonly invoiceId: string; readonly result: EligibleResult }
      | { readonly kind: 'SKIP_CLOSED' }
      | {
          readonly kind: 'ADOPT';
          readonly invoice: (typeof decided.services)[number]['invoice'];
          readonly decision: Extract<
            (typeof decided.services)[number]['decision'],
            { category: 'ADOPTION_ELIGIBLE' }
          >;
          readonly who: { readonly telegramUserId: string; readonly customerId: string };
          readonly note: ReturnType<typeof mirzaCustomerNote>;
          job: number;
        };
    const steps: EligibleStep[] = [];
    const jobs: Extract<EligibleStep, { kind: 'ADOPT' }>[] = [];
    const archiveNotes = await this.archiveNotes(
      scope,
      snapshot.fingerprint,
      invoiceArchiveFingerprint,
      eligibleKeys,
    );
    for (const { invoice, decision } of decided.services) {
      if (decision.category !== 'ADOPTION_ELIGIBLE') continue;
      const before = prior.get(invoice.idInvoice);
      if (before !== undefined && isReviewClosedToRerun(before)) {
        steps.push({ kind: 'SKIP_CLOSED' });
        continue;
      }
      if (keptAsHistory.has(invoice.idInvoice)) {
        steps.push({
          kind: 'SET',
          invoiceId: invoice.idInvoice,
          result: { kind: 'KEPT_AS_HISTORY' },
        });
        continue;
      }
      if (this.deps.adoption === null) {
        steps.push({ kind: 'SET', invoiceId: invoice.idInvoice, result: { kind: 'PENDING' } });
        continue;
      }
      const who = invoice.idUser === null ? undefined : imported.get(invoice.idUser);
      if (who === undefined) continue;
      const note = importedCustomerNote(archiveNotes.get(invoice.idInvoice), invoice, who);
      const step = { kind: 'ADOPT' as const, invoice, decision, who, note, job: jobs.length };
      jobs.push(step);
      steps.push(step);
    }
    // Batches of one panel's jobs in input order (`ADOPTION_BATCH` each, one transaction per
    // batch when the port can), run a few at a time per panel.
    const batches: (typeof jobs)[] = [];
    const open = new Map<string, typeof jobs>();
    for (const job of jobs) {
      let batch = open.get(job.decision.panelId);
      if (batch === undefined) {
        batch = [];
        open.set(job.decision.panelId, batch);
        batches.push(batch);
      }
      batch.push(job);
      if (batch.length >= (this.deps.adoptionBatch ?? ADOPTION_BATCH)) {
        open.delete(job.decision.panelId);
      }
    }
    const adopted = new Array<LegacyAdoptionOutcome>(jobs.length);
    const port = this.deps.adoption;
    // One panel's batches take the panel in input order: batch k waits, just before its panel
    // row lock, until batch k-1 of the same panel settled (`AdoptManyOptions.beforePanelLock`).
    // So what each adoption records (the capacity after it) is what the one-at-a-time loop
    // recorded, however many batches overlap.
    const settled = batches.map(() => {
      let done: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => {
        done = resolve;
      });
      return { promise, done };
    });
    const previousOfPanel = new Map<string, number>();
    const turnAfter = batches.map((batch, index) => {
      const panel = (batch[0] as (typeof jobs)[number]).decision.panelId;
      const previous = previousOfPanel.get(panel);
      previousOfPanel.set(panel, index);
      return previous;
    });
    const batchIndex = new Map(batches.map((batch, index) => [batch, index]));
    await runPerPanel(
      batches,
      (batch) => (batch[0] as (typeof jobs)[number]).decision.panelId,
      jobs.length === 0 || port === null
        ? SEQUENTIAL_ADOPTION
        : await this.adoptionConcurrencyOf(scope),
      async (batch) => {
        if (port === null) throw new Error('unreachable: the adoption step is not wired');
        const index = batchIndex.get(batch) as number;
        const previous = turnAfter[index];
        const turn = (): Promise<void> =>
          previous === undefined
            ? Promise.resolve()
            : (settled[previous] as (typeof settled)[number]).promise;
        try {
          const candidates = batch.map((job) =>
            this.candidateOf(
              runId,
              job.invoice,
              job.decision,
              job.who,
              shapes,
              prepared.inventories,
              soldAt.get(job.invoice.idInvoice) ?? null,
              job.note.note,
              executing.get(job.invoice.idInvoice),
            ),
          );
          let outcomes: LegacyAdoptionOutcome[];
          if (port.adoptMany === undefined) {
            await turn();
            outcomes = [];
            for (const candidate of candidates) {
              outcomes.push(await this.adoptCandidate(scope, actor, candidate));
            }
          } else {
            outcomes = await port.adoptMany(scope, actor, candidates, { beforePanelLock: turn });
          }
          if (outcomes.length !== batch.length) {
            throw new Error('the adoption step answered a batch with the wrong number of outcomes');
          }
          batch.forEach((job, i) => {
            adopted[job.job] = outcomes[i] as LegacyAdoptionOutcome;
          });
        } finally {
          (settled[index] as (typeof settled)[number]).done();
        }
      },
    );
    for (const step of steps) {
      if (step.kind === 'SKIP_CLOSED') {
        tallies.services.adoption.REVIEW_CLOSED += 1;
        continue;
      }
      if (step.kind === 'SET') {
        tallies.services.adoption[step.result.kind === 'PENDING' ? 'PENDING' : 'KEPT_AS_HISTORY'] +=
          1;
        eligibleResults.set(step.invoiceId, step.result);
        continue;
      }
      const outcome = adopted[step.job] as LegacyAdoptionOutcome;
      eligibleResults.set(step.invoice.idInvoice, { kind: 'ADOPTION', outcome });
      adoptions += 1;
      // P6 wrote the invoice's map row for every one of these; P7 records nothing here.
      tallies.services.adoption[outcome.kind] += 1;
      if (step.note.overLimit && matchesAdoption(outcome)) {
        tallies.services.adoption.notesOverLimit =
          (tallies.services.adoption.notesOverLimit ?? 0) + 1;
      }
      if (outcome.kind === 'ADOPTED' && (outcome.reviewFlag ?? null) !== null) {
        tallies.services.adoption.flaggedForReview += 1;
      }
      if (outcome.kind === 'ALREADY_ADOPTED' && outcome.sourceChanged) {
        tallies.services.adoption.alreadyAdoptedSourceChanged += 1;
      }
      if (outcome.kind === 'MANUAL_REVIEW') {
        tallies.services.adoption.reviewReasons[outcome.reason] =
          (tallies.services.adoption.reviewReasons[outcome.reason] ?? 0) + 1;
      }
    }

    this.deps.logger?.info(
      {
        section: 'apply.services.adopt',
        rows: adoptions,
        ms: Math.round(performance.now() - adoptStarted),
      },
      SECTION_TIMING_MESSAGE,
    );

    // Step 3: every live invoice's ONE outcome. "Adopted" is what the MAP says after the
    // adoption, read now — never the adoption's word alone: the map row is written in the same
    // transaction as the service, so it is the record a candidate may point at.
    const outcomes = await this.outcomesOf(scope, decided.services, prior, eligibleResults);
    for (const o of outcomes.values()) tallies.services.outcomes[o.outcome] += 1;

    // Step 4: settle each claimed approval — ADOPTED with its service, or back to OPEN with
    // the outcome that refused it. Never left claimed by a run that finished.
    await this.settleClaims(scope, actor, runId, executing, outcomes, tallies.services.approvals);

    // Step 5: record every outcome on the invoice's candidate row, in batches.
    await timedSection(this.deps.logger, 'apply.services.candidates', () =>
      this.recordCandidates(
        scope,
        actor,
        runId,
        prepared,
        snapshot,
        mapping,
        decided.services,
        outcomes,
        importedUsers,
        keptAsHistory,
        operatorPanels,
        shapes,
        tallies,
      ),
    );
  }

  /**
   * Mirza PR5, step 3 — each decided invoice's ONE outcome (`candidateOutcome`). "Adopted" is
   * what the MAP says after the adoption, read now — never the adoption's word alone: the map
   * row is written in the same transaction as the service, so it is the record a candidate may
   * point at. ONE implementation for an APPLY run and the "adopt approved" lane.
   */
  private async outcomesOf(
    scope: TenantContext,
    services: readonly {
      readonly invoice: { readonly idInvoice: string };
      readonly decision: LegacyPlan['services'][number]['decision'];
    }[],
    prior: ReadonlyMap<string, LegacyImportMapRecord>,
    eligibleResults: ReadonlyMap<string, EligibleResult>,
  ): Promise<Map<string, ReturnType<typeof candidateOutcome>>> {
    const claimedAdopted = [...eligibleResults]
      .filter(([, r]) => r.kind === 'ADOPTION' && isAdoptedOutcomeKind(r.outcome.kind))
      .map(([key]) => key);
    const confirmed = new Map<string, string>();
    for (let i = 0; i < claimedAdopted.length; i += SERVICE_WRITE_BATCH) {
      const rows = await this.deps.runs.findByLegacyKeys(
        scope,
        'invoice',
        claimedAdopted.slice(i, i + SERVICE_WRITE_BATCH),
      );
      for (const row of rows) {
        if (row.status === 'IMPORTED' && row.entityType === 'SERVICE' && row.entityId !== null) {
          confirmed.set(row.legacyId, row.entityId);
        }
      }
    }
    return new Map(
      services.map(({ invoice, decision }) => {
        const key = invoice.idInvoice;
        const o = candidateOutcome(decision, prior.get(key), eligibleResults.get(key) ?? null);
        if (!isAdoptedOutcome(o.outcome)) return [key, o] as const;
        const before = prior.get(key);
        const mapped =
          confirmed.get(key) ??
          (before?.status === 'IMPORTED' && before.entityType === 'SERVICE'
            ? before.entityId
            : null);
        // The adoption said "adopted" and the map does not: never recorded as a service.
        if (mapped === null) {
          return [
            key,
            { outcome: 'ADOPTION_ELIGIBLE', blocker: 'ADOPTION_UNCONFIRMED', serviceId: null },
          ] as const;
        }
        return [key, { ...o, serviceId: mapped }] as const;
      }),
    );
  }

  /**
   * Mirza PR5, step 1 of executing the operators' ADOPT approvals — ONE implementation for an
   * APPLY run and the "adopt approved" lane (`service-review.md` §4b). A stored approval is
   * resumed without the source that made it, so its gate (synthetic against the target first)
   * was decided in `prepareReview`; here it is left, refused, or CLAIMED (ADOPT_APPROVED →
   * ADOPTING, a conditional UPDATE at its version — a person's reopen in between wins). A claim
   * a crashed run left ADOPTING is executed again: the adoption is idempotent per invoice.
   */
  private async claimApprovals(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    review: PreparedReview,
    tallies: ApprovalTallies,
  ): Promise<{
    readonly executing: ReadonlyMap<string, LegacyServiceCandidateRecord>;
    readonly operatorPanels: ReadonlyMap<string, string>;
  }> {
    const executing = new Map<string, LegacyServiceCandidateRecord>();
    const operatorPanels = new Map<string, string>();
    for (const approval of review.approvals) {
      const gate = review.gates.get(approval.id);
      if (gate === undefined) continue;
      if (gate.kind === 'LEAVE') {
        tallies.left[gate.why] = (tallies.left[gate.why] ?? 0) + 1;
        // Not executed — and a claim an earlier run left is released, never stuck.
        if (
          approval.reviewState === 'ADOPTING' &&
          (await this.releaseClaim(scope, actor, runId, approval, gate.why))
        ) {
          tallies.released += 1;
        }
        await this.mutate(scope, actor, 'legacy_import.service_approval', runId, (tx) =>
          this.auditApproval(
            scope,
            actor,
            LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS.approvalSyntheticRefused,
            approval,
            { runId, why: gate.why },
            tx,
          ),
        );
        continue;
      }
      if (gate.kind === 'REFUSE') {
        if (await this.settleApproval(scope, actor, runId, approval, { refusal: gate.refusal })) {
          tallies.refused[gate.refusal] = (tallies.refused[gate.refusal] ?? 0) + 1;
        } else {
          tallies.withdrawnDuringRun += 1;
        }
        continue;
      }
      const claimed =
        approval.reviewState === 'ADOPTING'
          ? approval
          : await this.mutate(scope, actor, 'legacy_import.service_approval', runId, (tx) =>
              this.deps.serviceCandidates.transition(
                scope,
                approval.id,
                { from: ['ADOPT_APPROVED'], version: approval.version },
                { reviewState: 'ADOPTING', updatedAt: this.deps.clock.now() },
                tx,
              ),
            );
      if (claimed === null) {
        tallies.claimLost += 1;
        continue;
      }
      executing.set(claimed.invoiceKey, claimed);
      if (gate.panelId !== null) operatorPanels.set(claimed.invoiceKey, gate.panelId);
    }
    return { executing, operatorPanels };
  }

  /**
   * Mirza PR5, the last step of executing approvals — ONE implementation for an APPLY run and
   * the "adopt approved" lane: each claimed approval is settled ADOPTED with its service, or
   * back to OPEN with the outcome that refused it. No claimed approval outlives the run that
   * claimed it. ADOPTION_ELIGIBLE here can only mean P6 said "adopted" and the map does not
   * confirm it (a claimed approval is never kept as history): a broken invariant, attention.
   */
  private async settleClaims(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    executing: ReadonlyMap<string, LegacyServiceCandidateRecord>,
    outcomes: ReadonlyMap<string, ReturnType<typeof candidateOutcome>>,
    tallies: ApprovalTallies,
  ): Promise<void> {
    for (const [key, claimed] of executing) {
      const o = outcomes.get(key);
      if (o !== undefined && isAdoptedOutcome(o.outcome) && o.serviceId !== null) {
        if (
          await this.settleApproval(scope, actor, runId, claimed, {
            adopted: { outcome: o.outcome, serviceId: o.serviceId },
          })
        ) {
          tallies.executed += 1;
        } else {
          tallies.withdrawnDuringRun += 1;
        }
        continue;
      }
      const refusal: LegacyServiceApprovalRefusal =
        o === undefined
          ? 'NOT_LIVE'
          : o.outcome === 'ADOPTION_ELIGIBLE' || isAdoptedOutcome(o.outcome)
            ? 'ADOPTION_UNCONFIRMED'
            : (o.outcome as LegacyServiceApprovalRefusal);
      if (refusal === 'ADOPTION_UNCONFIRMED') tallies.unconfirmed += 1;
      if (await this.settleApproval(scope, actor, runId, claimed, { refusal })) {
        tallies.refused[refusal] = (tallies.refused[refusal] ?? 0) + 1;
      } else {
        tallies.withdrawnDuringRun += 1;
      }
    }
  }

  /**
   * One ELIGIBLE invoice handed to P6 — the one adopter, for an APPLY run and the lane alike.
   * The runtime facts of the account come from the same read the match came from; absent (it
   * cannot be, for an ELIGIBLE match) they are null, which P6 answers FAILED.
   * (The approval lane's one-at-a-time path; an APPLY run batches `candidateOf`, NEXA v096 PR-2.)
   */
  private async adoptEligible(
    scope: TenantContext,
    actor: ActorContext,
    ...args: Parameters<LegacyImporterService['candidateOf']>
  ): Promise<LegacyAdoptionOutcome> {
    return this.adoptCandidate(scope, actor, this.candidateOf(...args));
  }

  /** The one call of P6's single adoption (the review boundary test pins it). */
  private async adoptCandidate(
    scope: TenantContext,
    actor: ActorContext,
    candidate: LegacyAdoptionCandidate,
  ): Promise<LegacyAdoptionOutcome> {
    if (this.deps.adoption === null) throw new Error('unreachable: the adoption step is not wired');
    return this.deps.adoption.adopt(scope, actor, candidate);
  }

  /** The P6 candidate of one ELIGIBLE invoice (`adoptEligible`, and the apply's batches). */
  private candidateOf(
    runId: string,
    invoice: LegacySnapshot['liveInvoices'][number],
    decision: Extract<
      LegacyPlan['services'][number]['decision'],
      { category: 'ADOPTION_ELIGIBLE' }
    >,
    who: { readonly telegramUserId: string; readonly customerId: string },
    shapes: ReadonlyMap<string, { id: string; resolved: boolean }>,
    inventories: ReadonlyMap<string, LegacyInventoryRead>,
    /** The invoice's original purchase time (the archive's `time_sell`), or null when unread. */
    legacyPurchasedAt: Date | null,
    customerNote: string | null,
    approval?: LegacyServiceCandidateRecord,
  ): LegacyAdoptionCandidate {
    // Navigation only (owner rule 2026-10-18): a mapped product, its shape's hidden product
    // when that product is gone, or the shape's hidden product — never a condition.
    const product =
      decision.product.kind === 'NAMED_PRODUCT'
        ? {
            kind: 'NAMED_PRODUCT' as const,
            codeProduct: decision.product.codeProduct,
            productId: decision.product.productId,
            fallbackShapeId: shapes.get(decision.product.shapeKey)?.id ?? '',
          }
        : { ...decision.product, shapeId: shapes.get(decision.product.shapeKey)?.id ?? '' };
    const read = inventories.get(decision.panelId);
    const facts =
      read !== undefined && read.ok && read.complete
        ? read.runtime.get(decision.providerUsername)
        : undefined;
    return {
      runId,
      legacyInvoiceId: invoice.idInvoice,
      checksum: invoice.checksum,
      telegramUserId: who.telegramUserId,
      customerId: who.customerId,
      panelId: decision.panelId,
      providerUsername: decision.providerUsername,
      product,
      legacyPurchasedAt,
      customerNote,
      ...(approval?.approvedOutcome === 'PROVIDER_MISSING' ? { supersedeEnded: true } : {}),
      ...(approval?.approvedOutcome === 'PROVIDER_MISSING' ||
      approval?.approvedOutcome === 'AMBIGUOUS_OWNERSHIP'
        ? {
            approval: {
              candidateId: approval.id,
              version: approval.version,
              outcome: approval.approvedOutcome,
            },
          }
        : {}),
      runtime:
        facts === undefined || read === undefined || !read.ok || !read.complete
          ? null
          : {
              state: facts.state,
              usage: facts.usage,
              observedAt: read.observedAt,
              subscriptionUrl: facts.subscriptionUrl,
            },
    };
  }

  private async archiveNotes(
    scope: TenantContext,
    sourceFingerprint: string,
    readSetFingerprint: string | null,
    keys: readonly string[],
  ) {
    if (readSetFingerprint === null) return new Map<string, { owner: string; note: string }>();
    return this.deps.serviceCandidates.archiveCustomerNotes(
      scope,
      sourceFingerprint,
      readSetFingerprint,
      keys,
    );
  }

  /** Mirza PR5 — the candidate rows: insert, or re-decide under the row lock. */
  private async recordCandidates(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    prepared: Prepared,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    services: LegacyPlan['services'],
    outcomes: ReadonlyMap<string, ReturnType<typeof candidateOutcome>>,
    importedUsers: ReadonlyMap<string, string>,
    keptAsHistory: ReadonlySet<string>,
    operatorPanels: ReadonlyMap<string, string>,
    shapes: ReadonlyMap<string, { id: string; resolved: boolean }>,
    tallies: ApplyTallies,
  ): Promise<void> {
    const ctx = {
      mapping,
      inventories: prepared.inventories,
      userIds: new Set(snapshot.users.map((u) => u.id)),
      importedUsers,
      productCodes: snapshot.productCodes,
      tariffOf: (key: string) =>
        shapes.get(key)?.resolved === true ? ('RESOLVED' as const) : ('UNRESOLVED' as const),
      claimsByName: claimsByName(serviceCandidateInvoices(snapshot), keptAsHistory),
    };
    const recordable = services.filter(({ invoice }) => {
      if (recordableKey(invoice.idInvoice)) return true;
      tallies.services.candidates.unrecordable += 1;
      return false;
    });
    // Transactions of SERVICE_WRITE_BATCH rows; inside, the audit row is still one per
    // CANDIDATE_AUDIT_SLICE rows (the slices the per-batch audit always counted), so the audit
    // trail is the same rows. New candidates go in multi-row inserts; an existing one is
    // re-decided under its row lock, one by one, as before.
    for (let i = 0; i < recordable.length; i += SERVICE_WRITE_BATCH) {
      const group = recordable.slice(i, i + SERVICE_WRITE_BATCH);
      await this.mutate(scope, actor, 'legacy_import.service_candidates', runId, async (tx) => {
        const now = this.deps.clock.now();
        const groupKeys = group.map((s) => s.invoice.idInvoice);
        const existing = new Map(
          (
            await this.deps.serviceCandidates.findByInvoiceKeys(scope, groupKeys, tx, {
              forUpdate: true,
            })
          ).map((c) => [c.invoiceKey, c]),
        );
        const archive = await this.deps.serviceCandidates.latestArchiveIds(scope, groupKeys, tx);
        const inserts: Parameters<LegacyServiceCandidateStore['insertMany']>[1][number][] = [];
        const audits: Record<string, number>[] = [];
        for (let j = 0; j < group.length; j += CANDIDATE_AUDIT_SLICE) {
          const batch = group.slice(j, j + CANDIDATE_AUDIT_SLICE);
          const counts: Record<string, number> = {};
          for (const { invoice, decision } of batch) {
            const o = outcomes.get(invoice.idInvoice);
            if (o === undefined) continue;
            const evidence = candidateEvidence(invoice, ctx);
            const panelOfDecision =
              decision.category === 'ADOPTION_ELIGIBLE'
                ? decision.panelId
                : (operatorPanels.get(invoice.idInvoice) ?? evidence.mappedPanelId);
            const facts = {
              runId,
              sourceFingerprint: snapshot.fingerprint,
              invoiceChecksum: invoice.checksum,
              outcome: o.outcome,
              blocker: o.blocker,
              evidence,
              evidenceHash: evidenceHash(evidence),
              panelCode: recordableCode(invoice.codePanel),
              productCode: recordableCode(invoice.codeProduct),
              archiveId: archive.get(invoice.idInvoice) ?? null,
              serviceId: o.serviceId,
              observedAt: observedAtFor(panelOfDecision, prepared.inventories),
            };
            const before = existing.get(invoice.idInvoice);
            if (before === undefined) {
              inserts.push({
                ...facts,
                id: this.deps.ids.uuid(),
                invoiceKey: invoice.idInvoice,
                synthetic: snapshot.synthetic,
                reviewState: initialReviewState(o.outcome),
                now,
              });
              tallies.services.candidates.INSERTED += 1;
              counts[o.outcome] = (counts[o.outcome] ?? 0) + 1;
              continue;
            }
            // A real snapshot never writes over test data, nor test data over a real decision.
            if (before.synthetic !== snapshot.synthetic) {
              tallies.services.candidates.sourceClassMismatch += 1;
              continue;
            }
            const reviewState = reviewStateAfterRun(before, o.outcome);
            const bump = isMaterialChange(before, { ...facts, reviewState });
            if (!bump && before.runId === runId) {
              tallies.services.candidates.UNCHANGED += 1;
              continue;
            }
            const written = await this.deps.serviceCandidates.updateOutcome(
              scope,
              before.id,
              before.version,
              { ...facts, reviewState, bump, updatedAt: now },
              tx,
            );
            if (written === null) {
              throw new Error('a legacy service candidate moved under its row lock');
            }
            tallies.services.candidates.UPDATED += 1;
            counts[o.outcome] = (counts[o.outcome] ?? 0) + 1;
          }
          audits.push(counts);
        }
        await this.deps.serviceCandidates.insertMany(scope, inserts, tx);
        // One audit row per slice: counts by outcome, never a key or a name.
        await recordAuditMany(
          this.deps.audit,
          scope,
          actor,
          audits.map((counts) => ({
            action: LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS.recorded,
            entityType: 'LegacyImportRun',
            entityId: runId,
            before: null,
            after: { written: counts },
            result: 'SUCCESS' as const,
          })),
          tx,
        );
      });
    }
  }

  /**
   * Mirza PR5 — an approval leaves ADOPT_APPROVED/ADOPTING: to ADOPTED with its service, or
   * back to OPEN with the code that refused it. A conditional UPDATE at its version; audited
   * with codes and ids only.
   */
  private async settleApproval(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    approval: LegacyServiceCandidateRecord,
    result:
      | { readonly refusal: LegacyServiceApprovalRefusal }
      | {
          readonly adopted: {
            readonly outcome: LegacyServiceOutcome;
            readonly serviceId: string;
          };
        },
  ): Promise<boolean> {
    return this.mutate(scope, actor, 'legacy_import.service_approval', runId, async (tx) => {
      const now = this.deps.clock.now();
      const cleared = { approvedPanelId: null, approvedChecksum: null, approvedOutcome: null };
      const settled = await this.deps.serviceCandidates.transition(
        scope,
        approval.id,
        { from: ['ADOPT_APPROVED', 'ADOPTING'], version: approval.version },
        'adopted' in result
          ? {
              ...cleared,
              reviewState: 'ADOPTED',
              outcome: result.adopted.outcome,
              blocker: null,
              serviceId: result.adopted.serviceId,
              lastApprovalRefusal: null,
              updatedAt: now,
            }
          : {
              ...cleared,
              reviewState: 'OPEN',
              lastApprovalRefusal: result.refusal,
              updatedAt: now,
            },
        tx,
      );
      // A person moved it first (a reopen): their decision stands; nothing is recorded here.
      if (settled === null) return false;
      await this.auditApproval(
        scope,
        actor,
        'adopted' in result
          ? LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS.approvalExecuted
          : LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS.approvalRefused,
        approval,
        'adopted' in result
          ? { runId, serviceId: result.adopted.serviceId, outcome: result.adopted.outcome }
          : { runId, refusal: result.refusal },
        tx,
      );
      return true;
    });
  }

  /**
   * A claim (ADOPTING) this run will not execute goes back to ADOPT_APPROVED: the operator's
   * approval still stands, a later run may execute it, and a person may reopen it meanwhile.
   */
  private async releaseClaim(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    approval: LegacyServiceCandidateRecord,
    why: string,
  ): Promise<boolean> {
    return this.mutate(scope, actor, 'legacy_import.service_approval', runId, async (tx) => {
      const released = await this.deps.serviceCandidates.transition(
        scope,
        approval.id,
        { from: ['ADOPTING'], version: approval.version },
        { reviewState: 'ADOPT_APPROVED', updatedAt: this.deps.clock.now() },
        tx,
      );
      if (released === null) return false;
      await this.auditApproval(
        scope,
        actor,
        LEGACY_SERVICE_REVIEW_AUDIT_ACTIONS.approvalReleased,
        approval,
        { runId, why },
        tx,
      );
      return true;
    });
  }

  private async auditApproval(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    approval: LegacyServiceCandidateRecord,
    after: Record<string, unknown>,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action,
        entityType: 'LegacyServiceCandidate',
        entityId: approval.id,
        before: {
          reviewState: approval.reviewState,
          approvedPanelId: approval.approvedPanelId,
          approvedOutcome: approval.approvedOutcome,
          synthetic: approval.synthetic,
          version: approval.version,
        },
        after,
        result: 'SUCCESS',
      },
      tx,
    );
  }

  // --- reconcile -----------------------------------------------------------------------

  async reconcile(input: LegacyImportInput): Promise<LegacyImportReport> {
    const { scope, snapshot, mapping } = input;
    const startedAt = this.deps.clock.now();
    const { run, inputs } = await this.runMadeFrom(
      scope,
      snapshot,
      mapping,
      'reconcile',
      holdDigestOf(input),
      input.inventoryHold?.digest ?? null,
    );
    const inventoryHold = await this.inventoryHoldKeys(scope, input);
    const prepared = await this.prepare(scope, snapshot, mapping, input.productionLikeTarget, {
      ...holdOf(input),
      ...(inventoryHold === undefined ? {} : { inventoryHold }),
      // The run's accepted demotions decide its demoted invoices as the apply did.
      demoted: inputs.demotions,
    });
    const { destination } = this.deps;
    const tallies = prepared.plan.tallies;
    const [wallet, openings, native, trials, shapes, since] = await Promise.all([
      destination.walletTotals(scope, inputs.walletCurrency),
      destination.openingAggregates(scope),
      destination.walletTotals(scope, inputs.walletCurrency, { excludeOpenings: true }),
      destination.trialDecisionCounts(scope),
      destination.shapeStatusCounts(scope),
      destination.movementSince(scope, run.startedAt),
    ]);
    // Movement is measured against the SAME boundary as the pre-import total: both are the
    // non-opening total (`excludeOpenings`), so an entry is either in the pre-import figure
    // or in the movement, never in neither, whenever it committed (before the run row, or
    // concurrently with that measurement). There is no timestamp boundary to fall between.
    //
    // aud6 F2/F3: the movement is LISTED, never folded into the expected side. The import
    // runs under a write freeze; a renewal, a receipt, a TonPays approval or an operator's
    // credit that moved money in the window is the owner's question (the runbook's money
    // paths), so reconcile is a DISCREPANCY until the movement is zero.
    const movement = native.totalMinor - inputs.preImportWalletTotalMinor;
    const importable = prepared.plan.users.filter((u) => u.decision.kind === 'IMPORT');
    const present = await destination.customersByTelegramIds(
      scope,
      importable.map((u) => (u.decision.kind === 'IMPORT' ? u.decision.telegramUserId : '')),
    );
    // Owner decision 2026-10-17: every legacy balance reaches the ledger as ONE signed opening
    // (a CREDIT, or a DEBIT for a negative one), so the wallet moves by the signed Σ.
    const expectedWallet =
      inputs.preImportWalletTotalMinor +
      tallies.wallet.positive.sumMinor +
      tallies.wallet.negative.sumMinor;
    const categorySum = Object.values(tallies.services.categories).reduce((a, b) => a + b, 0);
    const [debts, usersWallets] = await Promise.all([
      destination.debtAggregates(scope),
      this.usersWalletsSection(scope, snapshot, prepared, inputs.walletCurrency),
    ]);
    // Mirza PR5: the candidate rows this reconcile READ (in `prepare`), against the snapshot.
    const serviceOutcomes = this.serviceOutcomesSection(snapshot, run.id, prepared);
    const counts = this.deps.inventory.requestCounts();
    const checks = [
      check(
        'services.outcomes.closure',
        'every live legacy invoice (service candidate) assigned exactly one deterministic outcome by this run',
        true,
        serviceOutcomes.invariant.holds,
      ),
      check(
        'wallet.equation',
        'pre-import NEXA total + Σ positive legacy Balance = current total (no movement absorbed)',
        expectedWallet,
        wallet.totalMinor,
      ),
      check(
        'wallet.no_movement',
        'the non-opening wallet total is the pre-import one: no money moved in the import window',
        0n,
        movement,
      ),
      check(
        'wallet.no_entries_since_run',
        'no non-opening wallet ledger entry was created since the run started',
        0,
        since.walletEntries,
      ),
      check(
        'payments.none_since_run',
        'no payment was created since the run started',
        0,
        since.payments,
      ),
      check(
        'wallet.credit_openings_sum',
        'Σ CREDIT migration openings = Σ positive legacy Balance of imported users',
        tallies.wallet.positive.sumMinor,
        openings.creditSumMinor,
      ),
      check(
        'wallet.credit_openings_count',
        'one CREDIT opening per positive imported balance',
        tallies.wallet.positive.count,
        openings.positive,
      ),
      check(
        'wallet.debit_openings_sum',
        'Σ DEBIT migration openings = Σ |negative legacy Balance| of imported users',
        -tallies.wallet.negative.sumMinor,
        openings.debitSumMinor,
      ),
      check(
        'wallet.debit_openings_count',
        'one DEBIT opening per negative imported balance',
        tallies.wallet.negative.count,
        openings.negative,
      ),
      check(
        'wallet.no_legacy_debt',
        'no legacy debt side record: a negative balance is the wallet balance itself',
        0,
        debts.count,
      ),
      check(
        'wallet.no_duplicate_opening',
        'no customer holds two openings',
        true,
        openings.perCustomerMax <= 1,
      ),
      check(
        'customers.present',
        'every importable legacy user is a NEXA customer',
        importable.length,
        present.size,
      ),
      check(
        'customers.categories',
        'source users = importable + manual review + invalid identity',
        tallies.customers.source,
        tallies.customers.importable +
          tallies.customers.manualReview.BALANCE_UNREADABLE +
          tallies.customers.manualReview.BALANCE_OUT_OF_RANGE +
          tallies.customers.manualReview.DUPLICATE_SOURCE_ID +
          tallies.customers.manualReview.STATUS_UNKNOWN +
          tallies.customers.invalidIdentity,
      ),
      check(
        'users_wallets.section',
        'the users-and-wallets section holds (U1–U7)',
        true,
        usersWallets.holds,
      ),
      check(
        'trials.decided',
        'every imported customer has a trial decision',
        importable.length,
        Object.values(trials).reduce((a, b) => a + b, 0),
      ),
      check(
        'services.closure',
        'every live invoice is in exactly one category',
        tallies.services.candidates,
        categorySum,
      ),
      check('provider.writes', 'provider requests that were not reads', 0, counts.refusedWrites),
      check(
        'provider.complete',
        // A read that held and left names unresolved is complete for this check: those
        // invoices are quarantined by the inventory hold, never adopted.
        'every production panel inventory read (no read failed)',
        prepared.plan.inventories.length,
        prepared.plan.inventories.filter((p) => !inventoryReadFailed(p)).length,
      ),
    ];
    const ok = checks.every((c) => c.ok);
    return this.report(
      'RECONCILE',
      scope,
      snapshot,
      startedAt,
      {
        run: runSection(run),
        source: this.sourceSection(snapshot),
        panelMapping: this.mappingSection(mapping),
        provider: this.providerSection(prepared),
        wallet: {
          currency: inputs.walletCurrency,
          preImportTotalMinor: inputs.preImportWalletTotalMinor,
          legacySumMinor: tallies.wallet.legacySumMinor,
          nonOpeningMovementSinceRunMinor: movement,
          expectedTotalMinor: expectedWallet,
          actualTotalMinor: wallet.totalMinor,
          /**
           * aud6 F2/F3: what moved since the run started (`run.startedAt`), listed for the
           * owner's decision and never folded into an equation. Counts and a net only.
           */
          movementSinceRun: {
            since: run.startedAt.toISOString(),
            nonOpeningWalletEntries: since.walletEntries,
            nonOpeningWalletNetMinor: since.walletNetMinor,
            payments: since.payments,
          },
          openings,
          negativeLegacyBalances: tallies.wallet.negative,
          legacyDebts: debts,
          note:
            'An opening balance is not revenue: it is filed as OPENING_BALANCE and read by no sales figure. ' +
            'A negative legacy balance is a DEBIT opening: the wallet is negative and blocks purchase until topped up.',
        },
        usersWallets,
        trials,
        products: shapes,
        services: {
          candidates: tallies.services.candidates,
          categories: tallies.services.categories,
        },
        serviceOutcomes,
        checks,
      },
      ok ? 'RECONCILED' : 'DISCREPANCY',
    );
  }

  // --- report --------------------------------------------------------------------------

  /**
   * Item 16's report for the tenant's latest APPLY run (`final-report.ts`): the run, its
   * inputs, what NEXA holds now and a fresh plan over the same snapshot. Read only.
   */
  async finalReport(
    input: LegacyImportInput & {
      readonly evidenceClass: EvidenceClass;
      /**
       * Mirza PR6: a fresh inventory, read by a session bound to this snapshot's source
       * (`takeLegacyInventory` with the snapshot's fingerprint). Without one the v2 report's
       * inventory section says `read: false` and does not hold — never assumed.
       */
      readonly inventory?: LegacyInventory | null;
      /**
       * Which document's verdict the report carries: 2 (default) the AND of every v2 section
       * and invariant; 1 the closed v1 document with PR4's and PR5's sections, exactly as before
       * PR6 — a consumer of version 1 keeps version 1's verdict, and no v2 document is built.
       */
      readonly reportSchema?: 1 | 2;
    },
  ): Promise<LegacyImportReport> {
    const { scope, snapshot, mapping } = input;
    // The label a caller asks for is checked against the source's own marker HERE too, so
    // no caller of the service — the CLI or another — can call a synthetic run staging.
    const label = decideEvidenceClass({
      claim: input.evidenceClass,
      syntheticSource: snapshot.synthetic,
      productionLikeTarget: input.evidenceClass === 'production',
    });
    if (!label.ok) throw errors.conflict(LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT, label.message);
    const startedAt = this.deps.clock.now();
    const { run, inputs } = await this.runMadeFrom(
      scope,
      snapshot,
      mapping,
      'report',
      holdDigestOf(input),
      input.inventoryHold?.digest ?? null,
    );
    const { destination } = this.deps;
    const inventoryHold = await this.inventoryHoldKeys(scope, input);
    const prepared = await this.prepare(scope, snapshot, mapping, input.productionLikeTarget, {
      ...holdOf(input),
      ...(inventoryHold === undefined ? {} : { inventoryHold }),
      // The run's accepted demotions decide its demoted invoices as the apply did.
      demoted: inputs.demotions,
    });
    const currency = inputs.walletCurrency;
    const [openings, trials, shapes, map, native, actual, resumes, tenantSlug] = await Promise.all([
      destination.openingAggregates(scope),
      destination.trialDecisionCounts(scope),
      destination.shapeFacts(scope, run.startedAt),
      this.deps.runs.summarize(scope),
      destination.walletTotals(scope, currency, { excludeOpenings: true }),
      destination.walletTotals(scope, currency),
      destination.auditCount(scope, 'legacy_import.run.resume', run.id),
      destination.tenantSlug(scope),
    ]);
    const eligible = { IMPORTED: 0, SKIPPED: 0, MANUAL_REVIEW: 0, FAILED: 0, undecided: 0 };
    const eligibleKeys = prepared.plan.services
      .filter((s) => s.decision.category === 'ADOPTION_ELIGIBLE')
      .map((s) => s.invoice.idInvoice);
    for (let i = 0; i < eligibleKeys.length; i += CUSTOMER_BATCH) {
      const keys = eligibleKeys.slice(i, i + CUSTOMER_BATCH);
      const rows = await this.deps.runs.findByLegacyKeys(scope, 'invoice', keys);
      for (const row of rows) eligible[row.status] += 1;
      eligible.undecided += keys.length - rows.length;
    }
    const counts = this.deps.inventory.requestCounts();
    const final = buildFinalReport({
      eligible,
      generatedAt: this.deps.clock.now(),
      evidenceClass: input.evidenceClass,
      tenantSlug,
      run,
      inputs,
      resumes,
      snapshot,
      plan: prepared.plan.tallies,
      map,
      openings,
      walletCurrency: currency,
      nativeTotalMinor: native.totalMinor,
      actualTotalMinor: actual.totalMinor,
      trials,
      shapes,
      provider: {
        reads: counts.reads,
        refusedWrites: counts.refusedWrites,
        inventoriesComplete: prepared.plan.inventories.every((p) => !inventoryReadFailed(p)),
        // No panel had anything to be asked (every read NOTHING_NEEDED): zero reads is right.
        readsNeeded: !prepared.plan.inventories.every(
          (p) => p.resolution?.reason === 'NOTHING_NEEDED',
        ),
      },
    });
    // Mirza PR4: beside the closed v1 final report, never inside it (its schema is closed);
    // PR6 folds this section into schema version 2. Its checks (U1–U8) are part of the
    // verdict (Codex on #233): a failed U-check — a synthetic debt beside a real snapshot,
    // a DEBIT opening, a per-user mismatch — is a discrepancy, never COMPLETED.
    const usersWallets = await this.usersWalletsSection(scope, snapshot, prepared, currency);
    // Mirza PR5: beside the closed v1 report too; PR6 folds it into schema version 2. Its
    // closure is part of the verdict, as the users-and-wallets checks are.
    const serviceOutcomes = this.serviceOutcomesSection(snapshot, run.id, prepared);
    // Mirza PR6: version 2 carries the closed v1 document unchanged as `core` and folds in
    // every section; its verdict is the AND of all of them and of the seven invariants.
    if (input.reportSchema === 1) {
      const v1Holds = reportHolds(final, usersWallets, serviceOutcomes);
      return {
        ...this.report('REPORT', scope, snapshot, startedAt, final, run.status),
        verdict: `${run.status}${v1Holds ? '' : '_WITH_DISCREPANCY'}`,
        final,
        usersWallets,
        serviceOutcomes,
        ...storedDemotionsSection(inputs.demotions),
      };
    }
    const finalV2 = buildFinalReportV2({
      core: final,
      usersWallets,
      serviceOutcomes,
      snapshot,
      inventory: input.inventory ?? null,
      facts: await this.deps.cutover.reportFacts(scope, snapshot.fingerprint, run.id),
      productMap: mapping.products,
      openingsPerCustomerMax: openings.perCustomerMax,
    });
    const holds = reportHolds(final, usersWallets, serviceOutcomes) && finalV2.verdict.holds;
    return {
      ...this.report('REPORT', scope, snapshot, startedAt, final, run.status),
      verdict: `${run.status}${holds ? '' : '_WITH_DISCREPANCY'}`,
      final,
      finalV2,
      usersWallets,
      serviceOutcomes,
      // NEXA v096 PR-1: beside the closed documents, never inside them (they carry no name).
      ...storedDemotionsSection(inputs.demotions),
    };
  }

  // --- helpers -------------------------------------------------------------------------

  /** Mirza PR5 — the `serviceOutcomes` section: the rows `prepare` read, nothing assumed. */
  private serviceOutcomesSection(
    snapshot: LegacySnapshot,
    runId: string,
    prepared: Prepared,
  ): ServiceOutcomesSection {
    return buildServiceOutcomesSection({ snapshot, runId, rows: prepared.review.candidates });
  }

  /**
   * Mirza PR4 — the users-and-wallets section (`users-wallets-reconciliation.ts`): the
   * plan's users against their map rows and what NEXA recorded. Read only.
   */
  private async usersWalletsSection(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    prepared: Prepared,
    currency: string,
  ): Promise<UsersWalletsSection> {
    const ids = [...new Set(prepared.plan.users.map((u) => u.row.id))].filter((id) =>
      /^[1-9][0-9]{0,19}$/u.test(id),
    );
    const mapRows = new Map<string, LegacyImportMapRecord>();
    for (let i = 0; i < ids.length; i += CUSTOMER_BATCH) {
      const rows = await this.deps.runs.findByLegacyKeys(
        scope,
        'user',
        ids.slice(i, i + CUSTOMER_BATCH),
      );
      for (const row of rows) mapRows.set(row.legacyId, row);
    }
    const [openingTotals, debtTotals] = await Promise.all([
      this.deps.destination.openingAggregates(scope),
      this.deps.destination.debtAggregates(scope),
    ]);
    return buildUsersWalletsSection({
      sourceFingerprint: snapshot.fingerprint,
      synthetic: snapshot.synthetic,
      currency,
      users: prepared.plan.users,
      mapRows,
      openings: prepared.existingOpenings,
      openingTotals,
      legacyDebtRows: debtTotals.count,
    });
  }

  /**
   * The tenant's latest APPLY run, as reconcile and report may read it: made from THIS
   * snapshot (source fingerprint) and THIS mapping (the fingerprint recorded in its inputs).
   * Either differing would compare one input with what another produced. Reconcile also
   * needs the run COMPLETED: a RUNNING run's phases are half done, and an ABORTED one is not
   * the import. The report may describe either, and says which in its verdict.
   */
  private async runMadeFrom(
    scope: TenantContext,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    purpose: 'reconcile' | 'report' | 'adopt-approved',
    holdDigest: string | null,
    inventoryHoldDigestGiven: string | null,
  ): Promise<{ readonly run: LegacyImportRunRecord; readonly inputs: LegacyRunInputs }> {
    const run = await this.latestApplyRun(scope);
    if (purpose !== 'report' && run.status !== 'COMPLETED') {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        run.status === 'RUNNING'
          ? `Run ${run.id} is RUNNING, not COMPLETED: resume it (--mode resume) or abort it (--abort-running) first.`
          : `Run ${run.id} is ${run.status}, not COMPLETED: there is no finished import to reconcile; run an import first.`,
      );
    }
    if (run.sourceFingerprint !== snapshot.fingerprint) {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        `The source changed since run ${run.id} (fingerprint differs); ${purpose} compares one snapshot with what it produced.`,
      );
    }
    const inputs = await this.deps.runInputs.find(scope, run.id);
    if (inputs === null) {
      throw errors.notFound(
        LEGACY_IMPORT_ERROR_CODES.RUN_NOT_FOUND,
        `Run ${run.id} has no recorded inputs.`,
      );
    }
    if (inputs.panelMappingFingerprint !== mapping.fingerprint) {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        `Run ${run.id} was made under a different panel mapping; ${purpose} needs the same mapping file.`,
      );
    }
    if (inputs.ownershipHoldDigest !== holdDigest) throw ownershipHoldMismatch(run.id, purpose);
    if (inputs.inventoryHoldDigest !== inventoryHoldDigestGiven) {
      throw inventoryHoldMismatch(run.id, purpose);
    }
    return { run, inputs };
  }

  /**
   * Mirza PR6 — the cutover gate's decision for this import, read-only, in its own
   * transaction: what `legacy-import cutover-gate` reports. A gated `apply` decides the same
   * thing again inside its start transaction (`requireCutover`).
   */
  async cutoverDecision(
    input: LegacyImportInput & { readonly cutoverGate?: LegacyCutoverGateInput },
  ): Promise<CutoverDecision> {
    const gate = cutoverGateOf({ ...input, productionLikeTarget: true });
    if (gate === null) throw new Error('unreachable: a production-like gate always applies');
    return this.deps.uow.run(input.scope, (tx) => this.decideCutover(input, gate, tx));
  }

  /**
   * aud6 F2 — a gated import's freeze, sampled inside `tx` with the gate's own predicate
   * (`stopSalesHolds`): refused (`STOP_SALES_NOT_ACTIVE`, exit 65) unless an ACTIVE stop_sales
   * MAINTENANCE incident holds, every ACTIVE panel is drained and no gateway is ACTIVE. At
   * START nothing is written; at FINISH the run stays RUNNING (the transaction rolls back).
   */
  private async requireStopSales(
    scope: TenantContext,
    when: 'START' | 'FINISH',
    tx: TransactionScope,
  ): Promise<void> {
    const sample = stopSalesHolds(await this.deps.cutover.stopSalesFacts(scope, tx));
    if (sample.holds) return;
    throw new LegacyCutoverRefused(
      'STOP_SALES_NOT_ACTIVE',
      when === 'START'
        ? `sales are not stopped at the import's start (${sample.detail}). Stop sales (runbook step 1) and run again. Nothing was written.`
        : `sales were reopened during the import (${sample.detail}). The run stays RUNNING, never COMPLETED: stop sales again, check the movement reconcile lists, and resume.`,
    );
  }

  /** The decision, or a `LegacyCutoverRefused` (exit 65, nothing written). */
  private async requireCutover(
    input: LegacyImportInput,
    gate: LegacyCutoverGateInput,
    tx: TransactionScope,
  ): Promise<Extract<CutoverDecision, { ok: true }>> {
    const decision = await this.decideCutover(input, gate, tx);
    if (!decision.ok) throw new LegacyCutoverRefused(decision.code, decision.message);
    return decision;
  }

  /**
   * The one evaluator over what `tx` reads. The expectation's source and panel map must also
   * be the snapshot's and the mapping's: an approval binds what is imported, not what was
   * typed.
   */
  private async decideCutover(
    input: LegacyImportInput,
    gate: LegacyCutoverGateInput,
    tx: TransactionScope,
  ): Promise<CutoverDecision> {
    const { expectation } = gate;
    if (
      expectation.sourceFingerprint !== null &&
      expectation.sourceFingerprint !== input.snapshot.fingerprint
    ) {
      return {
        ok: false,
        code: 'APPROVAL_MISSING',
        message: `the snapshot's source fingerprint is ${input.snapshot.fingerprint}, not the expected ${expectation.sourceFingerprint}. Nothing was written.`,
        detail: ['sourceFingerprint'],
      };
    }
    if (
      expectation.panelMapFingerprint !== null &&
      expectation.panelMapFingerprint !== input.mapping.fingerprint
    ) {
      return {
        ok: false,
        code: 'APPROVAL_MISSING',
        message: `the panel mapping fingerprint is ${input.mapping.fingerprint}, not the expected ${expectation.panelMapFingerprint}. Nothing was written.`,
        detail: ['panelMapFingerprint'],
      };
    }
    return this.deps.cutover.decideImport(
      input.scope,
      {
        expectation,
        snapshotSynthetic: input.snapshot.synthetic,
        productionLikeTarget: input.productionLikeTarget === true,
      },
      tx,
    );
  }

  private async latestApplyRun(scope: TenantContext): Promise<LegacyImportRunRecord> {
    const latest = await this.deps.destination.latestRun(scope, 'APPLY');
    const run = latest === null ? null : await this.deps.runs.findRun(scope, latest.id);
    if (run === null) {
      throw errors.notFound(
        LEGACY_IMPORT_ERROR_CODES.RUN_NOT_FOUND,
        'This tenant has no import run.',
      );
    }
    return run;
  }

  private async mutate<T>(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    runId: string,
    fn: (tx: TransactionScope) => Promise<T>,
    entityType = 'LegacyImportRun',
  ): Promise<T> {
    return runAuthorizedMutation(
      {
        uow: this.deps.uow,
        guard: this.deps.guard,
        audit: this.deps.audit,
        opsLog: this.deps.opsLog,
        sessions: this.deps.sessions,
        clock: this.deps.clock,
      },
      scope,
      actor,
      LEGACY_IMPORT_PERMISSION,
      { action, entityType, entityId: runId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        return fn(tx);
      },
    );
  }

  /**
   * OQ-LWD-07 — binds the `user-status` read set this snapshot decided statuses from to its
   * v1 source fingerprint, inside the run's start transaction. The v1 fingerprint does not
   * cover `User_Status`, so two reads of "the same" approved source can disagree about who is
   * blocked; a run (or a resume) never mixes them. A source that already has a DIFFERENT
   * user-status observation is refused, and nothing is written; otherwise this one is
   * recorded in `legacy_read_set_runs` (insert-or-nothing) and audited.
   */
  private async bindUserStatus(
    scope: TenantContext,
    actor: ActorContext,
    snapshot: LegacySnapshot,
    tx: TransactionScope,
  ): Promise<void> {
    const status = snapshot.userStatus;
    const recorded = await this.deps.readSetRuns.readSetFingerprintsOf(
      scope,
      USER_STATUS_READ_SET_NAME,
      USER_STATUS_READ_SET.version,
      snapshot.fingerprint,
      tx,
    );
    const other = recorded.filter((f) => f !== status.fingerprint);
    if (other.length > 0) {
      throw errors.conflict(
        LEGACY_IMPORT_ERROR_CODES.RUN_CONFLICT,
        `This source (${snapshot.fingerprint}) was imported with ${status.fingerprintVersion} ` +
          `${other.join(', ')}, and reads ${status.fingerprint} now: a legacy User_Status ` +
          'changed under an unchanged v1 fingerprint. Freeze the source and take a new snapshot; nothing was written.',
      );
    }
    const userTable = status.tables['user'];
    const outcome = await this.deps.readSetRuns.recordReadSetRun(
      scope,
      {
        id: this.deps.ids.uuid(),
        readSet: USER_STATUS_READ_SET_NAME,
        readSetVersion: USER_STATUS_READ_SET.version,
        fingerprintVersion: status.fingerprintVersion,
        readSetFingerprint: status.fingerprint,
        sourceFingerprint: snapshot.fingerprint,
        sourceSchemaHash: snapshot.schemaHash,
        sourceEngine: snapshot.descriptor.engine,
        synthetic: snapshot.synthetic,
        tableCount: Object.keys(status.tables).length,
        rowCount: BigInt(userTable?.rows ?? 0),
        codeVersion: this.deps.codeVersion,
        recordedAt: this.deps.clock.now(),
      },
      tx,
    );
    if (!outcome.created) return;
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'legacy_import.read_set.record',
        entityType: 'LegacyReadSetRun',
        entityId: outcome.run.id,
        before: null,
        after: {
          readSet: outcome.run.readSet,
          fingerprintVersion: outcome.run.fingerprintVersion,
          readSetFingerprint: outcome.run.readSetFingerprint,
          sourceFingerprint: outcome.run.sourceFingerprint,
          created: true,
        },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  /** NEXA v096 PR-2: the adoption concurrency; one at a time when no reader is wired. */
  private async adoptionConcurrencyOf(scope: TenantContext): Promise<AdoptionConcurrency> {
    return this.deps.adoptionConcurrency === undefined
      ? SEQUENTIAL_ADOPTION
      : this.deps.adoptionConcurrency(scope);
  }

  /**
   * NEXA v096 PR-1 (Codex review on #392): the demotions the tenant's RUNNING apply of this
   * source accepted at its start, or null (none, or no such run: the start transaction then
   * refuses the resume as it always did).
   */
  private async runningApplyDemotions(
    scope: TenantContext,
    snapshot: LegacySnapshot,
  ): Promise<StoredDemotions | null> {
    const id = await this.deps.destination.runningRun(scope);
    if (id === null) return null;
    const run = await this.deps.runs.findRun(scope, id);
    if (run === null || run.mode !== 'APPLY' || run.sourceFingerprint !== snapshot.fingerprint) {
      return null;
    }
    return (await this.deps.runInputs.find(scope, id))?.demotions ?? null;
  }

  /** The demotion cap setting; the registry default when no reader is wired. */
  private async demotionCapSetting(scope: TenantContext): Promise<DemotionCapSetting> {
    return this.deps.demotionCap === undefined
      ? DEFAULT_DEMOTION_CAP
      : this.deps.demotionCap(scope);
  }

  private async recordInputs(
    scope: TenantContext,
    runId: string,
    snapshot: LegacySnapshot,
    mapping: PanelMapping,
    currency: string,
    ownershipHoldDigest: string | null,
    tx: TransactionScope,
    preImport?: { readonly totalMinor: bigint; readonly customers: number },
    inventoryHold?: { readonly keys: ReadonlySet<string>; readonly digest: string } | null,
    extra: {
      /** A dry run's own plan digest and adoptions (NEXA v096 PR-1). */
      readonly approval?: {
        readonly planTalliesDigest: string;
        readonly adoptions: readonly ApprovedAdoption[];
      };
      /** An apply's accepted demotions. */
      readonly demotions?: StoredDemotions | null;
    } = {},
  ): Promise<LegacyRunInputs> {
    const totals =
      preImport ??
      (await this.deps.destination.walletTotals(scope, currency, { excludeOpenings: true }));
    return this.deps.runInputs.record(
      scope,
      {
        runId,
        sourceEngine: snapshot.descriptor.engine,
        sourceSchemaHash: snapshot.schemaHash,
        panelMappingFingerprint: mapping.fingerprint,
        walletCurrency: currency,
        preImportWalletTotalMinor: totals.totalMinor,
        preImportCustomers: totals.customers,
        recordedAt: this.deps.clock.now(),
        ownershipHoldDigest,
        inventoryHoldDigest: inventoryHold?.digest ?? null,
        inventoryHoldKeys:
          inventoryHold === undefined || inventoryHold === null
            ? null
            : [...inventoryHold.keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        planTalliesDigest: extra.approval?.planTalliesDigest ?? null,
        approvedAdoptions: extra.approval?.adoptions ?? null,
        demotions: extra.demotions ?? null,
      },
      tx,
    );
  }

  private async auditRun(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    run: LegacyImportRunRecord,
    mapping: PanelMapping,
    tx: TransactionScope,
    extra?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action,
        entityType: 'LegacyImportRun',
        entityId: run.id,
        before: null,
        after: {
          mode: run.mode,
          status: run.status,
          sourceFingerprint: run.sourceFingerprint,
          panelMappingFingerprint: mapping.fingerprint,
          // Mirza PR6: the approval (and re-run acknowledgements) a gated import ran under
          // (start), and what the run left for a person (finish) — counts only.
          ...(extra ?? {}),
        },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  private async finish(
    scope: TenantContext,
    actor: ActorContext,
    runId: string,
    mapping: PanelMapping,
    outcome: { readonly status: 'COMPLETED' | 'ABORTED' },
    extra?: Readonly<Record<string, unknown>>,
    beforeFinish?: (tx: TransactionScope) => Promise<void>,
  ): Promise<LegacyImportRunRecord> {
    return this.mutate(scope, actor, 'legacy_import.run.finish', runId, async (tx) => {
      if (beforeFinish !== undefined) await beforeFinish(tx);
      const run = await this.deps.runs.finish(scope, runId, outcome, this.deps.clock.now(), tx);
      await this.auditRun(scope, actor, 'legacy_import.run.finish', run, mapping, tx, extra);
      return run;
    });
  }
}

/**
 * The report's verdict holds only when every v1 equation, every users-and-wallets check
 * (PR4) and the service outcomes' closure (PR5) hold: a section beside the closed v1
 * document is part of the verdict, never decoration.
 */
export function reportHolds(
  final: { readonly reconciliation: readonly { readonly holds: boolean }[] },
  usersWallets: { readonly holds: boolean },
  serviceOutcomes: { readonly invariant: { readonly holds: boolean } },
): boolean {
  return (
    final.reconciliation.every((r) => r.holds) &&
    usersWallets.holds &&
    serviceOutcomes.invariant.holds
  );
}

function isAdoptedOutcomeKind(kind: string): boolean {
  return kind === 'ADOPTED' || kind === 'ALREADY_ADOPTED';
}

function runSection(run: LegacyImportRunRecord) {
  return {
    id: run.id,
    mode: run.mode,
    status: run.status,
    sourceFingerprint: run.sourceFingerprint,
    codeVersion: run.codeVersion,
    rowsSeen: run.rowsSeen,
    rowsImported: run.rowsImported,
    rowsSkipped: run.rowsSkipped,
    rowsManualReview: run.rowsManualReview,
    rowsFailed: run.rowsFailed,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

function check(
  id: string,
  what: string,
  expected: bigint | number | boolean,
  actual: bigint | number | boolean,
) {
  return { id, what, expected, actual, ok: expected === actual };
}

/**
 * Whether the cutover gate applies to this import, and with what: where the target is
 * explicitly production-like, or a gate was asked for. Where it applies without an
 * expectation, every value is missing — refused as incomplete, never skipped.
 */
export function cutoverGateOf(input: {
  readonly productionLikeTarget?: boolean;
  readonly cutoverGate?: LegacyCutoverGateInput;
}): LegacyCutoverGateInput | null {
  if (input.cutoverGate !== undefined) return input.cutoverGate;
  if (input.productionLikeTarget !== true) return null;
  return {
    expectation: {
      sourceFingerprint: null,
      panelMapFingerprint: null,
      inventoryFingerprint: null,
      productsFingerprint: null,
      invoiceArchiveFingerprint: null,
      freezeProofSha256: null,
      finalDumpSha256: null,
    },
  };
}
