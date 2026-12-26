import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_SUPPORT_POLICY_SETTING_KEY,
  DIGITAL_SUPPORT_TOPICS,
  digitalSupportPolicyModeSchema,
  digitalSupportPolicySchema,
  type DigitalSupportPolicy,
  type ResolvedSettingResponse,
  type SettingListResponse,
} from '@nexa/contracts';
import { saveSetting } from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  ErrorRef,
  Field,
  PageHead,
  Select,
  StateSwitch,
} from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { messageFor, settingsQuery } from './settings';

const modeLabels: Readonly<Record<DigitalSupportPolicy['mode'], WebKey>> = {
  DISABLED: 'web.digital_support_disabled',
  HUMAN_HANDOFF_ONLY: 'web.digital_support_human',
};

const topicLabels: Readonly<Record<(typeof DIGITAL_SUPPORT_TOPICS)[number], WebKey>> = {
  productInfo: 'web.digital_support_product_info',
  recommendations: 'web.digital_support_recommendations',
  purchaseGuidance: 'web.digital_support_purchase_guidance',
  orderTracking: 'web.digital_support_order_tracking',
  deliveryStatus: 'web.digital_support_delivery_status',
  activationInstructions: 'web.digital_support_activation_instructions',
  troubleshooting: 'web.digital_support_troubleshooting',
  warrantyInfo: 'web.digital_support_warranty_info',
  replacementRequests: 'web.digital_support_replacement_requests',
  paymentQuestions: 'web.digital_support_payment_questions',
  cancellationRequests: 'web.digital_support_cancellation_requests',
  refundQuestions: 'web.digital_support_refund_questions',
};

function selectPolicy({ settings }: SettingListResponse) {
  const setting = settings.find(({ key }) => key === DIGITAL_SUPPORT_POLICY_SETTING_KEY);
  if (setting === undefined) throw new Error('Digital support policy is unavailable.');
  return { setting, policy: digitalSupportPolicySchema.parse(setting.value) };
}

export function DigitalSupportSettingsPage({
  denied,
  mayEdit,
}: {
  readonly denied: boolean;
  readonly mayEdit: boolean;
}) {
  const query = useQuery({ ...settingsQuery(), select: selectPolicy, enabled: !denied });
  return (
    <>
      <PageHead title={t('web.digital_support_settings')} />
      <StateSwitch query={query} denied={denied}>
        {query.data !== undefined && <PolicyForm {...query.data} mayEdit={mayEdit} />}
      </StateSwitch>
    </>
  );
}

function PolicyForm({
  setting,
  policy,
  mayEdit,
}: {
  readonly setting: ResolvedSettingResponse;
  readonly policy: DigitalSupportPolicy;
  readonly mayEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const { queryKey } = settingsQuery();
  const submission = useSubmissionKey();
  const [draft, setDraft] = useState<{
    value: DigitalSupportPolicy;
    version: number | null;
  } | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [conflict, setConflict] = useState(false);
  const mutation = useMutation({
    mutationFn: saveSetting,
    onSuccess: async ({ changed }) => {
      submission.settle();
      await queryClient.invalidateQueries({ queryKey });
      setDraft(null);
      setSaved(changed);
    },
    onError: (error) =>
      submission.settleOn(error, {
        onConflict: () => {
          setConflict(true);
          void queryClient.invalidateQueries({ queryKey });
        },
      }),
  });
  const value = draft?.value ?? policy;
  const stale = conflict || (draft !== null && draft.version !== setting.version);
  const changes = JSON.stringify(value) !== JSON.stringify(policy);
  const canSave = mayEdit && !stale && (changes || setting.storedValueInvalid);
  useUnsavedChanges(draft !== null && (changes || stale));

  function change(updated: DigitalSupportPolicy) {
    setSaved(null);
    setDraft({ value: updated, version: draft === null ? setting.version : draft.version });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave || mutation.isPending) return;
    const input = {
      key: DIGITAL_SUPPORT_POLICY_SETTING_KEY,
      value,
      expectedVersion: draft === null ? setting.version : draft.version,
    };
    mutation.mutate({ ...input, idempotencyKey: submission.current(input) });
  }

  return (
    <Card>
      <form className="form-grid" onSubmit={submit}>
        <p className="full">{t('web.digital_support_policy_hint')}</p>
        <Field label={t('web.digital_support_mode')} htmlFor="digital-support-mode">
          <Select
            id="digital-support-mode"
            value={value.mode}
            disabled={!mayEdit || mutation.isPending || stale}
            onChange={(event) =>
              change({
                ...value,
                mode: digitalSupportPolicyModeSchema.parse(event.target.value),
              })
            }
          >
            {digitalSupportPolicyModeSchema.options.map((mode) => (
              <option key={mode} value={mode}>
                {t(modeLabels[mode])}
              </option>
            ))}
          </Select>
        </Field>
        <fieldset className="full" disabled={!mayEdit || mutation.isPending || stale}>
          <legend>{t('web.digital_support_topics')}</legend>
          <p>{t('web.digital_support_topics_hint')}</p>
          {DIGITAL_SUPPORT_TOPICS.map((topic) => (
            <Checkbox
              key={topic}
              label={t(topicLabels[topic])}
              checked={value.topics[topic]}
              onChange={(checked) =>
                change({
                  ...value,
                  topics: { ...value.topics, [topic]: checked },
                })
              }
            />
          ))}
        </fieldset>
        {setting.storedValueInvalid && (
          <Banner tone="warn">{t('web.digital_support_invalid')}</Banner>
        )}
        {mutation.isError && !stale && (
          <Banner tone="danger">
            {messageFor(mutation.error)} <ErrorRef error={mutation.error} />
          </Banner>
        )}
        {stale && !mutation.isPending && (
          <Banner tone="warn">
            {t('web.digital_support_stale')}{' '}
            <Button
              type="button"
              onClick={async () => {
                try {
                  await queryClient.refetchQueries({ queryKey }, { throwOnError: true });
                } catch {
                  return;
                }
                setDraft(null);
                setConflict(false);
                mutation.reset();
              }}
            >
              {t('web.refresh')}
            </Button>
          </Banner>
        )}
        {saved !== null && (
          <Banner role="status">{t(saved ? 'web.saved' : 'web.unchanged')}</Banner>
        )}
        {mayEdit && (
          <Button type="submit" disabled={!canSave || mutation.isPending}>
            {t('web.save')}
          </Button>
        )}
      </form>
    </Card>
  );
}
