import { MenuProjection } from '../../menu-reads.js';
import {
  CONTROL_ERROR_CODES,
  errors,
  ORDER_CODE_LINE_KEY,
  ORDER_CODE_LINE_KEYS,
  overrideBodyForFormat,
  placeholderTokensIn,
  templateDefinition,
  TRACKING_CODE_LINE_KEY,
  TRACKING_CODE_LINE_KEYS,
  validateTemplateValues,
  type ScopeContext,
  type TemplateDefinition,
  type TemplateKey,
  type TemplateValues,
} from '@nexa/contracts';
import type { FeatureFlagResolver } from '../../features/application/feature-flags.service.js';
import type {
  TemplateCatalogue,
  TemplatePresentation,
  TemplateRepository,
  StoredTemplateOverride,
  TenantPresentationReader,
} from './ports.js';

/**
 * The locales this product ships.
 *
 * A UNION, not `string`. It was widened to `string` to make a call site
 * compile, and that turned a compile error into a runtime one: an unsupported
 * locale then flowed all the way to `templateDefinition`, which throws, and a
 * request answered 500 where the type system had been about to say no for free.
 * A second locale is a catalogue file plus one entry here.
 */
export const SUPPORTED_LOCALES = ['fa'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

/** Narrows a string from outside — a query parameter, a stored row. */
export function isLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Resolves the body a message will actually be sent with.
 *
 * Unguarded, for the same reason as `SettingsResolver`: rendering a message the
 * system decided to send has no actor to authorize. Tenant scoping applies on
 * every read.
 *
 * The resolution order is: the tenant's override when one exists AND the
 * `template_overrides` feature is on, otherwise the built-in default. The flag
 * is not decoration — it is the recovery a legacy operator does not have, since
 * that surface has no reset control at all (UNK-TXT-008). Turning it off falls
 * every message back to the default without deleting an override or losing a
 * revision.
 */
export interface ResolvedTemplate {
  readonly key: TemplateKey;
  readonly locale: Locale;
  /** RAW source. This is what an edit field is populated from. */
  readonly body: string;
  readonly source: 'DEFAULT' | 'TENANT';
  /** True when an override exists but the feature flag is currently off. */
  readonly overrideSuppressed: boolean;
}

export const DEFAULT_TEMPLATE_LOCALE: Locale = 'fa';

export class TemplateResolver {
  private readonly menuOverrides = new MenuProjection<
    ReadonlyMap<TemplateKey, StoredTemplateOverride>
  >();
  constructor(
    private readonly templates: TemplateRepository,
    private readonly features: FeatureFlagResolver,
    private readonly catalogue: TemplateCatalogue,
    private readonly presentation: TenantPresentationReader,
  ) {}

  async resolve(
    scope: ScopeContext,
    key: TemplateKey,
    locale: Locale = DEFAULT_TEMPLATE_LOCALE,
    tx?: unknown,
  ): Promise<ResolvedTemplate> {
    const menu =
      locale === DEFAULT_TEMPLATE_LOCALE
        ? this.menuOverrides.read(
            scope,
            tx,
            async () =>
              new Map(
                (await this.templates.findOverrides(scope, locale)).map((row) => [row.key, row]),
              ),
          )
        : undefined;
    const override = menu
      ? ((await menu).get(key) ?? null)
      : await this.templates.findOverride(scope, key, locale, tx);
    const overridesApplied = await this.features.isEnabled(scope, 'template_overrides', tx);

    if (override && overridesApplied) {
      return { key, locale, body: override.body, source: 'TENANT', overrideSuppressed: false };
    }
    return {
      key,
      locale,
      body: this.catalogue.defaultBody(key, locale),
      source: 'DEFAULT',
      overrideSuppressed: override !== null,
    };
  }

  /**
   * Renders a message for sending.
   *
   * The rendered string is returned to the caller and written nowhere. There is
   * no code path in this module that persists a rendered body — which is the
   * whole defence against the legacy edit screen, where the rendered form is
   * what an administrator sees and therefore what they save back.
   */
  async render(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
    locale: Locale = DEFAULT_TEMPLATE_LOCALE,
    tx?: unknown,
  ): Promise<string> {
    const { definition, body, presentation } = await this.prepare(scope, key, values, locale, tx);
    return this.catalogue.render(definition, body, values, locale, presentation);
  }

  /**
   * B2: a WHOLE customer message — `render` plus the RIGHT-TO-LEFT MARK at the start of each
   * Persian line the client would otherwise draw left-aligned (`applyRtlMarks`). Not for a
   * button label (a tap sends the label back as text) and not for a block that is rendered
   * into a bigger message; both keep using `render`.
   */
  async renderMessage(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
    locale: Locale = DEFAULT_TEMPLATE_LOCALE,
    tx?: unknown,
  ): Promise<string> {
    const { definition, body, presentation } = await this.prepare(scope, key, values, locale, tx);
    return this.catalogue.render(definition, body, values, locale, presentation, {
      rtlMarks: true,
    });
  }

  /**
   * R4 PR-F (F6): the same rendering twice from ONE resolution — `text`, exactly what
   * `render` returns, and `marked`, the same text with every date value wrapped in the
   * instant marks (`renderTemplateBody`'s `markInstants`) for the rich-message builder.
   * One validation, one resolution, two pure renders: the two can never come from two
   * different bodies.
   */
  async renderWithInstants(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
    locale: Locale = DEFAULT_TEMPLATE_LOCALE,
    tx?: unknown,
  ): Promise<{ readonly text: string; readonly marked: string }> {
    const { definition, body, presentation } = await this.prepare(scope, key, values, locale, tx);
    return {
      // B2: both are the message the customer reads, so both carry the marks.
      text: this.catalogue.render(definition, body, values, locale, presentation, {
        rtlMarks: true,
      }),
      marked: this.catalogue.render(definition, body, values, locale, presentation, {
        markInstants: true,
        rtlMarks: true,
      }),
    };
  }

  /** Validation, resolution and presentation — everything a render needs but the render. */
  private async prepare(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
    locale: Locale,
    tx: unknown,
  ): Promise<{
    readonly definition: TemplateDefinition;
    readonly body: string;
    readonly presentation: TemplatePresentation;
  }> {
    const definition = templateDefinition(key);

    // The values are checked HERE, on the way to a customer, and not only when
    // an administrator previews.
    //
    // `catalogue.render` substitutes what it is given and stringifies the rest,
    // so a missing required value leaves a literal `{token}` in the message and
    // a wrong type renders as whatever `String()` makes of it. `TemplateValues`
    // is not keyed to a template at compile time and a stored payload is only
    // cast on the way out of the database, so neither the type system nor the
    // schema stops an emitter's mistake or a payload written by hand. Without
    // this, such a message is sent and recorded SENT — the system reporting
    // success for something a customer received as `{first_name}`.
    //
    // A throw is right: the caller is the dispatcher, which turns it into a
    // permanently failed attempt with the reason recorded, and a body that
    // cannot render will not render on the next attempt either.
    const problems = validateTemplateValues(definition, values);
    if (problems.length > 0) {
      throw errors.validation(
        CONTROL_ERROR_CODES.INVALID_VALUE,
        `The values supplied for ${key} do not satisfy its declaration.`,
        { key, issues: problems },
      );
    }

    const compatible = this.compatible(definition, await this.resolve(scope, key, locale, tx));
    // R8 A2: an override of a key that became HTML, saved as plain text, still reads as plain text.
    const resolved: ResolvedTemplate =
      compatible.source === 'TENANT'
        ? { ...compatible, body: overrideBodyForFormat(definition, compatible.body) }
        : compatible;
    const body = await this.withOrderCodeLine(
      scope,
      key,
      resolved,
      await this.withTrackingCodeLine(scope, key, resolved, values, locale, tx),
      values,
      locale,
      tx,
    );
    // The tenant's zone and calendar, resolved HERE so every DATETIME in the message
    // is shown the same way, and so a caller cannot render one for a tenant with a
    // presentation that belongs to another.
    const presentation = await this.presentation.presentationFor(scope, tx);
    return { definition, body, presentation };
  }

  /**
   * An override is rendered only while every token it uses is still DECLARED (Codex review of
   * #301). Round 4 reworked templates in place under their old keys and removed tokens from
   * some (`{paymentId}`, `{route}`, `{refundId}`, `{number}` …); an override saved before that
   * still names them, and nothing supplies them any more, so it would be sent with the
   * literal `{paymentId}` in it. Such an override is not rewritten — a body is stored raw and
   * only its administrator edits it — it is set aside for this render and the default body
   * is sent instead; the editor shows it as it is, where saving it again is refused by the
   * same declaration until the token is removed. A valid override is untouched.
   */
  private compatible(definition: TemplateDefinition, resolved: ResolvedTemplate): ResolvedTemplate {
    if (resolved.source !== 'TENANT') return resolved;
    const declared = new Set(definition.placeholders.map((placeholder) => placeholder.token));
    if (placeholderTokensIn(resolved.body).every((token) => declared.has(token))) return resolved;
    return {
      ...resolved,
      body: this.catalogue.defaultBody(resolved.key, resolved.locale),
      source: 'DEFAULT',
    };
  }

  /**
   * FIX-02 (Codex review of #253): an invoice must carry the payment's tracking code, and a
   * tenant override of one of `TRACKING_CODE_LINE_KEYS` saved before the code was required
   * cannot. The override is NOT rewritten — bodies are stored raw and edited only by their
   * administrator — so its rendering gets `bot.payment.tracking_code_line` (itself a
   * template, resolved like any other) appended as its last paragraph.
   *
   * Only an OVERRIDE, only of those keys, only when its body has no `{reference}` of its own,
   * and only when a code is in hand: a default body already carries the line, so the code
   * is never shown twice. The line's `{reference}` is declared by every one of those keys,
   * so the joined body renders under the key's own declaration.
   */
  private async withTrackingCodeLine(
    scope: ScopeContext,
    key: TemplateKey,
    resolved: ResolvedTemplate,
    values: TemplateValues,
    locale: Locale,
    tx: unknown,
  ): Promise<string> {
    if (
      resolved.source !== 'TENANT' ||
      !(TRACKING_CODE_LINE_KEYS as readonly string[]).includes(key) ||
      typeof values['reference'] !== 'string' ||
      placeholderTokensIn(resolved.body).includes('reference')
    ) {
      return resolved.body;
    }
    const line = await this.resolve(scope, TRACKING_CODE_LINE_KEY, locale, tx);
    return `${resolved.body}\n\n${line.body}`;
  }

  /**
   * PR-C (Codex review of #299): the pre-invoice carries the order's public code, and a tenant
   * override of `ORDER_CODE_LINE_KEYS` saved before then cannot. The same arrangement as the
   * tracking-code line above: the stored override is never rewritten; its rendering gets
   * `bot.order.order_code_line` PREPENDED, so the code sits under nothing the operator wrote.
   * Only an override, only of those keys, only without its own `{orderCode}`, and only when a
   * code is in hand — so the code is never shown twice.
   */
  private async withOrderCodeLine(
    scope: ScopeContext,
    key: TemplateKey,
    resolved: ResolvedTemplate,
    body: string,
    values: TemplateValues,
    locale: Locale,
    tx: unknown,
  ): Promise<string> {
    if (
      resolved.source !== 'TENANT' ||
      !(ORDER_CODE_LINE_KEYS as readonly string[]).includes(key) ||
      typeof values['orderCode'] !== 'string' ||
      placeholderTokensIn(resolved.body).includes('orderCode')
    ) {
      return body;
    }
    const line = await this.resolve(scope, ORDER_CODE_LINE_KEY, locale, tx);
    return `${line.body}\n\n${body}`;
  }
}
