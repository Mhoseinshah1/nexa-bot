import type { ReactNode } from 'react';
import type { SeriesTone } from './charts';

const WIDTH = 210;

/**
 * The bubble beside the point under the cursor, drawn inside the chart so that it needs no
 * positioning style. The line under the chart says the same to a screen reader, so this is hidden
 * from one, and it never takes the pointer from the slot beneath it.
 */
export function ChartTip({
  at,
  chartWidth,
  height,
  title,
  rows,
}: {
  at: number;
  chartWidth: number;
  height: number;
  title: string;
  rows: readonly {
    readonly name: string;
    readonly value: ReactNode;
    readonly tone: SeriesTone | null;
  }[];
}) {
  const x = at > chartWidth / 2 ? at - WIDTH - 12 : at + 12;
  return (
    <foreignObject
      className="chart-tip-box"
      x={Math.max(0, Math.min(x, chartWidth - WIDTH))}
      y={6}
      width={WIDTH}
      height={Math.max(0, height - 12)}
      aria-hidden="true"
    >
      <div className="chart-tip" dir="rtl">
        <strong>{title}</strong>
        {rows.map((row) => (
          <span key={row.name}>
            <i className={row.tone === null ? 'key' : `key s${String(row.tone)}`} />
            {row.name}
            <b className="num">{row.value}</b>
          </span>
        ))}
      </div>
    </foreignObject>
  );
}

/** A smooth path that passes through every point and never rises past one (monotone in x). */
export function smoothPath(points: readonly (readonly [number, number])[]): string {
  const [first] = points;
  if (first === undefined) return '';
  const f = (value: number) => value.toFixed(1);
  const slope = (i: number): number => {
    const [a, b] = [points[i], points[i + 1]];
    return a === undefined || b === undefined || b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]);
  };
  const tangent = points.map((_, i) => {
    if (i === 0) return slope(0);
    if (i === points.length - 1) return slope(i - 1);
    const [before, after] = [slope(i - 1), slope(i)];
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  let path = `M${f(first[0])},${f(first[1])}`;
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    if (a === undefined || b === undefined) continue;
    const third = (b[0] - a[0]) / 3;
    path +=
      ` C${f(a[0] + third)},${f(a[1] + third * (tangent[i - 1] ?? 0))}` +
      ` ${f(b[0] - third)},${f(b[1] - third * (tangent[i] ?? 0))} ${f(b[0])},${f(b[1])}`;
  }
  return path;
}
