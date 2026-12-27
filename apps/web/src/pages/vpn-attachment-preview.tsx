import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  STORED_PROVIDER_USERNAME_MAX_LENGTH,
  customerVpnAttachmentPreviewRequestSchema,
  type CustomerVpnAttachResponse,
  type VpnAttachRefusal,
  type CustomerVpnAttachmentPreviewRequest,
  type CustomerVpnAttachmentPreviewResponse,
  type ProviderAccountStatus,
} from '@nexa/contracts';
import { attachCustomerVpnService, fetchPanels, previewCustomerVpnAttachment } from '../api/client';
import { formatNumber, formatTimestamp, splitBytes } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { Banner, Button, ErrorRef, Field, Input, KV, Modal, Select, StateSwitch } from '../ui/kit';
import { useSubmissionKey } from '../submission-key';
import { allActiveProducts } from './customer-360-sections';
import { messageFor } from './settings';

type Found = Extract<CustomerVpnAttachmentPreviewResponse, { outcome: 'FOUND' }>;
const statusLabels: Record<ProviderAccountStatus, WebKey> = {
  ACTIVE: 'web.c360_vpn_attach_active',
  DISABLED: 'web.c360_vpn_attach_disabled',
  EXPIRED: 'web.c360_vpn_attach_expired',
  LIMITED: 'web.c360_vpn_attach_limited',
  ON_HOLD: 'web.c360_vpn_attach_on_hold',
};
const differenceLabels: Record<Found['differences'][number], WebKey> = {
  PANEL: 'web.c360_vpn_attach_panel_difference',
  TRAFFIC: 'web.c360_vpn_attach_traffic_difference',
  EXPIRY: 'web.c360_vpn_attach_expiry_difference',
  DEVICE_LIMIT_UNVERIFIED: 'web.c360_vpn_attach_device_difference',
};
const outcomeLabels: Record<
  Exclude<CustomerVpnAttachmentPreviewResponse['outcome'], 'FOUND'>,
  WebKey
> = {
  NOT_FOUND: 'web.c360_vpn_attach_not_found',
  UNAVAILABLE: 'web.c360_vpn_attach_unavailable',
  UNSUPPORTED: 'web.c360_vpn_attach_unsupported',
};

const attachLabels: Record<Exclude<CustomerVpnAttachResponse['outcome'], 'ATTACHED'>, WebKey> = {
  NOT_FOUND: 'web.c360_vpn_attach_not_found',
  UNAVAILABLE: 'web.c360_vpn_attach_refused',
  UNSUPPORTED: 'web.c360_vpn_attach_unsupported',
  CHANGED: 'web.c360_vpn_attach_changed',
  INCOMPLETE: 'web.c360_vpn_attach_not_exact',
};

const refusalLabels: Record<VpnAttachRefusal, WebKey> = {
  CUSTOMER_INACTIVE: 'web.c360_vpn_refusal_customer',
  PRODUCT_INACTIVE: 'web.c360_vpn_refusal_product',
  PANEL_INACTIVE: 'web.c360_vpn_refusal_panel',
  ALREADY_ATTACHED: 'web.c360_vpn_refusal_attached',
  SERVICE_ENDED: 'web.c360_vpn_refusal_ended',
  NAME_HELD: 'web.c360_vpn_refusal_held',
  LEGACY_OTHER_OWNER: 'web.c360_vpn_refusal_legacy_owner',
  LEGACY_AMBIGUOUS: 'web.c360_vpn_refusal_legacy_ambiguous',
  LEGACY_OTHER_PANEL: 'web.c360_vpn_refusal_legacy_panel',
  LEGACY_REVIEW: 'web.c360_vpn_refusal_legacy_review',
};

