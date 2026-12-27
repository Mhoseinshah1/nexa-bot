import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_CONFIG_FIELDS,
  PAYMENT_GATEWAY_API_KEY_MAX_LENGTH,
  digitalGatewayConfigSchema,
  type DigitalGatewayConfig,
  type DigitalGatewaySecret,
  type DigitalPaymentMethod,
  type DigitalRouteStatus,
  type DigitalSetupGap,
} from '@nexa/contracts';
import { checkDigitalGateway, setDigitalGatewaySecret } from '../api/client';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  Copyable,
  ErrorRef,
  Field,
  Input,
  SecretInput,
  Select,
  Textarea,
} from '../ui/kit';
import { messageFor } from './settings';

/**
 * One digital method's own account: what the provider needs, stored apart from the VPN shop's.
 * A secret is written and never read back; the page learns only when it was set.
 */

const SECRET_LABELS: Readonly<Record<DigitalGatewaySecret, WebKey>> = {
  API_KEY: 'web.digital_gateway_api_key',
  WEBHOOK_SECRET: 'web.digital_gateway_webhook_secret',
  VERIFY_KEY: 'web.digital_gateway_verify_key',
};
export const GAP_LABELS: Readonly<Record<DigitalSetupGap, WebKey>> = {
  API_KEY: 'web.digital_gateway_api_key',
  WEBHOOK_SECRET: 'web.digital_gateway_webhook_secret',
  VERIFY_KEY: 'web.digital_gateway_verify_key',
  RECEIVING_ACCOUNT: 'web.digital_gateway_gap_account',
  ENDPOINT: 'web.digital_gateway_endpoint',
  PUBLIC_ADDRESS: 'web.digital_gateway_gap_address',
  EXCHANGE_RATE: 'web.digital_gateway_gap_rate',
};

export const missingText = (route: DigitalRouteStatus): string =>
  route.missing.map((gap) => t(GAP_LABELS[gap])).join(t('web.list_separator'));

/** The form's fields as the contract's config, or null when they are not one yet. */
export function configFrom(
  provider: DigitalPaymentMethod,
  form: FormData,
): DigitalGatewayConfig | null {
  const used = DIGITAL_CONFIG_FIELDS[provider];
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const digits = text('cardNumber').replace(/[\s-]/gu, '');
  const parsed = digitalGatewayConfigSchema.safeParse({
    ...(text('displayName') === '' ? {} : { displayName: text('displayName') }),
    ...(text('instructions') === '' ? {} : { instructions: text('instructions') }),
    ...(used.includes('endpointBaseUrl') && text('endpointBaseUrl') !== ''
      ? { endpointBaseUrl: text('endpointBaseUrl') }
      : {}),
    ...(used.includes('tonpaysPaymentLink')
      ? { tonpaysPaymentLink: text('tonpaysPaymentLink') }
      : {}),
    // Nothing typed is no card yet; anything typed must be a whole one.
    ...(used.includes('receivingAccount') &&
    [digits, text('bankName'), text('holderName')].some((value) => value !== '')
      ? {
          receivingAccount: {
            bankName: text('bankName'),
            holderName: text('holderName'),
            cardNumber: digits,
            iban: text('iban') === '' ? null : text('iban').replace(/\s/gu, '').toUpperCase(),
          },
        }
      : {}),
  });
  return parsed.success ? parsed.data : null;
}

/** The account's plain settings, inside the method's own form. */
export function AccountFields({ route }: { readonly route: DigitalRouteStatus }) {
  const { config, provider } = route;
  const used = DIGITAL_CONFIG_FIELDS[provider];
  if (used.length === 0) return null;
  const account = config.receivingAccount;
  const text = (name: string, label: WebKey, value: string | null | undefined, ltr = false) => (
    <Field label={t(label)} htmlFor={`digital-account-${name}`}>
      <Input
        id={`digital-account-${name}`}
        name={name}
        defaultValue={value ?? ''}
        {...(ltr ? { dir: 'ltr' } : {})}
      />
    </Field>
  );
  return (
    <>
      {text('displayName', 'web.digital_gateway_display_name', config.displayName)}
      <Field label={t('web.digital_gateway_instructions')} htmlFor="digital-account-instructions">
        <Textarea
          id="digital-account-instructions"
          name="instructions"
          rows={2}
          maxLength={500}
          defaultValue={config.instructions ?? ''}
        />
      </Field>
      {used.includes('receivingAccount') && (
        <>
          {text('cardNumber', 'web.digital_gateway_card', account?.cardNumber, true)}
          {text('holderName', 'web.digital_gateway_holder', account?.holderName)}
          {text('bankName', 'web.digital_gateway_bank', account?.bankName)}
          {text('iban', 'web.digital_gateway_iban', account?.iban, true)}
        </>
      )}
      {used.includes('endpointBaseUrl') &&
        text('endpointBaseUrl', 'web.digital_gateway_endpoint', config.endpointBaseUrl, true)}
      {used.includes('tonpaysPaymentLink') && (
        <Field label={t('web.digital_gateway_link')} htmlFor="digital-account-link">
          <Select
            id="digital-account-link"
            name="tonpaysPaymentLink"
            defaultValue={config.tonpaysPaymentLink ?? 'WEB'}
          >
            <option value="WEB">{t('web.digital_gateway_link_web')}</option>
            <option value="TELEGRAM_BOT">{t('web.digital_gateway_link_bot')}</option>
          </Select>
        </Field>
      )}
    </>
  );
}

