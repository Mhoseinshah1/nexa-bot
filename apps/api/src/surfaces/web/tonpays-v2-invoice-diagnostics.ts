import { tonPaysV2RefundStatusSchema, type TonPaysV2InvoiceDiagnostics } from '@nexa/contracts';
import type { GatewayInvoiceRecord } from '../../modules/commerce/payments/application/gateway-invoice-ports.js';

export function tonPaysV2InvoiceDiagnosticsOf(
  invoice: Pick<
    GatewayInvoiceRecord,
    | 'provider'
    | 'providerUnit'
    | 'requestAmount'
    | 'finalAmount'
    | 'tonPaysV2PaidAmount'
    | 'tonPaysV2RemainingAmount'
    | 'tonPaysV2PayerFee'
    | 'tonPaysV2MerchantFee'
    | 'tonPaysV2OverpaymentAmount'
    | 'creationAttempts'
    | 'creationRetryAt'
    | 'inquiryAttempts'
    | 'lastSuccessfulInquiryAt'
    | 'tonPaysV2RefundUrl'
    | 'nextInquiryAt'
  >,
  observedRefundStatus: string | null,
): TonPaysV2InvoiceDiagnostics | undefined {
  if (invoice.provider !== 'TONPAYS_V2' || invoice.providerUnit !== 'IRR') return undefined;
  const { requestAmount, finalAmount, tonPaysV2PayerFee: payerFee } = invoice;
  const adjustment =
    requestAmount === null || finalAmount === null || payerFee === undefined
      ? null
      : finalAmount - requestAmount - payerFee;
  const refund = tonPaysV2RefundStatusSchema.safeParse(observedRefundStatus);
  return {
    currency: invoice.providerUnit,
    requestAmount: requestAmount?.toString() ?? null,
    finalAmount: finalAmount?.toString() ?? null,
    paidAmount: invoice.tonPaysV2PaidAmount?.toString() ?? null,
    remainingAmount: invoice.tonPaysV2RemainingAmount?.toString() ?? null,
    payerFee: payerFee?.toString() ?? null,
    merchantFee: invoice.tonPaysV2MerchantFee?.toString() ?? null,
    uniqueAmountAdjustment: adjustment === null || adjustment < 0n ? null : adjustment.toString(),
    overpaymentAmount: invoice.tonPaysV2OverpaymentAmount?.toString() ?? null,
    refundStatus: refund.success ? refund.data : null,
    creationAttempts: invoice.creationAttempts,
    creationRetryAt: invoice.creationRetryAt?.toISOString() ?? null,
    inquiryAttempts: invoice.inquiryAttempts,
    ...(invoice.lastSuccessfulInquiryAt === undefined
      ? {}
      : { lastSuccessfulInquiryAt: invoice.lastSuccessfulInquiryAt?.toISOString() ?? null }),
    ...(invoice.tonPaysV2RefundUrl === undefined ? {} : { refundPageAvailable: true }),
    nextInquiryAt: invoice.nextInquiryAt?.toISOString() ?? null,
  };
}
