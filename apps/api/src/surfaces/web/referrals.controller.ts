import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  REFERRAL_ROUTES,
  referralCommissionListQuerySchema,
  referralListQuerySchema,
  referralReconciliationApplySchema,
  type CustomerReferralResponse,
  type ReferralCommissionListResponse,
  type ReferralCommissionSummaryResponse,
  type ReferralListResponse,
  type ReferralSummaryResponse,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type {
  ReferralCommissionListing,
  ReferralCursor,
  ReferralListing,
} from '../../modules/commerce/referrals/application/ports.js';

/**
 * Referral attributions and commissions, over HTTP (`docs/wp9-referral-audit.md` F10).
 *
 * Listing uses the read service. Historical reconciliation uses an owner-only,
 * reviewed plan and leaves financial settlement to the commission worker.
 *
 * Every path is a literal, never a client URL builder called with `':id'`.
 */
@Controller(`${API_PREFIX}`)
export class ReferralsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(REFERRAL_ROUTES.list)
  async list(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReferralListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = singleValued(raw);
    const page = referralListQuerySchema.parse({
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.referrerId === undefined ? {} : { referrerId: query.referrerId }),
    });
    const result = await this.container.referralsRead.list(scope, actor, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.cursor === undefined ? {} : { cursor: cursorFrom(page.cursor) }),
      ...(page.referrerId === undefined ? {} : { referrerId: page.referrerId }),
    });
    return {
      referrals: result.items.map(toReferralSummary),
      nextCursor: result.next === null ? null : encodeKeysetCursor(result.next),
    };
  }

  @Get(REFERRAL_ROUTES.commissions)
  async commissions(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ReferralCommissionListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = singleValued(raw);
    const page = referralCommissionListQuerySchema.parse({
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.referrerId === undefined ? {} : { referrerId: query.referrerId }),
    });
    const result = await this.container.referralsRead.commissions(scope, actor, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.cursor === undefined ? {} : { cursor: cursorFrom(page.cursor) }),
      ...(page.state === undefined ? {} : { state: page.state }),
      ...(page.referrerId === undefined ? {} : { referrerId: page.referrerId }),
    });
    return {
      commissions: result.items.map(toCommissionSummary),
      nextCursor: result.next === null ? null : encodeKeysetCursor(result.next),
    };
  }

  @Get(REFERRAL_ROUTES.reconciliation)
  async reconciliation(@Req() request: FastifyRequest) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.referralReconciliation.dryRun(scope, actor);
  }

  @Post(REFERRAL_ROUTES.reconciliation)
  async applyReconciliation(@Req() request: FastifyRequest, @Body() body: unknown) {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.referralReconciliation.apply(
      scope,
      actor,
      referralReconciliationApplySchema.parse(body),
    );
  }

  @Get('users/:id/referral')
  async customer(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<CustomerReferralResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const summary = await this.container.referralsRead.customer(scope, actor, id);
    return {
      customerId: summary.customerId,
      code: summary.code,
      referredBy: summary.referredBy === null ? null : toReferralSummary(summary.referredBy),
      referredCount: summary.referredCount,
      totals: summary.totals.map((t) => ({
        currency: t.currency,
        pendingAmount: t.pending.toString(),
        earnedAmount: t.earned.toString(),
        reversedAmount: t.reversed.toString(),
        unrecoveredAmount: t.unrecovered.toString(),
      })),
    };
  }
}

function cursorFrom(raw: string): ReferralCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id };
}

function toReferralSummary(item: ReferralListing): ReferralSummaryResponse {
  return {
    id: item.id,
    referrer: item.referrer,
    referee: item.referee,
    trigger: item.trigger,
    createdAt: item.createdAt.toISOString(),
  };
}

function toCommissionSummary(item: ReferralCommissionListing): ReferralCommissionSummaryResponse {
  return {
    id: item.id,
    referralId: item.referralId,
    orderId: item.orderId,
    referrer: item.referrer,
    referee: item.referee,
    scope: item.scope,
    percent: item.percent,
    basisAmount: item.basis.amountMinor.toString(),
    promisedAmount: item.amount.amountMinor.toString(),
    currency: item.amount.currency,
    state: item.state,
    earnedAmount: item.earnedAmount === null ? null : item.earnedAmount.toString(),
    reversedAmount: item.reversed.toString(),
    unrecoveredAmount: item.unrecovered.toString(),
    createdAt: item.createdAt.toISOString(),
    earnedAt: item.earnedAt === null ? null : item.earnedAt.toISOString(),
    voidedAt: item.voidedAt === null ? null : item.voidedAt.toISOString(),
    notBefore: item.notBefore === null ? null : item.notBefore.toISOString(),
  };
}
