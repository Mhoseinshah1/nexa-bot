import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  userIdSchema,
  walletAdjustRequestSchema,
  walletEntryListQuerySchema,
  CONTROL_ERROR_CODES,
  errors,
  type WalletEntryListResponse,
  type WalletEntryResponse,
  type WalletEntrySummaryResponse,
  type WalletImportedEntryResponse,
  type WalletResponse,
} from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { requireStepUp } from './step-up.js';
import { singleValued } from './query.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type {
  WalletCursor,
  WalletEntryRecord,
  WalletImportedRecord,
  WalletTimelineCursor,
} from '../../modules/commerce/wallet/application/ports.js';

/**
 * A customer's wallet over HTTP. THREE ROUTES: the balance, the history, one adjustment.
 *
 * What is deliberately absent, and would be the easiest thing to add by accident:
 *
 * - **No `PUT /wallet`, and no "set balance".** The legacy `صفر کردن موجودی` ("zero the
 *   balance") button is a set-balance in disguise and has no ledger reason that could
 *   honestly describe it. A balance here is derived; there is nothing to set.
 * - **No edit and no delete of an entry.** `wallet_entries_no_update` and
 *   `wallet_entries_no_delete` would refuse them, the repository has no method for
 *   either, and a route that always 500s reads as a capability.
 * - **No reason parameter.** `adjust` derives it from the direction, so a request
 *   cannot file a debit as a `PURCHASE`.
 *
 * Authentication happens here; AUTHORIZATION does not — `WalletService` charges
 * `users.view`, `users.wallet.credit` and `users.wallet.debit` itself, so no route is
 * protected merely by the Web Admin not drawing a button.
 */
@Controller(`${API_PREFIX}`)
export class WalletController {
  /*
   * The paths are LITERALS here, not `WALLET_ROUTES.balance(':customerId')`.
   *
   * Those builders run `encodeURIComponent` on their argument, which turns `:customerId`
   * into `%3AcustomerId` — a route that can never match. The builders are for CALLERS
   * assembling a URL with a real id; a route declaration is the other side of that
   * contract. Every other controller here writes the literal for the same reason.
   */
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get('users/:customerId/wallet')
  async balance(
    @Req() request: FastifyRequest,
    @Param('customerId') customerId: string,
  ): Promise<WalletResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    // The id is NOT cast: `WalletService` validates it, so a malformed path segment is
    // a 400 rather than a 500 at the `uuid` cast.
    const balance = await this.container.wallet.balance(scope, actor, customerId);
    return {
      wallet: {
        customerId,
        balanceAmount: balance.amountMinor.toString(),
        currency: balance.currency,
        entryCount: balance.entryCount,
      },
    };
  }

  @Get('users/:customerId/wallet/entries')
  async entries(
    @Req() request: FastifyRequest,
    @Param('customerId') customerId: string,
    @Query() raw: Record<string, unknown>,
  ): Promise<WalletEntryListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const query = singleValued(raw);
    const page = walletEntryListQuerySchema.parse({
      chronology: query.chronology,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.importedCursor === undefined ? {} : { importedCursor: query.importedCursor }),
    });
    if (page.chronology !== undefined) {
      const { items, nextCursor } = await this.container.wallet.timeline(scope, actor, customerId, {
        limit: page.limit,
        cursor: page.cursor === undefined ? null : walletTimelineCursorFrom(page.cursor),
        newest: page.chronology === 'newest',
      });
      return {
        entries: items.flatMap((row) => (row.kind === 'ledger' ? [toSummary(row.entry)] : [])),
        nextCursor:
          nextCursor === null ? null : `${nextCursor.lane}.${encodeKeysetCursor(nextCursor)}`,
        timeline: items.map((row) =>
          row.kind === 'ledger'
            ? { kind: 'ledger', entry: toSummary(row.entry) }
            : { kind: 'imported', entry: toImportedSummary(row.entry) },
        ),
      };
    }
    const result = await this.container.wallet.history(scope, actor, customerId, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.cursor === undefined ? {} : { cursor: walletCursorFrom(page.cursor) }),
    });
    // The Mirza history beside the ledger rows: its own array and its own cursor, so a
    // client that sums `entries` still gets the balance.
    const imported = await this.container.wallet.importedHistory(scope, actor, customerId, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.importedCursor === undefined
        ? {}
        : { cursor: walletCursorFrom(page.importedCursor) }),
    });
    return {
      entries: result.items.map(toSummary),
      nextCursor: result.nextCursor === null ? null : encodeKeysetCursor(result.nextCursor),
      importedEntries: imported.items.map(toImportedSummary),
      importedNextCursor:
        imported.nextCursor === null ? null : encodeKeysetCursor(imported.nextCursor),
    };
  }

  /**
   * An operator moving a customer's money by hand, and the ONLY way a wallet is funded
   * in this release.
   *
   * The amount arrives as a decimal STRING and is parsed to a `bigint` here. It is never
   * a `number`: JSON has one numeric type and it loses precision past 2^53, which for
   * IRR minor units is a balance an ordinary tenant can reach. The schema bounds it
   * before this line ever runs, and `WalletService` bounds it again — the service is the
   * one that matters, because a caller reaching it another way passes no schema.
   */
  @Post('users/:customerId/wallet/adjust')
  async adjust(
    @Req() request: FastifyRequest,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ): Promise<WalletEntryResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const input = walletAdjustRequestSchema.parse(body);
    await requireStepUp(this.container, request, scope, actor, body, {
      action: input.direction === 'CREDIT' ? 'wallet.credit' : 'wallet.debit',
      entityType: 'Wallet',
      entityId: userIdSchema.safeParse(customerId).data ?? null,
      permission: input.direction === 'CREDIT' ? 'users.wallet.credit' : 'users.wallet.debit',
    });
    const entry = await this.container.wallet.adjust(scope, actor, customerId, {
      idempotencyKey: input.idempotencyKey,
      direction: input.direction,
      amountMinor: BigInt(input.amount),
      currency: input.currency,
      note: input.note,
      showNoteToCustomer: input.showNoteToCustomer,
    });
    return { entry: toSummary(entry) };
  }
}

