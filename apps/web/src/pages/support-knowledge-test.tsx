import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { KNOWLEDGE_PLATFORMS, type SupportKnowledgeArticleView } from '@nexa/contracts';
import { previewKnowledgeMatches, runSupportTestConsole } from '../api/client';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Drawer, Field } from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { messageFor } from './settings';
import { ConsoleResult } from './support-ai-console';

export function SupportKnowledgeTest({
  drafts,
  mayRunModel,
  onClose,
}: {
  readonly drafts: readonly SupportKnowledgeArticleView[];
  readonly mayRunModel: boolean;
  readonly onClose: () => void;
}) {
  const [question, setQuestion] = useState('');
  const [platform, setPlatform] = useState<(typeof KNOWLEDGE_PLATFORMS)[number]>();
  const [draftIds, setDraftIds] = useState<readonly string[]>([]);
  const submission = useSubmissionKey();
  const inputs = {
    question: question.trim(),
    draftIds,
    ...(platform === undefined ? {} : { platform }),
  };
  const retrieval = useMutation({ mutationFn: previewKnowledgeMatches });
  const paid = useMutation({
    mutationFn: (command: typeof inputs) =>
      runSupportTestConsole({
        ...command,
        customerId: null,
        idempotencyKey: submission.current(command),
      }),
    onSuccess: () => submission.settle(),
    onError: (error) => submission.settleOn(error),
  });
  const busy = retrieval.isPending || paid.isPending;
  const error = retrieval.error ?? paid.error;
  return (
    <Drawer open onClose={onClose} title={t('web.saic_title')}>
      <div className="stack-sm">
        <Banner tone="info" slim>
          {t('web.saic_sends_nothing')}
        </Banner>
        <Field label={t('web.saic_question')} htmlFor="kb-test-question">
          <textarea
            id="kb-test-question"
            rows={3}
            maxLength={1000}
            value={question}
            disabled={busy}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </Field>
        <Field label={t('web.sk_test_platform')} htmlFor="kb-test-platform">
          <select
            id="kb-test-platform"
            value={platform ?? ''}
            disabled={busy}
            onChange={(event) =>
              setPlatform(KNOWLEDGE_PLATFORMS.find((item) => item === event.target.value))
            }
          >
            <option value="">{t('web.users_filter_all')}</option>
            {KNOWLEDGE_PLATFORMS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </Field>
        {drafts.length > 0 && (
          <Field label={t('web.sk_test_drafts')} htmlFor="kb-test-drafts">
            <select
              id="kb-test-drafts"
              multiple
              value={[...draftIds]}
              disabled={busy}
              onChange={(event) =>
                setDraftIds(
                  Array.from(event.target.selectedOptions, ({ value }) => value).slice(0, 5),
                )
              }
            >
              {drafts.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="form-actions">
          <Button
            type="button"
            disabled={busy || inputs.question === ''}
            onClick={() => retrieval.mutate(inputs)}
          >
            {t('web.sk_test_matches')}
          </Button>
          {mayRunModel && (
            <Button
              type="button"
              variant="primary"
              disabled={busy || inputs.question === ''}
              onClick={() => paid.mutate(inputs)}
            >
              {t('web.sk_test_paid')}
            </Button>
          )}
        </div>
        {error !== null && (
          <Banner tone="danger">
            {messageFor(error)} <ErrorRef error={error} />
          </Banner>
        )}
        {retrieval.data !== undefined && (
          <>
            <p className="muted small">
              {t('web.sk_test_candidates')} {formatNumber(retrieval.data.available)} ·{' '}
              {formatNumber(retrieval.data.elapsedMs)} ms
            </p>
            {retrieval.data.matches.length === 0 && <p>{t('web.sk_test_none')}</p>}
            <ul>
              {retrieval.data.matches.map((match, index) => (
                <li key={index}>
                  <bdi>{match.reference}</bdi> · {match.title} ·{' '}
                  {t(
                    match.reason === 'EXACT_SIGNATURE'
                      ? 'web.sk_test_exact'
                      : 'web.sk_test_weighted',
                  )}{' '}
                  ·{' '}
                  {t(
                    match.automation === 'AUTOMATIC'
                      ? 'web.sk_automation_auto'
                      : match.automation === 'OPERATOR_ONLY'
                        ? 'web.sk_automation_operator'
                        : 'web.sk_automation_human',
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {paid.data !== undefined && (
          <>
            <ConsoleResult result={paid.data} />
            {paid.data.elapsedMs !== undefined && <p>{formatNumber(paid.data.elapsedMs)} ms</p>}
          </>
        )}
      </div>
    </Drawer>
  );
}
