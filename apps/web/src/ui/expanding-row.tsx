import type { ReactNode } from 'react';

/**
 * A list row that opens onto its own details: the whole row is the summary, laid out by the
 * list's own grid. For a closed SECTION use `Disclosure`, which has one look everywhere.
 */
export function ExpandingRow({
  className,
  rowClassName,
  row,
  children,
}: {
  className: string;
  rowClassName: string;
  row: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className={className}>
      <summary className={rowClassName}>{row}</summary>
      {children}
    </details>
  );
}
