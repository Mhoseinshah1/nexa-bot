import {
  asId,
  errors,
  LUCKY_WHEEL_ATTENTION_CODE,
  LUCKY_WHEEL_CHANCE_TOTAL,
  LUCKY_WHEEL_COOLDOWN_MS,
  LUCKY_WHEEL_SETTLED_CODE,
  PLATFORM_ERROR_CODES,
  systemJobActor,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type OperationalEventRecorder,
  type TenantContext,
  type UnitOfWork,
  type UserId,
} from '@nexa/contracts';
import { drawPrize, needsService } from '../domain/draw.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { OperationalConditionReader } from '../../../platform/opslog/application/ports.js';
import type { TelegramAdminService } from '../../../platform/identity/application/telegram-admin.service.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { DEFAULT_WHEEL } from './lucky-wheel-admin.service.js';
import type { LuckyWheelEconomicsService } from './lucky-wheel-economics.service.js';
import { recordTestDelivery } from './lucky-wheel-test-adapter.js';
import type {
  LiveWheelAward,
  TestWheelAward,
  WheelAward,
  WheelConfigRecord,
  WheelFulfillment,
  WheelStore,
} from './ports.js';

interface WheelTurn {
  readonly actor: ActorContext;
  readonly telegramUserId: string;
}
interface LiveTurn extends WheelTurn {
  readonly customerId: UserId;
}
type SpinResult<Award extends WheelAward = WheelAward> =
  | {
      /** `UNCLAIMED`: an earlier reward still waits for its service, so nothing was drawn. */
      readonly outcome: 'AWARD' | 'WAIT' | 'UNCLAIMED';
      readonly award: Award;
      /** The award of an earlier delivery of the same tap: it was already revealed or is about to be. */
      readonly replayed?: true;
    }
  /** `PAUSED`: a prize that could be drawn cannot be given just now. Nothing was spent. */
  | { readonly outcome: 'DENIED' | 'DISABLED' | 'TABLE_CHANGED' | 'PAUSED' };
type ForfeitResult<Award extends WheelAward = WheelAward> =
  /** `KEPT`: it is claimed, being delivered or with an operator, so there is nothing to give up. */
  | { readonly outcome: 'FORFEITED' | 'KEPT'; readonly award: Award }
  | { readonly outcome: 'DENIED' };
type SelectResult<Award extends WheelAward = WheelAward> =
  | { readonly outcome: 'AWARD' | 'INELIGIBLE'; readonly award: Award }
  | { readonly outcome: 'DENIED' };
type TurnAccess = { config: WheelConfigRecord; admin: ActorContext | null };

const DELIVERY_RECHECK_MS = 5_000;

export class LuckyWheelService {
  constructor(
    private readonly deps: {
      store: WheelStore;
      uow: UnitOfWork<TransactionScope>;
      guard: PermissionGuard;
      admins: Pick<TelegramAdminService, 'resolve'>;
      audit: AuditWriter;
      opsLog: OperationalEventRecorder;
      conditions: Pick<OperationalConditionReader, 'openConditions'>;
      outbox: OutboxWriter;
      clock: Clock;
      ids: IdGenerator;
      scopeActivity: ScopeActivityReader;
      fulfillment: WheelFulfillment;
      economics: Pick<LuckyWheelEconomicsService, 'paused'>;
      drawTicket: (exclusiveMax: number) => number;
      logger: { error(bindings: object, message: string): void };
    },
  ) {}

  async screen(scope: TenantContext, input: LiveTurn) {
    const access = await this.access(scope, input);
    if (access === null || !(await this.customerMatches(scope, input))) {
      return this.deny(scope, input, 'lucky_wheel.open');
    }
    const latest = await this.deps.store.latestLive(scope, input.customerId);
    const { config } = access;
    return {
      config,
      canTest: access.admin !== null,
      availableInMs: this.waitMs(latest),
      /** Opening the wheel leads back to a reward that is not claimed yet; it is never skipped. */
      unclaimed: await this.deps.store.unclaimedLive(scope, input.customerId),
      paused:
        config.enabled &&
        config.publishedVersion !== null &&
        (await this.deps.economics.paused(scope, config)).length > 0,
      points: access.config.showPoints
        ? await this.deps.store.points(scope, input.customerId)
        : null,
    };
  }

