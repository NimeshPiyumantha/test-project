/**
 * Ported from `sago-mente-backend/src/modules/invoice/invoice.service.ts`.
 * Logic verbatim. Seams:
 *   - ApiError → ApiException
 *   - `nextSequence` (lib/counter.model) → CounterService.nextSequence
 *   - `publishNotification` / NotificationEvent → NotificationPublisherService
 *   - `logger` → Nest Logger
 *   - Invoice/Provider/UserProfile models → injected (@InjectModel)
 *   - Payment/Booking models → injected loose SEAM models (see payment-ref.schema.ts)
 *     until those modules are ported; direct reads use `.lean()` so every DB
 *     field is available and `.populate()` resolves the refs.
 *   - `PaymentStatusEnum.PAID` (payment module not ported) → inline literal 'paid'.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { CounterService } from '../../../common/counter/counter.service';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { NotificationEvent } from '@sago/contracts';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  INVOICE_MODEL,
  InvoiceStatus,
  type IInvoice,
} from '../domain/invoice.schema';
import { PAYMENT_MODEL } from '../../payment/domain/payment.schema';
import { BOOKING_MODEL } from '../../booking/domain/booking.schema';

// Seam: value copied from the (unported) payment module's `PaymentStatusEnum.PAID`.
const PAYMENT_STATUS_PAID = 'paid';

@Injectable()
export class InvoiceService {
  private readonly logger = new Logger(InvoiceService.name);

  constructor(
    @InjectModel(INVOICE_MODEL) private readonly Invoice: Model<IInvoice>,
    @InjectModel(PAYMENT_MODEL) private readonly Payment: Model<any>,
    @InjectModel(BOOKING_MODEL) private readonly Booking: Model<any>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: Model<UserProfileDocument>,
    private readonly counter: CounterService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  // ── Helper: commission presentation on the invoice line items ─────────────
  //
  // `items` — the mutable invoice line-item array (already holds the service
  //           subtotal line and, if any, the negative discount line).
  // `payment` — the Payment doc; has `platformFeePercent`, `platformFeeAmount`,
  //             `providerPayoutAmount`, `currency`, etc.
  //
  // Decision (TC-SP-028): approach A — `items[]` stays a faithful CUSTOMER
  // receipt that sums to `payment.totalAmount`. The commission/payout is carried
  // only on the dedicated invoice summary fields (platformFeeAmount /
  // providerPayoutAmount), keeping the customer and provider ledgers separate.
  // Intentionally a no-op; signature kept so switching to approach B later is a
  // localized change.
  private appendCommissionLineItems(
    _items: {
      description: string;
      quantity: number;
      unitPrice: number;
      total: number;
    }[],
    _payment: {
      platformFeePercent: number;
      platformFeeAmount: number;
      providerPayoutAmount: number;
    },
  ): void {
    /* no line-item mutation — see note above */
  }

  // ── Helper: generate sequential invoice number (race-safe) ─
  private async generateInvoiceNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const seq = await this.counter.nextSequence(`invoice-${year}`);
    return `INV-${year}-${String(seq).padStart(4, '0')}`;
  }

  private normalizeInvoiceStatusFilter(
    status?: string | null,
  ): InvoiceStatus | undefined {
    if (!status) return undefined;
    return status === 'unpaid'
      ? InvoiceStatus.ISSUED
      : (status as InvoiceStatus);
  }

  // ── Generate invoice from payment ─────────────────────────
  async generateInvoice(paymentId: string) {
    // Check if invoice already exists
    const existing = await this.Invoice.findOne({ paymentId });
    if (existing) return existing;

    const payment: any = await this.Payment.findById(paymentId).lean();
    if (!payment) throw ApiException.notFound('Payment not found');

    const booking: any = await this.Booking.findById(payment.bookingId).lean();
    if (!booking) throw ApiException.notFound('Booking not found');

    const provider =
      (await this.Provider.findOne({
        userId: payment.providerId.toString(),
      })) || (await this.Provider.findById(payment.providerId));

    const invoiceNumber = await this.generateInvoiceNumber();

    // Build line items from booking
    const isHourly = booking.priceType === 'hourly_pay';
    const slotHours = booking.slotDurationMinutes
      ? booking.slotDurationMinutes / 60
      : null;
    const rateLabel = isHourly && slotHours ? ` (${slotHours.toFixed(1)}h)` : '';

    const items = [
      {
        description: `${booking.serviceType} — Booking ${booking.bookingRef}${rateLabel}`,
        quantity: booking.numberOfPax,
        unitPrice: payment.subtotal / (booking.numberOfPax || 1),
        total: payment.subtotal,
      },
    ];

    // Add discount as negative line item if applicable
    if (payment.discountAmount > 0) {
      items.push({
        description: `Early payment discount (${payment.discountPercent}%)`,
        quantity: 1,
        unitPrice: -payment.discountAmount,
        total: -payment.discountAmount,
      });
    }

    if ((payment.rewardBenefitAmount ?? 0) > 0) {
      items.push({
        description: payment.rewardBenefitName
          ? `Reward benefit: ${payment.rewardBenefitName}`
          : 'Reward benefit applied',
        quantity: 1,
        unitPrice: -(payment.rewardBenefitAmount ?? 0),
        total: -(payment.rewardBenefitAmount ?? 0),
      });
    }

    // Commission split is persisted on the invoice summary fields below; the
    // line items stay a faithful customer receipt (approach A). See
    // appendCommissionLineItems for the rationale and the approach-B alternative.
    this.appendCommissionLineItems(items, payment);

    const billingUser = await this.UserProfile.findOne({
      userId: payment.userId,
    })
      .select('firstName lastName email membershipNo')
      .lean();

    let billingInfo = payment.billingInfo;
    if (!billingInfo || !billingInfo.email) {
      billingInfo = {
        name: billingUser
          ? `${billingUser.firstName} ${billingUser.lastName}`.trim()
          : 'Customer',
        email: billingUser?.email || payment.userId,
      };
    }

    const providerInfo = {
      name: provider
        ? `${provider.firstName} ${provider.lastName}`.trim()
        : 'Provider',
      email: provider?.email || 'noreply@sagomente.com',
    };

    const isPaid = payment.status === PAYMENT_STATUS_PAID;

    const invoice = await this.Invoice.create({
      invoiceNumber,
      paymentId: payment._id,
      bookingId: booking._id,
      userId: payment.userId,
      providerId: payment.providerId,
      items,
      subtotal: payment.subtotal,
      discountPercent: payment.discountPercent,
      discountAmount: payment.discountAmount,
      taxAmount: 0,
      totalAmount: payment.totalAmount,
      platformFeePercent: payment.platformFeePercent,
      platformFeeAmount: payment.platformFeeAmount,
      providerPayoutAmount: payment.providerPayoutAmount,
      exchangeRateToLkr: payment.exchangeRateToLkr,
      totalAmountLkr: payment.totalAmountLkr,
      platformFeeAmountLkr: payment.platformFeeAmountLkr,
      providerPayoutAmountLkr: payment.providerPayoutAmountLkr,
      currency: payment.currency,
      billingInfo,
      providerInfo,
      status: isPaid ? InvoiceStatus.PAID : InvoiceStatus.ISSUED,
      issuedAt: new Date(),
      paidAt: isPaid ? payment.paidAt : null,
    });

    this.notifications.publishNotification({
      type: NotificationEvent.INVOICE_GENERATED,
      recipientId: payment.userId,
      recipient: billingInfo.email
        ? { email: billingInfo.email, name: billingInfo.name }
        : undefined,
      data: {
        invoiceRef: invoice.invoiceNumber,
        invoiceId: String(invoice._id),
        paymentRef: payment.paymentRef,
        amount: invoice.totalAmount,
        currency: invoice.currency,
        recipientName: billingInfo.name,
        recipientMembershipNo: billingUser?.membershipNo ?? null,
        invoiceUrl: `/user/dashboard/invoices?invoice=${encodeURIComponent(String(invoice._id))}`,
      },
      idempotencyKey: `invoice-generated:${invoice._id}`,
    });

    this.logger.log(
      { invoiceNumber, paymentRef: payment.paymentRef },
      'Invoice generated',
    );
    return invoice;
  }

  // ── List user invoices ────────────────────────────────────
  async listUserInvoices(userId: string, filters: any) {
    const { status, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = { userId };
    const statusFilter = this.normalizeInvoiceStatusFilter(status);
    if (statusFilter) query.status = statusFilter;
    if (fromDate || toDate) {
      query.issuedAt = {};
      if (fromDate) (query.issuedAt as any).$gte = new Date(fromDate);
      if (toDate) (query.issuedAt as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Invoice.find(query)
        .populate('bookingId', 'bookingRef serviceType')
        .populate(
          'paymentId',
          'paymentRef paymentOption status refundedAt refundRequestStatus refundReason',
        )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Invoice.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── List provider invoices ────────────────────────────────
  async listProviderInvoices(authUserId: string, filters: any) {
    const provider = await this.Provider.findOne({ userId: authUserId })
      .select('_id')
      .lean();
    if (!provider) throw ApiException.notFound('Provider profile not found');

    const { status, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = { providerId: provider._id };
    const statusFilter = this.normalizeInvoiceStatusFilter(status);
    if (statusFilter) query.status = statusFilter;
    if (fromDate || toDate) {
      query.issuedAt = {};
      if (fromDate) (query.issuedAt as any).$gte = new Date(fromDate);
      if (toDate) (query.issuedAt as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Invoice.find(query)
        .populate('bookingId', 'bookingRef serviceType')
        .populate(
          'paymentId',
          'paymentRef paymentOption status refundedAt refundRequestStatus refundReason',
        )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Invoice.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Get invoice by ID ─────────────────────────────────────
  async getInvoiceById(id: string, requesterId: string, role: string) {
    const invoice = await this.Invoice.findById(id)
      .populate('bookingId', 'bookingRef serviceType requestedDate numberOfPax')
      .populate('paymentId', 'paymentRef paymentOption status')
      .lean();

    if (!invoice) throw ApiException.notFound('Invoice not found');

    const isOwner = invoice.userId === requesterId;
    const isAdmin = role === 'admin';

    // Check if the requester is the provider for this invoice
    let isProvider = false;
    if (!isOwner && !isAdmin && invoice.providerId) {
      const provider = await this.Provider.findById(invoice.providerId)
        .select('userId')
        .lean();
      isProvider = provider?.userId === requesterId;
    }

    if (!isOwner && !isProvider && !isAdmin) {
      throw ApiException.forbidden('You do not have access to this invoice');
    }

    return invoice;
  }

  // ── Admin: List all invoices ─────────────────────────────────
  async adminListInvoices(filters: any) {
    const { status, fromDate, toDate, page = 1, limit = 10 } = filters;
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};
    const statusFilter = this.normalizeInvoiceStatusFilter(status);
    if (statusFilter) query.status = statusFilter;
    if (fromDate || toDate) {
      query.issuedAt = {};
      if (fromDate) (query.issuedAt as any).$gte = new Date(fromDate);
      if (toDate) (query.issuedAt as any).$lte = new Date(toDate);
    }

    const [docs, total] = await Promise.all([
      this.Invoice.find(query)
        .populate('bookingId', 'bookingRef serviceType')
        .populate('paymentId', 'paymentRef paymentOption status')
        .populate('providerId', 'firstName lastName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Invoice.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Download invoice PDF (placeholder — returns data for PDF generation) ──
  async getInvoiceForDownload(id: string, requesterId: string, role: string) {
    const invoice = await this.getInvoiceById(id, requesterId, role);
    // TODO: Generate actual PDF with pdfkit. For now return the invoice data.
    return invoice;
  }
}
