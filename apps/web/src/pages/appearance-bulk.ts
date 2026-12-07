import {
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  INLINE_BUTTONS,
  MAIN_MENU_BUTTONS,
  PAYMENT_GATEWAY_PROVIDERS,
  appearanceMarkersIn,
  buttonEmojiLabel,
  categoryButtonText,
  customEmojiMarker,
  inlineButtonAllowsEmojiCleanup,
  isCaptchaAnswerButton,
  isCustomMenuRef,
  parseCustomEmojiMarkerBody,
  paymentMethodAppearancesSchema,
  removeDecorativeButtonEmoji,
  templateAllowsDirectCustomEmoji,
  type DirectButtonIcon,
  type InlineButtonKey,
  type MainMenuRowItem,
  type PaymentMethodIdentity,
  type ProductCategoryListingResponse,
  type TemplateViewResponse,
} from '@nexa/contracts';
import { PROVIDER_LABELS } from './gateway-health';
import { INLINE_BUTTON_NAME } from './bot-buttons/inline-buttons';
import { configOf, setDirectIcon } from './bot-buttons/model';
import { t } from '../i18n/web.fa';
import {
  currentEmojiAppearance,
  reviewAppearanceMain,
  reviewAppearanceMessage,
  reviewAppearanceSetting,
  type AppearanceTransferSource,
} from './appearance-transfer-model';

type Target =
  | { kind: 'main'; ref: MainMenuRowItem }
  | { kind: 'inline'; key: InlineButtonKey }
  | { kind: 'category'; category: string }
  | { kind: 'payment'; method: PaymentMethodIdentity }
  | { kind: 'message'; template: TemplateViewResponse };

export interface BulkAppearanceTarget {
  readonly id: string;
  readonly label: string;
  readonly target: Target;
  readonly hasIcon: boolean;
  readonly hasEmoji: boolean;
  readonly ids: readonly string[];
  readonly current?: DirectButtonIcon;
  readonly categoryEnding?: string;
  readonly categoryUpdatedAt?: string;
}

