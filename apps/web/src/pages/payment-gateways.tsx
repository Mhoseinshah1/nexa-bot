import { persianDigits } from '../digits';
import { Icon, type IconName } from '../ui/icons';
import { ChipGroup } from './commerce-parts';
import { TetraPayConsolePanel } from './tetrapay-console';
import { useState, type ReactNode } from 'react';
import { Drawer } from '../ui/overlays';
import { ProtocolDocBox } from '../ui/protocol-doc-box';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MAX,
  PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MIN,
  TONPAYS_PAYMENT_LINKS,
  TONPAYS_V2_MODES,
  TONPAYS_V2_SOURCES,
  DEFAULT_TONPAYS_V2_MODE,
  DEFAULT_TONPAYS_V2_SOURCE,
  tonPaysPaymentLinkSchema,
  tonPaysV2ModeSchema,
  tonPaysV2SourceSchema,
  tonPaysV2WebOriginSchema,
  tonPaysV2ReturnUrlSchema,
  formatBasisPointsPercent,
  normaliseAllowlistEntry,
  normaliseCustomGatewayBaseUrl,
  parsePercentBasisPoints,
  routeTakesCustomerFee,
  takesFixedRate,
  type PaymentGatewayListResponse,
  type PaymentGatewayProvider,
  type PaymentGatewayView,
  type PaymentRouteUnofferableReason,
  type SalesCurrencyCode,
  type SetPaymentGatewayStatusRequest,
  type TonPaysPaymentLink,
} from '@nexa/contracts';
import {
  ApiError,
  checkPaymentGatewayCredential,
  fetchPaymentGateways,
  setPaymentGatewayCredential,
  setPaymentGatewayEndpoint,
  setPaymentGatewayWebhookSecret,
  setPaymentGatewayVerifyKey,
  setPaymentGatewayStatus,
  updatePaymentGateway,
} from '../api/client';
import { formatMoneyText, formatTimestamp, formatNumber, formatPercent } from '../format';
import { useSubmissionKey } from '../submission-key';
import { queryState } from '../view-state';
import { t } from '../i18n/web.fa';
import { paymentMethodPath } from '../payment-method-routes';
import { useLinkHandler } from '../router';
import { messageFor } from './settings';
import { gatewayEnableRefusalText, gatewayRequestRefusalText } from '../error-text';
import { FxSection } from './fx-section';
import {
  Disclosure,
  Badge,
  Banner,
  Card,
  CellMain,
  Empty,
  CopyButton,
  Field,
  Ltr,
  PageHead,
  StateSwitch,
  TabPanel,
  ToggleRow,
  useToast,
  useUnsavedChanges,
  type Column,
  Num,
  SecretInput,
} from '../ui/kit';
import { ErrorRef } from '../ui/technical-details';
import { ListFreshness } from '../ui/list-search';
import { saveChangedSecrets } from '../ui/secret-form';

/** TonPays' two routes share one signature scheme and one set of texts (R7). */
function isTonPaysRoute(provider: string | null | undefined): boolean {
  return provider === 'TONPAYS' || provider === 'TONPAYS_TELEGRAM';
}

/** The text key of the webhook-secret field: TetraPay and TonPays each have their own words. */
/** What one secret step sends: the route and the value as typed when Save was pressed. */
interface SecretArgs {
  readonly provider: string;
  readonly value: string;
}

type ApiKeyArgs = SecretArgs & { readonly confirmOpenObligations?: true };

function secretKeyOf(
  keying: string | null,
  part: 'input' | 'hint' | 'save',
):
  | 'web.payment_gateway_tetrapay_secret_input'
  | 'web.payment_gateway_tetrapay_secret_hint'
  | 'web.payment_gateway_tetrapay_secret_save'
  | 'web.payment_gateway_tonpays_secret_input'
  | 'web.payment_gateway_tonpays_secret_hint'
  | 'web.payment_gateway_tonpays_secret_save'
  | 'web.payment_gateway_tonpays_v2_secret_input'
  | 'web.payment_gateway_tonpays_v2_secret_hint'
  | 'web.payment_gateway_tonpays_v2_secret_save'
  | 'web.payment_gateway_webhook_secret_input'
  | 'web.payment_gateway_webhook_secret_hint'
  | 'web.payment_gateway_webhook_secret_save' {
  if (keying === 'TETRAPAY') return `web.payment_gateway_tetrapay_secret_${part}`;
  if (isTonPaysRoute(keying)) return `web.payment_gateway_tonpays_secret_${part}`;
  if (keying === 'TONPAYS_V2') return `web.payment_gateway_tonpays_v2_secret_${part}`;
  return `web.payment_gateway_webhook_secret_${part}`;
}

/**
 * Payment routes — which ways a customer may pay, and under what conditions.
 *
 * Not the same screen as Payment accounts, and the distinction is the whole point: an
 * account is WHERE the money goes, a route is WHETHER this way of paying is offered to
 * this customer at all. The legacy system keeps both under `💎 مالی` and this product
 * keeps them apart, because `payments.accounts.edit` and `payments.gateways.edit` are
 * different authorities with different blast radii.
 *
 * **No Add, and no Delete.** A route is `(tenant, provider)` where the provider comes
 * from a closed catalogue of what this release can actually operate, so the roster is
 * fixed by construction — the shape `WEB-BR-012` reads off the legacy panel, a fixed
 * eleven with no Add Gateway. `web.payment_gateways_hint` says so on the screen, because
 * a missing button an operator cannot explain is a defect report.
 *
 * **Two writes, two buttons, two audit rows.** Change the configuration, or switch the
 * route on and off. Separate because switching off a payment route is the one change a
 * customer notices immediately, and folding it into the form would make "who stopped
 * accepting card-to-card, and when" answerable only by diffing two payloads.
 *
 * **A credential is write-only.** A route that needs one (TonPays, WP11A) shows whether
 * its API key is configured and when it was last replaced — never the key, and never a
 * masked copy in a field that could be resubmitted. Replacing it is its own form with an
 * empty input, and enabling the route is refused by the server until one is stored. The
 * callback URL is generated by the server and shown for diagnostics, never edited.
 *
 * **`0` means "no condition", everywhere.** It is the legacy form's own semantics
 * (`WEB-BR-014`) and it is kept consistent across the amount bounds and the three
 * eligibility counters so an operator holds one convention rather than two.
 */

const EMPTY_FORM = {
  displayName: '',
  instructions: '',
  minAmountMinor: '0',
  maxAmountMinor: '0',
  activateAfterPayments: '0',
  deactivateAfterPayments: '0',
  activateAfterAccountDays: '0',
  sortOrder: '0',
  topupCashbackPercent: '0',
  /**
   * The customer's gateway fee as the operator types it — up to two decimals, `5.25` —
   * turned into basis points by the one contracts parser at save (WP18). Only a route
   * that settles through `GATEWAY` shows the field.
   */
  customerFeePercent: '0',
  /**
   * A `FIXED_RATE` route's conversion rate (Package A): the sales currency's minor units
   * per ONE provider unit — for Telegram Stars, what one Star costs. Empty means "not
   * set": such a route cannot be switched on, and the server says so.
   */
  providerUnitRate: '',
  /*
   * The two purpose switches (customer UX completion §D/§F). ON by default, which is
   * the state every route starts in; the form shows both so an operator who switches
   * one off can see the other is still on.
   */
  allowServicePurchase: true,
  allowWalletTopup: true,
  /** R11 B7: offered only to customers with a verified phone number. Off by default. */
  requiresVerifiedPhone: false,
  /** The TONPAYS (website) route's payment link: its Telegram bot by default. */
  tonpaysPaymentLink: 'TELEGRAM_BOT' as TonPaysPaymentLink,
  tonpaysV2Mode: DEFAULT_TONPAYS_V2_MODE,
  tonpaysV2Source: DEFAULT_TONPAYS_V2_SOURCE,
  tonpaysV2WebOrigin: '',
  tonpaysV2ReturnUrl: '',
};

type FormState = typeof EMPTY_FORM;

const TONPAYS_LINK_LABELS = {
  TELEGRAM_BOT: 'web.payment_gateway_tonpays_link_bot',
  WEB: 'web.payment_gateway_tonpays_link_web',
} as const satisfies Record<TonPaysPaymentLink, string>;

const TONPAYS_V2_MODE_LABELS = {
  HOSTED: 'web.payment_gateway_tonpays_v2_hosted',
  CUSTOM: 'web.payment_gateway_tonpays_v2_custom',
} as const;

const TONPAYS_V2_SOURCE_LABELS = {
  TELEGRAM: 'web.payment_gateway_tonpays_v2_telegram',
  WEB: 'web.payment_gateway_tonpays_v2_web',
} as const;

function formOf(gateway: PaymentGatewayView): FormState {
  return {
    displayName: gateway.displayName ?? '',
    instructions: gateway.instructions ?? '',
    minAmountMinor: gateway.minAmountMinor,
    maxAmountMinor: gateway.maxAmountMinor,
    activateAfterPayments: String(gateway.eligibility.activateAfterPayments),
    deactivateAfterPayments: String(gateway.eligibility.deactivateAfterPayments),
    activateAfterAccountDays: String(gateway.eligibility.activateAfterAccountDays),
    sortOrder: String(gateway.sortOrder),
    topupCashbackPercent: String(gateway.topupCashbackPercent),
    // Reopens as it was typed: 525 basis points is `5.25`, never `5.250000001`.
    customerFeePercent: formatBasisPointsPercent(gateway.customerFeeBasisPoints),
    providerUnitRate: gateway.conversion.rateMinor ?? '',
    allowServicePurchase: gateway.allowServicePurchase,
    allowWalletTopup: gateway.allowWalletTopup,
    requiresVerifiedPhone: gateway.requiresVerifiedPhone,
    tonpaysPaymentLink: gateway.tonpaysPaymentLink,
    tonpaysV2Mode: gateway.tonpaysV2Mode ?? DEFAULT_TONPAYS_V2_MODE,
    tonpaysV2Source: gateway.tonpaysV2Source ?? DEFAULT_TONPAYS_V2_SOURCE,
    tonpaysV2WebOrigin: gateway.tonpaysV2WebOrigin ?? '',
    tonpaysV2ReturnUrl: gateway.tonpaysV2ReturnUrl ?? '',
  };
}

