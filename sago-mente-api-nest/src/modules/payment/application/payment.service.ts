/**
 * Ported from `sago-mente-backend/src/modules/payment/payment.service.ts`.
 * Business logic is copied VERBATIM. Seams:
 *   · `ApiError`                          → `ApiException`
 *   · `logger` (pino)                     → Nest `Logger` (`.info` → `.log`)
 *   · `Payment` (real model — this module OWNS it) → injected model
 *   · `Booking` (NOT ported)              → loose `strict:false` seam model
 *   · `Invoice` / `Provider` / `Proposal` / `UserProfile` (ported schemas) → injected models
 *   · `invoiceService.generateInvoice`    → `InvoiceService`
 *   · `reverseCommissionForPayment`       → `CommissionService`
 *   · reward reserve/consume/release      → `RewardFulfillmentService`
 *   · `convertAmountToLkr` / `getCurrencyRatesSnapshot` → currency fn + `CurrencyService`
 *   · payout suspend/cancel/restore       → `PayoutService`
 *   · `publishNotification*` / `NotificationEvent` → `NotificationPublisherService`
 *   · `deleteStoredFile`                  → `FileStorageService`
 *   · `getRuntimePaymentEconomicsConfig`  → `PaymentEconomicsService`
 *   · payment-gateway lib fns             → `PaymentGatewayClient`
 *   · dynamic `import("../booking/booking.service").finalizeSlotOnPayment`
 *                                          → `BookingFinalizeSeamService` (PARTIAL — see seam header)
 *   · `isNoRefundCancellationWindow`      → module-local refund-policy (Booking not ported)
 *   · `appConfig.payment.*` / `appConfig.clientUrl` / `mongoose.connection.db`
 *                                          → ConfigService / `@InjectConnection`
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { InvoiceService } from '../../invoice/application/invoice.service';
import { CommissionService } from '../../referral/application/commission.service';
import { RewardFulfillmentService } from '../../incentive/application/reward-fulfillment.service';
import { PayoutService } from '../../payout/application/payout.service';
import { FileStorageService } from '../../files/file-storage.service';
import {
  CurrencyService,
  convertAmountToLkr,
} from '../../currency/application/currency.service';
import { INVOICE_MODEL, InvoiceStatus } from '../../invoice/domain/invoice.schema';
import { PROVIDER_MODEL } from '../../provider/domain/provider.schema';
import {
  PaymentInfoVerificationStatus,
  ProviderStatus,
} from '../../provider/domain/provider.schema';
import { USER_PROFILE_MODEL } from '../../user/domain/user-profile.schema';
import { PROPOSAL_MODEL } from '../../proposal/domain/proposal.schema';
import {
  PAYMENT_MODEL,
  type IPayment,
  PaymentOption,
  PaymentStatusEnum,
  PayoutStatus,
  ProviderRefundDecision,
  RefundFlowOwner,
  RefundRequestStatus,
} from '../domain/payment.schema';
import {
  BOOKING_MODEL,
  BookingDeclineReason,
  BookingStatus,
  BookingCompletionSource,
} from '../../booking/domain/booking.schema';
import { BookingService } from '../../booking/application/booking.service';
import { PaymentEconomicsService } from './payment-economics.service';
import { isNoRefundCancellationWindow } from './refund-policy';
import {
  PayoutEligibilityPolicy,
  EarningStatus,
} from './payout-eligibility.policy';
import {
  PaymentGatewayClient,
  type RefundResponse,
} from '../infrastructure/payment-gateway.client';

/** LKR equivalents frozen onto a Payment so invoice figures never drift. */
type LkrCompanion = {
  exchangeRateToLkr: number | null;
  totalAmountLkr: number | null;
  platformFeeAmountLkr: number | null;
  providerPayoutAmountLkr: number | null;
};

type RewardCheckoutApplication = {
  rewardFulfillmentId: Types.ObjectId | null;
  rewardBenefitType: string | null;
  rewardBenefitName: string | null;
  rewardBenefitAmount: number;
  rewardBenefitAmountLkr: number;
};

type CheckoutAmounts = RewardCheckoutApplication & {
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  totalAmount: number;
  platformFeePercent: number;
  platformFeeAmount: number;
  providerPayoutAmount: number;
  lkr: LkrCompanion;
};

const MANUAL_CONFIRMATION_TRANSACTION_ID = 'manual-confirmation';

function parseBudgetAmountFromText(value: string): number | null {
  const matches = value.match(/\d[\d,]*(?:\.\d+)?/g);
  if (!matches || matches.length === 0) return null;

  const amounts = matches
    .map((entry) => Number(entry.replace(/,/g, '')))
    .filter((entry) => Number.isFinite(entry) && entry > 0);

  if (amounts.length === 0) return null;
  return Math.max(...amounts);
}

