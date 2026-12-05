import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  SUPPORT_KNOWLEDGE_CATEGORIES,
  SUPPORT_KNOWLEDGE_IMPORT_BATCH,
  SUPPORT_KNOWLEDGE_PACKAGE_BYTES,
  portableKnowledgeImportSchema,
  type PortableKnowledgeImportResult,
  type PortableKnowledgeStatus,
  type SupportKnowledgeArticleView,
  type SupportKnowledgeArticleState,
  type SupportKnowledgeCategory,
} from '@nexa/contracts';
import {
  commitKnowledgeImport,
  exportSupportKnowledge,
  previewKnowledgeImport,
} from '../api/client';
import { formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Drawer, Field } from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { messageFor } from './settings';

const LABEL: Record<PortableKnowledgeStatus, WebKey> = {
  NEW: 'web.sk_import_new',
  UNCHANGED: 'web.sk_import_unchanged',
  DUPLICATE: 'web.sk_import_duplicate',
  CONFLICT: 'web.sk_import_conflict',
  INVALID: 'web.sk_import_invalid',
  IMPORTED: 'web.sk_import_created',
  LIMIT: 'web.sk_import_limit',
};

interface Props {
  readonly mode: 'import' | 'export';
  readonly exportState?: SupportKnowledgeArticleState | undefined;
  readonly articles?: readonly SupportKnowledgeArticleView[] | undefined;
  readonly categories: Readonly<Record<SupportKnowledgeCategory, WebKey>>;
  readonly onClose: () => void;
}