  async testScreen(scope: TenantContext, input: WheelTurn) {
    const admin = await this.admin(scope, input);
    if (admin === null) return this.deny(scope, input, 'lucky_wheel.test.open');
    return {
      config: (await this.deps.store.config(scope)) ?? DEFAULT_WHEEL,
      unclaimed: admin.id === null ? null : await this.deps.store.unclaimedTest(scope, admin.id),
    };
  }

  async liveAward(scope: TenantContext, input: LiveTurn, awardId: string) {
    if ((await this.access(scope, input)) === null || !(await this.customerMatches(scope, input))) {
      return this.deny(scope, input, 'lucky_wheel.read', awardId);
    }
    const award = await this.deps.store.liveById(scope, input.customerId, awardId);
    if (award === null) return this.deny(scope, input, 'lucky_wheel.read', awardId);
    const services =
      award.status === 'AWAITING_SERVICE'
        ? await this.deps.fulfillment.eligibleServices(scope, input.customerId, award.prize)
        : [];
    return {
      award,
      services,
      service:
        award.serviceId === null
          ? null
          : await this.deps.fulfillment.ownService(scope, input.customerId, award.serviceId),
      phase:
        award.status === 'DELIVERING'
          ? await this.deps.fulfillment.deliveryPhase(scope, award)
          : null,
    };
  }

  async testAward(scope: TenantContext, input: WheelTurn, awardId: string) {
    const admin = await this.admin(scope, input);
    if (admin?.id == null) return this.deny(scope, input, 'lucky_wheel.test.read', awardId);
    const award = await this.deps.store.testById(scope, admin.id, awardId);
    if (award === null) return this.deny(scope, input, 'lucky_wheel.test.read', awardId);
    return this.testFacts(scope, input, award);
  }

  /**
   * A simulated award as the customer's screens read a real one, over the administrator's OWN
   * customer account and its real services. Reading them is all a simulation does with them.
   */
  async testFacts(scope: TenantContext, input: WheelTurn, award: TestWheelAward) {
    const customerId = await this.deps.store.customerOf(scope, input.telegramUserId);
    return {
      award,
      services:
        customerId !== null && award.status === 'AWAITING_SERVICE' && award.scenario === null
          ? await this.deps.fulfillment.eligibleServices(scope, customerId, award.prize)
          : [],
      service:
        customerId === null || award.serviceId === null
          ? null
          : await this.deps.fulfillment.ownService(scope, customerId, award.serviceId),
      phase: award.status === 'DELIVERING' ? ('UNCERTAIN' as const) : null,
    };
  }