/** Keys, the address to register at the provider, and the check: each saved on its own. */
export function AccountSecrets({ route }: { readonly route: DigitalRouteStatus }) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['digital-payment-routes'] });
  const check = useMutation({
    mutationFn: () => checkDigitalGateway(route.provider),
    onSettled: refresh,
  });
  if (route.secrets.length === 0) return null;
  const last = check.data ?? route.lastCheck;
  return (
    <Card title={t('web.digital_gateway_account')} hint={t('web.digital_gateway_account_hint')}>
      {route.secrets.map((secret) => (
        <SecretForm
          key={secret.secret}
          provider={route.provider}
          secret={secret}
          onSaved={() => void refresh()}
        />
      ))}
      {route.callbackUrl !== null && (
        <Field label={t('web.digital_gateway_callback')} htmlFor="digital-gateway-callback">
          <div id="digital-gateway-callback">
            <Copyable value={route.callbackUrl} />
          </div>
        </Field>
      )}
      <div className="form-actions">
        <Button size="sm" disabled={check.isPending} onClick={() => check.mutate()}>
          {t('web.digital_gateway_check')}
        </Button>
        {last !== null && (
          <Badge dot tone={last.result === 'ok' ? 'ok' : 'warn'}>
            {t(
              last.result === 'ok'
                ? 'web.digital_gateway_check_ok'
                : 'web.digital_gateway_check_failed',
            )}
            {' · '}
            {formatTimestamp(last.at)}
          </Badge>
        )}
      </div>
      {check.isError && (
        <Banner tone="danger">
          {messageFor(check.error)} <ErrorRef error={check.error} />
        </Banner>
      )}
    </Card>
  );
}

function SecretForm({
  provider,
  secret,
  onSaved,
}: {
  readonly provider: DigitalPaymentMethod;
  readonly secret: DigitalRouteStatus['secrets'][number];
  readonly onSaved: () => void;
}) {
  const [value, setValue] = useState('');
  const submission = useSubmissionKey();
  const save = useMutation({
    mutationFn: setDigitalGatewaySecret,
    onSuccess: () => {
      submission.settle();
      setValue('');
      onSaved();
    },
    onError: (error) => submission.settleOn(error),
  });
  const id = `digital-secret-${secret.secret}`;
  const label = t(SECRET_LABELS[secret.secret]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = { provider, secret: secret.secret, value: value.trim() };
    save.mutate({ ...body, idempotencyKey: submission.current(body) });
  };
  return (
    <form onSubmit={submit}>
      <Field
        label={label}
        htmlFor={id}
        hint={
          secret.setAt === null
            ? t(
                secret.required
                  ? 'web.digital_gateway_secret_missing'
                  : 'web.digital_gateway_secret_optional',
              )
            : t('web.digital_gateway_secret_set').replace('{at}', formatTimestamp(secret.setAt))
        }
      >
        <SecretInput
          id={id}
          value={value}
          maxLength={PAYMENT_GATEWAY_API_KEY_MAX_LENGTH}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      {save.isError && (
        <Banner tone="danger">
          {messageFor(save.error)} <ErrorRef error={save.error} />
        </Banner>
      )}
      <Button
        type="submit"
        size="sm"
        aria-label={`${t('web.save')} ${label}`}
        disabled={value.trim() === '' || save.isPending}
      >
        {t('web.save')}
      </Button>
    </form>
  );
}
