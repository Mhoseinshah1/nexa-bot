import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  API_PREFIX,
  PRODUCT_ROUTES,
  productCode,
  UNLIMITED_TRAFFIC_BYTES,
  money,
  parseTrafficGb,
  productListQuerySchema,
  productStatusRequestSchema,
  openProductDescriptionCaptureRequestSchema,
  productWriteSchema,
  type ProductDescriptionCaptureResponse,
  type PanelId,
  type ProductListResponse,
  type ProductResponse,
  type ProductSummaryResponse,
  type ProductWriteRequest,
  type CatalogItemDeletedResponse,
} from '@nexa/contracts';
import type { ProductCategoryId, ProductDisplay, ProductId } from '@nexa/contracts';
import { CONTAINER, type Container } from '../../container.js';
import { authenticateAdmin } from './authenticated-request.js';
import { singleValued } from './query.js';
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.js';
import type { DescriptionCaptureView } from '../../modules/commerce/catalog/application/product-description-capture.service.js';
import type {
  ProductCursor,
  ProductDraft,
  ProductEdit,
  ProductRecord,
} from '../../modules/commerce/catalog/application/ports.js';

/**
 * Products over HTTP, at `/products`.
 *
 * Authentication happens here; AUTHORIZATION does not. Every method calls
 * `ProductService`, which charges `catalog.view` or `catalog.edit` itself — so no
 * endpoint is protected merely by the Web Admin not drawing a button, and a later
 * surface reaches the same answer.
 *
 * `toSummary` is the only `ProductRecord` → JSON conversion here, and what it omits is
 * deliberate: no panel URL, no panel credentials, no provider type. A product names a
 * panel and the panel's configuration belongs to `/panels`, behind its own permission.
 */
