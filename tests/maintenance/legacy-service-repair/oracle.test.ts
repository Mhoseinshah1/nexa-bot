import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { prove } from '../../../apps/api/src/maintenance/legacy-service-repair/proof';
import { customerIdFor, proofInputs, type Scenario } from './scenario-inputs';

/**
 * Plan v3 §10.1/§10.3: every rule R1–R12, the reuse rule and the newest-claimant rule,
 * checked against the HAND-AUTHORED expectations of S01–S37 (never against output).
 */
const DIR = new URL('../../fixtures/mirza-scenarios/', import.meta.url);
const scenarios = readdirSync(DIR)
  .filter((name) => /^s\d\d\.json$/u.test(name))
  .sort()
  .map((name) => JSON.parse(readFileSync(new URL(name, DIR), 'utf8')) as Scenario);

describe('repair proof against the independent oracle', () => {
  it('has the plan’s 28 scenarios and more', () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(28);
  });

  for (const scenario of scenarios) {
    it(`${scenario.id}: ${scenario.title}`, () => {
      for (const [key, want] of Object.entries(scenario.expected.repair)) {
        const result = prove(proofInputs(scenario, key));
        expect({ kind: result.kind, reason: result.reason }, `${scenario.id} ${key}`).toEqual({
          kind: want.kind,
          reason: want.reason,
        });
        if (result.kind === 'PROVEN') {
          const invoice = scenario.mirza.invoices.find((row) => row.key === key)!;
          // The only owner a repair can choose is the invoice's own legacy user.
          expect(result.owner).toBe(invoice.owner);
          expect(result.customerId).toBe(customerIdFor(invoice.owner));
          expect(result.panel.id).toBe(want.panel);
          expect(result.account.exact).toBe(want.provider_username);
          expect(result.supersedeEnded).toBe(want.supersede_ended);
        }
        if (result.kind === 'DEFERRED') expect(result.owner).toBe(want.owner);
      }
    });
  }

  it('never proves two invoices for one panel account in any scenario', () => {
    for (const scenario of scenarios) {
      const accounts = Object.keys(scenario.expected.repair)
        .map((key) => prove(proofInputs(scenario, key)))
        .filter((result) => result.kind === 'PROVEN')
        .map((result) => `${result.panel.id}:${result.canonical}`);
      expect(new Set(accounts).size, scenario.id).toBe(accounts.length);
    }
  });
});
