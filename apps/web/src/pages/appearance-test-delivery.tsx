import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  appearanceDeliveryPreviewSchema,
  type AppearanceDeliveryPreview,
  type AppearanceTestOutcome,
} from '@nexa/contracts';
import { deliverAppearancePreview, fetchAppearance, fetchSession } from '../api/client';
import { queryState } from '../view-state';
import { t, type WebKey } from '../i18n/web.fa';
import { Banner, Button, Disclosure, ErrorRef } from '../ui/kit';
import { useSubmissionKey } from '../submission-key';

const OUTCOME: Readonly<Record<AppearanceTestOutcome, WebKey>> = {
  SENT: 'web.appearance_usage_sent',
  REJECTED: 'web.appearance_usage_refused',
  UNREACHABLE: 'web.appearance_usage_unreachable',
  RATE_LIMITED: 'web.appearance_usage_rate_limited',
};

interface DeliveryProps {
  readonly preview: AppearanceDeliveryPreview;
  readonly previewForBot?: (botId: string) => AppearanceDeliveryPreview;
}

export function AppearanceTestDelivery(props: DeliveryProps) {
  const session = useQuery({ queryKey: ['session'], queryFn: fetchSession, enabled: false });
  if (
    !session.data?.permissions.includes('settings.view') ||
    !session.data.permissions.includes('settings.edit') ||
    !session.data.appearanceReviewSession
  )
    return null;
  return (
    <Deliver
      key={session.data.appearanceReviewSession}
      {...props}
      session={session.data.appearanceReviewSession}
    />
  );
}

function Deliver({
  preview,
  previewForBot,
  session,
}: DeliveryProps & { readonly session: string }) {
  const [open, setOpen] = useState(false);
  const [bot, setBot] = useState('');
  const [ordinary, setOrdinary] = useState(false);
  const [caption, setCaption] = useState(preview.kind === 'template' && preview.caption === true);
  const submission = useSubmissionKey();
  const bots = useQuery({ queryKey: ['appearance'], queryFn: fetchAppearance, enabled: open });
  const delivery = useMutation({
    mutationFn: deliverAppearancePreview,
    onSuccess: () => submission.settle(),
    onError: (error) => submission.settleOn(error),
  });
  const selectedPreview = bot === '' ? preview : (previewForBot?.(bot) ?? preview);
  const candidate = appearanceDeliveryPreviewSchema.safeParse(
    selectedPreview.kind === 'template' ? { ...selectedPreview, caption } : selectedPreview,
  );
  const botState = queryState(bots);
  const active =
    botState === 'ready' ? (bots.data?.bots.filter(({ status }) => status === 'ACTIVE') ?? []) : [];
  const allowed =
    candidate.success &&
    bots.data?.operatorTelegramBound === true &&
    active.some(({ id }) => id === bot);
  return (
    <Disclosure size="sm" summary={t('web.appearance_usage_test')} onToggle={setOpen}>
      {open && (
        <div className="stack">
          <p className="muted small">{t('web.appearance_usage_test_note')}</p>
          {botState === 'error' && <ErrorRef error={bots.error} />}
          {botState === 'loading' && <p role="status">{t('web.appearance_workbench_loading')}</p>}
          {bots.data?.operatorTelegramBound === false && (
            <Banner tone="warn">{t('web.appearance_usage_link_chat')}</Banner>
          )}
          {!candidate.success && (
            <Banner tone="warn">{t('web.appearance_usage_preview_invalid')}</Banner>
          )}
          <select
            aria-label={t('web.appearance_usage_test_bot')}
            value={bot}
            onChange={(event) => {
              setBot(event.target.value);
              delivery.reset();
            }}
          >
            <option value="">{t('web.appearance_usage_test_bot')}</option>
            {active.map(({ id, username }) => (
              <option key={id} value={id}>
                @{username}
              </option>
            ))}
          </select>
          <label className="radio">
            <input
              type="checkbox"
              checked={ordinary}
              onChange={(event) => setOrdinary(event.target.checked)}
            />
            {t('web.appearance_ordinary_preview')}
          </label>
          {preview.kind === 'template' && (
            <label className="radio">
              <input
                type="checkbox"
                checked={caption}
                onChange={(event) => setCaption(event.target.checked)}
              />
              {t('web.appearance_usage_caption')}
            </label>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!allowed || delivery.isPending}
            onClick={() => {
              if (!candidate.success || !allowed) return;
              const input = { botInstanceId: bot, ordinary, preview: candidate.data };
              delivery.mutate({
                ...input,
                idempotencyKey: submission.current(input),
                appearanceReviewSession: session,
              });
            }}
          >
            {t('web.appearance_usage_send')}
          </Button>
          {delivery.data && (
            <p role="status">
              {t(OUTCOME[delivery.data.outcome])}
              {delivery.data.outcome === 'SENT' && delivery.data.ordinary
                ? ` · ${t('web.appearance_ordinary_preview')}`
                : ''}
            </p>
          )}
          {delivery.isError && <ErrorRef error={delivery.error} />}
        </div>
      )}
    </Disclosure>
  );
}
