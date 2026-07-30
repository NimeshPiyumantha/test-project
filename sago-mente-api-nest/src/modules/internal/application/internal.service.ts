/**
 * Ported from `sago-mente-backend/src/modules/internal/internal.service.ts`.
 * Business logic is copied VERBATIM. The seams are:
 *   · `ApiError`                          → `ApiException`
 *   · `logger` (pino)                     → Nest `Logger` (`.info` → `.log`)
 *   · `publishNotification` / `NotificationEvent` → `NotificationPublisherService`
 *   · `appConfig.clientUrl`               → `ConfigService` → `CLIENT_URL[0]`
 *   · Payment / Booking / SubscriptionCheckoutIntent (NOT ported) → loose
 *     `strict:false` seam models on the same collections (see domain/*.seam.ts)
 *   · Subscription / PlanMaster / Invoice models (ported schemas) → injected models
 *   · `invoiceService.generateInvoice`    → `InvoiceService`
 *   · `billingService.createRecord`       → `BillingHistoryService`
 *   · `assignFreeSubscription` / `syncSubscriptionPlanSlugEverywhere` → `SubscriptionService`
 *   · `cancelStripeSubscription`          → `PaymentGatewaySeamService` (faithful HTTP port)
 *   · reward-fulfillment consume/release  → `RewardFulfillmentService`
 *   · dynamic `import("../incentive/incentive.triggers")` → `IncentiveTriggersService`
 *   · dynamic `import("../booking/booking.service").finalizeSlotOnPayment`
 *                                          → `BookingFinalizeSeamService` (PARTIAL — see seam header)
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { InvoiceService } from '../../invoice/application/invoice.service';
import { SubscriptionService } from '../../subscription/application/subscription.service';
import { BillingHistoryService } from '../../subscription/application/billing-history.service';
import { RewardFulfillmentService } from '../../incentive/application/reward-fulfillment.service';
import { IncentiveTriggersService } from '../../incentive/application/incentive-triggers.service';
import {
  INVOICE_MODEL,
  InvoiceStatus,
} from '../../invoice/domain/invoice.schema';
import {
  SUBSCRIPTION_MODEL,
  SubscriptionPlan,
  SubscriptionStatus,
  PaymentStatus as SubPaymentStatus,
} from '../../subscription/domain/subscription.schema';
import { PLAN_MASTER_MODEL } from '../../subscription/domain/plan-master.schema';
import {
  BillingStatus,
  BillingAction,
} from '../../subscription/domain/billing-history.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  PAYMENT_MODEL,
  PaymentStatusEnum,
  PayoutStatus,
  RefundFlowOwner,
} from '../../payment/domain/payment.schema';
import { BOOKING_MODEL } from '../../booking/domain/booking.schema';
import { CHECKOUT_INTENT_MODEL } from '../domain/checkout-intent.seam.schema';
import { PaymentGatewaySeamService } from './payment-gateway.seam';
import { BookingService } from '../../booking/application/booking.service';

// ─── Payment Confirmed (from Gateway) ─────────────────────

export interface PaymentConfirmData {
  bookingId: string;
  transactionId: string;
  stripePaymentIntentId: string;
  stripeSessionId?: string;
  amount: number;
  currency: string;
  paidAt: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

function formatEmailDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatEmailDateTime(date: Date): string {
  const day = formatEmailDate(date);
  const time = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  return `${day}, ${time}`;
}

function addBusinessDays(date: Date, days: number): Date {
  const result = new Date(date);
  let added = 0;

  while (added < days) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) added++;
  }

  return result;
}

// ─── Payment Failed (from Gateway) ────────────────────────

export interface PaymentFailedData {
  bookingId: string;
  transactionId: string;
  reason: string;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Subscription Updated (from Gateway) ──────────────────

export interface SubscriptionUpdateData {
  userId: string;
  event:
    | 'active'
    | 'renewed'
    | 'cancelled'
    | 'past_due'
    | 'expired'
    | 'auto_downgrade';
  planId: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  stripeSubscriptionId: string;
  stripeSessionId?: string;
  stripeInvoiceId?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Refund Completed (from Gateway) ──────────────────────

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function toFiniteNumber(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function toMajorCurrencyUnit(minorAmount: number): number {
  return roundMoney(minorAmount / 100);
}

function clampRefundAmount(payment: any, amount: number): number {
  return roundMoney(
    Math.min(Math.max(amount, 0), roundMoney(payment.totalAmount)),
  );
}

function isFullRefundAmount(payment: any, amount: number): boolean {
  return clampRefundAmount(payment, amount) >= roundMoney(payment.totalAmount);
}

function refundPercentFor(payment: any, refundAmount: number): number {
  const storedPercent = toFiniteNumber(payment.refundRequestPercent);
  if (storedPercent !== null) return storedPercent;
  if (!payment.totalAmount) return 0;
  return roundMoney((refundAmount / payment.totalAmount) * 100);
}

function proratedLkrAmount(
  payment: any,
  amount: number,
  fallbackField: 'platformFeeAmountLkr' | 'providerPayoutAmountLkr',
): number | null {
  const rate = toFiniteNumber(payment.exchangeRateToLkr);
  if (rate !== null && rate > 0) return roundMoney(amount * rate);

  const totalLkr = toFiniteNumber(payment.totalAmountLkr);
  if (totalLkr !== null && payment.totalAmount > 0) {
    return roundMoney(totalLkr * (amount / payment.totalAmount));
  }

  return fallbackField === 'platformFeeAmountLkr'
    ? toFiniteNumber(payment.platformFeeAmountLkr)
    : toFiniteNumber(payment.providerPayoutAmountLkr);
}

export interface RefundCompleteData {
  transactionId: string;
  refundId: string;
  amount: number;
  status: 'succeeded' | 'failed';
}

// ─── Payment Method Updated (from Gateway) ───────────────

export interface PaymentMethodUpdateData {
  userId: string;
  event: 'attached' | 'detached' | 'updated' | 'auto_updated';
  paymentMethodId: string;
  brand?: string;
  last4?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Invoice Notification (from Gateway) ─────────────────

export interface InvoiceNotifyData {
  userId: string;
  event: 'upcoming' | 'created' | 'finalized' | 'payment_action_required';
  stripeInvoiceId: string;
  stripeSubscriptionId?: string;
  amountDue: number;
  currency: string;
  dueDate?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Setup Intent Updated (from Gateway) ─────────────────

export interface SetupIntentData {
  userId: string;
  event: 'succeeded' | 'failed' | 'canceled';
  setupIntentId: string;
  paymentMethodId?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Customer Updated (from Gateway) ─────────────────────

export interface CustomerUpdateData {
  userId: string;
  event: 'created' | 'updated' | 'deleted';
  stripeCustomerId: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

// ─── Charge Dispute (from Gateway) ───────────────────────

export interface ChargeDisputeData {
  transactionId: string;
  event: 'created' | 'closed';
  disputeId: string;
  amount: number;
  currency: string;
  reason?: string;
  status?: string;
  stripeEventId?: string;
  stripeEventType?: string;
}

@Injectable()
export class InternalService {
  private readonly logger = new Logger(InternalService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly notifications: NotificationPublisherService,
    private readonly invoiceService: InvoiceService,
    private readonly subscriptionService: SubscriptionService,
    private readonly billingService: BillingHistoryService,
    private readonly rewardFulfillment: RewardFulfillmentService,
    private readonly incentiveTriggers: IncentiveTriggersService,
    private readonly paymentGateway: PaymentGatewaySeamService,
    private readonly bookingService: BookingService,
    @InjectModel(PAYMENT_MODEL) private readonly Payment: Model<Record<string, any>>,
    @InjectModel(BOOKING_MODEL) private readonly Booking: Model<Record<string, any>>,
    @InjectModel(INVOICE_MODEL) private readonly Invoice: Model<Record<string, any>>,
    @InjectModel(SUBSCRIPTION_MODEL) private readonly Subscription: Model<Record<string, any>>,
    @InjectModel(PLAN_MASTER_MODEL) private readonly PlanMaster: Model<Record<string, any>>,
    @InjectModel(CHECKOUT_INTENT_MODEL)
    private readonly SubscriptionCheckoutIntent: Model<Record<string, any>>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: Model<UserProfileDocument>,
  ) {}

  private get clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0];
  }

  // ─── Payment Confirmed (from Gateway) ─────────────────────

  confirmPaymentFromGateway = async (data: PaymentConfirmData) => {
    // Prefer strong gateway identifiers, then fallback to booking id.
    const payment = await this.Payment.findOne({
      $or: [
        { gatewayTransactionId: data.transactionId },
        { gatewayOrderId: data.stripePaymentIntentId },
        ...(data.stripeSessionId
          ? [{ gatewayOrderId: data.stripeSessionId }]
          : []),
        {
          bookingId: data.bookingId,
          status: {
            $nin: [PaymentStatusEnum.CANCELLED, PaymentStatusEnum.FAILED],
          },
        },
      ],
    });

    if (!payment) {
      throw ApiException.notFound(
        `Payment not found for booking: ${data.bookingId}`,
      );
    }

    // Idempotent — skip if already paid
    if (payment.status === PaymentStatusEnum.PAID) {
      this.logger.log(
        { paymentRef: payment.paymentRef },
        'Payment already confirmed (idempotent)',
      );
      return payment;
    }

    payment.set({
      status: PaymentStatusEnum.PAID,
      gatewayTransactionId: data.transactionId,
      gatewayOrderId: data.stripeSessionId ?? data.stripePaymentIntentId,
      paidAt: new Date(data.paidAt),
      gatewayWebhookData: {
        source: 'payment-gateway',
        stripeEventId: data.stripeEventId,
        stripeEventType: data.stripeEventType,
        stripeSessionId: data.stripeSessionId,
        stripePaymentIntentId: data.stripePaymentIntentId,
        amount: data.amount,
        currency: data.currency,
      },
    });
    await payment.save();

    // Race-to-pay: atomically claim the slot. The first payment(s) up to capacity win
    // and the booking is CONFIRMED; a late payment loses, gets auto-refunded and the
    // user is notified — so the success side-effects below must be skipped.
    const outcome = await this.bookingService.finalizeSlotOnPayment(
      payment.bookingId,
    );
    if (outcome !== 'won') {
      await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id as string);
      this.logger.log(
        {
          paymentRef: payment.paymentRef,
          transactionId: data.transactionId,
          outcome,
        },
        'Payment confirmed but slot not won — auto-refunded',
      );
      return payment;
    }

    await this.rewardFulfillment.consumeReservedRewardForPayment(payment._id as string);

    // Auto-generate invoice
    try {
      await this.invoiceService.generateInvoice(String(payment._id));
    } catch (err) {
      this.logger.warn(
        { paymentId: payment._id, err },
        'Failed to auto-generate invoice',
      );
    }

    // Award incentive points for successful payment
    try {
      const providerDoc = await this.Provider.findById(payment.providerId)
        .select('userId')
        .lean();
      await this.incentiveTriggers.awardPaymentSuccessPoints(
        payment.userId,
        providerDoc?.userId ?? null,
        String(payment.bookingId),
      );
    } catch (err) {
      this.logger.warn(
        { err, paymentRef: payment.paymentRef },
        'Failed to award payment points (non-critical)',
      );
    }

    // Look up booking ref + the just-generated invoice for a richer receipt email.
    const booking = await this.Booking.findById(payment.bookingId)
      .select('bookingRef')
      .lean();
    const bookingRef = booking?.bookingRef ?? String(payment.bookingId);
    const invoice = await this.Invoice.findOne({ paymentId: payment._id })
      .select('invoiceNumber items taxAmount')
      .lean();
    const [userProfile, providerProfile] = await Promise.all([
      this.UserProfile.findOne({ userId: payment.userId })
        .select('firstName lastName email membershipNo')
        .lean(),
      payment.providerId
        ? this.Provider.findById(payment.providerId)
            .select('userId firstName lastName email membershipNo')
            .lean()
        : Promise.resolve(null),
    ]);
    const primaryItem = invoice?.items?.[0] ?? null;
    const paidAtIso = payment.paidAt?.toISOString() ?? new Date().toISOString();
    const userName = userProfile
      ? `${userProfile.firstName ?? ''} ${userProfile.lastName ?? ''}`.trim()
      : '';
    const providerName = providerProfile
      ? `${providerProfile.firstName ?? ''} ${providerProfile.lastName ?? ''}`.trim()
      : '';

    // Publish notification to user (drives the payment-receipt email template).
    // Platform fee is a provider-side commission, not a customer line, so it is
    // intentionally omitted from the customer receipt breakdown.
    this.notifications.publishNotification({
      type: NotificationEvent.PAYMENT_CONFIRMED,
      recipientId: payment.userId,
      recipient: userProfile?.email
        ? {
            email: userProfile.email,
            name: userName || userProfile.membershipNo || 'Customer',
          }
        : undefined,
      data: {
        paymentRef: payment.paymentRef,
        bookingId: String(payment.bookingId),
        bookingRef,
        amount: payment.totalAmount,
        currency: payment.currency,
        paidAt: paidAtIso,
        // Receipt enrichment
        invoiceNumber: invoice?.invoiceNumber ?? null,
        recipientName: userName || 'Customer',
        recipientMembershipNo: userProfile?.membershipNo ?? null,
        customerName: payment.billingInfo?.name ?? (userName || null),
        customerMembershipNo: userProfile?.membershipNo ?? null,
        customerEmail:
          payment.billingInfo?.email ?? userProfile?.email ?? null,
        customerPhone: payment.billingInfo?.phone ?? null,
        serviceName: primaryItem?.description ?? null,
        serviceQty: primaryItem?.quantity ?? 1,
        serviceAmount: primaryItem?.total ?? payment.subtotal,
        subtotal: payment.subtotal,
        taxAmount: invoice?.taxAmount ?? 0,
        taxPercent: 0,
        paymentMethod: payment.paymentMethod ?? null,
        receiptUrl: '/user/dashboard/payments',
      },
    });

    // Publish notification to provider
    if (providerProfile?.userId) {
      this.notifications.publishNotification({
        type: NotificationEvent.PAYMENT_CONFIRMED,
        recipientId: providerProfile.userId,
        recipient: providerProfile.email
          ? {
              email: providerProfile.email,
              name:
                providerName || providerProfile.membershipNo || 'Provider',
            }
          : undefined,
        data: {
          paymentRef: payment.paymentRef,
          bookingId: String(payment.bookingId),
          bookingRef,
          amount: payment.totalAmount,
          currency: payment.currency,
          paidAt: payment.paidAt?.toISOString() ?? new Date().toISOString(),
          invoiceNumber: invoice?.invoiceNumber ?? null,
          recipientName: providerName || 'Provider',
          recipientMembershipNo: providerProfile.membershipNo ?? null,
          serviceName: primaryItem?.description ?? null,
          serviceAmount:
            primaryItem?.total ?? payment.subtotal ?? payment.totalAmount,
          platformFeeAmount: payment.platformFeeAmount,
          platformFeePercent: payment.platformFeePercent,
          providerPayoutAmount: payment.providerPayoutAmount,
          receiptUrl: '/provider/dashboard/payments',
          isProviderNotification: true,
        },
      });
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, transactionId: data.transactionId },
      'Payment confirmed via gateway callback',
    );

    return payment;
  };

  // ─── Payment Failed (from Gateway) ────────────────────────

  markPaymentFailed = async (data: PaymentFailedData) => {
    const payment = await this.Payment.findOne({
      $or: [
        {
          gatewayTransactionId: data.transactionId,
          status: PaymentStatusEnum.PENDING,
        },
        ...(data.stripeSessionId
          ? [
              {
                gatewayOrderId: data.stripeSessionId,
                status: PaymentStatusEnum.PENDING,
              },
            ]
          : []),
        ...(data.stripePaymentIntentId
          ? [
              {
                gatewayOrderId: data.stripePaymentIntentId,
                status: PaymentStatusEnum.PENDING,
              },
            ]
          : []),
        { bookingId: data.bookingId, status: PaymentStatusEnum.PENDING },
      ],
    });

    if (!payment) {
      this.logger.warn(
        { bookingId: data.bookingId },
        'No pending payment found to mark as failed',
      );
      return null;
    }

    payment.set({
      status: PaymentStatusEnum.FAILED,
      gatewayTransactionId: data.transactionId,
      gatewayWebhookData: {
        source: 'payment-gateway',
        reason: data.reason,
        stripeSessionId: data.stripeSessionId,
        stripePaymentIntentId: data.stripePaymentIntentId,
        stripeEventId: data.stripeEventId,
        stripeEventType: data.stripeEventType,
      },
    });
    await payment.save();
    await this.rewardFulfillment.releaseReservedRewardForPayment(payment._id as string);

    // Look up booking ref for notification templates
    const failedBooking = await this.Booking.findById(payment.bookingId)
      .select('bookingRef')
      .lean();
    const failedBookingRef = failedBooking?.bookingRef ?? String(payment.bookingId);

    // Publish notification to user
    this.notifications.publishNotification({
      type: NotificationEvent.PAYMENT_FAILED,
      recipientId: payment.userId,
      data: {
        paymentRef: payment.paymentRef,
        bookingId: String(payment.bookingId),
        bookingRef: failedBookingRef,
        reason: data.reason,
        retryUrl: '/user/dashboard/bookings',
      },
    });

    // Publish notification to provider
    if (payment.providerId) {
      try {
        const provider = await this.Provider.findById(payment.providerId)
          .select('userId')
          .lean();
        if (provider?.userId) {
          this.notifications.publishNotification({
            type: NotificationEvent.PAYMENT_FAILED,
            recipientId: provider.userId,
            data: {
              paymentRef: payment.paymentRef,
              bookingId: String(payment.bookingId),
              bookingRef: failedBookingRef,
              reason: data.reason,
              isProviderNotification: true,
            },
          });
        }
      } catch (err) {
        this.logger.warn(
          { err, paymentRef: payment.paymentRef },
          'Failed to notify provider of payment failure (non-critical)',
        );
      }
    }

    this.logger.log(
      { paymentRef: payment.paymentRef, reason: data.reason },
      'Payment marked as failed via gateway callback',
    );

    return payment;
  };

  // ─── Subscription Updated (from Gateway) ──────────────────

  /** Resolve a planId (ObjectId, price_xxx, or slug) to a valid SubscriptionPlan slug. */
  private resolvePlanSlug = async (planId: string): Promise<string> => {
    if (planId.startsWith('price_')) {
      const plan = await this.PlanMaster.findOne({
        $or: [{ stripePriceId: planId }, { stripePriceIdAnnual: planId }],
      })
        .select('slug')
        .lean();
      return plan?.slug ?? planId;
    }
    if (Types.ObjectId.isValid(planId)) {
      const plan = await this.PlanMaster.findById(planId).select('slug').lean();
      return plan?.slug ?? planId;
    }
    return planId; // already a slug
  };

  /** Resolve plan price + currency from PlanMaster by slug (falls back to 0/MYR). */
  private resolvePlanPrice = async (
    slug: string,
  ): Promise<{ amount: number; currency: string }> => {
    try {
      const plan = await this.PlanMaster.findOne({ slug })
        .select('price currency')
        .lean();
      return plan
        ? { amount: plan.price ?? 0, currency: plan.currency ?? 'MYR' }
        : { amount: 0, currency: 'MYR' };
    } catch {
      return { amount: 0, currency: 'MYR' };
    }
  };

  handleSubscriptionUpdate = async (data: SubscriptionUpdateData) => {
    this.logger.log(
      {
        userId: data.userId,
        event: data.event,
        planId: data.planId,
        stripeSubId: data.stripeSubscriptionId,
      },
      '>>> handleSubscriptionUpdate called',
    );

    // Find existing subscription — check all statuses (user may have cancelled/expired sub)
    const subscription = await this.Subscription.findOne({
      userId: data.userId,
    }).sort({ createdAt: -1 });

    this.logger.log(
      {
        found: !!subscription,
        subId: subscription?._id,
        plan: subscription?.plan,
        status: subscription?.status,
      },
      '>>> Existing subscription lookup result',
    );

    switch (data.event) {
      case 'active': {
        // Resolve the plan slug from whatever planId format we received
        const resolvedPlan = await this.resolvePlanSlug(data.planId);
        this.logger.log(
          { resolvedPlan, originalPlanId: data.planId },
          '>>> Plan slug resolved',
        );

        if (subscription) {
          const nextStart = new Date(data.currentPeriodStart);
          let nextEnd = data.currentPeriodEnd
            ? new Date(data.currentPeriodEnd)
            : subscription.currentPeriodEnd;

          // Guard: if start and end are identical (Stripe invoice period bug),
          // compute correct period from the plan's billing interval
          if (
            nextStart.getTime() === nextEnd.getTime() ||
            nextEnd.getTime() - nextStart.getTime() < 86400000
          ) {
            const plan = await this.PlanMaster.findOne({
              $or: [
                { slug: resolvedPlan },
                { stripePriceId: data.planId },
                { stripePriceIdAnnual: data.planId },
              ],
            })
              .select('durationDays')
              .lean();
            const days = plan?.durationDays ?? 30;
            nextEnd = new Date(nextStart.getTime() + days * 24 * 60 * 60 * 1000);
            this.logger.log(
              { nextStart, nextEnd, days },
              '>>> Fixed identical period dates using plan durationDays',
            );
          }
          const alreadyApplied =
            subscription.status === SubscriptionStatus.ACTIVE &&
            subscription.currentPeriodStart.getTime() === nextStart.getTime() &&
            subscription.currentPeriodEnd.getTime() === nextEnd.getTime() &&
            subscription.stripeSubscriptionId === data.stripeSubscriptionId;
          if (alreadyApplied) {
            this.logger.log(
              { userId: data.userId, subscriptionId: subscription._id },
              'Subscription active event already applied (idempotent)',
            );
            return subscription;
          }

          // If user had a different Stripe subscription (e.g., switching monthly→annual),
          // cancel the old one so they don't get double-billed
          const oldStripeSubId = subscription.stripeSubscriptionId;
          if (oldStripeSubId && oldStripeSubId !== data.stripeSubscriptionId) {
            try {
              await this.paymentGateway.cancelStripeSubscription(
                oldStripeSubId,
                { immediate: true },
              );
              this.logger.log(
                { userId: data.userId, oldStripeSubId },
                'Cancelled old Stripe subscription (replaced by new checkout)',
              );
            } catch (err) {
              this.logger.warn(
                { err, oldStripeSubId },
                'Failed to cancel old Stripe sub (may already be cancelled)',
              );
            }
          }

          // Reactivate or update existing — store Stripe IDs
          this.logger.log(
            { resolvedPlan, subId: subscription._id },
            '>>> Setting subscription plan to resolvedPlan',
          );
          subscription.set({
            status: SubscriptionStatus.ACTIVE,
            currentPeriodStart: nextStart,
            currentPeriodEnd: nextEnd,
            stripeSubscriptionId: data.stripeSubscriptionId,
            plan: resolvedPlan,
            retryCount: 0,
            cancelAtPeriodEnd: false,
            cancelledAt: null,
            cancellationReason: null,
          });

          try {
            await subscription.save();
            this.logger.log(
              { plan: subscription.plan, status: subscription.status },
              '>>> Subscription SAVED successfully',
            );
          } catch (saveErr) {
            this.logger.error(
              { saveErr, resolvedPlan },
              '>>> Subscription SAVE FAILED — likely enum validation error',
            );
            throw saveErr;
          }

          await this.subscriptionService.syncSubscriptionPlanSlugEverywhere(
            data.userId,
          );
          this.logger.log(
            { userId: data.userId, planId: resolvedPlan },
            'Subscription activated',
          );

          // Billing record
          const activatedPrice = await this.resolvePlanPrice(resolvedPlan);
          await this.billingService.createRecord({
            userId: data.userId,
            subscriptionId: String(subscription._id),
            planSlug: resolvedPlan,
            planName: resolvedPlan,
            action: BillingAction.UPGRADE,
            details: `Subscription activated via Stripe`,
            amount: activatedPrice.amount,
            currency: activatedPrice.currency,
            status: BillingStatus.SUCCESS,
            paymentMethod: 'stripe',
            transactionId: data.stripeSubscriptionId,
            periodStart: nextStart,
            periodEnd: nextEnd,
          });

          // Award subscription upgrade points (paid plans only)
          try {
            await this.incentiveTriggers.awardSubscriptionUpgradePoints(
              data.userId,
              resolvedPlan,
            );
          } catch (err) {
            this.logger.warn(
              { err, userId: data.userId },
              'Failed to award subscription upgrade points (non-critical)',
            );
          }

          // Send subscription activated notification
          this.notifications.publishNotification({
            type: NotificationEvent.SUBSCRIPTION_ACTIVATED,
            recipientId: data.userId,
            data: {
              planId: resolvedPlan,
              planName: resolvedPlan,
              periodEnd: nextEnd.toISOString(),
            },
          });

          // Mark checkout intent as completed AFTER subscription is saved
          if (data.stripeSessionId) {
            await this.SubscriptionCheckoutIntent.updateOne(
              { stripeSessionId: data.stripeSessionId },
              { $set: { status: 'completed' } },
            );
          }

          return subscription;
        }
        // Create new subscription with Stripe IDs
        const periodStart = new Date(data.currentPeriodStart);
        let periodEnd = data.currentPeriodEnd
          ? new Date(data.currentPeriodEnd)
          : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

        // Guard: if start and end are identical, compute from plan durationDays
        if (
          periodStart.getTime() === periodEnd.getTime() ||
          periodEnd.getTime() - periodStart.getTime() < 86400000
        ) {
          const plan = await this.PlanMaster.findOne({
            $or: [
              { slug: resolvedPlan },
              { stripePriceId: data.planId },
              { stripePriceIdAnnual: data.planId },
            ],
          })
            .select('durationDays')
            .lean();
          const days = plan?.durationDays ?? 30;
          periodEnd = new Date(periodStart.getTime() + days * 24 * 60 * 60 * 1000);
          this.logger.log(
            { periodStart, periodEnd, days },
            '>>> Fixed identical period dates for new subscription',
          );
        }

        const newSubPrice = await this.resolvePlanPrice(resolvedPlan);
        const newSub = await this.Subscription.create({
          userId: data.userId,
          plan: resolvedPlan,
          status: SubscriptionStatus.ACTIVE,
          stripeSubscriptionId: data.stripeSubscriptionId,
          stripeCustomerId: null, // Will be set from gateway Customer model
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          autoRenew: true,
          retryCount: 0,
          payments: [
            {
              amount: newSubPrice.amount,
              currency: newSubPrice.currency,
              paymentStatus: SubPaymentStatus.PAID,
              paymentMethod: 'stripe',
              transactionId: data.stripeInvoiceId ?? data.stripeSubscriptionId,
              paidAt: new Date(),
              periodStart,
              periodEnd,
            },
          ],
        });

        await this.subscriptionService.syncSubscriptionPlanSlugEverywhere(
          data.userId,
        );

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_ACTIVATED,
          recipientId: data.userId,
          data: {
            planId: resolvedPlan,
            planName: resolvedPlan,
            periodEnd: periodEnd.toISOString(),
          },
        });

        // Billing record
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(newSub._id),
          planSlug: resolvedPlan,
          planName: resolvedPlan,
          action: BillingAction.NEW_SUBSCRIPTION,
          details: `New subscription created via Stripe checkout`,
          amount: newSubPrice.amount,
          currency: newSubPrice.currency,
          status: BillingStatus.SUCCESS,
          paymentMethod: 'stripe',
          transactionId: data.stripeSubscriptionId,
          periodStart,
          periodEnd,
        });

        // Award subscription upgrade points (paid plans only)
        try {
          await this.incentiveTriggers.awardSubscriptionUpgradePoints(
            data.userId,
            resolvedPlan,
          );
        } catch (err) {
          this.logger.warn(
            { err, userId: data.userId },
            'Failed to award subscription points (non-critical)',
          );
        }

        // Mark checkout intent as completed AFTER subscription is created
        if (data.stripeSessionId) {
          await this.SubscriptionCheckoutIntent.updateOne(
            { stripeSessionId: data.stripeSessionId },
            { $set: { status: 'completed' } },
          );
        }

        this.logger.log(
          { userId: data.userId, planId: resolvedPlan },
          'New subscription created via gateway',
        );
        return newSub;
      }

      case 'renewed': {
        if (!subscription) {
          this.logger.warn(
            { userId: data.userId },
            'No active subscription to renew',
          );
          return null;
        }
        const nextStart = new Date(data.currentPeriodStart);
        const nextEnd = new Date(data.currentPeriodEnd);
        const renewalTxnId = data.stripeInvoiceId ?? data.stripeSubscriptionId;
        const renewalPrice = await this.resolvePlanPrice(
          String(subscription.plan),
        );
        const duplicateRenewal = subscription.payments.some(
          (p: any) =>
            p.transactionId === renewalTxnId &&
            p.periodStart.getTime() === nextStart.getTime() &&
            p.periodEnd.getTime() === nextEnd.getTime(),
        );

        if (!duplicateRenewal) {
          subscription.payments.push({
            amount: renewalPrice.amount,
            currency: renewalPrice.currency,
            paymentStatus: SubPaymentStatus.PAID,
            paymentMethod: 'stripe',
            transactionId: renewalTxnId,
            paidAt: new Date(),
            periodStart: nextStart,
            periodEnd: nextEnd,
          });
        }

        subscription.set({
          currentPeriodStart: nextStart,
          currentPeriodEnd: nextEnd,
          status: SubscriptionStatus.ACTIVE,
          retryCount: 0,
        });
        await subscription.save();

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_RENEWED,
          recipientId: data.userId,
          data: {
            planId: data.planId,
            planName: String(subscription.plan),
            periodEnd: nextEnd.toISOString(),
          },
        });

        // Billing record
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(subscription._id),
          planSlug: String(subscription.plan),
          planName: String(subscription.plan),
          action: BillingAction.RENEWAL,
          details: `Subscription renewed via Stripe`,
          amount: renewalPrice.amount,
          currency: renewalPrice.currency,
          status: BillingStatus.SUCCESS,
          paymentMethod: 'stripe',
          transactionId: renewalTxnId,
          periodStart: nextStart,
          periodEnd: nextEnd,
        });

        this.logger.log(
          { userId: data.userId },
          'Subscription renewed via gateway',
        );
        return subscription;
      }

      case 'cancelled': {
        const previousPlan = subscription?.plan;

        if (subscription) {
          subscription.set({
            status: SubscriptionStatus.CANCELLED,
            cancelledAt: new Date(),
            autoRenew: false,
          });
          await subscription.save();
        } else {
          this.logger.warn(
            { userId: data.userId },
            'No active subscription to cancel',
          );
        }

        // Determine the free plan based on current plan type
        const isProviderCancelled =
          previousPlan === SubscriptionPlan.PREMIUM_PROVIDER ||
          previousPlan === SubscriptionPlan.PRO_PROVIDER ||
          previousPlan === SubscriptionPlan.FREE_PROVIDER;
        const freePlanCancelled = isProviderCancelled
          ? SubscriptionPlan.FREE_PROVIDER
          : SubscriptionPlan.FREE_USER;

        // Assign free subscription so the user is never in limbo
        const freeSub = await this.subscriptionService.assignFreeSubscription(
          data.userId,
          freePlanCancelled,
        );
        await this.subscriptionService.syncSubscriptionPlanSlugEverywhere(
          data.userId,
        );

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_EXPIRED,
          recipientId: data.userId,
          data: {
            planId: previousPlan ?? freePlanCancelled,
            previousPlan: previousPlan ?? 'unknown',
            newPlan: freePlanCancelled,
            reason: 'Subscription cancelled',
            resubscribeUrl: '/settings/subscription',
          },
        });

        // Billing record
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(freeSub._id),
          planSlug: freePlanCancelled,
          planName: freePlanCancelled,
          action: BillingAction.CANCELLATION,
          details: `Subscription cancelled — downgraded from ${previousPlan ?? 'paid'} to ${freePlanCancelled}`,
          amount: 0,
          currency: 'MYR',
          status: BillingStatus.SUCCESS,
          paymentMethod: null,
          periodStart: freeSub.currentPeriodStart,
          periodEnd: freeSub.currentPeriodEnd,
        });

        this.logger.log(
          {
            userId: data.userId,
            previousPlan,
            newPlan: freePlanCancelled,
          },
          'Subscription cancelled via gateway, assigned free plan',
        );
        return freeSub;
      }

      case 'past_due': {
        if (data.stripeSessionId) {
          await this.SubscriptionCheckoutIntent.updateOne(
            { stripeSessionId: data.stripeSessionId },
            { $set: { status: 'failed' } },
          );
        }
        if (!subscription) return null;

        subscription.retryCount = (subscription.retryCount || 0) + 1;
        subscription.set({ status: SubscriptionStatus.SUSPENDED });
        await subscription.save();

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_PAYMENT_FAILED,
          recipientId: data.userId,
          data: {
            planId: data.planId,
            planName: String(subscription.plan),
            reason: 'Payment past due',
            attemptCount: subscription.retryCount,
            retryUrl: '/settings/subscription',
          },
        });

        // Billing record for failed renewal
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(subscription._id),
          planSlug: String(subscription.plan),
          planName: String(subscription.plan),
          action: BillingAction.RENEWAL,
          details: `Subscription renewal payment failed (attempt ${subscription.retryCount})`,
          amount: 0,
          currency: 'MYR',
          status: BillingStatus.FAILED,
          paymentMethod: 'stripe',
          transactionId: data.stripeInvoiceId ?? null,
          periodStart: subscription.currentPeriodStart,
          periodEnd: subscription.currentPeriodEnd,
        });

        this.logger.log(
          { userId: data.userId, retryCount: subscription.retryCount },
          'Subscription marked past_due via gateway',
        );
        return subscription;
      }

      case 'expired': {
        if (!subscription) return null;
        const expiredPlan = subscription.plan;
        subscription.set({ status: SubscriptionStatus.EXPIRED });
        await subscription.save();

        // Determine the correct free plan based on the expired plan's role
        const isExpiredProvider =
          expiredPlan === SubscriptionPlan.PREMIUM_PROVIDER ||
          expiredPlan === SubscriptionPlan.PRO_PROVIDER ||
          expiredPlan === SubscriptionPlan.FREE_PROVIDER;
        const freeExpiredPlan = isExpiredProvider
          ? SubscriptionPlan.FREE_PROVIDER
          : SubscriptionPlan.FREE_USER;

        // Assign free subscription so the user is never in limbo
        const freeExpiredSub =
          await this.subscriptionService.assignFreeSubscription(
            data.userId,
            freeExpiredPlan,
          );
        await this.subscriptionService.syncSubscriptionPlanSlugEverywhere(
          data.userId,
        );

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_EXPIRED,
          recipientId: data.userId,
          data: {
            planId: data.planId,
            planName: String(expiredPlan),
            previousPlan: String(expiredPlan),
            newPlan: freeExpiredPlan,
            reason: 'Subscription expired',
            resubscribeUrl: '/settings/subscription',
          },
        });

        // Billing record
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(freeExpiredSub._id),
          planSlug: freeExpiredPlan,
          planName: freeExpiredPlan,
          action: BillingAction.CANCELLATION,
          details: `Subscription expired — downgraded from ${expiredPlan} to ${freeExpiredPlan}`,
          amount: 0,
          currency: 'MYR',
          status: BillingStatus.SUCCESS,
          paymentMethod: null,
          periodStart: subscription.currentPeriodStart,
          periodEnd: subscription.currentPeriodEnd,
        });

        this.logger.log(
          {
            userId: data.userId,
            previousPlan: expiredPlan,
            newPlan: freeExpiredPlan,
          },
          'Subscription expired via gateway, assigned free plan',
        );
        return freeExpiredSub;
      }

      case 'auto_downgrade': {
        // Auto-downgrade to free plan after repeated payment failures
        const previousPlan = subscription?.plan;

        // Cancel the Stripe subscription if it exists
        if (subscription?.stripeSubscriptionId) {
          try {
            await this.paymentGateway.cancelStripeSubscription(
              subscription.stripeSubscriptionId,
              { immediate: true },
            );
          } catch (err) {
            this.logger.warn(
              { err, userId: data.userId },
              'Failed to cancel Stripe sub during auto-downgrade (may already be cancelled)',
            );
          }
        }

        // Mark current subscription as cancelled
        if (subscription) {
          subscription.set({
            status: SubscriptionStatus.CANCELLED,
            cancelledAt: new Date(),
            autoRenew: false,
          });
          await subscription.save();
        }

        // Determine the free plan based on current plan type
        const isProvider =
          previousPlan === SubscriptionPlan.PREMIUM_PROVIDER ||
          previousPlan === SubscriptionPlan.PRO_PROVIDER ||
          previousPlan === SubscriptionPlan.FREE_PROVIDER;
        const freePlan = isProvider
          ? SubscriptionPlan.FREE_PROVIDER
          : SubscriptionPlan.FREE_USER;

        // Create new free subscription
        const freeSub = await this.subscriptionService.assignFreeSubscription(
          data.userId,
          freePlan,
        );
        await this.subscriptionService.syncSubscriptionPlanSlugEverywhere(
          data.userId,
        );

        this.notifications.publishNotification({
          type: NotificationEvent.SUBSCRIPTION_DOWNGRADED,
          recipientId: data.userId,
          data: {
            planId: data.planId,
            previousPlan: previousPlan ?? 'unknown',
            newPlan: freePlan,
            reason: 'Automatic downgrade after repeated payment failures',
            resubscribeUrl: '/settings/subscription',
          },
        });

        // Billing record
        await this.billingService.createRecord({
          userId: data.userId,
          subscriptionId: String(freeSub._id),
          planSlug: freePlan,
          planName: freePlan,
          action: BillingAction.DOWNGRADE,
          details: `Auto-downgraded from ${previousPlan ?? 'paid'} to ${freePlan} after payment failures`,
          amount: 0,
          currency: 'MYR',
          status: BillingStatus.SUCCESS,
          paymentMethod: null,
          periodStart: freeSub.currentPeriodStart,
          periodEnd: freeSub.currentPeriodEnd,
        });

        this.logger.log(
          { userId: data.userId, previousPlan, newPlan: freePlan },
          'Subscription auto-downgraded to free after payment failures',
        );

        return freeSub;
      }

      default:
        this.logger.warn(
          { event: data.event },
          'Unknown subscription event from gateway',
        );
        return null;
    }
  };

  // ─── Refund Completed (from Gateway) ──────────────────────

  private async settleFullRefund(payment: any, refundId: string) {
    payment.set({
      status: PaymentStatusEnum.REFUNDED,
      refundedAt: new Date(),
      refundReason: payment.refundReason ?? `Stripe refund: ${refundId}`,
      providerPayoutStatus: PayoutStatus.HELD,
      providerPayoutAmount: 0,
      providerPayoutAmountLkr: 0,
      platformFeeAmount: 0,
      platformFeeAmountLkr: 0,
      payoutRequestId: null,
      refundRequestPercent: payment.refundRequestPercent ?? 100,
      refundRequestAmount:
        payment.refundRequestAmount ?? roundMoney(payment.totalAmount),
    });
    await payment.save();

    const booking = await this.Booking.findByIdAndUpdate(
      payment.bookingId,
      { paymentStatus: 'refunded' },
      { new: true },
    );

    const voidedInvoice = await this.Invoice.findOneAndUpdate(
      { paymentId: payment._id, status: { $ne: InvoiceStatus.VOID } },
      { status: InvoiceStatus.VOID },
      { new: true },
    );

    return { booking, voidedInvoice };
  }

  private async settlePartialRefund(
    payment: any,
    refundAmount: number,
    refundId: string,
  ) {
    const amount = clampRefundAmount(payment, refundAmount);
    const retainedAmount = roundMoney(
      Math.max(0, payment.totalAmount - amount),
    );
    const platformFeePercent = toFiniteNumber(payment.platformFeePercent) ?? 0;
    const platformFeeAmount = roundMoney(
      (retainedAmount * platformFeePercent) / 100,
    );
    const providerPayoutAmount = roundMoney(
      Math.max(0, retainedAmount - platformFeeAmount),
    );

    payment.set({
      refundedAt: new Date(),
      refundReason: payment.refundReason ?? `Stripe refund: ${refundId}`,
      payoutRequestId: null,
      refundRequestPercent: refundPercentFor(payment, amount),
      refundRequestAmount: amount,
      platformFeeAmount,
      providerPayoutAmount,
      platformFeeAmountLkr: proratedLkrAmount(
        payment,
        platformFeeAmount,
        'platformFeeAmountLkr',
      ),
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

    const booking = await this.Booking.findById(payment.bookingId);
    return { booking, voidedInvoice: null };
  }

  handleRefundComplete = async (data: RefundCompleteData) => {
    // Find the payment by gatewayTransactionId
    const payment = await this.Payment.findOne({
      gatewayTransactionId: data.transactionId,
    });

    if (!payment) {
      this.logger.warn(
        { transactionId: data.transactionId },
        'No payment found for refund callback',
      );
      return null;
    }

    if (data.status !== 'succeeded') {
      this.logger.warn(
        { paymentRef: payment.paymentRef, refundId: data.refundId },
        'Refund failed via gateway callback',
      );
      return payment;
    }

    const refundAmount = toMajorCurrencyUnit(data.amount);
    const fullRefund = isFullRefundAmount(payment, refundAmount);
    const { booking, voidedInvoice } = fullRefund
      ? await this.settleFullRefund(payment, data.refundId)
      : await this.settlePartialRefund(payment, refundAmount, data.refundId);

    this.logger.log(
      {
        paymentRef: payment.paymentRef,
        refundId: data.refundId,
        refundAmount,
        fullRefund,
        invoiceVoided: Boolean(voidedInvoice),
      },
      'Refund completed via gateway callback',
    );

    // Notify only the owner of the refund flow. We swallow lookup failures so a
    // missing profile never blocks the refund itself — the money has already moved.
    if (booking) {
      try {
        const [userProfile, provider] = await Promise.all([
          this.UserProfile.findOne({ userId: booking.userId })
            .select('firstName lastName email')
            .lean(),
          this.Provider.findById(booking.providerId)
            .select('firstName lastName email userId')
            .lean(),
        ]);

        const refundAmountFormatted =
          `${refundAmount.toFixed(2)} ${payment.currency ?? booking.currency ?? ''}`.trim();
        const refundIssuedAt = payment.refundedAt ?? new Date();
        const refundArrivalBy = addBusinessDays(refundIssuedAt, 10);
        const sharedData = {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          paymentRef: payment.paymentRef,
          transactionId: payment.paymentRef,
          refundId: data.refundId,
          amount: refundAmount,
          amountFormatted: refundAmountFormatted,
          currency: payment.currency ?? booking.currency ?? '',
          serviceName: booking.serviceType,
          // Refund-confirmed email enrichment
          orderNumber: booking.bookingRef,
          paymentMethod: payment.paymentMethod ?? null,
          refundDate: refundIssuedAt.toISOString(),
          refundIssuedAtLabel: formatEmailDateTime(refundIssuedAt),
          refundArrivalByDate: refundArrivalBy.toISOString(),
          refundArrivalByLabel: formatEmailDate(refundArrivalBy),
          purchaseDate: payment.paidAt?.toISOString() ?? null,
          reason: payment.refundReason ?? null,
          paymentUrl: `${this.clientUrl}/user/dashboard/payments`,
        };
        const refundFlowOwner =
          payment.refundFlowOwner === RefundFlowOwner.PROVIDER
            ? RefundFlowOwner.PROVIDER
            : RefundFlowOwner.USER;

        if (refundFlowOwner === RefundFlowOwner.USER && userProfile) {
          this.notifications.publishNotification({
            type: NotificationEvent.BOOKING_REFUNDED,
            recipientId: booking.userId,
            recipient: {
              email: userProfile.email,
              name: `${userProfile.firstName} ${userProfile.lastName}`,
            },
            data: {
              ...sharedData,
              recipientName: `${userProfile.firstName} ${userProfile.lastName}`,
              recipientRole: 'user',
              isRefundRecipientUser: true,
            },
            idempotencyKey: `booking-refunded:${booking._id}:user:${data.refundId}`,
          });
        }

        if (refundFlowOwner === RefundFlowOwner.PROVIDER && provider?.userId) {
          this.notifications.publishNotification({
            type: NotificationEvent.BOOKING_REFUNDED,
            recipientId: provider.userId,
            recipient: {
              email: provider.email,
              name: `${provider.firstName} ${provider.lastName}`,
            },
            data: {
              ...sharedData,
              recipientName: `${provider.firstName} ${provider.lastName}`,
              recipientRole: 'provider',
              isRefundRecipientUser: false,
              paymentUrl: `${this.clientUrl}/provider/dashboard/refund-requests`,
            },
            idempotencyKey: `booking-refunded:${booking._id}:provider:${data.refundId}`,
          });
        }
      } catch (err) {
        this.logger.error(
          { err, refundId: data.refundId },
          'Failed to publish refund notification',
        );
      }
    }

    return payment;
  };

  // ─── Payment Method Updated (from Gateway) ───────────────

  handlePaymentMethodUpdate = async (data: PaymentMethodUpdateData) => {
    const eventMessages: Record<string, string> = {
      attached: `Card ${data.brand ?? ''} ****${data.last4 ?? ''} added to your account`,
      detached: `Card ****${data.last4 ?? ''} removed from your account`,
      updated: `Card ****${data.last4 ?? ''} details updated`,
      auto_updated: `Card ****${data.last4 ?? ''} automatically updated by your bank`,
    };

    if (
      data.event === 'auto_updated' ||
      data.event === 'attached' ||
      data.event === 'detached'
    ) {
      this.notifications.publishNotification({
        type: NotificationEvent.PAYMENT_CONFIRMED,
        recipientId: data.userId,
        data: {
          paymentRef: data.paymentMethodId,
          message: eventMessages[data.event],
          isCardUpdate: true,
        },
        idempotencyKey: `pm-${data.event}:${data.paymentMethodId}:${data.stripeEventId}`,
      });
    }

    this.logger.log(
      { userId: data.userId, event: data.event, pmId: data.paymentMethodId },
      'Payment method event processed',
    );
  };

  // ─── Invoice Notification (from Gateway) ─────────────────

  handleInvoiceNotify = async (data: InvoiceNotifyData) => {
    if (data.event === 'upcoming') {
      this.notifications.publishNotification({
        type: NotificationEvent.SUBSCRIPTION_EXPIRING,
        recipientId: data.userId,
        data: {
          planName: 'Your subscription',
          daysUntilExpiry: 3,
          expiryDate: data.dueDate,
          renewUrl: '/settings/subscription',
          amount: data.amountDue,
          currency: data.currency,
        },
        idempotencyKey: `invoice-upcoming:${data.stripeInvoiceId}`,
      });
      this.logger.log(
        { userId: data.userId, invoiceId: data.stripeInvoiceId },
        'Upcoming invoice notification sent',
      );
    } else if (data.event === 'payment_action_required') {
      this.notifications.publishNotification({
        type: NotificationEvent.SUBSCRIPTION_PAYMENT_FAILED,
        recipientId: data.userId,
        data: {
          planName: 'Your subscription',
          reason: 'Payment requires additional action (3D Secure)',
          retryUrl: '/settings/subscription',
          amount: data.amountDue,
          currency: data.currency,
        },
        idempotencyKey: `invoice-action:${data.stripeInvoiceId}`,
      });
      this.logger.log(
        { userId: data.userId, invoiceId: data.stripeInvoiceId },
        'Invoice action required notification sent',
      );
    } else {
      this.logger.log(
        {
          userId: data.userId,
          event: data.event,
          invoiceId: data.stripeInvoiceId,
        },
        'Invoice event processed',
      );
    }
  };

  // ─── Setup Intent Updated (from Gateway) ─────────────────

  handleSetupIntentUpdate = async (data: SetupIntentData) => {
    if (data.event === 'succeeded' && data.paymentMethodId) {
      this.logger.log(
        { userId: data.userId, pmId: data.paymentMethodId },
        'Card saved via SetupIntent',
      );
    } else if (data.event === 'failed') {
      this.logger.warn(
        { userId: data.userId, setupIntentId: data.setupIntentId },
        'Card setup failed',
      );
    }
  };

  // ─── Customer Updated (from Gateway) ─────────────────────

  handleCustomerUpdate = async (data: CustomerUpdateData) => {
    this.logger.log(
      {
        userId: data.userId,
        event: data.event,
        stripeCustomerId: data.stripeCustomerId,
      },
      'Customer event processed',
    );
  };

  // ─── Charge Dispute (from Gateway) ───────────────────────

  handleChargeDispute = async (data: ChargeDisputeData) => {
    const payment = await this.Payment.findOne({
      gatewayTransactionId: data.transactionId,
    });

    if (!payment) {
      this.logger.warn(
        { transactionId: data.transactionId },
        'No payment found for dispute',
      );
      return;
    }

    if (data.event === 'created') {
      this.notifications.publishNotification({
        type: NotificationEvent.PAYMENT_FAILED,
        recipientId: payment.userId,
        data: {
          paymentRef: payment.paymentRef,
          bookingId: String(payment.bookingId),
          reason: `Payment dispute opened: ${data.reason ?? 'Unknown reason'}`,
        },
        idempotencyKey: `dispute-created:${data.disputeId}`,
      });

      this.logger.warn(
        {
          paymentRef: payment.paymentRef,
          disputeId: data.disputeId,
          reason: data.reason,
        },
        'Charge dispute created',
      );
    } else {
      this.logger.log(
        {
          paymentRef: payment.paymentRef,
          disputeId: data.disputeId,
          status: data.status,
        },
        'Charge dispute closed',
      );
    }
  };
}
