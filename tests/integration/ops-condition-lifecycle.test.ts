import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ActorContext } from '@nexa/contracts';
import type { RecordingTransport } from '../../apps/api/src/modules/control/notifications/infrastructure/recording-transport';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * OPS-07: what the operations group is told about ONE condition over its life.
 *
 * Every occurrence is recorded and counted as before; these are about the messages. Two real
 * reports: alerts that arrived after the recovery that closed them, and a pair of messages for
 * every single lost Telegram request.
 */
describe('the messages of one operational condition', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let transport: RecordingTransport;

  beforeEach(async () => {
    ctx ??= await createTestContext({ NOTIFICATION_TRANSPORT: 'recording' });
    await ctx.reset();
    transport = ctx.container.notificationTransport as RecordingTransport;
    transport.reset();
    ctx.container.notificationDispatcher.setRateLimitScope(tenantA);
    ctx.container.notificationDispatcher.resetRateWindow();
    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner', roleKeys: ['owner'] }),
    );
    for (const scope of [tenantA, tenantB]) {
      const actor =
        scope === tenantA
          ? owner
          : adminActorFor(
              await createAdmin(ctx.container, tenantB, {
                username: 'owner-b',
                roleKeys: ['owner'],
              }),
            );
      await ctx.container.settingsService.set(scope, actor, {
        key: 'ops.notifications.telegram_chat_id',
        value: '-100999',
        expectedVersion: null,
        idempotencyKey: `chat-${scope.tenantId}`,
      });
      await ctx.container.featureFlags.set(scope, actor, {
        key: 'ops_notifications',
        enabled: true,
        expectedVersion: null,
        idempotencyKey: `flag-${scope.tenantId}`,
        confirmKey: 'ops_notifications',
        reason: 'Lifecycle tests.',
      });
    }
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const FLAPS = 'telegram.customer_send_failed';
  const OK = 'telegram.customer_send_ok';
  const fail = (code = FLAPS, subject = 'bot-1', scope = tenantA) =>
    ctx.container.opsLog.record(scope, {
      code,
      severity: 'ERROR',
      message: 'synthetic failure',
      dedupeKey: `${code}:${subject}`,
    });
  const recover = (code = FLAPS, ok = OK, subject = 'bot-1', scope = tenantA) =>
    ctx.container.opsLog.record(scope, {
      code: ok,
      severity: 'INFO',
      message: 'synthetic recovery',
      recoversCode: code,
      recoversDedupeKey: `${code}:${subject}`,
    });
  const sql = async (text: string, params: unknown[] = []) =>
    (await ctx.container.database.withClient((client) => client.query(text, params))).rows;
  const tick = () => ctx.container.notificationDispatcher.tick();
  /** The code on the technical line of each message, in the order they were sent. */
  const told = () =>
    transport.messages.map((message) => /🔧 ([a-z_.]+)/u.exec(message.text)?.[1] ?? message.text);
  /** The time a held or backed-off message was waiting for has come. */
  const later = () =>
    sql(`UPDATE notifications SET next_attempt_at = now() - interval '1 second'
          WHERE status = 'PENDING'`);

  it('never tells a recovery before the failure it recovers from', async () => {
    await fail('panel.unreachable');
    transport.failNextWith({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      errorMessage: 'synthetic',
    });
    await tick();
    transport.reset();
    // The failure's message is backing off; the recovery is queued and due at once.
    await recover('panel.unreachable', 'panel.reachable');
    expect((await tick()).claimed).toBe(0);
    expect(told()).toEqual([]);
    await later();
    await tick();
    await tick();
    expect(told()).toEqual(['panel.unreachable', 'panel.reachable']);
  });

  it('an undeliverable failure message does not hold its recovery for ever', async () => {
    await fail('panel.unreachable');
    transport.failNextWith({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
      errorMessage: 'synthetic',
    });
    await tick();
    transport.reset();
    await recover('panel.unreachable', 'panel.reachable');
    await tick();
    expect(told()).toEqual(['panel.reachable']);
  });

  it('holds back only the same condition: another subject and another tenant go out', async () => {
    await fail('panel.unreachable', 'panel-1');
    transport.failNextWith({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      errorMessage: 'synthetic',
    });
    await tick();
    transport.reset();
    await recover('panel.unreachable', 'panel.reachable', 'panel-1');
    await fail('panel.unreachable', 'panel-2');
    await fail('panel.unreachable', 'panel-1', tenantB);
    expect((await tick()).sent).toBe(2);
    expect(told()).toEqual(['panel.unreachable', 'panel.unreachable']);
  });

  it('a flapping condition is one alert and, once it holds, one recovery; every occurrence counts', async () => {
    for (let i = 0; i < 6; i += 1) {
      await fail();
      await tick();
      await recover();
      await tick();
    }
    expect(told()).toEqual([FLAPS]);
    const [row] = await sql(
      'SELECT occurrence_count, resolved_at FROM operational_events WHERE code = $1',
      [FLAPS],
    );
    expect(row).toMatchObject({ occurrence_count: 6 });
    expect(row?.['resolved_at']).not.toBeNull();
    // Six recoveries recorded as evidence, one of them still to be told.
    expect(await sql('SELECT 1 FROM operational_events WHERE code = $1', [OK])).toHaveLength(6);
    const held = await sql(
      `SELECT next_attempt_at - created_at >= interval '9 minutes 59 seconds' AS waits
         FROM notifications WHERE status = 'PENDING'`,
    );
    expect(held).toEqual([{ waits: true }]);
    await later();
    await tick();
    expect(told()).toEqual([FLAPS, OK]);
  });

  it('the group is never left believing in a recovery that did not last', async () => {
    await fail();
    await recover();
    await tick();
    await later();
    await tick();
    expect(told()).toEqual([FLAPS, OK]);
    // The recovery WAS told, so the return is news, at once.
    await fail();
    await tick();
    expect(told()).toEqual([FLAPS, OK, FLAPS]);
  });

  it('announces a returning condition when its original alert failed to send', async () => {
    await fail();
    transport.failNextWith({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
      errorMessage: 'synthetic',
    });
    expect((await tick()).sent).toBe(0);
    expect(await sql('SELECT status FROM notifications')).toEqual([{ status: 'FAILED' }]);
    transport.reset();

    await recover();
    await fail();
    expect((await tick()).sent).toBe(1);
    expect(told()).toEqual([FLAPS]);
  });

  it('ignores alerts from before the group received a recovery', async () => {
    await fail();
    await tick();
    await recover();
    await later();
    await tick();
    expect(told()).toEqual([FLAPS, OK]);
    transport.reset();

    await fail();
    transport.failNextWith({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
      errorMessage: 'synthetic',
    });
    expect((await tick()).sent).toBe(0);
    transport.reset();

    await recover();
    await fail();
    expect((await tick()).sent).toBe(1);
    expect(told()).toEqual([FLAPS]);
  });

  it('announces a returning condition when the original alert fails after reopening', async () => {
    await fail();
    await recover();
    await fail();
    transport.failNextWith({
      outcome: 'FAILED_PERMANENT',
      errorCode: 'telegram.rejected.400',
      errorMessage: 'synthetic',
    });
    expect((await tick()).sent).toBe(0);
    transport.reset();

    expect((await tick()).sent).toBe(1);
    expect(told()).toEqual([FLAPS]);
  });

  it('a condition that keeps flapping is said again after the reminder interval', async () => {
    await fail();
    await tick();
    await sql(`UPDATE notifications SET created_at = created_at - interval '7 hours'`);
    await recover();
    await sql(
      `UPDATE notifications SET created_at = created_at - interval '7 hours' WHERE status = 'PENDING'`,
    );
    await fail();
    await tick();
    expect(told()).toEqual([FLAPS, FLAPS]);
  });

  it('one bot’s flapping does not absorb another bot’s failure', async () => {
    await fail(FLAPS, 'bot-1');
    await recover(FLAPS, OK, 'bot-1');
    await fail(FLAPS, 'bot-2');
    await tick();
    expect(told()).toEqual([FLAPS, FLAPS]);
    // bot-1's recovery is still held and still its own.
    expect(
      await sql(`SELECT 1 FROM notifications WHERE payload ->> '__held' = 'true'`),
    ).toHaveLength(1);
  });

  it('a CRITICAL alert is not held behind a backlog under the per-minute ceiling', async () => {
    for (let i = 0; i < 60; i += 1) await fail('panel.unreachable', `panel-${String(i)}`);
    await ctx.container.opsLog.record(tenantA, {
      code: 'backup.synthetic_critical',
      severity: 'CRITICAL',
      message: 'synthetic',
      dedupeKey: 'backup.synthetic_critical',
    });
    await tick();
    expect(told()[0]).toBe('backup.synthetic_critical');
    // And the backlog still moves in its own order behind it.
    expect(
      told()
        .slice(1)
        .every((code) => code === 'panel.unreachable'),
    ).toBe(true);
    expect(told().length).toBeGreaterThan(1);
  });

  it('prints the whole explanation, not its first 120 characters', async () => {
    const remedy =
      'The bot could not check membership of a required channel; the channel is not being ' +
      'enforced. Make the bot an administrator of the channel, and check its id or handle.';
    await ctx.container.opsLog.record(tenantA, {
      code: 'channels.membership_unavailable',
      severity: 'WARN',
      message: remedy,
      dedupeKey: 'channels.membership_unavailable:bot-1',
    });
    await tick();
    expect(transport.messages[0]?.text).toContain('check its id or handle.');
    expect(transport.messages[0]?.text).not.toContain('__');
  });
});