function toFiniteNumber(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function toMinorCurrencyUnit(amount: number): number {
  return Math.round(roundMoney(amount) * 100);
}

function clampRefundAmount(payment: { totalAmount: number }, amount: number): number {
  const total = roundMoney(payment.totalAmount);
  return roundMoney(Math.min(Math.max(amount, 0), total));
}

function isFullRefundAmount(payment: { totalAmount: number }, amount: number): boolean {
  return clampRefundAmount(payment, amount) >= roundMoney(payment.totalAmount);
}

function resolveApprovedRefundAmount(payment: IPayment): number {
  const recommended = toFiniteNumber(payment.refundRequestAmount);
  const amount =
    recommended !== null && recommended > 0
      ? recommended
      : (toFiniteNumber(payment.totalAmount) ?? 0);
  return clampRefundAmount(payment, amount);
}

function refundPercentFor(payment: IPayment, refundAmount: number): number {
  const storedPercent = toFiniteNumber(payment.refundRequestPercent);
  if (storedPercent !== null) return storedPercent;
  if (!payment.totalAmount) return 0;
  return roundMoney((refundAmount / payment.totalAmount) * 100);
}

function resolveRefundFlowOwner(payment: Pick<IPayment, 'refundFlowOwner'>): RefundFlowOwner {
  return payment.refundFlowOwner === RefundFlowOwner.PROVIDER
    ? RefundFlowOwner.PROVIDER
    : RefundFlowOwner.USER;
}

function formatPaymentMethodLabel(
  payment: Pick<IPayment, 'paymentMethod' | 'paymentOption'>,
): string {
  const rawMethod = payment.paymentMethod?.trim();
  if (rawMethod) {
    const normalized = rawMethod.toLowerCase().replace(/[_-]+/g, ' ');
    if (normalized === 'saved card' || normalized === 'card' || normalized === 'stripe') {
      return 'Credit Card';
    }
    return normalized.replace(/\b\w/g, (char) => char.toUpperCase());
  }

  return payment.paymentOption === PaymentOption.PAY_LATER ? 'Pay Later' : 'Credit Card';
}

function proratedLkrAmount(
  payment: IPayment,
  amount: number,
  fallbackField: 'platformFeeAmountLkr' | 'providerPayoutAmountLkr',
): number | null {
  const rate = toFiniteNumber(payment.exchangeRateToLkr);
  if (rate !== null && rate > 0) return roundMoney(amount * rate);

  const totalLkr = toFiniteNumber(payment.totalAmountLkr);
  if (totalLkr !== null && payment.totalAmount > 0) {
    return roundMoney(totalLkr * (amount / payment.totalAmount));
  }

  const fallback =
    fallbackField === 'platformFeeAmountLkr'
      ? toFiniteNumber(payment.platformFeeAmountLkr)
      : toFiniteNumber(payment.providerPayoutAmountLkr);
  return fallback;
}

function lkrAmountExpr(lkrField: string, fallbackField: string): Record<string, unknown> {
  return { $ifNull: [`$${lkrField}`, `$${fallbackField}`] };
}

function platformFeeAmountLkrExpr(): Record<string, unknown> {
  return lkrAmountExpr('platformFeeAmountLkr', 'platformFeeAmount');
}

function providerPayoutAmountLkrExpr(): Record<string, unknown> {
  return lkrAmountExpr('providerPayoutAmountLkr', 'providerPayoutAmount');
}

function refundAmountLkrExpr(): Record<string, unknown> {
  const refundRequestAmount = { $ifNull: ['$refundRequestAmount', 0] };
  const totalAmountLkrExpr = lkrAmountExpr('totalAmountLkr', 'totalAmount');
  const proratedRefundLkr = {
    $cond: [
      {
        $and: [{ $gt: ['$totalAmount', 0] }, { $ne: ['$totalAmountLkr', null] }],
      },
      { $multiply: ['$totalAmountLkr', { $divide: [refundRequestAmount, '$totalAmount'] }] },
      {
        $cond: [
          {
            $and: [{ $ne: ['$exchangeRateToLkr', null] }, { $gt: ['$exchangeRateToLkr', 0] }],
          },
          { $multiply: [refundRequestAmount, '$exchangeRateToLkr'] },
          refundRequestAmount,
        ],
      },
    ],
  };

  return {
    $cond: [{ $gt: [refundRequestAmount, 0] }, proratedRefundLkr, totalAmountLkrExpr],
  };
}

/**
 * Enforce "Pay Now only after acceptance": a booking is payable only while it is ACCEPTED
 * (provider approved) and within its payment window. Throws otherwise. CONFIRMED is allowed
 * for idempotency (e.g. a retried checkout for an already-won booking).
 */
function assertBookingPayable(booking: {
  status: BookingStatus;
  paymentStatus: string;
  paymentDueAt?: Date | null;
}) {
  if (booking.paymentStatus === 'paid') {
    throw ApiException.badRequest('Booking is already paid');
  }
  if (booking.status === BookingStatus.PENDING) {
    throw ApiException.badRequest(
      'This booking is awaiting provider approval — payment opens once the provider accepts it',
    );
  }
  if (![BookingStatus.ACCEPTED, BookingStatus.CONFIRMED].includes(booking.status)) {
    throw ApiException.badRequest(`Cannot create payment for a ${booking.status} booking`);
  }
  if (
    booking.status === BookingStatus.ACCEPTED &&
    booking.paymentDueAt &&
    booking.paymentDueAt.getTime() < Date.now()
  ) {
    throw ApiException.badRequest(
      'Your booking is released as you have not made payment within 3 days upon the acceptance of booking.',
    );
  }
}

function isGatewayRefundablePayment(payment: { gatewayTransactionId?: string | null }) {
  return Boolean(
    payment.gatewayTransactionId &&
      payment.gatewayTransactionId !== MANUAL_CONFIRMATION_TRANSACTION_ID,
  );
}

const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly notifications: NotificationPublisherService,
    private readonly invoiceService: InvoiceService,
    private readonly commissionService: CommissionService,
    private readonly rewardFulfillment: RewardFulfillmentService,
    private readonly payoutService: PayoutService,
    private readonly currencyService: CurrencyService,
    private readonly economics: PaymentEconomicsService,
    private readonly bookingService: BookingService,
    private readonly gateway: PaymentGatewayClient,
    private readonly files: FileStorageService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(PAYMENT_MODEL) private readonly Payment: Model<IPayment>,
    @InjectModel(BOOKING_MODEL) private readonly Booking: Model<Record<string, any>>,
    @InjectModel(INVOICE_MODEL) private readonly Invoice: Model<Record<string, any>>,
    @InjectModel(PROVIDER_MODEL) private readonly Provider: Model<Record<string, any>>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: Model<Record<string, any>>,
    @InjectModel(PROPOSAL_MODEL) private readonly Proposal: Model<Record<string, any>>,
  ) {}

  // Discount and due-day economics are env-driven. Platform commission can be
  // updated by admins at runtime and falls back to the env value.
  // PAY_NOW_DISCOUNT_PERCENT / PAY_LATER_DUE_DAYS are added to env.schema by
  // synthesis (see returned envSchemaSnippet); read untyped until then.
  private get DISCOUNT_PERCENT_PAY_NOW(): number {
    return Number(
      (this.config as unknown as ConfigService).get<number>('PAY_NOW_DISCOUNT_PERCENT'),
    );
  }

  private get PAY_LATER_DUE_DAYS(): number {
    return Number(
      (this.config as unknown as ConfigService).get<number>('PAY_LATER_DUE_DAYS'),
    );
  }

  private get clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0];
  }

  /**
   * Convert the commission split into LKR using the rate the booking froze at
   * transaction time. Falls back to the live FX snapshot only for legacy
   * bookings that never stored a rate; returns nulls if FX is unavailable so
   * the UI can gracefully show just the original currency.
   */
  private async computeLkrCompanion(
    booking: { currency?: string; exchangeRateToLkr?: number | null },
    amounts: {
      totalAmount: number;
      platformFeeAmount: number;
      providerPayoutAmount: number;
    },
  ): Promise<LkrCompanion> {
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const currency = String(booking.currency ?? '').toUpperCase();

    if (currency === 'LKR') {
      return {
        exchangeRateToLkr: 1,
        totalAmountLkr: round2(amounts.totalAmount),
        platformFeeAmountLkr: round2(amounts.platformFeeAmount),
        providerPayoutAmountLkr: round2(amounts.providerPayoutAmount),
      };
    }

    const frozen = booking.exchangeRateToLkr;
    if (typeof frozen === 'number' && Number.isFinite(frozen) && frozen > 0) {
      return {
        exchangeRateToLkr: frozen,
        totalAmountLkr: round2(amounts.totalAmount * frozen),
        platformFeeAmountLkr: round2(amounts.platformFeeAmount * frozen),
        providerPayoutAmountLkr: round2(amounts.providerPayoutAmount * frozen),
      };
    }

    try {
      const snapshot = await this.currencyService.getCurrencyRatesSnapshot();
      const total = convertAmountToLkr(amounts.totalAmount, booking.currency, snapshot);
      const fee = convertAmountToLkr(amounts.platformFeeAmount, booking.currency, snapshot);
      const payout = convertAmountToLkr(amounts.providerPayoutAmount, booking.currency, snapshot);
      return {
        exchangeRateToLkr: total.exchangeRateToLkr ?? null,
        totalAmountLkr: total.amountLkr,
        platformFeeAmountLkr: fee.amountLkr,
        providerPayoutAmountLkr: payout.amountLkr,
      };
    } catch {
      return {
        exchangeRateToLkr: null,
        totalAmountLkr: null,
        platformFeeAmountLkr: null,
        providerPayoutAmountLkr: null,
      };
    }
  }

  private async resolveCheckoutIdentity(
    userId: string,
    email: string,
    name: string,
  ): Promise<{ email: string; name: string }> {
    const emailTrimmed = email.trim();
    const nameTrimmed = name.trim();

    if (emailTrimmed && nameTrimmed) {
      return { email: emailTrimmed, name: nameTrimmed };
    }

    const profile = await this.UserProfile.findOne({ userId })
      .select('firstName lastName email')
      .lean();

    const profileEmail = profile?.email?.trim() ?? '';
    const profileName = `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim();

    const resolvedEmail = emailTrimmed || profileEmail;
    const resolvedName = nameTrimmed || profileName || 'Customer';

    if (!resolvedEmail) {
      throw ApiException.badRequest('Billing email is required to start checkout');
    }

    return { email: resolvedEmail, name: resolvedName };
  }

  private async resolveCheckoutBookingAmount(booking: {
    _id: Types.ObjectId | string;
    proposalId?: Types.ObjectId | string | null;
    totalPrice: number;
    unitPrice?: number;
  }): Promise<number> {
    if (booking.totalPrice > 0) {
      return booking.totalPrice;
    }

    if (!booking.proposalId) {
      return booking.totalPrice;
    }

    const proposal = await this.Proposal.findById(booking.proposalId)
      .select('proposedBudget budgetMode coverLetter')
      .lean();

    if (!proposal) {
      return booking.totalPrice;
    }

    const explicitBudget =
      typeof proposal.proposedBudget === 'number' &&
      Number.isFinite(proposal.proposedBudget) &&
      proposal.proposedBudget > 0
        ? proposal.proposedBudget
        : null;

    const budgetAccepted =
      proposal.budgetMode === 'accept' ||
      /accepts customer'?s budget/i.test(proposal.coverLetter ?? '');
    const linePattern = budgetAccepted
      ? /^Customer budget:\s*(.+)$/im
      : /^Proposed budget:\s*(.+)$/im;
    const lineMatch =
      (proposal.coverLetter ?? '').match(linePattern) ??
      (proposal.coverLetter ?? '').match(/^Customer budget:\s*(.+)$/im);
    const parsedBudget = lineMatch?.[1] ? parseBudgetAmountFromText(lineMatch[1]) : null;
    const resolvedAmount = explicitBudget ?? parsedBudget ?? booking.totalPrice;

    if (resolvedAmount > 0) {
      await this.Booking.findByIdAndUpdate(booking._id, {
        unitPrice: resolvedAmount,
        totalPrice: resolvedAmount,
      });
    }

    return resolvedAmount;
  }

  private async calculateCheckoutAmounts(params: {
    paymentId: Types.ObjectId;
    userId: string;
    booking: {
      currency?: string;
      exchangeRateToLkr?: number | null;
    };
    subtotal: number;
    paymentOption: PaymentOption;
  }): Promise<CheckoutAmounts> {
    const discountPercent =
      params.paymentOption === PaymentOption.PAY_NOW ? this.DISCOUNT_PERCENT_PAY_NOW : 0;
    const discountAmount = Math.round((params.subtotal * discountPercent) / 100);
    const subtotalAfterBaseDiscount = Math.max(0, params.subtotal - discountAmount);

    const rewardApplication = await this.rewardFulfillment.reserveBestFinancialRewardForCheckout({
      userId: params.userId,
      subtotalAfterBaseDiscount,
      currency: String(params.booking.currency ?? 'MYR'),
      exchangeRateToLkr: params.booking.exchangeRateToLkr ?? null,
      paymentId: params.paymentId,
    });

    const rewardBenefitAmount = rewardApplication?.benefitAmount ?? 0;
    const rewardBenefitAmountLkr = rewardApplication?.benefitAmountLkr ?? 0;
    const totalAmount = Math.max(0, subtotalAfterBaseDiscount - rewardBenefitAmount);
    const economics = await this.economics.getRuntimePaymentEconomicsConfig();
    const platformFeePercent = economics.platformFeePercent;
    const platformFeeAmount = Math.round((subtotalAfterBaseDiscount * platformFeePercent) / 100);
    const providerPayoutAmount = subtotalAfterBaseDiscount - platformFeeAmount;
    const lkr = await this.computeLkrCompanion(params.booking, {
      totalAmount,
      platformFeeAmount,
      providerPayoutAmount,
    });

    return {
      subtotal: params.subtotal,
      discountPercent,
      discountAmount,
      totalAmount,
      platformFeePercent,
      platformFeeAmount,
      providerPayoutAmount,
      lkr,
      rewardFulfillmentId: rewardApplication?.fulfillment._id ?? null,
      rewardBenefitType: rewardApplication?.fulfillment.fulfillmentType ?? null,
      rewardBenefitName: rewardApplication?.label ?? null,
      rewardBenefitAmount,
      rewardBenefitAmountLkr,
    };
  }

  getPaymentEconomicsConfig = () => this.economics.getRuntimePaymentEconomicsConfig();

  updatePaymentEconomicsConfig = async (
    data: { platformFeePercent: unknown },
    adminId?: string,
  ) => this.economics.updateRuntimePaymentEconomicsConfig(data, adminId);

  ensureAcceptedBookingInvoice = async (booking: {
    _id: Types.ObjectId;
    userId: string;
    providerId: Types.ObjectId;
    totalPrice: number;
    currency: string;
    exchangeRateToLkr?: number | null;
  }): Promise<IPayment> => {
    let payment = await this.Payment.findOne({
      bookingId: booking._id,
      status: { $nin: [PaymentStatusEnum.CANCELLED, PaymentStatusEnum.FAILED] },
    });

    if (!payment) {
      payment = new this.Payment({
        bookingId: booking._id,
        userId: booking.userId,
        providerId: booking.providerId,
        currency: booking.currency,
        paymentOption: PaymentOption.PAY_NOW,
        paymentMethod: null,
        status: PaymentStatusEnum.PENDING,
        billingInfo: null,
        dueDate: null,
      });
    } else if (payment.status === PaymentStatusEnum.PAID) {
      return payment;
    } else if (payment.rewardFulfillmentId) {
      await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
    }

    const amounts = await this.calculateCheckoutAmounts({
      paymentId: payment._id,
      userId: booking.userId,
      booking,
      subtotal: booking.totalPrice,
      paymentOption: PaymentOption.PAY_NOW,
    });

    payment.set({
      subtotal: amounts.subtotal,
      discountPercent: amounts.discountPercent,
      discountAmount: amounts.discountAmount,
      totalAmount: amounts.totalAmount,
      currency: booking.currency,
      platformFeePercent: amounts.platformFeePercent,
      platformFeeAmount: amounts.platformFeeAmount,
      providerPayoutAmount: amounts.providerPayoutAmount,
      ...amounts.lkr,
      paymentOption: PaymentOption.PAY_NOW,
      status: PaymentStatusEnum.PENDING,
      dueDate: null,
      paymentMethod: null,
      paymentProof: null,
      reminderSentAt: null,
      gatewayOrderId: null,
      gatewayTransactionId: null,
      rewardFulfillmentId: amounts.rewardFulfillmentId,
      rewardBenefitType: amounts.rewardBenefitType,
      rewardBenefitName: amounts.rewardBenefitName,
      rewardBenefitAmount: amounts.rewardBenefitAmount,
      rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
    });
    await payment.save();

    await this.invoiceService.generateInvoice(String(payment._id));
    return payment;
  };

  cancelPendingPaymentsForBooking = async (bookingId: Types.ObjectId): Promise<number> => {
    const payments = await this.Payment.find({
      bookingId,
      status: { $in: [PaymentStatusEnum.PENDING, PaymentStatusEnum.AWAITING_PROOF] },
    });

    for (const payment of payments) {
      if (payment.rewardFulfillmentId) {
        await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
      }
      payment.set({
        status: PaymentStatusEnum.CANCELLED,
        gatewayOrderId: null,
        gatewayTransactionId: null,
        reminderSentAt: null,
      });
      await payment.save();
    }

    return payments.length;
  };

  private async finalizeFullRefund(payment: IPayment) {
    payment.set({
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
    });
    await payment.save();

    await this.Booking.findByIdAndUpdate(payment.bookingId, {
      paymentStatus: 'refunded',
    });

    // Clawback: if this booking's payment funded a marketing commission that is
    // still within its window (accrued/approved, not yet paid), reverse it.
    await this.commissionService.reverseCommissionForPayment(
      String(payment.bookingId),
      'qualifying booking refunded',
    );

    await this.Invoice.findOneAndUpdate(
      { paymentId: payment._id, status: { $ne: InvoiceStatus.VOID } },
      { status: InvoiceStatus.VOID },
    );
  }

  private async finalizePartialRefund(payment: IPayment, refundAmount: number) {
    const amount = clampRefundAmount(payment, refundAmount);
    const retainedAmount = roundMoney(Math.max(0, payment.totalAmount - amount));
    const platformFeePercent = toFiniteNumber(payment.platformFeePercent) ?? 0;
    const platformFeeAmount = roundMoney((retainedAmount * platformFeePercent) / 100);
    const providerPayoutAmount = roundMoney(Math.max(0, retainedAmount - platformFeeAmount));

    payment.set({
      refundedAt: new Date(),
      payoutRequestId: null,
      refundRequestPercent: refundPercentFor(payment, amount),
      refundRequestAmount: amount,
      platformFeeAmount,
      providerPayoutAmount,
      platformFeeAmountLkr: proratedLkrAmount(payment, platformFeeAmount, 'platformFeeAmountLkr'),
      providerPayoutAmountLkr: proratedLkrAmount(
        payment,
        providerPayoutAmount,
        'providerPayoutAmountLkr',
      ),
      providerPayoutStatus:
        payment.providerPayoutStatus === PayoutStatus.PAID
          ? PayoutStatus.PAID
          : PayoutStatus.PENDING,
    });
    await payment.save();
  }

  refundPaidBookingPayment = async (
    bookingId: string | Types.ObjectId,
    reason: string,
    reviewedBy = 'system',
    refundFlowOwner: RefundFlowOwner = RefundFlowOwner.USER,
  ) => {
    const payment = await this.Payment.findOne({
      bookingId,
      status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
    }).sort({ createdAt: -1 });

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
    payment.set({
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
    });
    await payment.save();

    if (!isGatewayRefundablePayment(payment)) {
      await this.finalizeFullRefund(payment);
      return {
        status: 'refunded' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
        refundId: 'manual-refund',
      };
    }

    const result = await this.gateway.requestRefund({
      transactionId: payment.gatewayTransactionId!,
      reason,
    });

    if (result.status === 'succeeded') {
      await this.finalizeFullRefund(payment);
      return {
        status: 'refunded' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
        refundId: result.refundId,
      };
    }

    return {
      status: 'pending' as const,
      paymentId: payment._id.toString(),
      paymentRef: payment.paymentRef,
      refundId: result.refundId,
    };
  };

  openProviderInitiatedRefundReview = async (
    bookingId: string | Types.ObjectId,
    reason: string,
    decision?: ProviderRefundDecision,
    note?: string,
  ) => {
    const payment = await this.Payment.findOne({
      bookingId,
      status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
    }).sort({ createdAt: -1 });

    if (!payment) {
      return { status: 'not_applicable' as const };
    }

    if (payment.status === PaymentStatusEnum.REFUNDED) {
      return {
        status: 'refunded' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
      };
    }

    if (
      payment.refundRequestStatus === RefundRequestStatus.PENDING_ADMIN ||
      payment.refundRequestStatus === RefundRequestStatus.APPROVED
    ) {
      return {
        status: 'already_in_review' as const,
        paymentId: payment._id.toString(),
        paymentRef: payment.paymentRef,
      };
    }

    const trimmedReason = reason.trim();
    const trimmedNote = (note ?? '').trim();
    if (!trimmedReason) {
      throw ApiException.badRequest('Refund review reason is required.');
    }

    const update: Partial<IPayment> = {
      refundRequestStatus: decision
        ? RefundRequestStatus.PENDING_ADMIN
        : RefundRequestStatus.PENDING_PROVIDER,
      refundFlowOwner: RefundFlowOwner.PROVIDER,
      refundRequestedAt: payment.refundRequestedAt ?? new Date(),
      refundReason: trimmedReason,
      providerRefundDecision: decision ?? null,
      providerRefundDecisionAt: decision ? new Date() : null,
      providerRefundResponseNote: decision ? trimmedNote || trimmedReason : null,
      refundReviewedBy: null,
      refundReviewedAt: null,
      refundRejectionReason: null,
    };

    if (decision === ProviderRefundDecision.DISPUTED && !trimmedNote) {
      throw ApiException.badRequest('Please explain why you do not agree with the refund.');
    }

    payment.set(update);
    await payment.save();

    return {
      status: decision ? ('pending_admin' as const) : ('pending_provider' as const),
      paymentId: payment._id.toString(),
      paymentRef: payment.paymentRef,
    };
  };

  /**
   * Open a cancellation refund review with an auto-computed policy tier. The percentage comes
   * from the days-to-service refund tiers (100/50/0%); the recommended partial amount is
   * stored so the existing provider → admin review approves exactly that amount.
   * Returns `{ status: "no_refund" }` when the tier is 0% (nothing to review).
   */
  openCancellationRefundReview = async (
    bookingId: string | Types.ObjectId,
    percent: number,
    reason: string,
  ) => {
    const payment = await this.Payment.findOne({
      bookingId,
      status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
    }).sort({ createdAt: -1 });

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
    payment.set({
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
    });
    await payment.save();

    return {
      status: 'pending_provider' as const,
      paymentRef: payment.paymentRef,
      percent,
      amount,
      currency: payment.currency,
    };
  };

  // ── Create payment order ──────────────────────────────────
  createOrder = async (userId: string, data: any) => {
    // Use .lean() to get plain object — avoids populate issues with providerId
    const booking = (await this.Booking.findById(data.bookingId).lean()) as any;
    if (!booking) throw ApiException.notFound('Booking not found');
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only pay for your own bookings');
    }
    assertBookingPayable(booking);

    // Check if an active payment already exists for this booking
    const existingPayment = await this.Payment.findOne({
      bookingId: booking._id,
      status: { $nin: [PaymentStatusEnum.CANCELLED, PaymentStatusEnum.FAILED] },
    });
    if (existingPayment) {
      throw ApiException.conflict('Payment already exists for this booking');
    }

    const subtotal = booking.totalPrice;
    const isPayNow = data.paymentOption === PaymentOption.PAY_NOW;

    const payment = new this.Payment({
      bookingId: booking._id,
      userId,
      providerId: booking.providerId,
      currency: booking.currency,
      paymentOption: data.paymentOption,
      paymentMethod: data.paymentMethod || null,
      status: isPayNow ? PaymentStatusEnum.PENDING : PaymentStatusEnum.AWAITING_PROOF,
      billingInfo: data.billingInfo || null,
    });

    const amounts = await this.calculateCheckoutAmounts({
      paymentId: payment._id,
      userId,
      booking,
      subtotal,
      paymentOption: data.paymentOption,
    });

    // Due date for pay-later (7 days from now)
    const dueDate = isPayNow
      ? null
      : new Date(Date.now() + this.PAY_LATER_DUE_DAYS * 24 * 60 * 60 * 1000);

    payment.set({
      subtotal: amounts.subtotal,
      discountPercent: amounts.discountPercent,
      discountAmount: amounts.discountAmount,
      totalAmount: amounts.totalAmount,
      platformFeePercent: amounts.platformFeePercent,
      platformFeeAmount: amounts.platformFeeAmount,
      providerPayoutAmount: amounts.providerPayoutAmount,
      ...amounts.lkr,
      rewardFulfillmentId: amounts.rewardFulfillmentId,
      rewardBenefitType: amounts.rewardBenefitType,
      rewardBenefitName: amounts.rewardBenefitName,
      rewardBenefitAmount: amounts.rewardBenefitAmount,
      rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
      dueDate,
    });
    await payment.save();

    try {
      await this.invoiceService.generateInvoice(String(payment._id));
    } catch (err) {
      this.logger.warn({ paymentId: payment._id, err }, 'Failed to generate pre-payment invoice');
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, bookingRef: booking.bookingRef, option: data.paymentOption },
      'Payment order created',
    );

    return payment;
  };

  // ── Stripe Checkout: create order + get Stripe Checkout URL ──────
  checkoutBooking = async (
    userId: string,
    email: string,
    name: string,
    data: { bookingId: string },
  ) => {
    const checkoutIdentity = await this.resolveCheckoutIdentity(userId, email, name);
    const booking = (await this.Booking.findById(data.bookingId).lean()) as any;
    if (!booking) throw ApiException.notFound('Booking not found');
    const payableAmount = await this.resolveCheckoutBookingAmount(booking);
    const stripeCurrency = String(booking.currency ?? 'MYR')
      .trim()
      .toLowerCase();
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only pay for your own bookings');
    }
    assertBookingPayable(booking);

    const subtotal = payableAmount;

    // Reuse existing non-terminal payment if present (avoids 409 conflict),
    // and refresh values from latest booking totals before Stripe checkout.
    let payment = await this.Payment.findOne({
      bookingId: booking._id,
      status: { $nin: [PaymentStatusEnum.CANCELLED, PaymentStatusEnum.FAILED] },
    });

    if (payment) {
      if (payment.status === PaymentStatusEnum.PAID) {
        throw ApiException.badRequest('Booking is already paid');
      }
      if (payment.rewardFulfillmentId) {
        await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
      }

      const amounts = await this.calculateCheckoutAmounts({
        paymentId: payment._id,
        userId,
        booking,
        subtotal,
        paymentOption: PaymentOption.PAY_NOW,
      });

      payment.set({
        subtotal: amounts.subtotal,
        discountPercent: amounts.discountPercent,
        discountAmount: amounts.discountAmount,
        totalAmount: amounts.totalAmount,
        currency: booking.currency,
        platformFeePercent: amounts.platformFeePercent,
        platformFeeAmount: amounts.platformFeeAmount,
        providerPayoutAmount: amounts.providerPayoutAmount,
        ...amounts.lkr,
        paymentOption: PaymentOption.PAY_NOW,
        status: PaymentStatusEnum.PENDING,
        dueDate: null,
        paymentMethod: null,
        paymentProof: null,
        reminderSentAt: null,
        gatewayOrderId: null,
        gatewayTransactionId: null,
        rewardFulfillmentId: amounts.rewardFulfillmentId,
        rewardBenefitType: amounts.rewardBenefitType,
        rewardBenefitName: amounts.rewardBenefitName,
        rewardBenefitAmount: amounts.rewardBenefitAmount,
        rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
      });
      await payment.save();
    } else {
      payment = new this.Payment({
        bookingId: booking._id,
        userId,
        providerId: booking.providerId,
        currency: booking.currency,
        paymentOption: PaymentOption.PAY_NOW,
        paymentMethod: null,
        status: PaymentStatusEnum.PENDING,
        billingInfo: null,
        dueDate: null,
      });

      const amounts = await this.calculateCheckoutAmounts({
        paymentId: payment._id,
        userId,
        booking,
        subtotal,
        paymentOption: PaymentOption.PAY_NOW,
      });

      payment.set({
        subtotal: amounts.subtotal,
        discountPercent: amounts.discountPercent,
        discountAmount: amounts.discountAmount,
        totalAmount: amounts.totalAmount,
        platformFeePercent: amounts.platformFeePercent,
        platformFeeAmount: amounts.platformFeeAmount,
        providerPayoutAmount: amounts.providerPayoutAmount,
        ...amounts.lkr,
        rewardFulfillmentId: amounts.rewardFulfillmentId,
        rewardBenefitType: amounts.rewardBenefitType,
        rewardBenefitName: amounts.rewardBenefitName,
        rewardBenefitAmount: amounts.rewardBenefitAmount,
        rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
      });
      await payment.save();
    }

    try {
      await this.invoiceService.generateInvoice(String(payment._id));
    } catch (err) {
      this.logger.warn({ paymentId: payment._id, err }, 'Failed to generate pre-payment invoice');
    }

    const clientUrl = this.clientUrl;

    // Call payment gateway to create Stripe Checkout Session
    const checkout = await this.gateway.createBookingCheckout({
      userId,
      email: checkoutIdentity.email,
      name: checkoutIdentity.name,
      bookingId: String(booking._id),
      bookingRef: booking.bookingRef,
      amount: payment.totalAmount * 100, // Convert to sen
      currency: stripeCurrency,
      description: `Booking ${booking.bookingRef}`,
      successUrl: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&booking_id=${String(booking._id)}`,
      cancelUrl: `${clientUrl}/payment/cancel?booking_id=${String(booking._id)}`,
    });

    // Store gateway session reference on payment
    payment.set({
      gatewayOrderId: checkout.sessionId,
      gatewayTransactionId: checkout.transactionId,
    });
    await payment.save();

    this.logger.log(
      { paymentRef: payment.paymentRef, sessionId: checkout.sessionId },
      'Stripe Checkout session created',
    );

    return {
      paymentId: String(payment._id),
      sessionUrl: checkout.checkoutUrl,
      sessionId: checkout.sessionId,
      transactionId: checkout.transactionId,
    };
  };

  /**
   * Self-healing payment confirmation — call when the success-page poll suspects
   * the webhook is delayed or lost. Returns the current Payment row immediately
   * and kicks the gateway verification in the background; the next poll surfaces
   * the updated state once the internal callback lands. This keeps the endpoint
   * sub-second even when Stripe live + cross-service callback chain takes 8–12s.
   */
  verifyAndFetchPaymentBySession = async (userId: string, sessionId: string) => {
    const payment = await this.Payment.findOne({ gatewayOrderId: sessionId });

    if (!payment) return null;
    if (payment.userId !== userId) {
      throw ApiException.forbidden('You can only verify your own payments');
    }

    const loadPaymentForClient = async () =>
      this.Payment.findById(payment._id)
        .populate('bookingId', 'bookingRef serviceType requestedDate numberOfPax')
        .lean();

    // Terminal states — nothing to do.
    if (
      payment.status === PaymentStatusEnum.PAID ||
      payment.status === PaymentStatusEnum.FAILED ||
      payment.status === PaymentStatusEnum.CANCELLED
    ) {
      return loadPaymentForClient();
    }

    if (!PaymentService.inFlightVerifies.has(sessionId)) {
      PaymentService.inFlightVerifies.add(sessionId);
      void this.gateway
        .verifyCheckoutSession(sessionId)
        .then((result) => {
          this.logger.log(
            { sessionId, verifyStatus: result.status, callbackSent: result.callbackSent },
            'background gateway verify completed',
          );
        })
        .catch((err) => {
          this.logger.warn({ err, sessionId }, 'background gateway verify failed');
        })
        .finally(() => {
          PaymentService.inFlightVerifies.delete(sessionId);
        });
    }

    return loadPaymentForClient();
  };

  // Process-local guard so an 8-poll burst from the success page doesn't fan out
  // into 8 concurrent Stripe retrieves. The gateway is independently idempotent
  // via Transaction.callbackSent, so a stale entry here is harmless.
  private static readonly inFlightVerifies = new Set<string>();

  // ── Stripe Checkout: pay booking with saved card ────────────────
  checkoutBookingWithSavedCard = async (
    userId: string,
    email: string,
    name: string,
    data: { bookingId: string; paymentMethodId: string },
  ) => {
    const checkoutIdentity = await this.resolveCheckoutIdentity(userId, email, name);
    const booking = (await this.Booking.findById(data.bookingId).lean()) as any;
    if (!booking) throw ApiException.notFound('Booking not found');
    const payableAmount = await this.resolveCheckoutBookingAmount(booking);
    const stripeCurrency = String(booking.currency ?? 'MYR')
      .trim()
      .toLowerCase();
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only pay for your own bookings');
    }
    assertBookingPayable(booking);

    const subtotal = payableAmount;

    // Reuse existing non-terminal payment or create new
    let payment = await this.Payment.findOne({
      bookingId: booking._id,
      status: { $nin: [PaymentStatusEnum.CANCELLED, PaymentStatusEnum.FAILED] },
    });

    if (payment) {
      if (payment.status === PaymentStatusEnum.PAID) {
        throw ApiException.badRequest('Booking is already paid');
      }
      if (payment.rewardFulfillmentId) {
        await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
      }

      const amounts = await this.calculateCheckoutAmounts({
        paymentId: payment._id,
        userId,
        booking,
        subtotal,
        paymentOption: PaymentOption.PAY_NOW,
      });

      payment.set({
        subtotal: amounts.subtotal,
        discountPercent: amounts.discountPercent,
        discountAmount: amounts.discountAmount,
        totalAmount: amounts.totalAmount,
        currency: booking.currency,
        platformFeePercent: amounts.platformFeePercent,
        platformFeeAmount: amounts.platformFeeAmount,
        providerPayoutAmount: amounts.providerPayoutAmount,
        ...amounts.lkr,
        paymentOption: PaymentOption.PAY_NOW,
        paymentMethod: 'saved_card',
        status: PaymentStatusEnum.PENDING,
        rewardFulfillmentId: amounts.rewardFulfillmentId,
        rewardBenefitType: amounts.rewardBenefitType,
        rewardBenefitName: amounts.rewardBenefitName,
        rewardBenefitAmount: amounts.rewardBenefitAmount,
        rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
      });
      await payment.save();
    } else {
      payment = new this.Payment({
        bookingId: booking._id,
        userId,
        providerId: booking.providerId,
        currency: booking.currency,
        paymentOption: PaymentOption.PAY_NOW,
        paymentMethod: 'saved_card',
        status: PaymentStatusEnum.PENDING,
        billingInfo: null,
        dueDate: null,
      });

      const amounts = await this.calculateCheckoutAmounts({
        paymentId: payment._id,
        userId,
        booking,
        subtotal,
        paymentOption: PaymentOption.PAY_NOW,
      });

      payment.set({
        subtotal: amounts.subtotal,
        discountPercent: amounts.discountPercent,
        discountAmount: amounts.discountAmount,
        totalAmount: amounts.totalAmount,
        platformFeePercent: amounts.platformFeePercent,
        platformFeeAmount: amounts.platformFeeAmount,
        providerPayoutAmount: amounts.providerPayoutAmount,
        ...amounts.lkr,
        rewardFulfillmentId: amounts.rewardFulfillmentId,
        rewardBenefitType: amounts.rewardBenefitType,
        rewardBenefitName: amounts.rewardBenefitName,
        rewardBenefitAmount: amounts.rewardBenefitAmount,
        rewardBenefitAmountLkr: amounts.rewardBenefitAmountLkr,
      });
      await payment.save();
    }

    try {
      await this.invoiceService.generateInvoice(String(payment._id));
    } catch (err) {
      this.logger.warn({ paymentId: payment._id, err }, 'Failed to generate pre-payment invoice');
    }

    const result = await this.gateway.createBookingCheckoutWithSavedCard({
      userId,
      email: checkoutIdentity.email,
      name: checkoutIdentity.name,
      bookingId: String(booking._id),
      bookingRef: booking.bookingRef,
      amount: payment.totalAmount * 100,
      currency: stripeCurrency,
      description: `Booking ${booking.bookingRef}`,
      paymentMethodId: data.paymentMethodId,
    });

    // Store gateway references
    payment.set({
      gatewayOrderId: result.paymentIntentId ?? null,
      gatewayTransactionId: result.transactionId,
    });

    // If succeeded instantly (no 3DS needed), the webhook callback will confirm
    if (result.status === 'failed') {
      payment.status = PaymentStatusEnum.FAILED;
    }
    await payment.save();

    if (result.status === 'failed') {
      await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, status: result.status },
      'Saved-card booking payment processed',
    );

    return {
      paymentId: String(payment._id),
      transactionId: result.transactionId,
      status: result.status,
      clientSecret: result.clientSecret,
    };
  };

  // ── Process payment confirmation (from gateway webhook or manual) ──
  confirmPayment = async (
    paymentId: string,
    transactionId: string,
    webhookData?: Record<string, unknown>,
  ) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.status === PaymentStatusEnum.PAID) {
      return payment; // Idempotent
    }

    payment.set({
      status: PaymentStatusEnum.PAID,
      gatewayTransactionId: transactionId,
      paidAt: new Date(),
      gatewayWebhookData: webhookData || null,
    });
    await payment.save();

    // Race-to-pay: atomically claim the slot. A late/losing payment is auto-refunded
    // inside finalizeSlotOnPayment, so skip the success side-effects when not won.
    const outcome = await this.bookingService.finalizeSlotOnPayment(payment.bookingId);
    if (outcome !== 'won') {
      await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id);
      this.logger.log(
        { paymentRef: payment.paymentRef, transactionId, outcome },
        'Payment confirmed but slot not won — auto-refunded',
      );
      return payment;
    }

    await this.rewardFulfillment.consumeReservedRewardForPayment(payment._id);

    // Auto-generate invoice
    try {
      await this.invoiceService.generateInvoice(String(payment._id));
    } catch (err) {
      this.logger.warn({ paymentId, err }, 'Failed to auto-generate invoice');
    }

    this.logger.log({ paymentRef: payment.paymentRef, transactionId }, 'Payment confirmed');
    return payment;
  };

  // ── Upload payment proof (pay-later) ──────────────────────
  uploadPaymentProof = async (paymentId: string, userId: string, proofFile: any) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.userId !== userId) {
      throw ApiException.forbidden('You can only upload proof for your own payments');
    }
    if (payment.paymentOption !== PaymentOption.PAY_LATER) {
      throw ApiException.badRequest('Payment proof is only for pay-later payments');
    }
    if (payment.status === PaymentStatusEnum.PAID) {
      throw ApiException.badRequest('Payment is already confirmed');
    }

    if (payment.paymentProof?.storedName) {
      await this.files.deleteStoredFile(payment.paymentProof.storedName);
    }

    payment.set({
      paymentProof: proofFile,
      status: PaymentStatusEnum.PROCESSING,
    });
    await payment.save();

    this.logger.log({ paymentRef: payment.paymentRef }, 'Payment proof uploaded');
    return payment;
  };

  // ── List user payments ────────────────────────────────────
  listUserPayments = async (userId: string, filters: any): Promise<any> => {
    const {
      status,
      paymentOption,
      bookingId,
      fromDate,
      toDate,
      withRefund,
      page = 1,
      limit = 10,
    } = filters;

    const query: Record<string, unknown> = { userId };
    if (status) query.status = status;
    if (paymentOption) query.paymentOption = paymentOption;
    // Exact lookup by booking — Mongoose casts the string to the ObjectId ref.
    if (bookingId) query.bookingId = bookingId;
    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) (query.createdAt as any).$gte = new Date(fromDate);
      if (toDate) (query.createdAt as any).$lte = new Date(toDate);
    }
    // "Refunds" tab: any payment with an active or historical refund flow.
    // Broader than `status=refunded` (which only matches fully-completed
    // gateway refunds) — also includes in-flight requests sitting with the
    // provider or admin, plus admin rejections.
    if (withRefund === 'true' || withRefund === true) {
      query.refundRequestStatus = {
        $in: [
          RefundRequestStatus.PENDING_PROVIDER,
          RefundRequestStatus.PENDING_ADMIN,
          RefundRequestStatus.APPROVED,
          RefundRequestStatus.REJECTED,
        ],
      };
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Payment.find(query)
        .populate(
          'bookingId',
          'bookingRef serviceType requestedDate confirmedDate status declineReason',
        )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
    ]);

    // Attach provider membership numbers for user payment receipts / history.
    // Provider names are intentionally not exposed here — only membershipNo.
    const providerIds = [
      ...new Set(
        docs
          .map((d) => d.providerId?.toString?.() ?? (d.providerId ? String(d.providerId) : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const providerMemberships = providerIds.length
      ? await this.Provider.find({ _id: { $in: providerIds } })
          .select('membershipNo')
          .lean()
      : [];
    const membershipByProviderId = new Map(
      providerMemberships.map((p) => [String(p._id), p.membershipNo ?? null]),
    );

    const enrichedDocs = docs.map((d) => {
      const providerKey = d.providerId?.toString?.() ?? (d.providerId ? String(d.providerId) : '');
      return {
        ...d,
        providerMembershipNo: membershipByProviderId.get(providerKey) ?? null,
      };
    });

    return { docs: enrichedDocs, total, page, limit };
  };

  // ── Get payment by ID ─────────────────────────────────────
  getPaymentById = async (
    id: string,
    requesterId: string,
    role: string,
  ): Promise<any> => {
    // Fetch raw first for access check, then populate for response
    const raw = await this.Payment.findById(id).lean();
    if (!raw) throw ApiException.notFound('Payment not found');

    const isOwner = raw.userId === requesterId;
    const isAdmin = role === 'admin';

    // Check if the requester is the provider for this payment
    let isProvider = false;
    if (!isOwner && !isAdmin && raw.providerId) {
      const provider = await this.Provider.findById(raw.providerId).select('userId').lean();
      isProvider = provider?.userId === requesterId;
    }

    if (!isOwner && !isProvider && !isAdmin) {
      throw ApiException.forbidden('You do not have access to this payment');
    }

    // Return with populated refs for display
    const payment = await this.Payment.findById(id)
      .populate('bookingId', 'bookingRef serviceType requestedDate numberOfPax')
      .lean();

    if (!payment) return payment;

    let providerMembershipNo: string | null = null;
    if (payment.providerId) {
      const providerDoc = await this.Provider.findById(payment.providerId)
        .select('membershipNo')
        .lean();
      providerMembershipNo = providerDoc?.membershipNo ?? null;
    }

    return {
      ...payment,
      providerMembershipNo,
    };
  };

  // ── Resolve Better Auth user ID → Provider _id ───────────
  async resolveProviderId(userId: string): Promise<string> {
    const provider = await this.Provider.findOne({ userId }).select('_id').lean();
    if (!provider) throw ApiException.notFound('Provider profile not found');
    return String(provider._id);
  }

  // ── Provider: List earnings ───────────────────────────────
  listProviderEarnings = async (providerId: string, filters: any) => {
    const { status, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = {
      providerId: new Types.ObjectId(providerId),
      status: PaymentStatusEnum.PAID,
    };

    if (status === 'pending') {
      query.providerPayoutStatus = PayoutStatus.PENDING;
      query.settlementAvailableAt = null;
    } else if (status === 'hold') {
      query.providerPayoutStatus = PayoutStatus.PENDING;
      query.settlementAvailableAt = { $ne: null };
      query.$or = [
        { settlementAvailableAt: { $gt: new Date() } },
        {
          refundRequestStatus: {
            $in: PayoutEligibilityPolicy.getActiveDisputeStatuses(),
          },
        },
      ];
    } else if (status === 'dispute_hold') {
      query.providerPayoutStatus = PayoutStatus.PENDING;
      query.refundRequestStatus = {
        $in: PayoutEligibilityPolicy.getActiveDisputeStatuses(),
      };
    } else if (status === 'available') {
      query.providerPayoutStatus = PayoutStatus.PENDING;
      query.settlementAvailableAt = { $ne: null, $lte: new Date() };
      query.refundRequestStatus = {
        $nin: PayoutEligibilityPolicy.getActiveDisputeStatuses(),
      };
    }

    if (fromDate || toDate) {
      query.paidAt = {};
      if (fromDate) (query.paidAt as any).$gte = new Date(fromDate);
      if (toDate) (query.paidAt as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total, fullSummary, provider] = await Promise.all([
      this.Payment.find(query)
        .populate('bookingId', 'bookingRef serviceType completedAt')
        .sort({ paidAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
      this.getProviderSummary(providerId),
      this.Provider.findById(providerId).select('paymentInfo.verificationStatus').lean(),
    ]);

    const summary = {
      pendingBalance: fullSummary.pendingBalance,
      settlementHoldBalance: fullSummary.settlementHoldBalance,
      availableBalance: fullSummary.availableBalance,
      totalSales: fullSummary.totalSales,
      totalPlatformFees: fullSummary.totalPlatformFees,
      totalEarnings: fullSummary.totalEarnings,
      paidOut: fullSummary.paidOut,
      currency: fullSummary.currency,
    };

    const isBankVerified =
      provider?.paymentInfo?.verificationStatus === PaymentInfoVerificationStatus.VERIFIED;
    const now = new Date();

    const mappedDocs = docs.map((doc: any) => {
      const earningStatus = PayoutEligibilityPolicy.getEarningStatus(doc, now);

      const eligibleForPayout = earningStatus === EarningStatus.AVAILABLE;
      const canRequestPayout = eligibleForPayout && isBankVerified;

      let timeUntilAvailable: { days: number; hours: number; minutes: number } | null = null;

      if (earningStatus === EarningStatus.SETTLEMENT_HOLD && doc.settlementAvailableAt) {
        const diffMs = doc.settlementAvailableAt.getTime() - now.getTime();
        if (diffMs > 0) {
          const totalMinutes = Math.floor(diffMs / (1000 * 60));
          const days = Math.floor(totalMinutes / (60 * 24));
          const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
          const minutes = totalMinutes % 60;
          timeUntilAvailable = { days, hours, minutes };
        }
      }

      const providerPayout = {
        amount: doc.providerPayoutAmount,
        currency: doc.currency,
      };
      const providerPayoutLkr = {
        amount: doc.providerPayoutAmountLkr,
        currency: 'LKR',
      };

      return {
        bookingId: doc.bookingId?._id ?? doc.bookingId,
        paymentId: doc._id,
        paymentRef: doc.paymentRef,
        providerPayout,
        providerPayoutLkr,
        completedAt: doc.bookingId?.completedAt ?? null,
        settlementAvailableAt: doc.settlementAvailableAt ?? null,
        providerPayoutStatus: doc.providerPayoutStatus,
        refundRequestStatus: doc.refundRequestStatus,
        paidAt: doc.paidAt,
        earningStatus,
        eligibleForPayout,
        canRequestPayout,
        timeUntilAvailable,
      };
    });

    return { summary, docs: mappedDocs, total, page, limit };
  };

  // ── Provider: Earnings summary ────────────────────────────
  // Summary totals are reported in LKR (the platform anchor currency).
  // Individual transaction rows in the history still display in their booking's
  // original currency — this aggregate just gives the provider one comparable
  // number across mixed-currency bookings.
  getProviderSummary = async (providerId: string) => {
    const pid = new Types.ObjectId(providerId);
    const providerPayoutLkr = providerPayoutAmountLkrExpr();
    const refundedAmountLkr = refundAmountLkrExpr();

    const [
      earningsAggregate,
      pendingBalance,
      settlementHoldBalance,
      availableBalance,
      paidOut,
      refunds,
    ] = await Promise.all([
      this.Payment.aggregate([
        { $match: { providerId: pid, status: PaymentStatusEnum.PAID } },
        {
          $group: {
            _id: null,
            totalEarnings: { $sum: providerPayoutLkr },
            totalSales: { $sum: { $ifNull: ['$totalAmountLkr', '$totalAmount'] } },
            totalPlatformFees: {
              $sum: { $ifNull: ['$platformFeeAmountLkr', '$platformFeeAmount'] },
            },
            count: { $sum: 1 },
          },
        },
      ]),
      this.Payment.aggregate([
        {
          $match: {
            providerId: pid,
            status: PaymentStatusEnum.PAID,
            providerPayoutStatus: PayoutStatus.PENDING,
            settlementAvailableAt: null,
          },
        },
        { $group: { _id: null, total: { $sum: providerPayoutLkr }, count: { $sum: 1 } } },
      ]),
      this.Payment.aggregate([
        {
          $match: {
            providerId: pid,
            status: PaymentStatusEnum.PAID,
            providerPayoutStatus: PayoutStatus.PENDING,
            settlementAvailableAt: { $ne: null },
            $or: [
              { settlementAvailableAt: { $gt: new Date() } },
              {
                refundRequestStatus: {
                  $in: PayoutEligibilityPolicy.getActiveDisputeStatuses(),
                },
              },
            ],
          },
        },
        { $group: { _id: null, total: { $sum: providerPayoutLkr }, count: { $sum: 1 } } },
      ]),
      this.Payment.aggregate([
        {
          $match: {
            providerId: pid,
            status: PaymentStatusEnum.PAID,
            providerPayoutStatus: PayoutStatus.PENDING,
            settlementAvailableAt: { $ne: null, $lte: new Date() },
            refundRequestStatus: {
              $nin: PayoutEligibilityPolicy.getActiveDisputeStatuses(),
            },
            payoutRequestId: null,
          },
        },
        { $group: { _id: null, total: { $sum: providerPayoutLkr }, count: { $sum: 1 } } },
      ]),
      this.Payment.aggregate([
        {
          $match: {
            providerId: pid,
            status: PaymentStatusEnum.PAID,
            providerPayoutStatus: PayoutStatus.PAID,
          },
        },
        { $group: { _id: null, total: { $sum: providerPayoutLkr }, count: { $sum: 1 } } },
      ]),
      this.Payment.aggregate([
        {
          $match: {
            providerId: pid,
            $or: [
              { status: PaymentStatusEnum.REFUNDED },
              { refundRequestStatus: RefundRequestStatus.APPROVED },
            ],
          },
        },
        { $group: { _id: null, total: { $sum: refundedAmountLkr }, count: { $sum: 1 } } },
      ]),
    ]);

    const pendingBal = pendingBalance[0]?.total || 0;
    const settlementHoldBal = settlementHoldBalance[0]?.total || 0;
    const availableBal = availableBalance[0]?.total || 0;

    return {
      totalSales: earningsAggregate[0]?.totalSales || 0,
      totalPlatformFees: earningsAggregate[0]?.totalPlatformFees || 0,
      totalEarnings: earningsAggregate[0]?.totalEarnings || 0,
      totalTransactions: earningsAggregate[0]?.count || 0,
      pendingBalance: pendingBal,
      settlementHoldBalance: settlementHoldBal,
      availableBalance: availableBal,
      // Keep pendingPayout to avoid breaking requestProviderPayout before it's refactored
      pendingPayout: pendingBal + settlementHoldBal + availableBal,
      pendingCount:
        (pendingBalance[0]?.count || 0) +
        (settlementHoldBalance[0]?.count || 0) +
        (availableBalance[0]?.count || 0),
      paidOut: paidOut[0]?.total || 0,
      paidOutCount: paidOut[0]?.count || 0,
      totalRefunds: refunds[0]?.total || 0,
      refundCount: refunds[0]?.count || 0,
      currency: 'LKR',
    };
  };

  // ── Provider: Transaction history (all statuses) ─────────
  listProviderTransactions = async (
    providerId: string,
    filters: any,
  ): Promise<any> => {
    const { status, paymentOption, search, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = {
      providerId: new Types.ObjectId(providerId),
    };
    if (status) query.status = status;
    if (paymentOption) query.paymentOption = paymentOption;
    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) (query.createdAt as any).$gte = new Date(fromDate);
      if (toDate) (query.createdAt as any).$lte = new Date(toDate);
    }

    // Search by paymentRef or populated bookingRef
    // Search by paymentRef or populated bookingRef
    let bookingIdFilter: Types.ObjectId[] | null = null;

    if (typeof search === 'string' && search.trim()) {
      const safeSearch = escapeRegex(search.trim().slice(0, 100));
      const regex = new RegExp(safeSearch, 'i');

      query.paymentRef = regex;

      // Also search bookings by bookingRef and collect matching IDs
      const matchingBookings = await this.Booking.find({ bookingRef: regex }).select('_id').lean();

      if (matchingBookings.length > 0) {
        bookingIdFilter = matchingBookings.map((b) => b._id as Types.ObjectId);

        // Use $or: match paymentRef OR bookingId
        delete query.paymentRef;
        query.$or = [{ paymentRef: regex }, { bookingId: { $in: bookingIdFilter } }];
      }
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Payment.find(query)
        // `currency` is needed downstream so the FE can render each row in its
        // own currency instead of falling back to a hard-coded "LKR" label.
        .populate('bookingId', 'bookingRef serviceType requestedDate currency')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
    ]);

    const paymentIds = docs
      .map((doc) => String(doc._id ?? '').trim())
      .filter((value): value is string => Boolean(value));

    const invoiceRows = paymentIds.length
      ? await this.Invoice.find({ paymentId: { $in: paymentIds } })
          .select('paymentId invoiceNumber')
          .lean()
      : [];

    const invoiceByPaymentId = new Map(
      invoiceRows.map((invoice) => [String(invoice.paymentId), invoice.invoiceNumber]),
    );

    const docsWithInvoices = docs.map((doc) => {
      const paymentId = String(doc._id ?? '');
      const invoiceNumber = invoiceByPaymentId.get(paymentId) ?? null;
      return {
        ...doc,
        invoiceNumber,
      };
    });

    return { docs: docsWithInvoices, total, page, limit };
  };

  // ── Admin: List all payments ──────────────────────────────
  adminListPayments = async (filters: any): Promise<any> => {
    const { status, paymentOption, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = {};
    if (status) query.status = status;
    if (paymentOption) query.paymentOption = paymentOption;
    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) (query.createdAt as any).$gte = new Date(fromDate);
      if (toDate) (query.createdAt as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [rawDocs, total] = await Promise.all([
      this.Payment.find(query)
        .populate('bookingId', 'bookingRef serviceType serviceDeletedTitle')
        .populate('providerId', 'firstName lastName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
    ]);

    const userIds = Array.from(
      new Set(
        rawDocs
          .map((d) => (typeof d.userId === 'string' ? d.userId : null))
          .filter((v): v is string => Boolean(v)),
      ),
    );

    // Resolve customer names from two sources, in priority order:
    //   1. UserProfile — the app-level profile (rich first/last name).
    //   2. Better Auth `user` collection — the authoritative account row that
    //      always exists (has `name`/`email`), even when no UserProfile was
    //      created or the profile was later deleted.
    // Without (2), users lacking a UserProfile fell through to the raw id and
    // the admin dashboard rendered them as "Unknown".
    const authDb = this.connection.db;
    const [userProfiles, authUsers] = await Promise.all([
      userIds.length
        ? this.UserProfile.find({ userId: { $in: userIds } })
            .select('userId firstName lastName email')
            .lean()
        : Promise.resolve([] as any[]),
      userIds.length && authDb
        ? authDb
            .collection('user')
            .find({ id: { $in: userIds } })
            .project({ id: 1, name: 1, email: 1 })
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
    ]);

    const profileById = new Map(userProfiles.map((user) => [user.userId, user]));
    const authUserById = new Map(authUsers.map((u) => [String(u.id), u as Record<string, unknown>]));

    const docs = rawDocs.map((doc) => {
      if (typeof doc.userId !== 'string') return doc;
      const profile = profileById.get(doc.userId);
      const authUser = authUserById.get(doc.userId);

      const firstName = profile?.firstName ?? null;
      const lastName = profile?.lastName ?? null;
      const email = profile?.email ?? (authUser?.email as string | undefined) ?? null;
      const name =
        [firstName, lastName].filter(Boolean).join(' ').trim() ||
        ((authUser?.name as string | undefined)?.trim() ?? '') ||
        email ||
        'Unknown';

      return {
        ...doc,
        userId: {
          _id: doc.userId,
          name,
          firstName,
          lastName,
          email,
        },
      };
    });

    return { docs, total, page, limit };
  };

  // ── Admin: Platform summary ───────────────────────────────
  // Returns the four headline stats rendered on the admin payments page
  // (Total Revenue, Pending Payouts, Total Refunds, Confirmed) plus a
  // breakdown by option/status for charts and drill-downs.
  adminGetSummary = async () => {
    const totalAmountLkrExpr = { $ifNull: ['$totalAmountLkr', '$totalAmount'] };
    const platformFeeAmountLkr = platformFeeAmountLkrExpr();
    const providerPayoutAmountLkr = providerPayoutAmountLkrExpr();
    const [revenue, refunds, pendingPayouts, confirmed, byOption, byStatus] = await Promise.all([
      this.Payment.aggregate([
        { $match: { status: PaymentStatusEnum.PAID } },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: totalAmountLkrExpr },
            platformFees: { $sum: platformFeeAmountLkr },
            providerPayouts: { $sum: providerPayoutAmountLkr },
            discountsGiven: { $sum: '$discountAmount' },
            count: { $sum: 1 },
          },
        },
      ]),
      // Total refunded money out — full refunds use totalAmount; partial policy
      // refunds use refundRequestAmount.
      this.Payment.aggregate([
        {
          $match: {
            $or: [
              { status: PaymentStatusEnum.REFUNDED },
              { refundRequestStatus: RefundRequestStatus.APPROVED },
            ],
          },
        },
        {
          $group: {
            _id: null,
            total: { $sum: refundAmountLkrExpr() },
            count: { $sum: 1 },
          },
        },
      ]),
      // Payouts the platform still owes providers — PAID payments with
      // their provider payout still in PENDING.
      this.Payment.countDocuments({
        status: PaymentStatusEnum.PAID,
        providerPayoutStatus: PayoutStatus.PENDING,
      }),
      // "Confirmed" on the admin stats card = count of successful payments
      // (PAID is the post-confirmation terminal state; there's no separate
      // CONFIRMED enum). Mirrors the language the admin sees on the UI.
      this.Payment.countDocuments({ status: PaymentStatusEnum.PAID }),
      this.Payment.aggregate([
        {
          $group: {
            _id: '$paymentOption',
            count: { $sum: 1 },
            total: { $sum: totalAmountLkrExpr },
          },
        },
      ]),
      this.Payment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);

    return {
      ...(revenue[0] || {
        totalRevenue: 0,
        platformFees: 0,
        providerPayouts: 0,
        discountsGiven: 0,
        count: 0,
      }),
      totalRefunds: refunds[0]?.total || 0,
      refundCount: refunds[0]?.count || 0,
      pendingPayouts,
      confirmedPayments: confirmed,
      byOption: byOption.reduce((acc: any, o: any) => {
        acc[o._id] = { count: o.count, total: o.total };
        return acc;
      }, {}),
      byStatus: byStatus.reduce((acc: any, s: any) => {
        acc[s._id] = s.count;
        return acc;
      }, {}),
      currency: 'LKR',
    };
  };

  // ── User: Submit refund request (3-party flow) ───────────
  // Step 1 of 3. User submits a refund reason. We persist a PENDING_PROVIDER
  // request and notify the provider — they must respond (agree / dispute)
  // before an admin can act. This matches how real-world marketplaces
  // (Airbnb, eBay, Stripe Disputes) handle refunds: the provider always
  // gets a chance to give their side before the platform makes a call.
  //
  // Eligibility: any PAID booking, unless it has already been cancelled inside
  // the 0% cancellation-policy window. Admins judge other requests based on the
  // customer's reason AND the provider's response.
  userRequestRefund = async (paymentId: string, userId: string, reason: string) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');

    if (payment.userId !== userId) {
      throw ApiException.forbidden('You can only request refunds for your own payments');
    }
    if (payment.status === PaymentStatusEnum.REFUNDED) {
      throw ApiException.badRequest('This payment has already been refunded.');
    }
    if (payment.status !== PaymentStatusEnum.PAID) {
      throw ApiException.badRequest('Only paid payments can be refunded.');
    }
    if (
      payment.refundRequestStatus === RefundRequestStatus.PENDING_PROVIDER ||
      payment.refundRequestStatus === RefundRequestStatus.PENDING_ADMIN
    ) {
      throw ApiException.conflict('A refund request is already in progress for this payment.');
    }
    if (payment.refundRequestStatus === RefundRequestStatus.APPROVED) {
      throw ApiException.conflict(
        'Your refund request was already approved and is being processed.',
      );
    }

    // Refund requests are only available when the booking's provider has been
    // admin-approved.
    const provider = await this.Provider.findById(payment.providerId)
      .select('providerStatus')
      .lean();
    if (!provider || provider.providerStatus !== ProviderStatus.APPROVED) {
      throw ApiException.badRequest(
        'Refund requests are unavailable for this booking because the provider is not approved.',
      );
    }

    const trimmedReason = (reason ?? '').trim();
    if (!trimmedReason) {
      throw ApiException.badRequest('Please provide a reason for your refund request.');
    }

    const bookingDoc = await this.Booking.findById(payment.bookingId)
      .select('bookingRef status declineReason requestedDate confirmedDate completionSource')
      .lean();

    if (
      bookingDoc?.completionSource === BookingCompletionSource.CUSTOMER ||
      bookingDoc?.completionSource === BookingCompletionSource.SYSTEM ||
      bookingDoc?.completionSource === BookingCompletionSource.ADMIN
    ) {
      throw ApiException.badRequest(
        'Refund requests are not allowed once delivery has been confirmed.',
      );
    }

    if (
      payment.settlementAvailableAt &&
      new Date(payment.settlementAvailableAt).getTime() <= Date.now()
    ) {
      throw ApiException.badRequest(
        'The refund request period has ended. The settlement window for this booking has already closed.',
      );
    }

    if (
      bookingDoc?.status === BookingStatus.CANCELLED &&
      bookingDoc.declineReason === BookingDeclineReason.CANCELLED_BY_USER
    ) {
      const serviceDate = bookingDoc.confirmedDate ?? bookingDoc.requestedDate;
      if (serviceDate && isNoRefundCancellationWindow(serviceDate)) {
        throw ApiException.badRequest(
          'This cancelled booking is inside the no-refund window (less than 15 days before the booking date).',
        );
      }
    }

    payment.set({
      refundRequestStatus: RefundRequestStatus.PENDING_PROVIDER,
      refundFlowOwner: RefundFlowOwner.USER,
      refundRequestedAt: new Date(),
      refundReason: trimmedReason,
      // Reset any provider/admin state from a prior request — this fresh
      // submission starts the 3-party chain from scratch.
      providerRefundDecision: null,
      providerRefundDecisionAt: null,
      providerRefundResponseNote: null,
      refundRejectionReason: null,
      refundReviewedBy: null,
      refundReviewedAt: null,
    });
    await payment.save();

    if (payment.payoutRequestId) {
      await this.payoutService.suspendPayoutRequestForRefund(
        payment.payoutRequestId.toString(),
        'Refund dispute opened by customer',
      );
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, userId },
      'User submitted refund request — provider must respond',
    );

    const [requesterProfile, providerDoc] = await Promise.all([
      this.UserProfile.findOne({ userId })
        .select('firstName lastName email membershipNo')
        .lean(),
      this.Provider.findById(payment.providerId)
        .select('userId firstName lastName email membershipNo')
        .lean(),
    ]);

    const requesterName = requesterProfile
      ? `${requesterProfile.firstName ?? ''} ${requesterProfile.lastName ?? ''}`.trim() ||
        'A customer'
      : 'A customer';

    // Step 1 notification: ask the provider to respond. The provider is the
    // only party that can move the state machine forward at this point.
    if (providerDoc?.userId) {
      const providerName =
        `${providerDoc.firstName ?? ''} ${providerDoc.lastName ?? ''}`.trim() || 'Provider';
      this.notifications.publishNotification({
        type: NotificationEvent.REFUND_REQUEST_PROVIDER,
        recipientId: providerDoc.userId,
        recipient: providerDoc.email ? { email: providerDoc.email, name: providerName } : undefined,
        channels: ['in_app'],
        data: {
          recipientName: providerName,
          recipientMembershipNo: providerDoc.membershipNo ?? null,
          requesterName,
          requesterMembershipNo: requesterProfile?.membershipNo ?? null,
          paymentRef: payment.paymentRef,
          paymentId: payment._id?.toString(),
          bookingRef: bookingDoc?.bookingRef ?? '—',
          amount: payment.totalAmount,
          currency: payment.currency,
          reason: trimmedReason,
          respondUrl: `${this.clientUrl}/provider/dashboard/refund-requests?paymentId=${payment._id?.toString()}`,
        },
        idempotencyKey: `refund-request-provider:${payment._id}`,
        groupKey: `refund:${payment._id}`,
      });
    }

    // Visibility ping to admins so they see what's brewing, even though they
    // can't yet act (provider must respond first).
    void this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.REFUND_REQUESTED,
      recipientId: adminId,
      data: {
        requesterName,
        requesterEmail: requesterProfile?.email ?? null,
        paymentRef: payment.paymentRef,
        paymentId: payment._id?.toString(),
        bookingRef: bookingDoc?.bookingRef ?? '—',
        amount: resolveApprovedRefundAmount(payment),
        currency: payment.currency,
        reason: trimmedReason,
        reviewUrl: `${this.clientUrl}/admin/payments?refundRequest=${payment._id?.toString()}`,
      },
      idempotencyKey: `refund-requested:${payment._id}:${adminId}`,
      groupKey: `refund:${payment._id}`,
    }));

    return {
      paymentRef: payment.paymentRef,
      refundRequestStatus: payment.refundRequestStatus,
      refundRequestedAt: payment.refundRequestedAt,
    };
  };

  // ── Provider: Respond to a refund request ────────────────
  // Step 2 of 3. The provider either AGREES with the refund (typical when
  // they accept the customer's reason) or DISPUTES it (their side of the
  // story, required note). Either decision moves the request to
  // PENDING_ADMIN where an admin makes the final call.
  providerRespondRefund = async (
    paymentId: string,
    providerUserId: string,
    decision: ProviderRefundDecision,
    note: string,
  ) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');

    const providerDoc = await this.Provider.findById(payment.providerId)
      .select('userId firstName lastName email providerStatus')
      .lean();
    if (!providerDoc || providerDoc.userId !== providerUserId) {
      throw ApiException.forbidden(
        'Only the provider on this booking can respond to its refund request.',
      );
    }
    if (providerDoc.providerStatus !== ProviderStatus.APPROVED) {
      throw ApiException.forbidden(
        'Your account must be admin-approved before you can respond to refund requests.',
      );
    }
    if (payment.refundRequestStatus !== RefundRequestStatus.PENDING_PROVIDER) {
      throw ApiException.badRequest(
        `Cannot respond to a refund request that is ${payment.refundRequestStatus}.`,
      );
    }

    const trimmedNote = (note ?? '').trim();
    if (decision === ProviderRefundDecision.DISPUTED && !trimmedNote) {
      throw ApiException.badRequest("Please explain why you're disputing this refund request.");
    }

    payment.set({
      refundRequestStatus: RefundRequestStatus.PENDING_ADMIN,
      providerRefundDecision: decision,
      providerRefundDecisionAt: new Date(),
      providerRefundResponseNote: trimmedNote || null,
    });
    await payment.save();

    this.logger.log(
      { paymentRef: payment.paymentRef, providerUserId, decision },
      'Provider responded to refund request — awaiting admin',
    );

    const providerName =
      `${providerDoc.firstName ?? ''} ${providerDoc.lastName ?? ''}`.trim() || 'Provider';
    const bookingDoc = await this.Booking.findById(payment.bookingId).select('bookingRef').lean();

    // Notify admins that the moderation queue item is now actionable. The
    // payload carries the provider's side so admins can decide quickly.
    void this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.REFUND_PROVIDER_RESPONDED,
      recipientId: adminId,
      data: {
        providerName,
        decision,
        providerNote: trimmedNote || null,
        paymentRef: payment.paymentRef,
        paymentId: payment._id?.toString(),
        bookingRef: bookingDoc?.bookingRef ?? '—',
        amount: resolveApprovedRefundAmount(payment),
        currency: payment.currency,
        userReason: payment.refundReason ?? null,
        reviewUrl: `${this.clientUrl}/admin/payments?refundRequest=${payment._id?.toString()}`,
      },
      idempotencyKey: `refund-provider-responded:${payment._id}:${adminId}`,
      groupKey: `refund:${payment._id}`,
    }));

    return {
      paymentRef: payment.paymentRef,
      refundRequestStatus: payment.refundRequestStatus,
      providerRefundDecision: payment.providerRefundDecision,
    };
  };

  // ── Provider: List refund requests on my bookings ────────
  // Default scope is "things I still need to respond to" so the provider's
  // inbox is actionable. Pass `status=all` (or any other status) to see
  // historical decisions on their bookings.
  listProviderRefundRequests = async (
    providerUserId: string,
    filters: { status?: string; page?: number; limit?: number },
  ) => {
    const provider = await this.Provider.findOne({ userId: providerUserId }).select('_id').lean();
    if (!provider) throw ApiException.forbidden('Provider profile not found');

    const { status, page = 1, limit = 20 } = filters;
    const query: Record<string, unknown> = {
      providerId: provider._id,
    };
    // Default scope = active pipeline (pending_provider + pending_admin) so
    // the provider sees their request through both stages, not just the
    // moment before they respond. Matches the admin listing semantics.
    //   • no status   → in-flight
    //   • status=all  → history (any state except none)
    //   • else        → exact match
    if (!status) {
      query.refundRequestStatus = {
        $in: [RefundRequestStatus.PENDING_PROVIDER, RefundRequestStatus.PENDING_ADMIN],
      };
    } else if (status === 'all') {
      // Explicit enumeration — `$ne: NONE` would also match legacy docs
      // missing the field entirely (a MongoDB matching quirk).
      query.refundRequestStatus = {
        $in: [
          RefundRequestStatus.PENDING_PROVIDER,
          RefundRequestStatus.PENDING_ADMIN,
          RefundRequestStatus.APPROVED,
          RefundRequestStatus.REJECTED,
        ],
      };
    } else {
      query.refundRequestStatus = status;
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Payment.find(query)
        // Populate the booking so the provider sees the human-readable
        // bookingRef on their inbox card instead of a raw ObjectId.
        .populate('bookingId', 'bookingRef serviceType')
        .sort({ refundRequestedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  };

  // ── Admin: List pending refund requests ───────────────────
  adminListRefundRequests = async (filters: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<any> => {
    const { status, page = 1, limit = 20 } = filters;
    // Default to anything still in motion (provider OR admin queue) so the
    // admin sees the full pipeline at a glance.
    //   • no status  → in-flight (pending_provider + pending_admin)
    //   • status="all" → history view (every state except none)
    //   • specific status → exact match
    let query: Record<string, unknown>;
    if (!status) {
      query = {
        refundRequestStatus: {
          $in: [RefundRequestStatus.PENDING_PROVIDER, RefundRequestStatus.PENDING_ADMIN],
        },
      };
    } else if (status === 'all') {
      // Enumerate every non-NONE state explicitly. Avoids the MongoDB `$ne`
      // pitfall where `{ $ne: "none" }` also matches docs missing the field
      // entirely — which leaks legacy payments (created before the refund
      // workflow existed) into the moderation queue.
      query = {
        refundRequestStatus: {
          $in: [
            RefundRequestStatus.PENDING_PROVIDER,
            RefundRequestStatus.PENDING_ADMIN,
            RefundRequestStatus.APPROVED,
            RefundRequestStatus.REJECTED,
          ],
        },
      };
    } else {
      query = { refundRequestStatus: status };
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Payment.find(query)
        // Booking ref is the human-friendly handle for a refund. Service
        // type gives the admin instant context on what kind of work this is.
        .populate('bookingId', 'bookingRef serviceType')
        .sort({ refundRequestedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Payment.countDocuments(query),
    ]);

    // Enrich with customer + provider names. Admin is arbitrating between
    // two human parties — surfacing their names on each card lets them
    // recognize repeat disputes and contextualize the request without
    // opening every drawer.
    const userIds = Array.from(new Set(docs.map((d) => d.userId).filter(Boolean)));
    const providerIds = Array.from(
      new Set(docs.map((d) => d.providerId?.toString()).filter((v): v is string => Boolean(v))),
    );

    const [userProfiles, providers] = await Promise.all([
      userIds.length
        ? this.UserProfile.find({ userId: { $in: userIds } })
            .select('userId firstName lastName email')
            .lean()
        : Promise.resolve([] as any[]),
      providerIds.length
        ? this.Provider.find({ _id: { $in: providerIds } })
            .select('firstName lastName email')
            .lean()
        : Promise.resolve([] as any[]),
    ]);

    const userById = new Map<string, (typeof userProfiles)[number]>();
    for (const u of userProfiles) userById.set(u.userId, u);
    const providerById = new Map<string, (typeof providers)[number]>();
    for (const p of providers) providerById.set(p._id.toString(), p);

    const fullName = (first?: string | null, last?: string | null, fallback = '—'): string =>
      `${first ?? ''} ${last ?? ''}`.trim() || fallback;

    const enriched = docs.map((d) => {
      const u = userById.get(d.userId);
      const p = d.providerId ? providerById.get(d.providerId.toString()) : null;
      return {
        ...d,
        userName: fullName(u?.firstName, u?.lastName, 'Unknown customer'),
        userEmail: u?.email ?? null,
        providerName: fullName(p?.firstName, p?.lastName, 'Unknown provider'),
        providerEmail: p?.email ?? null,
      };
    });

    return { docs: enriched, total, page, limit };
  };

  // ── Admin: Approve refund request ─────────────────────────
  adminApproveRefundRequest = async (paymentId: string, adminId: string) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.refundRequestStatus !== RefundRequestStatus.PENDING_ADMIN) {
      throw ApiException.badRequest(
        `Cannot approve a refund request that is ${payment.refundRequestStatus}.`,
      );
    }
    if (payment.status !== PaymentStatusEnum.PAID) {
      throw ApiException.badRequest('Only paid payments can be refunded.');
    }
    if (payment.providerPayoutStatus === PayoutStatus.PAID) {
      throw ApiException.conflict(
        'Cannot approve this refund — the provider payout has already been completed. Manual reconciliation is required.',
      );
    }
    payment.set({
      refundRequestStatus: RefundRequestStatus.APPROVED,
      refundFlowOwner: payment.refundFlowOwner ?? RefundFlowOwner.USER,
      refundReviewedBy: adminId,
      refundReviewedAt: new Date(),
    });
    await payment.save();

    let result: RefundResponse = {
      refundId: 'manual-refund',
      status: 'succeeded',
    };
    let optimisticFinalization = false;

    // Cancellation-policy tier: when an amount was recommended, refund exactly that.
    const refundAmount = resolveApprovedRefundAmount(payment);
    const fullRefund = isFullRefundAmount(payment, refundAmount);

    if (isGatewayRefundablePayment(payment)) {
      // Fire the actual gateway refund. Stripe card refunds usually come
      // back `succeeded` synchronously — when they do, we apply the final
      // state right here so the UI updates immediately (don't wait for the
      // webhook, which may not even be configured in dev). The webhook
      // remains a safety net for the rare async "pending → succeeded"
      // transition; it's idempotent because every update below is a
      // status-flip set that already-flipped docs simply re-apply.
      result = await this.gateway.requestRefund({
        transactionId: payment.gatewayTransactionId!,
        amount: fullRefund ? undefined : toMinorCurrencyUnit(refundAmount),
        reason: payment.refundReason ?? 'Admin-approved customer refund request',
      });

      if (result.status === 'succeeded') {
        if (fullRefund) {
          await this.finalizeFullRefund(payment);
        } else {
          await this.finalizePartialRefund(payment, refundAmount);
        }
        optimisticFinalization = true;
      }
    } else {
      // Pay-later/manual payments do not exist in the Stripe gateway, so
      // refunding them is an internal ledger reversal instead of a Stripe call.
      if (fullRefund) {
        await this.finalizeFullRefund(payment);
      } else {
        await this.finalizePartialRefund(payment, refundAmount);
      }
      optimisticFinalization = true;
    }

    if (payment.payoutRequestId) {
      await this.payoutService.cancelSuspendedPayoutRequest(
        payment.payoutRequestId.toString(),
        'Refund approved — payout cancelled',
      );
      payment.set({ payoutRequestId: null });
      await payment.save();
    }

    this.logger.log(
      {
        paymentRef: payment.paymentRef,
        adminId,
        refundId: result.refundId,
        gatewayStatus: result.status,
        optimisticFinalization,
      },
      'Admin approved refund request',
    );

    const refundBooking = await this.Booking.findById(payment.bookingId)
      .select('bookingRef serviceType')
      .lean();
    const refundFlowOwner = resolveRefundFlowOwner(payment);

    if (refundFlowOwner === RefundFlowOwner.USER) {
      const userProfile = await this.UserProfile.findOne({ userId: payment.userId })
        .select('firstName lastName email')
        .lean();
      const userName =
        `${userProfile?.firstName ?? ''} ${userProfile?.lastName ?? ''}`.trim() || 'Customer';
      this.notifications.publishNotification({
        type: NotificationEvent.REFUND_APPROVED,
        recipientId: payment.userId,
        recipient: userProfile?.email ? { email: userProfile.email, name: userName } : undefined,
        data: {
          recipientName: userName,
          paymentRef: payment.paymentRef,
          transactionId: payment.paymentRef,
          refundId: result.refundId,
          amount: refundAmount,
          refundPercent: refundPercentFor(payment, refundAmount),
          currency: payment.currency,
          paymentUrl: `${this.clientUrl}/user/dashboard/payments`,
          refundDetailsUrl: `${this.clientUrl}/user/dashboard/payments?refund=${payment._id?.toString()}`,
          requestDate: payment.refundRequestedAt?.toISOString() ?? payment.createdAt.toISOString(),
          approvedDate: payment.refundReviewedAt?.toISOString() ?? new Date().toISOString(),
          paymentMethodLabel: formatPaymentMethodLabel(payment),
          // Refund-confirmed email enrichment
          bookingRef: refundBooking?.bookingRef ?? null,
          orderNumber: refundBooking?.bookingRef ?? null,
          serviceName: refundBooking?.serviceType ?? null,
          paymentMethod: payment.paymentMethod ?? null,
          refundDate: new Date().toISOString(),
          purchaseDate: payment.paidAt?.toISOString() ?? null,
          reason: payment.refundReason ?? null,
        },
        idempotencyKey: `refund-approved:${payment._id}:user`,
        groupKey: `refund:${payment._id}`,
      });
    } else {
      const providerDoc = await this.Provider.findById(payment.providerId)
        .select('userId firstName lastName email')
        .lean();
      if (!providerDoc?.userId) {
        return {
          paymentRef: payment.paymentRef,
          refundId: result.refundId,
          status: result.status,
        };
      }
      const providerName =
        `${providerDoc.firstName ?? ''} ${providerDoc.lastName ?? ''}`.trim() || 'Provider';
      this.notifications.publishNotification({
        type: NotificationEvent.REFUND_DECIDED_PROVIDER,
        recipientId: providerDoc.userId,
        recipient: providerDoc.email ? { email: providerDoc.email, name: providerName } : undefined,
        data: {
          recipientName: providerName,
          decision: 'approved',
          paymentRef: payment.paymentRef,
          amount: refundAmount,
          currency: payment.currency,
          requestsUrl: `${this.clientUrl}/provider/dashboard/refund-requests?status=approved`,
        },
        idempotencyKey: `refund-decided-provider:${payment._id}:approved`,
        groupKey: `refund:${payment._id}`,
      });
    }

    return {
      paymentRef: payment.paymentRef,
      refundId: result.refundId,
      status: result.status,
    };
  };

  // ── Admin: Reject refund request ──────────────────────────
  adminRejectRefundRequest = async (
    paymentId: string,
    adminId: string,
    rejectionReason: string,
  ) => {
    const payment = await this.Payment.findById(paymentId);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.refundRequestStatus !== RefundRequestStatus.PENDING_ADMIN) {
      throw ApiException.badRequest(
        `Cannot reject a refund request that is ${payment.refundRequestStatus}.`,
      );
    }

    const trimmed = (rejectionReason ?? '').trim();
    if (!trimmed) {
      throw ApiException.badRequest('Please provide a reason when rejecting a refund request.');
    }

    payment.set({
      refundRequestStatus: RefundRequestStatus.REJECTED,
      refundFlowOwner: payment.refundFlowOwner ?? RefundFlowOwner.USER,
      refundReviewedBy: adminId,
      refundReviewedAt: new Date(),
      refundRejectionReason: trimmed,
    });
    await payment.save();

    if (payment.payoutRequestId) {
      await this.payoutService.restorePayoutRequestFromHold(
        payment.payoutRequestId.toString(),
        'Refund rejected — payout request restored',
      );
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, adminId, reason: trimmed },
      'Admin rejected refund request',
    );

    const refundFlowOwner = resolveRefundFlowOwner(payment);
    if (refundFlowOwner === RefundFlowOwner.USER) {
      const userProfile = await this.UserProfile.findOne({ userId: payment.userId })
        .select('firstName lastName email')
        .lean();
      const userName =
        `${userProfile?.firstName ?? ''} ${userProfile?.lastName ?? ''}`.trim() || 'Customer';
      this.notifications.publishNotification({
        type: NotificationEvent.REFUND_REJECTED,
        recipientId: payment.userId,
        recipient: userProfile?.email ? { email: userProfile.email, name: userName } : undefined,
        data: {
          recipientName: userName,
          paymentRef: payment.paymentRef,
          reason: trimmed,
          paymentUrl: `${this.clientUrl}/user/dashboard/payments`,
        },
        idempotencyKey: `refund-rejected:${payment._id}:user`,
        groupKey: `refund:${payment._id}`,
      });
    } else {
      const rejProviderDoc = await this.Provider.findById(payment.providerId)
        .select('userId firstName lastName email')
        .lean();
      if (!rejProviderDoc?.userId) {
        return {
          paymentRef: payment.paymentRef,
          refundRequestStatus: payment.refundRequestStatus,
        };
      }
      const providerName =
        `${rejProviderDoc.firstName ?? ''} ${rejProviderDoc.lastName ?? ''}`.trim() || 'Provider';
      this.notifications.publishNotification({
        type: NotificationEvent.REFUND_DECIDED_PROVIDER,
        recipientId: rejProviderDoc.userId,
        recipient: rejProviderDoc.email
          ? { email: rejProviderDoc.email, name: providerName }
          : undefined,
        data: {
          recipientName: providerName,
          decision: 'rejected',
          paymentRef: payment.paymentRef,
          reason: trimmed,
          requestsUrl: `${this.clientUrl}/provider/dashboard/refund-requests?status=rejected`,
        },
        idempotencyKey: `refund-decided-provider:${payment._id}:rejected`,
        groupKey: `refund:${payment._id}`,
      });
    }

    return {
      paymentRef: payment.paymentRef,
      refundRequestStatus: payment.refundRequestStatus,
    };
  };

  // ── Admin: Refund payment ─────────────────────────────────
  // Initiates a Stripe refund via the payment gateway. The canonical state
  // transition to PaymentStatusEnum.REFUNDED happens in internal.service.ts
  // `handleRefundComplete` once the `charge.refunded` webhook fires. We mark
  // `refundReason` here so it is preserved even if the webhook is delayed.
  refundPayment = async (id: string, reason: string, amount?: number) => {
    const payment = await this.Payment.findById(id);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.status === PaymentStatusEnum.REFUNDED) {
      throw ApiException.badRequest('Payment is already refunded');
    }
    if (payment.status !== PaymentStatusEnum.PAID) {
      throw ApiException.badRequest('Only paid payments can be refunded');
    }
    const requestedRefundAmount =
      amount !== undefined ? clampRefundAmount(payment, amount) : roundMoney(payment.totalAmount);
    const fullRefund = isFullRefundAmount(payment, requestedRefundAmount);

    if (amount !== undefined) {
      if (requestedRefundAmount <= 0) {
        throw ApiException.badRequest('Refund amount must be greater than zero');
      }
      if (amount > payment.totalAmount) {
        throw ApiException.badRequest(
          `Refund amount cannot exceed paid amount (${payment.totalAmount} ${payment.currency})`,
        );
      }
    }

    // Persist the operator-supplied reason eagerly so it is auditable even if
    // the async webhook is delayed or dropped.
    payment.set({
      refundReason: reason,
      refundRequestStatus: RefundRequestStatus.APPROVED,
      refundFlowOwner: payment.refundFlowOwner ?? RefundFlowOwner.USER,
      refundRequestAmount: requestedRefundAmount,
      refundRequestPercent: refundPercentFor(payment, requestedRefundAmount),
      refundReviewedAt: new Date(),
      refundRejectionReason: null,
    });
    await payment.save();

    if (!isGatewayRefundablePayment(payment)) {
      if (fullRefund) {
        await this.finalizeFullRefund(payment);
      } else {
        await this.finalizePartialRefund(payment, requestedRefundAmount);
      }

      this.logger.log(
        { paymentRef: payment.paymentRef, refundAmount: requestedRefundAmount, fullRefund },
        'Manual payment refund completed without gateway',
      );

      return {
        paymentRef: payment.paymentRef,
        refundId: 'manual-refund',
        status: fullRefund ? PaymentStatusEnum.REFUNDED : 'partially_refunded',
        message: 'Manual payment refund completed.',
      };
    }

    const result = await this.gateway.requestRefund({
      transactionId: payment.gatewayTransactionId!,
      amount: fullRefund ? undefined : toMinorCurrencyUnit(requestedRefundAmount),
      reason,
    });

    if (result.status === 'succeeded') {
      if (fullRefund) {
        await this.finalizeFullRefund(payment);
      } else {
        await this.finalizePartialRefund(payment, requestedRefundAmount);
      }
    }

    this.logger.log(
      {
        paymentRef: payment.paymentRef,
        refundId: result.refundId,
        gatewayStatus: result.status,
        refundAmount: requestedRefundAmount,
        fullRefund,
      },
      'Refund requested via gateway — awaiting charge.refunded webhook',
    );

    return {
      paymentRef: payment.paymentRef,
      refundId: result.refundId,
      status:
        fullRefund && result.status === 'succeeded'
          ? PaymentStatusEnum.REFUNDED
          : !fullRefund && result.status === 'succeeded'
            ? 'partially_refunded'
            : result.status,
      message:
        result.status === 'succeeded'
          ? 'Refund processed by Stripe. Status will sync via webhook.'
          : 'Refund pending at Stripe. Status will sync via webhook.',
    };
  };

  // ── Admin: Mark provider payout as paid ───────────────────
  markProviderPaid = async (id: string) => {
    const payment = await this.Payment.findById(id);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.status !== PaymentStatusEnum.PAID) {
      throw ApiException.badRequest('Payment must be in paid status');
    }
    if (payment.providerPayoutStatus === PayoutStatus.PAID) {
      throw ApiException.badRequest('Provider payout already marked as paid');
    }

    payment.set({
      providerPayoutStatus: PayoutStatus.PAID,
      providerPaidAt: new Date(),
    });
    await payment.save();

    this.logger.log({ paymentRef: payment.paymentRef }, 'Provider payout marked as paid');
    return payment;
  };

  // ── Admin: Manually confirm pay-later payment ─────────────
  adminConfirmPayment = async (id: string) => {
    const payment = await this.Payment.findById(id);
    if (!payment) throw ApiException.notFound('Payment not found');
    if (payment.status === PaymentStatusEnum.PAID) {
      return payment;
    }
    if (
      ![PaymentStatusEnum.AWAITING_PROOF, PaymentStatusEnum.PROCESSING].includes(payment.status)
    ) {
      throw ApiException.badRequest(`Cannot confirm payment with status ${payment.status}`);
    }

    return this.confirmPayment(id, 'manual-confirmation');
  };

  // ── Admin: Revenue time-series ──────────────────────────────
  adminGetRevenue = async (filters: { period?: string; from?: string; to?: string }) => {
    const { period = 'daily', from, to } = filters;

    const fromDate = from ? new Date(from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const toDate = to ? new Date(to) : new Date();

    let dateFormat: string;
    switch (period) {
      case 'monthly':
        dateFormat = '%Y-%m';
        break;
      case 'weekly':
        dateFormat = '%Y-W%V';
        break;
      default:
        dateFormat = '%Y-%m-%d';
    }

    const totalAmountLkrExpr = { $ifNull: ['$totalAmountLkr', '$totalAmount'] };
    const platformFeeAmountLkr = platformFeeAmountLkrExpr();
    const providerPayoutAmountLkr = providerPayoutAmountLkrExpr();

    const result = await this.Payment.aggregate([
      {
        $match: {
          status: PaymentStatusEnum.PAID,
          paidAt: { $gte: fromDate, $lte: toDate },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: dateFormat, date: '$paidAt' } },
          totalRevenue: { $sum: totalAmountLkrExpr },
          platformFees: { $sum: platformFeeAmountLkr },
          providerPayouts: { $sum: providerPayoutAmountLkr },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    return {
      period,
      from: fromDate,
      to: toDate,
      data: result.map((r) => ({
        date: r._id,
        totalRevenue: r.totalRevenue,
        platformFees: r.platformFees,
        providerPayouts: r.providerPayouts,
        count: r.count,
      })),
    };
  };

  // ── Admin: Payouts grouped by provider ──────────────────────
  adminGetPayouts = async (filters: {
    groupBy?: string;
    payoutStatus?: string;
    page?: number;
    limit?: number;
  }) => {
    const { payoutStatus, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;

    const baseMatch: Record<string, unknown> = { status: PaymentStatusEnum.PAID };
    const providerPayoutAmountLkr = providerPayoutAmountLkrExpr();
    const eligiblePendingCond = {
      $and: [
        { $eq: ['$providerPayoutStatus', PayoutStatus.PENDING] },
        { $lte: ['$settlementAvailableAt', new Date()] },
        {
          $not: [
            { $in: ['$refundRequestStatus', PayoutEligibilityPolicy.getActiveDisputeStatuses()] },
          ],
        },
        {
          $or: [
            { $eq: ['$payoutRequestId', null] },
            { $eq: [{ $type: '$payoutRequestId' }, 'missing'] },
          ],
        },
      ],
    };
    const paidCond = { $eq: ['$providerPayoutStatus', PayoutStatus.PAID] };

    const result = await this.Payment.aggregate([
      { $match: baseMatch },
      {
        $group: {
          _id: '$providerId',
          totalOwed: { $sum: providerPayoutAmountLkr },
          totalPaid: {
            $sum: {
              $cond: [paidCond, providerPayoutAmountLkr, 0],
            },
          },
          totalPending: {
            $sum: {
              $cond: [eligiblePendingCond, providerPayoutAmountLkr, 0],
            },
          },
          count: {
            $sum: {
              $cond: [
                payoutStatus === PayoutStatus.PAID ? paidCond : eligiblePendingCond,
                1,
                0,
              ],
            },
          },
        },
      },
      ...(payoutStatus === PayoutStatus.PENDING
        ? [{ $match: { totalPending: { $gt: 0 } } }]
        : payoutStatus === PayoutStatus.PAID
          ? [{ $match: { totalPaid: { $gt: 0 } } }]
          : []),
      { $sort: { totalPending: -1, totalPaid: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $lookup: {
          from: 'providers',
          localField: '_id',
          foreignField: '_id',
          as: 'provider',
        },
      },
      { $unwind: { path: '$provider', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          providerId: '$_id',
          providerName: {
            $concat: [
              { $ifNull: ['$provider.firstName', ''] },
              ' ',
              { $ifNull: ['$provider.lastName', ''] },
            ],
          },
          totalOwed: 1,
          totalPaid: 1,
          totalPending: 1,
          count: 1,
        },
      },
    ]);

    return { data: result, page, limit };
  };
}
