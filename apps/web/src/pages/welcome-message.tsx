import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  API_PREFIX,
  TENANT_MEDIA_PURPOSE_MIME_TYPES,
  WELCOME_IMAGE_FLAG,
  WELCOME_MESSAGE_KEYS,
  WELCOME_MESSAGE_ROUTES,
  type WelcomeMessageState,
} from '@nexa/contracts';
import {
  clearTenantMedia,
  fetchFeatureFlags,
  fetchTemplates,
  fetchWelcomeMessage,
  testWelcomeMessage,
  uploadTenantMedia,
} from '../api/client';
import { formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { readTenantMedia, type PickedFile } from '../tenant-media-file';
import {
  Banner,
  Button,
  Card,
  Empty,
  ErrorRef,
  Field,
  PageHead,
  PermissionDeniedState,
  Pills,
  StateSwitch,
  useToast,
  type Tone,
} from '../ui/kit';
import { FilePicker } from '../ui/file-picker';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { fill } from './bot-buttons/canvas';
import { DirtyScope, useDirtySet } from './ops-b-layout';
import { FILE_PROBLEMS } from './referrals';
import { FlagRow, TemplateBlock } from './reminders';
import { messageFor } from './settings';

const SLOT = 'START_WELCOME';
const KEY = ['welcome-message'];
const KIND: Readonly<Record<(typeof WELCOME_MESSAGE_KEYS)[number], WebKey>> = {
  'bot.start.welcome': 'web.welcome_kind_first',
  'bot.start.welcome_back': 'web.welcome_kind_back',
};
const TEST_TONE = {
  SENT: 'ok',
  TEXT_ONLY: 'warn',
  UNCONFIRMED: 'warn',
  RATE_LIMITED: 'warn',
  NOT_SENT: 'danger',
} as const satisfies Record<string, Tone>;

/** `/welcome-message`: the answer to `/start` — its picture, its two texts, and how it looks. */
export function WelcomeMessagePage({
  denied,
  mayEdit,
  mayViewTemplates,
  mayEditTemplates,
}: {
  denied: boolean;
  /** `settings.edit` */
  mayEdit: boolean;
  mayViewTemplates: boolean;
  mayEditTemplates: boolean;
}) {
  const state = useQuery({ queryKey: KEY, queryFn: fetchWelcomeMessage, enabled: !denied });
  const flags = useQuery({ queryKey: ['features'], queryFn: fetchFeatureFlags, enabled: !denied });
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: fetchTemplates,
    enabled: !denied && mayViewTemplates,
    // A saved text is a new preview.
    select: (data) =>
      data.templates.filter((one) => (WELCOME_MESSAGE_KEYS as readonly string[]).includes(one.key)),
  });
  const { report } = useDirtySet();
  if (denied) return <PermissionDeniedState />;
  const flag = flags.data?.flags.find((one) => one.key === WELCOME_IMAGE_FLAG);
  const revision = templates.data?.map((one) => one.revision ?? 0).join('-') ?? '';
  return (
    <>
      <PageHead title={t('web.nav_welcome')} />
      <StateSwitch query={state}>
        {state.data === undefined ? null : (
          <DirtyScope report={report}>
            <div className="wm-two">
              <ImageCard welcome={state.data} mayEdit={mayEdit}>
                <FlagRow
                  flag={flag}
                  label={t('web.welcome_image_switch')}
                  mayEdit={mayEdit && (state.data.image !== null || flag?.enabled === true)}
                  inHeader
                />
              </ImageCard>
              <Preview
                key={revision}
                welcome={state.data}
                shown={flag?.enabled === true}
                mayTest={mayEdit}
              />
            </div>
            <Card title={t('web.welcome_texts')}>
              <TemplateBlock
                templates={templates.data ?? []}
                mayView={mayViewTemplates}
                mayEdit={mayEditTemplates}
              />
            </Card>
          </DirtyScope>
        )}
      </StateSwitch>
    </>
  );
}

