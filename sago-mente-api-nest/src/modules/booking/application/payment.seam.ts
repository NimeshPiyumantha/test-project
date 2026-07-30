/**
 * PAYMENT SEAM — the `payment` module is NOT ported yet, so the four
 * `payment.service` functions the Booking flow calls
 * (`ensureAcceptedBookingInvoice`, `cancelPendingPaymentsForBooking`,
 * `refundPaidBookingPayment`, `openCancellationRefundReview`) plus the Payment
 * reads used during enrichment / delivery / completion are reproduced here
 * against the RAW `payments` (+ `bookings`) collection via `@InjectConnection`
 * (the instruction-preferred seam). `PayoutEligibilityPolicy.getActiveDisputeStatuses`
 * is reproduced as a constant. Payment enum string values are frozen and mirror
 * `payment/payment.model.ts`.
 *
 * FAITHFULLY REPRODUCED (all DB writes reachable without the gateway):
 *   · cancelPendingPaymentsForBooking  (reward-release side-effect NOT reproduced)
 *   · openCancellationRefundReview     (full)
 *   · refundPaidBookingPayment — the review-approval write + the MANUAL
 *     (non-gateway) full-refund path incl. `finalizeFullRefund`
 *     (payment fields + Booking.paymentStatus + Invoice void +
 *     CommissionService.reverseCommissionForPayment).
 *
 * DOCUMENTED BLOCKERS (require the unported payment module / external gateway):
 *   · ensureAcceptedBookingInvoice — needs `calculateCheckoutAmounts`
 *     (rewards/discount/platform-fee) + `invoiceService.generateInvoice` +
 *     reward reservation. Implemented as a no-op that throws nothing (the caller
 *     wraps it in try/catch and only logs on failure); NO invoice is generated
 *     on acceptance until payment lands. Wire to the real
 *     `PaymentService.ensureAcceptedBookingInvoice` once payment is ported.
 *   · refundPaidBookingPayment — the GATEWAY-refundable branch (`requestRefund`
 *     → Stripe) cannot be executed here; such payments return "pending" instead
 *     of a possibly-immediate "refunded". Manual / pay-later payments are exact.
 *   · cancelPendingPaymentsForBooking — `releaseReservedRewardForPayment` not run.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { INVOICE_MODEL, InvoiceStatus } from '../../invoice/domain/invoice.schema';
import { CommissionService } from '../../referral/application/commission.service';

// ── Payment enums (PAYMENT SEAM — mirror `payment/payment.model.ts`) ──
export enum PaymentStatusEnum {
  PENDING = 'pending',
  PROCESSING = 'processing',
  AWAITING_PROOF = 'awaiting_proof',
  PAID = 'paid',
  FAILED = 'failed',
  REFUNDED = 'refunded',
  CANCELLED = 'cancelled',
}

export enum PayoutStatus {
  PENDING = 'pending',
  PAID = 'paid',
  HELD = 'held',
}

export enum RefundRequestStatus {
  NONE = 'none',
  PENDING_PROVIDER = 'pending_provider',
  PENDING_ADMIN = 'pending_admin',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export enum RefundFlowOwner {
  USER = 'user',
  PROVIDER = 'provider',
}

const MANUAL_CONFIRMATION_TRANSACTION_ID = 'manual-confirmation';

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function isGatewayRefundablePayment(payment: any): boolean {
  return Boolean(
    payment.gatewayTransactionId &&
      payment.gatewayTransactionId !== MANUAL_CONFIRMATION_TRANSACTION_ID,
  );
}

/**
 * Reproduces `PayoutEligibilityPolicy.getActiveDisputeStatuses()` — the refund
 * statuses that block payout / customer completion.
 */
export const PAYOUT_ACTIVE_DISPUTE_STATUSES: string[] = [
  RefundRequestStatus.PENDING_PROVIDER,
  RefundRequestStatus.PENDING_ADMIN,
];

@Injectable()
export class BookingPaymentSeamService {
  private readonly logger = new Logger(BookingPaymentSeamService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(INVOICE_MODEL) private readonly invoiceModel: Model<any>,
    private readonly commission: CommissionService,
  ) {}

  private get payments() {
    return this.connection.collection('payments');
  }

  private get bookings() {
    return this.connection.collection('bookings');
  }

