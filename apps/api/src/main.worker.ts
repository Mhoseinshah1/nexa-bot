import 'reflect-metadata';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { isNexaError } from '@nexa/contracts';
import {
  loopStallReporterFor,
  resolveInstallationTenant,
  startProcessRestartWatch,
} from './bootstrap.js';
import { createContainer } from './container.js';
import { loadConfig } from './infrastructure/config/load-config.js';
import { startHeartbeat } from './infrastructure/lifecycle/heartbeat.js';
import {
  stalledLoops,
  workerHealthVerdict,
  type LoopHealth,
} from './infrastructure/lifecycle/loop-health.js';
import { createShutdownCoordinator } from './infrastructure/lifecycle/shutdown.js';
import { installProcessBackstop } from './infrastructure/lifecycle/process-backstop.js';
import { loopStatusesForReporting } from './modules/platform/opslog/application/loop-stall-reporter.js';

/**
 * Process role: `worker`.
 *
 * Runs the outbox relay, the retention sweeps, the notification dispatcher and
 * the scheduled backup. Provisioning, reporting projections and broadcasts join
 * them in later phases. Same image, same module graph, different entrypoint —
 * so splitting per-queue deployments later is a config change, not a rewrite.
 *
 * Shutdown is graceful: the relay stops claiming new work and the current batch
 * either completes or is left unpublished for the next process to redeliver.
 * An outbox message is never lost, only ever redelivered.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const container = createContainer(config, 'worker');
  // A dropped promise is logged and survived; an uncaught exception is logged and exits.
  installProcessBackstop({
    role: 'worker',
    logger: container.logger,
    exit: (code) => process.exit(code),
  });
  // The worker needs the installation's tenant for the same reason the API does,
  // and for one more: the notification dispatcher runs for the installation
  // while its rate ceiling is a tenant setting.
  await resolveInstallationTenant(container);
  // R11 A3: a role that is restarted over and over is reported once (see ProcessRestartWatch).
  const restartWatch = await startProcessRestartWatch(container, 'worker');

  // The same coordinator as the API. The worker's own boolean guard was the
  // better half of the two and still had no deadline; one policy is easier to
  // reason about than two that differ in which failure they survive.
  // The signal the container's health check reads. Written only after a real
  // round trip to the database, so "healthy" means the worker can do its job,
  // not merely that its process exists. Stopped first on shutdown, so a worker
  // that is draining is not reported as alive after it has stopped taking
  // work.
  // FIX-05: a stalled loop is also an operational condition, opened and closed here.
  const loopStalls = loopStallReporterFor(container, 'worker');
  const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  eventLoopDelay.enable();
  let observedSince = performance.now();
  const takePressure = (probeStarted: number) => {
    const now = performance.now();
    const pool = container.database.pool;
    const sample = {
      windowMs: Math.round(now - observedSince),
      databaseProbeMs: Math.round(now - probeStarted),
      eventLoopMaxMs: Math.round(eventLoopDelay.max / 1e6),
      pool: container.database.checkoutPressure?.take(
        Math.max(0, pool.waitingCount - pool.idleCount),
      ),
    };
    observedSince = now;
    eventLoopDelay.reset();
    return sample;
  };
  // Phase 6A PR-2: set once every loop below has been started (`workerHealthVerdict`).
  let loopsStarted = false;
  const heartbeat = startHeartbeat({
    path: config.WORKER_HEARTBEAT_PATH,
    intervalMs: config.WORKER_HEARTBEAT_INTERVAL_MS,
    // R12 F2: N missed beats and the role leaves, so Docker restarts it (liveness-watchdog.ts).
    exitAfterMissed: config.HEARTBEAT_EXIT_AFTER_MISSED,
    role: 'worker',
    now: () => container.clock.now().getTime(),
    logger: container.logger,
    check: async () => {
      const probeStarted = performance.now();
      try {
        await container.database.withClient((client) => client.query('SELECT 1'), {
          deadlineAt: Date.now() + config.WORKER_HEARTBEAT_INTERVAL_MS,
        });
      } catch {
        container.logger.warn(takePressure(probeStarted), 'worker database heartbeat probe failed');
        return false;
      }
      const pressure = takePressure(probeStarted);
      if (
        pressure.databaseProbeMs >= 250 ||
        pressure.eventLoopMaxMs >= 100 ||
        (pressure.pool?.maxCheckoutMs ?? 0) >= 250 ||
        (pressure.pool?.checkoutFailures ?? 0) > 0
      ) {
        container.logger.warn(pressure, 'worker resource contention');
      }
      // "The process exists" is not the claim this file is making, and until
      // now it very nearly was: a database round trip plus the backup
      // scheduler, while the three loops that do most of this role's work —
      // the relay, the two sweepers and the dispatcher — were invisible to it.
      //
      // Each is consulted only when it is actually running, so a disabled
      // relay or dispatcher is not reported as a broken one. The sweepers have
      // no flag; they always run.
      //
      // The dispatcher is the one that matters most. It drains the queue by
      // which this installation reports anything being wrong, so a dispatcher
      // that is alive and achieving nothing means the system has lost its
      // ability to say it is broken — and the only symptom is silence, which
      // looks exactly like nothing being wrong.
      //
      // The aggregation is `stalledLoops`, in its own file, because as a closure
      // here it could not be called by any test: replacing its `filter` with an
      // empty array — a worker that reports healthy whatever its loops are
      // doing — left the whole suite green.
      const now = container.clock.now().getTime();
      const loopsAt = (at: number): readonly LoopHealth[] => [
        ['relay', config.OUTBOX_RELAY_ENABLED, () => container.relay.isFresh(at)],
        // No flag: the sweepers always run.
        ['throttle-sweeper', true, () => container.throttleSweeper.isFresh(at)],
        ['session-sweeper', true, () => container.sessionSweeper.isFresh(at)],
        // The backup run table's retention. No flag: it bounds a table that
        // gains rows from manual backups whether the schedule is on or not.
        ['backup-run-sweeper', true, () => container.backupRunSweeper.isFresh(at)],
        // The recovery request table's retention. No flag, for the same reason as
        // the line above: it bounds a table that gains rows whenever an operator
        // uploads an archive, which has nothing to do with any schedule.
        ['recovery-request-sweeper', true, () => container.recoveryRequestSweeper.isFresh(at)],
        ['outbox-retention-sweeper', true, () => container.outboxRetentionSweeper.isFresh(at)],
        // E1: the legacy-data compaction executor; idle (and fresh) unless one was requested.
        ['legacy-compaction-executor', true, () => container.legacyCompactionExecutor.isFresh(at)],
        [
          'idempotency-retention-sweeper',
          true,
          () => container.idempotencyRetentionSweeper.isFresh(at),
        ],
        // R11 B1: the notification centre's stored words. No flag: the text is kept whether
        // the centre is on or off, so its bound must run either way.
        [
          'notification-text-retention-sweeper',
          true,
          () => container.notificationTextRetentionSweeper.isFresh(at),
        ],
        // HF-A7: support's staged reply files. No flag: the bytes it clears count against the
        // tenant's staging bound, and a stalled sweep would refuse support's next file.
        ['ticket-reply-file-sweeper', true, () => container.ticketReplyFileSweeper.isFresh(at)],
        // Phase A2: direct-message files, for the same reason as the line above.
        ['direct-message-file-sweeper', true, () => container.directMessageFileSweeper.isFresh(at)],
        // The lane that closes an unpaid payment and the order it was against.
        // No flag: a payment nothing expires is the defect it exists to close, and an
        // installation that could switch it off would be one whose orders say they
        // are awaiting payment for ever. A pass that finds nothing still counts as
        // progress — see `PaymentExpiryLoop`, where "nothing was due" is the healthy
        // answer most of the time.
        ['payment-expiry', true, () => container.paymentExpiryLoop.isFresh(at)],
        // The external payment gateway lane (WP11A). No flag: an attempt nobody creates
        // or asks about is a customer who paid and was never credited, and silence is
        // exactly what a stalled lane looks like.
        ['gateway-payments', true, () => container.gatewayPaymentLoop.isFresh(at)],
        ['supplier-rehearsal', true, () => container.supplierRehearsalLoop.isFresh(at)],
        ['digital-gateway-payments', true, () => container.digitalGatewayPaymentLoop.isFresh(at)],
        [
          'digital-refund-reconciliation',
          true,
          () => container.digitalRefundReconciliationLoop.isFresh(at),
        ],
        // Package FX: the central exchange rate's refresh. No flag on the LOOP: a pass
        // reads the feature inside and does nothing while it is off, so a stalled lane is
        // visible whatever an operator has switched on. Its failure mode is a quote that
        // silently goes stale and then refuses every central-rate invoice.
        ['fx-refresh', true, () => container.fxRefreshLoop.isFresh(at)],
        // The lane that warns a customer before their service runs out of days or
        // traffic. No flag, and for the reason the two either side of it have none:
        // the alternative to warning them is finding out when it has already
        // happened, and an installation that could switch it off would be one whose
        // customers are told nothing until their configuration stops working. Its
        // failure mode is silence, so it is health-checked rather than trusted.
        ['service-reminders', true, () => container.serviceReminderLoop.isFresh(at)],
        // Round 4 PR-D: the nightly reports to the REPORTS topic. No flag on the loop: a
        // pass reads the lane's own flag and the report switches inside and does nothing
        // while they are off, so a stalled lane is visible whatever an operator switched.
        ['nightly-reports', true, () => container.nightlyReportLoop.isFresh(at)],
        ['support-session-outcomes', true, () => container.supportSessionOutcomeLoop.isFresh(at)],
        ['data-compaction', true, () => container.dataCompactionLoop.isFresh(at)],
        // WP-A9: pending-payment and wallet low-balance reminders. Always running — each
        // sweep reads its own flag inside its transaction and does nothing when it is off —
        // so a stalled loop is visible whatever an operator has switched on.
        ['customer-reminders', true, () => container.customerReminderLoop.isFresh(at)],
        // Round N, C1: the lane that starts and completes campaigns on their window. No flag:
        // a campaign that never reads ACTIVE or COMPLETED is an operator told the wrong
        // thing, and silence is what a stalled lane looks like. Its prices do not depend on
        // it (the rules carry their own window), which is why it is watched, not trusted.
        ['campaign-schedule', true, () => container.campaignScheduleLoop.isFresh(at)],
        // Telegram message-state retention. No flag: it bounds two tables every chat grows.
        [
          'telegram-message-retention',
          true,
          () => container.telegramMessageRetentionLoop.isFresh(at),
        ],
        // R10 D4: the gift-card sweep. No flag: an expired export must be purged whether or not
        // the feature is on now, because the plaintext codes inside it outlive the switch.
        ['gift-card-sweep', true, () => container.giftCardSweepLoop.isFresh(at)],
        // Round P: the command-menu sync lane. No flag: a menu nobody registers is a bot
        // whose customers type what they should be able to tap, and silence is what a
        // stalled lane looks like. The menu is a convenience, so it is watched, not trusted.
        ['bot-command-sync', true, () => container.botCommandSyncLoop.isFresh(at)],
        // The lane that tells a customer something they did not ask for. No flag, for
        // the same reason as the line above: before Phase 4H an operator's rejection and
        // the expiry sweep both happened while the customer was not looking and nothing
        // told them, and an installation that could switch this off would be one that
        // silently went back to that. Its failure mode is the dispatcher's — silence
        // that looks exactly like nothing being wrong — so it is health-checked rather
        // than trusted.
        ['customer-notifications', true, () => container.customerNotificationLoop.isFresh(at)],
        // TB2: the business outbound lane. A stalled one is an operator's reply that never
        // leaves, which looks exactly like nothing being wrong.
        ['business-outbound', true, () => container.businessOutboundLoop.isFresh(at)],
        // D5: and the watch that raises a stalled assistant role.
        ['support-assistant-watch', true, () => container.supportAssistantWatchLoop.isFresh(at)],
        // Phase 4 PR-2: the knowledge refresh. No flag on the loop: with the setting off a pass
        // reads one setting and does nothing, and still progresses.
        [
          'support-knowledge-refresh',
          true,
          () => container.supportKnowledgeRefreshLoop.isFresh(at),
        ],
        // Round N: the broadcast lane. No flag: a confirmed broadcast nobody sends is a
        // report that says "sending" for ever, and silence is what a stalled lane looks like.
        ['broadcasts', true, () => container.broadcastLoop.isFresh(at)],
        // Phase E3: scheduled maintenance windows start on time.
        ['incident-scheduler', true, () => container.incidentSchedulerLoop.isFresh(at)],
        // RickPanel tickets and the answers on their way back. With nothing opted in, a pass
        // reads one partial index per store and still progresses.
        ['rickpanel-support', true, () => container.rickpanelSupportLoop.isFresh(at)],
        // Round N: and the mass-operation lane, for the same reason.
        ['bulk-operations', true, () => container.bulkOperationLoop.isFresh(at)],
        // The administrators' receipt push (ADR-0031). No flag, for the customer lane's
        // reason: a receipt nobody is told about is a customer waiting on a reviewer who
        // does not know, and silence is exactly what a stalled lane looks like.
        ['receipt-review-push', true, () => container.receiptReviewPushLoop.isFresh(at)],
        // WP-A4: the operations log group's checks and topics. No flag, for the reason the
        // dispatcher below is watched: a group nobody checks is a group that silently stops
        // receiving the reports, and the symptom is silence.
        ['ops-group', true, () => container.opsGroupMaintainer.isFresh(at)],
        [
          'notification-dispatcher',
          config.NOTIFICATION_DISPATCH_ENABLED,
          () => container.notificationDispatcher.isFresh(at),
        ],
        // Always running since spec §13.2: whether a backup is TAKEN is a setting read on
        // every tick, so a stalled loop is visible whatever the schedule says. Fresh from
        // `start()` for one slack window, and an immediate first tick — so readiness no
        // longer waits on a first tick a whole `BACKUP_TICK_MS` away (spec §14).
        ['backup-scheduler', true, () => container.backupScheduler.isFresh(at)],
        // E5: archive retention, plaintext debris, disk space and the overdue alert. No
        // flag: the volume fills and the plaintext lingers whether the schedule is on or not.
        ['backup-housekeeping', true, () => container.backupHousekeeping.isFresh(at)],
        // Phase 6B PR-2: every hosted bot's scheduled and requested archives. No flag: each
        // bot's own schedule is a row, read on every pass.
        ['hosted-backups', true, () => container.hostedBackupLoop.isFresh(at)],
        // Phase 6B PR-3: the open data export; idle (and fresh) unless one was requested.
        ['data-export-runner', true, () => container.dataExportRunner.isFresh(at)],
        // Phase 6A PR-2: the owner's disk, memory and worker-lag alerts.
        ['capacity-monitor', true, () => container.capacityMonitorLoop.isFresh(at)],
      ];
      // Booting: not ready, alive, and nothing reported about loops that have not begun.
      if (!loopsStarted) {
        return workerHealthVerdict({ started: false, stalledNow: [], stalledBeyondAllowance: [] });
      }
      const loops = loopsAt(now);
      const stalled = stalledLoops(loops);
      // Not awaited, and it never throws: reporting must not slow or fail the heartbeat.
      // Every loop, disabled ones as not stalled, so switching one off closes its condition.
      void loopStalls.observe(loopStatusesForReporting(loops, stalled));
      if (stalled.length > 0) {
        // Named, because "the worker is unhealthy" sends an operator looking at
        // the whole process when one loop is the answer.
        container.logger.error({ stalled, pressure }, 'worker loops have stopped making progress');
        // R12 F2 (Codex P1 on #359): unhealthy, as before — but the liveness watchdog
        // exits the worker only when a loop has made no progress for its window PLUS
        // HEARTBEAT_LIVENESS_ALLOWANCE_MS. A loop tick progresses only when it completes,
        // so a long legitimate tick (a provider inquiry at its timeout, a slow Telegram
        // send batch) is stale for readiness long before it is hung. A backup in flight
        // is already fresh for as long as its lease heartbeats.
        return {
          healthy: false,
          alive: stalledLoops(loopsAt(now - config.HEARTBEAT_LIVENESS_ALLOWANCE_MS)).length === 0,
        };
      }
      return true;
    },
  });

  const { shutdown } = createShutdownCoordinator({
    name: 'worker',
    logger: container.logger,
    timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
    exit: (code) => process.exit(code),
    close: async () => {
      heartbeat.stop();
      eventLoopDelay.disable();
      // A clean stop is an operator's, not a crash: it must not count towards a storm.
      await restartWatch.stop();
      await container.shutdown();
    },
  });

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  if (config.OUTBOX_RELAY_ENABLED) {
    container.relay.start();
    container.logger.info(
      { pollIntervalMs: config.OUTBOX_RELAY_POLL_INTERVAL_MS },
      'outbox relay started',
    );
  } else {
    container.logger.warn({}, 'outbox relay is disabled; domain events will not be published');
  }

  // Housekeeping neither table does for itself. The throttle resets an expired
  // row only when that exact subject returns, so distinct usernames and
  // rotating addresses accumulate for good; sessions are only ever marked
  // revoked, never removed, so one valid credential signed in repeatedly grows
  // the table for the life of the installation.
  container.throttleSweeper.start();
  container.sessionSweeper.start();
  // And the backup run table's, whose policy is ADR-0027. Started here beside the
  // others rather than with the backup scheduler: the rows it bounds exist on an
  // installation with the schedule switched off too.
  container.backupRunSweeper.start();
  container.recoveryRequestSweeper.start();
  // E3: the outbox's published history and the interactive idempotency keys.
  container.outboxRetentionSweeper.start();
  container.idempotencyRetentionSweeper.start();
  // R11 B1: the words the notification centre keeps, after their retention.
  container.notificationTextRetentionSweeper.start();
  // HF-A7: and support's reply files Telegram never took, once they are past retention.
  container.ticketReplyFileSweeper.start();
  // Phase A2: and the direct-message files Telegram never took.
  container.directMessageFileSweeper.start();
  // And the payment/order expiry lane. OQ-4C-01's answer: until this release the
  // deadline a customer was shown was only ever a refusal, so a month-old order still
  // read as awaiting payment and an operator could not tell it from this morning's.
  container.paymentExpiryLoop.start();
  // And the external payment gateway lane (WP11A): creates provider invoices and asks the
  // provider what happened, outside every transaction, never while Telegram waits.
  container.gatewayPaymentLoop.start();
  // And the digital shop's own accounts, on a loop of their own: neither lane waits for the other.
  container.digitalGatewayPaymentLoop.start();
  container.digitalRefundReconciliationLoop.start();
  container.supplierRehearsalLoop.start();
  // Package FX: and the exchange-rate refresh, outside every transaction, primary then
  // fallback, under a lease so two replicas do not both dial.
  container.fxRefreshLoop.start();
  // And the reminder lane. Nothing here dials a panel: both halves read columns
  // `SYNC_USAGE` and the commercial actions already maintain.
  container.serviceReminderLoop.start();
  // Round 4 PR-D: and the nightly reports, from the ledger and the orders, at the configured
  // Tehran time.
  container.nightlyReportLoop.start();
  container.supportSessionOutcomeLoop.start();
  container.dataCompactionLoop.start();
  // WP-A9: and the reminders that are not about a service — a payment about to lapse, a
  // wallet below its threshold. Both only enqueue; the lane below sends.
  container.customerReminderLoop.start();
  // Round N, C1: and the campaign lane, which moves a campaign along its own window.
  container.campaignScheduleLoop.start();
  // And the retention of the Telegram messages edited in place (docs/telegram-retention.md):
  // presentation rows nothing live names any more, never business truth.
  container.telegramMessageRetentionLoop.start();
  // R10 D4: and the gift-card sweep — expired exports purged, old refused attempts deleted.
  container.giftCardSweepLoop.start();
  // Round P: and the command-menu sync lane — per bot, by digest, with back-off.
  container.botCommandSyncLoop.start();
  // And the customer notification lane. `docs/phase4h-audit.md` §1 measured what it
  // replaces: exactly one thing could be said to a customer who was not looking.
  container.customerNotificationLoop.start();
  // TB2: and the Telegram Business outbound lane (ADR-0033).
  container.businessOutboundLoop.start();
  // D5: and the watch over the `assistant` role, which no other signal covers: due AI work left
  // unclaimed raises `support.assistant.stalled`, and the assistant closes it once it runs.
  container.supportAssistantWatchLoop.start();
  // Phase 4 PR-2: and the automatic knowledge refresh (debounced 2 min + nightly), off until the
  // owner turns `support.knowledge.auto_refresh` on; it never messages a customer.
  container.supportKnowledgeRefreshLoop.start();
  // Round N: and the broadcast lane — frozen recipients, paced per bot, at most once.
  container.broadcastLoop.start();
  container.incidentSchedulerLoop.start();
  container.rickpanelSupportLoop.start();
  // And the mass-operation lane: one item, one transaction, exactly once.
  container.bulkOperationLoop.start();
  // And the administrators' receipt push: a new card-to-card receipt, to every Telegram
  // administrator who may decide it (WP10 follow-up §3, ADR-0031).
  container.receiptReviewPushLoop.start();
  // And the operations log group: checks a newly connected or broken group, creates the
  // topics Nexa owns in it, and retries the preserved reports once it is healthy (WP-A4).
  container.opsGroupMaintainer.start();

  // Notification delivery. A poller rather than an outbox consumer, because the
  // relay runs its consumers inside the claim transaction and a send must not
  // hold one open across a call to Telegram (ADR-0018).
  if (config.NOTIFICATION_DISPATCH_ENABLED) {
    container.notificationDispatcher.start();
    container.logger.info(
      {
        pollIntervalMs: config.NOTIFICATION_DISPATCH_INTERVAL_MS,
        transport: container.notificationTransport.kind,
      },
      'notification dispatcher started',
    );
  } else {
    container.logger.warn(
      {},
      'notification dispatcher is disabled; operational notifications will queue and not send',
    );
  }

  // The scheduled backup. In the worker rather than a role of its own: it is
  // one subprocess a day, it takes a database lock rather than an outbound
  // budget, and the monitor's separate role exists because unattended calls to
  // third-party panels are a different risk from anything here.
  //
  // Two replicas both running this is the normal case on a rolling update, and
  // is safe by construction: the lock is a partial unique index, so the second
  // one is told BUSY by PostgreSQL rather than by any agreement between them.
  //
  // ALWAYS started (spec §13.2). Whether it takes backups, and how often, is the
  // Web Admin's setting, read on every tick; BACKUP_SCHEDULE_ENABLED and
  // BACKUP_INTERVAL_MS are the default when the Web Admin has set nothing. A
  // worker booted with the environment saying "off" still starts backing up the
  // tick after an operator switches it on, with no restart.
  //
  // Round 8 (B1): FIRST, what a killed run left in its directory — the worker that ran it
  // may be the process this one replaces. Only terminal runs whose lease is stale and whose
  // files nobody has written for the lease window; never during a recovery. Awaited so the
  // first tick does not meet the disk the last run left full; a sweep that fails is logged
  // and the scheduler starts anyway.
  try {
    if (!(await container.recoveryQuiesced())) await container.backupOrphanSweep.sweep();
  } catch (error) {
    container.logger.error(
      { reason: error instanceof Error ? error.message : String(error) },
      'the start-up sweep of killed backup runs failed',
    );
  }
  container.backupScheduler.start();
  // And its housekeeping (E5): archive-file retention coherent with the run table's,
  // the plaintext an abandoned run or a killed CLI command left, and the disk-space
  // and overdue conditions. Asks the same quiesce predicate, and does nothing during
  // a recovery.
  container.backupHousekeeping.start();
  // Phase 6B PR-2: hosted-bot archives, one at a time through the heavy-job queue.
  container.hostedBackupLoop.start();
  // Phase 6B PR-3: the open data export's ZIPs, through the heavy-job queue.
  container.dataExportRunner.start();
  // E1: the owner's legacy-data compaction, once requested. Idle otherwise.
  container.legacyCompactionExecutor.start();
  // Phase 6A PR-2: the server's disk, memory and worker lag, for the owner's group only.
  container.capacityMonitorLoop.start();
  // Every loop has been started: from the next beat, a loop that is not fresh is stalled.
  loopsStarted = true;
  container.logger.info(
    {
      environmentDefault: {
        enabled: config.BACKUP_SCHEDULE_ENABLED,
        intervalMs: config.BACKUP_INTERVAL_MS,
      },
      tickMs: config.BACKUP_TICK_MS,
    },
    'backup scheduler started; the schedule is read from the backup settings on every tick',
  );

  container.logger.info({ env: config.NODE_ENV }, 'worker running');
}

main().catch((error: unknown) => {
  if (isNexaError(error) && error.kind === 'CONFIGURATION') {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
});
