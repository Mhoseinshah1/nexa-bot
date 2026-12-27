import { latinDigits } from '../ui/jalali';
import { formatNumber } from '../format';
import { Icon } from '../ui/icons';
import { Drawer } from '../ui/overlays';
import { ConfirmDialog } from '../ui/kit';
import { confirmDialogOpen } from '../ui/confirm-dialog';
import { leaveGuarded } from '../router';
import { foldText } from '../ui/search-text';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_EMOJI_ID_PATTERN,
  categoryButtonIconOf,
  categoryButtonStyleOf,
  categoryButtonText,
  categoryColorsSchema,
  categoryIconOf,
  categoryIconsSchema,
  inlineButtonIconsSchema,
  inlineButtonStylesSchema,
  isValidCategoryAfterEmoji,
  type CategoryColors,
  type CategoryIcon,
  type CategoryIcons,
  type InlineButtonIcons,
  type InlineButtonStyles,
  type ProductCategoryListingResponse,
} from '@nexa/contracts';
import { fetchSettings, saveSetting } from '../api/client';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { ButtonEmojiOverrideEditor } from './button-emoji-appearance';
import {
  Badge,
  Disclosure,
  Banner,
  Button,
  StateSwitch,
  useToast,
  useUnsavedChanges,
} from '../ui/kit';
import { ErrorReport } from './settings';
import { INLINE_BUTTONS_SETTING, INLINE_BUTTON_ICONS_SETTING } from './bot-buttons/inline-buttons';
import { CATEGORY_COLORS_SETTING, orderedCategories } from './category-colors';

/**
 * Phase 2 UX wave, Item 2: «آیکون دسته‌بندی‌ها» — each category's optional decorations, on
 * the categories page beside the list they decorate.
 *
 * - «آیکون پریمیوم قبل»: a Telegram custom emoji id, drawn as the button's ONE premium icon,
 *   before the text, only from a bot whose appearance test succeeded.
 * - «ایموجی بعد»: an ORDINARY Unicode emoji after the name. Telegram cannot draw a premium
 *   emoji after (or inside) a button's text, so this is never presented as one.
 *
 * The preview shows the label exactly as the bot builds it (`categoryButtonText`), its
 * colour (`categoryButtonStyleOf`), and a dashed MARKER where the premium icon goes — never a
 * fake of the custom emoji, which only Telegram can draw. Saved through the settings endpoint
 * (`bot.category_icons`: versioned, audited, `settings.edit`) with the version the draft was
 * edited from; the save is refused on screen until every typed value is valid, and the
 * server validates it again.
 */

export const CATEGORY_ICONS_SETTING = 'bot.category_icons';

/** What the operator has typed for one category, untrimmed. */
type Typed = { readonly before: string; readonly after: string };
type Draft = Readonly<Record<string, Typed>>;

function typedOf(icons: CategoryIcons): Draft {
  const out: Record<string, Typed> = {};
  for (const [id, icon] of Object.entries(icons)) {
    out[id] = { before: icon.before ?? '', after: icon.after ?? '' };
  }
  return out;
}

/** The value a save writes: trimmed, empty fields and empty entries dropped, ids sorted. */
export function canonicalCategoryIcons(draft: Draft): CategoryIcons {
  const out: Record<string, CategoryIcon> = {};
  for (const id of Object.keys(draft).sort()) {
    const before = draft[id]?.before.trim() ?? '';
    const after = draft[id]?.after.trim() ?? '';
    if (before === '' && after === '') continue;
    out[id] = { ...(before === '' ? {} : { before }), ...(after === '' ? {} : { after }) };
  }
  return out;
}

/** Each typed field that the contract would refuse: the save waits until none is left. */
export function invalidCategoryIcons(
  draft: Draft,
): readonly { readonly id: string; readonly field: 'before' | 'after' }[] {
  const bad: { id: string; field: 'before' | 'after' }[] = [];
  for (const [id, icon] of Object.entries(canonicalCategoryIcons(draft))) {
    if (icon.before !== undefined && !CUSTOM_EMOJI_ID_PATTERN.test(icon.before)) {
      bad.push({ id, field: 'before' });
    }
    if (icon.after !== undefined && !isValidCategoryAfterEmoji(icon.after)) {
      bad.push({ id, field: 'after' });
    }
  }
  return bad;
}

