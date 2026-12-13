import {
  businessHandoffKindOf,
  type BusinessHandoffKind,
  type BusinessHandoffReason,
  type SupportAiHandoffQuality,
  type SupportAiHandoffQualityLabel,
  type SupportAiHandoffQualitySource,
  type SupportHandoffQualityCounts,
} from '@nexa/contracts';

export type SupportHandoffQualityEvidence = {
  readonly reason: BusinessHandoffReason;
  readonly handoff_kind: BusinessHandoffKind | null;
  readonly topic: string | null;
  readonly budget_reason: string | null;
  readonly quality_label: SupportAiHandoffQualityLabel | null;
};

function qualitySource(row: SupportHandoffQualityEvidence): SupportAiHandoffQualitySource {
  if (row.budget_reason !== null) return 'BUDGET_FALLBACK';
  switch (row.reason) {
    case 'AI_UNAVAILABLE':
    case 'AI_OUTPUT_INVALID':
      return 'PROVIDER_FALLBACK';
    case 'SEND_OUTCOME_UNKNOWN':
    case 'TRANSPORT_REFUSED':
      return 'TRANSPORT_FALLBACK';
    case 'HUMAN_REQUESTED':
    case 'ACCOUNT_UNDER_REVIEW':
    case 'CUSTOMER_BLOCKED':
    case 'IDENTITY_UNVERIFIED':
    case 'SUSPICIOUS_PROBING':
      return 'MANDATORY';
    case 'HANDOFF_TOPIC':
    case 'AI_REQUESTED':
      return (row.handoff_kind ?? businessHandoffKindOf(row.reason, row.topic)) === 'HARD'
        ? 'MANDATORY'
        : 'OPERATOR';
    default:
      return 'OPERATOR';
  }
}

export function handoffQuality(row: SupportHandoffQualityEvidence): SupportAiHandoffQuality {
  const source = qualitySource(row);
  return {
    source,
    label:
      source === 'OPERATOR'
        ? row.quality_label
        : source === 'MANDATORY' || source === 'BUDGET_FALLBACK'
          ? 'CORRECT_HANDOFF'
          : null,
  };
}

export function handoffQualityCounts(
  rows: readonly (SupportHandoffQualityEvidence & { readonly n: number })[],
): SupportHandoffQualityCounts {
  const counts = {
    total: 0,
    mandatoryCorrect: 0,
    budgetFallback: 0,
    providerFallback: 0,
    transportFallback: 0,
    operatorEligible: 0,
    operatorCorrect: 0,
    operatorUnnecessary: 0,
    operatorUnlabelled: 0,
  };
  for (const row of rows) {
    const { source, label } = handoffQuality(row);
    counts.total += row.n;
    switch (source) {
      case 'MANDATORY':
        counts.mandatoryCorrect += row.n;
        break;
      case 'BUDGET_FALLBACK':
        counts.budgetFallback += row.n;
        break;
      case 'PROVIDER_FALLBACK':
        counts.providerFallback += row.n;
        break;
      case 'TRANSPORT_FALLBACK':
        counts.transportFallback += row.n;
        break;
      case 'OPERATOR':
        counts.operatorEligible += row.n;
        if (label === 'CORRECT_HANDOFF') counts.operatorCorrect += row.n;
        else if (label === 'UNNECESSARY_HANDOFF') counts.operatorUnnecessary += row.n;
        else counts.operatorUnlabelled += row.n;
        break;
    }
  }
  return counts;
}
