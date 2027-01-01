import { formatNumber } from '../../format';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  INLINE_BUTTON_STYLES,
  PAYMENT_BUTTON_LAYOUT_SETTING,
  PAYMENT_BUTTON_ROW_MAX,
  PAYMENT_LAYOUT_BUTTONS,
  inlineButtonDefinition,
  inlineButtonStyleOf,
  inlineButtonStylesSchema,
  paymentButtonLayoutSchema,
  paymentButtonLayoutsSchema,
  paymentButtonText,
  type BotMenuConfigResponse,
  type InlineButtonKey,
  type PaymentButtonLook,
  type PaymentButtonLayout,
  type TemplateViewResponse,
} from '@nexa/contracts';
import { fetchSettings, saveSetting } from '../../api/client';
import { t } from '../../i18n/web.fa';
import { useSubmissionKey } from '../../submission-key';
import {
  Banner,
  Button,
  Card,
  Field,
  Select,
  StateSwitch,
  useToast,
  useUnsavedChanges,
} from '../../ui/kit';
import { Icon } from '../../ui/icons';
import { LayoutDnd } from '../../ui/layout-dnd';
import { useReportDirty } from '../ops-b-layout';
import { ErrorReport } from '../settings';
import { PreviewKeyboard } from './canvas';
import { INLINE_BUTTON_NAME } from './inline-buttons';

const EXAMPLES = {
  card: [
    ['payment.copy_transfer_amount', 'payment.copy_card'],
    ['payment.gateway_receipt', 'payment.gateway_cancel'],
    ['payment.gateway_card_check'],
  ],
  shortfall: [
    ['payment.copy_transfer_amount', 'payment.copy_card'],
    ['payment.gateway_remainder_receipt'],
    ['payment.tonpays_withdraw'],
    ['payment.gateway_card_check'],
  ],
  review: [['payment.tonpays_receipt_options'], ['payment.gateway_card_check']],
  online: [['payment.gateway_pay'], ['payment.gateway_check']],
} as const satisfies Record<string, readonly (readonly InlineButtonKey[])[]>;

const EXAMPLE_LABELS = {
  card: 'web.payment_layout_card',
  shortfall: 'web.payment_layout_shortfall',
  review: 'web.payment_layout_review',
  online: 'web.payment_layout_online',
} as const;
const DEFAULT_LAYOUT: PaymentButtonLayout = { rows: [], appearances: {} };
const CARD_COPY_KEYS: readonly InlineButtonKey[] = [
  'payment.copy_transfer_amount',
  'payment.copy_card',
];
const STARTING_ROWS = [
  CARD_COPY_KEYS,
  ...PAYMENT_LAYOUT_BUTTONS.filter(({ key }) => !CARD_COPY_KEYS.includes(key)).map(({ key }) => [
    key,
  ]),
];