function tonPaysV2ConfigOf(form: FormState) {
  const { tonpaysV2Mode, tonpaysV2Source } = form;
  const origin = form.tonpaysV2WebOrigin.trim();
  const returnUrl = form.tonpaysV2ReturnUrl.trim();
  const parsedOrigin = tonPaysV2WebOriginSchema.nullable().safeParse(origin || null);
  if (
    !parsedOrigin.success ||
    (tonpaysV2Mode === 'CUSTOM' && tonpaysV2Source === 'WEB' && parsedOrigin.data === null)
  ) {
    throw new Error(t('web.payment_gateway_tonpays_v2_origin_invalid'));
  }
  const parsedReturnUrl = tonPaysV2ReturnUrlSchema.nullable().safeParse(returnUrl || null);
  if (!parsedReturnUrl.success) {
    throw new Error(t('web.payment_gateway_tonpays_v2_return_invalid'));
  }
  return {
    tonpaysV2Mode,
    tonpaysV2Source,
    tonpaysV2WebOrigin: parsedOrigin.data,
    tonpaysV2ReturnUrl: parsedReturnUrl.data,
  };
}

function TonPaysV2ConfigFields({
  form,
  setForm,
}: {
  form: FormState;
  setForm: (form: FormState) => void;
}) {
  return (
    <>
      <Field label={t('web.payment_gateway_tonpays_v2_mode')} htmlFor="pg-tonpays-v2-mode">
        <select
          id="pg-tonpays-v2-mode"
          className="input"
          value={form.tonpaysV2Mode}
          onChange={(event) =>
            setForm({ ...form, tonpaysV2Mode: tonPaysV2ModeSchema.parse(event.target.value) })
          }
        >
          {TONPAYS_V2_MODES.map((value) => (
            <option key={value} value={value}>
              {t(TONPAYS_V2_MODE_LABELS[value])}
            </option>
          ))}
        </select>
      </Field>
      {form.tonpaysV2Mode === 'CUSTOM' && (
        <Field label={t('web.payment_gateway_tonpays_v2_source')} htmlFor="pg-tonpays-v2-source">
          <select
            id="pg-tonpays-v2-source"
            className="input"
            value={form.tonpaysV2Source}
            onChange={(event) =>
              setForm({ ...form, tonpaysV2Source: tonPaysV2SourceSchema.parse(event.target.value) })
            }
          >
            {TONPAYS_V2_SOURCES.map((value) => (
              <option key={value} value={value}>
                {t(TONPAYS_V2_SOURCE_LABELS[value])}
              </option>
            ))}
          </select>
        </Field>
      )}
      {form.tonpaysV2Mode === 'CUSTOM' && form.tonpaysV2Source === 'WEB' && (
        <Field
          label={t('web.payment_gateway_tonpays_v2_origin')}
          hint={t('web.payment_gateway_tonpays_v2_origin_hint')}
          htmlFor="pg-tonpays-v2-origin"
        >
          <input
            id="pg-tonpays-v2-origin"
            className="input"
            dir="ltr"
            type="url"
            required
            value={form.tonpaysV2WebOrigin}
            onChange={(event) => setForm({ ...form, tonpaysV2WebOrigin: event.target.value })}
          />
        </Field>
      )}
      <Field label={t('web.payment_gateway_tonpays_v2_return')} htmlFor="pg-tonpays-v2-return">
        <input
          id="pg-tonpays-v2-return"
          className="input"
          dir="ltr"
          type="url"
          value={form.tonpaysV2ReturnUrl}
          onChange={(event) => setForm({ ...form, tonpaysV2ReturnUrl: event.target.value })}
        />
      </Field>
    </>
  );
}

/**
 * The route's name for an operator: what they called it, or the product's own name.
 *
 * A null `displayName` is not blank — it means the installation has not renamed the
 * route — so the table says which of the two it is looking at rather than showing an
 * empty cell an operator would try to fill.
 */
function nameOf(gateway: PaymentGatewayView): string {
  if (gateway.displayName !== null) return gateway.displayName;
  switch (gateway.provider) {
    case 'MANUAL_TRANSFER':
      return t('web.payment_gateway_provider_manual_transfer');
    case 'TONPAYS':
      return t('web.payment_gateway_provider_tonpays');
    case 'TELEGRAM_STARS':
      return t('web.payment_gateway_provider_telegram_stars');
    case 'TONPAYS_TELEGRAM':
      return t('web.payment_gateway_provider_tonpays_telegram');
    case 'TONPAYS_V2':
      return t('web.payment_gateway_provider_tonpays_v2');
    case 'NOWPAYMENTS':
      return t('web.payment_gateway_provider_nowpayments');
    case 'CENTRALPAY':
      return t('web.payment_gateway_provider_centralpay');
    case 'TETRAPAY':
      return t('web.payment_gateway_provider_tetrapay');
    case 'RIALIT':
      return t('web.payment_gateway_provider_rialit');
    case 'CUSTOM':
      return t('web.payment_gateway_provider_custom');
  }
}

/**
 * The routes whose adapter offers a safe, read-only credential check
 * (`docs/nowpayments-gateway-audit.md` §5.7). The server refuses any other; the button is
 * simply not drawn for them.
 */
const CHECKABLE_PROVIDERS: ReadonlySet<string> = new Set(['NOWPAYMENTS', 'CUSTOM']);

/**
 * Round 10 C1: the allow-list as the operator typed it, one entry a line, normalised by the
 * contract's own parser — or null when a line is not an address or a CIDR (or there are too
 * many). Refused here rather than rewritten; the server parses the same function again.
 */
