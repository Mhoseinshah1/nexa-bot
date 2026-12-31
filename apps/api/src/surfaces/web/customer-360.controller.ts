import { Body, Controller, Get, Header, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  type PaymentId,
  maskPhoneNumber,
  API_PREFIX,
  customerChannelExemptionRequestSchema,
  customerLocationOverrideRequestSchema,
  customerManualOrderRequestSchema,
  customerNotificationsRequestSchema,
  customerRemindersRequestSchema,
  customerPersonalDiscountRequestSchema,
  customerPhoneExemptionRequestSchema,
  customerPhoneVerificationRequestSchema,
  customerServicesToggleRequestSchema,
  customerTransferPreviewRequestSchema,
  customerTransferRequestSchema,
  type CurrencyCode,
  type CustomerFinancialSummaryResponse,
  type CustomerManualOrderResponse,
  type CustomerOverviewResponse,
  type CustomerPurchasesPage,
  type CustomerServicesToggleResponse,
  type CustomerTimelineResponse,
  type CustomerWorkspaceResponse,
  type CustomerTransferPreviewResponse,
  type CustomerTransferResultResponse,
  type CustomerVpnAttachResponse,
  type CustomerVpnAttachmentPreviewResponse,
  type LedgerDirection,
  type LedgerReason,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import type { CustomerOverview } from '../../modules/commerce/customers/application/customer-control.service.js';
import type { CustomerRecord } from '../../modules/commerce/customers/application/ports.js';
import type {
  AccountTransferPlan,
  AccountTransferResult,
} from '../../modules/commerce/customers/application/customer-account-transfer.service.js';

/**
 * Customer 360 over HTTP (spec §11), under `/users/:id/…` like every per-customer route.
 *
 * Authentication happens here; AUTHORIZATION does not. Every method calls a service that
 * charges its own permission through the guard — `users.channel_membership.exempt`,
 * `users.phone.verify`, `users.location.edit`, `users.notifications.edit`,
 * `users.discount.edit`, `users.transfer`,
 * `orders.manual.create`, `services.edit`, `audit.view` — so no control is protected merely
 * by the Web Admin not drawing it. Every write carries its idempotency key in the body and
 * is refused from an origin the installation does not list.
 */
@Controller(`${API_PREFIX}`)
export class Customer360Controller {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get('users/:id/overview')
  async overview(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ overview: CustomerOverviewResponse }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return {
      overview: toOverview(await this.container.customerControls.overview(scope, actor, id)),
    };
  }

  @Post('users/:id/channel-exemption')
  async channelExemption(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerChannelExemptionRequestSchema.parse(body);
    const result = await this.container.customerControls.setChannelExemption(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      exempt: command.exempt,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  /** NEXA v095 PR-4 D: the phone-verification exemption (`users.phone_verification.exempt`). */
  @Post('users/:id/phone-exemption')
  async phoneExemption(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerPhoneExemptionRequestSchema.parse(body);
    const result = await this.container.customerControls.setPhoneExemption(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      exempt: command.exempt,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  @Post('users/:id/phone')
  async phone(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerPhoneVerificationRequestSchema.parse(body);
    const result = await this.container.customerControls.setVerifiedPhone(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      phoneNumber: command.phoneNumber,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  @Post('users/:id/location-override')
  async locationOverride(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerLocationOverrideRequestSchema.parse(body);
    const result = await this.container.customerControls.setLocationOverride(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      limits: command.limits,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  @Post('users/:id/notifications')
  async notifications(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerNotificationsRequestSchema.parse(body);
    const result = await this.container.customerControls.setMarketingPreference(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      optedOut: command.marketingOptedOut,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  /**
   * Round 11 B6: the service expiry / volume reminder switch, set for the customer. Same
   * permission as the promotional preference (`users.notifications.edit`), charged by the service.
   */
  @Post('users/:id/reminders')
  async reminders(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerRemindersRequestSchema.parse(body);
    const result = await this.container.customerControls.setReminderPreference(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      optedOut: command.remindersOptedOut,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  /** R10 D3: the personal discount percent; `users.discount.edit`, charged by the service. */
  @Post('users/:id/personal-discount')
  async personalDiscount(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ overview: CustomerOverviewResponse; changed: boolean }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerPersonalDiscountRequestSchema.parse(body);
    const result = await this.container.customerControls.setPersonalDiscount(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      percent: command.percent,
      reason: command.reason,
    });
    return { overview: toOverview(result.overview), changed: result.changed };
  }

  @Post('users/:id/services/toggle')
  async servicesToggle(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<CustomerServicesToggleResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerServicesToggleRequestSchema.parse(body);
    const results = await this.container.customerServicesToggle.toggle(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      action: command.action,
    });
    return { action: command.action, results: [...results] };
  }

  /** A read, through POST only because the destination id travels in the body. */
  @Post('users/:id/transfer/preview')
  async transferPreview(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ preview: CustomerTransferPreviewResponse }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerTransferPreviewRequestSchema.parse(body);
    const plan = await this.container.customerAccountTransfers.preview(scope, actor, {
      sourceId: id,
      destinationTelegramUserId: command.destinationTelegramUserId,
    });
    return { preview: toPreview(plan) };
  }

  @Post('users/:id/transfer')
  async transfer(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ transfer: CustomerTransferResultResponse }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerTransferRequestSchema.parse(body);
    const result = await this.container.customerAccountTransfers.transfer(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      sourceId: id,
      destinationTelegramUserId: command.destinationTelegramUserId,
      fingerprint: command.fingerprint,
      confirmTelegramUserId: command.confirmTelegramUserId,
      reason: command.reason,
    });
    return { transfer: toTransfer(result) };
  }

  @Post('users/:id/manual-order')
  async manualOrder(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<CustomerManualOrderResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = customerManualOrderRequestSchema.parse(body);
    const { order, payment } = await this.container.manualOrders.place(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      customerId: id,
      productId: command.productId,
      username: command.username,
      reason: command.reason,
    });
    return {
      orderId: order.id,
      paymentId: payment.id,
      totalAmount: order.totals.total.amountMinor.toString(),
      currency: order.totals.currency,
    };
  }

  @Post('users/:id/services/attach-preview')
  @Header('Cache-Control', 'no-store')
  async previewVpnAttachment(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<CustomerVpnAttachmentPreviewResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.vpnAttachmentPreview.preview(scope, actor, id, body);
  }

  @Post('users/:id/services/attach')
  @Header('Cache-Control', 'no-store')
  async attachVpnService(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<CustomerVpnAttachResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.vpnAttachments.attach(scope, actor, id, body);
  }

  /**
   * Roadmap B5: what about this customer waits for a person, and their newest orders and
   * payments. `users.view` is charged by the service; each section is computed only under
   * the permission of the page it deep-links to, and is otherwise null.
   */
  @Get('users/:id/workspace')
  async workspace(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ workspace: CustomerWorkspaceResponse }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const found = await this.container.customerInsights.workspace(scope, actor, id);
    // One read for the few payments listed, under the permission that listed them.
    const latest = (found.payments?.latest ?? []).map((row) => ({ id: row.id as PaymentId }));
    const dispositions =
      latest.length === 0
        ? null
        : await this.container.payments.receiptDispositions(scope, actor, latest);
    return {
      workspace: {
        generatedAt: this.container.clock.now().toISOString(),
        tickets: found.tickets === null ? null : { ...found.tickets },
        businessHandoffs: found.businessHandoffs,
        businessHandoffConversationId: found.businessHandoffConversationId,
        payments:
          found.payments === null
            ? null
            : {
                unknown: found.payments.unknown,
                latest: found.payments.latest.map((row) => ({
                  id: row.id,
                  code: row.code,
                  reference: row.reference,
                  method: row.method,
                  state: row.state,
                  receiptDisposition: dispositions?.get(row.id as PaymentId) ?? null,
                  amount: row.amount.toString(),
                  currency: row.currency as CurrencyCode,
                  createdAt: row.createdAt.toISOString(),
                })),
              },
        services: found.services === null ? null : { unreconciled: found.services.unreconciled },
        orders:
          found.orders === null
            ? null
            : {
                latest: found.orders.latest.map((row) => ({
                  id: row.id,
                  code: row.code,
                  lineTitle: row.lineTitle,
                  purpose: row.purpose,
                  // The contract refuses a digital purchase that does not say so.
                  businessDomain:
                    row.purpose === 'DIGITAL_PRODUCT' ? ('DIGITAL' as const) : ('VPN' as const),
                  state: row.state,
                  totalAmount: row.totalAmount.toString(),
                  currency: row.currency as CurrencyCode,
                  createdAt: row.createdAt.toISOString(),
                })),
              },
      },
    };
  }

  /** VPN and digital purchases in one list (`customer-purchases.ts`). */
  @Get('users/:id/purchases')
  @Header('Cache-Control', 'no-store')
  async purchases(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CustomerPurchasesPage> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return this.container.customerPurchases.list(scope, actor, id, query);
  }

  @Get('users/:id/financial-summary')
  async financialSummary(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ summary: CustomerFinancialSummaryResponse }> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const summary = await this.container.customerInsights.financialSummary(scope, actor, id);
    const perCurrency = (
      rows: readonly { currency: string; count: number; amount: bigint }[],
    ): { currency: CurrencyCode; count: number; amount: string }[] =>
      rows.map((row) => ({
        currency: row.currency as CurrencyCode,
        count: row.count,
        amount: row.amount.toString(),
      }));
    return {
      summary: {
        orders:
          summary.orders === null
            ? null
            : {
                purchases: perCurrency(summary.orders.purchases),
                discounts: perCurrency(summary.orders.discounts),
                refunded: perCurrency(summary.orders.refunded),
                awaitingPayment: summary.orders.awaitingPayment,
                orderCount: summary.orders.orderCount,
              },
        payments:
          summary.payments === null
            ? null
            : {
                confirmed: perCurrency(summary.payments.confirmed),
                pending: summary.payments.pending,
                paymentCount: summary.payments.paymentCount,
              },
        ledger:
          summary.ledger === null
            ? null
            : summary.ledger.map((row) => ({
                reason: row.reason as LedgerReason,
                direction: row.direction as LedgerDirection,
                currency: row.currency as CurrencyCode,
                count: row.count,
                amount: row.total.toString(),
              })),
        services:
          summary.services === null
            ? null
            : {
                byState: [...summary.services.byState],
                serviceCount: summary.services.serviceCount,
              },
        denied: [...summary.denied],
      },
    };
  }

  @Get('users/:id/timeline')
  async timeline(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
  ): Promise<CustomerTimelineResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const rows = await this.container.customerInsights.timeline(scope, actor, id);
    return {
      entries: rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorType: row.actorType,
        actorLabel: row.actorLabel,
        surface: row.surface,
        result: row.result,
        occurredAt: row.occurredAt.toISOString(),
        reason: row.reason,
        before: row.before === null ? null : { ...row.before },
        after: row.after === null ? null : { ...row.after },
      })),
    };
  }
}

