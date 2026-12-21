import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LUCKY_WHEEL_ANIMATION_MS_MAX,
  LUCKY_WHEEL_ANIMATION_MS_MIN,
  TENANT_MEDIA_PURPOSE_MIME_TYPES,
  type TenantMediaPurpose,
} from '@nexa/contracts';
import { clearTenantMedia, fetchTenantMedia, uploadTenantMedia } from '../api/client';
import { errorText } from '../error-text';
import { formatTimestamp, splitBytes } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { readTenantMedia, type PickedFile, type ReadyFile } from '../tenant-media-file';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { FilePicker } from '../ui/file-picker';
import {
  Banner,
  Button,
  Card,
  ErrorRef,
  Field,
  KV,
  RowActions,
  Select,
  StateSwitch,
  useToast,
} from '../ui/kit';

type WheelSlot = Extract<TenantMediaPurpose, `WHEEL_${string}`>;

/** In the order a customer meets them. */
const SLOTS: Readonly<Record<WheelSlot, WebKey>> = {
  WHEEL_HOME: 'web.lucky_wheel_slot_home',
  WHEEL_ODDS: 'web.lucky_wheel_slot_odds',
  WHEEL_SPIN: 'web.lucky_wheel_slot_spin',
  WHEEL_WIN: 'web.lucky_wheel_slot_win',
  WHEEL_NO_WIN: 'web.lucky_wheel_slot_no_win',
  WHEEL_WIN_WALLET: 'web.lucky_wheel_slot_win_wallet',
  WHEEL_WIN_POINTS: 'web.lucky_wheel_slot_win_points',
  WHEEL_WIN_VOLUME: 'web.lucky_wheel_slot_win_volume',
  WHEEL_WIN_TIME: 'web.lucky_wheel_slot_win_time',
  WHEEL_WIN_VOLUME_TIME: 'web.lucky_wheel_slot_win_volume_time',
  WHEEL_WIN_PLAN: 'web.lucky_wheel_slot_win_plan',
};
const SLOT_NAMES = Object.keys(SLOTS) as WheelSlot[];

const PROBLEMS = {
  TYPE: 'web.lucky_wheel_file_type',
  SIZE: 'web.lucky_wheel_file_size',
  UNREADABLE: 'web.lucky_wheel_file_unreadable',
} as const satisfies Record<Extract<PickedFile, { kind: 'INVALID' }>['reason'], WebKey>;

const STEP_MS = 500;
const DURATIONS = Array.from(
  { length: (LUCKY_WHEEL_ANIMATION_MS_MAX - LUCKY_WHEEL_ANIMATION_MS_MIN) / STEP_MS + 1 },
  (_, index) => LUCKY_WHEEL_ANIMATION_MS_MIN + index * STEP_MS,
);

