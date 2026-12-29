import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CONTROL_ERROR_CODES,
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_APPEARANCE_ACCENTS,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  MINIAPP_APPEARANCE_IMAGE_TYPES,
  MINIAPP_APPEARANCE_MODES,
  MINIAPP_CARD_STYLES,
  MINIAPP_DOCK_STYLES,
  MINIAPP_IMAGE_SLOTS,
  miniAppDesignSchema,
  type MiniAppAppearance,
  type MiniAppDesign,
  type MiniAppImageSlot,
} from '@nexa/contracts';
import {
  ApiError,
  fetchBots,
  fetchMiniAppAppearance,
  miniAppAppearanceImageUrl,
  saveMiniAppAppearance,
} from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { messageFor } from './settings';
import {
  Badge,
  Banner,
  Card,
  ErrorRef,
  Field,
  PageHead,
  StateSwitch,
  useDiscardGuard,
  useToast,
  useUnsavedChanges,
} from '../ui/kit';
import { FilePicker } from '../ui/file-picker';
import { Icon, type IconName } from '../ui/icons';
import '../styles/pages/miniapp-appearance.css';

type ImageDraft = Partial<Record<MiniAppImageSlot, File | null>>;
type PreviewSize = 'mobile' | 'desktop';

const SECTION_ICON: Record<MiniAppDesign['home'][number]['id'], IconName> = {
  pending: 'orders',
  services: 'services',
  banner: 'megaphone',
  vpn: 'globe',
  digital: 'layers',
  shortcuts: 'grid',
};
const MINI_TOOLS = [
  ['sections', 'layers', 'web.miniapp_appearance_sections'],
  ['content', 'content', 'web.miniapp_appearance_content'],
  ['style', 'palette', 'web.miniapp_appearance_style'],
  ['images', 'upload', 'web.miniapp_appearance_images'],
] as const;
const SECTION_LABEL: Readonly<Record<MiniAppDesign['home'][number]['id'], WebKey>> = {
  pending: 'web.miniapp_appearance_section_pending',
  services: 'web.miniapp_appearance_section_services',
  banner: 'web.miniapp_appearance_section_banner',
  vpn: 'web.miniapp_appearance_section_vpn',
  digital: 'web.miniapp_appearance_section_digital',
  shortcuts: 'web.miniapp_appearance_section_shortcuts',
};
const SLOT_LABEL: Readonly<Record<MiniAppImageSlot, WebKey>> = {
  banner: 'web.miniapp_appearance_image_banner',
  vpn: 'web.miniapp_appearance_image_vpn',
  digital: 'web.miniapp_appearance_image_digital',
  'vpn-store': 'web.miniapp_appearance_image_vpn_store',
  'digital-store': 'web.miniapp_appearance_image_digital_store',
};
const MODE_LABEL: Readonly<Record<(typeof MINIAPP_APPEARANCE_MODES)[number], WebKey>> = {
  telegram: 'web.miniapp_appearance_mode_telegram',
  light: 'web.miniapp_appearance_mode_light',
  dark: 'web.miniapp_appearance_mode_dark',
};
const ACCENT_LABEL: Readonly<Record<(typeof MINIAPP_APPEARANCE_ACCENTS)[number], WebKey>> = {
  mono: 'web.miniapp_appearance_accent_mono',
  cobalt: 'web.miniapp_appearance_accent_cobalt',
  emerald: 'web.miniapp_appearance_accent_emerald',
  violet: 'web.miniapp_appearance_accent_violet',
  gold: 'web.miniapp_appearance_accent_gold',
  teal: 'web.miniapp_appearance_accent_teal',
  orange: 'web.miniapp_appearance_accent_orange',
  sapphire: 'web.miniapp_appearance_accent_sapphire',
  burgundy: 'web.miniapp_appearance_accent_burgundy',
  indigo: 'web.miniapp_appearance_accent_indigo',
};
const PREVIEW_TABS: readonly { label: WebKey; icon: IconName }[] = [
  { label: 'web.miniapp_appearance_preview_title', icon: 'dashboard' },
  { label: 'web.miniapp_appearance_preview_store', icon: 'orders' },
  { label: 'web.miniapp_appearance_preview_services', icon: 'layers' },
  { label: 'web.miniapp_appearance_preview_wallet', icon: 'wallet' },
  { label: 'web.miniapp_appearance_preview_profile', icon: 'user' },
];

