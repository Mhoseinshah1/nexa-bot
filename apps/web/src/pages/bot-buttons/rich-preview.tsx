import { formatNumber } from '../../format';
import { useState } from 'react';
import type { InlineButtonStyle } from '@nexa/contracts';
import { t } from '../../i18n/web.fa';
import { TelegramPhone } from '../telegram-phone';

/** One button of the preview, as the section's table already draws it. */
export interface RichPreviewButton {
  readonly key: string;
  readonly label: string;
  readonly look: InlineButtonStyle;
  /** A premium icon is set for it (and its id is valid). */
  readonly icon: boolean;
}

/**
 * R4 PR-F (F8): where the inline buttons sit, under the tenant's own switches.
 *
 * - «دکمه‌های داخل پیام» off: under the message, an ordinary inline keyboard — today.
 * - on: inside the message bubble (a rich message's buttons block). A button with a premium
 *   icon stays UNDER the message while «ایموجی پریمیوم» is on, exactly as the bot sends it:
 *   a button inside a rich message has no icon field, so the bot keeps that row an inline
 *   keyboard rather than drop the icon. With «ایموجی پریمیوم» off no button carries an icon.
 *
 * It draws the buttons the table above shows — their real labels and styles — and a
 * description of the layout, never a sample customer message: a preview that showed text the
 * bot does not send would be a preview of a different bot. `null` switches (not readable)
 * draw today's layout and say the switches are unknown.
 */
export function RichModePreview({
  rich,
  premium,
  buttons: all,
  onEdit,
}: {
  onEdit?: (key: string) => void;
  rich: boolean | null;
  premium: boolean | null;
  buttons: readonly RichPreviewButton[];
}) {
  const [part, jump] = useState(0);
  const pages = Math.ceil(all.length / 4),
    section = Math.min(part, Math.max(0, pages - 1));
  const buttons = all.slice(section * 4, section * 4 + 4);
  const Key = onEdit ? 'button' : 'span';
  const inside = rich === true;
  const drawIcons = inside ? premium === true : true;
  const inBubble = inside ? buttons.filter((one) => !(drawIcons && one.icon)) : [];
  const below = inside ? buttons.filter((one) => drawIcons && one.icon) : buttons;
  const key = (one: RichPreviewButton) => (
    <Key
      {...(onEdit
        ? {
            type: 'button' as const,
            onClick: () => onEdit(one.key),
            title: `${t('web.word_edit')} ` + one.label,
          }
        : {})}
      key={one.key}
      className={`menu-preview-key ib-preview bb-style-${one.look}`}
      data-testid="ib-rich-preview-key"
    >
      {drawIcons && one.icon && (
        <span className="bb-icon-mark" title={t('web.ib_icon_mark_title')} aria-hidden="true">
          ✦
        </span>
      )}
      {one.label}
    </Key>
  );
  return (
    <section className="ib-rich-preview" aria-labelledby="ib-rich-preview-title">
      <h4 id="ib-rich-preview-title" className="bb-pane-title">
        {onEdit ? t('web.ib_preview_buttons') : t('web.ib_rich_preview_title')}
        {onEdit && pages > 1 && (
          <span className="ba-pages">
            <button
              className="btn sm ghost"
              type="button"
              disabled={!section}
              onClick={() => jump(section - 1)}
              aria-label={t('web.ib_preview_previous')}
            >
              ‹
            </button>
            <small>
              {formatNumber(section + 1)} {t('web.progress_of')} {formatNumber(pages)}
            </small>
            <button
              className="btn sm ghost"
              type="button"
              disabled={section + 1 === pages}
              onClick={() => jump(section + 1)}
              aria-label={t('web.ib_preview_next')}
            >
              ›
            </button>
          </span>
        )}
      </h4>
      <p className="muted small" data-testid="ib-rich-preview-mode">
        {t(
          rich === null
            ? 'web.ib_rich_preview_unknown'
            : rich
              ? premium === true
                ? 'web.ib_rich_preview_on_premium'
                : 'web.ib_rich_preview_on'
              : 'web.ib_rich_preview_off',
        )}
      </p>
      <TelegramPhone title={onEdit ? t('web.ib_preview_bot_name') : t('web.ib_rich_preview_chat')}>
        <div className="bot-preview" data-testid="ib-rich-preview-bubble" data-rich={inside}>
          <p className="tg-phone-note">{t('web.ib_rich_preview_note')}</p>
          {inBubble.length > 0 && (
            <div className="tg-phone-inline in-bubble" data-testid="ib-rich-preview-inside">
              {inBubble.map(key)}
            </div>
          )}
        </div>
        {below.length > 0 && (
          <div className="tg-phone-inline" data-testid="ib-rich-preview-below">
            {below.map(key)}
          </div>
        )}
      </TelegramPhone>
    </section>
  );
}