@Controller(`${API_PREFIX}`)
export class ProductsController {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  @Get(PRODUCT_ROUTES.list)
  async list(
    @Req() request: FastifyRequest,
    @Query() raw: Record<string, unknown>,
  ): Promise<ProductListResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    // A repeated parameter is an ARRAY, not a string — the same guard every other list
    // on this surface uses rather than trusting the schema to refuse it.
    const query = singleValued(raw);
    const page = productListQuerySchema.parse({
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.audience === undefined ? {} : { audience: query.audience }),
      ...(query.source === undefined ? {} : { source: query.source }),
      ...(query.view === undefined ? {} : { view: query.view }),
      ...(query.sellable === undefined ? {} : { sellable: query.sellable }),
      ...(query.title === undefined ? {} : { title: query.title }),
      ...(query.panelId === undefined ? {} : { panelId: query.panelId }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
    });
    const result = await this.container.products.list(scope, actor, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      // The shared cursor. A cursor this server did not mint is a 400, never a silent
      // restart of the traversal.
      ...(page.cursor === undefined ? {} : { cursor: productCursorFrom(page.cursor) }),
      ...(page.sellable === undefined ? {} : { sellable: true }),
      search: {
        ...(page.status === undefined ? {} : { status: page.status }),
        ...(page.audience === undefined ? {} : { audience: page.audience }),
        ...(page.source === undefined ? {} : { source: page.source }),
        ...(page.view === undefined ? {} : { view: page.view }),
        ...(page.title === undefined ? {} : { titlePrefix: page.title }),
        ...(page.panelId === undefined ? {} : { panelId: page.panelId as PanelId }),
        /*
         * `'none'` on the wire becomes `'UNCATEGORISED'` in the search.
         *
         * Two names for one idea, deliberately: the query parameter is short because an
         * operator sees it in a URL, and the domain value is spelled out because it sits
         * beside a `ProductCategoryId` in a union where `'none'` would read as a name
         * somebody could have given a category.
         */
        ...(page.categoryId === undefined
          ? {}
          : {
              categoryId:
                page.categoryId === 'none'
                  ? ('UNCATEGORISED' as const)
                  : (page.categoryId as ProductCategoryId),
            }),
      },
    });
    return {
      products: result.items.map(toSummary),
      nextCursor: result.nextCursor === null ? null : encodeKeysetCursor(result.nextCursor),
    };
  }

  @Post(PRODUCT_ROUTES.create)
  async create(@Req() request: FastifyRequest, @Body() body: unknown): Promise<ProductResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = productWriteSchema.parse(body);
    const product = await this.container.products.create(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      draft: draftFrom(command, 'CREATE'),
    });
    return { product: toSummary(product) };
  }

  @Get('products/:id')
  async detail(@Req() request: FastifyRequest, @Param('id') id: string): Promise<ProductResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    // The id is NOT cast here: `ProductService.get` validates it, so a malformed path
    // segment is a 400 rather than a 500 at the `uuid` cast.
    return { product: toSummary(await this.container.products.get(scope, actor, id)) };
  }

  @Post('products/:id')
  async update(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProductResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = productWriteSchema.parse(body);
    const product = await this.container.products.update(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      productId: id,
      edit: draftFrom(command, 'UPDATE'),
    });
    return { product: toSummary(product) };
  }

  @Post('products/:id/activate')
  async activate(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProductResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = productStatusRequestSchema.parse(body);
    const product = await this.container.products.activate(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      productId: id,
    });
    return { product: toSummary(product) };
  }

  @Post('products/:id/deactivate')
  async deactivate(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProductResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = productStatusRequestSchema.parse(body);
    const product = await this.container.products.deactivate(scope, actor, {
      idempotencyKey: command.idempotencyKey,
      productId: id,
    });
    return { product: toSummary(product) };
  }

  @Delete('products/:id')
  async remove(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<CatalogItemDeletedResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const { idempotencyKey } = productStatusRequestSchema.parse(body);
    return this.container.products.remove(scope, actor, { idempotencyKey, productId: id });
  }

  /**
   * «ارسال توضیح از تلگرام»: open a ten-minute, single-use capture request for this product,
   * and read it back while the administrator sends the description to the bot. Both charge
   * `catalog.edit` in `ProductDescriptionCaptureService`; a request is readable only by the
   * administrator who opened it. The request changes nothing on the product: the page fills
   * its field and the administrator presses the ordinary Save.
   */
  @Post('products/:id/description-captures')
  async openDescriptionCapture(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProductDescriptionCaptureResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    const command = openProductDescriptionCaptureRequestSchema.parse(body);
    return toCaptureView(
      await this.container.productDescriptionCapture.open(scope, actor, {
        idempotencyKey: command.idempotencyKey,
        productId: id,
      }),
    );
  }

  @Get('products/:id/description-captures/:captureId')
  async descriptionCapture(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Param('captureId') captureId: string,
  ): Promise<ProductDescriptionCaptureResponse> {
    const { scope, actor } = await authenticateAdmin(this.container, request);
    return toCaptureView(
      await this.container.productDescriptionCapture.read(scope, actor, id, captureId),
    );
  }
}

function toCaptureView(view: DescriptionCaptureView): ProductDescriptionCaptureResponse {
  return {
    captureId: view.captureId,
    state: view.state,
    expiresAt: view.expiresAt.toISOString(),
    bots: view.bots.map((bot) => ({ username: bot.username, chatUrl: bot.chatUrl })),
    description: view.description,
  };
}

/**
 * The wire shape as the application's own draft.
 *
 * The price pair becomes ONE `Money` here, which is the layer where it stops being two
 * fields that could disagree — the schema has already refused a half-price, and below
 * this point nothing can construct one.
 */
