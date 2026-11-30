import { describe, expect, it } from 'vitest';
import {
  INLINE_BUTTONS,
  INLINE_BUTTON_KEYS,
  INLINE_BUTTON_STYLES,
  MAIN_MENU_BUTTON_STYLES,
  TEMPLATES,
  inlineButtonIconOf,
  inlineButtonIconsSchema,
  inlineButtonStyleOf,
  inlineButtonStylesSchema,
  parseSettingValue,
  settingDefinition,
  suggestedInlineButtonStyles,
} from '@nexa/contracts';

/**
 * Owner spec §6: the inline («شیشه‌ای») button registry and its setting.
 */
describe('the inline button registry', () => {
  it('uses exactly the styles Telegram supports, the same closed set as the reply keyboard', () => {
    expect([...INLINE_BUTTON_STYLES]).toEqual(['default', 'primary', 'success', 'danger']);
    expect(INLINE_BUTTON_STYLES).toBe(MAIN_MENU_BUTTON_STYLES);
  });

  it('declares every key once, and every label template exists and belongs to ONE button', () => {
    expect(new Set(INLINE_BUTTON_KEYS).size).toBe(INLINE_BUTTON_KEYS.length);
    const templates = new Set<string>(TEMPLATES.map((entry) => entry.key));
    const labels = INLINE_BUTTONS.map((entry) => entry.label).filter(
      (label): label is NonNullable<typeof label> => label !== null,
    );
    for (const label of labels) expect(templates.has(label), label).toBe(true);
    // Editing one button's label can never relabel another.
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never draws an administrator screen', () => {
    for (const entry of INLINE_BUTTONS) {
      expect(entry.label?.startsWith('bot.admin.') ?? false, entry.key).toBe(false);
    }
  });

  it('resolves a style from the tenant value, else the registry default', () => {
    expect(inlineButtonStyleOf('wallet.topup', {})).toBe('default');
    expect(inlineButtonStyleOf('wallet.topup', { 'wallet.topup': 'success' })).toBe('success');
    expect(inlineButtonStyleOf('payment.cancel', { 'wallet.topup': 'success' })).toBe('default');
  });
});

describe('the bot.inline_buttons setting', () => {
  it('defaults to no override and is managed outside the settings page', () => {
    const definition = settingDefinition('bot.inline_buttons');
    expect(definition.defaultValue).toEqual({});
    expect(definition.consumer).toBe('ACTIVE');
  });

  it('accepts a partial map of known keys to Telegram styles', () => {
    expect(
      parseSettingValue('bot.inline_buttons', { 'payment.sent': 'success', main_menu: 'primary' }),
    ).toEqual({ ok: true, value: { 'payment.sent': 'success', main_menu: 'primary' } });
  });

  it('refuses an unknown button, an unknown style and a colour', () => {
    expect(parseSettingValue('bot.inline_buttons', { 'no.such.button': 'primary' }).ok).toBe(false);
    expect(parseSettingValue('bot.inline_buttons', { 'payment.sent': 'green' }).ok).toBe(false);
    expect(inlineButtonStylesSchema.safeParse({ 'payment.sent': '#00ff00' }).success).toBe(false);
  });
});

/**
 * Phase 2 UX wave, Item 3: the optional premium icon per inline button — its own setting,
 * never a field inside `bot.inline_buttons`.
 */
describe('the bot.inline_button_icons setting', () => {
  const ICON = '5368324170671202286';

  it('defaults to no icon, is managed outside the settings page, and is its own key', () => {
    const definition = settingDefinition('bot.inline_button_icons');
    expect(definition.defaultValue).toEqual({});
    expect(definition.consumer).toBe('ACTIVE');
    expect(definition.schema).toBe(inlineButtonIconsSchema);
    // `bot.inline_buttons` is NOT widened: an icon inside it is still refused, so an older
    // release's strict parser never meets a shape it cannot read.
    expect(parseSettingValue('bot.inline_buttons', { 'payment.sent': ICON }).ok).toBe(false);
  });

  it('accepts a partial map of known keys to custom emoji ids, and the empty map', () => {
    expect(
      parseSettingValue('bot.inline_button_icons', { 'payment.sent': ICON, main_menu: '1' }),
    ).toEqual({ ok: true, value: { 'payment.sent': ICON, main_menu: '1' } });
    expect(parseSettingValue('bot.inline_button_icons', {}).ok).toBe(true);
    expect(inlineButtonIconsSchema.safeParse({ 'payment.sent': '9'.repeat(32) }).success).toBe(
      true,
    );
  });

  it('refuses an unknown button and anything that is not a bounded string of digits', () => {
    const refused = (value: unknown) =>
      parseSettingValue('bot.inline_button_icons', { 'payment.sent': value }).ok;
    expect(parseSettingValue('bot.inline_button_icons', { 'no.such.button': ICON }).ok).toBe(false);
    for (const bad of [
      '',
      ' 5368324170671202286',
      '5368324170671202286 ',
      '-5368324170671202286',
      '5368324170671202286a',
      '0x1f600',
      '1e9',
      '💰',
      '<tg-emoji emoji-id="1">x</tg-emoji>',
      '9'.repeat(33),
      5368324170671202,
      null,
    ]) {
      expect(refused(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('resolves an icon from the tenant value, and null for a button without one', () => {
    expect(inlineButtonIconOf('wallet.topup', {})).toBeNull();
    expect(inlineButtonIconOf('wallet.topup', { 'wallet.topup': ICON })).toBe(ICON);
    expect(inlineButtonIconOf('payment.cancel', { 'wallet.topup': ICON })).toBeNull();
  });
});

/**
 * R4 PR-F (F4): the owner's colour rule is a SUGGESTION the builder can apply, never a default.
 */
describe('the suggested inline button colours', () => {
  it('uses the designed restrictions action colours and keeps all previous defaults', () => {
    expect(
      INLINE_BUTTONS.filter(({ defaultStyle }) => defaultStyle !== 'default').map(
        ({ key, defaultStyle }) => ({ key, defaultStyle }),
      ),
    ).toEqual([
      { key: 'service.blocks_save', defaultStyle: 'success' },
      { key: 'service.blocks_cancel', defaultStyle: 'danger' },
    ]);
    expect(inlineButtonStyleOf('service.blocks_save', { 'service.blocks_save': 'primary' })).toBe(
      'primary',
    );
    expect(inlineButtonStyleOf('service.blocks_save', { 'service.blocks_save': 'default' })).toBe(
      'default',
    );
  });

  it('suggests success for paying and confirming, danger for cancelling, primary for main actions', () => {
    const suggested = suggestedInlineButtonStyles();
    expect(suggested['payment.wallet']).toBe('success');
    expect(suggested['payment.sent']).toBe('success');
    expect(suggested['order.cancel']).toBe('danger');
    expect(suggested['payment.cancel_confirm']).toBe('danger');
    expect(suggested['catalog.open']).toBe('primary');
    // A button the rule names nothing for is absent, as an unchanged button is.
    expect('main_menu' in suggested).toBe(false);
  });

  it('is a valid `bot.inline_buttons` value over registry keys only', () => {
    const suggested = suggestedInlineButtonStyles();
    expect(inlineButtonStylesSchema.safeParse(suggested).success).toBe(true);
    for (const key of Object.keys(suggested)) {
      expect((INLINE_BUTTON_KEYS as readonly string[]).includes(key), key).toBe(true);
    }
    expect(Object.keys(suggested).length).toBeGreaterThan(10);
  });
});