  async spin(
    scope: TenantContext,
    input: LiveTurn,
    version: number,
    token: string,
  ): Promise<SpinResult> {
    const result = await this.deps.uow.run<SpinResult<LiveWheelAward>>(scope, async (tx) => {
      await this.deps.guard.check(scope, input.actor, 'maintenance.run', tx);
      await this.assertActive(scope, tx);
      const access = await this.access(scope, input, tx);
      if (access === null) return { outcome: 'DENIED' };
      await this.deps.store.lock(scope, `live-spin:${input.customerId}`, tx);
      if (!(await this.customerMatches(scope, input, tx))) return { outcome: 'DENIED' };
      const replay = await this.deps.store.liveByToken(scope, input.customerId, token, tx);
      if (replay !== null) {
        return replay.publishedVersion === version
          ? { outcome: 'AWARD', award: replay, replayed: true }
          : { outcome: 'TABLE_CHANGED' };
      }
      const wait = await this.deps.store.waitReceipt(scope, input.customerId, token, tx);
      if (wait !== null) {
        if (wait.publishedVersion !== version) return { outcome: 'TABLE_CHANGED' };
        const award = await this.deps.store.liveByToken(
          scope,
          input.customerId,
          wait.awardToken,
          tx,
        );
        return award === null ? { outcome: 'TABLE_CHANGED' } : { outcome: 'WAIT', award };
      }
      const { config } = access;
      if (!config.enabled || config.publishedVersion === null) return { outcome: 'DISABLED' };
      if (config.publishedVersion !== version) return { outcome: 'TABLE_CHANGED' };
      const unclaimed = await this.deps.store.unclaimedLive(scope, input.customerId, tx);
      if (unclaimed !== null) return { outcome: 'UNCLAIMED', award: unclaimed };
      const latest = await this.deps.store.latestLive(scope, input.customerId, tx);
      if (latest !== null && this.waitMs(latest) > 0) {
        await this.deps.store.recordWait(
          scope,
          input.customerId,
          token,
          { publishedVersion: version, awardToken: latest.token },
          tx,
        );
        return { outcome: 'WAIT', award: latest };
      }
      // Before the draw, under the lock every promise is made under: no award, no cooldown, and
      // the tap itself stays good for when the wheel runs again.
      if ((await this.deps.economics.paused(scope, config, tx)).length > 0) {
        return { outcome: 'PAUSED' };
      }
      const award = await this.createLive(scope, input, config, token, tx);
      return { outcome: 'AWARD', award };
    });
    if (result.outcome === 'DENIED') await this.deny(scope, input, 'lucky_wheel.spin');
    if (result.outcome === 'AWARD' && result.award.status === 'DELIVERING') {
      return { ...result, award: await this.tryDeliver(scope, input.actor, result.award) };
    }
    return result;
  }

  async spinTest(
    scope: TenantContext,
    input: WheelTurn,
    version: number,
    token: string,
  ): Promise<SpinResult<TestWheelAward>> {
    const result = await this.deps.uow.run<SpinResult<TestWheelAward>>(scope, async (tx) => {
      const admin = await this.admin(scope, input, tx);
      if (admin?.id == null) return { outcome: 'DENIED' };
      await this.assertActive(scope, tx);
      const config = await this.deps.store.config(scope, tx, 'share');
      if (config?.publishedVersion == null) return { outcome: 'DISABLED' };
      await this.deps.store.lock(scope, `test-spin:${admin.id}`, tx);
      const replay = await this.deps.store.testByToken(scope, admin.id, token, tx);
      if (replay !== null) {
        return replay.publishedVersion === version
          ? { outcome: 'AWARD', award: replay, replayed: true }
          : { outcome: 'TABLE_CHANGED' };
      }
      if (version !== config.publishedVersion) return { outcome: 'TABLE_CHANGED' };
      const award = {
        ...this.newAward(config, token),
        adminId: admin.id,
        scenario: null,
      };
      const recorded: TestWheelAward =
        award.status === 'AWAITING_SERVICE'
          ? award
          : {
              ...award,
              status: 'DELIVERED',
            };
      await this.deps.store.insertTest(scope, recorded, tx);
      if (recorded.status === 'DELIVERED')
        await recordTestDelivery(this.deps.store, scope, recorded, award.createdAt, tx);
      await this.auditTest(scope, admin, null, recorded, tx);
      return { outcome: 'AWARD', award: recorded };
    });
    if (result.outcome === 'DENIED') await this.deny(scope, input, 'lucky_wheel.test.spin');
    return result;
  }

  async select(
    scope: TenantContext,
    input: LiveTurn,
    id: string,
    serviceId: string,
  ): Promise<SelectResult> {
    const result = await this.deps.uow.run<SelectResult<LiveWheelAward>>(scope, async (tx) => {
      await this.deps.guard.check(scope, input.actor, 'maintenance.run', tx);
      await this.assertActive(scope, tx);
      if ((await this.access(scope, input, tx)) === null) return { outcome: 'DENIED' };
      const award = await this.deps.store.liveById(scope, input.customerId, id, tx);
      if (award === null || !(await this.customerMatches(scope, input, tx)))
        return { outcome: 'DENIED' };
      if (award.status !== 'AWAITING_SERVICE') {
        return { outcome: award.serviceId === serviceId ? 'AWARD' : 'INELIGIBLE', award };
      }
      const refusal = await this.deps.fulfillment.serviceRefusal(
        scope,
        input.customerId,
        award.prize,
        serviceId,
        tx,
      );
      if (refusal !== null) return { outcome: 'INELIGIBLE', award };
      const selected: LiveWheelAward = { ...award, serviceId, status: 'DELIVERING' };
      await this.update(scope, input.actor, award, selected, tx);
      return { outcome: 'AWARD', award: selected };
    });
    if (result.outcome === 'DENIED' || result.outcome === 'INELIGIBLE') {
      await this.deny(scope, input, 'lucky_wheel.choose', id);
    }
    if (result.outcome === 'AWARD' && result.award.status === 'DELIVERING') {
      return { outcome: 'AWARD', award: await this.tryDeliver(scope, input.actor, result.award) };
    }
    return result;
  }

