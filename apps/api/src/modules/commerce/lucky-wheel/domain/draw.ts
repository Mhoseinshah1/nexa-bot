import {
  LUCKY_WHEEL_CHANCE_TOTAL,
  type LuckyWheelPrize,
  type LuckyWheelPrizeKind,
} from '@nexa/contracts';

export function participatingPrizes(
  draft: readonly LuckyWheelPrize[],
  disabledKinds: readonly LuckyWheelPrizeKind[],
): LuckyWheelPrize[] {
  return draft.filter((prize) => prize.enabled && !disabledKinds.includes(prize.kind));
}

export function validPrizeTable(prizes: readonly LuckyWheelPrize[]): boolean {
  return (
    prizes.every((prize) => prize.chanceBps > 0) &&
    prizes.reduce((total, prize) => total + prize.chanceBps, 0) === LUCKY_WHEEL_CHANCE_TOTAL
  );
}

export function drawPrize(prizes: readonly LuckyWheelPrize[], ticket: number): LuckyWheelPrize {
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= LUCKY_WHEEL_CHANCE_TOTAL) {
    throw new RangeError('Wheel draw outside its probability range');
  }
  for (const prize of prizes) {
    if (ticket < prize.chanceBps) return prize;
    ticket -= prize.chanceBps;
  }
  throw new Error('Published wheel has incomplete probability coverage');
}

export function needsService(prize: LuckyWheelPrize): boolean {
  return prize.kind === 'VOLUME' || prize.kind === 'TIME' || prize.kind === 'VOLUME_TIME';
}

export function isPlanPrize(
  prize: LuckyWheelPrize,
): prize is Extract<LuckyWheelPrize, { kind: 'INTRO_PLAN' | 'SPECIAL_PLAN' | 'MONTHLY_PLAN' }> {
  return (
    prize.kind === 'INTRO_PLAN' || prize.kind === 'SPECIAL_PLAN' || prize.kind === 'MONTHLY_PLAN'
  );
}