  getActiveDisputeStatuses(): string[] {
    return PAYOUT_ACTIVE_DISPUTE_STATUSES;
  }

  // ── Payment reads used by enrichment / delivery / completion ──

  /** Paid payments for a batch of bookings (appendCustomerActionsBatch). */
  async findPaidPaymentsForBookings(bookingIds: Array<string | Types.ObjectId>): Promise<any[]> {
    if (!bookingIds.length) return [];
    return this.payments
      .find({ bookingId: { $in: bookingIds }, status: PaymentStatusEnum.PAID })
      .toArray();
  }

  /** Latest paid payment for a booking. */
  async findPaidPaymentForBooking(bookingId: string | Types.ObjectId): Promise<any | null> {
    return this.payments.findOne({ bookingId, status: PaymentStatusEnum.PAID });
  }

  /** Set the settlement clock on the paid payment when a booking is delivered. */
  async setSettlementOnDeliver(
    bookingId: string | Types.ObjectId,
    settlementDate: Date,
  ): Promise<void> {
    await this.payments.updateOne(
      { bookingId, status: PaymentStatusEnum.PAID, settlementAvailableAt: null },
      { $set: { settlementAvailableAt: settlementDate } },
    );
  }

  /** Immediately release settlement (customer acknowledged delivery). */
  async releaseSettlementNow(paymentId: string | Types.ObjectId): Promise<void> {
    await this.payments.updateOne(
      { _id: paymentId } as any,
      { $set: { settlementAvailableAt: new Date() } },
    );
  }

  // ── payment.service.ensureAcceptedBookingInvoice (BLOCKER — see file header) ──
  async ensureAcceptedBookingInvoice(booking: {
    _id: Types.ObjectId;
  }): Promise<void> {
    this.logger.warn(
      `ensureAcceptedBookingInvoice seam: invoice generation NOT reproduced for booking ${String(
        booking._id,
      )} (payment module not ported — needs calculateCheckoutAmounts + invoiceService.generateInvoice)`,
    );
  }

  // ── payment.service.cancelPendingPaymentsForBooking ──
  async cancelPendingPaymentsForBooking(bookingId: Types.ObjectId): Promise<number> {
    const pending = await this.payments
      .find({
        bookingId,
        status: { $in: [PaymentStatusEnum.PENDING, PaymentStatusEnum.AWAITING_PROOF] },
      })
      .toArray();

    for (const payment of pending) {
      // NOTE: releaseReservedRewardForPayment NOT reproduced (payment module not ported).
      await this.payments.updateOne(
        { _id: payment._id },
        {
          $set: {
            status: PaymentStatusEnum.CANCELLED,
            gatewayOrderId: null,
            gatewayTransactionId: null,
            reminderSentAt: null,
          },
        },
      );
    }

    return pending.length;
  }

  // ── payment.service.finalizeFullRefund (reproduced) ──
  private async finalizeFullRefund(payment: any): Promise<void> {
    await this.payments.updateOne(
      { _id: payment._id },
      {
        $set: {
          status: PaymentStatusEnum.REFUNDED,
          refundedAt: new Date(),
          providerPayoutStatus: PayoutStatus.HELD,
          providerPayoutAmount: 0,
          providerPayoutAmountLkr: 0,
          platformFeeAmount: 0,
          platformFeeAmountLkr: 0,
          payoutRequestId: null,
          refundRequestPercent: payment.refundRequestPercent ?? 100,
          refundRequestAmount: payment.refundRequestAmount ?? roundMoney(payment.totalAmount),
        },
      },
    );

    await this.bookings.updateOne(
      { _id: payment.bookingId } as any,
      { $set: { paymentStatus: 'refunded' } },
    );

    // Clawback: if this booking's payment funded a marketing commission still
    // within its window, reverse it.
    await this.commission.reverseCommissionForPayment(
      String(payment.bookingId),
      'qualifying booking refunded',
    );

    await this.invoiceModel.findOneAndUpdate(
      { paymentId: payment._id, status: { $ne: InvoiceStatus.VOID } },
      { status: InvoiceStatus.VOID },
    );
  }

