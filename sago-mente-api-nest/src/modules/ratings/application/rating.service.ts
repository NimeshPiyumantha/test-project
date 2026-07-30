/**
 * Ported from `sago-mente-backend/src/modules/ratings/rating.service.ts`.
 * Logic is copied verbatim; the seams are:
 *   - `ApiError`             → `ApiException`
 *   - `Rating.<static>`      → the injected `ratingModel`
 *   - `Provider` / `UserProfile` (ported)  → injected models
 *   - `ServiceListing` / `Booking` (NOT ported yet) → raw collections
 *     `servicelistings` / `bookings` via the injected Connection. Because raw
 *     collections have no `.populate()`, every source `.populate()` is replaced
 *     by an explicit manual join that reproduces the same populated shape.
 *   - `BookingStatus.DELIVERED/COMPLETED` → inlined string constants
 *     `'delivered'`/`'completed'` (the enum values, frozen).
 *   - `publishNotification` / `NotificationEvent` → NotificationPublisherService.
 *   - `import("../incentive/incentive.triggers")` → injected
 *     IncentiveTriggersService (the incentive module IS ported). The awarding is
 *     kept best-effort inside the same swallowing try/catch, so it never affects
 *     the rating-creation response bytes.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { IncentiveTriggersService } from '../../incentive/application/incentive-triggers.service';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import { RATING_MODEL, type RatingDocument } from '../domain/rating.schema';
import type { ICreateRating, IUpdateRating } from '../rating.types';

// Inlined BookingStatus.DELIVERED / COMPLETED values (enum frozen).
const REVIEWABLE_BOOKING_STATUSES = ['delivered', 'completed'];
const REVIEWABLE_BOOKING_STATUS_MESSAGE =
  'Only delivered or completed bookings can be reviewed';

function isDuplicateKeyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function getEntityId(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && '_id' in value) {
    return String((value as { _id?: unknown })._id ?? '');
  }
  return String(value);
}

function getEntityName(value: unknown, fallback: string): string {
  if (!value || typeof value !== 'object') return fallback;
  const row = value as {
    firstName?: string;
    lastName?: string;
    subject?: string;
    title?: string;
    name?: string;
  };
  const fullName = [row.firstName, row.lastName].filter(Boolean).join(' ').trim();
  return fullName || row.subject || row.title || row.name || fallback;
}

function getBookingDate(value: unknown): Date | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as { requestedDate?: Date | null };
  return row.requestedDate ?? null;
}

function getBookingCompletedAt(value: unknown): Date | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as { completedAt?: Date | null; deliveredAt?: Date | null };
  return row.completedAt ?? row.deliveredAt ?? null;
}

@Injectable()
export class RatingService {
  constructor(
    @InjectModel(RATING_MODEL)
    private readonly ratingModel: Model<RatingDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly notifications: NotificationPublisherService,
    private readonly incentiveTriggers: IncentiveTriggersService,
  ) {}

  // Loosely-typed raw-collection accessor for the not-yet-ported models
  // (ServiceListing / Booking) and the better-auth `user` collection. Raw
  // collections have no schema types, so results are `any` — the manual joins
  // shape them back to the frozen response.
  private col(name: string): {
    findOne(filter: unknown, options?: unknown): Promise<any>;
    find(
      filter: unknown,
      options?: unknown,
    ): {
      toArray(): Promise<any[]>;
      sort(spec: unknown): { toArray(): Promise<any[]> };
    };
  } {
    return this.connection.collection(name) as never;
  }

  // SEAM: ServiceListing model not ported — raw collection `servicelistings`.
  private services() {
    return this.col('servicelistings');
  }

  // SEAM: Booking model not ported — raw collection `bookings`.
  private bookings() {
    return this.col('bookings');
  }

  /**
   * Ported from `rating.controller.ts::resolveAuthProviderId` — moved into the
   * service because it needs the Provider model. Message frozen.
   */
  async resolveAuthProviderId(userId: string): Promise<string> {
    const provider = await this.providerModel
      .findOne({ userId })
      .select('_id')
      .lean();
    if (!provider?._id) {
      throw ApiException.notFound('Provider profile not found');
    }
    return String(provider._id);
  }

  // Create a standalone service review (not tied to any booking).
  private async createServiceReview(userId: string, data: ICreateRating) {
    if (!data.service) {
      throw ApiException.badRequest('Service is required to review');
    }
    if (!Types.ObjectId.isValid(data.service)) {
      throw ApiException.badRequest('Invalid service');
    }

    const service = await this.services().findOne(
      { _id: new Types.ObjectId(data.service) },
      { projection: { _id: 1, providerId: 1 } },
    );
    if (!service) {
      throw ApiException.notFound('Service not found');
    }

    // Provider is authoritative from the service listing; fall back to the
    // supplied value only when the listing has none (legacy data).
    const providerId =
      service.providerId ??
      (data.provider && Types.ObjectId.isValid(data.provider)
        ? new Types.ObjectId(data.provider)
        : null);

    const rating = await this.ratingModel.create({
      service: service._id,
      user: userId,
      provider: providerId,
      bookingId: null,
      rating: data.rating,
      comment: data.comment,
      reviewSource: 'service',
    });

    await this.notifyProviderAboutRating({
      providerId,
      serviceId: service._id.toString(),
      rating,
      userId,
      ratingValue: data.rating,
      comment: data.comment,
    });

    return rating;
  }

  // Create a rating — either a standalone service review or one tied to a
  // delivered/completed booking.
  async createRating(userId: string, data: ICreateRating) {
    if (!data.bookingId) {
      return this.createServiceReview(userId, data);
    }
    if (!Types.ObjectId.isValid(data.bookingId)) {
      throw ApiException.badRequest('Invalid booking');
    }

    const booking = await this.bookings().findOne(
      { _id: new Types.ObjectId(data.bookingId) },
      {
        projection: {
          userId: 1,
          serviceId: 1,
          providerId: 1,
          status: 1,
          completedAt: 1,
          deliveredAt: 1,
          requestedDate: 1,
        },
      },
    );

    if (!booking) {
      throw ApiException.notFound('Booking not found');
    }
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only review your own booking');
    }
    if (!REVIEWABLE_BOOKING_STATUSES.includes(booking.status)) {
      throw ApiException.badRequest(REVIEWABLE_BOOKING_STATUS_MESSAGE);
    }
    if (!booking.serviceId) {
      throw ApiException.badRequest('Booking has no associated service');
    }
    // `service` is optional for booking reviews; when supplied it must match.
    if (data.service && booking.serviceId.toString() !== data.service) {
      throw ApiException.badRequest('Booking does not match this service');
    }

    const exists = await this.ratingModel.findOne({
      bookingId: data.bookingId,
    });

    if (exists) {
      throw ApiException.badRequest('You already reviewed this booking');
    }

    const serviceRatings = await this.ratingModel
      .find({
        user: userId,
        service: booking.serviceId,
      })
      .select('_id service bookingId reviewSource')
      .sort({ createdAt: 1 })
      .lean();
    const legacyBookingIds = await this.resolveLegacyRatingBookingIds(
      userId,
      serviceRatings,
    );
    if ([...legacyBookingIds.values()].includes(data.bookingId)) {
      throw ApiException.badRequest('You already reviewed this booking');
    }

    let rating;
    try {
      rating = await this.ratingModel.create({
        ...data,
        service: booking.serviceId,
        user: userId,
        provider: booking.providerId,
        bookingId: booking._id,
        bookingCompletedAt: booking.completedAt ?? booking.deliveredAt ?? null,
        reviewSource: 'booking',
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw ApiException.conflict('You already reviewed this booking');
      }
      throw error;
    }

    await this.notifyProviderAboutRating({
      providerId: booking.providerId,
      serviceId: booking.serviceId.toString(),
      rating,
      userId,
      ratingValue: data.rating,
      comment: data.comment,
    });

    return rating;
  }

  private async notifyProviderAboutRating({
    providerId,
    serviceId,
    serviceName,
    rating,
    userId,
    ratingValue,
    comment,
  }: {
    providerId: unknown;
    serviceId: string;
    serviceName?: string;
    rating: { _id: unknown };
    userId: string;
    ratingValue?: number;
    comment?: string;
  }) {
    if (providerId) {
      const providerDoc = await this.providerModel
        .findById(providerId as string)
        .select('firstName lastName email userId')
        .lean();
      const service = serviceName
        ? null
        : await this.services().findOne(
            { _id: new Types.ObjectId(serviceId) },
            { projection: { subject: 1 } },
          );
      if (providerDoc) {
        this.notifications.publishNotification({
          type: NotificationEvent.RATING_RECEIVED,
          recipientId: providerDoc.userId,
          recipient: {
            email: providerDoc.email,
            name: `${providerDoc.firstName} ${providerDoc.lastName}`,
          },
          data: {
            serviceName: serviceName ?? service?.subject ?? 'Service',
            serviceId: String(serviceId),
            ratingId: String(rating._id),
            rating: ratingValue,
            comment: comment ?? '',
          },
          idempotencyKey: `rating-received:${rating._id}`,
        });

        // Award incentive points for review + 5-star bonus. Source dynamically
        // imports ../incentive/incentive.triggers; here the ported
        // IncentiveTriggersService is injected. Kept best-effort inside the
        // swallowing try/catch so the rating-creation response is unaffected.
        try {
          await this.incentiveTriggers.awardReviewPoints(
            userId,
            String(rating._id),
          );
          if (ratingValue === 5) {
            await this.incentiveTriggers.awardFiveStarRatingPoints(
              providerDoc.userId,
              String(rating._id),
            );
          }
        } catch {
          // Non-critical — don't fail the rating creation
        }
      }
    }
  }

  async getBookingReviewEligibility(userId: string, bookingId: string) {
    if (!Types.ObjectId.isValid(bookingId)) {
      throw ApiException.badRequest('Invalid booking');
    }

    const booking = await this.bookings().findOne(
      { _id: new Types.ObjectId(bookingId) },
      {
        projection: {
          _id: 1,
          userId: 1,
          serviceId: 1,
          providerId: 1,
          status: 1,
          requestedDate: 1,
          completedAt: 1,
          deliveredAt: 1,
        },
      },
    );

    if (!booking) {
      throw ApiException.notFound('Booking not found');
    }
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only review your own booking');
    }

    // Manual populate: serviceId → { _id, subject, title }, providerId →
    // { _id, firstName, lastName } (mirrors the source `.populate()` calls).
    const [svc, prov] = await Promise.all([
      booking.serviceId
        ? this.services().findOne(
            { _id: booking.serviceId },
            { projection: { subject: 1, title: 1 } },
          )
        : Promise.resolve(null),
      booking.providerId
        ? this.providerModel
            .findById(booking.providerId)
            .select('firstName lastName')
            .lean()
        : Promise.resolve(null),
    ]);
    booking.serviceId = svc ?? null;
    booking.providerId = prov ?? null;

    const existingReview = await this.ratingModel
      .findOne({ bookingId })
      .select('_id bookingId rating comment createdAt updatedAt')
      .lean();

    const isCompleted = REVIEWABLE_BOOKING_STATUSES.includes(booking.status);
    return {
      eligible: isCompleted && !existingReview,
      reason: existingReview
        ? 'already_reviewed'
        : isCompleted
          ? null
          : 'booking_not_completed',
      message: existingReview
        ? 'You already reviewed this booking'
        : isCompleted
          ? 'This booking can be reviewed'
          : REVIEWABLE_BOOKING_STATUS_MESSAGE,
      booking,
      existingReview,
    };
  }

  // Get visible ratings with optional filtering by service and provider IDs.
  async getRatings({
    serviceId,
    providerId,
  }: {
    serviceId?: string;
    providerId?: string;
  } = {}): Promise<any> {
    const filter: Record<string, unknown> = { isVisible: true };
    if (serviceId) filter.service = serviceId;
    if (providerId) filter.provider = providerId;

    const ratings = await this.ratingModel
      .find(filter)
      .sort({ createdAt: -1 })
      .lean();
    if (ratings.length === 0) return ratings;

    // rating.user stores the Better Auth user ObjectId; UserProfile.userId is
    // the matching string — join manually since no Mongoose User model exists.
    const userIds = [...new Set(ratings.map((r) => r.user.toString()))];
    const serviceIds = [...new Set(ratings.map((r) => r.service.toString()))];
    const bookingIds = [
      ...new Set(
        ratings
          .map((r) => (r.bookingId ? r.bookingId.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const [profiles, services, bookings] = await Promise.all([
      this.userModel
        .find({ userId: { $in: userIds } })
        .select('userId firstName lastName profilePhoto')
        .lean(),
      this.services()
        .find(
          { _id: { $in: serviceIds.map((id) => new Types.ObjectId(id)) } },
          { projection: { _id: 1, subject: 1 } },
        )
        .toArray(),
      bookingIds.length
        ? this.bookings()
            .find(
              { _id: { $in: bookingIds.map((id) => new Types.ObjectId(id)) } },
              {
                projection: {
                  _id: 1,
                  requestedDate: 1,
                  completedAt: 1,
                  deliveredAt: 1,
                  bookingRef: 1,
                },
              },
            )
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
    ]);

    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const serviceMap = new Map(
      services.map((s) => [s._id.toString(), s]),
    );
    const bookingMap = new Map(
      bookings.map((b) => [b._id.toString(), b]),
    );

    return ratings.map((r) => {
      const profile = profileMap.get(r.user.toString());
      const service = serviceMap.get(r.service.toString());
      const booking = r.bookingId ? bookingMap.get(r.bookingId.toString()) : null;
      return {
        ...r,
        bookingId: booking
          ? {
              _id: booking._id,
              bookingRef: booking.bookingRef,
              requestedDate: booking.requestedDate,
              completedAt: booking.completedAt,
              deliveredAt: booking.deliveredAt,
            }
          : r.bookingId,
        user: profile
          ? {
              _id: r.user,
              firstName: profile.firstName,
              lastName: profile.lastName,
              profilePhoto: profile.profilePhoto ?? null,
            }
          : r.user,
        service: service
          ? {
              _id: service._id,
              subject: service.subject,
            }
          : r.service,
      };
    });
  }

  // Return all ratings submitted by a specific user (keyed data for frontend pre-population).
  async getMyRatings(userId: string) {
    const ratings = await this.ratingModel
      .find({ user: userId })
      .select(
        '_id service provider bookingId rating comment providerResponse bookingCompletedAt reviewSource createdAt updatedAt',
      )
      .sort({ createdAt: -1 })
      .lean();

    // Manual populate (source used .populate on service/provider/bookingId):
    //   service   → { _id, subject, title }
    //   provider  → { _id, firstName, lastName }
    //   bookingId → { _id, requestedDate, completedAt, deliveredAt, bookingRef }
    const svcIds = [
      ...new Set(
        ratings
          .map((r) => (r.service ? r.service.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const provIds = [
      ...new Set(
        ratings
          .map((r) => (r.provider ? r.provider.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const bkIds = [
      ...new Set(
        ratings
          .map((r) => (r.bookingId ? r.bookingId.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const [svcs, provs, bks] = await Promise.all([
      svcIds.length
        ? this.services()
            .find(
              { _id: { $in: svcIds.map((id) => new Types.ObjectId(id)) } },
              { projection: { _id: 1, subject: 1, title: 1 } },
            )
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
      provIds.length
        ? this.providerModel
            .find({ _id: { $in: provIds.map((id) => new Types.ObjectId(id)) } })
            .select('firstName lastName')
            .lean()
        : Promise.resolve([] as Array<Record<string, unknown>>),
      bkIds.length
        ? this.bookings()
            .find(
              { _id: { $in: bkIds.map((id) => new Types.ObjectId(id)) } },
              {
                projection: {
                  _id: 1,
                  requestedDate: 1,
                  completedAt: 1,
                  deliveredAt: 1,
                  bookingRef: 1,
                },
              },
            )
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
    ]);
    const svcMap = new Map(svcs.map((s) => [s._id.toString(), s]));
    const provMap = new Map(
      provs.map(
        (p) =>
          [(p as { _id: unknown })._id!.toString(), p] as [string, unknown],
      ),
    );
    const bkMap = new Map(bks.map((b) => [b._id.toString(), b]));
    for (const r of ratings) {
      if (r.service)
        (r as { service: unknown }).service =
          svcMap.get(r.service.toString()) ?? null;
      if (r.provider)
        (r as { provider: unknown }).provider =
          provMap.get(r.provider.toString()) ?? null;
      if (r.bookingId)
        (r as { bookingId: unknown }).bookingId =
          bkMap.get(r.bookingId.toString()) ?? null;
    }

    const legacyBookingIds = await this.resolveLegacyRatingBookingIds(
      userId,
      ratings as Array<{
        _id: unknown;
        service?: unknown;
        bookingId?: unknown;
        reviewSource?: unknown;
      }>,
    );

    return ratings.map((r) => ({
      ratingId: r._id.toString(),
      serviceId: getEntityId(r.service),
      serviceName: getEntityName(r.service, 'Service'),
      providerId: getEntityId(r.provider),
      providerName: getEntityName(r.provider, 'Provider'),
      bookingId: r.bookingId
        ? getEntityId(r.bookingId)
        : (legacyBookingIds.get(r._id.toString()) ?? null),
      bookingDate: getBookingDate(r.bookingId),
      bookingCompletedAt:
        r.bookingCompletedAt ?? getBookingCompletedAt(r.bookingId),
      createdAt: (r as { createdAt?: Date }).createdAt ?? null,
      updatedAt: (r as { updatedAt?: Date }).updatedAt ?? null,
      rating: (r.rating as number | undefined) ?? null,
      comment: (r.comment as string | undefined) ?? null,
      providerResponse: (r.providerResponse as string | undefined) ?? null,
    }));
  }

  private async resolveLegacyRatingBookingIds(
    userId: string,
    ratings: {
      _id: unknown;
      service?: unknown;
      bookingId?: unknown;
      reviewSource?: unknown;
    }[],
  ) {
    const legacyRatings = ratings.filter(
      (r) => !r.bookingId && !r.reviewSource && r.service,
    );
    if (legacyRatings.length === 0) return new Map<string, string>();

    const serviceIds = [
      ...new Set(
        legacyRatings
          .map((r) => getEntityId(r.service))
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const bookings = await this.bookings()
      .find(
        {
          userId,
          serviceId: { $in: serviceIds.map((id) => new Types.ObjectId(id)) },
          status: { $in: REVIEWABLE_BOOKING_STATUSES },
        },
        {
          projection: {
            _id: 1,
            serviceId: 1,
            requestedDate: 1,
            createdAt: 1,
          },
        },
      )
      .sort({ requestedDate: 1, createdAt: 1 })
      .toArray();

    const usedBookingIdsByService = new Map<string, Set<string>>();
    for (const rating of ratings) {
      if (!rating.service || !rating.bookingId) continue;
      const serviceId = getEntityId(rating.service);
      const bookingId = getEntityId(rating.bookingId);
      const used = usedBookingIdsByService.get(serviceId) ?? new Set<string>();
      used.add(bookingId);
      usedBookingIdsByService.set(serviceId, used);
    }

    const bookingsByService = new Map<string, { _id: unknown }[]>();
    for (const booking of bookings) {
      const serviceId = booking.serviceId?.toString();
      if (!serviceId) continue;
      const rows = bookingsByService.get(serviceId) ?? [];
      rows.push(booking);
      bookingsByService.set(serviceId, rows);
    }

    const legacyBookingIds = new Map<string, string>();
    for (const rating of legacyRatings) {
      const serviceId = getEntityId(rating.service);
      if (!serviceId) continue;
      const used = usedBookingIdsByService.get(serviceId) ?? new Set<string>();
      const booking = (bookingsByService.get(serviceId) ?? []).find(
        (row) => !used.has(String(row._id)),
      );
      if (!booking) continue;
      const bookingId = String(booking._id);
      legacyBookingIds.set(String(rating._id), bookingId);
      used.add(bookingId);
      usedBookingIdsByService.set(serviceId, used);
    }

    return legacyBookingIds;
  }

  // Update a rating if it exists and belongs to the user, otherwise throw appropriate errors.
  async updateRating(ratingId: string, userId: string, data: IUpdateRating) {
    const rating = await this.ratingModel.findById(ratingId);

    if (!rating) throw ApiException.notFound('Rating not found');

    if (rating.user.toString() !== userId) {
      throw ApiException.forbidden('Not authorized');
    }

    return this.ratingModel.findByIdAndUpdate(
      ratingId,
      { $set: data },
      { new: true },
    );
  }

  // Delete a rating if it exists and belongs to the user, otherwise throw appropriate errors.
  async deleteRating(ratingId: string, userId: string) {
    const rating = await this.ratingModel.findById(ratingId);

    if (!rating) throw ApiException.notFound('Rating not found');

    if (rating.user.toString() !== userId) {
      throw ApiException.forbidden('Not authorized');
    }

    await rating.deleteOne();
  }

  // ── Provider: Respond to a review ─────────────────────────
  async respondToRating(ratingId: string, providerId: string, response: string) {
    const rating = await this.ratingModel.findById(ratingId);
    if (!rating) throw ApiException.notFound('Rating not found');

    if (!rating.provider || rating.provider.toString() !== providerId) {
      throw ApiException.forbidden(
        'You can only respond to reviews on your own services',
      );
    }

    rating.set({
      providerResponse: response,
      providerRespondedAt: new Date(),
    });
    await rating.save();

    // Notify user that provider responded to their review
    const ratingUserId = rating.user?.toString();
    if (ratingUserId) {
      const userProfile = await this.userModel
        .findOne({ userId: ratingUserId })
        .select('firstName lastName email')
        .lean();
      if (userProfile) {
        this.notifications.publishNotification({
          type: NotificationEvent.RATING_RESPONDED,
          recipientId: ratingUserId,
          recipient: {
            email: userProfile.email,
            name: `${userProfile.firstName} ${userProfile.lastName}`,
          },
          data: {
            recipientName: `${userProfile.firstName} ${userProfile.lastName}`,
            response,
          },
          idempotencyKey: `rating-responded:${rating._id}`,
        });
      }
    }

    return rating;
  }

  // ── User: Mark a review as helpful ────────────────────────
  async markHelpful(ratingId: string, userId: string) {
    const rating = await this.ratingModel.findById(ratingId);
    if (!rating) throw ApiException.notFound('Rating not found');

    const helpfulBy: string[] = (rating as any).helpfulBy || [];
    const notHelpfulBy: string[] = (rating as any).notHelpfulBy || [];

    if (!helpfulBy.includes(userId)) helpfulBy.push(userId);
    const nextNotHelpfulBy = notHelpfulBy.filter((id) => id !== userId);
    rating.set({
      helpfulBy,
      helpfulCount: helpfulBy.length,
      notHelpfulBy: nextNotHelpfulBy,
      notHelpfulCount: nextNotHelpfulBy.length,
    });
    await rating.save();

    return rating;
  }

  // ── User: Mark a review as not helpful ────────────────────
  async markNotHelpful(ratingId: string, userId: string) {
    const rating = await this.ratingModel.findById(ratingId);
    if (!rating) throw ApiException.notFound('Rating not found');

    const helpfulBy: string[] = (rating as any).helpfulBy || [];
    const notHelpfulBy: string[] = (rating as any).notHelpfulBy || [];

    if (!notHelpfulBy.includes(userId)) notHelpfulBy.push(userId);
    const nextHelpfulBy = helpfulBy.filter((id) => id !== userId);
    rating.set({
      helpfulBy: nextHelpfulBy,
      helpfulCount: nextHelpfulBy.length,
      notHelpfulBy,
      notHelpfulCount: notHelpfulBy.length,
    });
    await rating.save();

    return rating;
  }

  // Get overall average rating and total ratings for a provider, based on all their services.
  async getProviderRatingSummary(providerId: string) {
    const providerObjectId = new Types.ObjectId(providerId);

    const result = await this.ratingModel.aggregate([
      {
        $match: {
          provider: providerObjectId,
          rating: { $exists: true, $ne: null },
        },
      },
      {
        $group: {
          _id: '$provider',
          averageRating: { $avg: '$rating' },
          totalRatings: { $sum: 1 },
        },
      },
    ]);

    return (
      result[0] || {
        averageRating: 0,
        totalRatings: 0,
      }
    );
  }

  // ── Admin: List all ratings with filters ──────────────────
  async adminListRatings(
    page = 1,
    limit = 20,
    filters: { providerId?: string; rating?: number; isVisible?: string },
  ) {
    const skip = (page - 1) * limit;
    const query: Record<string, unknown> = {};

    if (filters.providerId)
      query.provider = new Types.ObjectId(filters.providerId);
    if (filters.rating) query.rating = filters.rating;
    if (filters.isVisible !== undefined)
      query.isVisible = filters.isVisible === 'true';

    const [docs, total] = await Promise.all([
      this.ratingModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.ratingModel.countDocuments(query),
    ]);

    // Manual populate (source used .populate). SEAM: `user` refs the unregistered
    // "User" model in the source (a latent MissingSchemaError); resolved here from
    // the better-auth `user` collection. `service`/`provider` mirror the source.
    const userIds = [
      ...new Set(
        docs
          .map((d) => (d.user ? d.user.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const svcIds = [
      ...new Set(
        docs
          .map((d) => (d.service ? d.service.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const provIds = [
      ...new Set(
        docs
          .map((d) => (d.provider ? d.provider.toString() : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const [users, svcs, provs] = await Promise.all([
      userIds.length
        ? this.col('user')
            .find(
              {
                _id: {
                  $in: userIds
                    .filter((id) => Types.ObjectId.isValid(id))
                    .map((id) => new Types.ObjectId(id)),
                },
              },
              { projection: { firstName: 1, lastName: 1, email: 1 } },
            )
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
      svcIds.length
        ? this.services()
            .find(
              { _id: { $in: svcIds.map((id) => new Types.ObjectId(id)) } },
              { projection: { _id: 1, subject: 1 } },
            )
            .toArray()
        : Promise.resolve([] as Record<string, unknown>[]),
      provIds.length
        ? this.providerModel
            .find({ _id: { $in: provIds.map((id) => new Types.ObjectId(id)) } })
            .select('firstName lastName')
            .lean()
        : Promise.resolve([] as Array<Record<string, unknown>>),
    ]);
    const userMap = new Map(
      users.map((u) => [(u as { _id: unknown })._id!.toString(), u]),
    );
    const svcMap = new Map(svcs.map((s) => [s._id.toString(), s]));
    const provMap = new Map(
      provs.map(
        (p) =>
          [(p as { _id: unknown })._id!.toString(), p] as [string, unknown],
      ),
    );
    for (const d of docs) {
      if (d.user)
        (d as { user: unknown }).user = userMap.get(d.user.toString()) ?? null;
      if (d.service)
        (d as { service: unknown }).service =
          svcMap.get(d.service.toString()) ?? null;
      if (d.provider)
        (d as { provider: unknown }).provider =
          provMap.get(d.provider.toString()) ?? null;
    }

    return { docs, total, page, limit };
  }

  // ── Admin: Delete a rating ────────────────────────────────
  async adminDeleteRating(ratingId: string) {
    const rating = await this.ratingModel.findById(ratingId);
    if (!rating) throw ApiException.notFound('Rating not found');
    await rating.deleteOne();
  }

  // ── Admin: Toggle rating visibility ───────────────────────
  async adminToggleVisibility(
    ratingId: string,
    isVisible: boolean,
    reason?: string,
  ) {
    const rating = await this.ratingModel.findById(ratingId);
    if (!rating) throw ApiException.notFound('Rating not found');

    rating.set({
      isVisible,
      hiddenReason: isVisible ? null : reason || null,
    });
    await rating.save();
    return rating;
  }

  // ── Admin: Rating stats ───────────────────────────────────
  async adminGetStats() {
    const [total, hidden, byRating, avgRating] = await Promise.all([
      this.ratingModel.countDocuments(),
      this.ratingModel.countDocuments({ isVisible: false }),
      this.ratingModel.aggregate([
        { $group: { _id: '$rating', count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      this.ratingModel.aggregate([
        { $group: { _id: null, avg: { $avg: '$rating' }, total: { $sum: 1 } } },
      ]),
    ]);

    return {
      total,
      hidden,
      visible: total - hidden,
      averageRating: avgRating[0]?.avg || 0,
      distribution: byRating.reduce((acc: Record<number, number>, r: any) => {
        acc[r._id] = r.count;
        return acc;
      }, {}),
    };
  }

  // Get average rating and total ratings for each service of a provider, sorted by total ratings and average rating.
  async getProviderServiceRatings(providerId: string) {
    const providerObjectId = new Types.ObjectId(providerId);

    return this.ratingModel.aggregate([
      {
        $match: {
          provider: providerObjectId,
          rating: { $exists: true, $ne: null },
        },
      },
      {
        $group: {
          _id: '$service', // group by service
          averageRating: { $avg: '$rating' },
          totalRatings: { $sum: 1 },
        },
      },
      {
        $sort: { totalRatings: -1, averageRating: -1 },
      },
    ]);
  }
}