  async selectTest(
    scope: TenantContext,
    input: WheelTurn,
    id: string,
    serviceId: string,
  ): Promise<SelectResult<TestWheelAward>> {
    // Asked before the transaction, over the same list the administrator was offered: a simulation
    // may name no other service, and only ever names it.
    const customerId = await this.deps.store.customerOf(scope, input.telegramUserId);
    const tester = await this.admin(scope, input);
    const seen = tester?.id == null ? null : await this.deps.store.testById(scope, tester.id, id);
    const offered =
      customerId !== null &&
      seen !== null &&
      (await this.deps.fulfillment.eligibleServices(scope, customerId, seen.prize)).some(
        (service) => service.id === serviceId,
      );
    const result = await this.deps.uow.run<SelectResult<TestWheelAward>>(scope, async (tx) => {
      const admin = await this.admin(scope, input, tx);
      if (admin?.id == null) return { outcome: 'DENIED' };
      await this.assertActive(scope, tx);
      const award = await this.deps.store.testById(scope, admin.id, id, tx);
      if (award === null) return { outcome: 'DENIED' };
      if (award.status !== 'AWAITING_SERVICE') {
        return { outcome: award.serviceId === serviceId ? 'AWARD' : 'INELIGIBLE', award };
      }
      if (award.scenario !== null || !offered) return { outcome: 'INELIGIBLE', award };
      const delivered: TestWheelAward = { ...award, serviceId, status: 'DELIVERED' };
      if (!(await this.deps.store.settleTest(scope, award, { status: 'DELIVERED', serviceId }, tx)))
        throw new Error('Test award changed under lock');
      await recordTestDelivery(this.deps.store, scope, delivered, this.deps.clock.now(), tx);
      await this.auditTest(scope, admin, award, delivered, tx);
      return { outcome: 'AWARD', award: delivered };
    });
    if (result.outcome === 'DENIED' || result.outcome === 'INELIGIBLE') {
      await this.deny(scope, input, 'lucky_wheel.test.choose', id);
    }
    return result;
  }

  /**
   * Gives an unclaimed reward up. Under the award's own row lock, which a claim takes too: whichever
   * comes first wins, and the other finds nothing left to do. A reward that was claimed, that is
   * being delivered or that an operator holds is left exactly as it is.
   *
   * What it reserved comes back by itself: quota and budget are counted from the awards.
   */
  async forfeit(scope: TenantContext, input: LiveTurn, id: string): Promise<ForfeitResult> {
    const result = await this.deps.uow.run<ForfeitResult<LiveWheelAward>>(scope, async (tx) => {
      await this.deps.guard.check(scope, input.actor, 'maintenance.run', tx);
      await this.assertActive(scope, tx);
      if ((await this.access(scope, input, tx)) === null) return { outcome: 'DENIED' };
      const award = await this.deps.store.liveById(scope, input.customerId, id, tx);
      if (award === null || !(await this.customerMatches(scope, input, tx)))
        return { outcome: 'DENIED' };
      if (award.status === 'FORFEITED') return { outcome: 'FORFEITED', award };
      if (award.status !== 'AWAITING_SERVICE' || award.operationIds.length > 0)
        return { outcome: 'KEPT', award };
      const forfeited: LiveWheelAward = {
        ...award,
        status: 'FORFEITED',
        checkedAt: this.deps.clock.now(),
      };
      await this.update(scope, input.actor, award, forfeited, tx);
      return { outcome: 'FORFEITED', award: forfeited };
    });
    if (result.outcome === 'DENIED') await this.deny(scope, input, 'lucky_wheel.forfeit', id);
    return result;
  }

