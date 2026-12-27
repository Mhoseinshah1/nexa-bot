import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  OpsLogGroupView,
  OpsLogTopicState,
  OpsLogTopicView,
  OpsTopicActionRequest,
  OpsTopicActionResponse,
} from '@nexa/contracts';
import { actOnOpsTopic, fetchSettings, saveSetting } from '../api/client';
import { messageFor } from './settings';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  Input,
  Ltr,
  Radio,
  ToggleRow,
  useToast,
  type Tone,
} from '../ui/kit';
import { Modal } from '../ui/overlays';
import { ErrorRef } from '../ui/technical-details';
import { OPS_TOPIC_NAME } from './ops-log-types';

const TOPIC_STATE: Readonly<Record<OpsLogTopicState, WebKey>> = {
  PENDING: 'web.opsgroup_topic_pending',
  READY: 'web.opsgroup_topic_ready',
  MISSING: 'web.opsgroup_topic_missing',
  UNKNOWN: 'web.opsgroup_topic_unknown',
};
const TOPIC_TONE: Readonly<Record<OpsLogTopicState, Tone>> = {
  PENDING: 'warn',
  READY: 'ok',
  MISSING: 'danger',
  UNKNOWN: 'warn',
};

/** What Telegram or the server said about a topic action, in the operator's words. */
const ACTION_ERROR: Readonly<Record<string, WebKey>> = {
  'ops_group.topic_reference_invalid': 'web.opsgroup_topic_error_reference',
  'ops_group.topic_in_use': 'web.opsgroup_topic_error_in_use',
  'ops_group.topic_not_found': 'web.opsgroup_topic_error_not_found',
  'ops_group.topic_changed': 'web.opsgroup_topic_error_changed',
  'ops_group.topic_pending': 'web.opsgroup_topic_error_pending',
  'ops_group.topic_unknown': 'web.opsgroup_topic_unknown_hint',
};
const DONE: Readonly<Partial<Record<OpsTopicActionResponse['outcome'], WebKey>>> = {
  SENT: 'web.opsgroup_topic_done_sent',
  LINKED: 'web.opsgroup_topic_done_linked',
  CREATED: 'web.opsgroup_topic_done_created',
};

const AUTO_KEY = 'ops.log.auto_topics';

type TopicCommand = OpsTopicActionRequest extends infer Command
  ? Command extends OpsTopicActionRequest
    ? Omit<Command, 'idempotencyKey'>
    : never
  : never;

/**
 * The topics Nexa posts into: each with its number, its state, a test of its own, and the two ways
 * to say where its reports go — a topic that is already in the group, or a new one.
 */
