import { createHash, webcrypto } from 'node:crypto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../apps/web/src/i18n/web.fa';
import { SupportImageReviewButton } from '../../apps/web/src/pages/support-image-review';
import { renderPage } from './harness';

const THREAD = '019300ab-cdef-7012-8345-6789abcdef01';
const MESSAGE = '019310ab-cdef-7012-8345-6789abcdef01';
const REVIEW = '019320ab-cdef-7012-8345-6789abcdef01';
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=',
    'base64',
  ),
);
const digest = createHash('sha256').update(PNG).digest('hex');

function stubReview(sha256 = digest, length = PNG.length) {
  vi.stubGlobal('crypto', webcrypto);
  const createObjectURL = vi.fn(() => 'blob:verified');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  const fetch = vi.fn(async (url: string, _request: RequestInit) => {
    if (url.endsWith('preview')) {
      return new Response(PNG, {
        headers: {
          'content-type': 'image/png',
          'content-length': String(length),
          'x-nexa-image-review-id': REVIEW,
          'x-nexa-image-sha256': sha256,
        },
      });
    }
    return Response.json({
      approvedAt: '2026-12-13T10:00:00.000Z',
      expiresAt: '2026-12-13T10:05:00.000Z',
    });
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, createObjectURL, revokeObjectURL };
}

describe('governed screenshot review', () => {
  it.each(['BUSINESS', 'TICKET'] as const)(
    'approves the loaded exact %s preview only after affirmation',
    async (channel) => {
      const { fetch, revokeObjectURL } = stubReview();
      renderPage(
        <SupportImageReviewButton channel={channel} threadId={THREAD} messageId={MESSAGE} />,
      );
      expect(fetch).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: t('web.sai_image_review_open') }));
      const image = await screen.findByRole('img', { name: t('web.sai_image_review_alt') });
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
        channel,
        threadId: THREAD,
        messageId: MESSAGE,
        idempotencyKey: expect.any(String),
      });
      const confirm = screen.getByRole('checkbox', { name: t('web.sai_image_review_confirm') });
      const approve = screen.getByRole('button', { name: t('web.sai_image_review_approve') });
      expect(confirm).toBeDisabled();
      fireEvent.load(image);
      expect(approve).toBeDisabled();
      fireEvent.click(confirm);
      fireEvent.click(approve);
      await screen.findByText(t('web.sai_image_review_approved'));
      expect(fetch.mock.calls[1]?.[0]).toContain(`/${REVIEW}/approve`);
      expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({
        sha256: digest,
        confirmed: true,
        idempotencyKey: expect.any(String),
      });
      await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:verified'));
    },
  );

  it('reuses the approval key when the first response is lost', async () => {
    const { fetch } = stubReview();
    renderPage(<SupportImageReviewButton channel="TICKET" threadId={THREAD} messageId={MESSAGE} />);
    fireEvent.click(screen.getByRole('button', { name: t('web.sai_image_review_open') }));
    fireEvent.load(await screen.findByRole('img', { name: t('web.sai_image_review_alt') }));
    fireEvent.click(screen.getByRole('checkbox', { name: t('web.sai_image_review_confirm') }));
    const approve = screen.getByRole('button', { name: t('web.sai_image_review_approve') });
    fetch.mockRejectedValueOnce(new TypeError('Connection closed'));
    fireEvent.click(approve);
    await screen.findByText(t('web.sai_image_review_approve_failed'));
    fireEvent.click(approve);
    await screen.findByText(t('web.sai_image_review_approved'));
    expect(fetch.mock.calls[2]?.[1].body).toBe(fetch.mock.calls[1]?.[1].body);
  });

  it.each([
    { reason: 'digest mismatch', hash: '0'.repeat(64), length: PNG.length },
    { reason: 'excess bytes', hash: digest, length: PNG.length - 1 },
  ])('refuses to render or approve a preview with $reason', async ({ hash, length }) => {
    const { fetch, createObjectURL } = stubReview(hash, length);
    renderPage(<SupportImageReviewButton channel="TICKET" threadId={THREAD} messageId={MESSAGE} />);
    fireEvent.click(screen.getByRole('button', { name: t('web.sai_image_review_open') }));
    await screen.findByText(t('web.sai_image_review_preview_failed'));
    expect(screen.getByRole('button', { name: t('web.sai_image_review_approve') })).toBeDisabled();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