  async forfeitTest(
    scope: TenantContext,
    input: WheelTurn,
    id: string,
  ): Promise<ForfeitResult<TestWheelAward>> {
    const result = await this.deps.uow.run<ForfeitResult<TestWheelAward>>(scope, async (tx) => {
      const admin = await this.admin(scope, input, tx);
      if (admin?.id == null) return { outcome: 'DENIED' };
      await this.assertActive(scope, tx);
      const award = await this.deps.store.testById(scope, admin.id, id, tx);
      if (award === null) return { outcome: 'DENIED' };
      if (award.status === 'FORFEITED') return { outcome: 'FORFEITED', award };
      if (award.status !== 'AWAITING_SERVICE') return { outcome: 'KEPT', award };
      const to = { status: 'FORFEITED', serviceId: null } as const;
      if (!(await this.deps.store.settleTest(scope, award, to, tx)))
        throw new Error('Test award changed under lock');
      const forfeited: TestWheelAward = { ...award, ...to };
      await this.auditTest(scope, admin, award, forfeited, tx);
      return { outcome: 'FORFEITED', award: forfeited };
    });
    if (result.outcome === 'DENIED') await this.deny(scope, input, 'lucky_wheel.test.forfeit', id);
    return result;
  }

  async settleDue(scope: TenantContext, limit: number): Promise<number> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope))) return 0;
    const cutoff = new Date(this.deps.clock.now().getTime() - DELIVERY_RECHECK_MS);
    const awards = await this.deps.store.due(scope, cutoff, limit);
    let progressed = 0;
    for (const award of awards) {
      const actor = systemJobActor(
        `lucky-wheel-delivery:${award.id}`,
        asId<'CorrelationId'>(this.deps.ids.uuid()),
      );
      const after = await this.tryDeliver(scope, actor, award, cutoff);
      if (after.status !== award.status) progressed++;
    }
    return progressed;
  }

  /** Plan an operator's retry in the transaction that records the command result. */
  async retryDelivery(
    scope: TenantContext,
    award: LiveWheelAward,
    tx: TransactionScope,
  ): Promise<LiveWheelAward> {
    const actor = systemJobActor(
      `lucky-wheel-retry:${award.id}`,
      asId<'CorrelationId'>(this.deps.ids.uuid()),
    );
    await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
    return this.advanceDelivery(scope, actor, award, tx, true);
  }

  private async createLive(
    scope: TenantContext,
    input: LiveTurn,
    config: WheelConfigRecord,
    token: string,
    tx: TransactionScope,
  ) {
    const base = this.newAward(config, token);
    const award: LiveWheelAward = {
      ...base,
      customerId: input.customerId,
      operationIds: [],
      checkedAt: base.createdAt,
      reason: null,
      resolution: null,
      nonDeliveryConfirmed: false,
      resolutionNote: null,
      resolvedAt: null,
      resolvedByAdminId: null,
    };
    await this.deps.store.insertLive(scope, award, tx);
    await this.record(scope, input.actor, null, award, tx);
    return award;
  }

  private newAward(config: WheelConfigRecord, token: string): WheelAward {
    if (config.publishedVersion === null) throw new Error('Wheel table is unpublished');
    const prize = drawPrize(config.published, this.deps.drawTicket(LUCKY_WHEEL_CHANCE_TOTAL));
    return {
      id: this.deps.ids.uuid(),
      token,
      prize,
      publishedVersion: config.publishedVersion,
      planSnapshot: config.publishedPlans[prize.id] ?? null,
      serviceId: null,
      status: needsService(prize)
        ? 'AWAITING_SERVICE'
        : prize.kind === 'NONE'
          ? 'DELIVERED'
          : 'DELIVERING',
      createdAt: this.deps.clock.now(),
    };
  }

  private waitMs(award: WheelAward | null): number {
    return award === null
      ? 0
      : Math.max(
          0,
          award.createdAt.getTime() + LUCKY_WHEEL_COOLDOWN_MS - this.deps.clock.now().getTime(),
        );
  }

  private async access(
    scope: TenantContext,
    input: WheelTurn,
    tx?: TransactionScope,
  ): Promise<TurnAccess | null> {
    const config =
      (await this.deps.store.config(scope, tx, tx === undefined ? undefined : 'share')) ??
      DEFAULT_WHEEL;
    const admin = await this.admin(scope, input, tx);
    return config.audience === 'ALL' || admin !== null ? { config, admin } : null;
  }

  private customerMatches(scope: TenantContext, input: LiveTurn, tx?: TransactionScope) {
    return this.deps.store.activeCustomer(scope, input.customerId, input.telegramUserId, tx);
  }

  private async admin(scope: TenantContext, input: WheelTurn, tx?: TransactionScope) {
    const identity = await this.deps.admins.resolve(
      scope,
      input.telegramUserId,
      input.actor.correlationId,
      tx,
    );
    return identity?.actor ?? null;
  }

  /** Access refusals are recorded after any business transaction releases its locks. */
  private async deny(
    scope: TenantContext,
    input: WheelTurn,
    action: string,
    awardId: string | null = null,
  ): Promise<null> {
    const { actor, telegramUserId } = input;
    await this.deps.audit.record(scope, actor, {
      action,
      entityType: action.startsWith('lucky_wheel.test.')
        ? 'LuckyWheelTestAward'
        : 'LuckyWheelAward',
      entityId: awardId,
      before: null,
      after: { telegramUserId },
      result: 'DENIED',
    });
    const event = this.deps.guard.denialEvent(actor, action);
    await this.deps.opsLog.record(scope, {
      ...event,
      dedupeKey: `access.permission_denied:${action}:${telegramUserId}`,
      context: { ...event.context, telegramUserId },
    });
    return null;
  }

  private async assertActive(scope: TenantContext, tx: TransactionScope) {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.notFound(
        PLATFORM_ERROR_CODES.TENANT_NOT_FOUND,
        'This scope is not accepting work.',
      );
    }
  }

  private async tryDeliver(
    scope: TenantContext,
    actor: ActorContext,
    request: LiveWheelAward,
    cutoff?: Date,
  ): Promise<LiveWheelAward> {
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
        await this.assertActive(scope, tx);
        const award = await this.deps.store.liveById(scope, request.customerId, request.id, tx);
        if (award === null) throw new Error('Wheel award disappeared');
        if (award.status !== 'DELIVERING' || (cutoff !== undefined && award.checkedAt >= cutoff))
          return award;
        const after = await this.advanceDelivery(scope, actor, award, tx);
        await this.update(scope, actor, award, after, tx);
        return after;
      });
    } catch (error) {
      this.deps.logger.error(
        { err: error, tenantId: scope.tenantId, awardId: request.id },
        'Wheel award delivery check failed',
      );
      return request;
    }
  }

  private async advanceDelivery(
    scope: TenantContext,
    actor: ActorContext,
    award: LiveWheelAward,
    tx: TransactionScope,
    replaceRefused = false,
  ): Promise<LiveWheelAward> {
    const now = this.deps.clock.now();
    let after: LiveWheelAward;
    if (award.prize.kind === 'POINTS') {
      await this.deps.store.addPoints(scope, award, award.prize.points, now, tx);
      after = { ...award, status: 'DELIVERED', checkedAt: now };
    } else {
      const outcome = await this.deps.fulfillment.advance(
        scope,
        actor,
        {
          awardId: award.id,
          customerId: asId<'UserId'>(award.customerId),
          prize: award.prize,
          serviceId: award.serviceId,
          operationIds: award.operationIds,
          planSnapshot: award.planSnapshot,
          ...(replaceRefused ? { replaceRefused: true as const } : {}),
        },
        tx,
      );
      after = {
        ...award,
        ...outcome,
        operationIds: [...outcome.operationIds],
        checkedAt: now,
        serviceId:
          outcome.status === 'AWAITING_SERVICE' && outcome.operationIds.length === 0
            ? null
            : award.serviceId,
      };
    }
    return after;
  }

  private async update(
    scope: TenantContext,
    actor: ActorContext,
    before: LiveWheelAward,
    after: LiveWheelAward,
    tx: TransactionScope,
  ) {
    if (!(await this.deps.store.updateLive(scope, before, after, tx)))
      throw new Error('Wheel award changed under lock');
    if (
      before.status !== after.status ||
      before.operationIds.join() !== after.operationIds.join()
    ) {
      await this.record(scope, actor, before, after, tx);
    }
  }

  private async record(
    scope: TenantContext,
    actor: ActorContext,
    before: LiveWheelAward | null,
    after: LiveWheelAward,
    tx: TransactionScope,
  ) {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: auditedAs('lucky_wheel', before, after),
        entityType: 'LuckyWheelAward',
        entityId: after.id,
        before:
          before === null
            ? null
            : {
                status: before.status,
                serviceId: before.serviceId,
                operationIds: before.operationIds,
              },
        after: {
          status: after.status,
          prize: after.prize,
          serviceId: after.serviceId,
          operationIds: after.operationIds,
          reason: after.reason,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await reportAttention(this.deps.opsLog, this.deps.conditions, scope, before, after, tx);
    await this.deps.outbox.write(tx, actor, {
      eventType: 'LuckyWheelAwardChanged',
      aggregateType: 'LuckyWheelAward',
      aggregateId: after.id,
      payload: { status: after.status },
    });
  }

  private async auditTest(
    scope: TenantContext,
    actor: ActorContext,
    before: TestWheelAward | null,
    after: TestWheelAward,
    tx: TransactionScope,
  ) {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: auditedAs('lucky_wheel.test', before, after),
        entityType: 'LuckyWheelTestAward',
        entityId: after.id,
        before: before === null ? null : { status: before.status },
        after: { status: after.status, prize: after.prize, serviceId: after.serviceId },
        result: 'SUCCESS',
      },
      tx,
    );
  }
}

