import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  paymentMethodAppearancesSchema,
  type PaymentMethodAppearances,
  type PaymentMethodIdentity,
} from '@nexa/contracts';
import { fetchPaymentGateways, fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, Card, ConfirmDialog, Disclosure, ErrorRef } from '../ui/kit';
import { messageFor } from './settings';

const KEY = 'bot.payment_method_appearance';

export function alternatingPaymentStyles(
  methods: readonly PaymentMethodIdentity[],
  current: PaymentMethodAppearances,
  replace: boolean,
): PaymentMethodAppearances {
  const next = { ...current };
  methods.forEach((method, index) => {
    if (replace || current[method]?.buttonStyle === undefined) {
      next[method] = { ...current[method], buttonStyle: index % 2 === 0 ? 'primary' : 'success' };
    }
  });
  return next;
}

export function PaymentAppearancePreset({
  names,
}: {
  readonly names: Readonly<Record<PaymentMethodIdentity, string>>;
}) {
  const [open, setOpen] = useState(false);
  const [replace, setReplace] = useState(false);
  const [review, setReview] = useState<{
    value: PaymentMethodAppearances;
    expectedVersion: number | null;
  } | null>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: open });
  const gateways = useQuery({
    queryKey: ['payment-gateways'],
    queryFn: fetchPaymentGateways,
    enabled: open,
  });
  const row = settings.data?.settings.find(({ key }) => key === KEY);
  const parsed = paymentMethodAppearancesSchema.safeParse(row?.value);
  const methods: PaymentMethodIdentity[] = [
    'WALLET',
    ...(gateways.data?.gateways ?? [])
      .filter(({ status }) => status === 'ACTIVE')
      .map(({ provider }) => provider),
  ];
  const next = parsed.success ? alternatingPaymentStyles(methods, parsed.data, replace) : {};
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const save = useMutation({
    mutationFn: (command: NonNullable<typeof review>) =>
      saveSetting({ ...command, key: KEY, idempotencyKey: submission.current(command) }),
    onSuccess: () => {
      submission.settle();
      setReview(null);
    },
    onError: (error) => submission.settleOn(error),
    onSettled: () => client.invalidateQueries({ queryKey: ['settings'] }),
  });
  const failure = settings.error ?? gateways.error ?? save.error;
  return (
    <Card title={t('web.payment_appearance_preset')}>
      <Disclosure size="sm" onToggle={setOpen} summary={t('web.appearance_workbench_review')}>
        {failure !== null && (
          <Banner tone="danger">
            {messageFor(failure)} <ErrorRef error={failure} />
          </Banner>
        )}
        {row?.storedValueInvalid === true && (
          <Banner tone="warn">{t('web.stored_value_invalid')}</Banner>
        )}
        {gateways.isSuccess && parsed.success && (
          <>
            <label className="radio">
              <input
                type="checkbox"
                checked={replace}
                onChange={(event) => setReplace(event.target.checked)}
              />
              {t('web.payment_appearance_preset_replace')}
            </label>
            <ol>
              {methods.map((method) => {
                const look = next[method]?.buttonStyle ?? 'default';
                return (
                  <li key={method}>
                    <span className={`menu-preview-key ib-preview bb-style-${look}`}>
                      {names[method]}
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {save.isSuccess && <p role="status">{t('web.saved')}</p>}
        <Button
          type="button"
          disabled={
            row === undefined ||
            row.storedValueInvalid ||
            !gateways.isSuccess ||
            !parsed.success ||
            save.isPending ||
            JSON.stringify(next) === JSON.stringify(parsed.data)
          }
          onClick={() => {
            if (row !== undefined) setReview({ value: next, expectedVersion: row.version });
          }}
        >
          {t('web.appearance_workbench_apply')}
        </Button>
      </Disclosure>
      {review !== null && (
        <ConfirmDialog
          title={t('web.payment_appearance_preset')}
          question={t('web.appearance_workbench_confirm')}
          confirmLabel={t('web.save')}
          cancelLabel={t('web.close')}
          confirmDisabled={save.isPending}
          onCancel={() => {
            if (!save.isPending) setReview(null);
          }}
          onConfirm={() => {
            if (!save.isPending) save.mutate(review);
          }}
        />
      )}
    </Card>
  );
}
