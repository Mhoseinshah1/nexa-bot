import { describe, expect, it } from 'vitest';
import { normaliseCustomerNote } from '../../apps/api/src/modules/commerce/provisioning/domain/customer-note';
import { mirzaCustomerNote } from '../../apps/api/src/modules/platform/legacy-importer/domain/mirza-customer-note';

describe('customer note normalization', () => {
  it('keeps Persian joining and emoji, and removes controls and misplaced joiners', () => {
    const note = 'می‌روم 👩🏾‍💻 ❤️‍🔥';
    expect(mirzaCustomerNote(` \u202e${note}\u2069\nwork\u200dlabel \u0001 `)).toEqual({
      note: `${note} work label`,
      overLimit: false,
    });
    expect(normaliseCustomerNote(`${'a'.repeat(198)}👩🏾‍💻`)).toBe('a'.repeat(198));
    expect(normaliseCustomerNote(`${'a'.repeat(198)}می‌روم`)).toBe(`${'a'.repeat(198)}م`);
  });

  it.each([null, ' ', ' 0\n', ' NULL ', ' - ', '.'] as const)(
    'treats %s as a Mirza placeholder',
    (raw) => {
      expect(mirzaCustomerNote(raw)).toEqual({ note: null, overLimit: false });
    },
  );

  it('reports oversized imported notes without truncating them', () => {
    const note = '😀'.repeat(200);
    expect(mirzaCustomerNote(note)).toEqual({ note, overLimit: false });
    expect(mirzaCustomerNote(`${note}a`)).toEqual({ note: null, overLimit: true });
    expect(mirzaCustomerNote(`ن${'\u0650'.repeat(16_000)}`)).toEqual({
      note: null,
      overLimit: true,
    });
  });
});