function draftFrom(command: ProductWriteRequest, write: 'CREATE'): ProductDraft;
function draftFrom(command: ProductWriteRequest, write: 'UPDATE'): ProductEdit;
function draftFrom(command: ProductWriteRequest, write: 'CREATE' | 'UPDATE'): ProductEdit {
  return {
    title: command.title,
    description: command.description,
    audience: command.audience,
    sortOrder: command.sortOrder,
    panelId: command.panelId as PanelId | null,
    categoryId: command.categoryId as ProductCategoryId | null,
    specification: {
      durationDays: command.durationDays,
      // GB as typed, to bytes, once, here (WP21). Null is the explicit "unlimited".
      trafficBytes:
        command.trafficGb === null ? UNLIMITED_TRAFFIC_BYTES : bytesOf(command.trafficGb),
      deviceLimit: command.deviceLimit,
    },
    price:
      command.priceAmount === null || command.priceCurrency === null
        ? null
        : money(BigInt(command.priceAmount), command.priceCurrency),
    display: displayFrom(command, write),
  };
}

/**
 * A GB figure the schema has already admitted, as bytes. The schema's pattern and this
 * parser are one rule (`TRAFFIC_GB_PATTERN`), so a null here is a broken invariant, not
 * a user error — and it is refused rather than read as unlimited.
 */
function bytesOf(trafficGb: string): bigint {
  const bytes = parseTrafficGb(trafficGb);
  if (bytes === null) throw new Error('A traffic figure passed the schema and not the parser.');
  return bytes;
}

/**
 * The shared cursor, branded for this list.
 *
 * `decodeKeysetCursor` refuses anything this server did not mint — a 400 rather than a
 * silent restart at page one — and the brand is applied here because the decoder is
 * shared and knows nothing about which entity it is paging.
 */
function productCursorFrom(raw: string): ProductCursor {
  const position = decodeKeysetCursor(raw);
  return { createdAt: position.createdAt, id: position.id as ProductId };
}

/** The only `ProductRecord` → JSON conversion on this surface. */
function toSummary(record: ProductRecord): ProductSummaryResponse {
  return {
    id: record.id,
    code: record.codeNumber === null ? null : productCode(record.codeNumber),
    source: record.source,
    title: record.title,
    description: record.description,
    status: record.status,
    audience: record.audience,
    sortOrder: record.sortOrder,
    panelId: record.panelId,
    // Null is UNCATEGORISED, and it is shown rather than hidden: such a product is
    // refused at checkout, so an absence here is the reason a plan cannot be sold.
    categoryId: record.categoryId,
    durationDays: record.specification.durationDays,
    // Text on the wire. A traffic allowance in bytes passes 2^53 at eight petabytes and
    // an amount in minor units well before that, and JSON has one number type.
    trafficBytes: record.specification.trafficBytes.toString(),
    deviceLimit: record.specification.deviceLimit,
    priceAmount: record.price === null ? null : record.price.amountMinor.toString(),
    priceCurrency: record.price === null ? null : record.price.currency,
    // In the order the operator wrote them. The projection copies, never sorts.
    displayLocations: [...record.display.displayLocations],
    displayFeatures: [...record.display.displayFeatures],
    serviceLocationLabel: record.display.serviceLocationLabel,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * The display the body carries, or what its absence means.
 *
 * A client on the previous release sends none of the three. On a CREATE that is the
 * empty display — the form had no field, and there is no earlier value to keep. On an
 * UPDATE it is null: keep the row's display, because an edit to the price from an old
 * form is not an instruction to delete every location and feature an operator typed. A
 * current client always sends all three, so a body with some of them is treated as a
 * statement about all three, the absent ones empty.
 */
function displayFrom(
  command: ProductWriteRequest,
  write: 'CREATE' | 'UPDATE',
): ProductDisplay | null {
  const absent =
    command.displayLocations === undefined &&
    command.displayFeatures === undefined &&
    command.serviceLocationLabel === undefined;
  if (absent && write === 'UPDATE') return null;
  return {
    displayLocations: command.displayLocations ?? [],
    displayFeatures: command.displayFeatures ?? [],
    serviceLocationLabel: command.serviceLocationLabel ?? null,
  };
}