export function allowlistOf(text: string): string[] | null {
  const lines = text
    .split(/[\n,]/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const entries: string[] = [];
  for (const line of lines) {
    const entry = normaliseAllowlistEntry(line);
    if (entry === null) return null;
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries.length > 32 ? null : entries;
}

/** A form's title, naming the route it is open on when that route is on screen. */
function titled(title: string, row: PaymentGatewayView | undefined): string {
  return row === undefined ? title : `${title} — ${nameOf(row)}`;
}

/**
 * A bound, or the words for "no bound". `0` is off, on both sides.
 *
 * `formatMoneyText` rather than `formatMoney`, because this is a table cell and the
 * amount and its unit belong together in one string here. Never abbreviated and never
 * rounded — a limit an operator reads as 5,000,000 and typed as 500,000 is the wrong
 * kind of surprise.
 */
function boundOf(minor: string, currency: SalesCurrencyCode): string {
  return minor === '0'
    ? t('web.payment_gateway_unbounded')
    : formatMoneyText({ amountMinor: minor, currency });
}

/** Digits only, and anything else becomes zero — which is this form's "no condition". */
function counted(value: string): number {
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * A minor-unit amount as a decimal STRING, never a number — or `null` when what was
 * typed is not one.
 *
 * The browser must not COMPUTE it: JSON has no bigint and a `number` is the float the
 * money model refuses, silently, above 2^53.
 *
 * It must not SILENTLY CORRECT it either, which is what this used to do. Deleting every
 * non-digit turned `-100` into a positive `100` and `1e6` into `16`, then submitted the
 * result as though the operator had typed it. The server saw a valid number and had
 * nothing to report. These two fields decide which customer payments a route accepts, so
 * a stored bound that differs from the one on screen is the write-only-setting failure
 * this codebase is organised against, with money attached.
 *
 * Grouping separators and Persian or Arabic-Indic digits ARE accepted, because those are
 * ways of writing the same number and an operator typing `۱٬۰۰۰٬۰۰۰` means exactly what
 * the digits say. A sign, a decimal point, an exponent or any other character is not a
 * formatting variant of a whole number of minor units, so it is refused rather than
 * reinterpreted, and the caller reports it against the field.
 *
 * Empty still means "no bound" and travels as `'0'`, unchanged.
 */
const GROUPING = /[\s,\u066C\u2009\u202F']/gu;

/**
 * The top-up gift as the whole percentage the route stores (Payment File 02 §17, D5), or
 * `null` when what was typed is not one: an integer from 0 to 100, in Latin, Persian or
 * Arabic-Indic digits, an optional trailing `%`. Refused rather than clamped or rounded —
 * `minorOf`'s rule: a stored figure that differs from the one on screen is the
 * write-only-setting failure, and this one decides how much money a customer is given.
 */
export function percentOf(value: string): number | null {
  const latin = value
    .trim()
    .replace(/[%\u066A]$/u, '')
    .trim()
    .replace(/[\u06F0-\u06F9]/gu, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/gu, (d) => String(d.charCodeAt(0) - 0x0660));
  if (!/^[0-9]{1,3}$/u.test(latin)) return null;
  const parsed = Number(latin);
  return parsed >= PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MIN &&
    parsed <= PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MAX
    ? parsed
    : null;
}

/**
 * Whether a route may carry a customer fee: it settles through `GATEWAY` (WP18). Asked of
 * the descriptor, never of the provider's name, so a new external route inherits it.
 */
/** Whether a route is priced by an operator-set rate (Package A: Telegram Stars). */
export function takesConversionRate(provider: string): boolean {
  return (
    provider in PAYMENT_GATEWAY_DESCRIPTORS &&
    takesFixedRate(PAYMENT_GATEWAY_DESCRIPTORS[provider as PaymentGatewayProvider].conversion)
  );
}

/**
 * The rate as the operator typed it: '' clears it (null), a positive whole number sets
 * it, anything else is `undefined` — refused in the form rather than corrected.
 */
export function conversionRateOf(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  const minor = minorOf(value);
  return minor === null || /^0+$/u.test(minor) ? undefined : minor;
}

/** Whether the route's form offers the customer fee: a gateway, and (R6 item 4) card-to-card. */
export function takesCustomerFee(provider: string): boolean {
  return (
    provider in PAYMENT_GATEWAY_DESCRIPTORS &&
    routeTakesCustomerFee(provider as PaymentGatewayProvider)
  );
}

export function minorOf(value: string): string | null {
  const latin = value
    .trim()
    .replace(GROUPING, '')
    .replace(/[\u06F0-\u06F9]/gu, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/gu, (d) => String(d.charCodeAt(0) - 0x0660));
  if (latin === '') return '0';
  if (!/^[0-9]+$/u.test(latin)) return null;
  return latin.replace(/^0+(?=\d)/u, '');
}

/**
 * `mayEdit` is passed, never derived from `denied`.
 *
 * The rule the Codex review of PR #34 established on the accounts screen, applied here
 * from the start: reaching this page takes `payments.gateways.view` and writing takes
 * `payments.gateways.edit`, which the service charges on its own. So the two keys are
 * genuinely different questions, and deriving the page from `denied` would hand the
 * seeded view-only roles (operator, observer) every control and teach them about the
 * refusal by pressing one. Drawing a control nobody may use is `UNK-ADM-001` from the
 * other end.
 */
export function PaymentGatewaysPage({
  denied,
  mayEdit,
  maySettingsEdit = false,
  tabs,
  panel,
  provider,
  extraActions,
  listActions,
}: {
  denied: boolean;
  mayEdit: boolean;
  /** `settings.view` and `settings.edit`, for the FX section's per-source switches. */
  maySettingsEdit?: boolean;
  /**
   * UX Batch 01, item 8: set, this is ONE payment method's view — its settings, its
   * actions and the forms they open, directly beneath, on a page of its own. Unset, this is
   * the list, where each route links to its own view and nothing is edited in place.
   *
   * The list used to carry every route's actions and open every form at the foot of one
   * long page, so pressing «ویرایش» on the first row jumped the operator past the whole
   * table to a form for a route they could no longer see.
   */
  provider?: PaymentGatewayProvider;
  /** Extra controls drawn beside the route's own actions (card-to-card: add a card). */
  extraActions?: ReactNode;
  listActions?: ReactNode;
  /** The Configuration / Health tab strip (program §11), drawn under the page head. */
  tabs?: ReactNode;
  /**
   * The tabpanel the configuration is drawn INSIDE when the strip is shown, so the selected
   * tab's `aria-controls` names the element that holds this content (Codex review of #160).
   */
  panel?: { readonly id: string; readonly labelledBy: string };
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();

  const gateways = useQuery({
    queryKey: ['payment-gateways'],
    queryFn: () => fetchPaymentGateways(),
    enabled: !denied,
  });

  /** Null while nothing is open; a provider while one route is being configured. */
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);

  const rows = gateways.data?.gateways ?? [];
  /** Null while no key form is open; a provider while its API key is being replaced. */
  const [keying, setKeying] = useState<string | null>(null);
  /*
   * The key the operator is typing, and nowhere else: it is sent once, then cleared, and
   * the page never receives a key back to put here.
   */
  const [apiKey, setApiKey] = useState('');
  const [confirmTonPaysRotation, setConfirmTonPaysRotation] = useState(false);
  const keyed = useSubmissionKey();
  /** A signed route's webhook secret, typed and sent once, exactly like the key. */
  const [webhookSecret, setWebhookSecret] = useState('');
  const secretKeyed = useSubmissionKey();
  /** A route's separate verify key (CentralPay), typed and sent once, exactly like the key. */
  const [verifyKey, setVerifyKey] = useState('');
  const verifyKeyed = useSubmissionKey();
  const checkKeyed = useSubmissionKey();
  /*
   * Round 10 C1: the custom gateway's bridge — its base URL and callback allow-list. Neither is
   * a secret, so the drawer opens with the stored values to edit.
   */
  const [endpointUrl, setEndpointUrl] = useState('');
  const [endpointAllowlist, setEndpointAllowlist] = useState('');
  const endpointKeyed = useSubmissionKey();

  const reset = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  /** Closes the key drawer; whatever was typed in it goes with it. */
  const closeKeying = () => {
    setKeying(null);
    setApiKey('');
    setConfirmTonPaysRotation(false);
    setWebhookSecret('');
    setVerifyKey('');
    setEndpointUrl('');
    setEndpointAllowlist('');
  };

  const refresh = () => {
    void queries.invalidateQueries({ queryKey: ['payment-gateways'] });
  };

  const save = useMutation({
    mutationFn: () => {
      if (editing === null) throw new Error('nothing is being edited');
      /*
       * Refused here rather than rewritten. `minorOf` returns null for anything that is
       * not a whole number of minor units, and submitting a corrected value the operator
       * did not type is the failure it documents.
       */
      const min = minorOf(form.minAmountMinor);
      const max = minorOf(form.maxAmountMinor);
      if (min === null || max === null) {
        throw new Error(t('web.payment_gateway_amount_invalid'));
      }
      const gift = percentOf(form.topupCashbackPercent);
      if (gift === null) throw new Error(t('web.payment_gateway_topup_invalid'));
      const chargesFee = takesCustomerFee(editing);
      const fee = chargesFee ? parsePercentBasisPoints(form.customerFeePercent) : null;
      if (chargesFee && fee === null) {
        throw new Error(t('web.payment_gateway_customer_fee_invalid'));
      }
      const pricedByRate = takesConversionRate(editing);
      const rate = pricedByRate ? conversionRateOf(form.providerUnitRate) : null;
      if (rate === undefined) throw new Error(t('web.payment_gateway_rate_invalid'));
      const v2Config = editing === 'TONPAYS_V2' ? tonPaysV2ConfigOf(form) : {};
      const body = {
        provider: editing,
        displayName: form.displayName.trim() === '' ? null : form.displayName.trim(),
        instructions: form.instructions.trim() === '' ? null : form.instructions.trim(),
        minAmountMinor: min,
        maxAmountMinor: max,
        eligibility: {
          activateAfterPayments: counted(form.activateAfterPayments),
          deactivateAfterPayments: counted(form.deactivateAfterPayments),
          activateAfterAccountDays: counted(form.activateAfterAccountDays),
        },
        sortOrder: counted(form.sortOrder),
        /*
         * The route's top-up gift (Payment File 02 §17, D5), as the operator typed it and
         * `percentOf` accepted it. Each top-up snapshots it when created, so this changes
         * only top-ups created after the save.
         */
        topupCashbackPercent: gift,
        /*
         * The customer's gateway fee in basis points (WP18), for a gateway route only. A
         * manual route has no field and sends nothing, and the server keeps its zero.
         */
        ...(fee === null ? {} : { customerFeeBasisPoints: fee }),
        /*
         * The conversion rate (Package A), for a fixed-rate route only: sent always there,
         * so clearing the field clears the rate; never sent for any other route.
         */
        ...(pricedByRate ? { providerUnitRateMinor: rate } : {}),
        /*
         * Both switches, always, as the form shows them. The server defaults an ABSENT
         * switch to on for the previous release's client; a form that has the switch
         * and omitted it would silently turn a route back on for a purpose the
         * operator just switched off.
         */
        allowServicePurchase: form.allowServicePurchase,
        allowWalletTopup: form.allowWalletTopup,
        // R11 B7: always sent as shown, for the reason the two switches above are.
        requiresVerifiedPhone: form.requiresVerifiedPhone,
        // The link choice exists on the TONPAYS (website) route only; no other form has it.
        ...(editing === 'TONPAYS' ? { tonpaysPaymentLink: form.tonpaysPaymentLink } : {}),
        ...v2Config,
      };
      /*
       * The key is bound to the whole payload AND to which route is being written, so
       * correcting a value and pressing save again is a NEW command rather than a replay
       * the store refuses as a payload mismatch.
       */
      return updatePaymentGateway({
        ...body,
        idempotencyKey: submission.current(body),
      });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.payment_gateway_saved') });
      reset();
      refresh();
    },
    // A 5xx may have committed. A fresh key on the retry would be a second command.
    onError: (error) => submission.settleOn(error),
  });

  const toggle = useMutation({
    mutationFn: (
      input: Omit<SetPaymentGatewayStatusRequest, 'idempotencyKey'> & { provider: string },
    ) => setPaymentGatewayStatus({ ...input, idempotencyKey: submission.current(input) }),
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.payment_gateway_status_done') });
      refresh();
    },
    onError: (error) => submission.settleOn(error),
  });

  const credential = useMutation({
    // The route and the typed value are captured when Save is pressed (the fields stay
    // editable while an earlier step runs), never read from state mid-batch.
    mutationFn: ({ provider, value: apiKey, confirmOpenObligations }: ApiKeyArgs) => {
      const body = {
        provider,
        apiKey,
        ...(confirmOpenObligations === true ? { confirmOpenObligations } : {}),
      };
      return setPaymentGatewayCredential({
        ...body,
        // A new key for a new value, so correcting a mistyped key is a new command.
        idempotencyKey: keyed.current(body),
      });
    },
    onSuccess: () => {
      keyed.settle();
      setApiKey('');
      setConfirmTonPaysRotation(false);
      notify({ tone: 'ok', message: t('web.payment_gateway_credential_saved') });
      refresh();
    },
    onError: (error) => keyed.settleOn(error),
  });

  const secret = useMutation({
    mutationFn: ({ provider, value: webhookSecret }: SecretArgs) => {
      return setPaymentGatewayWebhookSecret({
        provider,
        secret: webhookSecret,
        idempotencyKey: secretKeyed.current({ provider, webhookSecret }),
      });
    },
    onSuccess: () => {
      secretKeyed.settle();
      setWebhookSecret('');
      notify({
        tone: 'ok',
        message: t(
          keying === 'TETRAPAY'
            ? 'web.payment_gateway_tetrapay_secret_saved'
            : keying === 'TONPAYS_V2'
              ? 'web.payment_gateway_tonpays_v2_secret_saved'
              : 'web.payment_gateway_webhook_secret_saved',
        ),
      });
      refresh();
    },
    onError: (error) => secretKeyed.settleOn(error),
  });

  const verify = useMutation({
    mutationFn: ({ provider, value: verifyKey }: SecretArgs) => {
      return setPaymentGatewayVerifyKey({
        provider,
        verifyKey,
        idempotencyKey: verifyKeyed.current({ provider, verifyKey }),
      });
    },
    onSuccess: () => {
      verifyKeyed.settle();
      setVerifyKey('');
      notify({ tone: 'ok', message: t('web.payment_gateway_verify_key_saved') });
      refresh();
    },
    onError: (error) => verifyKeyed.settleOn(error),
  });

  const endpoint = useMutation({
    mutationFn: () => {
      if (keying === null) throw new Error('no route is being keyed');
      const baseUrl = normaliseCustomGatewayBaseUrl(endpointUrl);
      if (baseUrl === null) throw new Error(t('web.payment_gateway_custom_endpoint_invalid'));
      const ipAllowlist = allowlistOf(endpointAllowlist);
      if (ipAllowlist === null) throw new Error(t('web.payment_gateway_custom_allowlist_invalid'));
      const body = { provider: keying, baseUrl, ipAllowlist };
      return setPaymentGatewayEndpoint({ ...body, idempotencyKey: endpointKeyed.current(body) });
    },
    onSuccess: () => {
      endpointKeyed.settle();
      notify({ tone: 'ok', message: t('web.payment_gateway_custom_endpoint_saved') });
      refresh();
    },
    onError: (error) => endpointKeyed.settleOn(error),
  });

  const check = useMutation({
    mutationFn: (provider: string) =>
      checkPaymentGatewayCredential({
        provider,
        /*
         * Stable intent only (Codex review of #141): an automatic retry of the same tap reuses
         * the key, so it is the same command — never a second provider call. The key is
         * retired once an answer is seen, so the operator's next check is a new command.
         */
        idempotencyKey: checkKeyed.current({ provider }),
      }),
    onSuccess: () => {
      checkKeyed.settle();
      notify({ tone: 'ok', message: t('web.payment_gateway_check_done') });
      refresh();
    },
    onError: (error) => checkKeyed.settleOn(error),
  });

  /*
   * One «ذخیره» for every secret of the drawer: an empty field keeps its stored value, only the
   * typed ones are sent (each through its own command), a failure is shown at its field with
   * the other fields' text kept, and the drawer closes only when everything sent succeeded.
   */
  const [savingSecrets, setSavingSecrets] = useState(false);
  const saveSecrets = async () => {
    if (keying === null) return;
    const provider = keying;
    const descriptor =
      PAYMENT_GATEWAY_DESCRIPTORS[keying as keyof typeof PAYMENT_GATEWAY_DESCRIPTORS];
    credential.reset();
    secret.reset();
    verify.reset();
    setSavingSecrets(true);
    try {
      const result = await saveChangedSecrets([
        {
          field: 'apiKey',
          value: apiKey,
          run: () =>
            credential.mutateAsync({
              provider,
              value: apiKey,
              ...(provider === 'TONPAYS_V2' && confirmTonPaysRotation
                ? { confirmOpenObligations: true }
                : {}),
            }),
        },
        {
          field: 'webhookSecret',
          value: descriptor?.webhookSecret === true ? webhookSecret : '',
          run: () => secret.mutateAsync({ provider, value: webhookSecret }),
        },
        {
          field: 'verifyKey',
          value: descriptor?.verifyKey === true ? verifyKey : '',
          run: () => verify.mutateAsync({ provider, value: verifyKey }),
        },
      ]);
      if (result.ok) setKeying(null);
    } finally {
      setSavingSecrets(false);
    }
  };

  const busy =
    savingSecrets ||
    save.isPending ||
    toggle.isPending ||
    credential.isPending ||
    secret.isPending ||
    verify.isPending ||
    endpoint.isPending ||
    check.isPending;
  const failure = save.error ?? toggle.error;

  /*
   * Dirty-state protection: an open route whose form differs from the row it was
   * opened from, or a key typed and not yet sent. Leaving the page asks first; the
   * key itself is never kept anywhere to come back to.
   */
  const editedRow = editing === null ? undefined : rows.find((row) => row.provider === editing);
  const formDirty =
    editedRow !== undefined && JSON.stringify(form) !== JSON.stringify(formOf(editedRow));
  const keyedRow = keying === null ? undefined : rows.find((row) => row.provider === keying);
  const needsTonPaysRotationConfirmation =
    keying === 'TONPAYS_V2' &&
    credential.error instanceof ApiError &&
    credential.error.details?.['reason'] === 'TONPAYS_V2_ROTATION_CONFIRMATION_REQUIRED';
  const endpointDirty =
    keyedRow?.endpoint != null &&
    (endpointUrl !== (keyedRow.endpoint.baseUrl ?? '') ||
      endpointAllowlist !== keyedRow.endpoint.ipAllowlist.join('\n'));
  const endpointUrlInvalid =
    endpointUrl.trim() !== '' && normaliseCustomGatewayBaseUrl(endpointUrl) === null;
  const endpointAllowlistInvalid = allowlistOf(endpointAllowlist) === null;
  useUnsavedChanges(
    mayEdit &&
      (formDirty ||
        (keying !== null &&
          (apiKey !== '' || webhookSecret !== '' || verifyKey !== '' || endpointDirty))),
  );

  /*
   * A route's write controls. Nothing at all for a view-only role: a drawn control nobody
   * may press is `UNK-ADM-001` from the other end.
   */
  const actionsFor = (
    row: PaymentGatewayView,
    group: 'all' | 'route' | 'keys' = 'all',
  ): ReactNode =>
    !mayEdit ? null : (
      <>
        {group !== 'keys' && (
          <button
            type="button"
            className="btn sm primary pm-edit"
            disabled={busy}
            onClick={() => {
              closeKeying();
              setEditing(row.provider);
              setForm(formOf(row));
            }}
          >
            <Icon name="edit" size={15} />
            {t('web.payment_gateway_edit')}
          </button>
        )}
        {group !== 'route' && row.credential.required && (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => {
              reset();
              setKeying(row.provider);
              setApiKey('');
              setConfirmTonPaysRotation(false);
              setWebhookSecret('');
              setVerifyKey('');
              // Round 10 C1: the bridge is not a secret; it opens as stored, to edit.
              setEndpointUrl(row.endpoint?.baseUrl ?? '');
              setEndpointAllowlist((row.endpoint?.ipAllowlist ?? []).join('\n'));
            }}
          >
            <Icon name="key" size={15} />
            {t(
              row.endpoint === null
                ? 'web.payment_gateway_credential_edit'
                : 'web.payment_gateway_custom_configure',
            )}
          </button>
        )}
        {group !== 'route' &&
          CHECKABLE_PROVIDERS.has(row.provider) &&
          row.credential.setAt !== null &&
          (row.endpoint === null || row.endpoint.baseUrl !== null) && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => check.mutate(row.provider)}
            >
              {/* Round 10 C1: the custom gateway's ping is the operator's connection test. */}
              <Icon name="activity" size={15} />
              {t(
                row.endpoint === null
                  ? 'web.payment_gateway_check'
                  : 'web.payment_gateway_test_connection',
              )}
            </button>
          )}
        {group !== 'keys' && (
          <>
            {row.status === 'ACTIVE' && (
              <button
                type="button"
                className="btn sm danger pm-off"
                disabled={busy}
                onClick={() => toggle.mutate({ provider: row.provider, status: 'DISABLED' })}
              >
                <Icon name="pause" size={14} />
                {t('web.payment_gateway_disable')}
              </button>
            )}
            {(row.status === 'DISABLED' || row.rolloutAudience !== 'AUTHORIZED_ADMINS') && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() =>
                  toggle.mutate({
                    provider: row.provider,
                    status: 'ACTIVE',
                    rolloutAudience: 'AUTHORIZED_ADMINS',
                  })
                }
              >
                <>
                  <Icon name="shield" size={15} />
                  {t('web.payment_gateway_enable_admins')}
                </>
              </button>
            )}
            {(row.status === 'DISABLED' || row.rolloutAudience === 'AUTHORIZED_ADMINS') && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() =>
                  toggle.mutate({
                    provider: row.provider,
                    status: 'ACTIVE',
                    rolloutAudience: 'ALL',
                  })
                }
              >
                <Icon name="play" size={14} />
                {t('web.payment_gateway_enable_public')}
              </button>
            )}
          </>
        )}
      </>
    );

  const columns: readonly Column<PaymentGatewayView>[] = [
    {
      key: 'name',
      header: t('web.payment_gateway_provider'),
      /*
       * The name as the route's link, and beneath it — one fact a line, as the demo stacks
       * them — the «نام پیش‌فرض» pill and when the route was last changed.
       */
      render: (row) => (
        <span className="gateways-lines gateways-name-cell">
          {/* Demo parity: the name is text; the route's page is the manage button of the
              actions column (list view only). */}
          <span className="strong">{nameOf(row)}</span>
          {row.displayName === null && (
            <span>
              <Badge tone="neutral" outline>
                {t('web.payment_gateway_name_default')}
              </Badge>
            </span>
          )}
          <span className="muted">
            {t('web.payment_gateway_updated')}:{' '}
            <span className="nowrap">{formatTimestamp(row.updatedAt)}</span>
          </span>
        </span>
      ),
    },
    {
      key: 'state',
      header: t('web.payment_gateway_state'),
      /*
       * The switch, and beneath it which purposes the route is on for. A route ACTIVE
       * with both purposes off is offered for nothing, and that is said in amber rather
       * than shown as an empty line an operator would read as "no restriction".
       */
      render: (row) => {
        const on = [
          row.allowServicePurchase ? t('web.gateway_allow_service_purchase') : null,
          row.allowWalletTopup ? t('web.gateway_allow_wallet_topup') : null,
        ].filter((label): label is string => label !== null);
        const pilot = row.rolloutAudience === 'AUTHORIZED_ADMINS';
        return (
          <CellMain
            primary={
              <span className="gateways-lines">
                <Badge tone={row.status === 'DISABLED' ? 'neutral' : pilot ? 'warn' : 'ok'} dot>
                  {t(
                    row.status === 'DISABLED'
                      ? 'web.payment_gateway_disabled'
                      : pilot
                        ? 'web.payment_gateway_pilot'
                        : 'web.payment_gateway_active_public',
                  )}
                </Badge>
                {row.tetraPayEnvironment === 'SANDBOX' && (
                  <Badge tone="warn">{t('web.tetrapay_sandbox')}</Badge>
                )}
              </span>
            }
            secondary={
              on.length === 0 ? (
                <Badge tone="warn">{t('web.gateway_allow_none')}</Badge>
              ) : (
                <span>
                  <span className="muted">{t('web.gateway_allow_column')}:</span>{' '}
                  <span>{on.join(' · ')}</span>
                </span>
              )
            }
          />
        );
      },
    },
    {
      key: 'amounts',
      header: t('web.payment_gateway_section_amounts'),
      wrap: 'tight',
      // Both bounds in one cell, each named: `0` on either side is "no bound".
      render: (row) => (
        <span className="gateways-lines">
          <span>
            <span className="muted">{t('web.payment_gateway_min')}:</span>{' '}
            {boundOf(row.minAmountMinor, row.currency)}
          </span>
          <span>
            <span className="muted">{t('web.payment_gateway_max')}:</span>{' '}
            {boundOf(row.maxAmountMinor, row.currency)}
          </span>
        </span>
      ),
    },
    {
      key: 'eligibility',
      header: t('web.payment_gateway_eligibility'),
      wrap: 'tight',
      /*
       * The thresholds as they are, and a dash when every one of them is off. Rendering
       * "0" three times would read as three conditions the operator has set to zero,
       * which is the opposite of what a zero means here.
       */
      render: (row) => {
        const parts = [
          row.eligibility.activateAfterPayments > 0
            ? `${t('web.payment_gateway_after_payments')}: ${formatNumber(row.eligibility.activateAfterPayments)}`
            : null,
          row.eligibility.deactivateAfterPayments > 0
            ? `${t('web.payment_gateway_until_payments')}: ${formatNumber(row.eligibility.deactivateAfterPayments)}`
            : null,
          row.eligibility.activateAfterAccountDays > 0
            ? `${t('web.payment_gateway_after_days')}: ${formatNumber(row.eligibility.activateAfterAccountDays)}`
            : null,
          // R11 B7 / NEXA v095 PR-4 C.
          row.requiresVerifiedPhone ? t('web.payment_gateway_verified_phone_list') : null,
        ].filter((part): part is string => part !== null);
        // One threshold a line, as the demo stacks them.
        return parts.length === 0 ? (
          '—'
        ) : (
          <span className="gateways-lines">
            {parts.map((part) => (
              <span key={part}>{part}</span>
            ))}
          </span>
        );
      },
    },
    {
      key: 'money',
      header: t('web.payment_gateway_section_money'),
      wrap: 'tight',
      /*
       * The top-up gift, the customer fee and — for a fixed-rate route — the Stars rate,
       * each on its own line and named, or a dash when the route carries none of them.
       * A fixed-rate route with no rate says so in amber: it cannot be switched on.
       */
      render: (row) => {
        const lines = [
          row.topupCashbackPercent === 0 ? null : (
            <span key="gift">
              <span className="muted">{t('web.payment_gateway_topup_gift')}:</span>{' '}
              <Num value={formatPercent(row.topupCashbackPercent)} />
            </span>
          ),
          row.customerFeeBasisPoints === 0 ? null : (
            <span key="fee">
              <span className="muted">{t('web.payment_gateway_customer_fee')}:</span>{' '}
              <Num value={formatPercent(formatBasisPointsPercent(row.customerFeeBasisPoints))} />
            </span>
          ),
          !row.conversion.rateRequired ? null : (
            <span key="rate">
              <span className="muted">{t('web.payment_gateway_rate_column')}:</span>{' '}
              {row.conversion.rateMinor === null ? (
                <Badge tone="warn">{t('web.payment_gateway_rate_missing')}</Badge>
              ) : (
                <Num signed value={`${boundOf(row.conversion.rateMinor, row.currency)} = ⭐ 1`} />
              )}
            </span>
          ),
        ].filter((line) => line !== null);
        return lines.length === 0 ? '—' : <span className="gateways-lines">{lines}</span>;
      },
    },
    {
      key: 'credential',
      header: t('web.payment_gateway_credential'),
      /*
       * The STATE of the key, from its set-at time alone. The dots are a label, not a
       * value: there is no field here that holds or could resubmit anything.
       */
      render: (row) =>
        !row.credential.required ? (
          <span className="muted small">{t('web.payment_gateway_credential_none')}</span>
        ) : row.credential.setAt === null ? (
          <Badge tone="warn">{t('web.payment_gateway_credential_missing')}</Badge>
        ) : (
          <span className="gateways-lines">
            <span className="gateways-stack">
              <Badge tone="ok">{t('web.payment_gateway_credential_configured')}</Badge>
              <span className="muted small">{formatTimestamp(row.credential.setAt)}</span>
            </span>
            {/* A signed route's IPN secret: its state alone, never a value. */}
            {(row.credential.webhookSecretSupported || row.credential.webhookSecretRequired) && (
              <span className="gateways-stack">
                {row.credential.webhookSecretSetAt === null ? (
                  // Optional (TetraPay): not having one is a choice, not a gap.
                  <Badge
                    tone={
                      row.credential.webhookSecretRequired || isTonPaysRoute(row.provider)
                        ? 'warn'
                        : 'neutral'
                    }
                  >
                    {t(
                      row.credential.webhookSecretRequired
                        ? row.provider === 'TONPAYS_V2'
                          ? 'web.payment_gateway_tonpays_v2_secret_missing'
                          : 'web.payment_gateway_webhook_secret_missing'
                        : isTonPaysRoute(row.provider)
                          ? 'web.payment_gateway_tonpays_signature_off'
                          : 'web.payment_gateway_tetrapay_secret_optional',
                    )}
                  </Badge>
                ) : (
                  <>
                    <Badge tone="ok">
                      {t(
                        row.provider === 'TONPAYS_V2'
                          ? 'web.payment_gateway_tonpays_v2_secret_configured'
                          : 'web.payment_gateway_webhook_secret_configured',
                      )}
                    </Badge>
                    <span className="muted small">
                      {isTonPaysRoute(row.provider)
                        ? `${t('web.payment_gateway_tonpays_secret_set_at')} ${formatTimestamp(row.credential.webhookSecretSetAt)}`
                        : formatTimestamp(row.credential.webhookSecretSetAt)}
                    </span>
                  </>
                )}
              </span>
            )}
            {/* Round 10 C1: the custom gateway's bridge address (not a secret: shown). */}
            {row.endpoint !== null && (
              <span className="gateways-stack">
                {row.endpoint.baseUrl === null ? (
                  <Badge tone="warn">{t('web.payment_gateway_custom_endpoint_missing')}</Badge>
                ) : (
                  <Ltr>{row.endpoint.baseUrl}</Ltr>
                )}
              </span>
            )}
            {/* A route's separate verify key (CentralPay): its state alone, never a value. */}
            {row.credential.verifyKeyRequired && (
              <span className="gateways-stack">
                {row.credential.verifyKeySetAt === null ? (
                  <Badge tone="warn">{t('web.payment_gateway_verify_key_missing')}</Badge>
                ) : (
                  <>
                    <Badge tone="ok">{t('web.payment_gateway_verify_key_configured')}</Badge>
                    <span className="muted small">
                      {formatTimestamp(row.credential.verifyKeySetAt)}
                    </span>
                  </>
                )}
              </span>
            )}
            {/* The last credential check: when, and its machine result for diagnosis. */}
            {row.credential.lastCheckAt !== null && row.credential.lastCheckResult !== null && (
              <span className="gateways-stack">
                <span>
                  <span className="muted">{t('web.payment_gateway_last_check')}:</span>{' '}
                  <Badge tone={row.credential.lastCheckResult === 'ok' ? 'ok' : 'danger'}>
                    {t(
                      row.credential.lastCheckResult === 'ok'
                        ? 'web.payment_gateway_check_ok'
                        : 'web.payment_gateway_check_failed',
                    )}
                  </Badge>
                </span>
                <span className="muted small">{formatTimestamp(row.credential.lastCheckAt)}</span>
                {row.credential.lastCheckResult !== 'ok' && (
                  <>
                    {' '}
                    <Ltr>{row.credential.lastCheckResult}</Ltr>
                  </>
                )}
              </span>
            )}
          </span>
        ),
    },
  ];

  /*
   * Demo parity: the list's last column, «عملیات» → «مدیریت» per row — the same link to the
   * route's own page the name used to be (`paymentMethodPath`), now drawn as the demo's button.
   * A provider's own view keeps the plain column set: it IS that page.
   */

  /** The one route this view is about, when it is a provider's own view. */
  const only = provider === undefined ? undefined : rows.find((row) => row.provider === provider);
  const ready = queryState(gateways) === 'ready';

  return (
    <>
      {/* A provider's view has its own head, drawn by the page that holds it. */}
      {provider === undefined && (
        // Redesign PR-2: no subtitle under the title (its sentence is the muted line in the list
        // card) and no count chip — the roster is the software's fixed list, not a server total.
        <PageHead
          title={t('web.payment_gateways_title')}
          actions={
            <>
              {listActions}
              <ListFreshness query={gateways} hidden={denied} />
            </>
          }
        />
      )}
      {tabs}
      <PanelFrame panel={panel}>
        {gateways.data !== undefined && (
          <TopupUnavailableWarning walletTopup={gateways.data.walletTopup} rows={rows} />
        )}
        <StateSwitch
          query={gateways}
          denied={denied}
          isEmpty={ready && (provider === undefined ? rows.length === 0 : only === undefined)}
          empty={
            provider === undefined ? (
              <Empty
                title={t('web.payment_gateways_empty')}
                hint={t('web.payment_gateways_empty_hint')}
              />
            ) : (
              <Empty title={t('web.payment_method_missing')} />
            )
          }
        >
          {provider === undefined ? (
            <GatewayRoster rows={rows} columns={columns} />
          ) : only === undefined ? null : (
            <MethodSummary row={only} actions={actionsFor(only, 'route')} extra={extraActions} />
          )}
        </StateSwitch>

        {/*
        Replacing a route's API key. The input starts EMPTY every time: the stored key is
        never sent to this page, so there is nothing to prefill and nothing to reveal.
      */}
        {/*
          W2: a side drawer, not a card further down the page. Closing it (×, Esc, the
          backdrop) is the same as "cancel": the typed key is dropped, never kept.
        */}
        <Drawer
          open={mayEdit && keying !== null}
          onClose={() => {
            // The batch reads nothing from state, but closing mid-save would hide its errors.
            if (!savingSecrets) closeKeying();
          }}
          title={titled(
            t('web.payment_gateway_credential_title'),
            rows.find((row) => row.provider === keying),
          )}
        >
          <div className="gateways-form pm-drawer pm-keys">
            <p className="muted small">{t('web.payment_gateway_credential_hint')}</p>
            {/*
            The Telegram route's key is a Custom Telegram key, issued separately from the
            website's (TonPays Telegram audit §6): the two are never interchangeable, and a
            website key here is refused by TonPays as the wrong kind.
          */}
            {keying === 'TONPAYS_TELEGRAM' && (
              <Banner tone="info">{t('web.payment_gateway_credential_telegram_hint')}</Banner>
            )}
            {keying === 'NOWPAYMENTS' && (
              <Banner tone="info">{t('web.payment_gateway_nowpayments_hint')}</Banner>
            )}
            {keying === 'CENTRALPAY' && (
              <Banner tone="info">{t('web.payment_gateway_centralpay_hint')}</Banner>
            )}
            {keying === 'TETRAPAY' && (
              <Banner tone="info">{t('web.payment_gateway_tetrapay_hint')}</Banner>
            )}
            {keying === 'RIALIT' && (
              <Banner tone="info">{t('web.payment_gateway_rialit_hint')}</Banner>
            )}
            {keyedRow?.endpoint != null && (
              <>
                <Banner tone="info">{t('web.payment_gateway_custom_hint')}</Banner>
                <ProtocolDocBox kind="gateway" />
              </>
            )}
            <Field
              label={t(
                keyedRow?.endpoint != null
                  ? 'web.payment_gateway_custom_secret_input'
                  : 'web.payment_gateway_credential_input',
              )}
              htmlFor="pg-api-key"
            >
              <SecretInput
                id="pg-api-key"
                value={apiKey}
                maxLength={512}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setConfirmTonPaysRotation(false);
                }}
              />
            </Field>
            {credential.error != null && (
              <Banner tone="danger">
                {t('web.payment_gateway_credential_input')}:{' '}
                {gatewayRequestRefusalText(credential.error) ?? messageFor(credential.error)}
                <ErrorRef error={credential.error} />
              </Banner>
            )}
            {needsTonPaysRotationConfirmation && (
              <label>
                <input
                  type="checkbox"
                  checked={confirmTonPaysRotation}
                  disabled={savingSecrets}
                  onChange={(event) => setConfirmTonPaysRotation(event.target.checked)}
                />{' '}
                {t('web.payment_gateway_tonpays_v2_rotation_confirm')}
              </label>
            )}
            {/*
            A signed route's IPN secret (NOWPayments): its own write-only field and its own
            command, starting EMPTY every time — the stored secret is never sent here.
          */}
            {PAYMENT_GATEWAY_DESCRIPTORS[keying as keyof typeof PAYMENT_GATEWAY_DESCRIPTORS]
              ?.webhookSecret === true && (
              <>
                <Field
                  label={t(secretKeyOf(keying, 'input'))}
                  htmlFor="pg-webhook-secret"
                  hint={t(secretKeyOf(keying, 'hint'))}
                >
                  <SecretInput
                    id="pg-webhook-secret"
                    value={webhookSecret}
                    maxLength={256}
                    onChange={(event) => setWebhookSecret(event.target.value)}
                  />
                </Field>
                {secret.error != null && (
                  <Banner tone="danger">
                    {t(secretKeyOf(keying, 'input'))}: {messageFor(secret.error)}
                    <ErrorRef error={secret.error} />
                  </Banner>
                )}
              </>
            )}
            {/*
            A route's separate verify key (CentralPay): its own write-only field and its own
            command, starting EMPTY every time — the stored key is never sent here.
          */}
            {PAYMENT_GATEWAY_DESCRIPTORS[keying as keyof typeof PAYMENT_GATEWAY_DESCRIPTORS]
              ?.verifyKey === true && (
              <>
                <Field
                  label={t('web.payment_gateway_verify_key_input')}
                  htmlFor="pg-verify-key"
                  hint={t('web.payment_gateway_verify_key_hint')}
                >
                  <SecretInput
                    id="pg-verify-key"
                    value={verifyKey}
                    maxLength={256}
                    onChange={(event) => setVerifyKey(event.target.value)}
                  />
                </Field>
                {verify.error != null && (
                  <Banner tone="danger">
                    {t('web.payment_gateway_verify_key_input')}: {messageFor(verify.error)}
                    <ErrorRef error={verify.error} />
                  </Banner>
                )}
              </>
            )}
            <div className="form-actions">
              <button
                type="button"
                className="btn primary"
                disabled={
                  busy ||
                  (apiKey.trim() === '' && webhookSecret.trim() === '' && verifyKey.trim() === '')
                }
                onClick={() => void saveSecrets()}
              >
                {t('web.save')}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={closeKeying}>
                {t('web.payment_gateway_cancel_edit')}
              </button>
            </div>
            {/*
            Round 10 C1: the custom gateway's bridge — base URL and callback allow-list. Its own
            command and audit row; the server refuses it while the route is switched on, and the
            fields are read-only then, with the reason beside them.
          */}
            {keyedRow?.endpoint != null && (
              <div className="form-section">
                <h3>{t('web.payment_gateway_custom_endpoint_title')}</h3>
                <p className="desc">{t('web.payment_gateway_custom_endpoint_hint')}</p>
                {keyedRow.status === 'ACTIVE' && (
                  <Banner tone="info">{t('web.payment_gateway_custom_endpoint_active')}</Banner>
                )}
                <Field label={t('web.payment_gateway_custom_base_url')} htmlFor="pg-endpoint-url">
                  <input
                    id="pg-endpoint-url"
                    className="input ltr mono"
                    dir="ltr"
                    inputMode="url"
                    spellCheck={false}
                    value={endpointUrl}
                    maxLength={512}
                    readOnly={keyedRow.status === 'ACTIVE'}
                    onChange={(event) => setEndpointUrl(event.target.value)}
                  />
                </Field>
                <Field
                  label={t('web.payment_gateway_custom_allowlist')}
                  htmlFor="pg-endpoint-allowlist"
                  hint={t('web.payment_gateway_custom_allowlist_hint')}
                >
                  <textarea
                    id="pg-endpoint-allowlist"
                    className="input ltr mono"
                    dir="ltr"
                    rows={3}
                    spellCheck={false}
                    value={endpointAllowlist}
                    readOnly={keyedRow.status === 'ACTIVE'}
                    onChange={(event) => setEndpointAllowlist(event.target.value)}
                  />
                </Field>
                {/* Refused at the field, by the contract's own parsers: nothing is sent. */}
                {endpointUrlInvalid && (
                  <Banner tone="warn">{t('web.payment_gateway_custom_endpoint_invalid')}</Banner>
                )}
                {endpointAllowlistInvalid && (
                  <Banner tone="warn">{t('web.payment_gateway_custom_allowlist_invalid')}</Banner>
                )}
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={
                      busy ||
                      keyedRow.status === 'ACTIVE' ||
                      endpointUrl.trim() === '' ||
                      endpointUrlInvalid ||
                      endpointAllowlistInvalid
                    }
                    onClick={() => endpoint.mutate()}
                  >
                    {t('web.payment_gateway_custom_endpoint_save')}
                  </button>
                </div>
                {endpoint.error != null && (
                  <Banner tone="danger">
                    {gatewayRequestRefusalText(endpoint.error) ?? messageFor(endpoint.error)}
                    <ErrorRef error={endpoint.error} />
                  </Banner>
                )}
              </div>
            )}
          </div>
        </Drawer>

        {/* The credential check's own failure (Codex review of #141), like every other command's. */}
        {check.error != null && (
          <Banner tone="danger">
            {messageFor(check.error)}
            <ErrorRef error={check.error} />
          </Banner>
        )}

        {/*
        A refusal to switch a route on — TonPays without its key — lands here, since the
        toggle has no form of its own.
      */}
        {editing === null && toggle.error != null && (
          <Banner tone="danger">
            {gatewayEnableRefusalText(toggle.error) ?? messageFor(toggle.error)}
            <ErrorRef error={toggle.error} />
          </Banner>
        )}

        {/*
        Only while a route is open. There is no "new route" form, because there is no
        create — the roster is what this release can operate.

        Settings-style: one section per question the route answers, each field with
        its helper sentence, the ordering tucked under the advanced disclosure. Save is explicit and
        the page asks before leaving an unsaved change.
      */}
        {/* W2: a wide side drawer; ×, Esc and the backdrop are "cancel". */}
        <Drawer
          open={mayEdit && editing !== null}
          onClose={reset}
          wide
          title={titled(t('web.payment_gateway_editing'), editedRow)}
        >
          {editing !== null && (
            <div className="gateways-form pm-drawer pm-fields">
              <p className="muted small">{t('web.payment_gateway_edit_note')}</p>
              <div className="form-section">
                <h3>{t('web.payment_gateway_section_display')}</h3>
                <div className="form-grid">
                  <Field
                    label={t('web.payment_gateway_name')}
                    htmlFor="pg-name"
                    hint={t('web.payment_gateway_name_default_note')}
                  >
                    <input
                      id="pg-name"
                      className="input"
                      value={form.displayName}
                      maxLength={60}
                      onChange={(event) => setForm({ ...form, displayName: event.target.value })}
                    />
                  </Field>
                  <div className="full">
                    <Field
                      label={t('web.payment_gateway_instructions')}
                      htmlFor="pg-instructions"
                      hint={t('web.payment_gateway_instructions_note')}
                    >
                      <textarea
                        id="pg-instructions"
                        className="input"
                        rows={3}
                        value={form.instructions}
                        maxLength={1000}
                        onChange={(event) => setForm({ ...form, instructions: event.target.value })}
                      />
                    </Field>
                  </div>
                </div>
              </div>

              <div className="form-section">
                <h3>{t('web.payment_gateway_section_amounts')}</h3>
                <p className="desc">
                  {editedRow?.currency === 'IRT'
                    ? t('web.payment_gateway_amount_toman_note')
                    : t('web.payment_gateway_amount_hint')}
                </p>
                <div className="form-grid">
                  <Field label={t('web.payment_gateway_min')} htmlFor="pg-min">
                    <input
                      id="pg-min"
                      className="input"
                      dir="ltr"
                      value={form.minAmountMinor}
                      inputMode="numeric"
                      onChange={(event) => setForm({ ...form, minAmountMinor: event.target.value })}
                    />
                  </Field>
                  <Field label={t('web.payment_gateway_max')} htmlFor="pg-max">
                    <input
                      id="pg-max"
                      className="input"
                      dir="ltr"
                      value={form.maxAmountMinor}
                      inputMode="numeric"
                      onChange={(event) => setForm({ ...form, maxAmountMinor: event.target.value })}
                    />
                  </Field>
                </div>
              </div>

              <div className="form-section">
                <h3>{t('web.payment_gateway_eligibility')}</h3>
                <p className="desc">{t('web.payment_gateway_rules_note')}</p>
                <div className="form-grid c3">
                  <Field label={t('web.payment_gateway_start_after')} htmlFor="pg-after-payments">
                    <input
                      id="pg-after-payments"
                      className="input"
                      dir="ltr"
                      value={form.activateAfterPayments}
                      inputMode="numeric"
                      onChange={(event) =>
                        setForm({ ...form, activateAfterPayments: event.target.value })
                      }
                    />
                  </Field>
                  <Field label={t('web.payment_gateway_stop_after')} htmlFor="pg-until-payments">
                    <input
                      id="pg-until-payments"
                      className="input"
                      dir="ltr"
                      value={form.deactivateAfterPayments}
                      inputMode="numeric"
                      onChange={(event) =>
                        setForm({ ...form, deactivateAfterPayments: event.target.value })
                      }
                    />
                  </Field>
                  <Field label={t('web.payment_gateway_min_member_days')} htmlFor="pg-after-days">
                    <input
                      id="pg-after-days"
                      className="input"
                      dir="ltr"
                      value={form.activateAfterAccountDays}
                      inputMode="numeric"
                      onChange={(event) =>
                        setForm({ ...form, activateAfterAccountDays: event.target.value })
                      }
                    />
                  </Field>
                </div>
                {/* NEXA v095 PR-4 C: enforced whatever phone_verification says (the hint says so). */}
                <ToggleRow
                  title={t('web.payment_gateway_verified_phone_only')}
                  description={t('web.payment_gateway_phone_note')}
                  checked={form.requiresVerifiedPhone}
                  onChange={(next) => setForm({ ...form, requiresVerifiedPhone: next })}
                />
              </div>

              <div className="form-section">
                <h3>{t('web.payment_gateway_section_money')}</h3>
                <div className="form-grid">
                  <Field
                    label={t('web.payment_gateway_topup_gift')}
                    htmlFor="pg-topup-gift"
                    hint={t('web.payment_gateway_gift_note')}
                    {...(percentOf(form.topupCashbackPercent) === null
                      ? { error: t('web.payment_gateway_topup_invalid') }
                      : {})}
                  >
                    <input
                      id="pg-topup-gift"
                      className="input"
                      dir="ltr"
                      value={form.topupCashbackPercent}
                      inputMode="numeric"
                      maxLength={4}
                      onChange={(event) =>
                        setForm({ ...form, topupCashbackPercent: event.target.value })
                      }
                    />
                  </Field>

                  {editing === 'TONPAYS' && (
                    <Field
                      label={t('web.payment_gateway_tonpays_link')}
                      htmlFor="pg-tonpays-link"
                      hint={t('web.payment_gateway_link_note')}
                    >
                      <select
                        id="pg-tonpays-link"
                        className="input"
                        value={form.tonpaysPaymentLink}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            tonpaysPaymentLink: tonPaysPaymentLinkSchema.parse(event.target.value),
                          })
                        }
                      >
                        {TONPAYS_PAYMENT_LINKS.map((value) => (
                          <option key={value} value={value}>
                            {t(TONPAYS_LINK_LABELS[value])}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}

                  {editing === 'TONPAYS_V2' && (
                    <TonPaysV2ConfigFields form={form} setForm={setForm} />
                  )}

                  {takesCustomerFee(editing) && (
                    <Field
                      label={t('web.payment_gateway_customer_fee')}
                      htmlFor="pg-customer-fee"
                      hint={t('web.payment_gateway_fee_note')}
                      {...(parsePercentBasisPoints(form.customerFeePercent) === null
                        ? { error: t('web.payment_gateway_customer_fee_invalid') }
                        : {})}
                    >
                      <input
                        id="pg-customer-fee"
                        className="input"
                        dir="ltr"
                        value={form.customerFeePercent}
                        inputMode="decimal"
                        maxLength={7}
                        onChange={(event) =>
                          setForm({ ...form, customerFeePercent: event.target.value })
                        }
                      />
                    </Field>
                  )}

                  {takesConversionRate(editing) && (
                    <Field
                      label={t('web.payment_gateway_rate')}
                      htmlFor="pg-rate"
                      hint={t('web.payment_gateway_rate_hint')}
                      {...(conversionRateOf(form.providerUnitRate) === undefined
                        ? { error: t('web.payment_gateway_rate_invalid') }
                        : {})}
                    >
                      <input
                        id="pg-rate"
                        className="input"
                        dir="ltr"
                        value={form.providerUnitRate}
                        inputMode="numeric"
                        maxLength={19}
                        onChange={(event) =>
                          setForm({ ...form, providerUnitRate: event.target.value })
                        }
                      />
                    </Field>
                  )}
                </div>
              </div>

              <div className="form-section">
                <h3>{t('web.gateway_allow_column')}</h3>
                <p className="desc">{t('web.gateway_allow_hint')}</p>
                <ToggleRow
                  title={t('web.gateway_allow_service_purchase')}
                  checked={form.allowServicePurchase}
                  onChange={(next) => setForm({ ...form, allowServicePurchase: next })}
                />
                <ToggleRow
                  title={t('web.gateway_allow_wallet_topup')}
                  checked={form.allowWalletTopup}
                  onChange={(next) => setForm({ ...form, allowWalletTopup: next })}
                />
              </div>

              <Disclosure
                className="form-section"
                summary={t('web.payment_gateway_section_advanced')}
              >
                <div className="form-grid">
                  <Field
                    label={t('web.payment_gateway_sort')}
                    htmlFor="pg-sort"
                    hint={t('web.payment_gateway_sort_hint')}
                  >
                    <input
                      id="pg-sort"
                      className="input"
                      dir="ltr"
                      value={form.sortOrder}
                      inputMode="numeric"
                      onChange={(event) => setForm({ ...form, sortOrder: event.target.value })}
                    />
                  </Field>
                </div>
              </Disclosure>

              <div className="form-section gateways-form-foot">
                {/*
              The server refuses a window that admits nothing — a maximum below the
              minimum, or payment-count bounds that cross — and the operator is told here.
              NOT pre-checked in the browser, deliberately: a second opinion about what a
              valid route is would be the one nobody tests.
            */}
                {failure != null && (
                  <Banner tone="danger">
                    {gatewayEnableRefusalText(failure) ?? messageFor(failure)}
                    <ErrorRef error={failure} />
                  </Banner>
                )}
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={
                      busy ||
                      percentOf(form.topupCashbackPercent) === null ||
                      (takesCustomerFee(editing) &&
                        parsePercentBasisPoints(form.customerFeePercent) === null) ||
                      (takesConversionRate(editing) &&
                        conversionRateOf(form.providerUnitRate) === undefined)
                    }
                    onClick={() => save.mutate()}
                  >
                    {t('web.payment_gateway_save')}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={reset}>
                    {t('web.payment_gateway_cancel_edit')}
                  </button>
                  {formDirty && <span className="muted small">{t('web.form_unsaved')}</span>}
                </div>
              </div>
            </div>
          )}
        </Drawer>

        {/*
        Package FX: the central exchange rate beside the routes it prices. Its own query
        and its own card, so a rate source being down never blanks the routes table.
      */}
        {provider === undefined && (
          <FxSection denied={denied} mayEdit={mayEdit} maySettingsEdit={maySettingsEdit} />
        )}

        {/*
        The generated callback URL, for diagnostics (WP11A §14), on the route's own view.
        Read-only: the server builds it from the installation's registered public origin.
      */}
        {!denied && only?.provider === 'TETRAPAY' && <TetraPayConsolePanel mayEdit={mayEdit} />}
        {only !== undefined && only.credential.required && (
          <GatewayConnection row={only} actions={actionsFor(only, 'keys')} />
        )}
      </PanelFrame>
    </>
  );
}

