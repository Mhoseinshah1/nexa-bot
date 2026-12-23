import { describe, expect, it } from 'vitest';
import type { LegacyNameHolder } from '../../apps/api/src/infrastructure/persistence/legacy-name-custody';
import { legacyClaim } from '../../apps/api/src/modules/commerce/provisioning/domain/legacy-name-claim';

const holder = (over: Partial<LegacyNameHolder> = {}): LegacyNameHolder => ({
  invoiceKey: 'inv-1',
  archiveId: 'archive-1',
  checksum: 'c'.repeat(64),
  ownerId: '7000000001',
  live: true,
  proven: true,
  reviewState: null,
  mappedPanelId: 'panel-1',
  ...over,
});
const claim = (holders: LegacyNameHolder[], telegramId: string | null = '7000000001') => {
  const answer = legacyClaim(holders, telegramId, 'panel-1');
  return answer.kind === 'LEGACY' ? answer.source.invoiceKey : answer.reason;
};
const rival = (over: Partial<LegacyNameHolder> = {}) =>
  holder({ invoiceKey: 'inv-2', archiveId: 'archive-2', ownerId: '7000000002', ...over });

describe('whose account an archived invoice says it is', () => {
  it.each<[string, LegacyNameHolder[], string]>([
    ['this customer’s one invoice', [holder()], 'inv-1'],
    ['one the import mapped to no panel', [holder({ mappedPanelId: null })], 'inv-1'],
    ['an ended one, when it is the only one', [holder({ live: false })], 'inv-1'],
    [
      'the live one beside an ended one',
      [holder(), holder({ invoiceKey: 'old', live: false })],
      'inv-1',
    ],
    ['beside a stranger’s ended invoice', [holder(), rival({ live: false })], 'inv-1'],
    [
      'beside a rival a person settled',
      [holder(), rival({ reviewState: 'KEPT_AS_HISTORY' })],
      'inv-1',
    ],
    ['somebody else’s', [rival()], 'LEGACY_OTHER_OWNER'],
    ['an owner the import did not have', [holder({ proven: false })], 'LEGACY_OTHER_OWNER'],
    ['a live rival nobody settled', [holder(), rival()], 'LEGACY_AMBIGUOUS'],
    [
      'two live ones of the same customer',
      [holder(), holder({ invoiceKey: 'b' })],
      'LEGACY_AMBIGUOUS',
    ],
    ['another panel', [holder({ mappedPanelId: 'panel-2' })], 'LEGACY_OTHER_PANEL'],
    ['kept as history by a person', [holder({ reviewState: 'KEPT_AS_HISTORY' })], 'LEGACY_REVIEW'],
    ['being adopted at this moment', [holder({ reviewState: 'ADOPTING' })], 'LEGACY_REVIEW'],
  ])('%s', (_name, holders, expected) => {
    expect(claim(holders)).toBe(expected);
  });

  it('never takes a customer with no Telegram id for an invoice with no owner', () => {
    expect(claim([holder({ ownerId: null })], null)).toBe('LEGACY_OTHER_OWNER');
  });
});
