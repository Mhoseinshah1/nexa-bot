import { describe, expect, it } from 'vitest';
import {
  TABLE_OVERFLOW_MIN_WIDTH,
  captureReady,
  needsTypeStripping,
  shotProblems,
} from '../../scripts/web-shots/policy.mjs';

describe('pnpm web:shots on the minimum supported Node', () => {
  it('re-runs with type stripping where it is off (22.11–22.17), and not where it is on', () => {
    // What 22.11–22.17 report without the flag.
    expect(needsTypeStripping({ typescript: false })).toBe(true);
    // Older shapes that carry no such feature at all.
    expect(needsTypeStripping({})).toBe(true);
    expect(needsTypeStripping(undefined)).toBe(true);
    // 22.18+ by default, or any version with the flag.
    expect(needsTypeStripping({ typescript: 'strip' })).toBe(false);
    expect(needsTypeStripping({ typescript: 'transform' })).toBe(false);
  });
});

describe('what a capture reports', () => {
  const clean = {
    unfixtured: [],
    settled: true,
    stillLoading: false,
    errorStates: 0,
    horizontalOverflow: 0,
    errors: [],
  };

  it('certifies a settled, clean capture', () => {
    expect(shotProblems(clean)).toEqual([]);
  });

  it('warns about a capture whose requests never went quiet, even with nothing on screen', () => {
    const problems = shotProblems({ ...clean, settled: false, timeoutMs: 15000 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('never settled within 15000ms');
  });

  it('names every other problem too', () => {
    const problems = shotProblems({
      unfixtured: ['GET /api/x'],
      settled: true,
      stillLoading: true,
      errorStates: 2,
      horizontalOverflow: 12,
      errors: ['boom'],
    });
    expect(problems).toHaveLength(5);
  });

  it('names a table that scrolls sideways inside its card (demo parity X9)', () => {
    expect(shotProblems({ ...clean, tableOverflow: [] })).toEqual([]);
    const problems = shotProblems({ ...clean, tableOverflow: ['دفتر پورسانت +252px'] });
    expect(problems).toEqual(['table scrolls sideways: دفتر پورسانت +252px']);
    // From a desktop width up; a phone may scroll a wide table inside its card.
    expect(TABLE_OVERFLOW_MIN_WIDTH).toBeLessThanOrEqual(1440);
    expect(TABLE_OVERFLOW_MIN_WIDTH).toBeGreaterThan(1024);
  });
});

it('waits for mount, session and every skeleton even after an early quiet interval', () => {
  const ready = { mounting: false, sessionPending: false, skeletons: 0 };
  expect(captureReady({ ...ready, mounting: true }, 0, 600)).toBe(false);
  expect(captureReady({ ...ready, sessionPending: true }, 0, 600)).toBe(false);
  expect(captureReady({ ...ready, skeletons: 1 }, 0, 600)).toBe(false);
  expect(captureReady(ready, 1, 600)).toBe(false);
  expect(captureReady(ready, 0, 599)).toBe(false);
  expect(captureReady(ready, 0, 600)).toBe(true);
});