export function OpsTopicsCard({ view, mayManage }: { view: OpsLogGroupView; mayManage: boolean }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [changing, setChanging] = useState<OpsLogTopicView | null>(null);
  const act = useMutation({
    mutationFn: ({ topic, command }: { topic: OpsLogTopicView; command: TopicCommand }) =>
      actOnOpsTopic(topic.category, {
        ...command,
        idempotencyKey: submission.current({ topic: topic.category, ...command }),
      } as OpsTopicActionRequest),
    onSuccess: async (result) => {
      submission.settle();
      const done = DONE[result.outcome];
      notify(
        done === undefined
          ? {
              tone: 'warn',
              message: t(ACTION_ERROR[result.errorCode ?? ''] ?? 'web.opsgroup_topic_error_check'),
            }
          : { tone: 'ok', message: t(done) },
      );
      if (done !== undefined) setChanging(null);
      await queries.invalidateQueries({ queryKey: ['ops-group'] });
    },
    onError: async (error) => {
      submission.settleOn(error);
      await queries.invalidateQueries({ queryKey: ['ops-group'] });
    },
  });
  const connected = view.connection === 'CONNECTED';
  const actable = mayManage && connected;

  return (
    <Card title={t('web.opsgroup_topics')} hint={t('web.opsgroup_topics_hint')}>
      {view.topics.some((topic) => topic.state === 'UNKNOWN') && (
        <Banner tone="warn">{t('web.opsgroup_topic_unknown_hint')}</Banner>
      )}
      <ul className="ops-group-topics">
        {view.topics.map((topic) => (
          <li key={topic.category} data-testid={`ops-topic-${topic.category}`}>
            <span className="strong">{t(OPS_TOPIC_NAME[topic.category])}</span>
            {topic.threadId !== null && (
              <span className="muted small" title={t('web.opsgroup_topic_id')}>
                <Ltr>{String(topic.threadId)}</Ltr>
              </span>
            )}
            {topic.mapped && <Badge outline>{t('web.opsgroup_topic_mapped')}</Badge>}
            <Badge tone={TOPIC_TONE[topic.state]} dot>
              {t(TOPIC_STATE[topic.state])}
            </Badge>
            {topic.lastDeliveredAt !== null && (
              <span className="muted small ops-group-topic-when">
                {t('web.opsgroup_last_delivery')} {formatTimestamp(topic.lastDeliveredAt)}
              </span>
            )}
            {actable && (
              <span className="ops-group-topic-acts">
                {topic.state === 'READY' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={act.isPending}
                    aria-label={`${t('web.opsgroup_topic_test')} — ${t(OPS_TOPIC_NAME[topic.category])}`}
                    onClick={() => act.mutate({ topic, command: { action: 'TEST' } })}
                  >
                    {t('web.opsgroup_topic_test')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={topic.state === 'UNKNOWN' ? 'primary' : 'ghost'}
                  disabled={act.isPending}
                  aria-label={`${t(topic.state === 'UNKNOWN' ? 'web.opsgroup_topic_decide' : 'web.opsgroup_topic_change')} — ${t(OPS_TOPIC_NAME[topic.category])}`}
                  onClick={() => {
                    act.reset();
                    setChanging(topic);
                  }}
                >
                  {t(
                    topic.state === 'UNKNOWN'
                      ? 'web.opsgroup_topic_decide'
                      : 'web.opsgroup_topic_change',
                  )}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <AutoTopics on={view.autoTopics} mayManage={mayManage} />
      {act.error !== null && changing === null && (
        <Banner tone="danger">
          {topicMessage(act.error)}
          <ErrorRef error={act.error} />
        </Banner>
      )}
      {changing !== null && (
        <ChangeTopic
          // The row as it was when the operator chose to act on it: the server compares it.
          topic={changing}
          pending={act.isPending}
          error={act.error}
          onClose={() => setChanging(null)}
          onSubmit={(command) => act.mutate({ topic: changing, command })}
        />
      )}
    </Card>
  );
}

function topicMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const known = typeof code === 'string' ? ACTION_ERROR[code] : undefined;
  return known === undefined ? messageFor(error) : t(known);
}

function ChangeTopic({
  topic,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  topic: OpsLogTopicView;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (command: TopicCommand) => void;
}) {
  const [how, setHow] = useState<'LINK' | 'CREATE'>('LINK');
  const [reference, setReference] = useState('');
  const id = useId();
  const unknown = topic.state === 'UNKNOWN';
  return (
    <Modal
      open
      onClose={onClose}
      title={t(OPS_TOPIC_NAME[topic.category])}
      foot={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('web.kit_settings_cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={pending || (how === 'LINK' && reference.trim() === '')}
            onClick={() =>
              onSubmit(
                how === 'LINK'
                  ? { action: 'LINK', reference: reference.trim() }
                  : {
                      action: 'CREATE',
                      expectedState: topic.state,
                      expectedThreadId: topic.threadId,
                    },
              )
            }
          >
            {t(how === 'LINK' ? 'web.opsgroup_topic_link_do' : 'web.opsgroup_topic_new_do')}
          </Button>
        </>
      }
    >
      <div className="stack">
        {unknown && <Banner tone="warn">{t('web.opsgroup_topic_new_unknown_hint')}</Banner>}
        <fieldset className="stack ops-topic-how">
          <legend>{t('web.opsgroup_topic_how')}</legend>
          <Radio
            name={`${id}-how`}
            value="LINK"
            selected={how}
            onChange={setHow}
            label={t('web.opsgroup_topic_link')}
          />
          <Radio
            name={`${id}-how`}
            value="CREATE"
            selected={how}
            onChange={setHow}
            label={t('web.opsgroup_topic_new')}
          />
        </fieldset>
        {how === 'LINK' ? (
          <Field
            label={t('web.opsgroup_topic_reference')}
            hint={t('web.opsgroup_topic_reference_hint')}
            htmlFor={id}
          >
            <Input
              id={id}
              dir="ltr"
              value={reference}
              maxLength={200}
              onChange={(event) => setReference(event.target.value)}
            />
          </Field>
        ) : (
          topic.threadId !== null && (
            <p className="muted small">{t('web.opsgroup_topic_new_hint')}</p>
          )
        )}
        {error !== null && error !== undefined && (
          <Banner tone="danger">
            {topicMessage(error)}
            <ErrorRef error={error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}

function AutoTopics({ on, mayManage }: { on: boolean; mayManage: boolean }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const row = settings.data?.settings.find((candidate) => candidate.key === AUTO_KEY);
  const save = useMutation({
    mutationFn: (value: boolean) =>
      saveSetting({
        key: AUTO_KEY,
        value,
        expectedVersion: row?.version ?? null,
        idempotencyKey: submission.current({ key: AUTO_KEY, value }),
      }),
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.opslog_types_saved') });
    },
    onError: (error) => {
      submission.settleOn(error);
      notify({ tone: 'danger', message: messageFor(error), error });
    },
    onSettled: async () => {
      await queries.invalidateQueries({ queryKey: ['settings'] });
      await queries.invalidateQueries({ queryKey: ['ops-group'] });
    },
  });
  return (
    <ToggleRow
      title={t('web.opsgroup_auto_topics')}
      description={t('web.opsgroup_auto_topics_hint')}
      checked={on}
      onChange={(value) => save.mutate(value)}
      disabled={!mayManage || row === undefined || save.isPending}
    />
  );
}
