/**
 * Ported from `sago-mente-backend/src/modules/custom-request/custom-request.service.ts`.
 * Logic is copied verbatim. Seams:
 *   - `ApiError` → `ApiException`
 *   - the `CustomRequest` / `Provider` / `UserProfile` / `Category` models are
 *     injected (@InjectModel) instead of imported singletons
 *   - `resolveCategoryInputs` → the injected `CategoryService.resolveCategoryInputs`
 *   - `publishNotification*` / `NotificationEvent` → the injected `NotificationPublisherService`
 *   - `appConfig.clientUrl` → `ConfigService.get('CLIENT_URL')[0]` (the backend's
 *     `clientUrl` getter returned the first configured client origin)
 *   - `logger` → the Nest (pino) Logger
 *   - SEAM: the `Proposal` model is not ported yet, so this provider's proposals
 *     are read via the injected Mongo `Connection` raw `proposals` collection
 *     (same fields/projection as the backend `.select(...).lean()`).
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { Connection, Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import { CategoryService } from '../../category/application/category.service';
import { Category, type CategoryDocument } from '../../category/domain/category.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  NotificationEvent,
  NotificationPublisherService,
} from '../../notification/notification-publisher.service';
import {
  CUSTOM_REQUEST_MODEL,
  CustomRequestStatus,
  type ICustomRequest,
  type IAttachment,
  type IServiceLocation,
} from '../domain/custom-request.schema';

const CATEGORY_POPULATE = {
  path: 'categoryId' as const,
  select: 'name',
};

// ── Helper: normalize incoming service location ───────────
// Keeps only the known address fields, trims strings, and collapses an
// all-empty address to `null` so we don't persist a blank sub-document.
function normalizeServiceLocation(raw: unknown): IServiceLocation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const clean = (v: unknown): string | null => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s.length ? s : null;
  };
  const location: IServiceLocation = {
    street: clean(src.street),
    city: clean(src.city),
    stateOrRegion: clean(src.stateOrRegion),
    postalCode: clean(src.postalCode),
    country: clean(src.country),
  };
  const hasAny = Object.values(location).some((v) => v !== null);
  return hasAny ? location : null;
}

@Injectable()
export class CustomRequestService {
  private readonly logger = new Logger(CustomRequestService.name);

  constructor(
    @InjectModel(CUSTOM_REQUEST_MODEL)
    private readonly CustomRequest: Model<ICustomRequest>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: Model<UserProfileDocument>,
    @InjectModel(Category.name)
    private readonly Category: Model<CategoryDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly categoryService: CategoryService,
    private readonly notifications: NotificationPublisherService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0];
  }

  // ── Helper: resolve provider document ID from auth user ID ──
  private async resolveProviderDocumentId(
    userId: string,
  ): Promise<mongoose.Types.ObjectId | null> {
    const provider = await this.Provider.findOne({ userId }).select('_id').lean();
    if (!provider?._id) return null;
    return provider._id as mongoose.Types.ObjectId;
  }

  // ── Create custom request ────────────────────────────────
  async createCustomRequest(
    userId: string,
    data: any,
    attachments: IAttachment[] = [],
  ) {
    const request = await this.CustomRequest.create({
      userId,
      title: data.title,
      description: data.description,
      categoryId: data.categoryId || null,
      budgetMin: data.budgetMin ?? null,
      budgetMax: data.budgetMax ?? null,
      currency: data.currency || 'LKR',
      preferredStartDate: data.preferredStartDate ? new Date(data.preferredStartDate) : null,
      preferredEndDate: data.preferredEndDate ? new Date(data.preferredEndDate) : null,
      preferredDaysOfWeek: data.preferredDaysOfWeek || null,
      preferredTimeSlots: data.preferredTimeSlots || null,
      serviceLocation: normalizeServiceLocation(data.serviceLocation),
      urgency: data.urgency || null,
      status: CustomRequestStatus.PENDING,
      attachments,
    });

    this.logger.log(
      { requestRef: request.requestRef, userId, attachmentCount: attachments.length },
      'Custom request created',
    );

    // Fire-and-forget: notify every admin that a new custom request needs
    // moderation. Without this, requests sit in PENDING with no one alerted —
    // the admin has to manually check the dashboard to discover them.
    const requesterProfile = await this.UserProfile.findOne({ userId })
      .select('firstName lastName email')
      .lean();
    const requesterName = requesterProfile
      ? `${requesterProfile.firstName ?? ''} ${requesterProfile.lastName ?? ''}`.trim() ||
        'A customer'
      : 'A customer';
    this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.CUSTOM_REQUEST_SUBMITTED,
      recipientId: adminId,
      data: {
        requesterName,
        requesterEmail: requesterProfile?.email ?? null,
        requestRef: request.requestRef,
        requestTitle: request.title,
        customRequestId: request._id?.toString(),
        reviewUrl: `${this.clientUrl()}/admin/custom-requests`,
      },
      idempotencyKey: `custom-request-submitted:${request._id}:${adminId}`,
    }));

    return request;
  }

  // ── List user's custom requests ──────────────────────────
  async listUserRequests(userId: string, filters: any) {
    const { status, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = { userId };
    if (status) query.status = status;

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.CustomRequest.find(query)
        .populate(CATEGORY_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.CustomRequest.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── List incoming requests for providers ─────────────────
  async listProviderIncoming(
    providerUserId: string,
    filters: any,
  ): Promise<{
    docs: unknown[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { status, page = 1, limit = 10 } = filters;

    const provider = await this.Provider.findOne({ userId: providerUserId })
      .select('_id serviceCategories')
      .lean();
    if (!provider) throw ApiException.forbidden('Provider profile not found');

    const providerDocId = provider._id as mongoose.Types.ObjectId;

    // Normalize provider's serviceCategories → ObjectId strings → ObjectIds.
    // Handles legacy providers whose serviceCategories stored category NAMES
    // instead of _id strings by resolving names to ids via the Category collection.
    let normalizedCategoryIdStrings: string[] = [];
    try {
      normalizedCategoryIdStrings = await this.categoryService.resolveCategoryInputs(
        provider.serviceCategories || [],
      );
    } catch (err) {
      // Don't break listing if a provider has a stale/unknown category entry.
      // Just log and proceed with whatever resolved successfully.
      this.logger.warn(
        { providerUserId, err },
        'Failed to resolve some provider serviceCategories; listing may be incomplete',
      );
    }
    const categoryObjectIds = normalizedCategoryIdStrings.map(
      (id) => new mongoose.Types.ObjectId(id),
    );

    // Expand provider-selected categories to include any subcategories. Providers
    // select root categories in the UI, but approved requests may be created for
    // nested subcategories. Without this, matching approved requests would be
    // wrongly hidden from providers who selected the broader parent category.
    const expandedCategoryIds = new Set<string>(
      categoryObjectIds.map((id) => id.toString()),
    );
    const queue = [...categoryObjectIds];
    while (queue.length > 0) {
      const parents = queue.splice(0, queue.length);
      const children = await this.Category.find({ parentID: { $in: parents } })
        .select('_id')
        .lean();
      for (const child of children) {
        const childId = String(child._id);
        if (!expandedCategoryIds.has(childId)) {
          expandedCategoryIds.add(childId);
          queue.push(new mongoose.Types.ObjectId(childId));
        }
      }
    }
    const categoryObjectIdsForQuery = Array.from(expandedCategoryIds).map(
      (id) => new mongoose.Types.ObjectId(id),
    );

    // Fail-closed: if the provider has no valid service categories, they cannot
    // see any open marketplace requests. Only show requests already assigned to
    // them directly. This prevents returning requests the provider can't actually
    // submit proposals to (proposal submit enforces category matching server-side).
    if (categoryObjectIdsForQuery.length === 0) {
      this.logger.warn(
        { providerUserId },
        'Provider has no valid serviceCategories; hiding open marketplace requests',
      );
    }

    // Marketplace branch: admin-approved, unassigned requests matching the
    // provider's categories. Skipped entirely when the provider has no categories.
    const marketplaceBranch: Record<string, unknown> | null =
      categoryObjectIdsForQuery.length > 0
        ? {
            status: status ?? CustomRequestStatus.APPROVED,
            providerId: null,
            categoryId: { $in: categoryObjectIdsForQuery },
          }
        : null;

    // Assigned branch: any request already tied to this provider, regardless of category.
    const assignedBranch: Record<string, unknown> = {
      providerId: providerDocId,
      ...(status ? { status } : {}),
    };

    const query: Record<string, unknown> = marketplaceBranch
      ? { $or: [marketplaceBranch, assignedBranch] }
      : assignedBranch;

    const skip = (page - 1) * limit;
    const [rawDocs, total] = await Promise.all([
      this.CustomRequest.find(query)
        .populate(CATEGORY_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.CustomRequest.countDocuments(query),
    ]);

    // Manually attach user info (userId is a plain string, not an ObjectId ref)
    const userIds = [...new Set(rawDocs.map((d) => d.userId))];
    const userProfiles = await this.UserProfile.find({ userId: { $in: userIds } })
      .select('userId firstName lastName name')
      .lean();
    const userMap = new Map(userProfiles.map((u) => [u.userId, u]));

    // Attach THIS provider's proposal state per request so the board can
    // reflect submitted/won status without relying on client-side localStorage.
    const requestIds = rawDocs.map((d) => d._id);
    // SEAM: Proposal model not ported yet — read via the raw `proposals`
    // collection with the same projection as the backend `.select(...).lean()`.
    const myProposals = await this.connection
      .collection('proposals')
      .find(
        {
          customRequestId: { $in: requestIds },
          providerUserId,
        },
        {
          projection: {
            customRequestId: 1,
            coverLetter: 1,
            proposalDocument: 1,
            status: 1,
            proposedBudget: 1,
            currency: 1,
            estimatedDuration: 1,
            scheduleMode: 1,
            proposedSlots: 1,
            budgetMode: 1,
            budgetJustification: 1,
            locationMode: 1,
            proposedLocation: 1,
            locationReason: 1,
            createdAt: 1,
          },
        },
      )
      .toArray();
    const proposalByRequest = new Map(
      myProposals.map((p) => [String(p.customRequestId), p]),
    );

    const docs = rawDocs.map((doc) => {
      const mine = proposalByRequest.get(String(doc._id));
      return {
        ...doc,
        userId:
          userMap.get(doc.userId) || { _id: doc.userId, name: 'Unknown User' },
        hasSubmittedProposal: !!mine,
        // The provider who won the request (if any) — null while unassigned.
        customAssignedProviderId: doc.providerId
          ? String(doc.providerId)
          : null,
        myProposal: mine
          ? {
              coverLetter: mine.coverLetter,
              proposalDocument: mine.proposalDocument
                ? {
                    url: mine.proposalDocument.url,
                    originalName: mine.proposalDocument.originalName,
                  }
                : null,
              status: mine.status,
              proposedBudget: mine.proposedBudget ?? null,
              currency: mine.currency ?? null,
              estimatedDuration: mine.estimatedDuration ?? null,
              scheduleMode: mine.scheduleMode ?? null,
              proposedSlots: mine.proposedSlots ?? [],
              budgetMode: mine.budgetMode ?? null,
              budgetJustification: mine.budgetJustification ?? null,
              locationMode: mine.locationMode ?? null,
              proposedLocation: mine.proposedLocation ?? null,
              locationReason: mine.locationReason ?? null,
              createdAt: mine.createdAt,
            }
          : null,
      };
    });

    return { docs, total, page, limit };
  }

  // ── Provider action: deprecated direct confirm/reject ────
  // Custom requests are now resolved exclusively through the proposal flow:
  //   provider submits proposal → admin approves → customer accepts → booking
  //   materialises → provider delivers/completes via the booking endpoint.
  //
  // This endpoint is kept alive so older mobile clients get a clear 400 (rather
  // than a 404) pointing them at the right path. Any new caller that lands here
  // is by definition outside the supported flow.
  async handleAction(
    id: string,
    providerUserId: string,
    action: string,
    _reason?: string,
  ) {
    const request = await this.CustomRequest.findById(id).select('requestRef status').lean();
    if (!request) throw ApiException.notFound('Custom request not found');

    this.logger.warn(
      { requestRef: request.requestRef, providerUserId, action, status: request.status },
      'Provider hit deprecated custom-request action endpoint',
    );

    throw ApiException.badRequest(
      'Custom requests are resolved through proposals. Submit a proposal at ' +
        'POST /api/v1/proposals/:customRequestId — the customer accepts it from their dashboard.',
    );
  }

  // ── Get single request by ID ─────────────────────────────
  async getRequestById(id: string, requesterId: string, role: string) {
    const request = await this.CustomRequest.findById(id).populate(CATEGORY_POPULATE).lean();
    if (!request) throw ApiException.notFound('Custom request not found');

    const isOwner = request.userId === requesterId;
    const providerDocId = await this.resolveProviderDocumentId(requesterId);
    const isProvider =
      providerDocId != null && request.providerId?.toString() === providerDocId.toString();
    const isAdmin = role === 'admin';

    // Admin-approved requests are visible to matching providers
    const isApprovedOpen = request.status === CustomRequestStatus.APPROVED && providerDocId != null;

    if (!isOwner && !isProvider && !isAdmin && !isApprovedOpen) {
      throw ApiException.forbidden('You do not have access to this request');
    }

    return request;
  }

  // ── User: Update custom request ──────────────────────────
  // Owner-only edit. Only allowed while the request is still in an editable
  // state (i.e. before a provider has committed or admin has moved it forward).
  // Accepts a partial payload — only provided fields should be updated.
  //
  // Editable statuses (decision 1): **PENDING only**. Matches the user-app UX (edit
  // before admin approval) and avoids APPROVED rows changing underneath marketplace
  // listings / in-flight proposals without a separate reconciliation pass (options
  // b/c in the product note). To allow APPROVED edits later, add explicit rules
  // (e.g. reset to PENDING + proposal invalidation) before widening this guard.
  async updateCustomRequest(
    id: string,
    userId: string,
    data: Record<string, unknown>,
  ) {
    const request = await this.CustomRequest.findById(id);
    if (!request) throw ApiException.notFound('Custom request not found');
    if (request.userId !== userId) {
      throw ApiException.forbidden('You can only edit your own requests');
    }

    if (request.status !== CustomRequestStatus.PENDING) {
      throw ApiException.badRequest(`Cannot edit a request that is ${request.status}`);
    }

    // Partial update + null to clear (decision 2): use `in` so omitted keys are untouched
    // and explicit `null` still updates. Never assign status / ids / ref from client (decision 3).
    const patch: Record<string, unknown> = {};

    if ('title' in data) patch.title = data.title;
    if ('description' in data) patch.description = data.description;
    if ('categoryId' in data) {
      const raw = data.categoryId;
      if (raw === null || raw === '') {
        patch.categoryId = null;
      } else if (typeof raw === 'string' && mongoose.Types.ObjectId.isValid(raw)) {
        patch.categoryId = new mongoose.Types.ObjectId(raw);
      } else {
        throw ApiException.badRequest('Invalid categoryId');
      }
    }
    if ('budgetMin' in data) patch.budgetMin = data.budgetMin;
    if ('budgetMax' in data) patch.budgetMax = data.budgetMax;
    if ('currency' in data) patch.currency = data.currency;
    if ('preferredStartDate' in data) {
      const v = data.preferredStartDate;
      if (v === null || v === '') {
        patch.preferredStartDate = null;
      } else {
        const d = new Date(String(v));
        if (Number.isNaN(d.getTime())) {
          throw ApiException.badRequest('Invalid preferredStartDate');
        }
        patch.preferredStartDate = d;
      }
    }
    if ('preferredEndDate' in data) {
      const v = data.preferredEndDate;
      if (v === null || v === '') {
        patch.preferredEndDate = null;
      } else {
        const d = new Date(String(v));
        if (Number.isNaN(d.getTime())) {
          throw ApiException.badRequest('Invalid preferredEndDate');
        }
        patch.preferredEndDate = d;
      }
    }
    if ('preferredDaysOfWeek' in data) patch.preferredDaysOfWeek = data.preferredDaysOfWeek;
    if ('preferredTimeSlots' in data) patch.preferredTimeSlots = data.preferredTimeSlots;
    if ('serviceLocation' in data) {
      patch.serviceLocation = normalizeServiceLocation(data.serviceLocation);
    }
    if ('urgency' in data) patch.urgency = data.urgency;

    request.set(patch);

    const start = request.preferredStartDate;
    const end = request.preferredEndDate;
    if (start && end && start.getTime() > end.getTime()) {
      throw ApiException.badRequest(
        'Preferred start must be on or before preferred end',
      );
    }

    const bMin = request.budgetMin;
    const bMax = request.budgetMax;
    if (bMin != null && bMax != null && bMin > bMax) {
      throw ApiException.badRequest('Budget min cannot be greater than budget max');
    }

    await request.save();
    await request.populate(CATEGORY_POPULATE);

    this.logger.log({ requestRef: request.requestRef, userId }, 'Custom request updated');

    return request;
  }

  // ── User: Cancel custom request ──────────────────────────
  async cancelRequest(id: string, userId: string) {
    const request = await this.CustomRequest.findById(id);
    if (!request) throw ApiException.notFound('Custom request not found');
    if (request.userId !== userId) {
      throw ApiException.forbidden('You can only cancel your own requests');
    }
    if (![CustomRequestStatus.PENDING, CustomRequestStatus.APPROVED].includes(request.status)) {
      throw ApiException.badRequest(`Cannot cancel a request that is ${request.status}`);
    }

    request.set({ status: CustomRequestStatus.CANCELLED });
    await request.save();

    this.logger.log({ requestRef: request.requestRef, userId }, 'Custom request cancelled');
    return request;
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN
  // ═══════════════════════════════════════════════════════════

  // ── Admin: List all custom requests ─────────────────────────
  async adminListRequests(filters: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{ docs: Record<string, unknown>[]; total: number; page: number; limit: number }> {
    const { status, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};
    if (status) query.status = status;

    const [rawDocs, total] = await Promise.all([
      this.CustomRequest.find(query)
        .populate(CATEGORY_POPULATE)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.CustomRequest.countDocuments(query),
    ]);

    // Attach user info
    const userIds = [...new Set(rawDocs.map((d) => d.userId))];
    const userProfiles = await this.UserProfile.find({ userId: { $in: userIds } })
      .select('userId firstName lastName name')
      .lean();
    const userMap = new Map(userProfiles.map((u) => [u.userId, u]));

    const docs = rawDocs.map((doc) => ({
      ...doc,
      userId: userMap.get(doc.userId) || { _id: doc.userId, name: 'Unknown User' },
    }));

    return { docs, total, page, limit };
  }

  // ── Admin: Stats ────────────────────────────────────────────
  async adminGetStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [total, pending, approved, confirmed, rejected, cancelled, newThisMonth] =
      await Promise.all([
        this.CustomRequest.countDocuments(),
        this.CustomRequest.countDocuments({ status: CustomRequestStatus.PENDING }),
        this.CustomRequest.countDocuments({ status: CustomRequestStatus.APPROVED }),
        this.CustomRequest.countDocuments({ status: CustomRequestStatus.CONFIRMED }),
        this.CustomRequest.countDocuments({ status: CustomRequestStatus.REJECTED }),
        this.CustomRequest.countDocuments({ status: CustomRequestStatus.CANCELLED }),
        this.CustomRequest.countDocuments({ createdAt: { $gte: startOfMonth } }),
      ]);

    return { total, pending, approved, confirmed, rejected, cancelled, newThisMonth };
  }

  // ── Admin: Approve custom request ───────────────────────────
  async adminApprove(id: string, adminId: string) {
    const request = await this.CustomRequest.findById(id);
    if (!request) throw ApiException.notFound('Custom request not found');

    if (request.status !== CustomRequestStatus.PENDING) {
      throw ApiException.badRequest(`Cannot approve a request that is ${request.status}`);
    }

    request.set({ status: CustomRequestStatus.APPROVED });
    await request.save();

    this.logger.log({ requestRef: request.requestRef, adminId }, 'Custom request approved by admin');

    // Fire-and-forget: notify the request owner that their request is live.
    const userProfile = await this.UserProfile.findOne({ userId: request.userId })
      .select('firstName lastName email')
      .lean();
    const recipientName = userProfile
      ? `${userProfile.firstName ?? ''} ${userProfile.lastName ?? ''}`.trim() || 'there'
      : 'there';
    this.notifications.publishNotification({
      type: NotificationEvent.CUSTOM_REQUEST_APPROVED,
      recipientId: request.userId,
      recipient: userProfile?.email ? { email: userProfile.email, name: recipientName } : undefined,
      data: {
        recipientName,
        requestRef: request.requestRef,
        requestTitle: request.title,
        requestUrl: `${this.clientUrl()}/user/dashboard/customise-service`,
      },
      idempotencyKey: `custom-request-approved:${request._id}`,
      groupKey: `custom-request:${request._id}`,
    });

    return request;
  }

  // ── Admin: Reject custom request ────────────────────────────
  async adminReject(id: string, adminId: string, reason?: string) {
    const request = await this.CustomRequest.findById(id);
    if (!request) throw ApiException.notFound('Custom request not found');

    if (request.status !== CustomRequestStatus.PENDING) {
      throw ApiException.badRequest(`Cannot reject a request that is ${request.status}`);
    }

    request.set({
      status: CustomRequestStatus.REJECTED,
      rejectionReason: reason || null,
    });
    await request.save();

    this.logger.log({ requestRef: request.requestRef, adminId }, 'Custom request rejected by admin');

    // Fire-and-forget: notify the request owner that their request was rejected.
    const userProfile = await this.UserProfile.findOne({ userId: request.userId })
      .select('firstName lastName email')
      .lean();
    const recipientName = userProfile
      ? `${userProfile.firstName ?? ''} ${userProfile.lastName ?? ''}`.trim() || 'there'
      : 'there';
    this.notifications.publishNotification({
      type: NotificationEvent.CUSTOM_REQUEST_REJECTED,
      recipientId: request.userId,
      recipient: userProfile?.email ? { email: userProfile.email, name: recipientName } : undefined,
      data: {
        recipientName,
        requestRef: request.requestRef,
        requestTitle: request.title,
        reason: reason || 'No reason provided',
        requestUrl: `${this.clientUrl()}/user/dashboard/customise-service`,
      },
      idempotencyKey: `custom-request-rejected:${request._id}`,
      groupKey: `custom-request:${request._id}`,
    });

    return request;
  }
}
