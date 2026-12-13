import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  approveSupportImageReview,
  fetchSupportAiConfig,
  fetchSupportImagePreview,
  newIdempotencyKey,
} from '../api/client';
import { t } from '../i18n/web.fa';
import { Banner, Modal, useToast } from '../ui/kit';

export function useSupportImageReviewAvailable(mayReview: boolean): boolean {
  const config = useQuery({
    queryKey: ['support-ai-config'],
    queryFn: fetchSupportAiConfig,
    enabled: mayReview,
  });
  return (
    mayReview &&
    config.isSuccess &&
    config.data.customerImageTransferAvailable === true &&
    config.data.config.visionEnabled &&
    config.data.config.mode === 'AUTO_REPLY_SAFE'
  );
}

type Review = Awaited<ReturnType<typeof fetchSupportImagePreview>>;

type PreviewState =
  { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; review: Review; approvalKey: string };

export function SupportImageReviewButton({
  channel,
  threadId,
  messageId,
}: {
  channel: 'BUSINESS' | 'TICKET';
  threadId: string;
  messageId: string;
}) {
  const notify = useToast();
  const request = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [fullSize, setFullSize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const review = preview?.kind === 'ready' ? preview.review : null;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (review === null) return;
    const url = URL.createObjectURL(review.image);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [review]);

  function close() {
    if (busy) return;
    request.current?.abort();
    setPreview(null);
    setConfirm(false);
    setLoaded(false);
    setFullSize(false);
    setObjectUrl(null);
    setFailed(false);
  }

  async function open() {
    if (preview !== null) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPreview({ kind: 'loading' });
    try {
      const image = await fetchSupportImagePreview(
        { channel, threadId, messageId, idempotencyKey: newIdempotencyKey() },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setPreview({ kind: 'ready', review: image, approvalKey: newIdempotencyKey() });
      }
    } catch {
      if (!controller.signal.aborted) setPreview({ kind: 'failed' });
    }
  }

  async function approve() {
    if (preview?.kind !== 'ready' || !loaded || !confirm || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      await approveSupportImageReview(
        preview.review.id,
        { idempotencyKey: preview.approvalKey, sha256: preview.review.sha256, confirmed: true },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(null);
      setConfirm(false);
      setLoaded(false);
      setFullSize(false);
      setObjectUrl(null);
      notify({ tone: 'ok', message: t('web.sai_image_review_approved') });
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn sm" onClick={() => void open()}>
        {t('web.sai_image_review_open')}
      </button>
      <Modal
        open={preview !== null}
        onClose={close}
        title={t('web.sai_image_review_title')}
        size="lg"
        foot={
          <button
            type="button"
            className="btn primary"
            disabled={!loaded || !confirm || busy}
            onClick={() => void approve()}
          >
            {t('web.sai_image_review_approve')}
          </button>
        }
      >
        {preview?.kind === 'loading' && <p role="status">{t('web.loading')}</p>}
        {preview?.kind === 'failed' && (
          <Banner tone="warn">{t('web.sai_image_review_preview_failed')}</Banner>
        )}
        {preview?.kind === 'ready' && objectUrl !== null && (
          <>
            <button
              type="button"
              className="btn sm"
              aria-pressed={fullSize}
              onClick={() => setFullSize((current) => !current)}
            >
              {t('web.sai_image_review_full_size')}
            </button>
            <div className={`support-image-review-scroll${fullSize ? ' full-size' : ''}`}>
              <img
                alt={t('web.sai_image_review_alt')}
                className="ticket-attachment-image"
                src={objectUrl}
                onLoad={() => setLoaded(true)}
                onError={() => {
                  setLoaded(false);
                  setPreview({ kind: 'failed' });
                  setObjectUrl(null);
                }}
              />
            </div>
            <p>{t('web.sai_image_review_warning')}</p>
            <label>
              <input
                type="checkbox"
                checked={confirm}
                disabled={!loaded || busy}
                onChange={(event) => setConfirm(event.target.checked)}
              />{' '}
              {t('web.sai_image_review_confirm')}
            </label>
          </>
        )}
        {failed && <Banner tone="warn">{t('web.sai_image_review_approve_failed')}</Banner>}
      </Modal>
    </>
  );
}
