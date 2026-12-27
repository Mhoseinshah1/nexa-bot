import {
  MINIAPP_RECEIPT_MAX_BYTES,
  type ActorContext,
  type IdempotencyStore,
} from '@nexa/contracts';
import type { GatewayReceiptCaptureService } from '../../payments/application/gateway-receipt-capture.service.js';
import { checkReceiptImage } from '../domain/receipt-image.js';
import { uploadMiniAppReceiptFile } from './miniapp-receipt.service.js';
import type { MiniAppContext } from './miniapp-session.service.js';
import type { ReceiptImageUploader } from './ports.js';

/**
 * A receipt for a provider's own card (TonPays Telegram), sent from the digital shop's page. The
 * image goes through the bot's chat with the buyer, as the Mini App's does, so the worker that
 * hands it to the provider reads one kind of file. The rules are the capture service's.
 */
export class DigitalProviderReceiptService {
  constructor(
    private readonly deps: {
      readonly captures: Pick<GatewayReceiptCaptureService, 'openReceiptCapture' | 'receivePhoto'>;
      readonly uploader: ReceiptImageUploader;
      readonly idempotency: IdempotencyStore;
    },
  ) {}

  async submit(
    context: MiniAppContext,
    actor: ActorContext,
    input: {
      readonly paymentId: string;
      readonly bytes: Uint8Array;
      readonly declaredMimeType: string;
      readonly idempotencyKey: string;
    },
  ): Promise<boolean> {
    const image = checkReceiptImage({ ...input, maxBytes: MINIAPP_RECEIPT_MAX_BYTES });
    if (image.outcome === 'REFUSED') return false;
    const target = {
      customerId: context.customer.id,
      botInstanceId: context.botInstanceId,
      paymentId: input.paymentId,
    };
    const capture = await this.deps.captures.openReceiptCapture(context.scope, actor, target);
    if (capture === null) return false;
    const file = await uploadMiniAppReceiptFile(this.deps, context, input, image.mimeType);
    const received = await this.deps.captures.receivePhoto(context.scope, actor, {
      ...target,
      file,
      expectedPaymentId: capture.paymentId,
    });
    return received === 'QUEUED' || received === 'ALREADY_SENT';
  }
}
