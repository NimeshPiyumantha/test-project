/**
 * Ported from `sago-mente-backend/src/modules/service/service.service.ts`.
 * Logic copied VERBATIM. Seams:
 *   - `ApiError` → `ApiException`.
 *   - `ServiceListing` default-export model → the injected `ServiceListing` model.
 *   - `Provider` / `UserProfile` models → injected (both modules are ported).
 *   - `Category` model → injected (the category module is ported; the model is
 *     re-registered by name for `.findById` existence checks — `.populate`
 *     resolves the ref globally on the shared connection).
 *   - `BlockedDate` (calendar) model → injected (the calendar module is ported).
 *   - `convertAmountToLkr` / `getCurrencyRatesSnapshot` → the exported pure fn +
 *     the injected `CurrencyService`.
 *   - `deleteStoredFile` → `FileStorageService.deleteStoredFile` (files building block).
 *   - The `Booking` model is NOT ported yet → BOOKING SEAM: the raw `bookings`
 *     collection is queried/updated through the injected mongoose `Connection`.
 *     `BookingStatus` / `PaymentStatus` enums are ported inline (mirror booking.model.ts).
 *   - The `Payment` model is NOT ported yet → PAYMENT SEAM: the raw `payments`
 *     collection is read/updated through the `Connection`. `PaymentStatusEnum` and the
 *     refund-review enums are ported inline (mirror payment.model.ts).
 *   - `openProviderInitiatedRefundReview` (payment.service, unported) → reproduced
 *     as a private method against the raw `payments` collection. It is only ever
 *     called from service deletion with `(bookingId, reason)` (no decision), so the
 *     `provider-location`/decision branch of the original is unreachable here and the
 *     PENDING_PROVIDER path is preserved verbatim. See blockers.
 *   - `canViewerSeeTest` (utils/viewer-test-access) → reproduced as a method using
 *     the injected Provider + UserProfile models.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import mongoose from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import type { AuthUser } from '../../../common/auth/session.types';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import { Category } from '../../category/domain/category.schema';
import { BLOCKED_DATE_MODEL } from '../../calendar/domain/blocked-date.schema';
import {
  CurrencyService,
  convertAmountToLkr,
  type CurrencyRatesSnapshot,
} from '../../currency/application/currency.service';
import { FileStorageService } from '../../files/file-storage.service';
import {
  SERVICE_LISTING_MODEL,
  type IServiceListing,
} from '../domain/service-listing.schema';
import { ServiceListingFilters } from '../service.types';

// ── Booking enums (BOOKING SEAM — mirror `booking/booking.model.ts`) ──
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

// ── Payment enums (PAYMENT SEAM — mirror `payment/payment.model.ts`) ──
enum PaymentStatusEnum {
  PAID = 'paid',
  REFUNDED = 'refunded',
}
enum RefundRequestStatus {
  PENDING_PROVIDER = 'pending_provider',
  PENDING_ADMIN = 'pending_admin',
  APPROVED = 'approved',
}
enum RefundFlowOwner {
  USER = 'user',
  PROVIDER = 'provider',
}

const SERVICE_DELETION_CANCELLATION_REASON =
  'This booking was cancelled because the service is no longer available.';

type ServicePricingFields = {
  priceLkr: number | null;
  exchangeRateToLkr: number | null;
  exchangeRateUpdatedAt: string | null;
};

type ServiceListSort = NonNullable<ServiceListingFilters['sort']>;

function toOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : undefined;
}

function toPositiveInt(value: unknown, fallback: number, max?: number): number {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;

  const intValue = Math.trunc(numberValue);
  if (intValue < 1) return fallback;

  return max ? Math.min(intValue, max) : intValue;
}

function toComparableDate(value: unknown): number {
  const date = value instanceof Date ? value : new Date(String(value));
  const time = date.getTime();
  return Number.isNaN(time) ? 0 : time;
}

function withServicePricing<T extends { price: number; currency: string }>(
  doc: T,
  snapshot: CurrencyRatesSnapshot,
): T & ServicePricingFields {
  const pricing = convertAmountToLkr(doc.price, doc.currency, snapshot);
  return {
    ...doc,
    priceLkr: pricing.amountLkr,
    exchangeRateToLkr: pricing.exchangeRateToLkr,
    exchangeRateUpdatedAt: pricing.exchangeRateUpdatedAt,
  };
}

function applyLkrPriceFilter<T extends { priceLkr: number | null }>(
  docs: T[],
  minPrice?: number,
  maxPrice?: number,
) {
  if (minPrice === undefined && maxPrice === undefined) return docs;

  return docs.filter((doc) => {
    if (!Number.isFinite(doc.priceLkr)) return false;
    if (minPrice !== undefined && (doc.priceLkr as number) < minPrice) return false;
    if (maxPrice !== undefined && (doc.priceLkr as number) > maxPrice) return false;
    return true;
  });
}

function sortServices<
  T extends { subject?: string; createdAt?: string | Date; priceLkr: number | null },
>(docs: T[], sort: ServiceListSort = 'relevance') {
  const sorted = [...docs];

  switch (sort) {
    case 'price_asc':
      sorted.sort((a, b) => {
        const left = Number.isFinite(a.priceLkr)
          ? (a.priceLkr as number)
          : Number.POSITIVE_INFINITY;
        const right = Number.isFinite(b.priceLkr)
          ? (b.priceLkr as number)
          : Number.POSITIVE_INFINITY;
        return left - right;
      });
      return sorted;
    case 'price_desc':
      sorted.sort((a, b) => {
        const left = Number.isFinite(a.priceLkr)
          ? (a.priceLkr as number)
          : Number.NEGATIVE_INFINITY;
        const right = Number.isFinite(b.priceLkr)
          ? (b.priceLkr as number)
          : Number.NEGATIVE_INFINITY;
        return right - left;
      });
      return sorted;
    case 'name_asc':
      sorted.sort((a, b) => String(a.subject ?? '').localeCompare(String(b.subject ?? '')));
      return sorted;
    case 'relevance':
    default:
      sorted.sort((a, b) => toComparableDate(b.createdAt) - toComparableDate(a.createdAt));
      return sorted;
  }
}

/**
 * Visibility context for the public browse/detail endpoints.
 * `canSeeTest` is true for admins and test users; everyone else (incl. anon)
 * never sees test-provider services.
 */