/**
 * The warning that no route can fund a wallet top-up, so the bot hides «💰 افزایش موجودی».
 *
 * Drawn from `walletTopup`, which the server fills from the SAME route decision the bot
 * makes; this decides nothing. `available` true, or a response from the previous release
 * (null), draws nothing. Each route's blockers are the server's; the one thing read here is
 * the route's credential state, to say whether an inactive route already has its key.
 */
export function TopupUnavailableWarning({
  walletTopup,
  rows,
}: {
  walletTopup: PaymentGatewayListResponse['walletTopup'];
  rows: readonly PaymentGatewayView[];
}) {
  if (walletTopup === null || walletTopup.available) return null;
  return (
    <Banner tone="warn" title={t('web.payment_gateways_topup_unavailable_title')}>
      <p>{t('web.payment_gateways_topup_unavailable_body')}</p>
      {/* One route a line, its name and why it cannot take a top-up (demo callout shape). */}
      <ul className="gateways-topup-routes">
        {walletTopup.routes.map((route) => {
          const row = rows.find((candidate) => candidate.provider === route.provider);
          if (row === undefined) return null;
          return (
            <li key={route.provider}>
              <span className="strong">{nameOf(row)}</span> {t('web.ident_separator')}{' '}
              {route.blockers
                .map((blocker) => blockerText(blocker, row))
                .join(t('web.list_separator'))}
            </li>
          );
        })}
      </ul>
    </Banner>
  );
}

