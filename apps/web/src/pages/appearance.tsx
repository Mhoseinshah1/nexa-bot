import { foldText } from '../ui/search-text';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPEARANCE_ERROR_CODES,
  CUSTOM_EMOJI_ID_PATTERN,
  appearanceMarker,
  isAppearanceSlot,
  type AppearanceBotView,
  type AppearanceSlot,
  type AppearanceSlotView,
  type AppearanceTestErrorCode,
  type AppearanceTestOutcome,
  type AppearanceTestResponse,
} from '@nexa/contracts';
import {
  ApiError,
  fetchAppearance,
  resetAppearanceSlot,
  saveAppearanceSlot,
  testAppearance,
} from '../api/client';
import { formatTimestamp, formatNumber } from '../format';
import { useSubmissionKey, type SubmissionKey } from '../submission-key';
import { t, type WebKey } from '../i18n/web.fa';
import { APPEARANCE_SLOT_LABEL as SLOT_LABEL } from '../appearance-labels';
import { messageFor } from './settings';
import { CategoryColorsSection } from './category-colors';
import { CustomEmojiLibrary } from './custom-emoji-library';
import { AppearanceModeCard } from './button-emoji-appearance';
import { AppearanceWorkbench } from './appearance-workbench';
import { QrTemplateSection } from './qr-template';
import {
  Badge,
  Banner,
  Card,
  Drawer,
  Field,
  Ltr,
  PageHead,
  StateSwitch,
  TabPanel,
  Tabs,
  ToggleRow,
  usePagedRows,
  useToast,
  useUnsavedChanges,
  type Tone,
} from '../ui/kit';
import { SummaryPill } from './editor-layout';
import { ErrorRef } from '../ui/technical-details';

/**
 * «🎨 ظاهر ربات» (Premium UI, `docs/premium-ui-audit.md`).
 *
 * Every semantic icon the bot draws, as one row: its Persian name, the catalogue's fallback
 * emoji, the tenant's Telegram custom emoji id, a switch, a preview and a reset. The page
 * cannot render a custom emoji — only Telegram can — so the preview says WHICH of the two
 * the customer will see and shows the fallback beside it, and the real check is the test
 * message: a real send through one bot to the operator's own chat, whose actual answer is
 * recorded per bot and shown here. A bot that has not answered `SENT` draws the fallback.
 *
 * **Buttons are drawn from permissions, and that is a courtesy.** The server charges
 * `settings.view` for the read and `settings.edit` for every save, reset and test.
 */

const OUTCOME_LABEL: Readonly<Record<AppearanceTestOutcome, WebKey>> = {
  SENT: 'web.appearance_test_outcome_sent',
  REJECTED: 'web.appearance_test_outcome_rejected',
  UNREACHABLE: 'web.appearance_test_outcome_unreachable',
  RATE_LIMITED: 'web.appearance_test_outcome_rate_limited',
};
const OUTCOME_TONE: Readonly<Record<AppearanceTestOutcome, Tone>> = {
  SENT: 'ok',
  REJECTED: 'danger',
  UNREACHABLE: 'warn',
  RATE_LIMITED: 'warn',
};
const TOAST_LABEL: Readonly<Record<AppearanceTestOutcome, WebKey>> = {
  SENT: 'web.appearance_test_toast_sent',
  REJECTED: 'web.appearance_test_toast_rejected',
  UNREACHABLE: 'web.appearance_test_toast_unreachable',
  RATE_LIMITED: 'web.appearance_test_toast_rate_limited',
};

const KEYBOARD_PROBE_LABEL: Readonly<
  Record<Exclude<AppearanceTestResponse['keyboardProbe'], 'VERIFIED' | undefined>, WebKey>
