import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  digitalCatalogCommandSchema,
  type DigitalCatalogCommand,
  type DigitalCatalogEntity,
} from '@nexa/contracts';
import { ApiError, saveDigitalCatalog } from '../../api/client';
import { t, type WebKey } from '../../i18n/web.fa';
import { useSubmissionKey } from '../../submission-key';
import { Banner, Button, useUnsavedChanges } from '../../ui/kit';
import { ErrorRef } from '../../ui/technical-details';
import { useReportDirty } from '../../ui/unsaved';
import { messageFor } from '../settings';

export type CategoryRow = Extract<DigitalCatalogEntity, { parentId: unknown }>;
export type ProductRow = Extract<DigitalCatalogEntity, { categoryId: unknown }>;
export type FormRow = Extract<DigitalCatalogEntity, { fields: unknown }>;
export type VariantRow = Extract<DigitalCatalogEntity, { revision: unknown }>;
type WithoutKey<T> = T extends { idempotencyKey: string } ? Omit<T, 'idempotencyKey'> : never;
export type CatalogChange = WithoutKey<DigitalCatalogCommand>;

export interface EditorBase {
  mayEdit: boolean;
  onSaved: (row: DigitalCatalogEntity) => void;
  onDirty: (dirty: boolean) => void;
  onReload: () => Promise<void>;
}

export const digitalCatalogQueryKey = ['digital-catalog'];

export function Editor({
  initial,
  value,
  mayEdit,
  command,
  onSaved,
  onDirty,
  onReload,
  submitLabel = 'web.digital_save',
  actions,
  canSave = true,
  children,
}: EditorBase & {
  initial: unknown;
  value: unknown;
  command: () => CatalogChange;
  submitLabel?: WebKey;
  canSave?: boolean;
  actions?: ((submit: (change: CatalogChange) => void, pending: boolean) => ReactNode) | undefined;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const submissionKey = useSubmissionKey();
  const [invalid, setInvalid] = useState(false);
  const mutation = useMutation({
    mutationFn: saveDigitalCatalog,
    onSuccess: async (row) => {
      submissionKey.settle();
      await client.invalidateQueries({ queryKey: digitalCatalogQueryKey });
      onSaved(row);
    },
    onError: (error) => submissionKey.settleOn(error),
  });
  const denied = mutation.error instanceof ApiError && mutation.error.status === 403;
  const stale = mutation.error instanceof ApiError && mutation.error.status === 409;
  const dirty = JSON.stringify(initial) !== JSON.stringify(value);
  useUnsavedChanges(mayEdit && dirty);
  useReportDirty(mayEdit && dirty, onDirty);

  function submit(change: CatalogChange) {
    if (!mayEdit || denied || stale || mutation.isPending) return;
    const parsed = digitalCatalogCommandSchema.safeParse({
      ...change,
      idempotencyKey: submissionKey.current(change),
    });
    setInvalid(!parsed.success);
    if (parsed.success) mutation.mutate(parsed.data);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) submit(command());
      }}
    >
      <fieldset
        disabled={!mayEdit || denied || stale || mutation.isPending}
        className="digital-editor-fields"
      >
        {children}
        {mayEdit && (
          <div className="row gap">
            {canSave && (
              <Button type="submit" variant="primary">
                {t(submitLabel)}
              </Button>
            )}
            {actions?.(submit, mutation.isPending)}
          </div>
        )}
      </fieldset>
      {invalid && <Banner tone="warn">{t('web.digital_invalid')}</Banner>}
      {mutation.isError && (
        <Banner
          tone="warn"
          role="alert"
          action={
            stale ? (
              <Button type="button" onClick={() => void onReload()}>
                {t('web.refresh')}
              </Button>
            ) : undefined
          }
        >
          {stale ? t('web.digital_conflict') : messageFor(mutation.error)}
          <ErrorRef error={mutation.error} />
        </Banner>
      )}
      {mutation.isSuccess && <Banner tone="ok">{t('web.digital_saved')}</Banner>}
    </form>
  );
}