export interface ServiceViewerContext {
  canSeeTest?: boolean;
  /** Admins keep full provider visibility (name); everyone else sees the
   *  membership number instead (change-req 7.2). */
  isAdmin?: boolean;
}

@Injectable()
export class ServiceService {
  constructor(
    @InjectModel(SERVICE_LISTING_MODEL)
    private readonly model: Model<IServiceListing>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userProfileModel: Model<UserProfileDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<any>,
    @InjectModel(BLOCKED_DATE_MODEL)
    private readonly blockedDateModel: Model<any>,
    @InjectConnection() private readonly connection: Connection,
    private readonly currency: CurrencyService,
    private readonly files: FileStorageService,
  ) {}

  /**
   * Resolve a Better Auth user ID → Provider `_id` (ported from the controller's
   * `resolveProviderId` helper). Throws `Provider profile not found` (404) when
   * the caller has no provider profile.
   */
  async resolveProviderId(userId: string): Promise<string> {
    const provider = await this.providerModel
      .findOne({ userId })
      .select('_id')
      .lean();
    if (!provider) throw ApiException.notFound('Provider profile not found');
    return provider._id.toString();
  }

  // ── Currency enrichment ─────────────────────────────────
  private async enrichServiceDoc<T extends { price: number; currency: string }>(doc: T) {
    const snapshot = await this.currency.getCurrencyRatesSnapshot();
    return withServicePricing(doc, snapshot);
  }

  private async enrichServiceDocs<T extends { price: number; currency: string }>(docs: T[]) {
    if (!docs.length) return [] as Array<T & ServicePricingFields>;
    const snapshot = await this.currency.getCurrencyRatesSnapshot();
    return docs.map((doc) => withServicePricing(doc, snapshot));
  }

  private async cleanupServiceFiles(service: IServiceListing) {
    await Promise.all([
      service.coverImage
        ? this.files.deleteStoredFile(service.coverImage.storedName)
        : Promise.resolve(),
      service.brochure
        ? this.files.deleteStoredFile(service.brochure.storedName)
        : Promise.resolve(),
    ]);
  }

