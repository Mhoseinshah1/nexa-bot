/**
 * How a list's columns share the width it really has. Presentation only: no row, value or order
 * changes, and a column that does not fit is moved into the row's own «details», never dropped.
 */

/** `[below this many px, move these columns]`, for a list recognised by a column only it has. */
interface FitRule {
  readonly path: string;
  readonly marker: string;
  readonly steps: readonly (readonly [below: number, keys: readonly string[]])[];
}

const RULES: readonly FitRule[] = [
  {
    path: '/referrals',
    marker: 'basis',
    steps: [
      [1130, ['scope', 'reversed']],
      [935, ['basis', 'percent']],
      [748, ['promised']],
    ],
  },
  {
    path: '/support-knowledge',
    marker: 'source',
    steps: [
      [1020, ['revision', 'category']],
      [860, ['source']],
      [755, ['updated']],
    ],
  },
  {
    path: '/custom-service',
    marker: 'dimension',
    steps: [
      [1020, ['panel']],
      [947, ['audience']],
      [803, ['dimension']],
    ],
  },
  {
    path: '/discounts',
    marker: 'usage',
    steps: [
      [1080, ['window', 'priority']],
      [855, ['scope']],
      [725, ['usage']],
    ],
  },
  { path: '/discounts', marker: 'window', steps: [[805, ['window']]] },
  {
    path: '/gift-cards',
    marker: 'redeemed',
    steps: [
      [970, ['credited', 'expires']],
      [790, ['redeemed']],
    ],
  },
  { path: '/campaigns', marker: 'window', steps: [[815, ['window']]] },
  {
    path: '/support-learning',
    marker: 'proposal',
    steps: [
      [898, ['meta']],
      [755, ['why']],
    ],
  },
];

const ruleFor = (path: string, keys: readonly string[]) =>
  RULES.find((rule) => rule.path === path && keys.includes(rule.marker));

export const fitsItsWidth = (path: string, keys: readonly string[]) =>
  ruleFor(path, keys) !== undefined;

/** The columns that do not fit in `width`; none while the width is unknown (0). */
export function tuckedColumns(
  path: string,
  keys: readonly string[],
  width: number,
): ReadonlySet<string> {
  const rule = width === 0 ? undefined : ruleFor(path, keys);
  return new Set(rule?.steps.flatMap(([below, moved]) => (width < below ? moved : [])));
}

const ACTION_KEYS = /^(?:actions?|manage|configure|detail)$/u;
/** Figures, dates and states: centred under their header, so an RTL column reads as one axis. */
const FIGURE_KEYS = new Set(
  (
    'number price visitors buyers orders sales redeemed refunded unlimited revenue balance ' +
    'payments paid unit rate commission fee fees discount traffic created active failures ' +
    'credit credited used remaining amount total cost count services duration days limit ' +
    'progress completion percent valuePercent quantity ratio volume tier rank status state ' +
    'expires expiry time date createdAt updatedAt expiresAt select'
  ).split(' '),
);

export function isFigureColumn(column: { key: string; align?: string | undefined }): boolean {
  return FIGURE_KEYS.has(column.key) || (column.align === 'end' && !ACTION_KEYS.test(column.key));
}