export function bulkAppearanceTargets(
  source: AppearanceTransferSource,
  categories: readonly ProductCategoryListingResponse[],
) {
  const result: BulkAppearanceTarget[] = [];
  function add(
    id: string,
    label: string,
    target: Target,
    ids: readonly (string | null | undefined)[],
    extra: {
      readonly hasIcon?: boolean;
      readonly current?: DirectButtonIcon | undefined;
      readonly categoryEnding?: string | undefined;
      readonly categoryUpdatedAt?: string;
    } = {},
  ) {
    const emojiIds = ids.filter((value) => typeof value === 'string');
    const { hasIcon = false, current, categoryEnding, categoryUpdatedAt } = extra;
    result.push({
      id,
      label,
      target,
      ids: emojiIds,
      hasIcon: emojiIds.length > 0 || hasIcon,
      hasEmoji: /\p{Extended_Pictographic}/u.test(label),
      ...(current === undefined ? {} : { current }),
      ...(categoryEnding === undefined ? {} : { categoryEnding }),
      ...(categoryUpdatedAt === undefined ? {} : { categoryUpdatedAt }),
    });
  }
  const configured = currentEmojiAppearance(source.settings);
  const setting = (key: string) => source.settings.find((row) => row.key === key)?.value;
  const legacyInline = setting('bot.inline_button_icons') as Record<string, string> | undefined;
  const legacyCategories = setting('bot.category_icons') as
    Record<string, { before?: string; after?: string }> | undefined;
  const paymentResult = paymentMethodAppearancesSchema.safeParse(
    setting('bot.payment_method_appearance'),
  );
  const payments = paymentResult.success ? paymentResult.data : {};
  const layout = source.menu?.draft.layout;
  if (layout !== undefined) {
    const labels = new Map(source.menu?.items.map((item) => [item.id, item.label]));
    const customLabels = new Map(
      source.menu?.customButtons
        .filter(({ archivedAt }) => archivedAt === null)
        .map((item) => [item.ref, item.label]),
    );
    for (const ref of new Set([...MAIN_MENU_BUTTONS.map(({ id }) => id), ...layout.rows.flat()])) {
      if (isCustomMenuRef(ref) && !customLabels.has(ref)) continue;
      const { directIcon, iconSlot } = configOf(layout, ref);
      const slot = source.slots.find((item) => item.slot === iconSlot && item.enabled);
      add(
        `main:${ref}`,
        (isCustomMenuRef(ref) ? customLabels.get(ref) : labels.get(ref)) ?? ref,
        { kind: 'main', ref },
        [directIcon?.id ?? slot?.customEmojiId],
        { current: directIcon },
      );
    }
  }
  const templates = new Map(source.templates.map((template) => [template.key, template]));
  for (const { key, label } of INLINE_BUTTONS) {
    if (isCaptchaAnswerButton(key)) continue;
    const own = configured.inline[key];
    add(
      `inline:${key}`,
      (label === null ? undefined : templates.get(label)?.body) ?? t(INLINE_BUTTON_NAME[key]),
      { kind: 'inline', key },
      [own === undefined ? legacyInline?.[key] : own.mode === 'CUSTOM' ? own.icon.id : null],
      { current: own?.mode === 'CUSTOM' ? own.icon : undefined },
    );
  }
  const genericCategoryIcon = configured.inline['catalog.category'];
  for (const category of categories) {
    const own = configured.categories[category.id];
    const legacy = legacyCategories?.[category.id];
    const inheritedOverride = legacy?.before ? undefined : genericCategoryIcon;
    const effective = own ?? inheritedOverride;
    add(
      `category:${category.id}`,
      category.emoji === null ? category.name : `${category.emoji} ${category.name}`,
      { kind: 'category', category: category.id },
      [
        effective === undefined
          ? legacy?.before || legacyInline?.['catalog.category']
          : effective.mode === 'CUSTOM'
            ? effective.icon.id
            : null,
      ],
      {
        current: own?.mode === 'CUSTOM' ? own.icon : undefined,
        categoryEnding: legacy?.after || undefined,
        categoryUpdatedAt: category.updatedAt,
      },
    );
  }
  for (const method of [...PAYMENT_GATEWAY_PROVIDERS, 'WALLET'] as const) {
    const own = payments[method]?.customEmojiId;
    add(
      `payment:${method}`,
      t(method === 'WALLET' ? 'web.payment_method_wallet' : PROVIDER_LABELS[method]),
      { kind: 'payment', method },
      [
        own === undefined
          ? legacyInline?.[method === 'WALLET' ? 'payment.wallet' : 'payment.route']
          : own,
      ],
    );
  }
  for (const template of source.templates) {
    if (templateAllowsDirectCustomEmoji(template.key)) {
      const markers = appearanceMarkersIn(template.body);
      add(
        template.key,
        template.body,
        { kind: 'message', template },
        markers.map(
          (marker) =>
            parseCustomEmojiMarkerBody(marker)?.id ??
            source.slots.find((slot) => slot.slot === marker && slot.enabled)?.customEmojiId,
        ),
        { hasIcon: markers.length > 0 },
      );
    }
  }
  return result;
}

function sameDirectIcon(current: DirectButtonIcon | undefined, next: DirectButtonIcon) {
  return (
    current?.id === next.id &&
    current.fallback === next.fallback &&
    current.cleanup?.edge === next.cleanup?.edge &&
    current.cleanup?.emoji === next.cleanup?.emoji
  );
}

