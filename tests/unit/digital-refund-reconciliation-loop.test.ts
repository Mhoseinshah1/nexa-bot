import { describe, expect, it, vi } from 'vitest';
import type { CorrelationId, TenantContext } from '@nexa/contracts';
import {
  DIGITAL_REFUND_RECONCILIATION_BATCH,
  DIGITAL_REFUND_RECONCILIATION_JOB,
  DigitalRefundReconciliationLoop,
} from '../../apps/api/src/modules/commerce/payments/application/digital-refund-reconciliation-loop.js';

const scope = {
  tenantId: '00000000-0000-7000-8000-000000000001' as TenantContext['tenantId'],
  botInstanceId: null,
};
const now = new Date('2026-02-01T10:00:00Z');
const correlationId = 'synthetic-reconcile' as CorrelationId;
type ReconcileDue = ConstructorParameters<
  typeof DigitalRefundReconciliationLoop
>[0]['reconcileDue'];

function loop(
  reconcileDue: ReconcileDue,
  rows: readonly { refundId: string; state: 'PLANNED' | 'IN_FLIGHT' | 'UNKNOWN' }[],
) {
  const findDue = vi.fn(async () => rows);
  const runner = new DigitalRefundReconciliationLoop(
    { reconcileDue },
    {
      scope: () => scope,
      now: () => now,
      correlationId: () => correlationId,
      findDue,
      logger: { error: vi.fn() },
    },
  );
  return { runner, findDue };
}

describe('digital refund read reconciliation loop', () => {
  it('uses the pinned system job and only calls read-reconciliation for eligible attempts', async () => {
    const reconcileDue = vi.fn<ReconcileDue>().mockResolvedValue('UNVERIFIED');
    const { runner, findDue } = loop(reconcileDue, [
      { refundId: 'not-an-operator-dispatch', state: 'PLANNED' },
      { refundId: 'past-due-send', state: 'IN_FLIGHT' },
      { refundId: 'pending-witness', state: 'UNKNOWN' },
    ]);
    await runner.tick();
    expect(findDue).toHaveBeenCalledWith(scope, now, DIGITAL_REFUND_RECONCILIATION_BATCH);
    const actor = expect.objectContaining({
      type: 'SYSTEM_JOB',
      id: DIGITAL_REFUND_RECONCILIATION_JOB,
    });
    expect(reconcileDue.mock.calls).toEqual([
      [scope, actor, 'past-due-send'],
      [scope, actor, 'pending-witness'],
    ]);
  });

  it('does not start a second pass while a read awaits renewal or shutdown', async () => {
    let finish!: (value: 'UNVERIFIED') => void;
    const read = new Promise<'UNVERIFIED'>((resolve) => {
      finish = resolve;
    });
    const reconcileDue = vi.fn(() => read);
    const { runner, findDue } = loop(reconcileDue, [{ refundId: 'held-refund', state: 'UNKNOWN' }]);
    const first = runner.tick();
    await runner.tick();
    expect(findDue).toHaveBeenCalledOnce();
    finish('UNVERIFIED');
    await first;
    await runner.stop();
    expect(reconcileDue).toHaveBeenCalledOnce();
  });
});
