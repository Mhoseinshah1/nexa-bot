import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { deleteCatalogItem } from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { messageFor } from '../pages/settings';
import { useSubmissionKey } from '../submission-key';
import { ConfirmDialog } from './confirm-dialog';
import { Button, useToast } from './kit';

type Kind = Parameters<typeof deleteCatalogItem>[0]['kind'];

/** What stops, and what does not: read before the answer, not after it. */
const CONSEQUENCE: Readonly<Record<Kind, WebKey>> = {
  product: 'web.catalog_delete_product_effect',
  addon: 'web.catalog_delete_addon_effect',
  rate: 'web.catalog_delete_rate_effect',
};

/**
 * The delete button of a product, a package or a custom rate, with its question. The three are
 * deleted by the same rule on the server, so they are asked about in the same words.
 */
export function DeleteCatalogItem({
  kind,
  id,
  title,
  size,
  disabled = false,
  onDeleted,
}: {
  kind: Kind;
  id: string;
  title: string;
  size?: 'sm';
  disabled?: boolean;
  onDeleted: () => void;
}) {
  const notify = useToast();
  const submission = useSubmissionKey();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      deleteCatalogItem({ kind, id, idempotencyKey: submission.current({ kind, id }) }),
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.catalog_deleted') });
      onDeleted();
    },
    onError: (error) => {
      submission.settleOn(error);
      notify({ tone: 'danger', message: messageFor(error), error });
    },
  });
  return (
    <>
      <Button
        variant={size === undefined ? 'danger' : 'ghost'}
        {...(size === undefined ? { icon: 'trash' as const } : { size })}
        disabled={disabled || remove.isPending}
        onClick={() => setAsking(true)}
      >
        {t('web.catalog_delete')}
      </Button>
      {asking && (
        <ConfirmDialog
          title={title}
          question={t('web.catalog_delete_question')}
          detail={t(CONSEQUENCE[kind])}
          confirmLabel={t('web.cb_delete_yes')}
          cancelLabel={t('web.cb_cancel')}
          onConfirm={() => {
            setAsking(false);
            remove.mutate();
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