  // ── PAYMENT SEAM: openProviderInitiatedRefundReview ─────
  // Reproduced from payment.service (unported). Only the (bookingId, reason)
  // call path is exercised from service deletion — no decision is ever passed,
  // so the PENDING_PROVIDER branch is preserved verbatim over the raw
  // `payments` collection.
  private async openProviderInitiatedRefundReview(
    bookingId: mongoose.Types.ObjectId,
    reason: string,
  ) {
    const payments = this.connection.collection('payments');
    const payment = await payments
      .find({
        bookingId,
        status: { $in: [PaymentStatusEnum.PAID, PaymentStatusEnum.REFUNDED] },
      })
      .sort({ createdAt: -1 })
      .limit(1)
      .next();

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
    if (!trimmedReason) {
      throw ApiException.badRequest('Refund review reason is required.');
    }

    const update = {
      refundRequestStatus: RefundRequestStatus.PENDING_PROVIDER,
      refundFlowOwner: RefundFlowOwner.PROVIDER,
      refundRequestedAt: payment.refundRequestedAt ?? new Date(),
      refundReason: trimmedReason,
      providerRefundDecision: null,
      providerRefundDecisionAt: null,
      providerRefundResponseNote: null,
      refundReviewedBy: null,
      refundReviewedAt: null,
      refundRejectionReason: null,
    };

    await payments.updateOne({ _id: payment._id }, { $set: update });

    return {
      status: 'pending_provider' as const,
      paymentId: payment._id.toString(),
      paymentRef: payment.paymentRef,
    };
  }

  private async resolvePaidRefundBookingIds(
    bookings: Array<{
      _id: mongoose.Types.ObjectId;
      paymentStatus?: PaymentStatus | string | null;
    }>,
  ) {
    const bookingIds = bookings.map((booking) => booking._id);
    if (!bookingIds.length) return [];

    const paidBookingIds = new Set(
      bookings
        .filter((booking) => booking.paymentStatus === PaymentStatus.PAID)
        .map((booking) => booking._id.toString()),
    );
    const paidPaymentBookingIds = await this.connection
      .collection('payments')
      .distinct('bookingId', {
        bookingId: { $in: bookingIds },
        status: PaymentStatusEnum.PAID,
      });

    for (const bookingId of paidPaymentBookingIds) {
      paidBookingIds.add(bookingId.toString());
    }

    return bookingIds.filter((bookingId) => paidBookingIds.has(bookingId.toString()));
  }

