import { describe, expect, it } from 'vitest';
import {
  SETTINGS,
  FUTURE_COST_RULES_SETTING,
  futureCostRulesSchema,
  historicalCostInputSchema,
  historicalCostApplySchema,
} from '@nexa/contracts';

const period = { start: '2026-01-01T00:00:00.000Z', end: '2026-02-01T00:00:00.000Z' };
const confirmation = {
  confirmed: true,
  idempotencyKey: 'costs-rate-check',
  fingerprint: 'a'.repeat(64),
};
describe('native cost rates must be explicitly chosen', () => {
  it.each(['SALES', 'TRIAL', 'GIFT'] as const)(
    'rejects a missing or zero %s rate before reading or writing costs',
    (kind) => {
      for (const rateToman of [undefined, 0, -1, 0.5]) {
        const input = { ...period, kind, rateToman };
        expect(historicalCostInputSchema.safeParse(input).success).toBe(false);
        expect(historicalCostApplySchema.safeParse({ ...input, ...confirmation }).success).toBe(
          false,
        );
      }
      expect(historicalCostInputSchema.parse({ ...period, kind, rateToman: 1750 }).rateToman).toBe(
        1750,
      );
    },
  );
  it('only accepts zero for a time-only batch', () => {
    expect(
      historicalCostApplySchema.parse({ ...period, ...confirmation, kind: 'TIME' }).rateToman,
    ).toBe(0);
    expect(
      historicalCostInputSchema.safeParse({ ...period, kind: 'TIME', rateToman: 1 }).success,
    ).toBe(false);
  });
  it('starts disabled at zero and permits time alone without a price', () => {
    const initial = futureCostRulesSchema.parse(
      SETTINGS.find((s) => s.key === FUTURE_COST_RULES_SETTING)?.defaultValue,
    );
    expect(initial).toEqual({ sales: false, time: false, trial: false, gift: false, rateToman: 0 });
    expect(futureCostRulesSchema.safeParse({ ...initial, time: true }).success).toBe(true);
    for (const option of ['sales', 'gift', 'trial']) {
      expect(futureCostRulesSchema.safeParse({ ...initial, [option]: true }).success).toBe(false);
      expect(
        futureCostRulesSchema.safeParse({ ...initial, [option]: true, rateToman: 1750 }).success,
      ).toBe(true);
    }
  });
});
