import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TestWheelAward, WheelStore } from './ports.js';

/** Stands for the receiving service in a web simulation, which has no customer to have one. */
export const WHEEL_TEST_SERVICE_ID = '00000000-0000-4000-8000-000000000001';

/**
 * Writes what a simulated award would have given, into the simulation's own ledger. A service named
 * here is only named: nothing about it is planned, reserved or changed.
 */
export async function recordTestDelivery(
  store: Pick<WheelStore, 'addTestEffect'>,
  scope: TenantContext,
  award: TestWheelAward,
  now: Date,
  tx: TransactionScope,
): Promise<void> {
  const write = (component: string, value: Record<string, string>) =>
    store.addTestEffect(scope, award.id, component, value, now, tx);
  const { prize, serviceId } = award;
  switch (prize.kind) {
    case 'NONE':
      return;
    case 'WALLET':
      await write('WALLET', { amountMinor: prize.amountMinor, currency: prize.currency });
      return;
    case 'POINTS':
      await write('POINTS', { points: String(prize.points) });
      return;
    case 'VOLUME':
    case 'TIME':
    case 'VOLUME_TIME':
      if (serviceId === null) throw new Error('A simulated service prize names no service');
      if ('volumeBytes' in prize) await write('VOLUME', { serviceId, bytes: prize.volumeBytes });
      if ('days' in prize) await write('TIME', { serviceId, days: String(prize.days) });
      return;
    case 'INTRO_PLAN':
    case 'SPECIAL_PLAN':
    case 'MONTHLY_PLAN': {
      const plan = award.planSnapshot;
      if (plan === null) throw new Error('Wheel test prize has no published plan');
      await write('PLAN', {
        serviceId: award.id,
        productId: plan.productId,
        title: plan.title,
        durationDays: String(plan.durationDays),
        trafficBytes: plan.trafficBytes,
      });
    }
  }
}
