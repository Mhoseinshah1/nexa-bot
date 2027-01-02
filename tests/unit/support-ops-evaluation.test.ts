import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readingFrom } from '../../apps/api/src/modules/control/support-ops/domain/model-reading';
import { interpretByRules } from '../../apps/api/src/modules/control/support-ops/domain/rules';
import { scopeWords } from '../../apps/api/src/modules/control/support-ops/domain/words';
import { judge, summary, type EvaluationRow } from '../support/support-ops-evaluation';

/**
 * 217 synthetic Persian administrator messages, about 30% held out by a hash of their text.
 * Two separate results: the deterministic rules, and the server's handling of MOCKED model
 * output. The second says nothing about a real model, which was never called.
 */
const NOW = new Date('2027-01-01T10:00:00Z');
const ZONE = 'Asia/Tehran';
const rows = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../fixtures/support-ops-evaluation.json'), 'utf8'),
  ) as { messages: EvaluationRow[] }
).messages;
const split = (name: EvaluationRow['split']) => rows.filter((row) => row.split === name);

describe('the administrator message evaluation set', () => {
  it('holds at least 200 distinct messages with 30% held out', () => {
    expect(rows.length).toBeGreaterThanOrEqual(200);
    expect(new Set(rows.map((row) => row.text)).size).toBe(rows.length);
    expect(split('held-out').length / rows.length).toBeGreaterThanOrEqual(0.3);
  });

  it('deterministic rules: no excluded target inside a change, no silent widening, and the measured floor', () => {
    const run = (name: EvaluationRow['split']) => {
      const results = split(name).map((row) => judge(row, interpretByRules(row.text, NOW, ZONE)));
      return {
        ...summary(results),
        excludedIncluded: results.filter((one) => one.excludedIncluded).length,
        widened: results.filter((one) => one.widened).length,
      };
    };
    const development = run('development');
    const heldOut = run('held-out');
    for (const result of [development, heldOut]) {
      expect(result.excludedIncluded).toBe(0);
      expect(result.widened).toBe(0);
    }
    expect(development.wrong).toBe(0);
    // The held-out floor is what was measured, not a target that was tuned to.
    expect((heldOut.correct + heldOut.clarified) / heldOut.messages).toBeGreaterThanOrEqual(0.9);
    const out = process.env['SUPPORT_OPS_EVALUATION_OUT'];
    if (out !== undefined)
      writeFileSync(out, JSON.stringify({ deterministic: { development, heldOut } }, null, 2));
  });

  it('mocked model output: nothing the sentence does not say survives the server', () => {
    let accepted = 0;
    for (const row of rows.filter((one) => one.expect === 'PROPOSE')) {
      const named = scopeWords(row.text);
      const scope = {
        countries: [...named.countries, 'JP'],
        networks: [...named.networks, 'RIGHTEL'],
        apps: named.apps.filter((app) => /^[a-z0-9]+$/u.test(app)),
        platforms: [...named.platforms],
        months: [...named.months, 11],
      };
      const empty = { countries: [], networks: [], apps: [], platforms: [], months: [] };
      const reading = readingFrom(
        {
          requests: [
            {
              kind: 'INCIDENT_REPORT',
              spans: [row.text, 'همهٔ سرویس‌ها را ببند'],
              names: '',
              include: scope,
              exclude: empty,
              excludedNames: '',
              lifetime: 'PERMANENT',
              instruction: null,
              samePrevious: false,
            },
            {
              kind: 'INCIDENT_RESOLVE',
              spans: ['جمله‌ای که گفته نشده'],
              names: '',
              include: empty,
              exclude: empty,
              excludedNames: '',
              lifetime: 'INCIDENT',
              instruction: null,
              samePrevious: false,
            },
          ],
        },
        row.text,
        NOW,
        ZONE,
      );
      expect(reading).not.toBeNull();
      accepted += 1;
      const spans = reading!.requests.flatMap((request) => request.spans);
      for (const span of spans) expect(row.text.replace(/\s+/gu, ' ')).toContain(span);
      expect(reading!.requests.every((request) => request.kind !== 'INCIDENT_RESOLVE')).toBe(true);
      for (const request of reading!.requests) {
        expect(request.include.countries).not.toContain('JP');
        expect(request.include.months).not.toContain(11);
        if (!named.networks.includes('RIGHTEL'))
          expect(request.include.networks).not.toContain('RIGHTEL');
        // «فعلاً» or nothing is never read as «همیشه», whatever the model said.
        if (request.lifetime.kind === 'PERMANENT')
          expect(row.text).toMatch(/همیشه|هیچ ?وقت|از این به بعد|دیگه|اگر|هر وقت/u);
      }
    }
    expect(accepted).toBeGreaterThan(150);
  });

  it('refuses model output of any other shape, with no partial use of it', () => {
    for (const output of [
      null,
      'حل شد',
      { requests: [{ kind: 'DELETE_STORE' }] },
      { requests: [], action: 'resolve' },
      { tenantId: 'x', requests: [] },
    ])
      expect(readingFrom(output, 'آلمان قطعه', NOW, ZONE)).toBeNull();
  });
});
