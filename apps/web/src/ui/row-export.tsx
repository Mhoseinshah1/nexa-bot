import { buildXlsx, XLSX_TYPE } from './xlsx';
import { useRoute } from '../router';
import { Sheet } from './sheet';
import { ToolSlot } from '../workspace';
import { Icon } from './icons';
import { useMemo, useState } from 'react';
import { t } from '../i18n/web.fa';
import { formatNumber } from '../format';
import { Button, Checkbox, type Column } from './kit';
import { SelectionBar } from './redesign';

/**
 * R12 F3 item 8: row selection and a CSV export on the users, orders and payments lists.
 *
 * What it is: the rows the operator has ALREADY been shown, the ones they ticked, written as a
 * CSV in the browser. So it is permission-checked by construction — the rows came from a list
 * the server only answered because the viewer holds its `*.view` permission, the export is drawn
 * only while that list is readable (`allowed`), and it carries exactly the fields the list's
 * columns show (each page names them) — no secret, and no PII the list did not already print.
 * It is capped: at most `CSV_EXPORT_MAX_ROWS` rows leave in one file.
 *
 * What it is not: an export of the whole filtered list. That would be a server operation with a
 * counted preview, an audit row and its own permission; it is recorded in the round's open
 * questions and not built here.
 */
export const CSV_EXPORT_MAX_ROWS = 200;

export interface ExportColumn<T> {
  readonly header: string;
  /** The cell's text — what the list's column prints, as plain text. */
  readonly value: (row: T) => string;
}

/**
 * One CSV cell: quoted when it holds a comma, quote or line break, and defanged when a
 * spreadsheet would read it as a formula (`= + - @`, tab or carriage return) — a customer's
 * display name is attacker-controlled text that an operator opens in Excel.
 */
export function csvCell(value: string): string {
  const defanged = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(defanged) ? `"${defanged.replaceAll('"', '""')}"` : defanged;
}

export function toCsv<T>(rows: readonly T[], columns: readonly ExportColumn<T>[]): string {
  const lines = [
    columns.map((column) => csvCell(column.header)).join(','),
    ...rows.map((row) => columns.map((column) => csvCell(column.value(row))).join(',')),
  ];
  // A BOM so Excel reads the Persian as UTF-8; CRLF as RFC 4180 writes it.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface RowSelection<T> {
  readonly selected: ReadonlySet<string>;
  readonly rows: readonly T[];
  readonly chosen: readonly T[];
  toggle(key: string): void;
  /** Ticks every row of the page (up to the cap), or clears them when all are ticked. */
  toggleAll(): void;
  clear(): void;
}

/** The ticked rows of the CURRENT page: a page turn forgets the ticks of rows no longer shown. */
export function useRowSelection<T>(rows: readonly T[], keyOf: (row: T) => string): RowSelection<T> {
  const [raw, setRaw] = useState<ReadonlySet<string>>(new Set());
  const shown = useMemo(() => new Set(rows.map(keyOf)), [rows, keyOf]);
  const selected = useMemo(() => new Set([...raw].filter((key) => shown.has(key))), [raw, shown]);
  return {
    selected,
    rows,
    chosen: rows.filter((row) => selected.has(keyOf(row))).slice(0, CSV_EXPORT_MAX_ROWS),
    toggle: (key) =>
      setRaw((current) => {
        const next = new Set([...current].filter((one) => shown.has(one)));
        if (next.has(key)) next.delete(key);
        else if (next.size < CSV_EXPORT_MAX_ROWS) next.add(key);
        return next;
      }),
    toggleAll: () =>
      setRaw(() =>
        selected.size === Math.min(rows.length, CSV_EXPORT_MAX_ROWS)
          ? new Set()
          : new Set(rows.slice(0, CSV_EXPORT_MAX_ROWS).map(keyOf)),
      ),
    clear: () => setRaw(new Set()),
  };
}

/** The row's tick, drawn as the list's last column so the first column stays the row's title. */
export function selectColumn<T>(selection: RowSelection<T>, keyOf: (row: T) => string): Column<T> {
  return {
    key: 'select',
    header: t('web.export_select'),
    render: (row) => {
      const key = keyOf(row);
      return (
        <label className="export-row-target">
          <input
            type="checkbox"
            aria-label={t('web.export_select_row')}
            checked={selection.selected.has(key)}
            onChange={() => selection.toggle(key)}
          />
        </label>
      );
    },
  };
}

/** Starts the browser's download of `text` as a UTF-8 CSV file. */
export function downloadCsv(filename: string, text: string): void {
  downloadFile(filename, new Blob([text], { type: 'text/csv;charset=utf-8' }));
}

function downloadFile(filename: string, file: Blob) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * The selection of a selectable list (redesign PR-2): a select-the-page tick above the rows, and
 * the selection bar — count, the CSV export, the cap, clear — only while rows are ticked. Not
 * drawn at all unless the list is readable (`allowed`) and has rows.
 */