/** The overview's wire shape — exported so its tests read exactly what the API answers. */
export function toOverview(overview: CustomerOverview): CustomerOverviewResponse {
  const { customer, locationOverride } = overview;
  return {
    customerId: customer.id,
    channelMembershipExemptAt: customer.channelMembershipExemptAt?.toISOString() ?? null,
    phoneVerificationExemptAt: customer.phoneVerificationExemptAt?.toISOString() ?? null,
    phone:
      customer.phoneNumber === null || customer.phoneVerifiedAt === null
        ? null
        : {
            // R11 B7: in full only to a holder of `users.phone.verify`; masked for the rest.
            number: overview.phoneNumberVisible ? customer.phoneNumber : null,
            masked: maskPhoneNumber(customer.phoneNumber),
            verifiedAt: customer.phoneVerifiedAt.toISOString(),
          },
    // NEXA v099: the customer's own number stored as NOT accepted — read-only, never verified.
    phoneNotAccepted:
      customer.phoneNumber === null || customer.phoneNotAcceptedAt === null
        ? null
        : {
            number: overview.phoneNumberVisible ? customer.phoneNumber : null,
            masked: maskPhoneNumber(customer.phoneNumber),
            sharedAt: customer.phoneNotAcceptedAt.toISOString(),
            countsAsVerified: overview.phoneNotAcceptedCounts,
          },
    locationOverride:
      locationOverride === null
        ? null
        : { ...locationOverride.limits, setAt: locationOverride.setAt.toISOString() },
    marketingOptOutAt: customer.marketingOptOutAt?.toISOString() ?? null,
    reminders: {
      optOutAt: overview.reminders.optOutAt?.toISOString() ?? null,
      enabled: overview.reminders.enabled,
    },
    personalDiscount: {
      percent: overview.personalDiscount.percent,
      setAt: overview.personalDiscount.setAt?.toISOString() ?? null,
      enabled: overview.personalDiscount.enabled,
    },
    terms: overview.terms === null ? { available: false } : toTermsStanding(overview.terms),
  };
}