/** A stored value as this release reads it; an unreadable one is shown as empty. */
function parsed<T>(
  schema: { safeParse: (value: unknown) => { success: boolean; data?: unknown } },
  value: unknown,
): T {
  const result = schema.safeParse(value ?? {});
  return (result.success ? result.data : {}) as T;
}

const same = (a: Draft, b: Draft) =>
  JSON.stringify(canonicalCategoryIcons(a)) === JSON.stringify(canonicalCategoryIcons(b));

const quick = ['⭐', '⚡', '🔥', '💎', '🚀', '🌐', '📦', '🎁', '🛡️', '♾️'];
const displayName = (c: ProductCategoryListingResponse) =>
  c.emoji ? c.emoji + ' ' + c.name : c.name;
function Mark({ icon }: { icon?: CategoryIcon | undefined }) {
  if (!icon?.before && !icon?.after)
    return <span className="cicon-missing">{t('web.word_default')}</span>;
  return (
    <span className="cicon-mark">
      {icon?.before && (
        <span
          className="bb-icon-mark"
          title={`${t('web.ci_premium_id')} ` + icon.before}
          aria-label={t('web.ib_icon')}
        >
          ✦
        </span>
      )}
      {icon?.after && <span>{icon.after}</span>}
    </span>
  );
}
export function CategoryIconCell({
  category,
  open,
  editable,
}: {
  category: ProductCategoryListingResponse;
  open: () => void;
  editable: boolean;
}) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, staleTime: 60000 });
  const value = settings.data?.settings.find((v) => v.key === CATEGORY_ICONS_SETTING)?.value;
  const mark = useMemo(
    () => parsed<CategoryIcons>(categoryIconsSchema, value)[category.id],
    [value, category.id],
  );
  const action = (editable ? t('web.ci_edit') : t('web.ci_view')) + ' ' + category.name;
  return (
    <button
      type="button"
      className="cicon-cell"
      onClick={open}
      aria-label={action}
      aria-haspopup="dialog"
      title={action}
    >
      {settings.isPending ? '…' : settings.isError ? '—' : <Mark icon={mark} />}
      <Icon name={editable ? (mark ? 'edit' : 'plus') : 'eye'} size={13} />
    </button>
  );
}
export function CategoryIconsSection({
  denied,
  mayEdit,
  categories,
  target,
  onTarget,
}: {
  /** The category whose icon is open; '' for the picker, null when the drawer is closed. */
  target: string | null;
  onTarget: (id: string | null) => void;
  /** No `settings.view`: the section is not drawn at all. */
  denied: boolean;
  /** `settings.edit`. */
  mayEdit: boolean;
  /** The page's own read of the catalogue (`/product-categories`). */
  categories: readonly ProductCategoryListingResponse[];
}) {
  const [search, setSearch] = useState('');
  const [switchTo, ask] = useState<{ target: string | null } | null>(null);
  const listFind = useRef<HTMLInputElement>(null);
  const selected = categories.find((row) => row.id === target);
  useEffect(() => {
    if (target === null) return;
    const id = requestAnimationFrame(() => {
      if (!selected) listFind.current?.focus();
      const host = document.querySelector<HTMLElement>('.drawer:has(.cicon-body) .drawer-body');
      if (host) host.scrollTop = 0;
    });
    return () => cancelAnimationFrame(id);
  }, [target]);
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: !denied });
  const find = (key: string) => settings.data?.settings.find((one) => one.key === key);
  const setting = find(CATEGORY_ICONS_SETTING);
  const stored = useMemo<CategoryIcons>(
    () => parsed<CategoryIcons>(categoryIconsSchema, setting?.value),
    [setting?.value],
  );
  const colorsValue = find(CATEGORY_COLORS_SETTING)?.value;
  const stylesValue = find(INLINE_BUTTONS_SETTING)?.value;
  const inlineIconsValue = find(INLINE_BUTTON_ICONS_SETTING)?.value;
  const colors = useMemo<CategoryColors>(
    () => parsed<CategoryColors>(categoryColorsSchema, colorsValue),
    [colorsValue],
  );
  const styles = useMemo<InlineButtonStyles>(
    () => parsed<InlineButtonStyles>(inlineButtonStylesSchema, stylesValue),
    [stylesValue],
  );
  const inlineIcons = useMemo<InlineButtonIcons>(
    () => parsed<InlineButtonIcons>(inlineButtonIconsSchema, inlineIconsValue),
    [inlineIconsValue],
  );

  // The draft keeps the VERSION it was edited from: a save never claims a later read's.
  const [draft, setDraft] = useState<{
    readonly icons: Draft;
    readonly basisVersion: number | null;
  } | null>(null);
  const current = draft?.icons ?? typedOf(stored);
  const bad = invalidCategoryIcons(current);
  const isBad = (id: string, field: 'before' | 'after') =>
    bad.some((one) => one.id === id && one.field === field);
  const invalid = setting?.storedValueInvalid === true;
  const unsaved = draft !== null && (invalid || !same(draft.icons, typedOf(stored)));
  const basisVersion = setting?.version ?? null;
  const changedElsewhere =
    draft !== null && setting !== undefined && setting.version !== draft.basisVersion;
  useUnsavedChanges(mayEdit && unsaved);

  const edit = (id: string, field: 'before' | 'after', value: string) =>
    setDraft((before) => {
      const icons = before?.icons ?? typedOf(stored);
      const entry = icons[id] ?? { before: '', after: '' };
      return {
        icons: { ...icons, [id]: { ...entry, [field]: value } },
        basisVersion: before === null ? basisVersion : before.basisVersion,
      };
    });

  const rows = useMemo(() => orderedCategories(categories), [categories]);
  const decorated = rows.filter(
    (row) => canonicalCategoryIcons(current)[row.id] !== undefined,
  ).length;

  const save = useMutation({
    mutationFn: (command: {
      idempotencyKey: string;
      value: CategoryIcons;
      expectedVersion: number | null;
    }) => saveSetting({ key: CATEGORY_ICONS_SETTING, ...command }),
    onSuccess: async (result) => {
      submission.settle();
      setDraft(null);
      notify({
        tone: result.changed ? 'ok' : 'info',
        message: t(result.changed ? 'web.ci_saved' : 'web.ci_unchanged'),
      });
      await client.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      notify({ tone: 'danger', message: t('web.ci_failed'), error });
      void client.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const field = (
    category: ProductCategoryListingResponse,
    which: 'before' | 'after',
    name: string,
  ) => {
    const typed = current[category.id]?.[which] ?? '';
    const wrong = isBad(category.id, which);
    const label = which === 'before' ? t('web.ci_before_label') : t('web.ci_after_label');
    const id = `ci-${which}-${category.id}`;
    return (
      <div className="ib-icon" data-testid={`ci-${which}`}>
        <label className="muted small" htmlFor={id}>
          {label} <span className="muted small">{t('web.bb_optional')}</span>
        </label>
        <input
          id={id}
          type="text"
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          inputMode={which === 'before' ? 'numeric' : undefined}
          maxLength={which === 'before' ? 64 : 32}
          className={`input sm${which === 'before' ? ' mono' : ''}`}
          value={typed}
          placeholder={t(
            which === 'before' ? 'web.ci_before_placeholder' : 'web.ci_after_placeholder',
          )}
          disabled={!mayEdit || save.isPending}
          aria-invalid={wrong}
          aria-label={`${label} — ${name}`}
          onChange={(event) =>
            edit(
              category.id,
              which,
              which === 'before' ? latinDigits(event.target.value) : event.target.value,
            )
          }
        />
        {typed !== '' && mayEdit && (
          <Button
            variant="ghost"
            size="sm"
            disabled={save.isPending}
            aria-label={`${t('web.ci_remove')} ${label} — ${name}`}
            onClick={() => edit(category.id, which, '')}
          >
            {t('web.ci_remove')}
          </Button>
        )}
        {wrong && (
          <span className="small ib-icon-error" role="alert">
            {t(which === 'before' ? 'web.ci_before_invalid' : 'web.ci_after_invalid')}
          </span>
        )}
      </div>
    );
  };

  const visible = rows.filter((c) => foldText(displayName(c)).includes(foldText(search)));
  const icons = canonicalCategoryIcons(current);
  const resetTo = (next: string | null) => {
    ask(null);
    setDraft(null);
    save.reset();
    if (next === null) setSearch('');
    onTarget(next);
  };
  const changeTarget = (next: string | null) => {
    if (save.isPending || confirmDialogOpen()) return;
    if (unsaved || leaveGuarded()) ask({ target: next });
    else resetTo(next);
  };
  const close = () => changeTarget(null);
  const preview = (category: ProductCategoryListingResponse) => {
    const key = category.id,
      own = icons[key];
    const valid: CategoryIcons = {
      [key]: {
        ...(own?.before && !isBad(key, 'before') ? { before: own.before } : {}),
        ...(own?.after && !isBad(key, 'after') ? { after: own.after } : {}),
      },
    };
    const icon = categoryButtonIconOf(key, valid, inlineIcons);
    const text = categoryButtonText(displayName(category), categoryIconOf(key, valid).after);
    const style = categoryButtonStyleOf(key, colors, styles);
    return (
      <div className="cicon-preview ci-list">
        <span className="small muted">{t('web.ci_preview')}</span>
        <div className="ib-head" aria-live="polite">
          <span
            className={'menu-preview-key ib-preview bb-style-' + style}
            data-testid="ci-preview"
          >
            {icon !== null && (
              <span
                className="bb-icon-mark"
                title={t('web.ci_mark_title')}
                aria-label={t('web.ci_premium_place')}
                data-testid="ci-icon-mark"
              >
                ✦
              </span>
            )}
            <span data-testid="ci-preview-text">{text}</span>
          </span>
        </div>
        {icon !== null && <small>{t('web.ci_premium_note')}</small>}
      </div>
    );
  };
  const status = (c: ProductCategoryListingResponse) =>
    c.status !== 'ACTIVE' ? (
      <Badge tone="neutral" title={t('web.cc_inactive')}>
        {t('web.word_inactive')}
      </Badge>
    ) : c.visibility === 'HIDDEN' ? (
      <Badge tone="neutral" title={t('web.cc_hidden')}>
        {t('web.word_hidden')}
      </Badge>
    ) : null;
  return (
    <>
      <Drawer
        open={target !== null}
        onClose={close}
        title={t('web.ci_title')}
        foot={
          selected ? (
            <div className="cicon-footer">
              <span className="muted small" role="status">
                {unsaved ? t('web.ci_unsaved') : save.isSuccess ? t('web.category_saved') : ''}
              </span>
              <Button variant="ghost" onClick={close} disabled={save.isPending}>
                {t('web.close')}
              </Button>
              {mayEdit && (
                <Button
                  variant="primary"
                  icon="check"
                  disabled={
                    !(unsaved || invalid) ||
                    bad.length > 0 ||
                    save.isPending ||
                    !setting ||
                    changedElsewhere
                  }
                  onClick={() => {
                    const command = {
                      value: icons,
                      expectedVersion: draft === null ? basisVersion : draft.basisVersion,
                    };
                    save.mutate({ ...command, idempotencyKey: submission.current(command) });
                  }}
                >
                  {t('web.ci_save_one')}
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        <StateSwitch query={settings} denied={denied} isEmpty={false}>
          <div className="cicon-body" id="category-icons">
            {invalid && <Banner tone="warn">{t('web.ci_stored_invalid')}</Banner>}
            {!mayEdit && <Banner tone="info">{t('web.ci_denied_edit')}</Banner>}
            {!selected ? (
              <div className="cicon-picker">
                <div className="cicon-head">
                  <strong>{t('web.ci_pick_category')}</strong>
                  <span className="muted small">
                    {t('web.ci_decorated_of')
                      .replace('{n}', formatNumber(decorated))
                      .replace('{total}', formatNumber(rows.length))}
                  </span>
                </div>
                <label className="cicon-search">
                  <Icon name="search" size={16} />
                  <input
                    ref={listFind}
                    value={search}
                    aria-label={t('web.ci_search_category')}
                    placeholder={t('web.ci_search_category_hint')}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && visible.length) {
                        e.preventDefault();
                        changeTarget(visible[0]!.id);
                      }
                    }}
                  />
                  {search && (
                    <button
                      type="button"
                      aria-label={t('web.ci_search_category_clear')}
                      onClick={() => {
                        setSearch('');
                        listFind.current?.focus();
                      }}
                    >
                      <Icon name="x" size={15} />
                    </button>
                  )}
                </label>
                <div className="cicon-options">
                  {visible.map((c) => (
                    <button type="button" key={c.id} onClick={() => changeTarget(c.id)}>
                      <span className="cicon-symbol">
                        {c.emoji || <Icon name="folder" size={17} />}
                      </span>
                      <span className="cicon-option-title">
                        <strong>{c.name}</strong>
                        <small>
                          {formatNumber(c.productCount)} {t('web.word_product')} {status(c)}
                        </small>
                      </span>
                      <Mark icon={icons[c.id]} />
                      <Icon name="chevronLeft" size={15} />
                    </button>
                  ))}
                  {!visible.length && (
                    <p className="small muted" role="status">
                      {t('web.ci_category_none')}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="cicon-head">
                  <strong>{displayName(selected)}</strong> {status(selected)}
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="chevron"
                    disabled={save.isPending}
                    onClick={() => changeTarget('')}
                  >
                    {t('web.ci_change_category')}
                  </Button>
                </div>
                {preview(selected)}
                {(selected.status !== 'ACTIVE' || selected.visibility === 'HIDDEN') && (
                  <p className="small muted">{t('web.cc_kept_note')}</p>
                )}
                <div className="cicon-fields ci-list">
                  {field(selected, 'before', selected.name)}
                  {field(selected, 'after', selected.name)}
                  {mayEdit && (
                    <div className="cicon-quick" role="group" aria-label={t('web.ci_quick_emoji')}>
                      {quick.map((e) => (
                        <button
                          type="button"
                          key={e}
                          disabled={save.isPending}
                          aria-pressed={icons[selected.id]?.after === e}
                          aria-label={`${t('web.category_emoji')} ` + e}
                          title={`${t('web.ci_after_name')} ` + e}
                          onClick={() => edit(selected.id, 'after', e)}
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <Disclosure size="sm" summary={t('web.ci_advanced')}>
                  <ButtonEmojiOverrideEditor
                    key={selected.id}
                    target={{ category: selected.id }}
                    label={displayName(selected)}
                    mayEdit={mayEdit}
                    allowCleanup
                  />
                </Disclosure>
                <Disclosure size="sm" summary={t('web.ci_guide')}>
                  <p className="muted small">{t('web.ci_hint')}</p>
                  <p className="muted small">{t('web.ci_limits')}</p>
                </Disclosure>
                {save.isError && <ErrorReport error={save.error} />}
                {changedElsewhere && mayEdit && (
                  <Banner tone="warn">
                    {t('web.ib_changed_elsewhere')}{' '}
                    <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                      {t('web.ib_reload')}
                    </Button>
                  </Banner>
                )}
              </>
            )}
          </div>
        </StateSwitch>
      </Drawer>
      {switchTo && (
        <ConfirmDialog
          title={t('web.unsaved_title')}
          question={t('web.discard_draft_question')}
          confirmLabel={t('web.discard')}
          cancelLabel={t('web.unsaved_stay')}
          onCancel={() => ask(null)}
          onConfirm={() => resetTo(switchTo.target)}
        />
      )}
    </>
  );
}