/** The shared cursor, branded for this list. A cursor this server did not mint is a 400. */
function walletCursorFrom(raw: string): WalletCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id };
}

function walletTimelineCursorFrom(raw: string): WalletTimelineCursor {
  const lane = raw.startsWith('0.') ? 0 : raw.startsWith('1.') ? 1 : undefined;
  if (lane === undefined)
    throw errors.validation(CONTROL_ERROR_CODES.INVALID_VALUE, 'Invalid wallet timeline cursor.');
  return { ...walletCursorFrom(raw.slice(2)), lane };
}

/**
 * The only `WalletEntryRecord` → JSON conversion on this surface.
 *
 * `amount` is TEXT and positive, with `direction` carrying the sign — the ledger's own
 * shape, preserved to the wire so no client has to reconstruct it and none can
 * disagree about which way the money went.
 */
function toSummary(record: WalletEntryRecord): WalletEntrySummaryResponse {
  return {
    id: record.id,
    customerId: record.customerId,
    direction: record.direction,
    reason: record.reason,
    amount: record.amount.amountMinor.toString(),
    currency: record.amount.currency,
    orderId: record.orderId,
    paymentId: record.paymentId,
    actorAdminId: record.actorAdminId,
    note: record.note,
    createdAt: record.createdAt.toISOString(),
  };
}

/** An imported (Mirza) movement on the wire: magnitude and the stored signed figure, as text. */
function toImportedSummary(record: WalletImportedRecord): WalletImportedEntryResponse {
  return {
    id: record.id,
    customerId: record.customerId,
    source: record.source,
    origin: record.origin,
    sourceRef: record.sourceRef,
    direction: record.direction,
    amount: record.amountMinor.toString(),
    signedAmount: record.signedAmountMinor.toString(),
    currency: record.currency,
    rawKind: record.rawKind,
    note: record.note,
    occurredAt: record.occurredAt.toISOString(),
  };
}