/** Program §6: the customer's terms standing, exactly as the Telegram gate decides it. */
function toTermsStanding(
  standing: NonNullable<CustomerOverview['terms']>,
): CustomerOverviewResponse['terms'] {
  return {
    available: true,
    enforced: standing.enforced,
    current:
      standing.current === null
        ? null
        : {
            versionId: standing.current.id,
            versionNumber: standing.current.versionNumber,
            title: standing.current.title,
            publishedAt: standing.current.publishedAt.toISOString(),
          },
    lastAccepted:
      standing.lastAccepted === null
        ? null
        : {
            versionId: standing.lastAccepted.termsVersionId,
            versionNumber: standing.lastAccepted.versionNumber,
            acceptedAt: standing.lastAccepted.acceptedAt.toISOString(),
          },
    acceptedCurrent: standing.acceptedCurrent,
    reacceptanceRequired: standing.reacceptanceRequired,
    acceptedInPreviousBotAt:
      standing.acceptedInPreviousBotAt === null
        ? null
        : standing.acceptedInPreviousBotAt.toISOString(),
  };
}

function party(customer: CustomerRecord) {
  return {
    id: customer.id,
    telegramUserId: customer.telegramUserId,
    username: customer.username,
    firstName: customer.firstName,
    lastName: customer.lastName,
    status: customer.status,
  };
}

function toPreview(plan: AccountTransferPlan): CustomerTransferPreviewResponse {
  return {
    source: party(plan.source),
    destination: plan.destination === null ? null : party(plan.destination),
    moves: {
      services: plan.moves.services.map((service) => ({
        id: service.id,
        providerUsername: service.providerUsername,
        state: service.state,
        expiresAt: service.expiresAt?.toISOString() ?? null,
      })),
      walletAmount: plan.moves.walletAmount.toString(),
      currency: plan.moves.currency,
    },
    stays: { ...plan.stays },
    blockers: [...plan.blockers],
    warnings: [...plan.warnings],
    fingerprint: plan.fingerprint,
  };
}

function toTransfer(result: AccountTransferResult): CustomerTransferResultResponse {
  return {
    transferId: result.transfer.id,
    fromCustomerId: result.transfer.fromCustomerId,
    toCustomerId: result.transfer.toCustomerId,
    servicesMoved: result.transfer.serviceIds.length,
    walletMovedAmount: result.transfer.walletAmount.toString(),
    currency: result.transfer.currency,
    createdAt: result.transfer.createdAt.toISOString(),
    replayed: result.replayed,
  };
}