const copy = (design: MiniAppDesign): MiniAppDesign => structuredClone(design);
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string')
        return reject(new Error('Could not read the selected image.'));
      const comma = result.indexOf(',');
      if (comma < 0) return reject(new Error('Could not encode the selected image.'));
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function useObjectUrl(file: File | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!(file instanceof File)) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

function imageSource(
  botId: string,
  slot: MiniAppImageSlot,
  saved: MiniAppAppearance | undefined,
  draft: ImageDraft,
): string | null {
  const value = draft[slot];
  if (value === null) return null;
  if (value instanceof File) return null; // the preview URL is supplied by ImageControl
  const asset = saved?.images[slot];
  return asset == null ? null : miniAppAppearanceImageUrl(botId, slot, asset.sha256);
}

export function MiniAppAppearancePage({ denied, mayEdit }: { denied: boolean; mayEdit: boolean }) {
  const bots = useQuery({
    queryKey: ['miniapp-appearance', 'bots'],
    queryFn: fetchBots,
    enabled: !denied,
  });
  const botRows = bots.data?.bots ?? [];
  const [editorTab, setEditorTab] = useState<(typeof MINI_TOOLS)[number][0]>('sections');
  const [selectedBot, setSelectedBot] = useState('');
  const botId = selectedBot || botRows[0]?.id || '';
  const appearance = useQuery({
    queryKey: ['miniapp-appearance', botId],
    queryFn: () => fetchMiniAppAppearance(botId),
    enabled: !denied && botId !== '',
  });
  const stored = appearance.data;
  const [design, setDesign] = useState<MiniAppDesign>(() => copy(DEFAULT_MINIAPP_DESIGN));
  const [draftImages, setDraftImages] = useState<ImageDraft>({});
  const [baseline, setBaseline] = useState<MiniAppAppearance | null>(null);
  const [previewSize, setPreviewSize] = useState<PreviewSize>('mobile');
  const [initializedFor, setInitializedFor] = useState('');
  const toast = useToast();
  const client = useQueryClient();
  const submission = useSubmissionKey();

  useEffect(() => {
    if (stored === undefined || initializedFor === botId) return;
    setDesign(copy(stored.design));
    setBaseline(stored);
    setDraftImages({});
    setInitializedFor(botId);
  }, [botId, initializedFor, stored]);

  const persisted = baseline ?? stored;
  const dirty =
    baseline !== null && (!same(design, baseline.design) || Object.keys(draftImages).length > 0);
  const discard = useDiscardGuard(mayEdit && dirty);
  const invalidImage = Object.values(draftImages).some(
    (file) =>
      file instanceof File &&
      (file.size < 1 ||
        file.size > MINIAPP_APPEARANCE_IMAGE_MAX_BYTES ||
        !MINIAPP_APPEARANCE_IMAGE_TYPES.includes(
          file.type as (typeof MINIAPP_APPEARANCE_IMAGE_TYPES)[number],
        )),
  );
  const invalidAction =
    design.banner.action.kind === 'LINK' &&
    !miniAppDesignSchema.shape.banner.safeParse(design.banner).success;
  useUnsavedChanges(mayEdit && dirty);
  const save = useMutation({
    mutationFn: async () => {
      if (baseline === null) throw new Error('Mini App appearance has not loaded.');
      const images: Record<string, { mimeType: string; contentBase64: string } | null> = {};
      for (const slot of MINIAPP_IMAGE_SLOTS) {
        if (!(slot in draftImages)) continue;
        const file = draftImages[slot];
        if (file === undefined) continue;
        images[slot] =
          file === null ? null : { mimeType: file.type, contentBase64: await fileAsBase64(file) };
      }
      const body = {
        expectedVersion: baseline.version,
        idempotencyKey: submission.current({ botId, design, images }),
        design,
        images,
      };
      return saveMiniAppAppearance(botId, body as Parameters<typeof saveMiniAppAppearance>[1]);
    },
    onSuccess: (next) => {
      const { changed = true, ...saved } = next as MiniAppAppearance & { changed?: boolean };
      submission.settle();
      setDesign(copy(saved.design));
      setBaseline(saved);
      setDraftImages({});
      setInitializedFor(botId);
      client.setQueryData(['miniapp-appearance', botId], saved);
      toast({
        tone: changed ? 'ok' : 'info',
        message: t(changed ? 'web.miniapp_appearance_saved' : 'web.unchanged'),
      });
    },
    onError: (error) => {
      submission.settleOn(error);
    },
  });
  const canEdit = mayEdit && !save.isPending;
  const versionConflict =
    save.error instanceof ApiError && save.error.code === CONTROL_ERROR_CODES.VERSION_CONFLICT;

  const setPart = <K extends keyof MiniAppDesign>(key: K, value: MiniAppDesign[K]) =>
    setDesign((previous) => ({ ...previous, [key]: value }));
  const moveSection = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= design.home.length) return;
    const home = [...design.home];
    [home[index], home[target]] = [home[target]!, home[index]!];
    setPart('home', home);
  };

  return (
    <div className="miniapp-appearance-page">
      <PageHead
        title={t('web.miniapp_appearance_title')}
        subtitle={t('web.miniapp_appearance_subtitle')}
      />
      <StateSwitch
        query={bots}
        denied={denied}
        isEmpty={botRows.length === 0}
        empty={<Banner tone="neutral">{t('web.miniapp_appearance_no_bots')}</Banner>}
      >
        <Card className="br-bot-picker">
          <Field label={t('web.miniapp_appearance_bot')} htmlFor="miniapp-appearance-bot">
            <select
              id="miniapp-appearance-bot"
              value={botId}
              disabled={save.isPending}
              onChange={(event) => {
                const nextBot = event.target.value;
                discard.confirmDiscard(() => {
                  setSelectedBot(nextBot);
                  setInitializedFor('');
                  setBaseline(null);
                  setDraftImages({});
                  save.reset();
                });
              }}
            >
              {botRows.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  @{bot.username} · {bot.tenant.displayName}
                </option>
              ))}
            </select>
          </Field>
        </Card>
        <StateSwitch query={appearance}>
          {persisted !== undefined && (
            <>
              {save.isError && (
                <Banner
                  tone="danger"
                  action={
                    versionConflict ? (
                      <button
                        type="button"
                        className="btn sm secondary"
                        onClick={() =>
                          discard.confirmDiscard(() => {
                            void (async () => {
                              const result = await appearance.refetch();
                              if (result.isSuccess) {
                                setDesign(copy(result.data.design));
                                setBaseline(result.data);
                                setDraftImages({});
                                setInitializedFor(botId);
                                save.reset();
                              }
                            })();
                          })
                        }
                      >
                        {t('web.miniapp_appearance_reload')}
                      </button>
                    ) : undefined
                  }
                >
                  {versionConflict ? t('web.miniapp_appearance_conflict') : messageFor(save.error)}
                  <ErrorRef error={save.error} />
                </Banner>
              )}
              <div className="miniapp-appearance-grid">
                <div className="miniapp-appearance-editor">
                  <div className="br-mini-tabs">
                    {MINI_TOOLS.map(([key, icon, label]) => (
                      <button
                        key={key}
                        type="button"
                        className="btn sm"
                        aria-pressed={editorTab === key}
                        onClick={() => setEditorTab(key)}
                      >
                        <Icon name={icon} size={16} />
                        {t(label)}
                      </button>
                    ))}
                  </div>
                  <div hidden={editorTab !== 'sections'}>
                    <Card title={t('web.miniapp_appearance_sections')}>
                      <ol className="miniapp-appearance-section-list">
                        {design.home.map((section, index) => (
                          <li key={section.id} data-enabled={section.enabled}>
                            <span className="br-slot-icon">
                              <Icon name={SECTION_ICON[section.id]} size={17} />
                            </span>
                            <b>{t(SECTION_LABEL[section.id])}</b>
                            <button
                              type="button"
                              className="btn sm secondary"
                              disabled={!canEdit || index === 0}
                              aria-label={`${t('web.miniapp_appearance_move_up')} ${t(SECTION_LABEL[section.id])}`}
                              onClick={() => moveSection(index, -1)}
                            >
                              <Icon name="arrowUp" size={15} />
                            </button>
                            <button
                              type="button"
                              className="btn sm secondary"
                              disabled={!canEdit || index === design.home.length - 1}
                              aria-label={`${t('web.miniapp_appearance_move_down')} ${t(SECTION_LABEL[section.id])}`}
                              onClick={() => moveSection(index, 1)}
                            >
                              <Icon name="arrowDown" size={15} />
                            </button>
                            <label className="miniapp-appearance-visible">
                              <input
                                type="checkbox"
                                checked={section.enabled}
                                disabled={!canEdit}
                                onChange={(event) =>
                                  setPart(
                                    'home',
                                    design.home.map((row) =>
                                      row.id === section.id
                                        ? { ...row, enabled: event.target.checked }
                                        : row,
                                    ),
                                  )
                                }
                              />
                              {t('web.miniapp_appearance_visible')}
                            </label>
                          </li>
                        ))}
                      </ol>
                    </Card>
                  </div>
                  <div hidden={editorTab !== 'content'}>
                    <Card title={t('web.miniapp_appearance_content')}>
                      <div className="miniapp-appearance-fields">
                        <Field
                          label={t('web.miniapp_appearance_banner_title')}
                          htmlFor="miniapp-banner-title"
                        >
                          <input
                            id="miniapp-banner-title"
                            maxLength={80}
                            value={design.banner.title}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('banner', { ...design.banner, title: event.target.value })
                            }
                          />
                        </Field>
                        <Field
                          label={t('web.miniapp_appearance_banner_text')}
                          htmlFor="miniapp-banner-text"
                        >
                          <textarea
                            id="miniapp-banner-text"
                            maxLength={260}
                            rows={3}
                            value={design.banner.text}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('banner', { ...design.banner, text: event.target.value })
                            }
                          />
                        </Field>
                        <Field
                          label={t('web.miniapp_appearance_banner_action')}
                          htmlFor="miniapp-banner-action"
                        >
                          <select
                            id="miniapp-banner-action"
                            disabled={!canEdit}
                            value={
                              design.banner.action.kind === 'INTERNAL'
                                ? `internal:${design.banner.action.destination}`
                                : design.banner.action.kind
                            }
                            onChange={(event) => {
                              const value = event.target.value;
                              if (value === 'NONE')
                                setPart('banner', { ...design.banner, action: { kind: 'NONE' } });
                              else if (value.startsWith('internal:'))
                                setPart('banner', {
                                  ...design.banner,
                                  action: {
                                    kind: 'INTERNAL',
                                    destination: value.slice(9) as
                                      'store' | 'digital' | 'wallet' | 'support',
                                  },
                                });
                              else if (value === 'LINK')
                                setPart('banner', {
                                  ...design.banner,
                                  action: { kind: 'LINK', url: '' },
                                });
                            }}
                          >
                            <option value="NONE">{t('web.miniapp_appearance_action_none')}</option>
                            <option value="internal:store">
                              {t('web.miniapp_appearance_action_store')}
                            </option>
                            <option value="internal:digital">
                              {t('web.miniapp_appearance_action_digital')}
                            </option>
                            <option value="internal:wallet">
                              {t('web.miniapp_appearance_action_wallet')}
                            </option>
                            <option value="internal:support">
                              {t('web.miniapp_appearance_action_support')}
                            </option>
                            <option value="LINK">{t('web.miniapp_appearance_action_link')}</option>
                          </select>
                        </Field>
                        {design.banner.action.kind === 'LINK' && (
                          <Field
                            label={t('web.miniapp_appearance_link')}
                            htmlFor="miniapp-banner-link"
                            hint={t('web.miniapp_appearance_link_hint')}
                            {...(invalidAction
                              ? { error: t('web.miniapp_appearance_link_invalid') }
                              : {})}
                          >
                            <input
                              id="miniapp-banner-link"
                              dir="ltr"
                              type="url"
                              maxLength={512}
                              value={design.banner.action.url}
                              disabled={!canEdit}
                              onChange={(event) =>
                                setPart('banner', {
                                  ...design.banner,
                                  action: { kind: 'LINK', url: event.target.value },
                                })
                              }
                            />
                          </Field>
                        )}
                        {(['vpn', 'digital'] as const).map((kind) => (
                          <div className="miniapp-appearance-shop" key={kind}>
                            <h3>
                              {t(
                                kind === 'vpn'
                                  ? 'web.miniapp_appearance_vpn'
                                  : 'web.miniapp_appearance_digital',
                              )}
                            </h3>
                            <Field
                              label={t('web.miniapp_appearance_title_label')}
                              htmlFor={`miniapp-${kind}-title`}
                            >
                              <input
                                id={`miniapp-${kind}-title`}
                                maxLength={80}
                                value={design[kind].title}
                                disabled={!canEdit}
                                onChange={(event) =>
                                  setPart(kind, { ...design[kind], title: event.target.value })
                                }
                              />
                            </Field>
                            <Field
                              label={t('web.miniapp_appearance_text_label')}
                              htmlFor={`miniapp-${kind}-text`}
                            >
                              <textarea
                                id={`miniapp-${kind}-text`}
                                rows={2}
                                maxLength={260}
                                value={design[kind].text}
                                disabled={!canEdit}
                                onChange={(event) =>
                                  setPart(kind, { ...design[kind], text: event.target.value })
                                }
                              />
                            </Field>
                          </div>
                        ))}
                      </div>
                    </Card>
                  </div>
                  <div hidden={editorTab !== 'style'}>
                    <Card title={t('web.miniapp_appearance_style')}>
                      <div className="miniapp-appearance-style-grid">
                        <Field
                          label={t('web.miniapp_appearance_mode')}
                          htmlFor="miniapp-appearance-mode"
                        >
                          <select
                            id="miniapp-appearance-mode"
                            value={design.mode}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('mode', event.target.value as MiniAppDesign['mode'])
                            }
                          >
                            {MINIAPP_APPEARANCE_MODES.map((value) => (
                              <option key={value} value={value}>
                                {t(MODE_LABEL[value])}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field
                          label={t('web.miniapp_appearance_accent')}
                          htmlFor="miniapp-appearance-accent"
                        >
                          <select
                            id="miniapp-appearance-accent"
                            value={design.accent}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('accent', event.target.value as MiniAppDesign['accent'])
                            }
                          >
                            {MINIAPP_APPEARANCE_ACCENTS.map((value) => (
                              <option key={value} value={value}>
                                {t(ACCENT_LABEL[value])}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field
                          label={t('web.miniapp_appearance_cards')}
                          htmlFor="miniapp-appearance-cards"
                        >
                          <select
                            id="miniapp-appearance-cards"
                            value={design.cards}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('cards', event.target.value as MiniAppDesign['cards'])
                            }
                          >
                            {MINIAPP_CARD_STYLES.map((value) => (
                              <option key={value} value={value}>
                                {t(
                                  value === 'glass'
                                    ? 'web.miniapp_appearance_cards_glass'
                                    : 'web.miniapp_appearance_cards_compact',
                                )}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field
                          label={t('web.miniapp_appearance_dock')}
                          htmlFor="miniapp-appearance-dock"
                        >
                          <select
                            id="miniapp-appearance-dock"
                            value={design.dock}
                            disabled={!canEdit}
                            onChange={(event) =>
                              setPart('dock', event.target.value as MiniAppDesign['dock'])
                            }
                          >
                            {MINIAPP_DOCK_STYLES.map((value) => (
                              <option key={value} value={value}>
                                {t(
                                  value === 'floating'
                                    ? 'web.miniapp_appearance_dock_floating'
                                    : 'web.miniapp_appearance_dock_bar',
                                )}
                              </option>
                            ))}
                          </select>
                        </Field>
                      </div>
                    </Card>
                  </div>
                  <div hidden={editorTab !== 'images'}>
                    <Card title={t('web.miniapp_appearance_images')}>
                      <div className="miniapp-appearance-image-grid">
                        {MINIAPP_IMAGE_SLOTS.map((slot) => (
                          <ImageControl
                            key={slot}
                            slot={slot}
                            botId={botId}
                            stored={persisted}
                            draft={draftImages[slot]}
                            disabled={!canEdit}
                            onChange={(file) =>
                              setDraftImages((previous) => ({ ...previous, [slot]: file }))
                            }
                          />
                        ))}
                      </div>
                    </Card>
                  </div>
                  <div className="miniapp-appearance-save">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!canEdit || !dirty || invalidImage || invalidAction}
                      onClick={() => save.mutate()}
                    >
                      {save.isPending ? t('web.miniapp_appearance_saving') : t('web.save')}
                    </button>
                    {dirty && <Badge tone="warn">{t('web.miniapp_appearance_unsaved')}</Badge>}
                  </div>
                </div>
                <Card
                  className="miniapp-appearance-preview-card"
                  title={t('web.miniapp_appearance_preview')}
                >
                  <div className="miniapp-appearance-preview-toolbar">
                    <button
                      type="button"
                      className={previewSize === 'mobile' ? 'btn sm primary' : 'btn sm'}
                      aria-pressed={previewSize === 'mobile'}
                      onClick={() => setPreviewSize('mobile')}
                    >
                      <Icon name="devices" size={15} />
                      {t('web.miniapp_appearance_mobile')}
                    </button>
                    <button
                      type="button"
                      className={previewSize === 'desktop' ? 'btn sm primary' : 'btn sm'}
                      aria-pressed={previewSize === 'desktop'}
                      onClick={() => setPreviewSize('desktop')}
                    >
                      <Icon name="monitor" size={15} />
                      {t('web.miniapp_appearance_desktop')}
                    </button>
                  </div>
                  <Preview
                    botId={botId}
                    design={design}
                    stored={persisted}
                    draft={draftImages}
                    size={previewSize}
                  />
                  <p className="muted small">{t('web.miniapp_appearance_preview_hint')}</p>
                </Card>
              </div>
            </>
          )}
        </StateSwitch>
      </StateSwitch>
      {discard.dialog}
    </div>
  );
}

function ImageControl({
  slot,
  botId,
  stored,
  draft,
  disabled,
  onChange,
}: {
  slot: MiniAppImageSlot;
  botId: string;
  stored: MiniAppAppearance;
  draft: File | null | undefined;
  disabled: boolean;
  onChange: (value: File | null) => void;
}) {
  const error =
    draft instanceof File &&
    (draft.size <= 0 ||
      draft.size > MINIAPP_APPEARANCE_IMAGE_MAX_BYTES ||
      !MINIAPP_APPEARANCE_IMAGE_TYPES.includes(
        draft.type as (typeof MINIAPP_APPEARANCE_IMAGE_TYPES)[number],
      ));
  return (
    <div className="miniapp-appearance-image">
      <h3>{t(SLOT_LABEL[slot])}</h3>
      {draft instanceof File ? (
        <DraftImage file={draft} alt={t(SLOT_LABEL[slot])} />
      ) : draft !== null && stored.images[slot] != null ? (
        <img
          alt={t(SLOT_LABEL[slot])}
          src={miniAppAppearanceImageUrl(botId, slot, stored.images[slot]?.sha256)}
        />
      ) : null}
      {draft === null && <p className="muted">{t('web.miniapp_appearance_image_removed')}</p>}
      {draft === undefined && stored.images[slot] != null && (
        <button
          type="button"
          className="btn sm secondary"
          disabled={disabled}
          onClick={() => onChange(null)}
        >
          {t('web.client_apps_image_clear')}
        </button>
      )}
      <Field
        label={t('web.miniapp_appearance_choose_image')}
        htmlFor={`miniapp-appearance-${slot}`}
        {...(error ? { error: t('web.miniapp_appearance_image_invalid') } : {})}
      >
        <FilePicker
          id={`miniapp-appearance-${slot}`}
          kind="image"
          accept="image/png,image/jpeg"
          {...(draft === undefined ? {} : { selected: draft })}
          onClear={() => onChange(null)}
          onFiles={(files) => {
            const file = files[0];
            if (file !== undefined) onChange(file);
          }}
          disabled={disabled}
        />
      </Field>
      <p className="muted small">{t('web.miniapp_appearance_image_limit')}</p>
    </div>
  );
}

function Preview({
  botId,
  design,
  stored,
  draft,
  size,
}: {
  botId: string;
  design: MiniAppDesign;
  stored: MiniAppAppearance;
  draft: ImageDraft;
  size: PreviewSize;
}) {
  const [page, setPage] = useState<'home' | 'vpn' | 'digital'>('home');
  return (
    <>
      <label className="miniapp-appearance-preview-screen">
        {t('web.miniapp_appearance_preview_screen')}
        <select value={page} onChange={(event) => setPage(event.target.value as typeof page)}>
          <option value="home">{t('web.miniapp_appearance_preview_title')}</option>
          <option value="vpn">{t('web.miniapp_appearance_vpn')}</option>
          <option value="digital">{t('web.miniapp_appearance_digital')}</option>
        </select>
      </label>
      <div
        className={`miniapp-design-preview ${size} mode-${design.mode === 'light' ? 'light' : 'dark'} accent-${design.accent} cards-${design.cards} dock-${design.dock}`}
      >
        <header>
          <strong>{t('web.miniapp_appearance_preview_title')}</strong>
          <Icon name="bell" />
        </header>
        {page !== 'home' ? (
          <section className="preview-section preview-storefront">
            {previewImage(botId, page === 'vpn' ? 'vpn-store' : 'digital-store', stored, draft) ??
              previewImage(botId, page, stored, draft)}
            {design[page].title && <b>{design[page].title}</b>}
            {design[page].text && <p>{design[page].text}</p>}
          </section>
        ) : (
          design.home
            .filter((section) => section.enabled)
            .map(({ id }) => (
              <section key={id} className={`preview-section preview-${id}`}>
                <span className="br-preview-symbol">
                  <Icon name={SECTION_ICON[id]} size={16} />
                </span>
                {id === 'banner' ? (
                  <>
                    {previewImage(botId, 'banner', stored, draft)}
                    <div>{design.banner.title || t('web.miniapp_appearance_banner_fallback')}</div>
                    {design.banner.text && <p>{design.banner.text}</p>}
                    {design.banner.action.kind !== 'NONE' && (
                      <span className="preview-action">
                        {t('web.miniapp_appearance_preview_action')}
                      </span>
                    )}
                  </>
                ) : id === 'vpn' || id === 'digital' ? (
                  <>
                    <b>
                      {design[id].title ||
                        t(
                          id === 'vpn'
                            ? 'web.miniapp_appearance_vpn'
                            : 'web.miniapp_appearance_digital',
                        )}
                    </b>
                    {design[id].text && <p>{design[id].text}</p>}
                    {previewImage(botId, id, stored, draft)}
                  </>
                ) : (
                  <b>{t(SECTION_LABEL[id])}</b>
                )}
              </section>
            ))
        )}
        <footer>
          {PREVIEW_TABS.map(({ label, icon }) => (
            <span key={label}>
              <Icon name={icon} size={16} />
              {t(label)}
            </span>
          ))}
        </footer>
      </div>
    </>
  );
}

function previewImage(
  botId: string,
  slot: MiniAppImageSlot,
  stored: MiniAppAppearance,
  draft: ImageDraft,
) {
  const file = draft[slot];
  if (file === null) return null;
  if (file instanceof File) return <DraftImage file={file} alt={t(SLOT_LABEL[slot])} />;
  const src = imageSource(botId, slot, stored, draft);
  return src === null ? null : <img alt={t(SLOT_LABEL[slot])} src={src} />;
}

function DraftImage({ file, alt }: { file: File; alt: string }) {
  const url = useObjectUrl(file);
  return url === null ? null : <img alt={alt} src={url} />;
}