async function activeLookupPanels() {
  const panels: Awaited<ReturnType<typeof fetchPanels>>['panels'] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchPanels({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    panels.push(
      ...page.panels.filter(
        (panel) =>
          panel.status === 'ACTIVE' &&
          (panel.providerType === 'rickpanel' || panel.providerType === 'marzban'),
      ),
    );
    if (page.nextCursor === null) return panels;
    cursor = page.nextCursor;
  }
}

export function VpnAttachmentPreviewModal({
  customerId,
  mayAttach = false,
  onClose,
}: {
  readonly customerId: string;
  readonly mayAttach?: boolean;
  readonly onClose: () => void;
}) {
  const plans = useQuery({ queryKey: ['manual-order-products'], queryFn: allActiveProducts });
  const panels = useQuery({
    queryKey: ['vpn-attachment-preview-panels'],
    queryFn: activeLookupPanels,
  });
  const [invalid, setInvalid] = useState(false);
  const preview = useMutation({
    mutationFn: (body: Parameters<typeof previewCustomerVpnAttachment>[1]) =>
      previewCustomerVpnAttachment(customerId, body),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview.isPending) return;
    preview.reset();
    const input = customerVpnAttachmentPreviewRequestSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    );
    setInvalid(!input.success);
    if (input.success) preview.mutate(input.data);
  }

  return (
    <Modal open onClose={onClose} title={t('web.c360_vpn_attachment_preview')}>
      <form
        className="form-grid"
        onSubmit={submit}
        onChange={() => {
          preview.reset();
          setInvalid(false);
        }}
      >
        <StateSwitch query={plans}>
          <Field label={t('web.c360_manual_order_product')} htmlFor="vpn-preview-plan">
            <Select id="vpn-preview-plan" name="productId" required disabled={preview.isPending}>
              <option value="">{t('web.c360_manual_order_pick')}</option>
              {plans.data?.products.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.title}
                </option>
              ))}
            </Select>
          </Field>
        </StateSwitch>
        <StateSwitch query={panels}>
          <Field label={t('web.c360_vpn_attach_panel')} htmlFor="vpn-preview-panel">
            <Select id="vpn-preview-panel" name="panelId" required disabled={preview.isPending}>
              <option value="">{t('web.c360_vpn_attach_select_panel')}</option>
              {panels.data?.map((panel) => (
                <option key={panel.id} value={panel.id}>
                  {panel.name}
                </option>
              ))}
            </Select>
          </Field>
        </StateSwitch>
        <Field label={t('web.c360_manual_order_username')} htmlFor="vpn-preview-username">
          <Input
            id="vpn-preview-username"
            name="username"
            dir="ltr"
            autoComplete="off"
            maxLength={STORED_PROVIDER_USERNAME_MAX_LENGTH}
            required
            disabled={preview.isPending}
          />
        </Field>
        <Button
          type="submit"
          variant="primary"
          disabled={preview.isPending || !plans.data?.products.length || !panels.data?.length}
        >
          {t('web.c360_vpn_attach_lookup')}
        </Button>
      </form>
      {invalid && (
        <Banner tone="warn" role="alert">
          {t('web.c360_vpn_attach_invalid')}
        </Banner>
      )}
      {preview.isError && (
        <Banner tone="danger">
          {messageFor(preview.error)} <ErrorRef error={preview.error} />
        </Banner>
      )}
      {preview.data?.outcome === 'FOUND' && (
        <>
          <VpnPreviewResult result={preview.data} />
          {mayAttach && preview.variables !== undefined && (
            <VpnAttachStep
              key={preview.data.observedAt}
              customerId={customerId}
              asked={preview.variables}
              found={preview.data}
            />
          )}
        </>
      )}
      {preview.data !== undefined && preview.data.outcome !== 'FOUND' && (
        <Banner tone="warn" role="status">
          {t(outcomeLabels[preview.data.outcome])}
        </Banner>
      )}
    </Modal>
  );
}

/**
 * The confirmation. It sends back what is on the screen, and the server attaches only if the
 * panel still says exactly that; every other answer wrote nothing.
 */
