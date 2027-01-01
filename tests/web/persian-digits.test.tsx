import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  digitShapes,
  latinFigures,
  persianDigits,
  quantityText,
  titleText,
  typedFigure,
} from '../../apps/web/src/digits';
import {
  formatDate,
  formatNumber,
  formatRelative,
  formatTimestamp,
  timestampForExport,
} from '../../apps/web/src/format';
import { dayLabel } from '../../apps/web/src/ops-list-filters';
import { t } from '../../apps/web/src/i18n/web.fa';
import { DateField } from '../../apps/web/src/ui/date-field';
import { formatFileSize } from '../../apps/web/src/ui/file-picker';
import { latinDigits, plainDigits } from '../../apps/web/src/ui/jalali';
import { ListFreshness } from '../../apps/web/src/ui/list-search';

/**
 * Persian digits at the display boundary (owner decision, Web Admin R11, 2026-12-31 — it
 * reverses "Latin digits everywhere"). Ids, codes, versions, typed values and exports stay
 * Latin. The setup file also fails ANY web test that draws a grouped figure or a Jalali date in
 * Latin digits, so this file pins the sources one by one.
 */
const LATIN = /[0-9]/u;

describe('quantities', () => {
  const at = '2026-10-06T16:00:00.000Z';
  it('draws dates, times, counts and sizes', () => {
    expect(formatTimestamp(at)).toBe('\u2066۱۴۰۵/۰۷/۱۴ ۱۶:۰۰\u2069');
    expect(formatDate(at)).toBe('\u2066۱۴۰۵/۰۷/۱۴\u2069');
    expect(dayLabel('2026-10-06')).not.toMatch(LATIN);
    expect(formatRelative(at, Date.parse(at) + 5 * 24 * 3_600_000)).toMatch(/^۵ /u);
    expect(formatNumber(1_250_000)).toBe('۱٬۲۵۰٬۰۰۰');
    expect(formatFileSize(812)).toBe(t('web.file_bytes').replace('{n}', '۸۱۲'));
    expect(plainDigits(1405)).toBe('۱۴۰۵');
  });

  it('draws decimals and percentages with their Persian marks', () => {
    expect(persianDigits('91.2%')).toBe('۹۱٫۲٪');
    expect(persianDigits('23:00')).toBe('۲۳:۰۰');
    expect(persianDigits('1.5')).toBe('۱٫۵');
  });

  it('leaves addresses, versions, codes and names of things alone', () => {
    for (const text of ['10.0.0.1', '1.2.3', 'P-1024', 'NEXA1234', 'v2', 'sha256:12'])
      expect(quantityText(text)).toBe(text);
    expect(quantityText('1,250')).toBe('۱٬۲۵۰');
  });
});

describe('names a shop typed', () => {
  it('draws the figure that carries a unit and nothing else', () => {
    expect(titleText('20,000 تومان اعتبار')).toBe('۲۰٬۰۰۰ تومان اعتبار');
    expect(titleText('3 روز اضافه')).toBe('۳ روز اضافه');
    expect(titleText('سه‌ماهه 150 گیگ')).toBe('سه‌ماهه ۱۵۰ گیگ');
    expect(titleText('Office 365')).toBe('Office 365');
    expect(titleText('سرور de-2')).toBe('سرور de-2');
  });
});

describe('what is typed or taken out', () => {
  it('rejects broken groups and non-integers before comparing counts', () => {
    for (const text of [
      '۱۲٬۵',
      '1,2,5',
      '۱ ۲۵',
      '1 250',
      '',
      '   ',
      '12.5',
      '۱۲٫۵',
      '+125',
      '1e2',
      '1,000٬000',
      ',125',
      '125,',
      '1\t25',
    ]) {
      expect(typedFigure(text), text).toBeNull();
    }
    expect(typedFigure('١٬٢٣٤٬٥٦٧')).toBe('1234567');
  });

  it('recognises units before punctuation without rewriting versions or codes', () => {
    expect(titleText('30 گیگ، 30 روزه')).toBe('۳۰ گیگ، ۳۰ روزه');
    expect(titleText('20,000 تومان، 3 روز اضافه')).toBe('۲۰٬۰۰۰ تومان، ۳ روز اضافه');
    expect(titleText('1.2.3 روز، A-1 گیگ، 3 روزنامه، 2 روز؛4 ساعت؟')).toBe(
      '1.2.3 روز، A-1 گیگ، 3 روزنامه، ۲ روز؛۴ ساعت؟',
    );
  });

  it('reads a typed count in either digits, grouped or not', () => {
    for (const typed of ['1250', '1,250', '۱۲۵۰', '۱٬۲۵۰', ' ١٢٥٠ '])
      expect(typedFigure(typed)).toBe('1250');
    expect(latinDigits('۱۴۰۵')).toBe('1405');
  });

  it('sends a typed count as the number it was read as, in every confirmation', () => {
    for (const typed of ['1250', '1,250', '۱۲۵۰', '۱٬۲۵۰', ' ۱٬۲۵۰ '])
      expect(Number(typedFigure(typed))).toBe(1250);
    // A drawn figure goes through `typedFigure` in the payload as it does in the gate: `Number`
    // alone reads it as NaN, which JSON sends as null.
    const pages = resolve('apps/web/src/pages');
    for (const file of readdirSync(pages, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.tsx')) continue;
      expect(readFileSync(join(pages, file), 'utf8'), file).not.toMatch(
        /Number\(typed(?:\.trim\(\))?\)/u,
      );
    }
  });

  it('keeps the marks of a typed date, and gives a copied line back in Latin digits', () => {
    expect(digitShapes('1405.06.11')).toBe('۱۴۰۵.۰۶.۱۱');
    expect(latinFigures('۱٬۲۵۰٫۵ تومان، ۳۰٪')).toBe('1,250.5 تومان، 30%');
  });

  it('writes exports in Latin digits', () => {
    expect(timestampForExport('2026-10-06T16:00:00.000Z')).toMatch(/1405\/07\/14 16:00/u);
  });
});

describe('rendered DOM', () => {
  it('draws the freshness line and the Jalali date field', () => {
    render(
      <ListFreshness
        query={{
          dataUpdatedAt: Date.UTC(2026, 5, 1, 12, 0, 5),
          isFetching: false,
          refetch: vi.fn(),
        }}
      />,
    );
    const text = screen.getByTestId('list-read-at').textContent ?? '';
    expect(text).toMatch(/[۰-۹]/u);
    expect(text).not.toMatch(LATIN);
    render(
      <DateField id="d" mode="datetime" value="2026-10-16T23:34" onChange={() => undefined} />,
    );
    fireEvent.click(document.getElementById('d') as HTMLElement);
    expect(document.body.textContent).toMatch(/۱۴۰۵/u);
    // The Gregorian line under the calendar is the raw value the field sends, so it stays Latin.
    const drawn = (document.body.textContent ?? '').replace('2026-10-16 23:34', '');
    expect(drawn).not.toMatch(LATIN);
  });
});

describe('styles', () => {
  it('has no stylistic set that redraws digits: the digit is in the text itself', () => {
    const base = readFileSync(resolve('apps/web/src/styles/base.css'), 'utf8');
    expect(base).not.toMatch(/ss01/u);
    expect(base).not.toMatch(/font-feature-settings/u);
  });
});