/** How the wheel looks in the bot: how long it turns, and the tenant's own pictures. */
export function LuckyWheelMedia({
  animationMs,
  mayEdit,
  busy,
  onAnimationChange,
}: {
  animationMs: number;
  mayEdit: boolean;
  busy: boolean;
  onAnimationChange: (animationMs: number) => void;
}) {
  const durationId = useId();
  const slotId = useId();
  const [slot, setSlot] = useState<WheelSlot>('WHEEL_HOME');
  // A duration written by another client keeps its own option, so showing it never changes it.
  const durations = [...new Set([...DURATIONS, ...(animationMs === 0 ? [] : [animationMs])])].sort(
    (a, b) => a - b,
  );
  return (
    <Card title={t('web.lucky_wheel_look')} hint={t('web.lucky_wheel_look_help')}>
      <Field
        label={t('web.lucky_wheel_animation')}
        hint={t('web.lucky_wheel_animation_help')}
        htmlFor={durationId}
      >
        <Select
          id={durationId}
          value={String(animationMs)}
          disabled={!mayEdit || busy}
          onChange={(event) => onAnimationChange(Number(event.target.value))}
        >
          <option value="0">{t('web.lucky_wheel_animation_off')}</option>
          {durations.map((ms) => (
            <option key={ms} value={String(ms)}>
              {t('web.lucky_wheel_animation_seconds').replace('{seconds}', String(ms / 1000))}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('web.lucky_wheel_slot')} htmlFor={slotId}>
        <Select
          id={slotId}
          value={slot}
          onChange={(event) => {
            const next = SLOT_NAMES.find((name) => name === event.target.value);
            if (next !== undefined) setSlot(next);
          }}
        >
          {SLOT_NAMES.map((name) => (
            <option key={name} value={name}>
              {t(SLOTS[name])}
            </option>
          ))}
        </Select>
      </Field>
      {/* Keyed: a file picked for one slot is never uploaded to the next one. */}
      <Slot key={slot} slot={slot} mayEdit={mayEdit} />
    </Card>
  );
}

function Slot({ slot, mayEdit }: { slot: WheelSlot; mayEdit: boolean }) {
  const fileId = useId();
  const queries = useQueryClient();
  const notify = useToast();
  const uploadKey = useSubmissionKey();
  const clearKey = useSubmissionKey();
  const [chosen, setChosen] = useState<File | null>(null);
  const [picked, setPicked] = useState<PickedFile>({ kind: 'NONE' });
  const [confirming, setConfirming] = useState(false);
  const queryKey = ['tenant-media', slot];
  const media = useQuery({ queryKey, queryFn: () => fetchTenantMedia(slot) });
  const current = media.data?.media ?? null;
  const accept = TENANT_MEDIA_PURPOSE_MIME_TYPES[slot];

  const pick = (files: readonly File[]) => {
    const file = files[0] ?? null;
    setChosen(file);
    setPicked({ kind: 'NONE' });
    if (file !== null) void readTenantMedia(file, slot).then(setPicked);
  };
  const upload = useMutation({
    // The file travels as the mutation's VARIABLE: see the referral banner.
    mutationFn: (file: ReadyFile) =>
      uploadTenantMedia({
        purpose: slot,
        mimeType: file.mimeType,
        contentBase64: file.contentBase64,
        idempotencyKey: uploadKey.current({ slot, name: file.name, size: file.byteLength }),
      }),
    onSuccess: () => {
      uploadKey.settle();
      notify({ tone: 'ok', message: t('web.lucky_wheel_media_saved') });
      pick([]);
      void queries.invalidateQueries({ queryKey });
    },
    onError: (error) => uploadKey.settleOn(error),
  });
  const clear = useMutation({
    mutationFn: () =>
      clearTenantMedia({
        purpose: slot,
        idempotencyKey: clearKey.current({ slot, clear: current?.version ?? null }),
      }),
    onSuccess: () => {
      clearKey.settle();
      notify({ tone: 'ok', message: t('web.lucky_wheel_media_cleared') });
      void queries.invalidateQueries({ queryKey });
    },
    onError: (error) => clearKey.settleOn(error),
  });
  const busy = upload.isPending || clear.isPending;
  const failure = upload.error ?? clear.error;
  const size = splitBytes(BigInt(current?.byteLength ?? 0));

  return (
    <div className="stack">
      <StateSwitch query={media} denied={false}>
        {current === null ? (
          <Banner>
            {t(
              slot === 'WHEEL_SPIN'
                ? 'web.lucky_wheel_media_builtin'
                : slot.startsWith('WHEEL_WIN_')
                  ? 'web.lucky_wheel_media_general_win'
                  : 'web.lucky_wheel_media_empty',
            )}
          </Banner>
        ) : (
          <KV
            items={[
              [t('web.lucky_wheel_media_stored'), `${size.value} ${t(size.unit)}`],
              [t('web.lucky_wheel_media_updated'), formatTimestamp(current.updatedAt)],
            ]}
          />
        )}
      </StateSwitch>
      {mayEdit && (
        <>
          <Field
            label={t('web.lucky_wheel_media_file')}
            hint={t(
              slot === 'WHEEL_SPIN'
                ? 'web.lucky_wheel_media_spin_hint'
                : 'web.lucky_wheel_media_file_hint',
            )}
            htmlFor={fileId}
            {...(picked.kind === 'INVALID' ? { error: t(PROBLEMS[picked.reason]) } : {})}
          >
            <FilePicker
              id={fileId}
              accept={accept.join(',')}
              onFiles={pick}
              selected={chosen}
              onClear={() => pick([])}
              disabled={busy}
            />
          </Field>
          {picked.kind === 'READY' && chosen !== null && <Preview file={chosen} />}
          <RowActions wrap>
            <Button
              variant="primary"
              icon="upload"
              disabled={busy || picked.kind !== 'READY'}
              onClick={() => picked.kind === 'READY' && upload.mutate(picked)}
            >
              {t('web.lucky_wheel_media_upload')}
            </Button>
            {current !== null && (
              <Button variant="danger" disabled={busy} onClick={() => setConfirming(true)}>
                {t('web.lucky_wheel_media_clear')}
              </Button>
            )}
          </RowActions>
        </>
      )}
      {failure !== null && (
        <Banner tone="danger">
          {errorText(failure)} <ErrorRef error={failure} />
        </Banner>
      )}
      {confirming && (
        <ConfirmDialog
          title={t(SLOTS[slot])}
          question={t('web.lucky_wheel_media_clear_question')}
          confirmLabel={t('web.lucky_wheel_confirm')}
          cancelLabel={t('web.lucky_wheel_cancel')}
          onConfirm={() => {
            setConfirming(false);
            clear.mutate();
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** The chosen file itself, before it is sent anywhere. */
function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  if (url === null) return null;
  const label = t('web.lucky_wheel_media_preview');
  return file.type.startsWith('video/') ? (
    <video src={url} aria-label={label} width={240} autoPlay loop muted playsInline />
  ) : (
    <img src={url} alt={label} width={240} />
  );
}
