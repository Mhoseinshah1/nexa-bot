import { describe, expect, it } from 'vitest';
import { judgeAutoDeleteExecution } from '../../apps/api/src/modules/commerce/provisioning/application/auto-delete-execution';
import type { AutoDeleteExecutionFacts } from '../../apps/api/src/modules/commerce/provisioning/application/service-auto-delete.ports';

/**
 * P0b (2026-12 audit): the provisioner's last check before an automatic TERMINATE reaches a
 * panel, as a table. The database half — the facts read under the service's locks — is
 * `tests/integration/service-auto-delete.test.ts`.
 */
const HOUR = 3_600_000;
const NOW = new Date('2026-12-14T12:00:00Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

const facts = (patch: Partial<AutoDeleteExecutionFacts> = {}): AutoDeleteExecutionFacts => ({
  runId: 'run-1',
  runState: 'PLANNED',
  runCustomerId: 'customer-1',
  serviceId: 'service-1',
  serviceCustomerId: 'customer-1',
  sameCycle: true,
  due: true,
  unblocked: true,
  // Scheduled with a 24-hour lead.
  warnedAt: ago(48),
  noWarningExplicit: false,
  deleteAfter: ago(24),
  warning: { state: 'DELIVERED', customerId: 'customer-1', resolvedAt: ago(30) },
  ...patch,
});
const on = { scopeActive: true, featureOn: true, warnHours: 24, now: NOW };
const held = (reason: string) => expect.objectContaining({ kind: 'HOLD', reason });

describe('P0b — the automatic deletion’s last check before the panel', () => {
  it('leaves every TERMINATE no run names alone: an operator’s, a refund’s', () => {
    expect(judgeAutoDeleteExecution(null, on)).toEqual({ kind: 'NOT_AUTO_DELETE' });
    expect(judgeAutoDeleteExecution(null, { ...on, featureOn: false })).toEqual({
      kind: 'NOT_AUTO_DELETE',
    });
  });

  it('proceeds only when everything still holds', () => {
    expect(judgeAutoDeleteExecution(facts(), on)).toEqual({ kind: 'PROCEED', runId: 'run-1' });
  });

  it.each([
    ['FEATURE_OFF', facts(), { ...on, featureOn: false }],
    ['SCOPE_STOPPED', facts(), { ...on, scopeActive: false }],
    ['RUN_NOT_PLANNED', facts({ runState: 'CANCELLED' }), on],
    ['OWNER_CHANGED', facts({ serviceCustomerId: 'customer-2' }), on],
    ['CYCLE_ENDED', facts({ sameCycle: false }), on],
    ['RETENTION_NOT_ELAPSED', facts({ due: false }), on],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'DELIVERED', customerId: 'customer-1', resolvedAt: ago(49) } }),
      on,
    ],
    ['BLOCKED', facts({ unblocked: false }), on],
    ['WARNING_NOT_DELIVERED', facts({ warning: null }), on],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'PENDING', customerId: 'customer-1', resolvedAt: null } }),
      on,
    ],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'FAILED', customerId: 'customer-1', resolvedAt: ago(200) } }),
      on,
    ],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'UNCONFIRMED', customerId: 'customer-1', resolvedAt: ago(200) } }),
      on,
    ],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'SUPERSEDED', customerId: 'customer-1', resolvedAt: ago(200) } }),
      on,
    ],
    [
      'WARNING_NOT_DELIVERED',
      facts({ warning: { state: 'DELIVERED', customerId: 'customer-2', resolvedAt: ago(200) } }),
      on,
    ],
    [
      'GRACE_NOT_ELAPSED',
      facts({ warning: { state: 'DELIVERED', customerId: 'customer-1', resolvedAt: ago(2) } }),
      on,
    ],
  ] as const)('holds for %s', (reason, given, input) => {
    expect(judgeAutoDeleteExecution(given, input)).toEqual(held(reason));
  });

  it('counts the grace from Telegram’s acceptance, as the longer of the run’s lead and the setting', () => {
    const delivered = (hours: number) =>
      facts({ warning: { state: 'DELIVERED', customerId: 'customer-1', resolvedAt: ago(hours) } });
    // The run's own 24-hour lead: lowering the setting does not shorten it.
    expect(judgeAutoDeleteExecution(delivered(23), { ...on, warnHours: 1 })).toEqual(
      held('GRACE_NOT_ELAPSED'),
    );
    expect(judgeAutoDeleteExecution(delivered(25), { ...on, warnHours: 1 }).kind).toBe('PROCEED');
    // Raising the setting applies at once.
    expect(judgeAutoDeleteExecution(delivered(30), { ...on, warnHours: 48 })).toEqual(
      held('GRACE_NOT_ELAPSED'),
    );
    expect(
      judgeAutoDeleteExecution(delivered(30), {
        ...on,
        now: new Date(NOW.getTime() + 18 * HOUR),
        warnHours: 48,
      }).kind,
    ).toBe('PROCEED');
  });

  it('requires no warning for a run scheduled with warn_hours 0, and checks everything else', () => {
    const unwarned = facts({ warnedAt: null, warning: null, noWarningExplicit: true });
    expect(judgeAutoDeleteExecution({ ...unwarned, noWarningExplicit: false }, on)).toEqual(
      held('INVALID_PROVENANCE'),
    );
    expect(judgeAutoDeleteExecution(unwarned, { ...on, warnHours: 0 }).kind).toBe('PROCEED');
    expect(judgeAutoDeleteExecution(unwarned, on)).toEqual(held('WARNING_NOT_DELIVERED'));
    expect(judgeAutoDeleteExecution({ ...unwarned, unblocked: false }, on)).toEqual(
      held('BLOCKED'),
    );
    expect(judgeAutoDeleteExecution(unwarned, { ...on, featureOn: false })).toEqual(
      held('FEATURE_OFF'),
    );
  });

  it('names the run, the service and the warning’s state for the operator', () => {
    expect(
      judgeAutoDeleteExecution(
        facts({ warning: { state: 'FAILED', customerId: 'customer-1', resolvedAt: ago(5) } }),
        on,
      ),
    ).toEqual({
      kind: 'HOLD',
      runId: 'run-1',
      serviceId: 'service-1',
      reason: 'WARNING_NOT_DELIVERED',
      warningState: 'FAILED',
    });
  });
});
