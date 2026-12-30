import { describe, it, expect } from 'vitest';
import {
  cleanupArgs,
  approvedCandidates,
  decorateReviewHints,
} from '../../apps/api/src/historical-cleanup.cli';
import { sha256Hex } from '../../apps/api/src/infrastructure/crypto/operation-id';
import {
  historicalReport,
  historicalDecision,
  PLAN_LIFETIME_MS,
  type HistoricalAccount,
  type HistoricalFacts,
} from '../../apps/api/src/modules/commerce/provisioning/application/historical-cleanup';
import { scanEvidence } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/historical-inventory';

const tenant = '01900000-0000-7000-8000-000000000001';
const panel = '01900000-0000-7000-8000-000000000002';
const id = '01900000-0000-7000-8000-000000000003';
const now = Date.UTC(2026, 1, 1);
const day = 86_400_000;
const days = { traffic: 2, time: 6, suspended: 0 };
const facts: HistoricalFacts = {
  serviceId: id,
  panelId: panel,
  providerUsername: 'ExactCase',
  origin: 'LEGACY_ADOPTION',
  state: 'ACTIVE',
  legacy: true,
  expiresAt: now + 60 * day,
  limit: 100n,
  used: 100n,
  observed: now - 3 * day,
  lastMutation: now - 10 * day,
  blockers: [],
  binding: sha256Hex('binding'),
};
const account: HistoricalAccount = {
  providerUsername: facts.providerUsername,
  state: 'limited',
  usage: { usedBytes: 100n, totalBytes: 100n, expiresAt: new Date(now + 60 * day) },
};
const dry = (local: HistoricalFacts[] = [facts], remote: HistoricalAccount[] = [account]) =>
  historicalReport(remote, local, days, now);