> = {
  UNCONFIRMED: 'web.appearance_keyboard_unconfirmed',
  REJECTED: 'web.appearance_keyboard_rejected',
  UNAVAILABLE: 'web.appearance_keyboard_unavailable',
};
const ERROR_LABEL: Readonly<Record<AppearanceTestErrorCode, WebKey>> = {
  'appearance.custom_emoji_refused': 'web.appearance_test_error_custom_emoji_refused',
  'appearance.chat_unavailable': 'web.appearance_test_error_chat_unavailable',
  'appearance.telegram_rejected': 'web.appearance_test_error_telegram_rejected',
  'appearance.telegram_unreachable': 'web.appearance_test_error_telegram_unreachable',
  'appearance.rate_limited': 'web.appearance_test_error_rate_limited',
};

/** The page's own refusals in the operator's words; everything else is the shared sentence. */
function appearanceMessageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === APPEARANCE_ERROR_CODES.ADMIN_NOT_BOUND) {
      return t('web.appearance_test_not_bound');
    }
    if (error.code === APPEARANCE_ERROR_CODES.NOTHING_TO_TEST) {
      return t('web.appearance_test_nothing');
    }
    if (error.code === APPEARANCE_ERROR_CODES.BOT_NOT_ACTIVE) {
      return t('web.appearance_test_no_bot');
    }
  }
  return messageFor(error);
}

/** What the operator typed for one slot and has not saved yet. */
interface SlotDraft {
  readonly customEmojiId: string;
  readonly enabled: boolean;
}

/**
 * A draft belongs to the stored row it was typed against: keyed by slot AND version, so a
 * row the server has moved on (a save, a reset, a colleague) starts again from what it holds.
 */
const draftKey = (slot: AppearanceSlotView) => `${slot.slot}:${String(slot.version ?? 0)}`;

const draftOf = (slot: AppearanceSlotView, drafts: Readonly<Record<string, SlotDraft>>) =>
  drafts[draftKey(slot)] ?? { customEmojiId: slot.customEmojiId ?? '', enabled: slot.enabled };

function draftState(slot: AppearanceSlotView, draft: SlotDraft) {
  const trimmed = draft.customEmojiId.trim();
  const valid = trimmed === '' || CUSTOM_EMOJI_ID_PATTERN.test(trimmed);
  const dirty =
    (trimmed === '' ? null : trimmed) !== slot.customEmojiId || draft.enabled !== slot.enabled;
  return { trimmed, valid, dirty, previewCustom: draft.enabled && trimmed !== '' && valid };
}

type AppearanceTab = 'slots' | 'colors' | 'qr' | 'bulk' | 'backup';

