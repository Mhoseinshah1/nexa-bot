import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPEARANCE_BACKUP_JSON_MAX_BYTES,
  CONTROL_ERROR_CODES,
  isAppearanceSlot,
  type DirectButtonIcon,
  type SessionResponse,
} from '@nexa/contracts';
import {
  ApiError,
  fetchAppearance,
  fetchBotMenuBuilder,
  fetchProductCategories,
  fetchSession,
  fetchSettings,
  fetchTemplates,
} from '../api/client';
import { APPEARANCE_SLOT_LABEL } from '../appearance-labels';
import { t } from '../i18n/web.fa';
import { settingPresentation } from '../settings-presentation';
import { FilePicker } from '../ui/file-picker';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Disclosure,
  ErrorRef,
  Ltr,
  useUnsavedChanges,
} from '../ui/kit';
import { bulkAppearanceTargets, reviewBulkAppearance } from './appearance-bulk';
import {
  exportAppearance,
  parseAppearanceBackup,
  previewAppearanceRestore,
  writeAppearance,
  type AppearanceChange,
  type AppearanceTransferSource,
} from './appearance-transfer-model';
import { ButtonEmojiFields } from './button-emoji-fields';
import { downloadAppearanceJson } from './custom-emoji-library';
import { messageFor } from './settings';

const GROUPS = {
  main: 'web.appearance_workbench_main',
  inline: 'web.ib_title',
  category: 'web.ci_title',
  payment: 'web.payment_appearance_title',
  message: 'web.appearance_workbench_messages',
} as const;
const ISSUES = {
  missing: 'web.appearance_workbench_missing',
  conflict: 'web.appearance_workbench_conflict',
  invalid: 'web.appearance_emoji_invalid',
  unchanged: 'web.appearance_workbench_unchanged',
} as const;

function changeTitle(value: string): string {
  if (value === 'main-menu') return t(GROUPS.main);
  const slot = value.startsWith('slot:') ? value.slice(5) : '';
  if (isAppearanceSlot(slot)) return t(APPEARANCE_SLOT_LABEL[slot]);
  const setting = settingPresentation(value);
  return setting === null ? value : t(setting.title);
}

type PreviewTarget = ReturnType<typeof reviewBulkAppearance>['perTarget'][number];
interface Review {
  readonly changes: readonly AppearanceChange[];
  readonly targets: readonly PreviewTarget[];
}
interface ReviewScope {
  readonly lifetime: number;
  readonly session: string;
  readonly reviewSession: string | undefined;
}

function reviewedWriteIsCurrent(change: AppearanceChange, source: AppearanceTransferSource) {
  const write = change.write;
  if (write === undefined) return false;
  switch (write.kind) {
    case 'setting':
      return source.settings.some(
        (row) =>
          row.key === write.key && row.version === write.expectedVersion && !row.storedValueInvalid,
      );
    case 'main': {
      const draft = source.menu?.draft;
      return (
        draft !== undefined &&
        draft.version === write.command.expectedDraftVersion &&
        draft.legacyBaselineVersion === write.command.legacyBaselineVersion &&
        !draft.storedValueInvalid &&
        !draft.legacyChangedSinceDraft &&
        (draft.version === null || !draft.differsFromPublished)
      );
    }
    case 'message':
      return source.templates.some(
        (template) =>
          template.key === write.command.key &&
          template.version === write.command.expectedVersion &&
          template.revision === write.command.expectedRevision &&
          !template.overrideSuppressed,
      );
    case 'slot':
      return source.slots.some(
        (slot) =>
          slot.slot === write.command.slot && slot.version === write.command.expectedVersion,
      );
  }
}

interface WorkbenchProps {
  readonly mode: 'bulk' | 'backup';
  readonly mayEdit: boolean;
  readonly mayViewCategories: boolean;
  readonly mayViewTemplates: boolean;
  readonly mayEditTemplates: boolean;
  readonly missingIds?: readonly string[];
}

function appearanceSessionKey(session: SessionResponse | null | undefined): string {
  return JSON.stringify([
    session?.admin.id,
    session?.expiresAt,
    session?.impersonation?.ownerUsername,
    session?.appearanceReviewSession,
  ]);
}

