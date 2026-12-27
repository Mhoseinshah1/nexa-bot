import { t } from '../i18n/web.fa';
import { Icon } from './icons';

/** A search box over rows already on the page. Lists the server searches use `ListSearchBox`. */
export function SearchField({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="lc-input">
      <span className="lc-go">
        <Icon name="search" size={15} />
      </span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || value === '') return;
          // The first Escape empties the box; the next one may close the window around it.
          event.preventDefault();
          event.stopPropagation();
          onChange('');
        }}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
      />
      {value !== '' && (
        <button
          type="button"
          className="lc-query-x"
          onClick={() => onChange('')}
          aria-label={t('web.search_clear')}
        >
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