function ImageCard({
  welcome,
  mayEdit,
  children,
}: {
  welcome: WelcomeMessageState;
  mayEdit: boolean;
  children: React.ReactNode;
}) {
  const client = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const removal = useSubmissionKey();
  const [picked, setPicked] = useState<PickedFile>({ kind: 'NONE' });
  const [chosen, setChosen] = useState<File | null>(null);
  const [asking, setAsking] = useState(false);
  const pick = (file: File | null) => {
    setChosen(file);
    setPicked({ kind: 'NONE' });
    if (file !== null) void readTenantMedia(file, SLOT).then(setPicked);
  };
  const refresh = () => void client.invalidateQueries({ queryKey: KEY });
  const upload = useMutation({
    mutationFn: (file: Extract<PickedFile, { kind: 'READY' }>) =>
      uploadTenantMedia({
        purpose: SLOT,
        mimeType: file.mimeType,
        contentBase64: file.contentBase64,
        idempotencyKey: submission.current({ name: file.name, size: file.byteLength }),
      }),
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.welcome_image_saved') });
      pick(null);
      refresh();
    },
    onError: (error) => submission.settleOn(error),
  });
  const remove = useMutation({
    mutationFn: () =>
      clearTenantMedia({
        purpose: SLOT,
        idempotencyKey: removal.current({ clear: welcome.image?.version ?? null }),
      }),
    onSuccess: () => {
      removal.settle();
      notify({ tone: 'ok', message: t('web.welcome_image_removed') });
      refresh();
    },
    onError: (error) => removal.settleOn(error),
  });
  const busy = upload.isPending || remove.isPending;
  const failure = upload.error ?? remove.error;
  return (
    <Card title={t('web.welcome_image')} hint={t('web.welcome_image_hint')} actions={children}>
      <div className="stack">
        {welcome.image === null && <Empty title={t('web.welcome_image_none')} variant="compact" />}
        {mayEdit && (
          <>
            <Field
              label={t('web.welcome_image_file')}
              hint={t('web.welcome_image_file_hint')}
              htmlFor="welcome-image-file"
              {...(picked.kind === 'INVALID' ? { error: t(FILE_PROBLEMS[picked.reason]) } : {})}
            >
              <FilePicker
                id="welcome-image-file"
                kind="image"
                accept={TENANT_MEDIA_PURPOSE_MIME_TYPES[SLOT].join(',')}
                onFiles={(files) => pick(files[0] ?? null)}
                selected={chosen}
                onClear={() => pick(null)}
                disabled={busy}
              />
            </Field>
            <div className="row">
              <Button
                variant="primary"
                icon="upload"
                disabled={busy || picked.kind !== 'READY'}
                onClick={() => picked.kind === 'READY' && upload.mutate(picked)}
              >
                {t(
                  welcome.image === null ? 'web.welcome_image_upload' : 'web.welcome_image_replace',
                )}
              </Button>
              {welcome.image !== null && (
                <Button
                  variant="danger"
                  icon="trash"
                  disabled={busy}
                  onClick={() => setAsking(true)}
                >
                  {t('web.welcome_image_remove')}
                </Button>
              )}
            </div>
          </>
        )}
        {failure !== null && (
          <Banner tone="danger">
            {messageFor(failure)} <ErrorRef error={failure} />
          </Banner>
        )}
        {asking && (
          <ConfirmDialog
            title={t('web.welcome_image_remove')}
            question={t('web.welcome_image_remove_question')}
            confirmLabel={t('web.welcome_image_remove')}
            cancelLabel={t('web.user_action_cancel')}
            onConfirm={() => {
              setAsking(false);
              remove.mutate();
            }}
            onCancel={() => setAsking(false)}
          />
        )}
      </div>
    </Card>
  );
}

function Preview({
  welcome,
  shown,
  mayTest,
}: {
  welcome: WelcomeMessageState;
  shown: boolean;
  mayTest: boolean;
}) {
  const [key, setKey] = useState<(typeof WELCOME_MESSAGE_KEYS)[number]>('bot.start.welcome');
  const submission = useSubmissionKey();
  const test = useMutation({
    mutationFn: () =>
      testWelcomeMessage({
        key,
        idempotencyKey: submission.current({ key, image: welcome.image }),
      }),
    onSettled: () => submission.settle(),
  });
  const message = welcome.messages.find((one) => one.key === key);
  const { image } = welcome;
  return (
    <Card
      title={t('web.welcome_preview')}
      hint={t('web.welcome_preview_hint')}
      actions={
        <Pills
          value={key}
          onChange={(next) => {
            setKey(next);
            test.reset();
          }}
          items={WELCOME_MESSAGE_KEYS.map((id) => ({ id, label: t(KIND[id]) }))}
        />
      }
    >
      <div className="stack">
        <div className="wm-chat">
          <div className="wm-bubble">
            {image !== null && message?.fits !== false && (
              <img
                src={`${API_PREFIX}${WELCOME_MESSAGE_ROUTES.image}?v=${String(image.version)}`}
                alt={t('web.welcome_preview_alt')}
              />
            )}
            <p dir="auto">{message?.text}</p>
          </div>
          <span className="muted small">{t('web.welcome_preview_menu')}</span>
        </div>
        {image !== null && message !== undefined && (
          <span className={message.fits ? 'muted small' : 'danger small'}>
            {fill(t('web.welcome_length'), { n: formatNumber(message.length) })}
          </span>
        )}
        {image !== null && message?.fits === false && (
          <Banner tone="warn">{t('web.welcome_too_long')}</Banner>
        )}
        {image !== null && !shown && <Banner tone="info">{t('web.welcome_image_off_note')}</Banner>}
        {mayTest && (
          <div className="row">
            <Button
              icon="send"
              disabled={!welcome.mayTest || test.isPending}
              onClick={() => test.mutate()}
            >
              {t('web.welcome_test')}
            </Button>
          </div>
        )}
        {mayTest && !welcome.mayTest && <p className="muted small">{t('web.welcome_test_none')}</p>}
        {test.data !== undefined && (
          <Banner tone={TEST_TONE[test.data.outcome]} role="status">
            {t(`web.welcome_test_${test.data.outcome}`)}
          </Banner>
        )}
        {test.isError && (
          <Banner tone="danger">
            {messageFor(test.error)} <ErrorRef error={test.error} />
          </Banner>
        )}
      </div>
    </Card>
  );
}
