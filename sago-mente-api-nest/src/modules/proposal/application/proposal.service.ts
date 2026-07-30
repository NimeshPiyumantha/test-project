/**
 * Ported from `sago-mente-backend/src/modules/proposal/proposal.service.ts`.
 * Logic verbatim. Seams:
 *   - ApiError → ApiException
 *   - `logger` → Nest Logger (same `(obj, msg)` call shape)
 *   - `publishNotification` / `publishNotificationToAdmins` / NotificationEvent →
 *     NotificationPublisherService
 *   - `deleteStoredFile` (lib/file-storage) → FileStorageService.deleteStoredFile
 *   - `resolveCategoryInputs` (category.service) → CategoryService.resolveCategoryInputs
 *   - `appConfig.clientUrl` → first CLIENT_URL origin via ConfigService
 *   - Proposal model → injected (@InjectModel); owns the `proposals` collection.
 *   - CustomRequest model → injected (@InjectModel) using the ported custom-request
 *     schema, registered in this module's forFeature. `@nestjs/mongoose` dedupes,
 *     so it reuses the compiled `CustomRequest` model when the custom-request module
 *     is also loaded — real document behaviour (.set/.save, timestamps, requestRef
 *     default) AND `.populate('customRequestId')` resolve.
 *   - Provider / UserProfile models → injected (via ProviderModule / UserModule).
 *   - `CustomRequestStatus` → imported from the ported custom-request schema.
 *   - Booking model (NOT ported; no booking module) → raw `bookings` collection via
 *     the injected Connection. `BookingStatus` / `PaymentStatus` / `generateBookingRef`
 *     are inlined from the backend booking model. The upsert is done as
 *     updateOne({ proposalId }, { $setOnInsert }, { upsert }) then a findOne — the
 *     `bookingRef` and createdAt/updatedAt are generated inline (the driver applies
 *     no schema defaults). See blockers for the idempotency-index note.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import crypto from 'crypto';
import { Connection, Model, Types } from 'mongoose';
import type { Env } from '../../../config/env.schema';
import { ApiException } from '../../../common/errors/api.exception';
import { Currency } from '../../currency/domain/currency.enum';
import { CategoryService } from '../../category/application/category.service';
import {
  FileStorageService,
  type IStoredFile,
} from '../../files/file-storage.service';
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
  CUSTOM_REQUEST_MODEL,
  CustomRequestStatus,
  type ICustomRequest,
} from '../../custom-request/domain/custom-request.schema';
import {
  PROPOSAL_MODEL,
  ProposalStatus,
  type IProposal,
} from '../domain/proposal.schema';

// ── Seam: values inlined from the (unported) booking model ────────────────
// `Booking, { BookingStatus, PaymentStatus }` and `generateBookingRef` live in
// `../booking/booking.model` in the backend. No booking module exists here yet,
// so the enums and ref generator are copied verbatim and the collection is
// accessed raw. Replace with the ported Booking model when it lands.
enum BookingStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  CONFIRMED = 'confirmed',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  DELIVERED = 'delivered',
  COMPLETED = 'completed',
}
enum PaymentStatus {
  UNPAID = 'unpaid',
  PAID = 'paid',
  REFUNDED = 'refunded',
}
function generateBookingRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BK-${date}-${rand}`;
}

// ── Populate helpers ─────────────────────────────────────
const PROVIDER_POPULATE = {
  path: 'providerId' as const,
  select: 'firstName lastName email profilePhoto serviceCategories',
};

const REQUEST_POPULATE = {
  path: 'customRequestId' as const,
  select: 'requestRef title description categoryId status userId',
  populate: { path: 'categoryId', select: 'name' },
};

function parseBudgetAmountFromText(value: string): number | null {
  const matches = value.match(/\d[\d,]*(?:\.\d+)?/g);
  if (!matches || matches.length === 0) return null;

  const amounts = matches
    .map((entry) => Number(entry.replace(/,/g, '')))
    .filter((entry) => Number.isFinite(entry) && entry > 0);

  if (amounts.length === 0) return null;
  return Math.max(...amounts);
}

function extractProposalBudgetAmount(proposal: {
  proposedBudget?: number | null;
  budgetMode?: string | null;
  coverLetter?: string | null;
}): number {
  if (
    typeof proposal.proposedBudget === 'number' &&
    Number.isFinite(proposal.proposedBudget) &&
    proposal.proposedBudget > 0
  ) {
    return proposal.proposedBudget;
  }

  const text = proposal.coverLetter?.trim() ?? '';
  if (!text) return 0;

  const budgetAccepted =
    proposal.budgetMode === 'accept' ||
    /accepts customer'?s budget/i.test(text);
  const linePattern = budgetAccepted
    ? /^Customer budget:\s*(.+)$/im
    : /^Proposed budget:\s*(.+)$/im;
  const lineMatch = text.match(linePattern) ?? text.match(/^Customer budget:\s*(.+)$/im);
  const parsed = lineMatch?.[1]
    ? parseBudgetAmountFromText(lineMatch[1])
    : null;

  return parsed ?? 0;
}

@Injectable()
export class ProposalService {
  private readonly logger = new Logger(ProposalService.name);

  constructor(
    @InjectModel(PROPOSAL_MODEL) private readonly Proposal: Model<IProposal>,
    @InjectModel(CUSTOM_REQUEST_MODEL)
    private readonly CustomRequest: Model<ICustomRequest>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: Model<UserProfileDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly categoryService: CategoryService,
    private readonly files: FileStorageService,
    private readonly notifications: NotificationPublisherService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Seam: `appConfig.clientUrl` — the first trusted CLIENT_URL origin. */
  private clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0];
  }

  /** Seam: raw `bookings` collection (no booking module yet). */
  private bookingsCollection() {
    const db = this.connection.db;
    if (!db) throw ApiException.internal('Database connection unavailable');
    return db.collection('bookings');
  }

  // ── Helper: resolve provider doc from auth user ID ──────
  private async resolveProvider(userId: string) {
    const provider = await this.Provider.findOne({ userId })
      .select('_id serviceCategories providerStatus firstName lastName email')
      .lean();
    if (!provider) throw ApiException.forbidden('Provider profile not found');
    if (provider.providerStatus !== 'approved') {
      throw ApiException.forbidden('Only approved providers can submit proposals');
    }
    return provider;
  }

  // ══════════════════════════════════════════════════════════
  // PROVIDER
  // ══════════════════════════════════════════════════════════

  // ── Provider: Submit proposal ────────────────────────────
  async submitProposal(
    providerUserId: string,
    customRequestId: string,
    data: any,
    file: IStoredFile | null,
  ) {
    const provider = await this.resolveProvider(providerUserId);
    const providerDocId = provider._id as Types.ObjectId;

    // Validate custom request exists and is APPROVED
    const request = await this.CustomRequest.findById(customRequestId);
    if (!request) throw ApiException.notFound('Custom request not found');
    if (request.status !== CustomRequestStatus.APPROVED) {
      throw ApiException.badRequest('Can only submit proposals for approved requests');
    }

    // Validate provider's categories match the request category.
    // Normalize first: legacy providers may have category NAMES stored in
    // serviceCategories instead of ObjectId strings. resolveCategoryInputs
    // handles both transparently.
    if (request.categoryId) {
      const normalizedIds = await this.categoryService.resolveCategoryInputs(
        provider.serviceCategories || [],
      );
      const requestCatStr = request.categoryId.toString();
      const hasMatch = normalizedIds.some((catId) => catId === requestCatStr);

      if (!hasMatch) {
        throw ApiException.forbidden('Your service categories do not match this request');
      }
    }

    // Check for duplicate proposal
    const existing = await this.Proposal.findOne({
      customRequestId: request._id,
      providerId: providerDocId,
    }).lean();
    if (existing) {
      throw ApiException.conflict('You have already submitted a proposal for this request');
    }

    const proposal = await this.Proposal.create({
      customRequestId: request._id,
      providerId: providerDocId,
      providerUserId,
      coverLetter: data.coverLetter,
      proposalDocument: file || null,
      proposedBudget: data.proposedBudget ?? null,
      currency: data.currency || request.currency || 'LKR',
      estimatedDuration: data.estimatedDuration || null,
      // Optional structured negotiation (coverLetter remains the source of
      // truth for display; these are additive and may be absent).
      scheduleMode: data.scheduleMode ?? null,
      proposedSlots:
        Array.isArray(data.proposedSlots) && data.proposedSlots.length > 0
          ? data.proposedSlots
          : undefined,
      budgetMode: data.budgetMode ?? null,
      budgetJustification: data.budgetJustification || null,
      locationMode: data.locationMode ?? null,
      proposedLocation: data.proposedLocation || null,
      locationReason: data.locationReason || null,
      status: ProposalStatus.PENDING_REVIEW,
    });

    this.logger.log(
      { proposalRef: proposal.proposalRef, customRequestId, providerUserId },
      'Proposal submitted',
    );

    // Fire-and-forget: notify every admin about the new proposal so no one misses it.
    const providerName = `${provider.firstName} ${provider.lastName}`;
    void this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.PROPOSAL_SUBMITTED,
      recipientId: adminId,
      data: {
        providerName,
        requestRef: request.requestRef,
        requestTitle: request.title,
        customRequestId: request._id?.toString(),
        reviewUrl: `${this.clientUrl()}/admin/proposals`,
      },
      idempotencyKey: `proposal-submitted:${proposal._id}:${adminId}`,
    }));

    // Fire-and-forget: notify the user that someone has submitted a proposal
    // (still pending admin moderation — message phrased accordingly).
    this.notifications.publishNotification({
      type: NotificationEvent.PROPOSAL_PENDING_USER,
      recipientId: request.userId,
      data: {
        requestRef: request.requestRef,
        requestTitle: request.title,
        proposalsUrl: `${this.clientUrl()}/user/dashboard/customise-service`,
      },
      idempotencyKey: `proposal-pending-user:${proposal._id}`,
      groupKey: `custom-request:${request._id}`,
    });

    return proposal;
  }

  // ── Provider: List my proposals ──────────────────────────
  async listProviderProposals(providerUserId: string, filters: any) {
    const { status, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = { providerUserId };
    if (status) query.status = status;

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Proposal.find(query)
        .populate(REQUEST_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Proposal.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ══════════════════════════════════════════════════════════
  // USER
  // ══════════════════════════════════════════════════════════

  // ── User: List approved proposals for their request ─────
  async listRequestProposals(
    userId: string,
    customRequestId: string,
    filters: any,
  ): Promise<any> {
    const { page = 1, limit = 10 } = filters;

    // Verify the user owns this request
    const request = await this.CustomRequest.findById(customRequestId).lean();
    if (!request) throw ApiException.notFound('Custom request not found');
    if (request.userId !== userId) {
      throw ApiException.forbidden('You can only view proposals for your own requests');
    }

    // Only show admin-approved, accepted, or disabled proposals to the user
    const query: Record<string, unknown> = {
      customRequestId: new Types.ObjectId(customRequestId),
      status: {
        $in: [ProposalStatus.APPROVED, ProposalStatus.ACCEPTED, ProposalStatus.DISABLED],
      },
    };

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.Proposal.find(query)
        .populate(PROVIDER_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Proposal.countDocuments(query),
    ]);

    const proposalIds = docs.map((doc) => doc._id);
    const bookings = proposalIds.length
      ? await this.bookingsCollection()
          .find(
            { proposalId: { $in: proposalIds } },
            { projection: { _id: 1, proposalId: 1, paymentStatus: 1, status: 1 } },
          )
          .toArray()
      : [];

    const bookingMetaByProposalId = new Map(
      bookings.map((booking) => [
        String(booking.proposalId),
        {
          bookingId: String(booking._id),
          bookingPaymentStatus: booking.paymentStatus ?? null,
          bookingStatus: booking.status ?? null,
        },
      ]),
    );

    const docsWithBookingId = docs.map((doc) => ({
      ...doc,
      bookingId: bookingMetaByProposalId.get(String(doc._id))?.bookingId ?? null,
      bookingPaymentStatus:
        bookingMetaByProposalId.get(String(doc._id))?.bookingPaymentStatus ??
        null,
      bookingStatus:
        bookingMetaByProposalId.get(String(doc._id))?.bookingStatus ?? null,
    }));

    return { docs: docsWithBookingId, total, page, limit };
  }

  // ── User: Accept a proposal ─────────────────────────────
  async acceptProposal(userId: string, proposalId: string) {
    const proposal = await this.Proposal.findById(proposalId);
    if (!proposal) throw ApiException.notFound('Proposal not found');

    if (proposal.status !== ProposalStatus.APPROVED) {
      throw ApiException.badRequest(`Cannot accept a proposal that is ${proposal.status}`);
    }

    // Verify user owns the custom request
    const request = await this.CustomRequest.findById(proposal.customRequestId);
    if (!request) throw ApiException.notFound('Custom request not found');
    if (request.userId !== userId) {
      throw ApiException.forbidden('You can only accept proposals for your own requests');
    }

    // Accept this proposal
    proposal.set({
      status: ProposalStatus.ACCEPTED,
      acceptedAt: new Date(),
    });
    await proposal.save();

    // Snapshot the sibling providers BEFORE flipping their proposals to DISABLED —
    // we need their userIds and proposalRefs to send PROPOSAL_LOST notifications
    // after the bulk update. Selecting only what's needed keeps the query cheap.
    const losingProposals = await this.Proposal.find({
      customRequestId: proposal.customRequestId,
      _id: { $ne: proposal._id },
      status: ProposalStatus.APPROVED,
    })
      .select('_id providerUserId proposalRef')
      .lean();

    // Disable all other APPROVED proposals for this request
    await this.Proposal.updateMany(
      {
        customRequestId: proposal.customRequestId,
        _id: { $ne: proposal._id },
        status: ProposalStatus.APPROVED,
      },
      { $set: { status: ProposalStatus.DISABLED } },
    );

    // Update the custom request: assign provider and set CONFIRMED
    request.set({
      status: CustomRequestStatus.CONFIRMED,
      providerId: proposal.providerId,
    });
    await request.save();

    this.logger.log(
      {
        proposalRef: proposal.proposalRef,
        customRequestId: proposal.customRequestId,
        userId,
      },
      'Proposal accepted, others disabled, request confirmed',
    );

    // ── Materialise the accepted proposal as a real Booking ──
    // Without this the custom request never appears in "Manage Bookings"
    // and there's no record for the payment flow to attach to.
    // Upsert keyed on `proposalId` guarantees idempotency on retry — the
    // unique partial index on `proposalId` enforces one booking per proposal.
    const now = new Date();
    await this.bookingsCollection().updateOne(
      { proposalId: proposal._id },
      {
        $setOnInsert: {
          bookingRef: generateBookingRef(),
          userId,
          providerId: proposal.providerId,
          serviceId: null,
          customRequestId: proposal.customRequestId,
          proposalId: proposal._id,
          serviceType: request.title || 'Custom service',
          requestedDate: request.preferredStartDate ?? new Date(),
          requestedEndDate: request.preferredEndDate ?? null,
          timeSlotFrom: request.preferredTimeSlots?.[0]?.from ?? null,
          timeSlotTo: request.preferredTimeSlots?.[0]?.to ?? null,
          numberOfPax: 1,
          participants: [],
          unitPrice: extractProposalBudgetAmount(proposal),
          totalPrice: extractProposalBudgetAmount(proposal),
          currency: proposal.currency ?? request.currency ?? Currency.LKR,
          priceType: 'fixed',
          slotDurationMinutes: null,
          deliveryMethod: 'tbd',
          userMessage: proposal.coverLetter,
          status: BookingStatus.PENDING,
          paymentStatus: PaymentStatus.UNPAID,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true },
    );
    const booking = await this.bookingsCollection().findOne({
      proposalId: proposal._id,
    });

    this.logger.log(
      {
        bookingRef: booking?.bookingRef,
        proposalId: proposal._id,
        customRequestId: proposal.customRequestId,
      },
      'Booking created from accepted proposal',
    );

    // Fire-and-forget notifications
    const accProviderDoc = await this.Provider.findById(proposal.providerId)
      .select('firstName lastName email userId membershipNo')
      .lean();
    const userProfile = await this.UserProfile.findOne({ userId })
      .select('firstName lastName email membershipNo')
      .lean();

    if (accProviderDoc) {
      const userName = userProfile
        ? `${userProfile.firstName} ${userProfile.lastName}`
        : 'The client';
      const accProviderName = `${accProviderDoc.firstName} ${accProviderDoc.lastName}`;
      this.notifications.publishNotification({
        type: NotificationEvent.PROPOSAL_ACCEPTED,
        recipientId: accProviderDoc.userId ?? proposal.providerUserId,
        recipient: { email: accProviderDoc.email, name: accProviderName },
        data: {
          recipientName: accProviderName,
          requestRef: request.requestRef,
          requestTitle: request.title,
          bookingRef: booking?.bookingRef,
          bookingId: booking?._id.toString(),
          userName,
          userMembershipNo: userProfile?.membershipNo ?? null,
          customRequestId: proposal.customRequestId?.toString(),
          proposalId: (proposal._id as { toString: () => string }).toString(),
          requestUrl: `${this.clientUrl()}/provider/dashboard/profile?section=service-requests&tab=custom&request=${proposal.customRequestId?.toString() ?? ''}`,
        },
        idempotencyKey: `proposal-accepted:${proposal._id}`,
      });
    }

    // Surface the new booking to the user with a payment CTA. This is what
    // unblocks the "make payment after status is confirmed" flow — the user
    // gets a notification linking straight to the booking's payment page,
    // and the standard payment-confirmed callback will block the calendar
    // exactly like a normal booking would (see booking.service:cancelBooking).
    if (userProfile) {
      const userFullName = `${userProfile.firstName} ${userProfile.lastName}`;
      this.notifications.publishNotification({
        type: NotificationEvent.BOOKING_CREATED,
        recipientId: userId,
        recipient: { email: userProfile.email, name: userFullName },
        data: {
          recipientName: userFullName,
          bookingRef: booking?.bookingRef,
          bookingId: booking?._id.toString(),
          serviceName: booking?.serviceType,
          amount: booking?.totalPrice,
          currency: booking?.currency,
          actionUrl: `${this.clientUrl()}/user/dashboard/bookings?booking=${booking?._id.toString()}`,
        },
        groupKey: `booking:${booking?.bookingRef}`,
        idempotencyKey: `booking-created-from-proposal:${proposal._id}`,
      });
    }

    // ── Fire-and-forget: notify losing providers (in_app only) ──
    // Sibling providers whose proposals were just flipped to DISABLED otherwise
    // have to discover the loss by polling the dashboard. The event defaults to
    // in_app only (no email) — we don't want to spam inboxes with "you lost".
    for (const lost of losingProposals) {
      this.notifications.publishNotification({
        type: NotificationEvent.PROPOSAL_LOST,
        recipientId: lost.providerUserId,
        data: {
          requestRef: request.requestRef,
          requestTitle: request.title,
          proposalRef: lost.proposalRef,
          customRequestId: proposal.customRequestId?.toString(),
          proposalsUrl: `${this.clientUrl()}/provider/dashboard/profile?section=service-requests&tab=custom&request=${proposal.customRequestId?.toString() ?? ''}`,
        },
        idempotencyKey: `proposal-lost:${lost._id}`,
        groupKey: `custom-request:${proposal.customRequestId}`,
      });
    }

    return proposal;
  }

  // ══════════════════════════════════════════════════════════
  // ADMIN
  // ══════════════════════════════════════════════════════════

  // ── Admin: List all proposals ────────────────────────────
  async adminListProposals(filters: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    docs: Record<string, unknown>[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { status, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};
    if (status) query.status = status;

    const [rawDocs, total] = await Promise.all([
      this.Proposal.find(query)
        .populate(PROVIDER_POPULATE)
        .populate(REQUEST_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Proposal.countDocuments(query),
    ]);

    // Attach request owner user info
    const userIds = [
      ...new Set(
        rawDocs
          .map((d: any) => d.customRequestId?.userId)
          .filter(Boolean),
      ),
    ];
    const userProfiles = await this.UserProfile.find({ userId: { $in: userIds } })
      .select('userId firstName lastName name')
      .lean();
    const userMap = new Map(userProfiles.map((u) => [u.userId, u]));

    const docs = rawDocs.map((doc: any) => ({
      ...doc,
      requestUser: doc.customRequestId?.userId
        ? userMap.get(doc.customRequestId.userId) || null
        : null,
    }));

    return { docs, total, page, limit };
  }

  // ── Admin: List all proposals for a specific custom request ──
  // Unlike the user-facing listRequestProposals, this returns proposals
  // of EVERY status (including pending_review) so the admin can moderate them.
  async adminListProposalsForRequest(
    customRequestId: string,
    filters: { status?: string; page?: number; limit?: number },
  ): Promise<{
    docs: Record<string, unknown>[];
    total: number;
    page: number;
    limit: number;
  }> {
    if (!Types.ObjectId.isValid(customRequestId)) {
      throw ApiException.badRequest('Invalid custom request id');
    }

    // Ensure the request exists so we return 404 rather than an empty list
    // for an id that doesn't map to anything.
    const request = await this.CustomRequest.findById(customRequestId)
      .select('_id')
      .lean();
    if (!request) throw ApiException.notFound('Custom request not found');

    const { status, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {
      customRequestId: new Types.ObjectId(customRequestId),
    };
    if (status) query.status = status;

    const [rawDocs, total] = await Promise.all([
      this.Proposal.find(query)
        .populate(PROVIDER_POPULATE)
        .populate(REQUEST_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.Proposal.countDocuments(query),
    ]);

    // Attach request owner user info (same shape as adminListProposals for UI parity)
    const userIds = [
      ...new Set(
        rawDocs
          .map((d: any) => d.customRequestId?.userId)
          .filter(Boolean),
      ),
    ];
    const userProfiles = await this.UserProfile.find({ userId: { $in: userIds } })
      .select('userId firstName lastName name')
      .lean();
    const userMap = new Map(userProfiles.map((u) => [u.userId, u]));

    const docs = rawDocs.map((doc: any) => ({
      ...doc,
      requestUser: doc.customRequestId?.userId
        ? userMap.get(doc.customRequestId.userId) || null
        : null,
    }));

    return { docs, total, page, limit };
  }

  // ── Admin: Stats ─────────────────────────────────────────
  async adminGetStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [total, pendingReview, approved, rejected, accepted, disabled, newThisMonth] =
      await Promise.all([
        this.Proposal.countDocuments(),
        this.Proposal.countDocuments({ status: ProposalStatus.PENDING_REVIEW }),
        this.Proposal.countDocuments({ status: ProposalStatus.APPROVED }),
        this.Proposal.countDocuments({ status: ProposalStatus.REJECTED }),
        this.Proposal.countDocuments({ status: ProposalStatus.ACCEPTED }),
        this.Proposal.countDocuments({ status: ProposalStatus.DISABLED }),
        this.Proposal.countDocuments({ createdAt: { $gte: startOfMonth } }),
      ]);

    return { total, pendingReview, approved, rejected, accepted, disabled, newThisMonth };
  }

  // ── Admin: Approve proposal ──────────────────────────────
  async adminApprove(id: string, adminId: string) {
    const proposal = await this.Proposal.findById(id);
    if (!proposal) throw ApiException.notFound('Proposal not found');

    if (proposal.status !== ProposalStatus.PENDING_REVIEW) {
      throw ApiException.badRequest(`Cannot approve a proposal that is ${proposal.status}`);
    }

    proposal.set({
      status: ProposalStatus.APPROVED,
      adminReviewedBy: adminId,
      adminReviewedAt: new Date(),
    });
    await proposal.save();

    this.logger.log(
      { proposalRef: proposal.proposalRef, adminId },
      'Proposal approved by admin',
    );

    // Fire-and-forget: notify provider their proposal was approved
    const providerDoc = await this.Provider.findById(proposal.providerId)
      .select('firstName lastName email membershipNo')
      .lean();
    const request = await this.CustomRequest.findById(proposal.customRequestId)
      .select('requestRef title userId')
      .lean();

    if (providerDoc && request) {
      const providerName = `${providerDoc.firstName} ${providerDoc.lastName}`;
      this.notifications.publishNotification({
        type: NotificationEvent.PROPOSAL_APPROVED,
        recipientId: proposal.providerUserId,
        recipient: { email: providerDoc.email, name: providerName },
        data: {
          recipientName: providerName,
          requestRef: request.requestRef,
          requestTitle: request.title,
          customRequestId: proposal.customRequestId?.toString(),
          proposalId: (proposal._id as { toString: () => string }).toString(),
          proposalsUrl: `${this.clientUrl()}/provider/dashboard/profile?section=service-requests&tab=custom&request=${proposal.customRequestId?.toString() ?? ''}`,
        },
        idempotencyKey: `proposal-approved:${proposal._id}`,
      });

      // Notify the user that a new approved proposal is available
      const userProfile = await this.UserProfile.findOne({ userId: request.userId })
        .select('firstName lastName email membershipNo')
        .lean();
      if (userProfile?.email) {
        const userName = `${userProfile.firstName} ${userProfile.lastName}`;
        this.notifications.publishNotification({
          type: NotificationEvent.PROPOSAL_RECEIVED,
          recipientId: request.userId,
          recipient: { email: userProfile.email, name: userName },
          data: {
            recipientName: userName,
            requestRef: request.requestRef,
            requestTitle: request.title,
            providerName,
            providerMembershipNo: providerDoc.membershipNo ?? null,
            proposalsUrl: `${this.clientUrl()}/custom-requests/${request.requestRef}/proposals`,
          },
          idempotencyKey: `proposal-received:${proposal._id}:${request.userId}`,
        });
      }
    }

    return proposal;
  }

  // ── Admin: Reject proposal ───────────────────────────────
  async adminReject(id: string, adminId: string, reason?: string) {
    const proposal = await this.Proposal.findById(id);
    if (!proposal) throw ApiException.notFound('Proposal not found');

    if (proposal.status !== ProposalStatus.PENDING_REVIEW) {
      throw ApiException.badRequest(`Cannot reject a proposal that is ${proposal.status}`);
    }

    // Clean up the uploaded PDF from S3 on rejection
    if (proposal.proposalDocument?.storedName) {
      await this.files.deleteStoredFile(proposal.proposalDocument.storedName);
    }

    proposal.set({
      status: ProposalStatus.REJECTED,
      adminReviewedBy: adminId,
      adminReviewedAt: new Date(),
      adminRejectionReason: reason || null,
    });
    await proposal.save();

    this.logger.log(
      { proposalRef: proposal.proposalRef, adminId },
      'Proposal rejected by admin',
    );

    // Fire-and-forget: notify provider their proposal was rejected
    const rejProviderDoc = await this.Provider.findById(proposal.providerId)
      .select('firstName lastName email')
      .lean();
    const rejRequest = await this.CustomRequest.findById(proposal.customRequestId)
      .select('requestRef title')
      .lean();

    if (rejProviderDoc && rejRequest) {
      const rejProviderName = `${rejProviderDoc.firstName} ${rejProviderDoc.lastName}`;
      this.notifications.publishNotification({
        type: NotificationEvent.PROPOSAL_REJECTED,
        recipientId: proposal.providerUserId,
        recipient: { email: rejProviderDoc.email, name: rejProviderName },
        data: {
          recipientName: rejProviderName,
          requestRef: rejRequest.requestRef,
          requestTitle: rejRequest.title,
          reason: reason || 'No reason provided',
          customRequestId: proposal.customRequestId?.toString(),
          proposalId: (proposal._id as { toString: () => string }).toString(),
          proposalsUrl: `${this.clientUrl()}/provider/dashboard/profile?section=service-requests&tab=custom&request=${proposal.customRequestId?.toString() ?? ''}`,
        },
        idempotencyKey: `proposal-rejected:${proposal._id}`,
      });
    }

    return proposal;
  }
}
