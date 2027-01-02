import {
  INCIDENT_ERROR_CODES,
  INCIDENT_SNOOZE_MINUTES,
  SUPPORT_OPS_SETTING_KEYS,
  errors,
  incidentOpsCode,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type IdGenerator,
  type OperationalEventRecorder,
  type TenantContext,
} from '@nexa/contracts';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import {
  INCIDENTS_MANAGE,
  INCIDENT_SCHEDULER_PERMISSION,
  type IncidentService,
} from '../../../platform/incidents/application/incident.service.js';
import type { DrizzleIncidentRepository } from '../../../platform/incidents/infrastructure/drizzle-incident.repository.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { SettingsResolver } from '../../settings/application/settings-resolver.js';
import type { DrizzleSupportOpsRepository } from '../infrastructure/drizzle-support-ops.repository.js';

const DAY = 24 * 3600_000;

/**
 * Reminds staff that an open incident is past its review time. A reminder never closes,
 * edits or confirms the incident, and writes only its own row, so the 24-hour rule for
 * records without a deadline is judged by the incident and never by the reminder.
 */
export class IncidentReminderService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly repository: DrizzleSupportOpsRepository;
      readonly incidents: Pick<IncidentService, 'update'>;
      readonly incidentRepository: Pick<DrizzleIncidentRepository, 'find'>;
      readonly scopeActivity: ScopeActivityReader;
      readonly settings: Pick<SettingsResolver, 'valueOf'>;
      readonly opsLog: OperationalEventRecorder;
      readonly ids: IdGenerator;
    },
  ) {}

  /** One scheduler pass: one operations event, and so one notification, per due time. */
  async remindDue(scope: TenantContext): Promise<number> {
    const now = this.deps.clock.now();
    const due = await this.deps.repository.dueReminders(scope, now);
    if (!due.length) return 0;
    const actor = systemJobActor('incident-reminder', this.deps.ids.uuid() as CorrelationId);
    if (!(await this.deps.guard.has(scope, actor, INCIDENT_SCHEDULER_PERMISSION))) return 0;
    const digest = await this.deps.settings.valueOf<boolean>(
      scope,
      SUPPORT_OPS_SETTING_KEYS.overdueDigest,
    );
    let sent = 0;
    for (const row of due) {
      const done = await this.deps.uow.run(scope, async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
        await this.deps.repository.lockRules(scope, tx);
        const incident = await this.deps.incidentRepository.find(scope, row.id, tx);
        if (incident?.status !== 'ACTIVE' || incident.version !== row.version) return false;
        // Two workers, one reminder: the row is read again under the store's lock.
        const known = await this.deps.repository.reminder(scope, row.id, tx);
        const same = known !== null && known.deadlineAt.getTime() === row.deadline.getTime();
        const at = same ? known.nextAt : row.deadline;
        if (at > now) return false;
        await this.deps.repository.saveReminder(
          scope,
          {
            incidentId: row.id,
            deadlineAt: row.deadline,
            nextAt: new Date(now.getTime() + DAY),
            notifiedFor: at,
            now,
          },
          tx,
        );
        await this.deps.opsLog.record(
          scope,
          {
            code: incidentOpsCode(row.kind, 'review_due'),
            severity: 'WARN',
            message: `"${row.title}" is still open and past its review time. Confirm it, resolve it, edit it or snooze the reminder.`,
            context: {
              incidentId: row.id,
              dueAt: at.toISOString(),
              repeat: same,
            },
          },
          tx,
        );
        return true;
      });
      if (done) sent += 1;
    }
    // Every open incident past its time, once a day, beside the reminder of each one.
    if (sent && digest) {
      const overdue = await this.deps.repository.overdueCount(scope, now);
      await this.deps.opsLog.record(scope, {
        code: incidentOpsCode('INCIDENT', 'review_digest'),
        severity: 'WARN',
        message: `${String(overdue)} open incident(s) are past their review time.`,
        context: { overdue },
        dedupeKey: `incident-digest:${now.toISOString().slice(0, 10)}`,
      });
    }
    return sent;
  }

  /**
   * «هنوز برقرار است» confirms the incident and sets its next review. «بعداً بررسی می‌کنم» moves
   * the next reminder only: the incident stays unconfirmed for customers.
   */
  async review(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly idempotencyKey: string;
      readonly expectedVersion: number;
      readonly action: 'STILL_ACTIVE' | 'SNOOZE';
      readonly minutes?: number | undefined;
      readonly at?: Date;
    },
  ): Promise<string> {
    await this.deps.guard.check(scope, actor, INCIDENTS_MANAGE);
    const incident = await this.deps.incidentRepository.find(scope, id);
    if (!incident)
      throw errors.notFound(INCIDENT_ERROR_CODES.NOT_FOUND, 'The incident does not exist.');
    const now = input.at ?? this.deps.clock.now();
    if (input.action === 'STILL_ACTIVE') {
      const minutes = Math.min(24 * 60, Math.max(5, input.minutes ?? 60));
      await this.deps.incidents.update(scope, actor, id, {
        kind: incident.kind,
        severity: incident.severity,
        title: incident.title,
        description: incident.description,
        customerMessage: incident.customerMessage,
        stopSales: incident.stopSales,
        adminBanner: incident.adminBanner,
        targets: incident.targets,
        scheduledStartAt: null,
        scheduledEndAt:
          incident.scheduledEndAt && incident.scheduledEndAt > now
            ? incident.scheduledEndAt.toISOString()
            : null,
        supportAudience: {
          ...(incident.supportAudience ?? {
            countries: [],
            networks: [],
            apps: [],
            platform: null,
          }),
          confirmedAt: now.toISOString(),
          reviewAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
        },
        idempotencyKey: input.idempotencyKey,
        expectedVersion: input.expectedVersion,
      });
      return incident.title;
    }
    const minutes = input.minutes ?? 60;
    if (!(INCIDENT_SNOOZE_MINUTES as readonly number[]).includes(minutes))
      throw errors.validation(
        'support_ops.snooze_invalid',
        'Choose 30 minutes, one or three hours.',
      );
    await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      INCIDENTS_MANAGE,
      { action: 'incident.review_snooze', entityType: 'Incident', entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx)))
          throw errors.conflict('incident.scope_stopped', 'This store has stopped accepting work.');
        await this.deps.repository.lockRules(scope, tx);
        const row = await this.deps.incidentRepository.find(scope, id, tx);
        if (!row || row.status !== 'ACTIVE' || row.version !== input.expectedVersion)
          throw errors.conflict(INCIDENT_ERROR_CODES.VERSION_CONFLICT, 'The incident changed.');
        const known = await this.deps.repository.reminder(scope, id, tx);
        const deadline = (await this.deps.repository.deadlineOf(scope, id, tx)) ?? now;
        const nextAt = new Date(now.getTime() + minutes * 60_000);
        await this.deps.repository.saveReminder(
          scope,
          { incidentId: id, deadlineAt: deadline, nextAt, notifiedFor: null, now },
          tx,
        );
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'incident.review_snooze',
            entityType: 'Incident',
            entityId: id,
            before: { nextAt: known?.nextAt.toISOString() ?? null },
            after: { nextAt: nextAt.toISOString(), minutes },
            result: 'SUCCESS',
          },
          tx,
        );
      },
    );
    return incident.title;
  }
}
