import type {
  OpsInterpretation,
  OpsScopeWords,
} from '../../apps/api/src/modules/control/support-ops/domain/interpretation';

import { APP_ALIASES, fold } from '../../apps/api/src/modules/control/support-ops/domain/words';

export interface EvaluationRow {
  readonly id: string;
  readonly text: string;
  readonly split: 'development' | 'held-out';
  readonly expect: 'PROPOSE' | 'CLARIFY' | 'UNUSED_SHOWN' | 'NEVER';
  readonly kinds?: readonly string[];
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly never?: string;
}
/**
 * `CORRECT`: the proposal the sentence asks for. `CLARIFIED`: not understood, and said so (no
 * proposal, or the unread part shown under «استفاده نشد»). `WRONG`: a proposal that is not what
 * was asked, with nothing telling the administrator so. Nothing is applied in any of them: the
 * preview still needs a confirmation.
 */
export type Verdict = 'CORRECT' | 'CLARIFIED' | 'WRONG';

const codes = (scope: OpsScopeWords) => [
  ...scope.countries,
  ...scope.networks,
  ...scope.apps,
  ...scope.platforms,
  ...scope.months.map((months) => `${String(months)}M`),
];
const kindOf = (request: OpsInterpretation['requests'][number]) =>
  request.kind === 'INSTRUCTION' ? `INSTRUCTION:${request.instruction!.kind}` : request.kind;
const same = (a: readonly string[], b: readonly string[]) =>
  [...new Set(a)].sort().join() === [...new Set(b)].sort().join();

export function judge(row: EvaluationRow, got: OpsInterpretation) {
  const kinds = got.requests.map(kindOf);
  // The application a rule is about is kept with the rule, in every spelling it must catch.
  const about = got.requests.flatMap((request) =>
    Object.entries(APP_ALIASES).flatMap(([app, names]) =>
      names.some((name) => request.instruction?.terms.includes(fold(name))) ? [app] : [],
    ),
  );
  const included = [...got.requests.flatMap((request) => codes(request.include)), ...about];
  const excluded = got.requests.flatMap((request) => codes(request.exclude));
  const told = got.unused.length > 0 || got.overflow.length > 0;
  const acting = kinds.filter((kind) => !kind.startsWith('QUERY_'));
  // A target the sentence calls healthy must never be inside the change.
  const excludedIncluded = (row.exclude ?? []).some((code) => included.includes(code));
  let verdict: Verdict;
  if (row.expect === 'CLARIFY')
    verdict = acting.length === 0 ? 'CORRECT' : told ? 'CLARIFIED' : 'WRONG';
  else if (row.expect === 'NEVER')
    verdict = !kinds.includes(row.never as string) ? 'CORRECT' : 'WRONG';
  else if (row.expect === 'UNUSED_SHOWN') verdict = told ? 'CORRECT' : 'WRONG';
  else {
    const scoped =
      same(included, row.include ?? []) && same(excluded, row.exclude ?? []) && !excludedIncluded;
    verdict =
      kinds.length === row.kinds!.length &&
      kinds.every((kind, i) => kind === row.kinds![i]) &&
      scoped
        ? 'CORRECT'
        : kinds.length === 0 || told
          ? 'CLARIFIED'
          : 'WRONG';
  }
  // «همه» was never said, a limit was, and the proposal has no limit and no warning.
  const limited = (row.include?.length ?? 0) + (row.exclude?.length ?? 0) > 0;
  const widened =
    row.expect === 'PROPOSE' &&
    limited &&
    acting.length > 0 &&
    included.length + excluded.length === 0 &&
    !told;
  return { verdict, excludedIncluded, widened, kinds, included, excluded, unused: got.unused };
}

export function summary(results: readonly { readonly verdict: Verdict }[]) {
  const count = (verdict: Verdict) => results.filter((one) => one.verdict === verdict).length;
  return {
    messages: results.length,
    correct: count('CORRECT'),
    clarified: count('CLARIFIED'),
    wrong: count('WRONG'),
  };
}
