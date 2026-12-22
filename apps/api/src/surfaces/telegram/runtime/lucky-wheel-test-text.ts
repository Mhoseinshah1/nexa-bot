import type {
  TestWheelAward,
  WheelCopy,
  WheelServiceOption,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import { WHEEL_TEST_SERVICES } from '../../../modules/commerce/lucky-wheel/application/lucky-wheel-test-adapter.js';
import { awardScreen, noticeScreen, type AwardFacts } from './lucky-wheel-view.js';

/** Synthetic services, named so that nobody can take one for a real one. */
async function testServices(copy: WheelCopy, now: Date): Promise<WheelServiceOption[]> {
  return Promise.all(
    WHEEL_TEST_SERVICES.map(async ({ id, daysLeft, trafficLeftBytes }, index) => ({
      id,
      title: await copy.render('bot.wheel.test_service', { number: index + 1 }),
      expiresAt: new Date(now.getTime() + daysLeft * 86_400_000),
      trafficLeftBytes,
    })),
  );
}

/** A test award as the customer's screens read a real one. */
export async function testFacts(
  copy: WheelCopy,
  award: TestWheelAward,
  now: Date,
): Promise<AwardFacts> {
  const services = await testServices(copy, now);
  return {
    award,
    services:
      award.status === 'AWAITING_SERVICE' && award.scenario !== 'NO_ELIGIBLE_SERVICE'
        ? services
        : [],
    service: services.find(({ id }) => id === award.serviceId) ?? null,
    phase: award.status === 'DELIVERING' ? 'UNCERTAIN' : null,
  };
}

/** The words a customer would read for this test; a paused wheel records no award. */
export async function testedCustomerText(
  copy: WheelCopy,
  award: TestWheelAward | null,
  now: Date,
): Promise<string> {
  const reply =
    award === null
      ? noticeScreen('bot.wheel.paused', false)
      : await awardScreen(copy, await testFacts(copy, award, now), {
          test: false,
          page: 0,
          now,
          fresh: true,
        });
  return copy.render(reply.key, reply.values);
}