  // ── payment.service.refundPaidBookingPayment ──
  async refundPaidBookingPayment(
    bookingId: string | Types.ObjectId,
    reason: string,
    reviewedBy = 'system',
    refundFlowOwner: RefundFlowOwner = RefundFlowOwner.USER,
  ): Promise<{
    status: 'not_applicable' | 'refunded' | 'pending';
    paymentId?: string;
    paymentRef?: string;
    refundId?: string;
  }> {
    const payment = await this.payments.findOne(
      {
        bookingId,
        status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
      },
      { sort: { createdAt: -1 } },
    );

    if (!payment) {
      return { status: 'not_applicable' as const };
    }

    if (payment.status === PaymentStatusEnum.REFUNDED) {
      return {
        status: 'refunded' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
        refundId: 'already-refunded',
      };
    }

    if (payment.refundRequestStatus === RefundRequestStatus.APPROVED) {
      return {
        status: 'pending' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
        refundId: 'already-approved',
      };
    }

    const now = new Date();
    await this.payments.updateOne(
      { _id: payment._id },
      {
        $set: {
          refundRequestStatus: RefundRequestStatus.APPROVED,
          refundFlowOwner,
          refundRequestedAt: payment.refundRequestedAt ?? now,
          refundReason: reason,
          providerRefundDecision: null,
          providerRefundDecisionAt: null,
          providerRefundResponseNote: null,
          refundReviewedBy: reviewedBy,
          refundReviewedAt: now,
          refundRejectionReason: null,
        },
      },
    );
    payment.refundRequestStatus = RefundRequestStatus.APPROVED;

    if (!isGatewayRefundablePayment(payment)) {
      await this.finalizeFullRefund(payment);
      return {
        status: 'refunded' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
        refundId: 'manual-refund',
      };
    }

    // GATEWAY-refundable payment — `requestRefund` (Stripe) is NOT reproducible
    // in this seam (payment module not ported). The backend would fire the
    // gateway refund and return "refunded" on immediate success, else "pending".
    // We return "pending" so the caller does NOT prematurely flip paymentStatus.
    this.logger.warn(
      `refundPaidBookingPayment seam: gateway refund NOT reproduced for payment ${payment._id.toString()} (payment module not ported); returning "pending"`,
    );
    return {
      status: 'pending' as const,
      paymentId: payment._id.toString(),
      paymentRef: payment.paymentRef,
      refundId: 'gateway-not-reproduced',
    };
  }

  // ── payment.service.openCancellationRefundReview (reproduced full) ──
  async openCancellationRefundReview(
    bookingId: string | Types.ObjectId,
    percent: number,
    reason: string,
  ): Promise<{
    status: 'not_applicable' | 'refunded' | 'no_refund' | 'already_in_review' | 'pending_provider';
    paymentRef?: string;
    percent?: number;
    amount?: number;
    currency?: string;
  }> {
    const payment = await this.payments.findOne(
      {
        bookingId,
        status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
      },
      { sort: { createdAt: -1 } },
    );

    if (!payment) return { status: 'not_applicable' as const };
    if (payment.status === PaymentStatusEnum.REFUNDED) {
      return { status: 'refunded' as const, paymentRef: payment.paymentRef };
    }
    if (percent <= 0) {
      return { status: 'no_refund' as const, paymentRef: payment.paymentRef };
    }
    if (
      payment.refundRequestStatus === RefundRequestStatus.PENDING_ADMIN ||
      payment.refundRequestStatus === RefundRequestStatus.APPROVED
    ) {
      return { status: 'already_in_review' as const, paymentRef: payment.paymentRef };
    }

    const amount = roundMoney(payment.totalAmount * (percent / 100));
    const now = new Date();
    await this.payments.updateOne(
      { _id: payment._id },
      {
        $set: {
          refundRequestStatus: RefundRequestStatus.PENDING_PROVIDER,
          refundFlowOwner: RefundFlowOwner.USER,
          refundRequestedAt: payment.refundRequestedAt ?? now,
          refundReason: reason,
          refundRequestPercent: percent,
          refundRequestAmount: amount,
          providerRefundDecision: null,
          providerRefundDecisionAt: null,
          providerRefundResponseNote: null,
          refundReviewedBy: null,
          refundReviewedAt: null,
          refundRejectionReason: null,
        },
      },
    );

    return {
      status: 'pending_provider' as const,
      paymentRef: payment.paymentRef,
      percent,
      amount,
      currency: payment.currency,
    };
  }
}
