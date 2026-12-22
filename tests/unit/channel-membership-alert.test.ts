import { describe, expect, it } from 'vitest';
import type { OperationalEventInput, TenantContext } from '@nexa/contracts';
import {
  ChannelMembershipService,
  type ChannelMembershipAnswer,
} from '../../apps/api/src/modules/commerce/customers/application/channel-membership.service';
import { OperationalEventPresenter } from '../../apps/api/src/modules/commerce/ops-log/application/event-presenter';
import { i18nOpsLogWords } from '../../apps/api/src/modules/commerce/ops-log/infrastructure/i18n-ops-log-words';

/**
 * OPS-04: 39 alerts in two days all said "make the bot an administrator", whatever had gone
 * wrong. A Telegram timeout is not fixed by an administrator role, so the alert now says which
 * channel, which cause and the step for that cause. The access policy is untouched.
 */
const SCOPE = { tenantId: 't1', botInstanceId: null } as unknown as TenantContext;
const NOW = new Date('2026-01-10T12:00:00.000Z');

async function alertFor(answers: Readonly<Record<string, ChannelMembershipAnswer>>) {
  const events: OperationalEventInput[] = [];
  const service = new ChannelMembershipService({
    reader: { read: async (_scope, input) => answers[input.chatId] as ChannelMembershipAnswer },
    channels: async () =>
      Object.keys(answers).map((handle) => ({ handle, title: handle, mandatory: true }) as never),
    opsEvents: { record: async (_scope, event) => (events.push(event), {} as never) },
    clock: { now: () => NOW },
    logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
  });
  const missing = await service.missingRequired(SCOPE, {
    botInstanceId: 'b1',
    telegramUserId: '7',
    fresh: false,
  });
  const event = events[0];
  if (event === undefined) return { missing, event, shown: null };
  const shown = await new OperationalEventPresenter({
    facts: {} as never,
    words: i18nOpsLogWords,
  }).present(
    SCOPE,
    event,
    {
      id: 'e',
      code: event.code,
      severity: event.severity,
      message: event.message,
      occurrenceCount: 1,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      isNew: true,
      reopened: false,
    },
    null,
  );
  return { missing, event, shown };
}

describe('the alert for a required channel that could not be checked', () => {
  it('a timeout does not send the operator to the channel settings', async () => {
    const { missing, event, shown } = await alertFor({
      '@required': { kind: 'UNKNOWN', code: 'telegram.unreachable' },
    });
    expect(missing).toEqual([]);
    expect(event?.message).not.toMatch(/administrator/);
    expect(event?.context).toMatchObject({ causes: ['TELEGRAM_UNAVAILABLE'] });
    const details = String(shown?.values['details']);
    expect(details).toContain('@required: تلگرام به‌موقع پاسخ نداد');
    expect(details).not.toContain('مدیر کانال');
    expect(shown?.values['technical']).toContain('telegram.unreachable');
  });

  it('a missing right names the channel and the right', async () => {
    const { event, shown } = await alertFor({
      '@ok_channel': { kind: 'MEMBER' },
      '@closed': { kind: 'UNKNOWN', code: 'telegram.rejected.403' },
    });
    expect(event?.message).toContain('Make the bot an administrator of the channel.');
    expect(event?.context).toMatchObject({ channels: ['@closed'], causes: ['BOT_NOT_ADMIN'] });
    expect(String(shown?.values['details'])).toContain('@closed: ربات مدیر کانال نیست');
    expect(String(shown?.values['details'])).not.toContain('@ok_channel');
  });

  it('with two causes, the one that needs an operator leads', async () => {
    const { event, shown } = await alertFor({
      '@slow': { kind: 'UNKNOWN', code: 'telegram.rate_limited' },
      '@wrong': { kind: 'UNKNOWN', code: 'telegram.rejected.400', cause: 'CHAT_NOT_FOUND' },
    });
    expect(event?.message).toContain('Check the channel id or handle');
    expect(String(shown?.values['details']).split('\n')).toHaveLength(3);
  });

  it('a customer who is simply not a member raises nothing and is still asked to join', async () => {
    const { missing, event } = await alertFor({ '@required': { kind: 'NOT_MEMBER' } });
    expect(missing).toHaveLength(1);
    expect(event).toBeUndefined();
  });
});
