import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  appearanceMarkersIn,
  appearancePackageSettings,
  CUSTOM_EMOJI_ID_PATTERN,
  parseCustomEmojiMarkerBody,
  type SettingListResponse,
} from '@nexa/contracts';
import { fetchAppearance, fetchBotMenuBuilder, fetchTemplates } from '../api/client';
import { t } from '../i18n/web.fa';
import { Disclosure, Ltr } from '../ui/kit';

function containsId(value: unknown, id: string): boolean {
  if (typeof value !== 'object' || value === null) return value === id;
  return Object.values(value).some((item) => containsId(item, id));
}

export function EmojiLibraryUsage({
  id,
  settings,
  mayViewTemplates,
}: {
  readonly id: string;
  readonly settings: SettingListResponse | undefined;
  readonly mayViewTemplates: boolean;
}) {
  const [open, setOpen] = useState(false);
  const enabled = open && CUSTOM_EMOJI_ID_PATTERN.test(id);
  const slots = useQuery({ queryKey: ['appearance'], queryFn: fetchAppearance, enabled });
  const menu = useQuery({ queryKey: ['bot-menu-builder'], queryFn: fetchBotMenuBuilder, enabled });
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: fetchTemplates,
    enabled: enabled && mayViewTemplates,
  });
  const targets = new Set<string>();
  if (enabled) {
    for (const slot of slots.data?.slots ?? []) {
      if (slot.customEmojiId === id) targets.add(`slot:${slot.slot}`);
    }
    for (const [head, layout] of [
      ['draft', menu.data?.draft.layout],
      ['published', menu.data?.published?.layout],
    ] as const) {
      if (layout === undefined || layout === null) continue;
      for (const button of layout.buttons)
        if (button.directIcon?.id === id) targets.add(`${head}:${button.button}`);
      if (layout.v === 2) {
        for (const button of layout.customButtons)
          if (button.directIcon?.id === id) targets.add(`${head}:${button.ref}`);
      }
    }
    for (const row of settings?.settings ?? []) {
      if (
        row.key !== 'bot.custom_emoji_library' &&
        Object.hasOwn(appearancePackageSettings, row.key) &&
        containsId(row.value, id)
      )
        targets.add(row.key);
    }
    for (const template of mayViewTemplates ? (templates.data?.templates ?? []) : []) {
      if (
        appearanceMarkersIn(template.overrideBody ?? template.body).some(
          (marker) => parseCustomEmojiMarkerBody(marker)?.id === id,
        )
      )
        targets.add(template.key);
    }
  }
  const pending = slots.isPending || menu.isPending || (mayViewTemplates && templates.isPending);
  const failed = slots.isError || menu.isError || (mayViewTemplates && templates.isError);
  return (
    <Disclosure size="sm" summary={t('web.appearance_emoji_usage')} onToggle={setOpen}>
      {!enabled ? null : pending ? (
        <p role="status">{t('web.appearance_workbench_loading')}</p>
      ) : targets.size === 0 && !failed ? (
        <p>{t('web.appearance_emoji_no_usage')}</p>
      ) : (
        <>
          <ul>
            {[...targets].map((target) => (
              <li key={target}>
                <Ltr>{target}</Ltr>
              </li>
            ))}
          </ul>
          {failed && <p role="status">{t('web.appearance_workbench_missing')}</p>}
        </>
      )}
    </Disclosure>
  );
}