export function PaymentLayoutSection({
  menu,
  mayEdit,
  denied,
  templates,
}: {
  menu: UseQueryResult<BotMenuConfigResponse>;
  mayEdit: boolean;
  denied: boolean;
  templates: readonly TemplateViewResponse[] | undefined;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: !denied });
  const setting = settings.data?.settings.find(
    (entry) => entry.key === PAYMENT_BUTTON_LAYOUT_SETTING,
  );
  const oldStyles = inlineButtonStylesSchema.safeParse(
    settings.data?.settings.find((entry) => entry.key === 'bot.inline_buttons')?.value,
  );
  const stored = paymentButtonLayoutsSchema.safeParse(setting?.value);
  const bots = menu.data?.bots ?? [];
  const [selectedBot, setSelectedBot] = useState('');
  const [selectedButton, setSelectedButton] = useState<InlineButtonKey>('payment.copy_card');
  const [example, setExample] = useState<keyof typeof EXAMPLES>('card');
  const [draft, setDraft] = useState<{
    bot: string;
    layout: PaymentButtonLayout;
    version: number | null;
  } | null>(null);
  const bot =
    draft?.bot ??
    (selectedBot ||
      bots.find((entry) => entry.botStatus === 'ACTIVE')?.botInstanceId ||
      bots[0]?.botInstanceId);
  const previous =
    (stored.success && bot !== undefined ? stored.data.bots[bot] : undefined) ?? DEFAULT_LAYOUT;
  const layout = draft?.layout ?? previous;
  const parsed = paymentButtonLayoutSchema.safeParse(layout);
  const invalid = setting?.storedValueInvalid === true;
  const dirty =
    draft !== null && (invalid || JSON.stringify(draft.layout) !== JSON.stringify(previous));
  const stale = draft !== null && setting?.version !== draft.version;
  useUnsavedChanges(mayEdit && dirty);
  useReportDirty('payment-layout', mayEdit && dirty);

  const save = useMutation({
    mutationFn: saveSetting,
    onSuccess: async () => {
      submission.settle();
      await client.invalidateQueries({ queryKey: ['settings'] });
      setDraft(null);
      toast({ tone: 'ok', message: t('web.payment_layout_saved') });
    },
    onError: (error) => {
      submission.settleOn(error);
      toast({ tone: 'danger', message: t('web.payment_layout_failed'), error });
      void client.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const locked = !mayEdit || save.isPending || setting === undefined;
  const edit = (next: PaymentButtonLayout) => {
    if (bot === undefined || setting === undefined || locked) return;
    setDraft({ bot, layout: next, version: draft === null ? setting.version : draft.version });
  };
  const saveNow = () => {
    if (!parsed.success || draft === null || stale || locked) return;
    const values = { ...(stored.success ? stored.data.bots : {}) };
    if (parsed.data.rows.length === 0 && Object.keys(parsed.data.appearances).length === 0) {
      delete values[draft.bot];
    } else {
      values[draft.bot] = parsed.data;
    }
    const command = {
      key: PAYMENT_BUTTON_LAYOUT_SETTING,
      value: { bots: values },
      expectedVersion: draft.version,
    };
    save.mutate({ ...command, idempotencyKey: submission.current(command) });
  };
  const look = layout.appearances[selectedButton] ?? {};
  const changeLook = (next: PaymentButtonLook) => {
    const appearances = { ...layout.appearances };
    if (next.title === undefined && next.emoji === undefined && next.style === undefined) {
      delete appearances[selectedButton];
    } else {
      appearances[selectedButton] = next;
    }
    edit({ ...layout, appearances });
  };
  const nameOf = (key: InlineButtonKey) => t(INLINE_BUTTON_NAME[key]);
  const faceOf = (key: InlineButtonKey) => {
    const definition = inlineButtonDefinition(key);
    const inherited = templates?.find((one) => one.key === definition.label)?.body;
    const text = inherited !== undefined && !inherited.includes('{') ? inherited : nameOf(key);
    const appearance = layout.appearances[key];
    return {
      key,
      label: appearance === undefined ? text : paymentButtonText(key, text, appearance),
      look: appearance?.style ?? inlineButtonStyleOf(key, oldStyles.success ? oldStyles.data : {}),
      iconSlot: null,
    };
  };
  const named = new Set(layout.rows.flat());
  const shown = new Set<InlineButtonKey>(EXAMPLES[example].flat());
  const preview = [
    ...layout.rows.map((row) => row.filter((key) => shown.has(key))),
    ...EXAMPLES[example].map((row) => row.filter((key) => !named.has(key))),
  ].filter((row) => row.length > 0);
  const editorRows = [
    ...layout.rows,
    ...STARTING_ROWS.map((row) => row.filter((key) => !named.has(key))).filter(
      (row) => row.length > 0,
    ),
  ];

  return (
    <Card
      title={t('web.payment_layout_title')}
      className="br-payment"
      hint={t('web.bx_layout_pay_guide')}
    >
      <StateSwitch query={settings} denied={denied} isEmpty={false}>
        <StateSwitch query={menu} isEmpty={false}>
          {bot === undefined ? (
            <Banner tone="info">{t('web.payment_layout_no_bot')}</Banner>
          ) : (
            <>
              {invalid && <Banner tone="warn">{t('web.payment_layout_stored_invalid')}</Banner>}
              {!mayEdit && <Banner tone="info">{t('web.scl_denied_edit')}</Banner>}
              {stale && <Banner tone="warn">{t('web.ib_changed_elsewhere')}</Banner>}
              <Field htmlFor="payment-layout-bot" label={t('web.payment_layout_bot')}>
                <Select
                  id="payment-layout-bot"
                  value={bot}
                  disabled={dirty || save.isPending}
                  onChange={(event) => {
                    setSelectedBot(event.target.value);
                    setDraft(null);
                  }}
                >
                  {bots.map((entry) => (
                    <option key={entry.botInstanceId} value={entry.botInstanceId}>
                      @{entry.username}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="br-split">
                <div className="br-arrange">
                  <h3>
                    <Icon name="layers" size={16} />
                    {t('web.bx_layout_order')}
                    <small>
                      {formatNumber(editorRows.flat().length)} {t('web.bx_button_count')}
                    </small>
                  </h3>
                  <LayoutDnd
                    className="scl-dnd"
                    label={t('web.payment_layout_title')}
                    layout={{ rows: editorRows, free: [] }}
                    rules={{ maxPerRow: PAYMENT_BUTTON_ROW_MAX, allowFree: false }}
                    disabled={locked}
                    nameOf={(key) => nameOf(key as InlineButtonKey)}
                    onSelect={(key) => setSelectedButton(key as InlineButtonKey)}
                    onChange={({ rows }) =>
                      edit({
                        ...layout,
                        rows: rows.map((row) => row.map((key) => key as InlineButtonKey)),
                      })
                    }
                    renderItem={(key) => {
                      const face = faceOf(key as InlineButtonKey);
                      return (
                        <>
                          <Icon name="grip" size={15} />
                          <span
                            data-selected={selectedButton === key}
                            className={`menu-preview-key bb-style-${face.look}`}
                          >
                            {face.label}
                          </span>
                        </>
                      );
                    }}
                  />
                </div>
                <div className="br-details">
                  <div className="br-editor">
                    <h3>
                      <Icon name="edit" size={16} />
                      {t('web.payment_layout_look')} · {nameOf(selectedButton)}
                    </h3>
                    <Field
                      label={t('web.payment_layout_title_override')}
                      htmlFor="payment-layout-title"
                    >
                      <input
                        className="input"
                        id="payment-layout-title"
                        disabled={locked}
                        maxLength={64}
                        placeholder={t('web.payment_layout_inherit')}
                        value={look.title ?? ''}
                        onChange={(event) =>
                          changeLook({ ...look, title: event.target.value || undefined })
                        }
                      />
                    </Field>
                    <Field label={t('web.payment_layout_emoji')} htmlFor="payment-layout-emoji">
                      <input
                        className="input"
                        id="payment-layout-emoji"
                        disabled={locked}
                        maxLength={24}
                        placeholder={t('web.payment_layout_inherit')}
                        value={look.emoji ?? ''}
                        onChange={(event) =>
                          changeLook({ ...look, emoji: event.target.value || undefined })
                        }
                      />
                    </Field>
                    <Field label={t('web.ib_style')} htmlFor="payment-layout-color">
                      <Select
                        id="payment-layout-color"
                        disabled={locked}
                        value={look.style ?? ''}
                        onChange={(event) => {
                          const style = INLINE_BUTTON_STYLES.find(
                            (option) => option === event.target.value,
                          );
                          changeLook({ ...look, style });
                        }}
                      >
                        <option value="">{t('web.payment_layout_inherit')}</option>
                        {INLINE_BUTTON_STYLES.map((style) => (
                          <option key={style} value={style}>
                            {t(`web.bb_style_${style}`)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <div className="br-preview">
                    <h3>
                      <Icon name="devices" size={16} />
                      {t('web.payment_layout_preview')}
                    </h3>
                    <Field
                      label={t('web.payment_layout_preview_state')}
                      htmlFor="payment-layout-preview"
                    >
                      <Select
                        id="payment-layout-preview"
                        value={example}
                        onChange={(event) =>
                          setExample(event.target.value as keyof typeof EXAMPLES)
                        }
                      >
                        {Object.keys(EXAMPLES).map((key) => (
                          <option key={key} value={key}>
                            {t(EXAMPLE_LABELS[key as keyof typeof EXAMPLES])}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div className="br-phone">
                      <PreviewKeyboard
                        rows={preview.map((row) => row.map(faceOf))}
                        label={t('web.payment_layout_preview')}
                        testId="payment-layout-preview"
                      />
                    </div>
                  </div>
                </div>
              </div>
              {!parsed.success && <Banner tone="warn">{t('web.payment_layout_invalid')}</Banner>}
              <div className="row br-save">
                {dirty && <span className="muted small">{t('web.scl_unsaved')}</span>}
                <span className="spacer" />
                {draft !== null && (
                  <Button variant="ghost" disabled={save.isPending} onClick={() => setDraft(null)}>
                    {t('web.payment_layout_discard')}
                  </Button>
                )}
                <Button variant="ghost" disabled={locked} onClick={() => edit(DEFAULT_LAYOUT)}>
                  {t('web.scl_reset')}
                </Button>
                <Button
                  variant="primary"
                  disabled={locked || !dirty || stale || !parsed.success}
                  onClick={saveNow}
                >
                  {t('web.scl_save')}
                </Button>
              </div>
              {save.isError && <ErrorReport error={save.error} />}
            </>
          )}
        </StateSwitch>
      </StateSwitch>
    </Card>
  );
}
