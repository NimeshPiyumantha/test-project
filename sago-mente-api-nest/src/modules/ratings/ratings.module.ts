import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RATING_MODEL, RatingSchema } from './domain/rating.schema';
import { RatingService } from './application/rating.service';
import { RatingController } from './api/rating.controller';
import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import { IncentiveModule } from '../incentive/incentive.module';

/**
 * Ratings module — service reviews + booking reviews, provider replies,
 * helpful/not-helpful votes, provider summaries, and the admin moderation
 * endpoints. Base path (frozen): /api/v1/ratings.
 *
 * Imports UserModule + ProviderModule for their Mongoose models (UserProfile /
 * Provider), NotificationModule for the publisher, and IncentiveModule for the
 * best-effort review / 5-star point awards on rating creation. ServiceListing
 * and Booking are not ported yet, so the service reads them through the injected
 * Connection (raw `servicelistings` / `bookings` collections) — see the service
 * header.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: RATING_MODEL, schema: RatingSchema }]),
    UserModule,
    ProviderModule,
    NotificationModule,
    IncentiveModule,
  ],
  controllers: [RatingController],
  providers: [RatingService],
  exports: [RatingService],
})
export class RatingsModule {}