export function RowExportBar<T>({
  selection,
  columns,
  filename,
  allowed,
}: {
  selection: RowSelection<T>;
  columns: readonly ExportColumn<T>[];
  /** The file's name without its extension. */
  filename: string;
  /** The list's own view permission, held — the same gate that lets the list answer at all. */
  allowed: boolean;
}) {
  if (!allowed || selection.rows.length === 0) return null;
  const count = selection.chosen.length;
  return (
    <div className="row-export-bar" role="group" aria-label={t('web.export_bar')}>
      <label className="check">
        <input
          type="checkbox"
          checked={count > 0 && count === Math.min(selection.rows.length, CSV_EXPORT_MAX_ROWS)}
          onChange={selection.toggleAll}
        />
        <span>{t('web.export_select_all')}</span>
      </label>
      <SelectionBar count={count} onClear={selection.clear}>
        <Button
          size="sm"
          onClick={() => downloadCsv(`${filename}.csv`, toCsv(selection.chosen, columns))}
        >
          {t('web.export_csv')}
        </Button>
        <span className="muted small">
          {t('web.export_cap')} {formatNumber(CSV_EXPORT_MAX_ROWS)}
        </span>
      </SelectionBar>
    </div>
  );
}

/**
 * The demo's export row (demo parity, PR-1): ALWAYS drawn above a list with rows — the
 * select-the-page tick, «انتخاب‌شده: N», «خروجی CSV» and the cap — not only once rows are
 * ticked. There is no export endpoint, so the file is built in the browser from rows the list
 * already loaded under its current filters: the ticked rows when any are ticked, otherwise the
 * rows of the page on screen (still capped). Permission-checked by construction, as above.
 */
export function ListExportBar<T>({
  selection,
  columns,
  filename,
  allowed,
  selectAllLabel,
  excel = false,
}: {
  excel?: boolean;
  selection: RowSelection<T>;
  columns: readonly ExportColumn<T>[];
  /** The file's name without its extension. */
  filename: string;
  /** The list's own view permission, held. */
  allowed: boolean;
  /** Overrides the default select-the-page label. */
  selectAllLabel?: string;
}) {
  const { path } = useRoute();
  const [dialog, open] = useState(false);
  if (!allowed || selection.rows.length === 0) return null;
  const count = selection.chosen.length;
  const exported = count > 0 ? selection.chosen : selection.rows.slice(0, CSV_EXPORT_MAX_ROWS);
  // Same authorised page/selection and column values as CSV. Keep each cell
  // an inline string, including money and tracking codes with leading zeros.
  const workbook = excel && (
    <Button
      size="sm"
      onClick={() => {
        const rows = [
          columns.map((column) => column.header),
          ...exported.map((row) => columns.map((column) => column.value(row))),
        ];
        downloadFile(
          filename + '.xlsx',
          new Blob([buildXlsx(filename, rows)], { type: XLSX_TYPE }),
        );
        open(false);
      }}
    >
      {t('web.report_export_xlsx')}
    </Button>
  );
  if (['/users', '/orders', '/payments'].includes(path)) {
    const download = () => downloadCsv(filename + '.csv', toCsv(exported, columns));
    return (
      <>
        <ToolSlot slot="export">
          <button
            type="button"
            className="lc-tool lc-export"
            onClick={() => open(true)}
            title={t('web.export_csv')}
            aria-label={t('web.export_csv')}
          >
            <Icon name="download" size={16} />
          </button>
        </ToolSlot>
        {count > 0 && (
          <div className="lc-chosen" role="group">
            <label>
              <input
                type="checkbox"
                checked={count === Math.min(CSV_EXPORT_MAX_ROWS, selection.rows.length)}
                onChange={() => selection.toggleAll()}
              />
              {t('web.export_select_page')}
            </label>
            <span aria-live="polite">
              {t('web.export_rows_chosen').replace('{n}', formatNumber(count))}
            </span>
            <button type="button" className="btn sm" onClick={download}>
              {t('web.export_csv')}
            </button>
            <button
              type="button"
              aria-label={t('web.kit_selection_clear')}
              className="btn ghost icon sm"
              onClick={selection.clear}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        )}
        {dialog && (
          <Sheet title={t('web.export_csv')} close={() => open(false)}>
            <p>
              {t(count > 0 ? 'web.export_chosen_rows' : 'web.export_page_rows').replace(
                '{n}',
                formatNumber(exported.length),
              )}
            </p>
            <p className="muted small">
              {t('web.export_limits').replace('{n}', formatNumber(CSV_EXPORT_MAX_ROWS))}
            </p>
            <div className="ws-foot">
              {workbook}
              <button className="btn ghost" type="button" onClick={() => open(false)}>
                {t('web.word_cancel')}
              </button>
              <button
                className="btn primary"
                type="button"
                onClick={() => {
                  download();
                  open(false);
                }}
              >
                {t('web.export_download')}
              </button>
            </div>
          </Sheet>
        )}
      </>
    );
  }
  return (
    <div className="list-export-bar" role="group" aria-label={t('web.export_bar')}>
      <Checkbox
        checked={count > 0 && count === Math.min(selection.rows.length, CSV_EXPORT_MAX_ROWS)}
        onChange={() => selection.toggleAll()}
        label={selectAllLabel ?? t('web.export_select_all')}
      />
      <span className="muted small num" aria-live="polite">
        {t('web.export_selected').replace('{n}', formatNumber(count))}
      </span>
      {workbook}
      <Button size="sm" onClick={() => downloadCsv(`${filename}.csv`, toCsv(exported, columns))}>
        {t('web.export_csv')}
      </Button>
      <span className="muted small">
        {t('web.export_cap')} {formatNumber(CSV_EXPORT_MAX_ROWS)}
      </span>
      {count > 0 && (
        <Button variant="ghost" size="sm" onClick={selection.clear}>
          {t('web.kit_selection_clear')}
        </Button>
      )}
    </div>
  );
}
