import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { TestWheelAward, WheelStore } from './ports.js';

/** The fixtures have no customer, service, panel or order counterpart in commercial storage. */
export const WHEEL_TEST_SERVICE_ID = '00000000-0000-4000-8000-000000000001';

const GIB = 1024n ** 3n;

/**
 * What a customer with several services would choose from: one about to expire, one with room on
 * it, one without a traffic limit. Days rather than dates, so they read the same on any day.
 */
export const WHEEL_TEST_SERVICES: readonly {
  readonly id: string;
  readonly daysLeft: number;
  readonly trafficLeftBytes: bigint | null;
}[] = [
  { id: WHEEL_TEST_SERVICE_ID, daysLeft: 3, trafficLeftBytes: 2n * GIB },
  { id: '00000000-0000-4000-8000-000000000002', daysLeft: 21, trafficLeftBytes: 35n * GIB },
  { id: '00000000-0000-4000-8000-000000000003', daysLeft: 60, trafficLeftBytes: null },
];

export function isWheelTestService(id: string | null): id is string {
  return WHEEL_TEST_SERVICES.some((service) => service.id === id);
}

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
      if (!isWheelTestService(serviceId)) throw new Error('Unrecognized wheel test fixture');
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
