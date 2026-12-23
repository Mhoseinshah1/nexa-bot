import { randomInt } from 'node:crypto';
import {
  CAMPAIGN_LINKS_MAX,
  CAMPAIGN_START_PREFIX,
  COMMERCE_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  createCampaignLinkRequestSchema,
  errors,
  reportRangeQuerySchema,
  saveGrowthSettingsRequestSchema,
  setCampaignLinkRequestSchema,
  type ActorContext,
  type CampaignLink,
  type CampaignLinkList,
  type GrowthReport,
  type GrowthSettings,
  type IdGenerator,
  type IdempotencyStore,
  type PermissionKey,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ReportAccess } from '../../reporting/application/report-access.js';
import type { ReportPeriodResolver } from '../../reporting/application/ports.js';
import type { ReportingServiceDeps } from '../../reporting/application/reporting.service.js';
import type { CampaignLinkRecord, GrowthRepository } from './ports.js';

const VIEW: PermissionKey = 'reports.view';
const EDIT: PermissionKey = 'settings.edit';
const DAY_MS = 86_400_000;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** W09, W10, W11 as their owner uses them. Every read and write is the owner's alone. */
export class GrowthService {
  constructor(
    private readonly deps: AuthorizedMutationDeps & {
      readonly repository: GrowthRepository;
      readonly access: Pick<ReportAccess, 'authorize' | 'requireOwner'>;
      readonly periods: Pick<ReportPeriodResolver, 'resolve'>;
      readonly presentation: Pick<ReportingServiceDeps['presentation'], 'presentationFor'>;
      readonly miniApp: { enabled(scope: TenantContext): Promise<boolean> };
      readonly idempotency: IdempotencyStore;
      readonly scopeActivity: ScopeActivityReader;
      readonly ids: IdGenerator;
    },
  ) {}

  async settings(scope: TenantContext, actor: ActorContext): Promise<GrowthSettings> {
    await this.deps.access.authorize(scope, actor, VIEW);
    return this.deps.repository.settings(scope);
  }