export function reviewBulkAppearance(
  source: AppearanceTransferSource,
  targets: readonly BulkAppearanceTarget[],
  icon: DirectButtonIcon,
) {
  const config = source.settings.some(({ key }) => key === 'bot.button_emoji_appearance')
    ? currentEmojiAppearance(source.settings)
    : DEFAULT_BUTTON_EMOJI_APPEARANCE;
  const paymentRow = source.settings.find(({ key }) => key === 'bot.payment_method_appearance');
  const parsed = paymentMethodAppearancesSchema.safeParse(paymentRow?.value);
  const payments = parsed.success ? { ...parsed.data } : {};
  const inline = { ...config.inline };
  const categories = { ...config.categories };
  let main = source.menu?.draft.layout;
  let touchedButtons = false;
  let touchedPayments = false;
  let touchedMain = false;
  const marker = customEmojiMarker(icon.id, icon.fallback);
  const changes = [];
  const perTarget = [];
  for (const { id, label, target, ids, current, categoryEnding, categoryUpdatedAt } of targets) {
    const cleanupAllowed =
      target.kind === 'main' ||
      target.kind === 'category' ||
      (target.kind === 'inline' && inlineButtonAllowsEmojiCleanup(target.key));
    const configuredIcon = cleanupAllowed ? icon : { id: icon.id, fallback: icon.fallback };
    const afterLabel = buttonEmojiLabel(label, configuredIcon, true);
    const unchanged =
      target.kind === 'payment'
        ? payments[target.method]?.customEmojiId === icon.id
        : sameDirectIcon(current, configuredIcon);
    switch (target.kind) {
      case 'main':
        if (!unchanged && main !== undefined) {
          main = setDirectIcon(main, target.ref, configuredIcon);
          touchedMain = true;
        }
        break;
      case 'inline':
        if (!unchanged) {
          inline[target.key] = { mode: 'CUSTOM', icon: configuredIcon };
          touchedButtons = true;
        }
        break;
      case 'category':
        if (!unchanged) {
          categories[target.category] = { mode: 'CUSTOM', icon: configuredIcon };
          touchedButtons = true;
        }
        break;
      case 'payment':
        if (!unchanged) {
          payments[target.method] = { ...payments[target.method], customEmojiId: icon.id };
          touchedPayments = true;
        }
        break;
      case 'message': {
        const alreadyUsesIcon = appearanceMarkersIn(label).some((entry) =>
          entry.startsWith(`${icon.id}:`),
        );
        if (alreadyUsesIcon) {
          changes.push({ id, issue: 'unchanged' as const });
          continue;
        }
        const cleanup = icon.cleanup;
        const text = cleanup === undefined ? label : removeDecorativeButtonEmoji(label, cleanup);
        if (cleanup !== undefined && text === label) {
          changes.push({ id, issue: 'unchanged' as const });
          continue;
        }
        const next =
          cleanup === undefined
            ? `${marker} ${text}`
            : cleanup.edge === 'END'
              ? `${text}${marker}`
              : `${marker}${text}`;
        changes.push(reviewAppearanceMessage(target.template, next));
        continue;
      }
    }
    const beforeLabel =
      current === undefined || !cleanupAllowed ? label : buttonEmojiLabel(label, current, true);
    const withEnding = (text: string) => categoryButtonText(text, categoryEnding ?? null);
    perTarget.push({
      id,
      label,
      categoryEnding,
      categoryUpdatedAt,
      section:
        target.kind === 'main'
          ? 'main-menu'
          : target.kind === 'payment'
            ? 'bot.payment_method_appearance'
            : 'bot.button_emoji_appearance',
      before: withEnding(beforeLabel),
      beforeIcon: ids[0],
      after: withEnding(afterLabel),
      afterIcon: icon.id,
      ordinary: withEnding(
        target.kind === 'payment' ? label : buttonEmojiLabel(label, configuredIcon, false),
      ),
      sample: target.kind === 'payment' || target.kind === 'inline',
      duplicate: afterLabel.includes(icon.fallback),
      unchanged,
    });
  }
  if (touchedButtons)
    changes.push(
      reviewAppearanceSetting(source, 'bot.button_emoji_appearance', {
        ...config,
        inline,
        categories,
      }),
    );
  if (touchedPayments)
    changes.push(reviewAppearanceSetting(source, 'bot.payment_method_appearance', payments));
  if (touchedMain && main !== undefined) changes.push(reviewAppearanceMain(source, main));
  return { changes, perTarget };
}