function auditedAs<Prefix extends string>(
  prefix: Prefix,
  before: WheelAward | null,
  after: WheelAward,
): `${Prefix}.${'spin' | 'forfeit' | 'delivery'}` {
  if (before === null) return `${prefix}.spin`;
  return after.status === 'FORFEITED' ? `${prefix}.forfeit` : `${prefix}.delivery`;
}

/**
 * The operator's alarm for one reward: opened when it stops being deliverable, closed when it is
 * delivered or its follow-up ends. In the transaction that moves the award, so neither exists
 * without the other. A retry in progress leaves it open: it has not been put right yet.
 */
export async function reportAttention(
  opsLog: OperationalEventRecorder,
  conditions: Pick<OperationalConditionReader, 'openConditions'>,
  scope: TenantContext,
  before: LiveWheelAward | null,
  after: LiveWheelAward,
  tx: TransactionScope,
): Promise<void> {
  const dedupeKey = `${LUCKY_WHEEL_ATTENTION_CODE}:${after.id}`;
  const context = {
    awardId: after.id,
    customerId: after.customerId,
    prizeKind: after.prize.kind,
    reason: after.reason,
  };
  if (after.status === 'NEEDS_ATTENTION' && after.resolution === null) {
    await opsLog.record(
      scope,
      {
        code: LUCKY_WHEEL_ATTENTION_CODE,
        severity: 'WARN',
        message: 'A won lucky wheel reward could not be delivered by itself.',
        dedupeKey,
        context,
      },
      tx,
    );
  } else if (
    before !== null &&
    (after.resolution !== null || after.status === 'DELIVERED') &&
    before.resolution === null &&
    (await conditions.openConditions(scope, [dedupeKey], tx)).includes(LUCKY_WHEEL_ATTENTION_CODE)
  ) {
    await opsLog.record(
      scope,
      {
        code: LUCKY_WHEEL_SETTLED_CODE,
        severity: 'INFO',
        message: 'A lucky wheel reward that needed attention is settled.',
        context,
        recoversCode: LUCKY_WHEEL_ATTENTION_CODE,
        recoversDedupeKey: dedupeKey,
      },
      tx,
    );
  }
}