  private async snapshotDeletedServiceOnBookings(
    service: IServiceListing,
    deletionReason: string,
  ) {
    const serviceId = service._id as mongoose.Types.ObjectId;
    const deletedAt = new Date();
    const bookings = this.connection.collection('bookings');
    const activeBookings = (await bookings
      .find({
        serviceId,
        status: { $in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
      })
      .project({ _id: 1, status: 1, paymentStatus: 1, bookingRef: 1 })
      .toArray()) as Array<{
      _id: mongoose.Types.ObjectId;
      status?: string;
      paymentStatus?: string;
      bookingRef?: string;
    }>;

    const bookingIds = activeBookings.map((booking) => booking._id);
    const confirmedBookingIds = activeBookings
      .filter((booking) => booking.status === BookingStatus.CONFIRMED)
      .map((booking) => booking._id);
    const paidBookingIds = await this.resolvePaidRefundBookingIds(activeBookings);

    if (paidBookingIds.length) {
      for (const bookingId of paidBookingIds) {
        await this.openProviderInitiatedRefundReview(
          bookingId,
          `Service deleted: ${deletionReason}`,
        );
      }
    }

    if (confirmedBookingIds.length) {
      await this.blockedDateModel.deleteMany({
        bookingId: { $in: confirmedBookingIds },
        isAutoBlocked: true,
      });
    }

    await bookings.updateMany(
      { serviceId },
      {
        $set: {
          serviceDeletionReason: deletionReason,
          serviceDeletedAt: deletedAt,
          serviceDeletedTitle: service.subject,
          updatedAt: deletedAt,
        },
      },
    );

    if (bookingIds.length) {
      await bookings.updateMany(
        { _id: { $in: bookingIds } },
        {
          $set: {
            status: BookingStatus.CANCELLED,
            cancellationReason: SERVICE_DELETION_CANCELLATION_REASON,
            cancelledAt: deletedAt,
            updatedAt: deletedAt,
          },
        },
      );
    }
  }

  /**
   * Whether the current viewer may see test-provider content. Ported from
   * `utils/viewer-test-access.ts`. True for admins, test users, and test
   * providers (their own listings must not 404 for them); false for everyone
   * else including anonymous visitors.
   */
  async canViewerSeeTest(
    authUser?: { id: string; role?: string } | null,
  ): Promise<boolean> {
    if (!authUser) return false;
    if ((authUser.role ?? 'user') === 'admin') return true;

    const profile = await this.userProfileModel
      .findOne({ userId: authUser.id })
      .select('isTestUser')
      .lean();
    if ((profile as { isTestUser?: boolean } | null)?.isTestUser) return true;

    const provider = await this.providerModel
      .findOne({ userId: authUser.id })
      .select('isTestProvider')
      .lean();
    return !!(provider as { isTestProvider?: boolean } | null)?.isTestProvider;
  }

  async getDeleteRefundImpact(id: string, providerId: string) {
    const service = await this.model.findById(id).select('_id providerId').lean();
    if (!service) throw ApiException.notFound('Service listing not found');

    if (service.providerId.toString() !== providerId) {
      throw ApiException.forbidden('You can only inspect your own service listings');
    }

    const activeBookings = (await this.connection
      .collection('bookings')
      .find({
        serviceId: service._id,
        status: { $in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
      })
      .project({ _id: 1, paymentStatus: 1 })
      .toArray()) as Array<{
      _id: mongoose.Types.ObjectId;
      paymentStatus?: string;
    }>;
    const paidBookingIds = await this.resolvePaidRefundBookingIds(activeBookings);

    return {
      paidBookingCount: paidBookingIds.length,
      hasPaidBookings: paidBookingIds.length > 0,
    };
  }

  async createService(providerId: string, data: Partial<IServiceListing>) {
    const parentCategory = await this.categoryModel.findById(data.parentCategoryId);
    if (!parentCategory) {
      throw ApiException.badRequest('Parent category not found');
    }

    if (data.subCategoryId) {
      const subCategory = await this.categoryModel.findById(data.subCategoryId);
      if (!subCategory) {
        throw ApiException.badRequest('Sub category not found');
      }
    }

    // Denormalize the provider's test flag so visibility can be filtered without
    // a join (see ServiceListing.isTestProvider).
    const provider = await this.providerModel
      .findById(providerId)
      .select('isTestProvider')
      .lean();
    const service = await this.model.create({
      ...data,
      providerId,
      isTestProvider: !!(provider as { isTestProvider?: boolean } | null)?.isTestProvider,
    });
    return this.enrichServiceDoc(service.toObject());
  }

  async listServices(
    filters: ServiceListingFilters,
    viewer: ServiceViewerContext = {},
  ): Promise<{ docs: unknown[]; total: number; page: number; limit: number }> {
    const {
      status,
      serviceType,
      parentCategoryId,
      subCategoryId,
      deliveryMethod,
      deliveryLocation,
      language,
      minExperience,
      providerId,
      search,
      minPrice,
      maxPrice,
      sort = 'relevance',
      page = 1,
      limit = 10,
    } = filters;
    const pageNumber = toPositiveInt(page, 1);
    const limitNumber = toPositiveInt(limit, 10, 100);
    const minPriceNumber = toOptionalNumber(minPrice);
    const maxPriceNumber = toOptionalNumber(maxPrice);
    const minExperienceNumber = toOptionalNumber(minExperience);

    const query: Record<string, unknown> = {};

    if (status) query.status = status;
    if (serviceType) query.serviceType = serviceType;
    if (parentCategoryId) query.parentCategoryId = new mongoose.Types.ObjectId(parentCategoryId);
    if (subCategoryId) query.subCategoryId = new mongoose.Types.ObjectId(subCategoryId);
    if (deliveryMethod) query.deliveryMethod = deliveryMethod;
    if (deliveryLocation === 'local') query['deliveryLocations.local'] = true;
    if (deliveryLocation === 'international') {
      query['deliveryLocations.international'] = true;
    }
    // Language filter — accepts a comma-separated string or an array. Matches a
    // service whose `deliveryLanguages` array contains ANY of the given values.
    const languages = (Array.isArray(language) ? language : language ? language.split(',') : [])
      .map((l) => l.trim())
      .filter(Boolean);
    if (languages.length > 0) query.deliveryLanguages = { $in: languages };
    if (providerId) query.providerId = new mongoose.Types.ObjectId(providerId);

    // Provider years-of-experience filter — keep only services whose provider has
    // at least `minExperience` years. Resolved to a providerId set so it composes
    // with the existing query (and any explicit providerId filter).
    if (minExperienceNumber !== undefined) {
      const experiencedProviders = await this.providerModel
        .find({
          yearsOfCareerExperience: { $gte: minExperienceNumber },
        })
        .select('_id')
        .lean();
      const allowedIds = experiencedProviders.map((p) => p._id);
      if (query.providerId instanceof mongoose.Types.ObjectId) {
        const explicit = query.providerId;
        query.providerId = allowedIds.some((id) => id.equals(explicit))
          ? explicit
          : { $in: [] as mongoose.Types.ObjectId[] };
      } else {
        query.providerId = { $in: allowedIds };
      }
    }

    // Hide test-provider services from everyone except admins/test users.
    if (!viewer.canSeeTest) query.isTestProvider = { $ne: true };

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      query.$or = [
        { subject: { $regex: regex } },
        { description: { $regex: regex } },
        { targetGroup: { $regex: regex } },
        { keywords: { $regex: regex } },
        { 'address.street': { $regex: regex } },
        { 'address.city': { $regex: regex } },
        { 'address.state': { $regex: regex } },
        { 'address.postalCode': { $regex: regex } },
        { 'address.country': { $regex: regex } },
        { serviceCountry: { $regex: regex } },
      ];
    }

    const skip = (pageNumber - 1) * limitNumber;
    const docs = await this.model
      .find(query)
      .populate('parentCategoryId', 'name')
      .populate('subCategoryId', 'name')
      .lean();

    const enrichedDocs = await this.enrichServiceDocs(docs);
    const filteredDocs = applyLkrPriceFilter(enrichedDocs, minPriceNumber, maxPriceNumber);
    const sortedDocs = sortServices(filteredDocs, sort);
    const paginatedDocs = sortedDocs.slice(skip, skip + limitNumber);

    // Attach each provider's membership number for card display — users see the
    // membership number, never the provider's name (change-req 7.2). One batch
    // lookup over just the current page; `providerId` shape is left untouched.
    const providerIdStrings = [
      ...new Set(
        paginatedDocs.map((d) => String((d as { providerId?: unknown }).providerId ?? '')),
      ),
    ].filter(Boolean);
    const providerMemberships = providerIdStrings.length
      ? await this.providerModel
          .find({ _id: { $in: providerIdStrings } })
          .select('membershipNo')
          .lean()
      : [];
    const membershipByProvider = new Map(
      providerMemberships.map((p) => [String(p._id), p.membershipNo ?? null]),
    );
    const docsWithMembership = paginatedDocs.map((d) => ({
      ...d,
      providerMembershipNo:
        membershipByProvider.get(String((d as { providerId?: unknown }).providerId ?? '')) ??
        null,
    }));

    return {
      docs: docsWithMembership,
      total: sortedDocs.length,
      page: pageNumber,
      limit: limitNumber,
    };
  }

  async getServiceById(id: string, viewer: ServiceViewerContext = {}) {
    const service = await this.model
      .findById(id)
      .populate('parentCategoryId', 'name')
      .populate('subCategoryId', 'name')
      .populate(
        'providerId',
        'firstName lastName profilePhoto membershipNo professionalSummary',
      )
      .lean();

    if (!service) {
      throw ApiException.notFound('Service listing not found');
    }

    // A test-provider service is invisible to normal users — 404 rather than leak it.
    if (service.isTestProvider && !viewer.canSeeTest) {
      throw ApiException.notFound('Service listing not found');
    }

    // Change-req 7.2: hide the provider's real name from non-admin viewers — the
    // client shows the membership number instead. Admins keep full visibility.
    const provider = service.providerId as
      | { firstName?: unknown; lastName?: unknown }
      | null
      | undefined;
    if (!viewer.isAdmin && provider && typeof provider === 'object') {
      provider.firstName = null;
      provider.lastName = null;
    }

    return this.enrichServiceDoc(service);
  }

  async updateService(
    id: string,
    providerId: string,
    data: Partial<IServiceListing>,
  ) {
    const service = await this.model.findById(id);
    if (!service) throw ApiException.notFound('Service listing not found');

    if (service.providerId.toString() !== providerId) {
      throw ApiException.forbidden('You can only update your own service listings');
    }

    if (data.parentCategoryId) {
      const parentCategory = await this.categoryModel.findById(data.parentCategoryId);
      if (!parentCategory) throw ApiException.badRequest('Parent category not found');
    }

    if (data.subCategoryId) {
      const subCategory = await this.categoryModel.findById(data.subCategoryId);
      if (!subCategory) throw ApiException.badRequest('Sub category not found');
    }

    if (data.coverImage && service.coverImage) {
      await this.files.deleteStoredFile(service.coverImage.storedName);
    }
    if (data.brochure && service.brochure) {
      await this.files.deleteStoredFile(service.brochure.storedName);
    }

    service.set(data);
    await service.save();
    return this.enrichServiceDoc(service.toObject());
  }

  async deleteService(id: string, providerId: string, deletionReason: string) {
    const service = await this.model.findById(id);
    if (!service) throw ApiException.notFound('Service listing not found');

    if (service.providerId.toString() !== providerId) {
      throw ApiException.forbidden('You can only delete your own service listings');
    }

    const reason = deletionReason.trim();
    if (!reason) throw ApiException.badRequest('Deletion reason is required');

    await this.snapshotDeletedServiceOnBookings(service, reason);
    await this.cleanupServiceFiles(service);
    await this.model.findByIdAndDelete(id);
  }

  async incrementClickCount(id: string) {
    const service = await this.model.findByIdAndUpdate(
      id,
      { $inc: { clickCount: 1 } },
      { new: true },
    );
    if (!service) throw ApiException.notFound('Service listing not found');
    return this.enrichServiceDoc(service.toObject());
  }

  async incrementBrochureDownload(id: string) {
    const service = await this.model.findByIdAndUpdate(
      id,
      { $inc: { brochureDownloadCount: 1 } },
      { new: true },
    );
    if (!service) throw ApiException.notFound('Service listing not found');
    return this.enrichServiceDoc(service.toObject());
  }

  async getServicesByProvider(providerId: string, page = 1, limit = 10) {
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      this.model
        .find({ providerId: new mongoose.Types.ObjectId(providerId) })
        .populate('parentCategoryId', 'name')
        .populate('subCategoryId', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.model.countDocuments({ providerId: new mongoose.Types.ObjectId(providerId) }),
    ]);

    return { docs: await this.enrichServiceDocs(docs), total, page, limit };
  }

  async adminDeleteService(id: string) {
    const service = await this.model.findById(id);
    if (!service) throw ApiException.notFound('Service listing not found');
    await this.snapshotDeletedServiceOnBookings(
      service,
      'This service post was deleted by an administrator.',
    );
    await this.cleanupServiceFiles(service);
    await this.model.findByIdAndDelete(id);
  }

  async adminUpdateStatus(id: string, status: string) {
    const service = await this.model.findById(id);
    if (!service) throw ApiException.notFound('Service listing not found');

    service.set({ status });
    await service.save();
    return this.enrichServiceDoc(service.toObject());
  }

  async getAdminStats() {
    const [byStatus, byType, total] = await Promise.all([
      this.model.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      this.model.aggregate([{ $group: { _id: '$priceType', count: { $sum: 1 } } }]),
      this.model.countDocuments(),
    ]);
    return { total, byType, byStatus };
  }

  async adminListAll(page = 1, limit = 20, status?: string) {
    const skip = (page - 1) * limit;
    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;

    const [docs, total] = await Promise.all([
      this.model.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      this.model.countDocuments(filter),
    ]);
    return { docs: await this.enrichServiceDocs(docs), total, page, limit };
  }
}
