import type {
  CommercialOrderPurpose,
  CostBasis,
  CostComponent,
  CostEvidenceKind,
  CostFx,
  CostLineBasis,
  CostLineComponent,
  CostLineSource,
  CostSubject,
  CurrencyCode,
  HistoricalCostHistory,
  HistoricalCostKind,
  OrderCostStatus,
  PaymentGatewayProvider,
  RuleCostComponent,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface CostRuleRecord {
  readonly id: string;
  readonly subject: CostSubject;
  readonly subjectId: string;
  readonly component: RuleCostComponent;
  readonly basis: CostBasis;
  readonly amount: bigint | null;
  readonly currency: CurrencyCode;
  readonly effectiveFrom: Date;
  readonly note: string | null;
  readonly recordedAt: Date;
  readonly recordedByAdminId: string;
}
export interface CostRuleRow extends CostRuleRecord {
  readonly subjectTitle: string | null;
  readonly inForce: boolean;
}

export interface CostLineRecord {
  readonly component: CostLineComponent;
  readonly source: CostLineSource;
  readonly ruleId: string | null;
  readonly basis: CostLineBasis;
  readonly unitAmount: bigint;
  readonly currency: CurrencyCode;
  readonly amount: bigint | null;
  readonly converted: bigint | null;
  readonly fx: CostFx | null;
}
export interface CostSnapshotRecord {
  readonly status: Exclude<OrderCostStatus, 'NOT_CAPTURED'>;
  readonly capturedAt: Date;
  readonly lines: readonly CostLineRecord[];
}

export interface CostObservationRecord {
  readonly id: string;
  readonly orderId: string;
  readonly component: CostComponent;
  readonly amount: bigint | null;
  readonly currency: CurrencyCode;
  readonly converted: bigint | null;
  readonly fx: CostFx | null;
  readonly evidence: CostEvidenceKind;
  readonly reference: string;
  readonly note: string | null;
  readonly observedAt: Date;
  readonly recordedAt: Date;
  readonly recordedByAdminId: string;
  readonly supersedesId: string | null;
}

/** One settled sale, as far as its cost is concerned. */
export interface CostedOrder {
  readonly incompleteSupplierCosts?: boolean;
  readonly id: string;
  readonly purpose: CommercialOrderPurpose;
  readonly currency: CurrencyCode;
  readonly settledAt: Date | null;
  readonly productId: string | null;
  readonly panelId: string | null;
  readonly trafficBytes: bigint | null;
  readonly days: number | null;
  readonly listed: bigint;
  readonly discount: bigint;
  readonly paid: bigint;
  /** The variants' own costs, copied when the order was confirmed. Empty for a VPN order. */
  readonly digitalLines: readonly {
    readonly quantity: number;
    readonly unitCost: { readonly amount: bigint; readonly currency: CurrencyCode } | null;
  }[];
}

export interface OrderMoneyMovements {
  readonly supplyEstimateEligible: boolean;
  readonly refunded: bigint;
  readonly cashback: bigint;
  readonly commission: bigint;
  readonly customerFee: bigint;
}

export interface EstimateCandidate {
  readonly operationId?: string;
  readonly id: string;
  readonly bytes: bigint;
  readonly currency: 'IRT' | 'IRR';
}
export interface CostRepository {
  estimateHistory(scope: TenantContext): Promise<HistoricalCostHistory>;
  estimateCandidates(
    scope: TenantContext,
    start: Date,
    end: Date,
    kind: HistoricalCostKind,
    tx?: TransactionScope,
  ): Promise<EstimateCandidate[]>;
  appendEstimates(
    scope: TenantContext,
    kind: HistoricalCostKind,
    batchId: string,
    lines: readonly (EstimateCandidate & { rate: bigint; amount: bigint })[],
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
  insertTrafficGift(
    scope: TenantContext,
    gift: {
      readonly operationId: string;
      readonly completedAt: Date;
      readonly trafficBytes: bigint;
      readonly currency: CurrencyCode;
      readonly amount: bigint | null;
      readonly ruleIds: readonly string[];
      readonly fxByRule: Readonly<Record<string, CostFx>>;
    },
    tx: TransactionScope,
  ): Promise<void>;
  feePayment(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<{
    readonly provider: PaymentGatewayProvider | null;
    readonly initial: bigint;
    readonly final: bigint;
    readonly currency: CurrencyCode;
    readonly requiresEvidence: boolean;
    readonly verifiedFee: bigint | null;
  } | null>;
  subjectExists(
    scope: TenantContext,
    subject: CostSubject,
    subjectId: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  insertRule(scope: TenantContext, rule: CostRuleRecord, tx: TransactionScope): Promise<void>;
  rules(
    scope: TenantContext,
    query: {
      readonly subject?: CostSubject | undefined;
      readonly subjectId?: string | undefined;
      readonly cursor?: string | undefined;
      readonly limit: number;
    },
    now: Date,
  ): Promise<CostRuleRow[]>;
  /** The newest statement of each component for each of these, as of `at`. Withdrawn ones too. */
  rulesInForce(
    scope: TenantContext,
    subjects: { readonly productId: string | null; readonly panelId: string | null },
    at: Date,
    tx: TransactionScope,
  ): Promise<CostRuleRecord[]>;
  /** Only an order of a sale: never a trial, a prize, an adopted or an attached service. */
  soldOrder(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<CostedOrder | null>;
  /** Native, paid orders only. Trial capture is separate from sales and runs at delivery. */
  orderForCapture(
    scope: TenantContext,
    orderId: string,
    kind: 'SALE' | 'TRIAL',
    tx: TransactionScope,
  ): Promise<CostedOrder | null>;
  nativeGiftOrder(scope: TenantContext, orderId: string, tx: TransactionScope): Promise<boolean>;
  /** False when the order already has one: the first stands. */
  insertSnapshot(
    scope: TenantContext,
    orderId: string,
    snapshot: CostSnapshotRecord,
    tx: TransactionScope,
  ): Promise<boolean>;
  snapshot(scope: TenantContext, orderId: string): Promise<CostSnapshotRecord | null>;
  observations(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<CostObservationRecord[]>;
  /** Original purchase currency by observation id, including superseded revisions. */
  supplierCurrencies(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<ReadonlyMap<string, CurrencyCode>>;
  referenceAvailable(
    scope: TenantContext,
    orderId: string,
    rootId: string,
    reference: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  insertObservation(
    scope: TenantContext,
    observation: CostObservationRecord,
    tx: TransactionScope,
  ): Promise<boolean>;
  lockOrder(scope: TenantContext, orderId: string, tx: TransactionScope): Promise<void>;
  movements(scope: TenantContext, orderId: string): Promise<OrderMoneyMovements>;
}