function blockerText(blocker: PaymentRouteUnofferableReason, row: PaymentGatewayView): string {
  switch (blocker) {
    case 'INACTIVE':
      if (!row.credential.required) return t('web.payment_gateways_topup_block_inactive');
      return row.credential.setAt === null
        ? t('web.payment_gateways_topup_block_inactive_no_key')
        : t('web.payment_gateways_topup_block_inactive_keyed');
    case 'PURPOSE_OFF':
      return t('web.payment_gateways_topup_block_purpose_off');
    case 'NO_RECEIVING_ACCOUNT':
      return t('web.payment_gateways_topup_block_no_receiving_account');
    case 'UNPRICEABLE':
      return t('web.payment_gateways_topup_block_unpriceable');
    case 'TEMPORARILY_UNAVAILABLE':
      return t(
        row.tetraPayEnvironment === 'SANDBOX'
          ? 'web.tetrapay_sandbox'
          : 'web.payment_gateways_topup_block_hidden',
      );
  }
}

/** The configuration's tabpanel when the page is one tab of two; the bare content otherwise. */
function PanelFrame({
  panel,
  children,
}: {
  panel: { readonly id: string; readonly labelledBy: string } | undefined;
  children: ReactNode;
}) {
  if (panel === undefined) return <>{children}</>;
  return (
    <TabPanel id={panel.id} labelledBy={panel.labelledBy}>
      {children}
    </TabPanel>
  );
}

