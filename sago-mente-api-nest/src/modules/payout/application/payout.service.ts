/**
 * Ported from `sago-mente-backend/src/modules/payout/payout.service.ts`.
 * Logic copied VERBATIM. Seams:
 *   - `ApiError` → `ApiException`.
 *   - `PayoutRequest` default-export model → injected `@InjectModel(PAYOUT_REQUEST_MODEL)`.
 *   - `Provider` model → injected (ported provider schema); `getProviderPaymentInfo`
 *     (provider.service, unported) → inline `Provider.findById(...).getDecryptedPaymentInfo()`
 *     — the ported provider schema keeps that instance method.
 *   - `Payment` model + every `mongoose.model("Payment")` lookup → injected SEAM
 *     model on the raw `payments` collection (payment module unported — see
 *     payment-ref.schema.ts). Fixes the ~5 string-model lookups that would throw
 *     in Nest.
 *   - `PaymentStatusEnum.PAID` / `PayoutStatus.PENDING` / `PayoutStatus.PAID` and
 *     `PayoutEligibilityPolicy.getActiveDisputeStatuses()` → seam literals
 *     (payment-ref.schema.ts).
 *   - `PaymentInfoVerificationStatus` → imported from the ported provider schema.
 *   - `nextSequence` (lib/counter.model) → `CounterService.nextSequence`.
 *   - `logger` → Nest Logger.
 *   - `appConfig.clientUrl` → first CLIENT_URL origin (ConfigService);
 *     `appConfig.payment.minimumPayoutAmount` → parseInt(MIN_PAYOUT_AMOUNT ?? 5000).
 *   - `publishNotification` / `publishNotificationToAdmins` / `NotificationEvent`
 *     → `NotificationPublisherService` (+ `@sago/contracts`).
 *   - `adminService.logAdminAction` (admin module unported) → AUDIT SEAM: a raw
 *     insert into the frozen `auditlogs` collection via the injected Connection.
 *   - Mongo transactions: sessions come from the injected connection (the one the
 *     forFeature models use). The standalone-Mongo fallback path is kept verbatim,
 *     so on a non-replica-set deployment the code lands on the same non-txn branch.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { CounterService } from '../../../common/counter/counter.service';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { NotificationEvent } from '@sago/contracts';
import {
  PROVIDER_MODEL,
  PaymentInfoVerificationStatus,
  type IPaymentInfo,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  PAYOUT_REQUEST_MODEL,
  PayoutRequestStatus,
  type IPayoutRequest,
} from '../domain/payout.schema';
import {
  PAYMENT_MODEL,
  PAYMENT_STATUS_PAID,
  PAYOUT_STATUS_PENDING,
  PAYOUT_STATUS_PAID,
  getActiveDisputeStatuses,
} from '../domain/payment-ref.schema';

function isRetryableTransactionError(error: any): boolean {
  return (
    error?.code === 112 ||
    error?.code === 24 ||
    error?.codeName === 'WriteConflict' ||
    error?.codeName === 'LockTimeout' ||
    error?.errorLabelSet?.has?.('TransientTransactionError') === true ||
    error?.errorLabels?.includes?.('TransientTransactionError') === true
  );
}

function providerDisplayName(provider: {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  email?: string | null;
}): string {
  return (
    provider.fullName?.trim() ||
    `${provider.firstName ?? ''} ${provider.lastName ?? ''}`.trim() ||
    provider.email ||
    'Provider'
  );
}

@Injectable()
export class PayoutService {
  private readonly logger = new Logger(PayoutService.name);

  constructor(
    @InjectModel(PAYOUT_REQUEST_MODEL)
    private readonly PayoutRequest: Model<IPayoutRequest>,
    @InjectModel(PAYMENT_MODEL) private readonly Payment: Model<any>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly counter: CounterService,
    private readonly notifications: NotificationPublisherService,
    private readonly config: ConfigService,
  ) {}

  // ── Seam helpers ─────────────────────────────────────────
  /** `appConfig.clientUrl` — the first trusted CLIENT_URL origin. */
  private clientUrl(): string {
    return (this.config.get('CLIENT_URL', { infer: true }) as unknown as string[])[0];
  }

  /** `appConfig.payment.minimumPayoutAmount` — parseInt(MIN_PAYOUT_AMOUNT ?? "5000"). */
  private minimumPayoutAmount(): number {
    return parseInt(this.config.get<string>('MIN_PAYOUT_AMOUNT') ?? '5000', 10);
  }

  /** AUDIT SEAM — replaces `adminService.logAdminAction` (admin module unported). */
  private async logAdminAction(data: {
    adminId: string;
    adminEmail: string;
    action: string;
    module: string;
    targetId?: string;
    targetType?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const now = new Date();
    await this.connection.collection('auditlogs').insertOne({
      adminId: data.adminId,
      adminEmail: data.adminEmail,
      action: data.action,
      module: data.module,
      targetId: data.targetId ?? null,
      targetType: data.targetType ?? null,
      details: data.details ?? null,
      ipAddress: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  private async generateRequestRef(): Promise<string> {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const seq = await this.counter.nextSequence(`payout-request-${dateStr}`);
    return `PR-${dateStr}-${String(seq).padStart(6, '0')}`;
  }

  private buildPayoutNotificationData(payoutRequest: any, provider: any) {
    const payoutUrl = `${this.clientUrl()}/provider/dashboard/profile?section=financial-profile`;
    return {
      requestId: payoutRequest._id?.toString(),
      requestRef: payoutRequest.requestRef,
      payoutRef: payoutRequest.requestRef,
      providerName: providerDisplayName(provider),
      providerEmail: provider.email ?? null,
      amount: payoutRequest.totalAmount,
      currency: payoutRequest.currency ?? 'LKR',
      paymentCount: payoutRequest.paymentIds?.length ?? 0,
      requestedAt: payoutRequest.requestedAt?.toISOString?.() ?? payoutRequest.requestedAt,
      payoutUrl,
      earningsUrl: payoutUrl,
    };
  }

  private async notifyAdminsPayoutRequested(
    payoutRequest: any,
    provider: any,
  ): Promise<void> {
    const data = {
      ...this.buildPayoutNotificationData(payoutRequest, provider),
      reviewUrl: `${this.clientUrl()}/admin/payout-requests/${payoutRequest._id?.toString()}`,
    };

    await this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.PAYOUT_REQUESTED,
      recipientId: adminId,
      data,
      idempotencyKey: `payout-requested:${payoutRequest._id}:${adminId}`,
      groupKey: `payout-request:${payoutRequest._id}`,
    }));
  }

  private async notifyProviderPayoutStatus(
    type:
      | NotificationEvent.PAYOUT_REQUEST_APPROVED
      | NotificationEvent.PAYOUT_REQUEST_COMPLETED,
    payoutRequest: any,
  ): Promise<void> {
    const provider = await this.Provider.findById(payoutRequest.providerId)
      .select('userId firstName lastName fullName email')
      .lean();

    if (!provider?.userId) return;

    const providerName = providerDisplayName(provider);
    this.notifications.publishNotification({
      type,
      recipientId: provider.userId,
      recipient: provider.email ? { email: provider.email, name: providerName } : undefined,
      data: {
        ...this.buildPayoutNotificationData(payoutRequest, provider),
        recipientName: providerName,
        reviewedAt: payoutRequest.reviewedAt?.toISOString?.() ?? payoutRequest.reviewedAt,
        completedAt: payoutRequest.completedAt?.toISOString?.() ?? payoutRequest.completedAt,
        bankTransferReference: payoutRequest.bankTransferReference ?? null,
      },
      idempotencyKey: `${type.toLowerCase()}:${payoutRequest._id}`,
      groupKey: `payout-request:${payoutRequest._id}`,
    });
  }

  createPayoutRequest = async (providerId: string) => {
    const provider = await this.Provider.findById(providerId).lean();
    if (!provider) throw ApiException.notFound('Provider not found');

    if (provider.paymentInfo?.verificationStatus !== PaymentInfoVerificationStatus.VERIFIED) {
      throw ApiException.badRequest('Bank account must be verified to request a payout');
    }

    const activeRequest = await this.PayoutRequest.findOne({
      providerId: new mongoose.Types.ObjectId(providerId),
      status: {
        $in: [
          PayoutRequestStatus.REQUESTED,
          PayoutRequestStatus.APPROVED,
          PayoutRequestStatus.PROCESSING,
          PayoutRequestStatus.ON_HOLD,
        ],
      },
    }).lean();

    if (activeRequest) {
      throw ApiException.badRequest('You already have an active payout request');
    }

    const query = {
      providerId: new mongoose.Types.ObjectId(providerId),
      status: PAYMENT_STATUS_PAID,
      providerPayoutStatus: PAYOUT_STATUS_PENDING,
      settlementAvailableAt: { $lte: new Date() },
      refundRequestStatus: {
        $nin: getActiveDisputeStatuses(),
      },
      $or: [{ payoutRequestId: null }, { payoutRequestId: { $exists: false } }],
    };

    const eligiblePayments = await this.Payment.find(query)
      .select('_id providerPayoutAmountLkr providerPayoutAmount')
      .lean();

    if (!eligiblePayments.length) {
      throw ApiException.badRequest('No eligible earnings available for payout');
    }

    const paymentIds = eligiblePayments.map((p: any) => p._id);
    const totalAmount = eligiblePayments.reduce(
      (sum: number, p: any) => sum + (p.providerPayoutAmountLkr ?? p.providerPayoutAmount ?? 0),
      0,
    );

    // Enforce minimum payout limit
    const minimumPayoutAmount =
      this.config.get('NODE_ENV', { infer: true }) === 'test'
        ? 500
        : this.minimumPayoutAmount();
    if (totalAmount < minimumPayoutAmount) {
      throw ApiException.badRequest(
        `Minimum payout request amount is ${minimumPayoutAmount} LKR. Your request totals ${totalAmount} LKR.`,
      );
    }

    const requestRef = await this.generateRequestRef();

    const session = await this.connection.startSession();
    let result;

    try {
      session.startTransaction();

      const [payoutRequest] = await this.PayoutRequest.create(
        [
          {
            requestRef,
            providerId: provider._id,
            paymentIds,
            totalAmount,
            currency: 'LKR',
            status: PayoutRequestStatus.REQUESTED,
            requestedAt: new Date(),
          },
        ],
        { session },
      );

      await this.Payment.updateMany(
        { _id: { $in: paymentIds } },
        { $set: { payoutRequestId: payoutRequest._id } },
        { session },
      );

      if (session.inTransaction()) {
        await session.commitTransaction();
      }
      result = payoutRequest;
    } catch (error: any) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }

      // Fallback for local development if MongoDB is not running as a replica set,
      // and for retryable test/dev transaction conflicts.
      if (
        (error.message &&
          error.message.includes('Transaction numbers are only allowed on a replica set member')) ||
        isRetryableTransactionError(error)
      ) {
        const payoutRequest = await this.PayoutRequest.create({
          requestRef,
          providerId: provider._id,
          paymentIds,
          totalAmount,
          currency: 'LKR',
          status: PayoutRequestStatus.REQUESTED,
          requestedAt: new Date(),
        });

        await this.Payment.updateMany(
          { _id: { $in: paymentIds } },
          { $set: { payoutRequestId: payoutRequest._id } },
        );

        result = payoutRequest;
      } else {
        throw error;
      }
    } finally {
      session.endSession();
    }

    await this.notifyAdminsPayoutRequested(result, provider);

    return result;
  };

  // ── Admin: List Payout Requests ───────────────────────────
  listAdminPayoutRequests = async (filters: any) => {
    const { status, providerId, requestRef, dateFrom, dateTo, page = 1, limit = 10 } = filters;

    const query: Record<string, any> = {};

    if (status) query.status = status;
    if (providerId) query.providerId = new mongoose.Types.ObjectId(providerId);
    if (requestRef) query.requestRef = { $regex: requestRef, $options: 'i' };
    if (dateFrom || dateTo) {
      query.requestedAt = {};
      if (dateFrom) query.requestedAt.$gte = new Date(dateFrom);
      if (dateTo) query.requestedAt.$lte = new Date(dateTo);
    }

    const summaryQuery = { ...query };
    delete summaryQuery.status;

    const [summaryData, docs, total] = await Promise.all([
      this.PayoutRequest.aggregate([
        { $match: summaryQuery },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      this.PayoutRequest.find(query)
        .populate('providerId', 'firstName lastName email profilePhoto')
        .sort({ requestedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.PayoutRequest.countDocuments(query),
    ]);

    const summary = {
      requested: 0,
      approved: 0,
      processing: 0,
      completed: 0,
      rejected: 0,
    };

    summaryData.forEach((item: any) => {
      if (item._id && summary[item._id as keyof typeof summary] !== undefined) {
        summary[item._id as keyof typeof summary] = item.count;
      }
    });

    const mappedDocs = docs.map((doc: any) => ({
      requestId: doc._id,
      requestRef: doc.requestRef,
      providerId: doc.providerId?._id ?? doc.providerId,
      providerName: doc.providerId ? `${doc.providerId.firstName} ${doc.providerId.lastName}`.trim() : null,
      providerEmail: doc.providerId?.email ?? null,
      profilePhoto: doc.providerId?.profilePhoto ?? null,
      requestedPaymentCount: doc.paymentIds?.length ?? 0,
      totalAmount: doc.totalAmount,
      currency: doc.currency,
      status: doc.status,
      requestedAt: doc.requestedAt,
      reviewedAt: doc.reviewedAt ?? null,
      completedAt: doc.completedAt ?? null,
    }));

    return { summary, docs: mappedDocs, total, page, limit };
  };

  // ── Admin: Get Payout Request Details ─────────────────────
  getAdminPayoutRequestDetails = async (id: string) => {
    const payoutRequest = await this.PayoutRequest.findById(id)
      .populate('providerId', 'firstName lastName email contact profilePhoto')
      .populate({
        path: 'paymentIds',
        select:
          'paymentRef bookingId providerPayoutAmount providerPayoutAmountLkr currency paidAt settlementAvailableAt providerPayoutStatus refundRequestStatus',
      })
      .lean();

    if (!payoutRequest) {
      throw ApiException.notFound('Payout request not found');
    }

    // Use the existing provider service to securely get the decrypted bank details
    let bankInfo: IPaymentInfo | null = null;
    try {
      const providerIdStr =
        (payoutRequest.providerId as any)?._id?.toString() ??
        (payoutRequest.providerId as any)?.toString();
      if (providerIdStr) {
        bankInfo = await this.getProviderPaymentInfo(providerIdStr);
      }
    } catch {
      // If provider payment info is missing for some reason, don't break the whole page
      bankInfo = null;
    }

    const providerObj = payoutRequest.providerId as any;
    const provider = providerObj
      ? {
          providerId: providerObj._id,
          firstName: providerObj.firstName,
          lastName: providerObj.lastName,
          email: providerObj.email,
          phone: providerObj.contact?.number ?? null,
          profilePhoto: providerObj.profilePhoto ?? null,
        }
      : null;

    const payments = (payoutRequest.paymentIds as any[]).map((payment: any) => ({
      paymentId: payment._id,
      paymentRef: payment.paymentRef,
      bookingId: payment.bookingId,
      providerPayoutAmount: payment.providerPayoutAmount,
      providerPayoutAmountLkr: payment.providerPayoutAmountLkr,
      currency: payment.currency,
      paidAt: payment.paidAt,
      settlementAvailableAt: payment.settlementAvailableAt,
      providerPayoutStatus: payment.providerPayoutStatus,
      refundRequestStatus: payment.refundRequestStatus,
    }));

    return {
      requestId: payoutRequest._id,
      requestRef: payoutRequest.requestRef,
      status: payoutRequest.status,
      requestedAt: payoutRequest.requestedAt,
      reviewedAt: payoutRequest.reviewedAt ?? null,
      completedAt: payoutRequest.completedAt ?? null,
      requestedPaymentCount: payoutRequest.paymentIds?.length ?? 0,
      totalAmount: payoutRequest.totalAmount,
      currency: payoutRequest.currency,
      bankTransferReference: payoutRequest.bankTransferReference ?? null,
      adminTransferNotes: payoutRequest.adminNotes ?? null,
      rejectionReason: payoutRequest.rejectionReason ?? null,
      provider,
      bankInfo,
      payments,
    };
  };

  /** Seam for provider.service `getProviderPaymentInfo` — decrypted bank details. */
  private async getProviderPaymentInfo(providerId: string) {
    const provider = await this.Provider.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider application not found');
    }
    return provider.getDecryptedPaymentInfo();
  }

  // ── Admin: Approve Payout Request ─────────────────────────
  approveAdminPayoutRequest = async (
    id: string,
    adminId: string,
    adminEmail: string,
    adminNotes?: string,
  ) => {
    const payoutRequest = await this.PayoutRequest.findById(id);

    if (!payoutRequest) {
      throw ApiException.notFound('Payout request not found');
    }

    if (payoutRequest.status === PayoutRequestStatus.ON_HOLD) {
      throw ApiException.badRequest(
        'This payout request is on hold due to an active refund dispute. Resolve the refund first.',
      );
    }

    if (payoutRequest.status !== PayoutRequestStatus.REQUESTED) {
      throw ApiException.badRequest(
        `Cannot approve: payout request is currently in '${payoutRequest.status}' status. Only 'requested' can be approved.`,
      );
    }

    payoutRequest.status = PayoutRequestStatus.APPROVED;
    payoutRequest.reviewedBy = adminId;
    payoutRequest.reviewedAt = new Date();
    payoutRequest.completedAt = null as any;
    payoutRequest.transferredBy = null as any;
    payoutRequest.bankTransferReference = null as any;
    payoutRequest.transferReceipt = null as any;
    payoutRequest.rejectionReason = null as any;

    if (adminNotes !== undefined) {
      payoutRequest.adminNotes = adminNotes;
    }

    await payoutRequest.save();

    await this.logAdminAction({
      adminId,
      adminEmail,
      action: 'payout_request.approved',
      module: 'payout',
      targetId: payoutRequest._id.toString(),
      targetType: 'PayoutRequest',
      details: { requestRef: payoutRequest.requestRef, adminNotes },
    });

    await this.notifyProviderPayoutStatus(
      NotificationEvent.PAYOUT_REQUEST_APPROVED,
      payoutRequest,
    );

    return payoutRequest;
  };

  // ── Admin: Complete Payout Request ────────────────────────
  completeAdminPayoutRequest = async (
    id: string,
    adminId: string,
    adminEmail: string,
    payload: {
      bankTransferReference: string;
      adminTransferNotes?: string;
      transferReceipt: any;
    },
  ) => {
    const session = await this.connection.startSession();
    let result;

    try {
      session.startTransaction();

      const payoutRequest = await this.PayoutRequest.findById(id).session(session);
      if (!payoutRequest) {
        throw ApiException.notFound('Payout request not found');
      }

      if (payoutRequest.status !== PayoutRequestStatus.APPROVED) {
        throw ApiException.badRequest(
          `Cannot complete: payout request is currently in '${payoutRequest.status}' status. Only 'approved' can be completed.`,
        );
      }

      const completedAt = new Date();

      payoutRequest.status = PayoutRequestStatus.COMPLETED;
      payoutRequest.completedAt = completedAt;
      payoutRequest.transferredBy = adminId;
      payoutRequest.bankTransferReference = payload.bankTransferReference;
      payoutRequest.transferReceipt = payload.transferReceipt;
      payoutRequest.rejectionReason = null as any;

      if (payload.adminTransferNotes !== undefined) {
        payoutRequest.adminNotes = payload.adminTransferNotes;
      }

      await payoutRequest.save({ session });

      await this.Payment.updateMany(
        { _id: { $in: payoutRequest.paymentIds } },
        {
          $set: {
            providerPayoutStatus: PAYOUT_STATUS_PAID, // PayoutStatus.PAID
            providerPaidAt: completedAt,
          },
        },
        { session },
      );

      if (session.inTransaction()) {
        await session.commitTransaction();
      }
      result = payoutRequest;

      await this.logAdminAction({
        adminId,
        adminEmail,
        action: 'payout_request.completed',
        module: 'payout',
        targetId: payoutRequest._id.toString(),
        targetType: 'PayoutRequest',
        details: {
          requestRef: payoutRequest.requestRef,
          providerId: payoutRequest.providerId.toString(),
          paymentCount: payoutRequest.paymentIds.length,
          totalAmount: payoutRequest.totalAmount,
          bankTransferReference: payload.bankTransferReference,
        },
      });
    } catch (error: any) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }

      // Fallback for standalone Mongo instances in dev/test and retryable transaction conflicts.
      if (
        (error.message &&
          error.message.includes('Transaction numbers are only allowed on a replica set member')) ||
        isRetryableTransactionError(error)
      ) {
        const payoutRequest = await this.PayoutRequest.findById(id);
        if (!payoutRequest) throw ApiException.notFound('Payout request not found');

        if (payoutRequest.status !== PayoutRequestStatus.APPROVED) {
          throw ApiException.badRequest(
            `Cannot complete: payout request is currently in '${payoutRequest.status}' status. Only 'approved' can be completed.`,
          );
        }

        const completedAt = new Date();
        payoutRequest.status = PayoutRequestStatus.COMPLETED;
        payoutRequest.completedAt = completedAt;
        payoutRequest.transferredBy = adminId;
        payoutRequest.bankTransferReference = payload.bankTransferReference;
        payoutRequest.transferReceipt = payload.transferReceipt;
        payoutRequest.rejectionReason = null as any;
        if (payload.adminTransferNotes !== undefined) payoutRequest.adminNotes = payload.adminTransferNotes;

        await payoutRequest.save();

        await this.Payment.updateMany(
          { _id: { $in: payoutRequest.paymentIds } },
          { $set: { providerPayoutStatus: PAYOUT_STATUS_PAID, providerPaidAt: completedAt } },
        );

        result = payoutRequest;

        await this.logAdminAction({
          adminId,
          adminEmail,
          action: 'payout_request.completed',
          module: 'payout',
          targetId: payoutRequest._id.toString(),
          targetType: 'PayoutRequest',
          details: {
            requestRef: payoutRequest.requestRef,
            providerId: payoutRequest.providerId.toString(),
            paymentCount: payoutRequest.paymentIds.length,
            totalAmount: payoutRequest.totalAmount,
            bankTransferReference: payload.bankTransferReference,
          },
        });
      } else {
        throw error;
      }
    } finally {
      session.endSession();
    }

    await this.notifyProviderPayoutStatus(
      NotificationEvent.PAYOUT_REQUEST_COMPLETED,
      result,
    );

    return result;
  };

  // ── Admin: Reject Payout Request ──────────────────────────
  rejectAdminPayoutRequest = async (
    id: string,
    adminId: string,
    adminEmail: string,
    payload: {
      rejectionReason: string;
      adminNotes?: string;
    },
  ) => {
    const session = await this.connection.startSession();
    let result;

    try {
      session.startTransaction();

      const payoutRequest = await this.PayoutRequest.findById(id).session(session);
      if (!payoutRequest) {
        throw ApiException.notFound('Payout request not found');
      }

      if (payoutRequest.status !== PayoutRequestStatus.REQUESTED) {
        throw ApiException.badRequest(
          `Cannot reject: payout request is currently in '${payoutRequest.status}' status. Only 'requested' can be rejected.`,
        );
      }

      const reviewedAt = new Date();

      payoutRequest.status = PayoutRequestStatus.REJECTED;
      payoutRequest.rejectionReason = payload.rejectionReason;
      payoutRequest.reviewedBy = adminId;
      payoutRequest.reviewedAt = reviewedAt;
      payoutRequest.completedAt = null as any;
      payoutRequest.transferredBy = null as any;
      payoutRequest.bankTransferReference = null as any;
      payoutRequest.transferReceipt = null as any;

      if (payload.adminNotes !== undefined) {
        payoutRequest.adminNotes = payload.adminNotes;
      }

      await payoutRequest.save({ session });

      await this.Payment.updateMany(
        { _id: { $in: payoutRequest.paymentIds } },
        { $set: { payoutRequestId: null } },
        { session },
      );

      if (session.inTransaction()) {
        await session.commitTransaction();
      }
      result = payoutRequest;

      await this.logAdminAction({
        adminId,
        adminEmail,
        action: 'payout_request.rejected',
        module: 'payout',
        targetId: payoutRequest._id.toString(),
        targetType: 'PayoutRequest',
        details: {
          requestRef: payoutRequest.requestRef,
          providerId: payoutRequest.providerId.toString(),
          paymentCount: payoutRequest.paymentIds.length,
          rejectionReason: payload.rejectionReason,
        },
      });
    } catch (error: any) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }

      // Fallback for standalone Mongo instances in dev/test and retryable transaction conflicts.
      if (
        (error.message &&
          error.message.includes('Transaction numbers are only allowed on a replica set member')) ||
        isRetryableTransactionError(error)
      ) {
        const payoutRequest = await this.PayoutRequest.findById(id);
        if (!payoutRequest) throw ApiException.notFound('Payout request not found');

        if (payoutRequest.status !== PayoutRequestStatus.REQUESTED) {
          throw ApiException.badRequest(
            `Cannot reject: payout request is currently in '${payoutRequest.status}' status. Only 'requested' can be rejected.`,
          );
        }

        const reviewedAt = new Date();
        payoutRequest.status = PayoutRequestStatus.REJECTED;
        payoutRequest.rejectionReason = payload.rejectionReason;
        payoutRequest.reviewedBy = adminId;
        payoutRequest.reviewedAt = reviewedAt;
        payoutRequest.completedAt = null as any;
        payoutRequest.transferredBy = null as any;
        payoutRequest.bankTransferReference = null as any;
        payoutRequest.transferReceipt = null as any;

        if (payload.adminNotes !== undefined) payoutRequest.adminNotes = payload.adminNotes;

        await payoutRequest.save();

        await this.Payment.updateMany(
          { _id: { $in: payoutRequest.paymentIds } },
          { $set: { payoutRequestId: null } },
        );

        result = payoutRequest;

        await this.logAdminAction({
          adminId,
          adminEmail,
          action: 'payout_request.rejected',
          module: 'payout',
          targetId: payoutRequest._id.toString(),
          targetType: 'PayoutRequest',
          details: {
            requestRef: payoutRequest.requestRef,
            providerId: payoutRequest.providerId.toString(),
            paymentCount: payoutRequest.paymentIds.length,
            rejectionReason: payload.rejectionReason,
          },
        });
      } else {
        throw error;
      }
    } finally {
      session.endSession();
    }

    return result;
  };

  // ── Provider: List Payout Requests ────────────────────────
  listProviderPayoutRequests = async (providerId: string, filters: any) => {
    const { status, page = 1, limit = 10 } = filters;

    const query: Record<string, any> = { providerId: new mongoose.Types.ObjectId(providerId) };

    if (status) query.status = status;

    const summaryQuery = { providerId: new mongoose.Types.ObjectId(providerId) };

    const [summaryData, docs, total] = await Promise.all([
      this.PayoutRequest.aggregate([
        { $match: summaryQuery },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            amount: { $sum: '$totalAmount' },
          },
        },
      ]),
      this.PayoutRequest.find(query)
        .sort({ requestedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.PayoutRequest.countDocuments(query),
    ]);

    let totalRequested = 0;
    let totalPaid = 0;
    let pendingRequests = 0;
    let approvedRequests = 0;
    let completedRequests = 0;
    let rejectedRequests = 0;

    summaryData.forEach((stat: any) => {
      switch (stat._id) {
        case PayoutRequestStatus.REQUESTED:
          pendingRequests = stat.count;
          totalRequested += stat.amount;
          break;
        case PayoutRequestStatus.APPROVED:
        case PayoutRequestStatus.PROCESSING:
          approvedRequests += stat.count;
          totalRequested += stat.amount;
          break;
        case PayoutRequestStatus.COMPLETED:
          completedRequests = stat.count;
          totalPaid = stat.amount;
          break;
        case PayoutRequestStatus.REJECTED:
          rejectedRequests = stat.count;
          break;
      }
    });

    const data = docs.map((doc: any) => ({
      requestId: doc._id,
      requestRef: doc.requestRef,
      status: doc.status,
      requestedAt: doc.requestedAt,
      reviewedAt: doc.reviewedAt ?? null,
      completedAt: doc.completedAt ?? null,
      totalAmount: doc.totalAmount,
      currency: doc.currency,
      requestedPaymentCount: doc.paymentIds?.length ?? 0,
      rejectionReason: doc.rejectionReason ?? null,
      transferReceipt: doc.transferReceipt ?? null,
    }));

    return {
      summary: {
        totalRequested,
        totalPaid,
        pendingRequests,
        approvedRequests,
        completedRequests,
        rejectedRequests,
        currency: 'LKR',
      },
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  };

  // ── Provider: Get Payout Request Details ──────────────────
  getProviderPayoutRequestDetails = async (id: string, providerId: string) => {
    const payoutRequest = await this.PayoutRequest.findOne({
      _id: id,
      providerId: new mongoose.Types.ObjectId(providerId),
    }).lean();

    if (!payoutRequest) {
      throw ApiException.notFound('Payout request not found');
    }

    const rawPayments = await this.Payment.find({ _id: { $in: payoutRequest.paymentIds } })
      .select('paymentRef bookingId providerPayoutAmount providerPayoutAmountLkr currency providerPaidAt')
      .lean();

    const payments = rawPayments.map((p: any) => ({
      paymentId: p._id,
      paymentRef: p.paymentRef,
      bookingId: p.bookingId,
      providerPayoutAmount: p.providerPayoutAmount,
      providerPayoutAmountLkr: p.providerPayoutAmountLkr,
      currency: p.currency,
      paidAt: p.providerPaidAt ?? null,
    }));

    // Define timeline correctly
    const timeline = {
      requested: payoutRequest.requestedAt,
      approved:
        payoutRequest.status === PayoutRequestStatus.APPROVED ||
        payoutRequest.status === PayoutRequestStatus.COMPLETED
          ? payoutRequest.reviewedAt
          : null,
      completed:
        payoutRequest.status === PayoutRequestStatus.COMPLETED
          ? payoutRequest.completedAt
          : null,
    };

    return {
      requestId: payoutRequest._id,
      requestRef: payoutRequest.requestRef,
      status: payoutRequest.status,
      requestedAt: payoutRequest.requestedAt,
      reviewedAt: payoutRequest.reviewedAt ?? null,
      completedAt: payoutRequest.completedAt ?? null,
      requestedPaymentCount: payoutRequest.paymentIds?.length ?? 0,
      totalAmount: payoutRequest.totalAmount,
      currency: payoutRequest.currency,
      bankTransferReference: payoutRequest.bankTransferReference ?? null,
      rejectionReason: payoutRequest.rejectionReason ?? null,
      transferReceipt: payoutRequest.transferReceipt ?? null,
      payments,
      timeline,
    };
  };

  suspendPayoutRequestForRefund = async (
    payoutRequestId: string,
    reason: string,
  ): Promise<void> => {
    const req = await this.PayoutRequest.findById(payoutRequestId);
    if (!req || req.status !== PayoutRequestStatus.REQUESTED) return;
    req.set({
      status: PayoutRequestStatus.ON_HOLD,
      heldAt: new Date(),
      holdReason: reason,
    });
    await req.save();
    this.logger.log(
      { payoutRequestId, reason },
      'PayoutRequest placed ON_HOLD due to refund dispute',
    );
  };

  restorePayoutRequestFromHold = async (
    payoutRequestId: string,
    reason: string,
  ): Promise<void> => {
    const req = await this.PayoutRequest.findById(payoutRequestId);
    if (!req || req.status !== PayoutRequestStatus.ON_HOLD) return;
    req.set({
      status: PayoutRequestStatus.REQUESTED,
      heldAt: null,
      holdReason: reason,
    });
    await req.save();
    this.logger.log(
      { payoutRequestId, reason },
      'PayoutRequest restored to REQUESTED from ON_HOLD',
    );
  };

  cancelSuspendedPayoutRequest = async (
    payoutRequestId: string,
    reason: string,
  ): Promise<void> => {
    const req = await this.PayoutRequest.findById(payoutRequestId);
    if (!req || req.status !== PayoutRequestStatus.ON_HOLD) return;
    req.set({
      status: PayoutRequestStatus.REJECTED,
      rejectionReason: reason,
      reviewedAt: new Date(),
    });
    await req.save();
    this.logger.log(
      { payoutRequestId, reason },
      'PayoutRequest cancelled (REJECTED) from ON_HOLD',
    );
  };
}
