import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SupportKnowledgeArticleView } from '@nexa/contracts';
import { controlSupportKnowledge } from '../api/client';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Drawer } from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { messageFor } from './settings';

export function SupportKnowledgeReview({
  drafts,
  onClose,
}: {
  readonly drafts: readonly SupportKnowledgeArticleView[];
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState<readonly SupportKnowledgeArticleView[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const apply = useMutation({
    mutationFn: async (articles: readonly SupportKnowledgeArticleView[]) => {
      const key = submission.current(articles.map(({ id, version }) => ({ id, version })));
      const results: { id: string; title: string; error?: unknown }[] = [];
      for (const { id, title, version } of articles) {
        try {
          await controlSupportKnowledge({
            id,
            action: 'publish',
            expectedVersion: version,
            idempotencyKey: `${key}:${id}`,
          });
          results.push({ id, title });
        } catch (error) {
          results.push({ id, title, error });
        }
      }
      return results;
    },
    onSuccess: () => {
      submission.settle();
      setPicked([]);
      setConfirmed(false);
      void client.invalidateQueries({ queryKey: ['support-knowledge'] });
    },
  });
  return (
    <Drawer open onClose={onClose} title={t('web.sk_review_selected')}>
      <div className="stack-sm">
        <p>
          {t('web.sk_review_selected_hint')} {formatNumber(picked.length)}
        </p>
        <ul>
          {drafts.map((article) => {
            const checked = picked.some(({ id }) => id === article.id);
            return (
              <li key={article.id}>
                <details>
                  <summary>{article.title}</summary>
                  <p className="support-answer">{article.body}</p>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={apply.isPending || (!checked && picked.length >= 20)}
                      onChange={(event) => {
                        setConfirmed(false);
                        setPicked(
                          event.target.checked
                            ? [...picked, article]
                            : picked.filter(({ id }) => id !== article.id),
                        );
                      }}
                    />
                    {t('web.sk_draft_reviewed')}
                  </label>
                </details>
              </li>
            );
          })}
        </ul>
        {picked.length > 0 && (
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
        <Button
          type="button"
          variant="primary"
          disabled={!confirmed || picked.length === 0 || apply.isPending}
          onClick={() => apply.mutate(picked)}
        >
          {t('web.sk_publish_reviewed')}
        </Button>
        {apply.data !== undefined && (
          <ul>
            {apply.data.map(({ id, title, error }) => (
              <li key={id}>
                {title}{' '}
                {error === undefined ? (
                  t('web.sk_saved')
                ) : (
                  <Banner tone="danger">
                    {messageFor(error)} <ErrorRef error={error} />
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