function VpnAttachStep({
  customerId,
  asked,
  found,
}: {
  readonly customerId: string;
  readonly asked: CustomerVpnAttachmentPreviewRequest;
  readonly found: Found;
}) {
  const [reason, setReason] = useState('');
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const attach = useMutation({
    mutationFn: (body: Parameters<typeof attachCustomerVpnService>[1]) =>
      attachCustomerVpnService(customerId, body),
    onSuccess: () => {
      submission.settle();
      void client.invalidateQueries();
    },
    onError: (error) => submission.settleOn(error),
  });
  if (
    found.status === null ||
    found.status === 'ON_HOLD' ||
    !found.trafficKnown ||
    !found.expiryKnown
  ) {
    return <Banner tone="warn">{t('web.c360_vpn_attach_not_exact')}</Banner>;
  }
  if (attach.data?.outcome === 'ATTACHED') {
    return (
      <Banner tone="ok" role="status">
        <p>{t('web.c360_vpn_attach_done')}</p>
        {!attach.data.hasLink && <p>{t('web.c360_vpn_attach_done_no_link')}</p>}
        {attach.data.overCapacity && <p>{t('web.c360_vpn_attach_done_over_capacity')}</p>}
      </Banner>
    );
  }
  const command = {
    ...asked,
    confirmed: {
      panelRevision: found.panelRevision,
      status: found.status,
      totalBytes: found.totalBytes,
      expiresAt: found.expiresAt,
    },
    reason: reason.trim(),
  };
  return (
    <form
      className="form-grid"
      onSubmit={(event) => {
        event.preventDefault();
        if (attach.isPending || command.reason === '') return;
        attach.mutate({ ...command, idempotencyKey: submission.current(command) });
      }}
    >
      <Banner tone="info">{t('web.c360_vpn_attach_confirm_note')}</Banner>
      <Field label={t('web.c360_reason_label')} htmlFor="vpn-attach-reason">
        <Input
          id="vpn-attach-reason"
          value={reason}
          required
          disabled={attach.isPending}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={attach.isPending || command.reason === ''}>
        {t('web.c360_vpn_attach_confirm')}
      </Button>
      {attach.isError && (
        <Banner tone="danger">
          {messageFor(attach.error)} <ErrorRef error={attach.error} />
        </Banner>
      )}
      {attach.data !== undefined && (
        <Banner tone="warn" role="status">
          {t(
            attach.data.outcome === 'UNAVAILABLE' && attach.data.reason !== undefined
              ? refusalLabels[attach.data.reason]
              : attachLabels[attach.data.outcome],
          )}
        </Banner>
      )}
    </form>
  );
}

function VpnPreviewResult({ result }: { readonly result: Found }) {
  const unknown = t('web.c360_vpn_attach_unknown');
  const unlimited = t('web.c360_vpn_attach_unlimited');
  const traffic = (value: string | null, known: boolean) => {
    if (!known) return unknown;
    if (value === null) return unlimited;
    const formatted = splitBytes(BigInt(value));
    return `${formatted.value} ${t(formatted.unit)}`;
  };
  return (
    <>
      <KV
        items={[
          [t('web.status'), result.status === null ? unknown : t(statusLabels[result.status])],
          [t('web.c360_vpn_attach_used'), traffic(result.usedBytes, true)],
          [t('web.c360_vpn_attach_total'), traffic(result.totalBytes, result.trafficKnown)],
          [t('web.c360_vpn_attach_remaining'), traffic(result.remainingBytes, result.trafficKnown)],
          [
            t('web.c360_vpn_attach_expiry'),
            !result.expiryKnown
              ? unknown
              : result.expiresAt === null
                ? unlimited
                : formatTimestamp(result.expiresAt),
          ],
          [
            t('web.c360_vpn_attach_plan_traffic'),
            traffic(result.planTrafficBytes === '0' ? null : result.planTrafficBytes, true),
          ],
          [
            t('web.c360_vpn_attach_plan_days'),
            result.planDurationDays === 0 ? unlimited : formatNumber(result.planDurationDays),
          ],
          [t('web.c360_vpn_attach_observed'), formatTimestamp(result.observedAt)],
        ]}
      />
      {result.differences.length > 0 && (
        <Banner tone="warn">
          <ul>
            {result.differences.map((difference) => (
              <li key={difference}>{t(differenceLabels[difference])}</li>
            ))}
          </ul>
        </Banner>
      )}
    </>
  );
}