describe('historical cleanup reporting', () => {
  it('uses the earliest independently enabled deadline and omits account names', () => {
    const report = dry();
    expect(report).toMatchObject({
      examined: 1,
      eligible: 1,
      estimatedDeletes: 1,
      rows: [{ origin: 'LEGACY_ADOPTION', cause: 'TRAFFIC', due: now - day }],
    });
    expect(JSON.stringify(report)).not.toContain('ExactCase');
    expect(
      historicalDecision({ ...facts, expiresAt: now - 8 * day }, days, now).deadline?.cause,
    ).toBe('TIME');
    expect(
      historicalDecision({ ...facts, expiresAt: now - 8 * day }, { ...days, time: 0 }, now).deadline
        ?.cause,
    ).toBe('TRAFFIC');
    expect(historicalDecision(facts, { ...days, traffic: 0 }, now).reasons).toContain(
      'NO_ENABLED_PROVEN_CAUSE',
    );
  });
  it.each([
    { legacy: false },
    { limit: 0n },
    { observed: null },
    { lastMutation: now - day },
    { used: 0n },
    { expiresAt: null },
    { state: 'TERMINATED' },
    { blockers: ['WARNING_IN_FLIGHT'] },
    { blockers: ['PAYMENT'] },
    { blockers: ['OPEN_REFUND'] },
    { blockers: ['OPERATION'] },
    { blockers: ['DRAFT'] },
    { blockers: ['AWAITING_FULFILMENT'] },
  ])('excludes changed, blocked or uncertain service #%#', (delta) => {
    expect(dry([{ ...facts, ...delta }]).eligible).toBe(0);
  });
  it('reports absent, ambiguous and case-only ownership without adopting any of them', () => {
    expect(dry([facts, facts]).rows[0]?.reasons).toContain('AMBIGUOUS_OWNERSHIP');
    expect(dry([facts], [account, account]).eligible).toBe(0);
    const remote = ['exactcase', 'imported', 'manual'].map((providerUsername) => ({
      ...account,
      providerUsername,
    }));
    const excluded = dry([facts], remote);
    decorateReviewHints(excluded.rows, new Set([2]));
    expect(excluded.eligible).toBe(0);
    const approved = dry();
    const before = JSON.stringify(approved);
    decorateReviewHints(approved.rows, new Set([1]));
    expect(JSON.stringify(approved)).toBe(before);
    expect(excluded.rows.map((r) => r.reasons)).toEqual([
      ['SPELLING_OR_OWNERSHIP_MISMATCH'],
      ['MIRZA_ARCHIVE_UNMAPPED'],
      ['MANUAL_OR_RENAMED_UNVERIFIED'],
    ]);
    expect(dry([facts], []).missingRemotely).toEqual([id]);
  });
  it('rejects stale provider facts and missing evidence', () => {
    for (const delta of [
      { usage: null },
      { state: 'active' },
      { state: 'disabled' },
      { usage: { ...account.usage!, usedBytes: 2n } },
      { usage: { ...account.usage!, omittedAllowanceFields: ['expiresAt'] as const } },
    ])
      expect(dry([facts], [{ ...account, ...delta }]).eligible).toBe(0);
  });
  it('keeps bounded, closed evidence when the second scan changed', () => {
    const walk = {
      pages: 10,
      rowsFetched: 91,
      distinctUsernames: 91,
      duplicateRows: 0,
      reportedTotal: 91,
      firstPageRows: 10,
      lastPageRows: 1,
    };
    expect(
      scanEvidence({
        ok: true,
        complete: false,
        reason: 'WALKS_DIFFER',
        evidence: { first: walk, second: walk },
      }),
    ).toEqual({ complete: false, reason: 'WALKS_DIFFER', walks: [walk, walk] });
    expect(
      scanEvidence({
        ok: false,
        failure: 'PROVIDER_ERROR',
        pagination: 'NO_PROGRESS',
        status: 200,
      }),
    ).toMatchObject({ complete: false, reason: 'NO_PROGRESS' });
  });
  it('a large backlog yields no candidates when history is missing', () => {
    const rows = Array.from({ length: 25000 }, (_, i) => ({
      ...facts,
      observed: null,
      providerUsername: 'legacy' + i,
    }));
    expect(
      dry(
        rows,
        rows.map((r) => ({ ...account, providerUsername: r.providerUsername })),
      ),
    ).toMatchObject({ eligible: 0, excluded: 25000 });
  });
});

describe('historical cleanup consent', () => {
  const flags = ['--tenant', tenant, '--panel', panel];
  const raw =
    JSON.stringify({
      mode: 'DRY_RUN',
      tenantId: tenant,
      panelId: panel,
      createdAt: now,
      diagnostics: { complete: true },
      ...dry(),
    }) + '\n';
  const approval = ['--apply', '--approve-sha256', sha256Hex(raw)];
  it('defaults to read only and accepts only bounded explicit apply', () => {
    expect(cleanupArgs(flags).approved).toBeNull();
    expect(() => cleanupArgs([...flags, '--apply'])).toThrow();
    expect(() => cleanupArgs([...flags, ...approval, '--limit', '26'])).toThrow();
    expect(() => cleanupArgs([...flags, ...approval, '--offset', '-1'])).toThrow();
    expect(() => cleanupArgs(['--panel', panel])).toThrow();
  });
  it('binds exact bytes, scope, review time and offset', () => {
    const a = cleanupArgs([...flags, ...approval]);
    expect(approvedCandidates(a, raw, now).rows).toHaveLength(1);
    expect(approvedCandidates({ ...a, offset: 1 }, raw, now).rows).toEqual([]);
    expect(() => approvedCandidates(a, raw.trim(), now)).toThrow();
    expect(() => approvedCandidates({ ...a, tenant: id }, raw, now)).toThrow();
    expect(() => approvedCandidates({ ...a, panel: id }, raw, now)).toThrow();
    expect(() => approvedCandidates(a, raw, now + PLAN_LIFETIME_MS)).toThrow();
    expect(() => approvedCandidates(a, raw, now - 1)).toThrow();
  });
});