export function AppearancePage({
  denied,
  mayEdit,
  mayViewCategories = false,
  mayViewTemplates = false,
  mayEditTemplates = false,
  mayViewBroadcasts = false,
  initialSlot = null,
  initialTarget = null,
}: {
  denied: boolean;
  mayEdit: boolean;
  /** `catalog.view`: the category list the colour section draws. */
  mayViewCategories?: boolean;
  mayViewTemplates?: boolean;
  mayEditTemplates?: boolean;
  mayViewBroadcasts?: boolean;
  initialSlot?: string | null;
  initialTarget?: string | null;
}) {
  const appearance = useQuery({
    queryKey: ['appearance'],
    queryFn: fetchAppearance,
    enabled: !denied,
  });
  const view = appearance.data;
  const [tab, setTab] = useState<AppearanceTab>(initialTarget ? 'bulk' : 'slots');
  const [missingIds, setMissingIds] = useState<readonly string[]>([]);
  const [workbenches, setWorkbenches] = useState<ReadonlySet<AppearanceTab>>(
    () => new Set(initialTarget ? ['bulk'] : []),
  );
  const [drafts, setDrafts] = useState<Readonly<Record<string, SlotDraft>>>({});
  /*
   * The slot sheet's key lives here, with the drafts, because the sheet unmounts on close: a
   * key kept after an unanswered save or reset (a 5xx that may have committed) must survive a
   * close and reopen, or the retry is a new command answered with a version conflict. The
   * slot is part of every key's payload, so one key never stands for two slots.
   */
  const slotSubmission = useSubmissionKey();
  const [open, setOpen] = useState<AppearanceSlot | null>(
    initialSlot !== null && isAppearanceSlot(initialSlot) ? initialSlot : null,
  );

  const slots = view?.slots ?? [];
  const [slotQuery, filterSlots] = useState('');
  const [slotFilter, setSlotFilter] = useState('all');
  const slotList = slots
    .filter((x) => {
      if (slotFilter === 'disabled') return !x.enabled && x.customEmojiId !== null;
      const active = x.enabled && x.customEmojiId !== null;
      return slotFilter === 'all' || (slotFilter === 'custom' ? active : !active);
    })
    .filter((x) =>
      foldText([t(SLOT_LABEL[x.slot]), x.slot, x.customEmojiId, x.fallback].join(' ')).includes(
        foldText(slotQuery),
      ),
    );
  const { rows: pageSlots, pager: slotPager } = usePagedRows(
    slotList,
    slotFilter + ':' + slotQuery,
  );
  const unsaved = slots.filter((slot) => draftState(slot, draftOf(slot, drafts)).dirty);
  // A slot edited and not saved: leaving the page asks first, whether its sheet is open or not.
  useUnsavedChanges(mayEdit && unsaved.length > 0);
  const opened = open === null ? undefined : slots.find((slot) => slot.slot === open);
  const stored = slots.filter((slot) => slot.customEmojiId !== null).length;
  const custom = slots.filter((slot) => slot.enabled && slot.customEmojiId !== null).length;

  const extras = (
    <>
      <AppearanceModeCard mayEdit={mayEdit} />
      <CustomEmojiLibrary
        mayEdit={mayEdit}
        mayViewTemplates={mayViewTemplates}
        mayViewBroadcasts={mayViewBroadcasts}
        mayViewCategories={mayViewCategories}
      />
    </>
  );
  const testWidget = view && (
    <TestCard
      bots={view.bots}
      operatorTelegramBound={view.operatorTelegramBound}
      configured={
        (view.operatorTelegramBound && view.hasLibraryEmoji === true) ||
        view.slots.some((slot) => slot.enabled && slot.customEmojiId !== null)
      }
      hasKeyboardEmojiIds={view.hasKeyboardEmojiIds === true}
      mayEdit={mayEdit}
      onIdCheck={(result) => {
        if (result?.status !== 'CHECKED') return;
        const missingSlots = new Set(result.missingSlots);
        setMissingIds([
          ...(result.missingButtonIds ?? []),
          ...view.slots.flatMap((slot) =>
            slot.customEmojiId !== null && missingSlots.has(slot.slot) ? [slot.customEmojiId] : [],
          ),
        ]);
      }}
    />
  );
  if (denied) {
    return (
      <>
        <PageHead title={t('web.appearance_title')} />
        <StateSwitch query={appearance} denied isEmpty={false}>
          {null}
        </StateSwitch>
      </>
    );
  }

  return (
    <>
      <PageHead title={t('web.appearance_title')} />

      <Tabs
        value={tab}
        onChange={(next) => {
          setTab(next);
          if (next === 'bulk' || next === 'backup')
            setWorkbenches((before) => new Set([...before, next]));
        }}
        panelId="appearance-panel"
        items={[
          {
            id: 'slots',
            label: t('web.appearance_slots_title'),
            ...(view === undefined ? {} : { count: view.slots.length }),
          },
          { id: 'colors', label: t('web.cc_title') },
          { id: 'qr', label: t('web.qrt_title') },
          { id: 'bulk', label: t('web.appearance_workbench_bulk') },
          { id: 'backup', label: t('web.appearance_workbench_backup') },
        ]}
      />
      {/*
       * Every tab stays MOUNTED and only the chosen one is shown: each section holds its
       * operator's unsaved edits in its own state, and a tab switch must not drop them.
       */}
      <TabPanel id="appearance-panel" labelledBy={`appearance-panel-tab-${tab}`}>
        <div hidden={tab !== 'slots'}>
          <StateSwitch query={appearance} denied={false} isEmpty={false}>
            {view !== undefined && (
              <div className="ba-appearance">
                <Card
                  title={t('web.appearance_slots_title')}
                  actions={
                    <span className="bx-sum">
                      <SummaryPill
                        value={custom}
                        label={t('web.appearance_preview_custom')}
                        tone="ok"
                      />
                      <SummaryPill value={stored} label={t('web.bx_appearance_stored')} />
                      {unsaved.length > 0 && (
                        <SummaryPill
                          value={unsaved.length}
                          label={t('web.ob_unsaved_row')}
                          tone="warn"
                        />
                      )}
                    </span>
                  }
                >
                  <div className="ba-slot-find">
                    <input
                      type="search"
                      dir="rtl"
                      className="input sm"
                      placeholder={t('web.appearance_slot_search_hint')}
                      aria-label={t('web.appearance_slot_search')}
                      value={slotQuery}
                      onChange={(e) => filterSlots(e.target.value)}
                    />
                    <select
                      className="input sm"
                      value={slotFilter}
                      aria-label={t('web.appearance_col_preview')}
                      onChange={(event) => setSlotFilter(event.target.value)}
                    >
                      <option value="all">
                        {t('web.bx_display_all')} ({formatNumber(slots.length)})
                      </option>
                      <option value="custom">
                        {t('web.appearance_preview_custom')} ({formatNumber(custom)})
                      </option>
                      <option value="default">
                        {t('web.appearance_preview_fallback')} (
                        {formatNumber(slots.length - custom)})
                      </option>
                      <option value="disabled">
                        {t('web.appearance_slot_disabled')} ({formatNumber(stored - custom)})
                      </option>
                    </select>
                  </div>
                  {!slotList.length && (
                    <p className="muted small">{t('web.appearance_slot_none')}</p>
                  )}
                  <div className="tbl-wrap stack labelled" hidden={!slotList.length}>
                    <table className="tbl bx-rows">
                      <caption className="visually-hidden">
                        {t('web.appearance_slots_title')}
                      </caption>
                      <thead>
                        <tr>
                          <th>{t('web.appearance_col_fallback')}</th>
                          <th>{t('web.appearance_col_slot')}</th>
                          <th>{t('web.appearance_col_custom')}</th>
                          <th>{t('web.appearance_col_preview')}</th>
                          <th className="bx-chev-col">
                            <span className="visually-hidden">{t('web.appearance_col_open')}</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageSlots.map((slot) => (
                          <SlotRow
                            key={slot.slot}
                            slot={slot}
                            draft={draftOf(slot, drafts)}
                            onOpen={() => setOpen(slot.slot)}
                          />
                        ))}
                      </tbody>
                    </table>
                    {slotPager}
                  </div>
                </Card>
                <aside className="ba-side">
                  {testWidget}
                  {extras}
                </aside>
              </div>
            )}
          </StateSwitch>
          {/* Not while it is loading: moving them beside the slots would drop a draft. */}
          {!view && (denied || !appearance.isPending) && extras}
        </div>
        {/* UX Batch 01, item 2: its own reads, so an appearance failure does not hide it. */}
        <div hidden={tab !== 'colors'}>
          <CategoryColorsSection
            denied={denied}
            mayEdit={mayEdit}
            mayViewCategories={mayViewCategories}
          />
        </div>
        {/* Phase 2 item 4: the subscription QR on the tenant's own background. */}
        <div hidden={tab !== 'qr'}>
          <QrTemplateSection mayEdit={mayEdit} />
        </div>
        {(['bulk', 'backup'] as const).map(
          (mode) =>
            workbenches.has(mode) && (
              <div key={mode} hidden={tab !== mode}>
                <AppearanceWorkbench
                  mode={mode}
                  {...(initialTarget === null ? {} : { initialTarget })}
                  mayEdit={mayEdit}
                  mayViewCategories={mayViewCategories}
                  mayViewTemplates={mayViewTemplates}
                  mayEditTemplates={mayEditTemplates}
                  missingIds={missingIds}
                />
              </div>
            ),
        )}
      </TabPanel>

      {opened !== undefined && (
        <SlotSheet
          key={draftKey(opened)}
          slot={opened}
          draft={draftOf(opened, drafts)}
          mayEdit={mayEdit}
          hasLibraryEmoji={view?.hasLibraryEmoji === true}
          submission={slotSubmission}
          onDraft={(next) => setDrafts((all) => ({ ...all, [draftKey(opened)]: next }))}
          onSettled={() => {
            setDrafts((all) => {
              const { [draftKey(opened)]: _gone, ...rest } = all;
              return rest;
            });
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** One slot as a compact row: what the customer sees now, and a way into its sheet. */
function SlotRow({
  slot,
  draft,
  onOpen,
}: {
  slot: AppearanceSlotView;
  draft: SlotDraft;
  onOpen: () => void;
}) {
  const label = t(SLOT_LABEL[slot.slot]);
  const { dirty } = draftState(slot, draft);
  const showsCustom = slot.enabled && slot.customEmojiId !== null;
  return (
    /*
     * The whole row opens the slot's sheet, as the demo's rows do; the label is the real
     * button (keyboard and screen readers), the row's click and chevron are the pointer's.
     */
    <tr data-slot={slot.slot} className="bx-tr" onClick={onOpen}>
      <td data-label={t('web.appearance_col_fallback')}>
        <span className="appearance-glyph sm" aria-label={t('web.appearance_col_fallback')}>
          {slot.fallback}
        </span>
      </td>
      <td data-label={t('web.appearance_col_slot')}>
        <button
          type="button"
          className="bx-rowlink"
          aria-haspopup="dialog"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          <span className="strong">{label}</span>
        </button>
        <p className="muted small">
          <Ltr>{appearanceMarker(slot.slot)}</Ltr>
        </p>
      </td>
      <td data-label={t('web.appearance_col_custom')}>
        {slot.customEmojiId === null ? '—' : <Ltr>{slot.customEmojiId}</Ltr>}
      </td>
      <td data-label={t('web.appearance_col_preview')}>
        <span className="bx-badges">
          <Badge tone={showsCustom ? 'ok' : 'neutral'} dot>
            {showsCustom
              ? t('web.appearance_preview_custom')
              : t('web.appearance_preview_fallback')}
          </Badge>
          {slot.customEmojiId !== null && !slot.enabled && (
            <Badge tone="warn">{t('web.disabled')}</Badge>
          )}
          {dirty && (
            <Badge tone="warn" dot>
              {t('web.ob_unsaved_row')}
            </Badge>
          )}
        </span>
      </td>
      <td className="end" data-label="">
        <span className="bx-chev" aria-hidden="true">
          ‹
        </span>
      </td>
    </tr>
  );
}

/**
 * One slot's editor, in a side sheet: the custom emoji id, its switch, what the customer will
 * see, and save / reset. The draft lives in the page, so closing the sheet keeps it.
 */
function SlotSheet({
  slot,
  draft,
  mayEdit,
  hasLibraryEmoji,
  submission,
  onDraft,
  onSettled,
  onClose,
}: {
  slot: AppearanceSlotView;
  draft: SlotDraft;
  mayEdit: boolean;
  hasLibraryEmoji: boolean;
  /** Held by the page (see `slotSubmission`). */
  submission: SubmissionKey;
  onDraft: (next: SlotDraft) => void;
  /** A save or reset went through: the draft is spent and the sheet closes. */
  onSettled: () => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const notify = useToast();
  const label = t(SLOT_LABEL[slot.slot]);
  const { trimmed, valid, dirty, previewCustom } = draftState(slot, draft);

  const settle = async () => {
    submission.settle();
    onSettled();
    await client.invalidateQueries({ queryKey: ['appearance'] });
  };
  const save = useMutation({
    mutationFn: (command: { customEmojiId: string | null; enabled: boolean }) =>
      saveAppearanceSlot({
        slot: slot.slot,
        ...command,
        expectedVersion: slot.version,
        idempotencyKey: submission.current({ slot: slot.slot, ...command, v: slot.version }),
      }),
    onSuccess: async (result) => {
      notify({
        tone: 'ok',
        message: result.changed ? t('web.appearance_saved') : t('web.appearance_unchanged'),
      });
      await settle();
    },
    onError: (error: unknown) => submission.settleOn(error),
  });
  const reset = useMutation({
    mutationFn: () =>
      resetAppearanceSlot({
        slot: slot.slot,
        // The version this row was read at: a stale reset is a conflict, never a deletion.
        expectedVersion: slot.version,
        idempotencyKey: submission.current({ slot: slot.slot, reset: true, v: slot.version }),
      }),
    onSuccess: async () => {
      notify({ tone: 'ok', message: t('web.appearance_reset_done') });
      await settle();
    },
    onError: (error: unknown) => submission.settleOn(error),
  });
  const busy = save.isPending || reset.isPending;
  const failure = save.error ?? reset.error;

  return (
    <Drawer
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={label}
      foot={
        mayEdit ? (
          <>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !valid || !dirty}
              onClick={() =>
                save.mutate({
                  customEmojiId: trimmed === '' ? null : trimmed,
                  enabled: draft.enabled,
                })
              }
            >
              {save.isPending ? t('web.saving') : t('web.save')}
            </button>
            {slot.version !== null && (
              <button type="button" className="btn" disabled={busy} onClick={() => reset.mutate()}>
                {t('web.appearance_reset')}
              </button>
            )}
          </>
        ) : undefined
      }
    >
      <div className="stack">
        <div className="bx-prev" data-testid="appearance-preview">
          <span className="bx-glyph" aria-hidden="true">
            {slot.fallback}
          </span>
          <div>
            <Badge tone={previewCustom ? 'ok' : 'neutral'}>
              {previewCustom
                ? t('web.appearance_preview_custom')
                : t('web.appearance_preview_fallback')}
            </Badge>
            {previewCustom && (
              <p className="muted small">
                <Ltr>{trimmed}</Ltr>
              </p>
            )}
          </div>
        </div>
        <dl className="kv">
          <dt>{t('web.appearance_col_fallback')}</dt>
          <dd>
            <span className="appearance-glyph">{slot.fallback}</span>
          </dd>
          <dt>{t('web.appearance_marker')}</dt>
          <dd>
            <Ltr>{appearanceMarker(slot.slot)}</Ltr>
          </dd>
        </dl>
        <Field
          label={t('web.appearance_col_custom')}
          htmlFor={`appearance-${slot.slot}`}
          hint={t('web.appearance_custom_id_hint')}
        >
          <input
            id={`appearance-${slot.slot}`}
            className="input ltr mono appearance-id"
            dir="ltr"
            inputMode="numeric"
            list={hasLibraryEmoji ? 'appearance-custom-emoji-library' : undefined}
            value={draft.customEmojiId}
            disabled={!mayEdit || busy}
            onChange={(event) => onDraft({ ...draft, customEmojiId: event.target.value })}
            {...(valid ? {} : { 'aria-invalid': true })}
          />
        </Field>
        {!valid && (
          <span className="danger small appearance-error" role="alert">
            {t('web.appearance_custom_id_invalid')}
          </span>
        )}
        <ToggleRow
          title={t('web.appearance_col_enabled')}
          checked={draft.enabled}
          disabled={!mayEdit || busy}
          onChange={(enabled) => onDraft({ ...draft, enabled })}
        />
        {failure !== null && failure !== undefined && (
          <Banner tone="danger">
            {appearanceMessageFor(failure)}
            <ErrorRef error={failure} />
          </Banner>
        )}
      </div>
    </Drawer>
  );
}

function TestCard({
  bots,
  operatorTelegramBound,
  configured,
  hasKeyboardEmojiIds,
  mayEdit,
  onIdCheck,
}: {
  bots: readonly AppearanceBotView[];
  operatorTelegramBound: boolean;
  /** Whether the text probe has a configured slot or a usable library entry. */
  configured: boolean;
  hasKeyboardEmojiIds: boolean;
  mayEdit: boolean;
  onIdCheck: (result: AppearanceTestResponse['emojiIdCheck']) => void;
}) {
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const active = bots.filter((bot) => bot.status === 'ACTIVE');
  const [botId, setBotId] = useState('');
  const chosenBot = botId !== '' ? botId : (active[0]?.id ?? '');
  const keyboardIdsOnly = !configured && hasKeyboardEmojiIds;

  const test = useMutation({
    mutationFn: ({
      botInstanceId,
      keyboardProbe,
    }: {
      botInstanceId: string;
      keyboardProbe?: true;
    }) =>
      testAppearance({
        botInstanceId,
        ...(keyboardProbe === true ? { keyboardProbe } : { verifyEmojiIds: true }),
        idempotencyKey: submission.current({
          command: 'appearance.test',
          botInstanceId,
          keyboardProbe,
        }),
      }),
    onSuccess: async (result) => {
      submission.settle();
      onIdCheck(result.emojiIdCheck);
      if (result.emojiIdCheck?.keyboardIdsOnly === true) return;
      if (result.keyboardProbe !== undefined) {
        if (result.keyboardProbe === 'VERIFIED') {
          notify({ tone: 'ok', message: t('web.appearance_keyboard_verified') });
          await client.invalidateQueries({ queryKey: ['appearance'] });
        }
        return;
      }
      // The toast says what Telegram ANSWERED, not that a request was made: a refused,
      // unreachable or rate-limited test is not "sent" (Codex, PR #121, finding 9).
      const outcome = result.bot.customEmojiTest?.outcome ?? 'UNREACHABLE';
      notify({
        tone: OUTCOME_TONE[outcome],
        message: `${t(TOAST_LABEL[outcome])} ${t('web.appearance_decorated_slots')} ${formatNumber(result.decoratedSlots)}`,
      });
      await client.invalidateQueries({ queryKey: ['appearance'] });
    },
    onError: (error: unknown) => submission.settleOn(error),
  });
  const missingSlots = test.data?.emojiIdCheck?.missingSlots ?? [];
  const missingButtonIds = test.data?.emojiIdCheck?.missingButtonIds ?? [];

  return (
    <Card className="ba-test" title={t('web.appearance_test_title')}>
      <p className="muted small">
        {t(keyboardIdsOnly ? 'web.appearance_emoji_keyboard_hint' : 'web.appearance_test_hint')}
      </p>
      <ul className="appearance-bots small" data-testid="appearance-bots">
        {bots.map((bot) => (
          <li key={bot.id}>
            <Ltr>@{bot.username}</Ltr>{' '}
            {bot.status !== 'ACTIVE' && <Badge tone="warn">{t('web.bot_status_stopped')}</Badge>}{' '}
            {bot.customEmojiTest === null ? (
              <span className="muted">{t('web.appearance_test_never')}</span>
            ) : (
              <>
                <Badge tone={OUTCOME_TONE[bot.customEmojiTest.outcome]}>
                  {bot.customEmojiTest.outcome === 'SENT'
                    ? t('web.word_succeeded')
                    : t(OUTCOME_LABEL[bot.customEmojiTest.outcome])}
                </Badge>{' '}
                <span className="muted">
                  {t('web.appearance_test_last')} {formatTimestamp(bot.customEmojiTest.testedAt)}
                </span>
                {bot.customEmojiTest.errorCode !== null && (
                  <p className="danger small">{t(ERROR_LABEL[bot.customEmojiTest.errorCode])}</p>
                )}
              </>
            )}
            {bot.keyboardEmojiEligible !== undefined && (
              <Badge tone={bot.keyboardEmojiEligible ? 'ok' : 'warn'}>
                {t(
                  bot.keyboardEmojiEligible
                    ? 'web.appearance_keyboard_verified'
                    : 'web.appearance_keyboard_disabled',
                )}
              </Badge>
            )}
          </li>
        ))}
      </ul>
      {test.data?.keyboardProbe !== undefined && test.data.keyboardProbe !== 'VERIFIED' && (
        <Banner tone="warn">{t(KEYBOARD_PROBE_LABEL[test.data.keyboardProbe])}</Banner>
      )}
      {test.data?.emojiIdCheck?.status === 'UNAVAILABLE' && (
        <Banner tone="warn">{t('web.appearance_emoji_lookup_unavailable')}</Banner>
      )}
      {test.data?.emojiIdCheck?.keyboardIdsOnly === true &&
        test.data.emojiIdCheck.status === 'CHECKED' && (
          <Banner tone="info">{t('web.appearance_emoji_keyboard_checked')}</Banner>
        )}
      {missingSlots.length > 0 && (
        <Banner tone="warn">
          {t('web.appearance_emoji_missing_slots')}{' '}
          {new Intl.ListFormat('fa-IR').format(missingSlots.map((slot) => t(SLOT_LABEL[slot])))}
        </Banner>
      )}
      {missingButtonIds.length > 0 && (
        <Banner tone="warn">
          {t('web.appearance_emoji_missing_buttons')}{' '}
          {missingButtonIds.map((id) => (
            <span key={id}>
              <Ltr>{id}</Ltr>{' '}
            </span>
          ))}
        </Banner>
      )}
      {mayEdit && (
        <>
          {!operatorTelegramBound && (
            <Banner tone="warn">{t('web.appearance_test_not_bound')}</Banner>
          )}
          {!configured && !keyboardIdsOnly && (
            <Banner tone="info">{t('web.appearance_test_nothing')}</Banner>
          )}
          {active.length === 0 ? (
            <Banner tone="warn">{t('web.appearance_test_no_bot')}</Banner>
          ) : (
            <>
              {active.length > 1 && (
                <Field label={t('web.appearance_test_bot')} htmlFor="appearance-test-bot">
                  <select
                    id="appearance-test-bot"
                    value={chosenBot}
                    onChange={(event) => setBotId(event.target.value)}
                  >
                    {active.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        @{bot.username}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <div className="toolbar">
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={
                    test.isPending ||
                    chosenBot === '' ||
                    (!keyboardIdsOnly && (!operatorTelegramBound || !configured))
                  }
                  onClick={() => test.mutate({ botInstanceId: chosenBot })}
                >
                  {test.isPending
                    ? t('web.appearance_test_sending')
                    : t(
                        keyboardIdsOnly
                          ? 'web.appearance_emoji_keyboard_check'
                          : 'web.appearance_test_send',
                      )}
                </button>
                {(configured || hasKeyboardEmojiIds) && (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={test.isPending || chosenBot === '' || !operatorTelegramBound}
                    onClick={() => test.mutate({ botInstanceId: chosenBot, keyboardProbe: true })}
                  >
                    {t('web.appearance_keyboard_probe')}
                  </button>
                )}
              </div>
            </>
          )}
          {test.isError && (
            <Banner tone="danger">
              {appearanceMessageFor(test.error)}
              <ErrorRef error={test.error} />
            </Banner>
          )}
        </>
      )}
    </Card>
  );
}