const gatewaySymbols: Partial<Record<PaymentGatewayView['provider'], IconName>> = {
  MANUAL_TRANSFER: 'payments',
  TONPAYS: 'link',
  TONPAYS_V2: 'link',
  TONPAYS_TELEGRAM: 'send',
  TELEGRAM_STARS: 'send',
  NOWPAYMENTS: 'wallet',
  CENTRALPAY: 'bank',
  TETRAPAY: 'bank',
  RIALIT: 'bank',
};

function GatewayRoster({
  rows,
  columns,
}: {
  rows: readonly PaymentGatewayView[];
  columns: readonly Column<PaymentGatewayView>[];
}) {
  const onLink = useLinkHandler();
  const [filter, setFilter] = useState('all');
  const [expanded, setExpanded] = useState<PaymentGatewayView['provider'] | null>(null);
  const active = rows.filter((row) => row.status === 'ACTIVE').length;
  const visible = rows.filter((row) => filter === 'all' || row.status === filter);
  const groups = [
    { id: 'all', label: `${t('web.gateway_filter_all')} ${formatNumber(rows.length)}` },
    { id: 'ACTIVE', label: `${t('web.gateway_filter_active')} ${formatNumber(active)}` },
    {
      id: 'DISABLED',
      label: `${t('web.gateway_filter_off')} ${formatNumber(rows.length - active)}`,
    },
  ];
  return (
    <Card
      className="pgw-roster"
      title={t('web.payment_gateway_roster_title')}
      actions={
        <ChipGroup
          label={t('web.payment_gateway_roster_filter')}
          value={filter}
          onChange={(v: string) => {
            setFilter(v);
            setExpanded(null);
          }}
          items={groups}
        />
      }
    >
      <div className="pgw-grid pgw-head" aria-hidden="true">
        <span>{t('web.payment_gateway_method_word')}</span>
        <span>{t('web.status')}</span>
        <span>{t('web.payment_gateway_section_amounts')}</span>
        <span>{t('web.payment_gateway_key')}</span>
        <span>{t('web.word_actions')}</span>
      </div>
      {!visible.length && <Empty title={t('web.payment_gateway_roster_none')} />}
      {visible.map((row) => {
        const pilot = row.rolloutAudience === 'AUTHORIZED_ADMINS';
        const disabled = row.status === 'DISABLED';
        const cred = row.credential;
        const noKey = !cred.required;
        const needsKey =
          !noKey &&
          (!cred.setAt ||
            (cred.webhookSecretRequired && !cred.webhookSecretSetAt) ||
            (cred.verifyKeyRequired && !cred.verifyKeySetAt));
        const min = row.minAmountMinor !== '0',
          max = row.maxAmountMinor !== '0';
        const purposes = [
          row.allowServicePurchase ? t('web.payment_gateway_for_purchase') : '',
          row.allowWalletTopup ? t('web.payment_gateway_for_topup') : '',
        ].filter(Boolean);
        const open = expanded === row.provider;
        const title = nameOf(row);
        return (
          <article className="pgw-method" key={row.provider}>
            <div className="pgw-grid pgw-preview">
              <div className="pgw-name">
                <span className="pgw-glyph">
                  <Icon name={gatewaySymbols[row.provider] ?? 'payments'} />
                </span>
                <div>
                  <strong>{title}</strong>
                  <small>
                    {purposes.length ? purposes.join(' · ') : t('web.gateway_allow_none')}
                  </small>
                </div>
              </div>
              <div className="pgw-on">
                <Badge dot tone={disabled ? 'neutral' : pilot ? 'warn' : 'ok'}>
                  {disabled
                    ? t('web.word_inactive')
                    : pilot
                      ? t('web.payment_gateway_admins_only')
                      : t('web.word_active')}
                </Badge>
                {row.tetraPayEnvironment === 'SANDBOX' && (
                  <Badge tone="warn">{t('web.payment_gateway_sandbox')}</Badge>
                )}
              </div>
              <div className="pgw-range">
                <small>{t('web.payment_gateway_section_amounts')}</small>
                <span>
                  {min && (
                    <span>
                      {!max ? `${t('web.word_from')} ` : ''}
                      {boundOf(row.minAmountMinor, row.currency)}
                    </span>
                  )}
                  {max && (
                    <span>
                      {' '}
                      {t('web.word_until')} {boundOf(row.maxAmountMinor, row.currency)}
                    </span>
                  )}
                  {!min && !max && t('web.payment_gateway_unbounded')}
                </span>
              </div>
              <div className="pgw-credential">
                <small>{t('web.payment_gateway_key')}</small>
                <span className={noKey ? 'muted' : needsKey ? 'pgw-attention' : ''}>
                  {!noKey && <Icon name="key" />}
                  {noKey
                    ? t('web.payment_gateway_key_not_needed')
                    : needsKey
                      ? cred.setAt
                        ? t('web.payment_gateway_key_incomplete')
                        : t('web.payment_gateway_credential_missing')
                      : t('web.word_set')}
                </span>
              </div>
              <div className="pgw-acts">
                <a
                  className="btn sm"
                  href={paymentMethodPath(row.provider)}
                  onClick={onLink}
                  aria-label={`${t('web.word_manage')} ` + title}
                >
                  {t('web.word_manage')}
                </a>
                <button
                  type="button"
                  className="btn sm ghost"
                  aria-expanded={open}
                  aria-label={`${t('web.word_details')} ` + title}
                  aria-controls={'pgw-details-' + row.provider}
                  onClick={() => setExpanded(open ? null : row.provider)}
                >
                  {t('web.word_details')} <Icon name="chevron" />
                </button>
              </div>
            </div>
            <div id={'pgw-details-' + row.provider} hidden={!open}>
              {open && (
                <div className="pgw-more">
                  {columns
                    .filter((c) => ['eligibility', 'money', 'credential'].includes(c.key))
                    .map((c) => (
                      <div key={c.key}>
                        <h4>{c.header}</h4>
                        {c.render(row)}
                      </div>
                    ))}
                  <div>
                    <h4>{t('web.word_last_change')}</h4>
                    <span>{formatTimestamp(row.updatedAt)}</span>
                    <small>
                      {row.displayName === null
                        ? t('web.payment_gateway_name_default')
                        : t('web.payment_gateway_name_custom')}
                    </small>
                  </div>
                </div>
              )}
            </div>
          </article>
        );
      })}
    </Card>
  );
}