export function SupportKnowledgeTransfer({
  mode,
  exportState,
  articles,
  categories,
  onClose,
}: Props) {
  const [text, setText] = useState('');
  const [fileError, setFileError] = useState(false);
  const [rowSelection, setRowSelection] = useState<readonly number[]>([]);
  const [category, setCategory] = useState<SupportKnowledgeCategory | undefined>();
  const [exportIds, setExportIds] = useState<readonly string[]>([]);
  const fileRead = useRef(0);
  const [review, setReview] = useState<{
    document: unknown;
    result: PortableKnowledgeImportResult;
  }>();
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const preview = useMutation({
    mutationFn: previewKnowledgeImport,
    onSuccess: (result, document) => {
      setReview({ document, result });
      setRowSelection(
        result.rows
          .filter(({ status }) => status === 'NEW')
          .slice(0, SUPPORT_KNOWLEDGE_IMPORT_BATCH)
          .map(({ row }) => row),
      );
    },
  });
  const commit = useMutation({
    mutationFn: commitKnowledgeImport,
    onSuccess: (result) => {
      submission.settle();
      setReview(undefined);
      setRowSelection([]);
      void client.invalidateQueries({ queryKey: ['support-knowledge'] });
      return result;
    },
    onError: (error) => submission.settleOn(error),
  });
  const exportJson = useMutation({
    mutationFn: () =>
      exportSupportKnowledge({
        state: exportState,
        category,
        ...(exportIds.length === 0 ? {} : { ids: exportIds }),
      }),
    onSuccess: (document) => {
      const file = new Blob([JSON.stringify(document, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(file);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = 'nexa-support-knowledge.json';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    },
  });
  const busy = preview.isPending || commit.isPending || exportJson.isPending;
  const error = preview.error ?? commit.error ?? exportJson.error;
  const rows = review?.result.rows ?? commit.data?.rows ?? [];
  const exportRows = articles?.filter(
    (article) => category === undefined || article.category === category,
  );
  function updateText(next: string) {
    fileRead.current += 1;
    setText(next);
    setReview(undefined);
    setRowSelection([]);
    preview.reset();
    commit.reset();
    setFileError(false);
  }
  function previewText() {
    try {
      if (new Blob([text]).size > SUPPORT_KNOWLEDGE_PACKAGE_BYTES) {
        setFileError(true);
        return;
      }
      const document: unknown = JSON.parse(text.replace(/^\uFEFF/u, ''));
      const parsed = portableKnowledgeImportSchema.safeParse(document);
      if (!parsed.success) {
        setFileError(true);
        return;
      }
      commit.reset();
      preview.mutate(parsed.data);
    } catch {
      setFileError(true);
    }
  }
  return (
    <Drawer
      open
      onClose={onClose}
      title={t(mode === 'import' ? 'web.sk_import_json' : 'web.sk_export_json')}
    >
      {error !== null && (
        <Banner tone="danger">
          {messageFor(error)} <ErrorRef error={error} />
        </Banner>
      )}
      {fileError && <Banner tone="danger">{t('web.sk_import_bad_file')}</Banner>}
      {mode === 'export' ? (
        <div className="stack-sm">
          <Field label={t('web.sk_field_category')} htmlFor="kb-export-category">
            <select
              id="kb-export-category"
              value={category ?? ''}
              onChange={(event) => {
                setExportIds([]);
                setCategory(
                  SUPPORT_KNOWLEDGE_CATEGORIES.find((value) => value === event.target.value),
                );
              }}
            >
              <option value="">{t('web.users_filter_all')}</option>
              {SUPPORT_KNOWLEDGE_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {t(categories[value])}
                </option>
              ))}
            </select>
          </Field>
          {exportRows !== undefined && exportRows.length > 0 && (
            <details>
              <summary>
                {t('web.sk_export_select')} ({formatNumber(exportIds.length)})
              </summary>
              <p className="muted small">{t('web.sk_export_select_hint')}</p>
              <ul>
                {exportRows.map(({ id, title }) => (
                  <li key={id}>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={exportIds.includes(id)}
                        onChange={(event) =>
                          setExportIds((ids) =>
                            event.target.checked
                              ? [...ids, id]
                              : ids.filter((value) => value !== id),
                          )
                        }
                      />
                      {title}
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <Button type="button" disabled={busy} onClick={() => exportJson.mutate()}>
            {t('web.sk_export_json')}
          </Button>
        </div>
      ) : (
        <div className="stack-sm">
          <Field label={t('web.sk_import_file')} htmlFor="kb-json-file">
            <input
              id="kb-json-file"
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file === undefined) return;
                updateText('');
                if (file.size > SUPPORT_KNOWLEDGE_PACKAGE_BYTES) {
                  setFileError(true);
                  return;
                }
                const read = fileRead.current;
                void file
                  .arrayBuffer()
                  .then((bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes))
                  .then(
                    (value) => {
                      if (read === fileRead.current) updateText(value);
                    },
                    () => {
                      if (read === fileRead.current) setFileError(true);
                    },
                  );
              }}
            />
          </Field>
          <Field label={t('web.sk_import_json')} htmlFor="kb-json-text">
            <textarea
              id="kb-json-text"
              dir="ltr"
              rows={6}
              disabled={busy}
              value={text}
              onChange={(event) => updateText(event.target.value)}
            />
          </Field>
          <Button type="button" disabled={busy || text.trim() === ''} onClick={previewText}>
            {t('web.sk_import_preview')}
          </Button>
          {rows.length > 0 && (
            <>
              <p className="muted small">
                {Object.entries(LABEL).map(([status, label]) => {
                  const count = rows.filter((row) => row.status === status).length;
                  return count === 0 ? null : (
                    <span key={status}>
                      {t(label)} {formatNumber(count)}
                      {' · '}
                    </span>
                  );
                })}
              </p>
              <ul>
                {rows.map((entry) => (
                  <li key={entry.row}>
                    <label>
                      {review !== undefined &&
                        (entry.status === 'NEW' || entry.expectedVersion !== undefined) && (
                          <input
                            type="checkbox"
                            checked={rowSelection.includes(entry.row)}
                            disabled={
                              busy ||
                              (!rowSelection.includes(entry.row) &&
                                rowSelection.length >= SUPPORT_KNOWLEDGE_IMPORT_BATCH)
                            }
                            onChange={(event) =>
                              setRowSelection(
                                event.target.checked
                                  ? [...rowSelection, entry.row]
                                  : rowSelection.filter((row) => row !== entry.row),
                              )
                            }
                          />
                        )}
                      {formatNumber(entry.row + 1)}. {entry.title} {t(LABEL[entry.status])}
                      {entry.status === 'CONFLICT' &&
                        entry.expectedVersion !== undefined &&
                        t('web.sk_import_replacement')}
                      {entry.fields?.length ? (
                        <>
                          {' '}
                          <bdi>{entry.fields.join(', ')}</bdi>
                        </>
                      ) : null}
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          {review !== undefined && (
            <Button
              type="button"
              variant="primary"
              disabled={busy || rowSelection.length === 0}
              onClick={() => {
                const replacements = review.result.rows.flatMap((entry) =>
                  rowSelection.includes(entry.row) &&
                  entry.status === 'CONFLICT' &&
                  entry.articleId !== undefined &&
                  entry.expectedVersion !== undefined
                    ? [
                        {
                          row: entry.row,
                          articleId: entry.articleId,
                          expectedVersion: entry.expectedVersion,
                        },
                      ]
                    : [],
                );
                const payload = { document: review.document, rows: rowSelection, replacements };
                commit.mutate({ ...payload, idempotencyKey: submission.current(payload) });
              }}
            >
              {t('web.sk_import_commit')}
            </Button>
          )}
        </div>
      )}
    </Drawer>
  );
}
