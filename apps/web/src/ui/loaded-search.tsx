import { useState } from 'react';
import { Icon } from './icons';
import { t } from '../i18n/web.fa';

function normal(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u06f0-\u06f9]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replaceAll('\u064a', '\u06cc')
    .replaceAll('\u0643', '\u06a9')
    .replace(/[\s\u200c]/gu, '');
}

/** Match only the loaded slice. Keep cursor navigation intact even for zero matches. */
export function useLoadedSearch<T>(
  label: string,
  rows: readonly T[],
  text: (row: T) => string,
  page: string | null,
) {
  const [query, setQuery] = useState({ page, value: '' });
  const value = query.page === page ? query.value : '';
  const needle = normal(value);
  const matches = needle === '' ? rows : rows.filter((row) => normal(text(row)).includes(needle));
  const field =
    rows.length === 0 ? undefined : (
      <label className="g3-find">
        <Icon name="search" size={16} />
        <input
          type="search"
          dir="rtl"
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(event) => setQuery({ page, value: event.target.value })}
        />
      </label>
    );
  const empty =
    matches.length === 0 && rows.length > 0 ? (
      <p className="g3-empty muted" role="status">
        {t('web.g3_no_match')}
      </p>
    ) : null;
  return { field, matches, empty };
}