export function AppearanceWorkbench(props: WorkbenchProps) {
  const session = useQuery({ queryKey: ['session'], queryFn: fetchSession, enabled: false });
  const key = [
    appearanceSessionKey(session.data),
    props.mode,
    props.mayEdit,
    props.mayViewCategories,
    props.mayViewTemplates,
    props.mayEditTemplates,
  ].join('|');
  return <ScopedAppearanceWorkbench key={key} {...props} />;
}

function ScopedAppearanceWorkbench({
  mode,
  mayEdit,
  mayViewCategories,
  mayViewTemplates,
  mayEditTemplates,
  missingIds = [],
}: WorkbenchProps) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const slots = useQuery({ queryKey: ['appearance'], queryFn: fetchAppearance });
  const menu = useQuery({ queryKey: ['bot-menu-builder'], queryFn: fetchBotMenuBuilder });
  const categories = useQuery({
    queryKey: ['product-categories'],
    queryFn: fetchProductCategories,
    enabled: mayViewCategories,
  });
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: fetchTemplates,
    enabled: mayViewTemplates,
  });
  const client = useQueryClient();
  const reviewLifetime = useRef(0);
  useLayoutEffect(
    () => () => {
      reviewLifetime.current += 1;
    },
    [],
  );
  const sessionScope = () =>
    appearanceSessionKey(client.getQueryData<SessionResponse | null>(['session']));
  const currentScope = (): ReviewScope => ({
    lifetime: reviewLifetime.current,
    session: sessionScope(),
    reviewSession: client.getQueryData<SessionResponse | null>(['session'])
      ?.appearanceReviewSession,
  });
  const scopeIsCurrent = (scope: ReviewScope) =>
    scope.lifetime === reviewLifetime.current && scope.session === sessionScope();
  const [json, setJson] = useState('');
  const [review, setReview] = useState<(Review & { scope: ReviewScope }) | null>(null);
  const [sections, setSections] = useState<readonly string[]>([]);
  const [writeKeys, setWriteKeys] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [confirmed, setConfirmed] = useState(false);
  const [icon, setIcon] = useState<DirectButtonIcon>();
  const [group, setGroup] = useState<keyof typeof GROUPS>('main');
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [targets, setTargets] = useState<readonly string[]>([]);
  const [larger, setLarger] = useState(false);
  const [error, setError] = useState(false);
  const [results, setResults] = useState<
    Readonly<Record<string, { ok: true } | { ok: false; error: unknown }>>
  >({});
  const ready =
    settings.isSuccess &&
    slots.isSuccess &&
    menu.isSuccess &&
    (!mayViewCategories || categories.isSuccess) &&
    (!mayViewTemplates || templates.isSuccess);
  const queryError =
    settings.error ?? slots.error ?? menu.error ?? categories.error ?? templates.error;
  const source: AppearanceTransferSource = {
    settings: settings.data?.settings ?? [],
    slots: slots.data?.slots ?? [],
    menu: menu.data,
    categoryIds: new Set(mayViewCategories ? categories.data?.categories.map(({ id }) => id) : []),
    templates: mayViewTemplates ? (templates.data?.templates ?? []) : [],
  };
  const canWrite = (change: AppearanceChange) =>
    change.write?.kind === 'message'
      ? mayViewTemplates && mayEditTemplates
      : mayEdit && change.write !== undefined;
  const setPreview = (value: Review, scope = currentScope()) => {
    if (!scopeIsCurrent(scope)) return;
    setConfirmed(false);
    setReview({ ...value, scope });
    setSections(value.changes.filter(canWrite).map(({ id }) => id));
    setWriteKeys(
      new Map(value.changes.filter(canWrite).map(({ id }) => [id, crypto.randomUUID()])),
    );
    setResults({});
  };
  const commit = useMutation({
    mutationFn: async (input: {
      changes: readonly AppearanceChange[];
      keys: ReadonlyMap<string, string>;
      scope: ReviewScope;
    }) => {
      const { reviewSession } = input.scope;
      if (reviewSession === undefined) return;
      for (const change of input.changes) {
        // Each request uses the current session cookie. Let the submitted write settle,
        // but never send another section after the workbench or its session changes.
        if (!scopeIsCurrent(input.scope)) return;
        if (change.write === undefined) continue;
        const key = input.keys.get(change.id);
        if (key === undefined) continue;
        try {
          await writeAppearance(change.write, key, reviewSession);
          if (!scopeIsCurrent(input.scope)) return;
          setResults((before) => ({ ...before, [change.id]: { ok: true } }));
          setSections((before) => before.filter((id) => id !== change.id));
        } catch (cause) {
          if (!scopeIsCurrent(input.scope)) return;
          setResults((before) => ({ ...before, [change.id]: { ok: false, error: cause } }));
          if (
            cause instanceof ApiError &&
            cause.code === CONTROL_ERROR_CODES.APPEARANCE_REVIEW_SESSION_CHANGED
          ) {
            await client.invalidateQueries({ queryKey: ['session'] });
            return 'session-changed' as const;
          }
          if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) break;
        }
      }
      return undefined;
    },
    onSettled: async (result, _error, input) => {
      if (input.scope.session !== sessionScope()) return;
      if (input.scope.lifetime === reviewLifetime.current) setConfirmed(false);
      if (result === 'session-changed') return;
      await Promise.all(
        ['settings', 'appearance', 'bot-menu-builder', 'templates'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  const read = useMutation({
    mutationFn: async ({ text, scope }: { text: string; scope: ReviewScope }) => {
      const pack = parseAppearanceBackup(text);
      setPreview({ changes: await previewAppearanceRestore(source, pack), targets: [] }, scope);
    },
    onError: (_error, { scope }) => {
      if (scopeIsCurrent(scope)) setError(true);
    },
  });
  const download = useMutation({
    mutationFn: async () => {
      const scope = currentScope();
      const data = await exportAppearance(source);
      if (scopeIsCurrent(scope)) downloadAppearanceJson('nexa-appearance.json', data);
    },
    onError: () => setError(true),
  });
  const busy = commit.isPending || read.isPending || download.isPending;
  const chosen =
    review?.changes.filter((change) => sections.includes(change.id) && canWrite(change)) ?? [];
  useUnsavedChanges(
    busy || (review !== null && chosen.length > 0) || (json !== '' && review === null),
  );
  const toggle = (id: string, ids: readonly string[], checked: boolean) =>
    checked ? [...ids, id] : ids.filter((entry) => entry !== id);
  const available =
    mode === 'bulk' && ready
      ? bulkAppearanceTargets(source, mayViewCategories ? (categories.data?.categories ?? []) : [])
      : [];
  // An unanswered write may have moved the reviewed version itself. Retrying retains its
  // payload and idempotency key, so the server can return the original result.
  const canRetry = (id: string) => {
    const result = results[id];
    return (
      result?.ok === false && (!(result.error instanceof ApiError) || result.error.status >= 500)
    );
  };
  const reviewedIdMissing = mode === 'bulk' && icon !== undefined && missingIds.includes(icon.id);
  const bulkStale =
    mode === 'bulk' &&
    ready &&
    review !== null &&
    (chosen.some((change) => !canRetry(change.id) && !reviewedWriteIsCurrent(change, source)) ||
      review.targets.some(
        (target) =>
          !target.unchanged &&
          !canRetry(target.section) &&
          sections.includes(target.section) &&
          !available.some(
            ({ id, label, ids, categoryEnding, categoryUpdatedAt }) =>
              id === target.id &&
              label === target.label &&
              ids[0] === target.beforeIcon &&
              categoryEnding === target.categoryEnding &&
              categoryUpdatedAt === target.categoryUpdatedAt,
          ),
      ));
  const canApply =
    ready &&
    review !== null &&
    review.scope.reviewSession !== undefined &&
    scopeIsCurrent(review.scope) &&
    !reviewedIdMissing &&
    !bulkStale &&
    chosen.length > 0;
  const matches = available.filter(
    ({ target, label, id, hasIcon, hasEmoji, ids }) =>
      target.kind === group &&
      `${label} ${id}`.toLocaleLowerCase('fa').includes(search.trim().toLocaleLowerCase('fa')) &&
      (filter === '' ||
        (filter === 'set' && hasIcon) ||
        (filter === 'plain' && !hasIcon) ||
        (filter === 'emoji' && hasEmoji) ||
        (filter === 'missing' && ids.some((id) => missingIds.includes(id)))),
  );
  const visible = matches.slice(0, larger ? matches.length : 20);
  return (
    <Card
      title={t(
        mode === 'bulk' ? 'web.appearance_workbench_bulk' : 'web.appearance_workbench_backup',
      )}
    >
      {queryError !== null && (
        <Banner tone="danger">
          {messageFor(queryError)} <ErrorRef error={queryError} />
        </Banner>
      )}
      {!ready && queryError === null && (
        <p role="status">{t('web.appearance_workbench_loading')}</p>
      )}
      {error && <Banner tone="warn">{t('web.appearance_emoji_import_error')}</Banner>}
      {mode === 'backup' ? (
        <div className="stack">
          <p className="muted small">{t('web.appearance_workbench_backup_note')}</p>
          <Button
            type="button"
            disabled={!ready || busy}
            onClick={() => {
              setError(false);
              download.mutate();
            }}
          >
            {t('web.sk_export_json')}
          </Button>
          {(mayEdit || mayEditTemplates) && (
            <>
              <FilePicker
                accept=".json,application/json"
                label={t('web.sk_import_json')}
                disabled={!ready || busy}
                onFiles={([file]) => {
                  if (file === undefined) return;
                  setReview(null);
                  setError(file.size > APPEARANCE_BACKUP_JSON_MAX_BYTES);
                  if (file.size <= APPEARANCE_BACKUP_JSON_MAX_BYTES) {
                    const scope = currentScope();
                    void file.text().then(
                      (text) => {
                        if (!scopeIsCurrent(scope)) return;
                        setJson(text);
                        read.mutate({ text, scope });
                      },
                      () => {
                        if (scopeIsCurrent(scope)) setError(true);
                      },
                    );
                  }
                }}
              />
              <textarea
                dir="ltr"
                aria-label={t('web.sk_import_json')}
                placeholder={t('web.appearance_workbench_paste')}
                maxLength={APPEARANCE_BACKUP_JSON_MAX_BYTES}
                disabled={!ready || busy}
                value={json}
                onChange={(event) => {
                  setJson(event.target.value);
                  setReview(null);
                }}
              />
              <Button
                type="button"
                disabled={!ready || busy || json.trim() === ''}
                onClick={() => {
                  setError(false);
                  setReview(null);
                  read.mutate({ text: json, scope: currentScope() });
                }}
              >
                {t('web.appearance_workbench_review')}
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="stack">
          <div className="bc-chips">
            <select
              aria-label={t('web.appearance_workbench_group')}
              value={group}
              onChange={(event) => {
                const next = Object.keys(GROUPS).find((key) => key === event.target.value) as
                  keyof typeof GROUPS | undefined;
                if (next !== undefined) {
                  setGroup(next);
                  setLarger(false);
                }
              }}
            >
              {Object.entries(GROUPS).map(([key, title]) => (
                <option key={key} value={key}>
                  {t(title)}
                </option>
              ))}
            </select>
            <select
              aria-label={t('web.appearance_workbench_filter')}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">{t('web.appearance_workbench_all')}</option>
              <option value="set">{t('web.appearance_workbench_configured')}</option>
              <option value="plain">{t('web.appearance_workbench_unconfigured')}</option>
              <option value="emoji">{t('web.appearance_cleanup_emoji')}</option>
              <option value="missing">{t('web.appearance_emoji_missing_buttons')}</option>
            </select>
            <input
              type="search"
              dir="rtl"
              aria-label={t('web.emoji_library_search')}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setLarger(false);
              }}
            />
          </div>
          {filter === 'missing' && (
            <p className="muted small">{t('web.appearance_workbench_missing_hint')}</p>
          )}
          <ul className="stack">
            {visible.map(({ id, label, target }) => (
              <li key={id}>
                <label className="radio">
                  <input
                    type="checkbox"
                    checked={targets.includes(id)}
                    disabled={
                      busy ||
                      (targets.length >= 60 && !targets.includes(id)) ||
                      (target.kind === 'message' ? !mayEditTemplates : !mayEdit)
                    }
                    onChange={(event) => {
                      setTargets(toggle(id, targets, event.target.checked));
                      setReview(null);
                    }}
                  />
                  <span>{label.slice(0, 100)}</span>
                </label>
              </li>
            ))}
          </ul>
          {matches.length > visible.length && (
            <Button type="button" size="sm" onClick={() => setLarger(true)}>
              {t('web.appearance_workbench_all')}
            </Button>
          )}
          <ButtonEmojiFields
            key={JSON.stringify(icon)}
            value={icon}
            label={t('web.appearance_workbench_bulk')}
            editable={!busy && (mayEdit || mayEditTemplates)}
            allowCleanup
            onEdit={() => setReview(null)}
            onChange={(next) => {
              setIcon(next);
              setReview(null);
            }}
          />
          {icon !== undefined && missingIds.includes(icon.id) && (
            <Banner tone="warn">{t('web.appearance_emoji_missing_buttons')}</Banner>
          )}
          <Button
            type="button"
            disabled={
              !ready ||
              busy ||
              icon === undefined ||
              missingIds.includes(icon.id) ||
              targets.length === 0
            }
            onClick={() => {
              if (icon === undefined) return;
              const result = reviewBulkAppearance(
                source,
                available.filter(({ id }) => targets.includes(id)),
                icon,
              );
              const missing = targets.filter((id) => !available.some((target) => target.id === id));
              setPreview({
                changes: [
                  ...result.changes,
                  ...missing.map((id) => ({ id, issue: 'missing' as const })),
                ],
                targets: result.perTarget,
              });
            }}
          >
            {t('web.appearance_workbench_review')} ({targets.length})
          </Button>
        </div>
      )}
      {review !== null && (
        <div className="stack">
          {bulkStale && <Banner tone="warn">{t('web.appearance_workbench_bulk_stale')}</Banner>}
          {review.targets.map((target) => (
            <Disclosure key={target.id} size="sm" summary={target.label}>
              {target.sample && (
                <p className="muted small">{t('web.appearance_workbench_sample_labels')}</p>
              )}
              <div>
                {target.before}
                {target.beforeIcon !== undefined && (
                  <>
                    {' '}
                    · <Ltr>{target.beforeIcon}</Ltr>
                  </>
                )}
                {' → '}
                {target.after} · <Ltr>{target.afterIcon}</Ltr>
              </div>
              <div>
                {t('web.appearance_ordinary_preview')} · {target.ordinary}
              </div>
              {target.duplicate && <p className="small">{t('web.bb_icon_label_has_emoji')}</p>}
              {target.unchanged ? (
                <p>{t(ISSUES.unchanged)}</p>
              ) : (
                <Result result={results[target.section]} />
              )}
            </Disclosure>
          ))}
          {review.changes.map((change) => (
            <div key={change.id}>
              <label className="radio">
                <input
                  type="checkbox"
                  checked={sections.includes(change.id)}
                  disabled={busy || !canWrite(change) || results[change.id]?.ok === true}
                  onChange={(event) =>
                    setSections(toggle(change.id, sections, event.target.checked))
                  }
                />
                <span>{changeTitle(change.id)}</span>
                {change.issue !== undefined && <span>{t(ISSUES[change.issue])}</span>}
              </label>
              {change.after !== undefined && (
                <Disclosure size="sm" summary={t('web.appearance_workbench_review')}>
                  <div className="scroll">
                    <pre>{change.before}</pre>
                    <pre>{change.after}</pre>
                  </div>
                  {change.ordinary !== undefined && <pre>{change.ordinary}</pre>}
                </Disclosure>
              )}
              <Result result={results[change.id]} />
            </div>
          ))}
          {review.scope.reviewSession === undefined && chosen.length > 0 && (
            <Banner tone="warn">{t('web.appearance_workbench_session_unavailable')}</Banner>
          )}
          <p className="muted small">{t('web.appearance_workbench_main_note')}</p>
          <Button type="button" disabled={busy || !canApply} onClick={() => setConfirmed(true)}>
            {t('web.appearance_workbench_apply')} ({chosen.length})
          </Button>
          {confirmed && (
            <ConfirmDialog
              title={t('web.appearance_workbench_apply')}
              question={t('web.appearance_workbench_confirm')}
              confirmLabel={t('web.appearance_workbench_apply')}
              cancelLabel={t('web.close')}
              confirmDisabled={commit.isPending || !canApply}
              onCancel={() => {
                if (!commit.isPending) setConfirmed(false);
              }}
              onConfirm={() => {
                if (!commit.isPending && canApply && scopeIsCurrent(review.scope))
                  commit.mutate({ changes: chosen, keys: writeKeys, scope: review.scope });
              }}
            />
          )}
        </div>
      )}
    </Card>
  );
}

function Result({
  result,
}: {
  readonly result?: { ok: true } | { ok: false; error: unknown } | undefined;
}) {
  if (result === undefined) return null;
  return result.ok ? (
    <p role="status">{t('web.appearance_override_saved')}</p>
  ) : (
    <p role="alert">
      {messageFor(result.error)} <ErrorRef error={result.error} />
    </p>
  );
}
