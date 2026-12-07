import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  appearanceMarkersIn,
  CUSTOM_EMOJI_ID_PATTERN,
  customEmojiIdSchema,
  DEFAULT_BUTTON_EMOJI_APPEARANCE,
  parseCustomEmojiMarkerBody,
  type SettingListResponse,
} from '@nexa/contracts';
import {
  fetchAppearance,
  fetchBotMenuBuilder,
  fetchBroadcastEmojiUsage,
  fetchProductCategories,
  fetchTemplates,
} from '../api/client';
import { t } from '../i18n/web.fa';
import { mayRequest, queryState, staleAfterError } from '../view-state';
import { APPEARANCE_SLOT_LABEL } from '../appearance-labels';
import { useLinkHandler } from '../router';
import { Button, Disclosure, Ltr } from '../ui/kit';
import { currentEmojiAppearance } from './appearance-transfer-model';

const PAGE_SIZE = 20;
const targetLink = (id: string) => `/appearance?target=${encodeURIComponent(id)}`;

export function EmojiLibraryUsage({
  id,
  settings,
  mayViewTemplates,
  mayViewBroadcasts,
  mayViewCategories,
}: {
  readonly id: string;
  readonly settings: SettingListResponse | undefined;
  readonly mayViewTemplates: boolean;
  readonly mayViewBroadcasts: boolean;
  readonly mayViewCategories: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [after, setAfter] = useState<string>();
  const onLink = useLinkHandler();
  const enabled = open && CUSTOM_EMOJI_ID_PATTERN.test(id);
  const slots = useQuery({ queryKey: ['appearance'], queryFn: fetchAppearance, enabled });
  const menu = useQuery({ queryKey: ['bot-menu-builder'], queryFn: fetchBotMenuBuilder, enabled });
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: fetchTemplates,
    enabled: enabled && mayViewTemplates,
  });
  const drafts = useQuery({
    queryKey: ['broadcast-emoji-usage', id, after],
    queryFn: () => fetchBroadcastEmojiUsage(id, after),
    enabled: enabled && mayViewBroadcasts,
    // Check access again on returning to a page. An unused page should not keep
    // broadcast titles or button labels in the browser's query cache.
    staleTime: 0,
    gcTime: 0,
  });
  const draftState = queryState(drafts);
  const draftStale = staleAfterError(drafts);
  const draftPage =
    draftState === 'ready' && !drafts.isFetching && !draftStale ? drafts.data : undefined;
  const rows = settings?.settings ?? [];
  const valueOf = (key: string) => rows.find((row) => row.key === key)?.value;
  const appearance =
    rows.length > 0 ? currentEmojiAppearance(rows) : DEFAULT_BUTTON_EMOJI_APPEARANCE;
  const categoryIds = new Set<string>();
  if (enabled && mayViewCategories) {
    for (const [key, value] of Object.entries(appearance.categories)) {
      if (value?.mode === 'CUSTOM' && value.icon.id === id) categoryIds.add(key);
    }
    for (const [key, value] of Object.entries(
      (valueOf('bot.category_icons') ?? {}) as Record<string, { before?: string }>,
    )) {
      if (value?.before === id) categoryIds.add(key);
    }
  }
  const categories = useQuery({
    queryKey: ['product-categories'],
    queryFn: fetchProductCategories,
    enabled: categoryIds.size > 0,
  });
  const slotState = queryState(slots);
  const menuState = queryState(menu);
  const templateState = mayViewTemplates ? queryState(templates) : 'ready';
  const categoryState = categoryIds.size > 0 ? queryState(categories) : 'ready';
  const states = [slotState, menuState, templateState, categoryState];
  const menuData = menuState === 'ready' ? menu.data : undefined;
  const targets = new Map<string, { label: string; href: string }>();
  const matchingSlots = new Set<string>();
  const addTarget = (target: string, label = target, href = targetLink(target)) =>
    targets.set(target, { label, href });
  const usesMarker = (body: string) =>
    appearanceMarkersIn(body).some(
      (marker) => parseCustomEmojiMarkerBody(marker)?.id === id || matchingSlots.has(marker),
    );
  if (enabled) {
    for (const slot of slotState === 'ready' ? (slots.data?.slots ?? []) : []) {
      if (slot.customEmojiId !== id) continue;
      matchingSlots.add(slot.slot);
      addTarget(
        `slot:${slot.slot}`,
        t(APPEARANCE_SLOT_LABEL[slot.slot]),
        `/appearance?slot=${encodeURIComponent(slot.slot)}`,
      );
    }
    for (const [head, layout] of [
      ['draft', menuData?.draft.layout],
      ['published', menuData?.published?.layout],
    ] as const) {
      if (layout == null) continue;
      for (const button of layout.buttons) {
        if (
          button.directIcon === undefined
            ? matchingSlots.has(button.iconSlot ?? '')
            : button.directIcon.id === id
        )
          addTarget(
            `${head}:${button.button}`,
            `${t(head === 'draft' ? 'web.bc_state_draft' : 'web.appearance_usage_published')} · ${menuData?.items.find((item) => item.id === button.button)?.label ?? button.button}`,
            head === 'published' ? '/bot-buttons?published=1' : targetLink(`main:${button.button}`),
          );
      }
      if (layout.v === 2) {
        for (const button of layout.customButtons) {
          if (button.directIcon?.id === id)
            addTarget(
              `${head}:${button.ref}`,
              `${t(head === 'draft' ? 'web.bc_state_draft' : 'web.appearance_usage_published')} · ${menuData?.customButtons.find((item) => item.ref === button.ref)?.label ?? t('web.bb_custom_badge')}`,
              head === 'published' ? '/bot-buttons?published=1' : targetLink(`main:${button.ref}`),
            );
        }
      }
    }
    for (const [key, value] of Object.entries(appearance.inline)) {
      if (value?.mode === 'CUSTOM' && value.icon.id === id) addTarget(`inline:${key}`);
    }
    for (const [key, value] of Object.entries(
      (valueOf('bot.inline_button_icons') ?? {}) as Record<string, unknown>,
    )) {
      if (value === id) addTarget(`inline:${key}`);
    }
    for (const [key, value] of Object.entries(
      (valueOf('bot.payment_method_appearance') ?? {}) as Record<
        string,
        { customEmojiId?: string }
      >,
    )) {
      if (value?.customEmojiId === id) addTarget(`payment:${key}`);
    }
    if (mayViewCategories && categoryState === 'ready') {
      for (const category of categories.data?.categories ?? []) {
        if (categoryIds.has(category.id)) addTarget(`category:${category.id}`, category.name);
      }
    }
    if (mayViewTemplates && templateState === 'ready') {
      for (const template of templates.data?.templates ?? []) {
        if (usesMarker(template.overrideBody ?? template.body))
          addTarget(
            template.key,
            template.key,
            `/content?template=${encodeURIComponent(template.key)}`,
          );
      }
    }
  }
  const visible = [...targets.values()].slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const pending = states.includes('loading');
  const failed = states.includes('error');
  const reset = (expanded: boolean) => {
    setOpen(expanded);
    setPage(0);
  };
  return (
    <Disclosure size="sm" summary={t('web.appearance_emoji_usage')} onToggle={reset}>
      {!enabled ? null : pending ? (
        <p role="status">{t('web.appearance_workbench_loading')}</p>
      ) : (
        <>
          {visible.length === 0 && !failed && <p>{t('web.appearance_emoji_no_usage')}</p>}
          <ul>
            {visible.map(({ label, href }, index) => (
              <li key={`${href}:${index}`}>
                <a href={href} onClick={onLink}>
                  <Ltr>{label}</Ltr>
                </a>
              </li>
            ))}
          </ul>
          {page > 0 && (
            <Button type="button" size="sm" onClick={() => setPage(page - 1)}>
              {t('web.appearance_usage_back')}
            </Button>
          )}
          {(page + 1) * PAGE_SIZE < targets.size && (
            <Button type="button" size="sm" onClick={() => setPage(page + 1)}>
              {t('web.appearance_usage_more')}
            </Button>
          )}
          {failed && <p role="status">{t('web.appearance_workbench_missing')}</p>}
          {mayViewBroadcasts && customEmojiIdSchema.safeParse(id).success && (
            <>
              <h4>{t('web.bc_state_draft')}</h4>
              {(draftState === 'loading' || drafts.isFetching) && (
                <p role="status">{t('web.appearance_workbench_loading')}</p>
              )}
              {(draftState === 'error' || draftStale) && (
                <p role="status">{t('web.appearance_workbench_missing')}</p>
              )}
              {draftPage?.drafts.length === 0 && (
                <p>{t('web.appearance_usage_empty_draft_page')}</p>
              )}
              <ul>
                {draftPage?.drafts.flatMap((draft) =>
                  [
                    ...(draft.body === null
                      ? []
                      : [
                          {
                            key: 'body',
                            label: t(
                              draft.body === 'TEXT'
                                ? 'web.appearance_usage_message'
                                : 'web.appearance_usage_caption',
                            ),
                          },
                        ]),
                    ...draft.buttons.map(({ index, label }) => ({
                      key: String(index),
                      label: `${index} · ${label}`,
                    })),
                  ].map(({ key, label }) => (
                    <li key={`${draft.id}:${key}`}>
                      <a href={`/broadcasts/${draft.id}`} onClick={onLink}>
                        {draft.title} · {label}
                      </a>
                    </li>
                  )),
                )}
              </ul>
              {after !== undefined && mayRequest(drafts, !enabled || !mayViewBroadcasts) && (
                <Button type="button" size="sm" onClick={() => setAfter(undefined)}>
                  {t('web.appearance_usage_first')}
                </Button>
              )}
              {draftPage?.next && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setAfter(draftPage.next ?? undefined)}
                >
                  {t('web.appearance_usage_more')}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </Disclosure>
  );
}