  async saveSettings(
    scope: TenantContext,
    actor: ActorContext,
    body: unknown,
  ): Promise<GrowthSettings> {
    const { idempotencyKey, version, ...input } = saveGrowthSettingsRequestSchema.parse(body);
    return this.write(
      scope,
      actor,
      { action: 'growth.settings', entityType: 'GrowthSettings', entityId: null },
      idempotencyKey,
      { version, ...input },
      async (tx) => {
        const now = this.deps.clock.now();
        const before = await this.deps.repository.settings(scope, tx);
        const since = (on: boolean, was: string | null) => (on ? (was ?? now.toISOString()) : null);
        const after: GrowthSettings = {
          ...input,
          version: version + 1,
          funnelCollectingSince: since(input.funnelEnabled, before.funnelCollectingSince),
          attributionCollectingSince: since(
            input.attributionEnabled,
            before.attributionCollectingSince,
          ),
        };
        if (!(await this.deps.repository.saveSettings(scope, after, version, now, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'These settings have changed since they were read.',
          );
        }
        return { result: after, entityId: scope.tenantId, before, after };
      },
    );
  }

  async links(scope: TenantContext, actor: ActorContext): Promise<CampaignLinkList> {
    await this.deps.access.authorize(scope, actor, VIEW);
    return { links: await this.views(scope, await this.deps.repository.links(scope)) };
  }

  async createLink(
    scope: TenantContext,
    actor: ActorContext,
    body: unknown,
  ): Promise<CampaignLink> {
    const { idempotencyKey, ...input } = createCampaignLinkRequestSchema.parse(body);
    return this.write(
      scope,
      actor,
      { action: 'campaign_link.create', entityType: 'CampaignLink', entityId: null },
      idempotencyKey,
      input,
      async (tx) => {
        const { repository, ids, clock } = this.deps;
        if (!(await repository.botExists(scope, input.botInstanceId, tx))) throw notFound();
        if ((await repository.links(scope, tx)).length >= CAMPAIGN_LINKS_MAX) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'Use one of the existing links instead of adding another.',
          );
        }
        const id = ids.uuid();
        const code = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(
          '',
        );
        await repository.insertLink(
          scope,
          { ...input, id, code, active: true, createdAt: clock.now(), adminId: String(actor.id) },
          tx,
        );
        return this.linkResult(scope, id, null, tx);
      },
    );
  }

  async setLink(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    body: unknown,
  ): Promise<CampaignLink> {
    const { idempotencyKey, active } = setCampaignLinkRequestSchema.parse(body);
    return this.write(
      scope,
      actor,
      { action: 'campaign_link.update', entityType: 'CampaignLink', entityId: id },
      idempotencyKey,
      { id, active },
      async (tx) => {
        const before = (await this.deps.repository.links(scope, tx)).find((one) => one.id === id);
        if (before === undefined) throw notFound();
        await this.deps.repository.setLinkActive(scope, id, active, tx);
        return this.linkResult(scope, id, { active: before.active }, tx);
      },
    );
  }

  async report(scope: TenantContext, actor: ActorContext, query: unknown): Promise<GrowthReport> {
    await this.deps.access.authorize(scope, actor, VIEW);
    const { range, from: first, to: last } = reportRangeQuerySchema.parse(query);
    const { repository, clock } = this.deps;
    const settings = await repository.settings(scope);
    const { current } = this.deps.periods.resolve(
      {
        range,
        ...(first === undefined ? {} : { from: first }),
        ...(last === undefined ? {} : { to: last }),
      },
      clock.now(),
      await this.deps.presentation.presentationFor(scope),
    );
    const { start: asked, effectiveEnd: to } = current;
    const { funnelCollectingSince: since, retentionDays } = settings;
    /*
     * Orders are older than the observations. Counting them over a longer time than the stages
     * before them would show a shop that sold to people who never came in.
     */
    const from =
      since === null || retentionDays === null
        ? null
        : new Date(
            Math.max(
              asked.getTime(),
              Date.parse(since),
              clock.now().getTime() - retentionDays * DAY_MS,
            ),
          );
    const observed = from !== null && from < to;
    const [stages, campaigns] = await Promise.all([
      observed ? repository.stages(scope, from, to) : [],
      repository.campaigns(scope, asked, to),
    ]);
    return {
      funnel: {
        from: observed ? from.toISOString() : null,
        to: observed ? to.toISOString() : null,
        collectingSince: since,
        stages: [...stages],
      },
      campaigns: {
        model: 'LAST_TOUCH',
        windowHours: settings.attributionWindowHours,
        collectingSince: settings.attributionCollectingSince,
        incremental: 'NOT_MEASURED',
        links: campaigns.map((one) => ({ ...one, revenue: [...one.revenue] })),
      },
    };
  }

  private async linkResult(
    scope: TenantContext,
    id: string,
    before: Record<string, unknown> | null,
    tx: TransactionScope,
  ) {
    const row = (await this.deps.repository.links(scope, tx)).filter((one) => one.id === id);
    const [link] = await this.views(scope, row);
    if (link === undefined) throw notFound();
    return { result: link, entityId: id, before, after: { name: link.name, active: link.active } };
  }

  private async views(
    scope: TenantContext,
    rows: readonly CampaignLinkRecord[],
  ): Promise<CampaignLink[]> {
    const miniApp = await this.deps.miniApp.enabled(scope);
    return rows.map(({ code, botUsername, createdAt, ...row }) => {
      const url = (parameter: string) =>
        `https://t.me/${botUsername}?${parameter}=${CAMPAIGN_START_PREFIX}${code}`;
      return {
        ...row,
        createdAt: createdAt.toISOString(),
        telegramUrl: botUsername === '' ? null : url('start'),
        miniAppUrl: botUsername === '' || !miniApp ? null : url('startapp'),
      };
    });
  }

  private async write<T extends object>(
    scope: TenantContext,
    actor: ActorContext,
    denial: { action: string; entityType: string; entityId: string | null },
    idempotencyKey: string,
    request: object,
    change: (tx: TransactionScope) => Promise<{
      result: T;
      entityId: string;
      before: object | null;
      after: object;
    }>,
  ): Promise<T> {
    const { idempotency, audit } = this.deps;
    const key = `${denial.action}:${actor.id}:${idempotencyKey}`;
    const hash = hashRequest(request);
    try {
      return await runAuthorizedMutation(this.deps, scope, actor, EDIT, denial, async (tx) => {
        await this.deps.guard.check(scope, actor, VIEW, tx);
        await this.deps.access.requireOwner(scope, actor, EDIT, tx);
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.notFound(
            PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
            'This scope is not accepting work.',
          );
        }
        const replay = await idempotency.find<T>(scope, 'WEB', key, hash, tx);
        if (replay !== null) return replay.result;
        const { result, entityId, before, after } = await change(tx);
        await audit.record(
          scope,
          actor,
          {
            action: denial.action,
            entityType: denial.entityType,
            entityId,
            before: before as Record<string, unknown> | null,
            after: after as Record<string, unknown>,
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
        return result;
      });
    } catch (error) {
      // The mutation helper already records EDIT denials, including the owner-role check.
      await recordMutationDenial(this.deps, scope, actor, VIEW, denial, error);
      throw error;
    }
  }
}

function notFound() {
  return errors.notFound(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'There is no such link or bot.',
  );
}
