/**
 * Ported from `sago-mente-backend/src/modules/incentive/incentive.triggers.ts`.
 * Logic verbatim; seams: `awardPoints`/`getPointRule` → injected services,
 * `IncentivePoint` static → injected model, `logger` → Nest Logger, and the raw
 * better-auth `user` collection lookup in `resolveAccountType` reads through the
 * shared connection (the `user` collection is owned by better-auth, not a Nest
 * model — unchanged from the backend).
 *
 * These are event-side effects invoked by the booking / rating / payment /
 * subscription modules (not yet ported). Exposed as an exported service so those
 * modules can inject it when they land; no HTTP routes.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import {
  INCENTIVE_POINT_MODEL,
  type IIncentivePoint,
} from '../domain/incentive.schema';
import { PointActionType } from '../incentive.types';
import { IncentiveConfigService } from './incentive-config.service';
import { IncentiveService } from './incentive.service';

@Injectable()
export class IncentiveTriggersService {
  private readonly logger = new Logger(IncentiveTriggersService.name);

  constructor(
    @InjectModel(INCENTIVE_POINT_MODEL)
    private readonly incentivePointModel: Model<IIncentivePoint>,
    @InjectConnection() private readonly connection: Connection,
    private readonly configService: IncentiveConfigService,
    private readonly incentiveService: IncentiveService,
  ) {}

  /**
   * Check if points were already awarded for a given idempotency key pattern.
   * Prevents double-awarding on webhook retries or duplicate calls.
   */
  private async alreadyAwarded(
    userId: string,
    type: string,
    options?: { bookingId?: string; sourceKey?: string },
  ): Promise<boolean> {
    const query: Record<string, unknown> = { userId, type };
    if (options?.sourceKey) {
      query.sourceKey = options.sourceKey;
    } else if (options?.bookingId) {
      query.bookingId = options.bookingId;
    }
    const exists = await this.incentivePointModel.findOne(query).lean();
    return !!exists;
  }

  private async resolveAccountType(userId: string): Promise<'user' | 'provider'> {
    const authUser = await this.connection
      .db!.collection('user')
      .findOne<{ accountType?: string | null }>(
        {
          _id: Types.ObjectId.isValid(userId)
            ? (new Types.ObjectId(userId) as Types.ObjectId | string)
            : userId,
        } as Record<string, unknown>,
        { projection: { accountType: 1 } },
      );

    return authUser?.accountType === 'provider' ? 'provider' : 'user';
  }

  // ── Booking Completed ─────────────────────────────────────

  /**
   * Award points to both user and provider when a booking is completed.
   * User gets 50pts, Provider gets 100pts.
   */
  async awardBookingCompletedPoints(
    userId: string,
    providerUserId: string,
    bookingId: string,
  ): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.BOOKING_COMPLETED);
    if (!rule) return;
    const userSourceKey = `${PointActionType.BOOKING_COMPLETED}:${bookingId}:user`;
    const providerSourceKey = `${PointActionType.BOOKING_COMPLETED}:${bookingId}:provider`;

    // Award user points
    if (rule.user > 0) {
      const already = await this.alreadyAwarded(userId, PointActionType.BOOKING_COMPLETED, {
        sourceKey: userSourceKey,
      });
      if (!already) {
        await this.incentiveService.awardPoints({
          userId,
          bookingId,
          sourceKey: userSourceKey,
          points: rule.user,
          type: PointActionType.BOOKING_COMPLETED,
          description: `${rule.description} (booking)`,
        });
      }
    }

    // Award provider points
    if (rule.provider > 0) {
      const already = await this.alreadyAwarded(
        providerUserId,
        PointActionType.BOOKING_COMPLETED,
        { sourceKey: providerSourceKey },
      );
      if (!already) {
        await this.incentiveService.awardPoints({
          userId: providerUserId,
          bookingId,
          sourceKey: providerSourceKey,
          points: rule.provider,
          type: PointActionType.BOOKING_COMPLETED,
          description: `${rule.description} (provider)`,
        });
      }
    }

    this.logger.log({ userId, providerUserId, bookingId }, 'Booking completion points awarded');
  }

  // ── First Booking Bonus ───────────────────────────────────

  /**
   * Award first-booking bonus if this is the user's first completed booking.
   */
  async awardFirstBookingBonusIfEligible(userId: string, bookingId: string): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.FIRST_BOOKING);
    if (!rule || rule.user <= 0) return;
    const sourceKey = `${PointActionType.FIRST_BOOKING}:first`;

    // Check if user already has any FIRST_BOOKING points
    const already = await this.alreadyAwarded(userId, PointActionType.FIRST_BOOKING, {
      sourceKey,
    });
    if (already) return;

    await this.incentiveService.awardPoints({
      userId,
      bookingId,
      sourceKey,
      points: rule.user,
      type: PointActionType.FIRST_BOOKING,
      description: rule.description,
    });

    this.logger.log({ userId, bookingId }, 'First booking bonus awarded');
  }

  // ── Review Posted ─────────────────────────────────────────

  /**
   * Award points when a user posts a review.
   * User gets 20pts for any review.
   */
  async awardReviewPoints(userId: string, ratingId: string): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.REVIEW_POSTED);
    if (!rule || rule.user <= 0) return;
    const sourceKey = `${PointActionType.REVIEW_POSTED}:${ratingId}`;

    const already = await this.alreadyAwarded(userId, PointActionType.REVIEW_POSTED, {
      sourceKey,
    });
    if (already) return;

    await this.incentiveService.awardPoints({
      userId,
      bookingId: ratingId,
      sourceKey,
      points: rule.user,
      type: PointActionType.REVIEW_POSTED,
      description: rule.description,
    });

    this.logger.log({ userId, ratingId }, 'Review points awarded');
  }

  // ── Five Star Rating ──────────────────────────────────────

  /**
   * Award bonus points to a provider when they receive a 5-star rating.
   * Provider gets 100pts.
   */
  async awardFiveStarRatingPoints(providerUserId: string, ratingId: string): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.FIVE_STAR_RATING);
    if (!rule || rule.provider <= 0) return;
    const sourceKey = `${PointActionType.FIVE_STAR_RATING}:${ratingId}`;

    const already = await this.alreadyAwarded(providerUserId, PointActionType.FIVE_STAR_RATING, {
      sourceKey,
    });
    if (already) return;

    await this.incentiveService.awardPoints({
      userId: providerUserId,
      bookingId: ratingId,
      sourceKey,
      points: rule.provider,
      type: PointActionType.FIVE_STAR_RATING,
      description: rule.description,
    });

    this.logger.log(
      { providerUserId, ratingId },
      'Five-star rating bonus awarded to provider',
    );
  }

  // ── Subscription Upgrade ──────────────────────────────────

  /**
   * Award points when a user/provider upgrades to a paid subscription plan.
   */
  async awardSubscriptionUpgradePoints(userId: string, planSlug: string): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.SUBSCRIPTION_UPGRADE);
    if (!rule) return;
    const accountType = await this.resolveAccountType(userId);
    const configuredPoints =
      accountType === 'provider' ? Number(rule.provider ?? 0) : Number(rule.user ?? 0);
    if (configuredPoints <= 0) return;

    // Use planSlug as the idempotency anchor — only award once per plan upgrade
    const idKey = `${planSlug}:${new Date().toISOString().slice(0, 7)}`; // monthly scope
    const sourceKey = `${PointActionType.SUBSCRIPTION_UPGRADE}:${idKey}:${accountType}`;
    const already = await this.alreadyAwarded(userId, PointActionType.SUBSCRIPTION_UPGRADE, {
      sourceKey,
    });
    if (already) return;

    await this.incentiveService.awardPoints({
      userId,
      bookingId: idKey,
      sourceKey,
      points: configuredPoints,
      type: PointActionType.SUBSCRIPTION_UPGRADE,
      description: `${rule.description} — ${planSlug}`,
    });

    this.logger.log(
      { userId, planSlug, accountType, points: configuredPoints },
      'Subscription upgrade points awarded',
    );
  }

  // ── Payment Success ───────────────────────────────────────

  /**
   * Award points when a booking payment succeeds.
   * User gets 10pts, Provider gets 15pts.
   */
  async awardPaymentSuccessPoints(
    userId: string,
    providerUserId: string | null,
    bookingId: string,
  ): Promise<void> {
    const rule = await this.configService.getPointRule(PointActionType.PAYMENT_SUCCESS);
    if (!rule) return;
    const userSourceKey = `${PointActionType.PAYMENT_SUCCESS}:${bookingId}:user`;
    const providerSourceKey = `${PointActionType.PAYMENT_SUCCESS}:${bookingId}:provider`;

    // Award user points
    if (rule.user > 0) {
      const already = await this.alreadyAwarded(userId, PointActionType.PAYMENT_SUCCESS, {
        sourceKey: userSourceKey,
      });
      if (!already) {
        await this.incentiveService.awardPoints({
          userId,
          bookingId,
          sourceKey: userSourceKey,
          points: rule.user,
          type: PointActionType.PAYMENT_SUCCESS,
          description: rule.description,
        });
      }
    }

    // Award provider points
    if (providerUserId && rule.provider > 0) {
      const already = await this.alreadyAwarded(providerUserId, PointActionType.PAYMENT_SUCCESS, {
        sourceKey: providerSourceKey,
      });
      if (!already) {
        await this.incentiveService.awardPoints({
          userId: providerUserId,
          bookingId,
          sourceKey: providerSourceKey,
          points: rule.provider,
          type: PointActionType.PAYMENT_SUCCESS,
          description: `${rule.description} (provider)`,
        });
      }
    }

    this.logger.log({ userId, providerUserId, bookingId }, 'Payment success points awarded');
  }
}
