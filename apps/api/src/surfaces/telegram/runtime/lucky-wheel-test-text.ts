import type {
  TestWheelAward,
  WheelCopy,
} from '../../../modules/commerce/lucky-wheel/application/ports.js';
import { awardScreen, noticeScreen } from './lucky-wheel-view.js';

/**
 * The words a customer would read for one web simulation; a paused wheel records no award. It has
 * no customer behind it, so the receiving service is not named.
 */
export async function testedCustomerText(
  copy: WheelCopy,
  award: TestWheelAward | null,
): Promise<string> {
  const reply =
    award === null
      ? noticeScreen('bot.wheel.paused', false)
      : await awardScreen(
          copy,
          {
            award,
            services: [],
            service: null,
            phase: award.status === 'DELIVERING' ? 'UNCERTAIN' : null,
          },
          { test: false, fresh: true },
        );
  return copy.render(reply.key, reply.values);
}
