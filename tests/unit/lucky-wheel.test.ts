import { describe, expect, it } from 'vitest';
import { luckyWheelPrizeSchema, type LuckyWheelPrize } from '@nexa/contracts';
import {
  drawPrize,
  participatingPrizes,
  validPrizeTable,
} from '../../apps/api/src/modules/commerce/lucky-wheel/domain/draw.js';
import {
  parseWheelCallback,
  wheelCallbackData,
  type WheelAction,
} from '../../apps/api/src/surfaces/telegram/runtime/lucky-wheel-callback.js';

const first: LuckyWheelPrize = {
  id: '00000000-0000-4000-8000-000000000001',
  title: '۸۰ امتیاز',
  kind: 'POINTS',
  points: 80,
  enabled: true,
  chanceBps: 1,
};
const second: LuckyWheelPrize = {
  ...first,
  id: '00000000-0000-4000-8000-000000000002',
  points: 12,
  chanceBps: 9999,
};

describe('lucky wheel probabilities', () => {
  it('uses exact ranges across two distinct rows of the same prize kind', () => {
    const table = [first, second];
    expect(validPrizeTable(table)).toBe(true);
    expect(drawPrize(table, 0)).toBe(first);
    expect(drawPrize(table, 1)).toBe(second);
    expect(drawPrize(table, 9999)).toBe(second);
    expect(() => drawPrize(table, 10000)).toThrow(RangeError);
  });

  it('leaves weights untouched when a row or type is excluded', () => {
    expect(participatingPrizes([first, { ...second, enabled: false }], [])).toEqual([first]);
    expect(validPrizeTable([first])).toBe(false);
    expect(participatingPrizes([first, second], ['POINTS'])).toEqual([]);
  });

  it('rejects malformed or oversized service quantities without throwing from safeParse', () => {
    for (const volumeBytes of ['a', '0', '1e100', '99999999999999999999999999']) {
      expect(
        luckyWheelPrizeSchema.safeParse({
          ...first,
          points: undefined,
          kind: 'VOLUME',
          volumeBytes,
        }).success,
      ).toBe(false);
    }
  });
});

describe('wheel callback routing', () => {
  it('round-trips an isolated service-selection callback within the Telegram limit', () => {
    const command: WheelAction = {
      test: true,
      action: 'SELECT',
      awardId: first.id,
      serviceId: second.id,
    };
    const callback = wheelCallbackData(command);
    expect(Buffer.byteLength(callback)).toBeLessThanOrEqual(64);
    expect(parseWheelCallback(callback)).toEqual(command);
    expect(parseWheelCallback(callback + ':extra')).toBeNull();
    expect(parseWheelCallback('wlt:s:-1:invalid')).toBeNull();
  });
});