function MethodSummary({
  row,
  actions,
  extra,
}: {
  row: PaymentGatewayView;
  actions: ReactNode;
  extra?: ReactNode;
}) {
  const pilot = row.rolloutAudience === 'AUTHORIZED_ADMINS',
    off = row.status === 'DISABLED';
  const {
    activateAfterPayments: start,
    deactivateAfterPayments: stop,
    activateAfterAccountDays: days,
  } = row.eligibility;
  const purposes = [
    row.allowServicePurchase ? t('web.payment_gateway_for_purchase') : '',
    row.allowWalletTopup ? t('web.payment_gateway_for_topup') : '',
  ].filter(Boolean);
  const rules = [
    start > 0 ? t('web.gateway_rule_start').replace('{n}', formatNumber(start)) : '',
    stop > 0 ? t('web.gateway_rule_stop').replace('{n}', formatNumber(stop)) : '',
    days > 0 ? t('web.gateway_rule_days').replace('{n}', formatNumber(days)) : '',
    row.requiresVerifiedPhone ? t('web.payment_gateway_phone_required') : '',
  ].filter(Boolean);
  const facts = [
    [t('web.payment_gateway_min'), boundOf(row.minAmountMinor, row.currency), 'arrowDown'],
    [t('web.payment_gateway_max'), boundOf(row.maxAmountMinor, row.currency), 'arrowUp'],
    [
      t('web.payment_gateway_customer_fee_label'),
      row.customerFeeBasisPoints
        ? formatPercent(formatBasisPointsPercent(row.customerFeeBasisPoints))
        : t('web.payment_gateway_no_fee'),
      'discounts',
    ],
    [
      t('web.payment_gateway_topup_gift_label'),
      row.topupCashbackPercent
        ? formatPercent(row.topupCashbackPercent)
        : t('web.payment_gateway_no_gift'),
      'gift',
    ],
  ];
  return (
    <Card className="pm-summary">
      <div className="pm-head">
        <div className="pm-mark">
          <Icon name={gatewaySymbols[row.provider] ?? 'bank'} size={21} />
        </div>
        <div className="pm-identity">
          <div className="pm-title">
            <h2>{t('web.payment_gateway_settings_heading')}</h2>
            <Badge tone={off ? 'neutral' : pilot ? 'warn' : 'ok'} dot>
              {off
                ? t('web.word_inactive')
                : pilot
                  ? t('web.payment_gateway_admins_only_long')
                  : t('web.payment_gateway_active_public')}
            </Badge>
            {row.tetraPayEnvironment === 'SANDBOX' && (
              <Badge tone="warn">{t('web.payment_gateway_sandbox')}</Badge>
            )}
          </div>
          <small>
            {row.displayName ? nameOf({ ...row, displayName: null }) + '  ·  ' : ''}
            {t('web.word_last_change')} <bdi dir="ltr">{formatTimestamp(row.updatedAt)}</bdi>
          </small>
        </div>
        <div className="pm-actions">
          {extra}
          {actions}
        </div>
      </div>
      <div className="pm-figures">
        {facts.map(([label, value, icon]) => (
          <div key={label}>
            <span>
              <Icon name={icon as IconName} size={15} />
              {label}
            </span>
            <strong>
              <bdi>{value}</bdi>
            </strong>
          </div>
        ))}
      </div>
      <div className="pm-meta">
        <div>
          <small>{t('web.gateway_allow_column')}</small>
          {purposes.length ? (
            purposes.map((x) => (
              <span className="pm-tag" key={x}>
                <Icon name="check" size={13} />
                {x}
              </span>
            ))
          ) : (
            <Badge tone="warn">{t('web.gateway_allow_none')}</Badge>
          )}
        </div>
        <div>
          <small>{t('web.payment_gateway_show_rule')}</small>
          <span>{rules.length ? rules.join('  ·  ') : t('web.payment_gateway_no_rules')}</span>
        </div>
        {!row.credential.required && (
          <div>
            <small>{t('web.payment_gateway_credential')}</small>
            <span>{t('web.payment_gateway_key_not_needed')}</span>
          </div>
        )}
        {row.conversion.rateRequired && (
          <div>
            <small>{t('web.payment_gateway_star_rate')}</small>
            {row.conversion.rateMinor === null ? (
              <Badge tone="warn">{t('web.payment_gateway_rate_missing')}</Badge>
            ) : (
              <span>{boundOf(row.conversion.rateMinor, row.currency)}</span>
            )}
          </div>
        )}
      </div>
      {pilot && !off && <p className="muted small">{t('web.payment_gateway_pilot_hint')}</p>}
      {row.hiddenUntil && (
        <Banner tone="warn">
          {t('web.payment_gateway_hidden_until')} {formatTimestamp(row.hiddenUntil)}
        </Banner>
      )}
    </Card>
  );
}

