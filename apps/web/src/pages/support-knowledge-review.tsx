import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SupportKnowledgeArticleView } from '@nexa/contracts';
import { ApiError, controlSupportKnowledge } from '../api/client';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Disclosure, Drawer } from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { messageFor } from './settings';

const automationLabel = {
  AUTOMATIC: 'web.sk_automation_auto',
  HUMAN_REVIEW: 'web.sk_automation_human',
  OPERATOR_ONLY: 'web.sk_automation_operator',
} as const;

type Result =
  | { readonly article: SupportKnowledgeArticleView; readonly ok: true }
  | { readonly article: SupportKnowledgeArticleView; readonly ok: false; readonly error: unknown };

export function SupportKnowledgeReview({
  open,
  drafts,
  onClose,
}: {
  readonly open: boolean;
  readonly drafts: readonly SupportKnowledgeArticleView[];
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState<ReadonlyMap<string, number>>(new Map());
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(new Map());
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [cancelling, setCancelling] = useState(false);
  const interrupted = useRef(false);
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());
  const client = useQueryClient();
  const submission = useSubmissionKey();
  useEffect(
    () => () => {
      interrupted.current = true;
    },
    [],
  );
  const withheld = drafts.filter(({ automation, enabled }) => automation === undefined && enabled);
  const available = drafts.filter(({ id, version, automation, enabled }) => {
    const previous = results.get(id);
    return (
      (automation !== undefined || !enabled) &&
      !(previous?.ok && previous.article.version === version)
    );
  });
  const selected = available.filter(({ id, version }) => picked.get(id) === version);
  const failures = selected.filter(({ id, version }) => {
    const previous = results.get(id);
    return previous?.ok === false && previous.article.version === version;
  });
  const apply = useMutation({
    retry: false,
    mutationFn: async (
      commands: readonly { article: SupportKnowledgeArticleView; key: string }[],
    ) => {
      // One in-flight write at a time. Cancel stops before the next write, and a rate limit
      // stops the batch so the remaining drafts can be submitted after the cooldown.
      for (const { article, key } of commands) {
        if (interrupted.current) break;
        const { id, version } = article;
        const entry = `${id}:${version}`;
        keys.current.set(entry, key);
        let result: Result;
        try {
          await controlSupportKnowledge({
            id,
            action: 'publish',
            expectedVersion: version,
            idempotencyKey: key,
          });
          keys.current.delete(entry);
          result = { article, ok: true };
        } catch (error) {
          if (error instanceof ApiError && error.status < 500 && error.status !== 429) {
            keys.current.delete(entry);
          }
          result = { article, ok: false, error };
        }
        setResults((previous) => new Map(previous).set(id, result));
        setProgress((previous) => ({ ...previous, done: previous.done + 1 }));
        if (
          !result.ok &&
          result.error instanceof ApiError &&
          [401, 403, 429].includes(result.error.status)
        )
          break;
      }
    },
    onSettled: async () => {
      setConfirmed(false);
      await client.invalidateQueries({ queryKey: ['support-knowledge'] });
      running.current = false;
      setCancelling(false);
    },
  });

  function select(selection: ReadonlyMap<string, number>) {
    setConfirmed(false);
    setPicked(selection);
  }

  function publish(selection: readonly SupportKnowledgeArticleView[]) {
    if (!confirmed || selection.length === 0 || running.current) return;
    running.current = true;
    interrupted.current = false;
    setProgress({ done: 0, total: selection.length });
    const batchKey = submission.current(selection.map(({ id, version }) => ({ id, version })));
    const commands = selection.map((article) => {
      const entry = `${article.id}:${article.version}`;
      const key = keys.current.get(entry) ?? `${batchKey}:${article.id}`;
      return { article, key };
    });
    submission.settle();
    apply.mutate(commands);
  }

  return (
    <Drawer
      open={open}
      onClose={() => {
        if (!running.current) {
          setConfirmed(false);
          onClose();
        }
      }}
      title={t('web.sk_review_selected')}
    >
      <div className="stack-sm">
        <p>
          {t('web.sk_review_scope')} {formatNumber(available.length)}
          {' · '}
          {t('web.sk_review_selected_hint')} {formatNumber(selected.length)}
        </p>
        {withheld.length > 0 && (
          <Banner tone="info">
            {t('web.sk_review_legacy_withheld')} {formatNumber(withheld.length)}
          </Banner>
        )}
        <div className="button-row">
          <Button
            type="button"
            disabled={available.length === 0 || apply.isPending}
            onClick={() => select(new Map(available.map(({ id, version }) => [id, version])))}
          >
            {t('web.sk_review_select_all')}
          </Button>
          <Button
            type="button"
            disabled={picked.size === 0 || apply.isPending}
            onClick={() => select(new Map())}
          >
            {t('web.sk_review_clear')}
          </Button>
        </div>
        {available.some(({ id, version }) => picked.has(id) && picked.get(id) !== version) && (
          <Banner tone="info">{t('web.sk_review_changed')}</Banner>
        )}
        <ul>
          {available.map((article) => (
            <li key={article.id}>
              <p>
                {t(
                  article.automation === undefined
                    ? 'web.sk_review_policy_unknown'
                    : automationLabel[article.automation],
                )}
              </p>
              <Disclosure summary={article.title} size="sm">
                <p className="support-answer">{article.body}</p>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={picked.get(article.id) === article.version}
                    disabled={apply.isPending}
                    onChange={(event) => {
                      const next = new Map(picked);
                      if (event.target.checked) next.set(article.id, article.version);
                      else next.delete(article.id);
                      select(next);
                    }}
                  />
                  {t('web.sk_draft_reviewed')}
                </label>
              </Disclosure>
            </li>
          ))}
        </ul>
        {selected.length > 0 && (
          <label className="checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={apply.isPending}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {t('web.sk_review_confirm')}
          </label>
        )}
        <div className="button-row">
          <Button
            type="button"
            variant="primary"
            disabled={!confirmed || selected.length === 0 || apply.isPending}
            onClick={() => publish(selected)}
          >
            {t('web.sk_publish_reviewed')}
          </Button>
          {failures.length > 0 && (
            <Button
              type="button"
              disabled={!confirmed || apply.isPending}
              onClick={() => publish(failures)}
            >
              {t('web.sk_review_retry_failed')}
            </Button>
          )}
          {apply.isPending && (
            <Button
              type="button"
              disabled={cancelling}
              onClick={() => {
                interrupted.current = true;
                setCancelling(true);
              }}
            >
              {t('web.sk_review_cancel_remaining')}
            </Button>
          )}
        </div>
        {progress.total > 0 && (
          <p role="status">
            {t('web.sk_review_progress')} {formatNumber(progress.done)} /{' '}
            {formatNumber(progress.total)}
          </p>
        )}
        {results.size > 0 && (
          <ul>
            {[...results.values()].map((result) => (
              <li key={result.article.id}>
                {result.article.title}{' '}
                {result.ok ? (
                  t('web.sk_saved')
                ) : (
                  <Banner tone="danger">
                    {drafts.some(
                      ({ id, version }) =>
                        id === result.article.id && version !== result.article.version,
                    ) && <span>{t('web.sk_review_previous_version')} </span>}
                    {messageFor(result.error)} <ErrorRef error={result.error} />
                  </Banner>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Drawer>
  );
}
