import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SupportAiHandoffLabelRequest, SupportAiHandoffQuality } from '@nexa/contracts';
import { ApiError, labelSupportAiHandoff } from '../api/client';
import { errorText } from '../error-text';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Badge, useToast } from '../ui/kit';

const sourceLabels: Readonly<Record<SupportAiHandoffQuality['source'], WebKey>> = {
  MANDATORY: 'web.sa_handoff_mandatory',
  BUDGET_FALLBACK: 'web.sa_handoff_budget',
  PROVIDER_FALLBACK: 'web.sa_handoff_provider',
  TRANSPORT_FALLBACK: 'web.sa_handoff_transport',
  OPERATOR: 'web.sa_handoff_unlabelled',
};

const operatorLabels = {
  CORRECT_HANDOFF: 'web.sa_handoff_correct',
  UNNECESSARY_HANDOFF: 'web.sa_handoff_unnecessary',
} as const;

export function SupportHandoffQuality({
  id,
  channel,
  view,
  mayLabel,
  threadId,
}: {
  id: string;
  channel: SupportAiHandoffLabelRequest['channel'];
  view: SupportAiHandoffQuality;
  mayLabel: boolean;
  threadId: string;
}) {
  const submission = useSubmissionKey();
  const query = useQueryClient();
  const toast = useToast();
  const threadKey = [channel === 'BUSINESS' ? 'business-chat' : 'ticket', threadId];
  const refresh = () => void query.invalidateQueries({ queryKey: threadKey });
  const mutation = useMutation({
    mutationFn: (command: SupportAiHandoffLabelRequest) => labelSupportAiHandoff(id, command),
    onSuccess: () => {
      submission.settle();
      refresh();
      void query.invalidateQueries({ queryKey: ['support-analytics'] });
    },
    onError: (error) => {
      submission.settleOn(error, { onConflict: refresh });
      toast({
        tone: 'danger',
        message: error instanceof ApiError ? errorText(error) : t('web.sa_handoff_label_failed'),
        error,
      });
    },
  });
  const currentLabel =
    view.source === 'OPERATOR' && view.label !== null
      ? operatorLabels[view.label]
      : sourceLabels[view.source];
  return (
    <>
      <Badge tone="neutral">{t(currentLabel)}</Badge>
      {mayLabel && view.source === 'OPERATOR' && (
        <div className="form-actions">
          {(['CORRECT_HANDOFF', 'UNNECESSARY_HANDOFF'] as const).map((label) => (
            <button
              key={label}
              type="button"
              className="btn sm"
              aria-pressed={label === view.label}
              disabled={mutation.isPending || label === view.label}
              onClick={() =>
                mutation.mutate({ channel, label, idempotencyKey: submission.current(label) })
              }
            >
              {t(operatorLabels[label])}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