function GatewayConnection({ row, actions }: { row: PaymentGatewayView; actions: ReactNode }) {
  const c = row.credential;
  const ipn = c.webhookSecretSupported || c.webhookSecretRequired;
  const state = (title: string, stamp: string | null | undefined, optional = false) => (
    <div className="pm-key">
      <span>{title}</span>
      <Badge dot tone={stamp ? 'ok' : optional ? 'neutral' : 'warn'}>
        {stamp
          ? t('web.word_set')
          : optional
            ? t('web.word_optional')
            : t('web.payment_gateway_credential_missing')}
      </Badge>
      {stamp && <small dir="ltr">{formatTimestamp(stamp)}</small>}
    </div>
  );
  const endpoint = row.endpoint;
  return (
    <Card
      className="pm-connection"
      title={
        <span className="pm-section">
          <Icon name="plug" size={17} />
          {t('web.payment_gateway_connection')}
        </span>
      }
      actions={<div className="pm-actions">{actions}</div>}
    >
      <div className="pm-credentials">
        {state(t('web.payment_gateway_credential'), c.setAt)}
        {ipn &&
          state(
            row.provider === 'NOWPAYMENTS'
              ? t('web.payment_gateway_ipn_key')
              : t('web.payment_gateway_webhook_key'),
            c.webhookSecretSetAt,
            !c.webhookSecretRequired,
          )}
        {c.verifyKeyRequired && state(t('web.payment_gateway_verify_key'), c.verifyKeySetAt)}
        {c.lastCheckAt && c.lastCheckResult && (
          <div className="pm-key">
            <span>{t('web.gateway_last_check')}</span>
            <Badge tone={c.lastCheckResult === 'ok' ? 'ok' : 'danger'} dot>
              {c.lastCheckResult === 'ok' ? t('web.word_succeeded') : t('web.word_failed')}
            </Badge>
            <small dir="ltr">{formatTimestamp(c.lastCheckAt)}</small>
            {c.lastCheckResult !== 'ok' && <bdi dir="ltr">{c.lastCheckResult}</bdi>}
          </div>
        )}
      </div>
      <div className="pm-hook">
        <span>{t('web.payment_gateway_webhook_address')}</span>
        {row.callbackUrl ? (
          <div className="pm-url">
            <bdi dir="ltr">{row.callbackUrl}</bdi>
            <CopyButton value={row.callbackUrl} />
          </div>
        ) : (
          <span className="muted small">{t('web.payment_gateway_no_public_address')}</span>
        )}
      </div>
      {row.provider === 'TETRAPAY' && (
        <div className="pm-key">
          {t('web.payment_gateway_return_bot')}{' '}
          <bdi dir="ltr">{row.botUsername ? '@' + row.botUsername : '—'}</bdi>
        </div>
      )}
      {endpoint && (
        <div className="pm-key">
          {t('web.payment_gateway_bridge_address')} <bdi dir="ltr">{endpoint.baseUrl || '—'}</bdi>
          {t('web.payment_gateway_allowed_addresses')}{' '}
          <bdi dir="ltr">{endpoint.ipAllowlist.join(', ') || '—'}</bdi>
        </div>
      )}
    </Card>
  );
}
