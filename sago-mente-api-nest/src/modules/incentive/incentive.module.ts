import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import {
  INCENTIVE_POINT_MODEL,
  IncentivePointSchema,
} from './domain/incentive.schema';
import {
  INCENTIVE_BALANCE_MODEL,
  IncentiveBalanceSchema,
} from './domain/incentive-balance.schema';
import {
  INCENTIVE_CONFIG_MODEL,
  IncentiveConfigSchema,
} from './domain/incentive-config.schema';
import { REDEMPTION_MODEL, RedemptionSchema } from './domain/redemption.schema';
import {
  REWARD_FULFILLMENT_MODEL,
  RewardFulfillmentSchema,
} from './domain/reward-fulfillment.schema';
import { IncentiveConfigService } from './application/incentive-config.service';
import { IncentiveService } from './application/incentive.service';
import { RewardFulfillmentService } from './application/reward-fulfillment.service';
import { RedemptionService } from './application/redemption.service';
import { IncentiveTriggersService } from './application/incentive-triggers.service';
import { IncentiveController } from './api/incentive.controller';
import { RedemptionController } from './api/redemption.controller';

/**
 * Points, tiers, reward redemption + fulfillment, and the runtime incentive
 * config. Imports Provider (fulfillment resolves the provider id for a redeeming
 * account) and Notification (POINTS_EARNED / REWARD_REDEEMED events).
 *
 * The RedemptionController is listed FIRST so `/incentives/redemptions*` is
 * registered before `/incentives/:id` — preserving the Express mount order where
 * the redemptions sub-router shadowed the `:id` route.
 *
 * Exported services (consumed by not-yet-ported modules): IncentiveTriggersService
 * (booking/rating/payment/subscription side-effects), RewardFulfillmentService
 * (checkout reserve/consume/release), IncentiveConfigService.getReferralProgramConfig
 * (referral module), and the low-level IncentiveService.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: INCENTIVE_POINT_MODEL, schema: IncentivePointSchema },
      { name: INCENTIVE_BALANCE_MODEL, schema: IncentiveBalanceSchema },
      { name: INCENTIVE_CONFIG_MODEL, schema: IncentiveConfigSchema },
      { name: REDEMPTION_MODEL, schema: RedemptionSchema },
      { name: REWARD_FULFILLMENT_MODEL, schema: RewardFulfillmentSchema },
    ]),
    ProviderModule,
    NotificationModule,
  ],
  controllers: [RedemptionController, IncentiveController],
  providers: [
    IncentiveConfigService,
    IncentiveService,
    RewardFulfillmentService,
    RedemptionService,
    IncentiveTriggersService,
  ],
  exports: [
    IncentiveService,
    IncentiveConfigService,
    RewardFulfillmentService,
    RedemptionService,
    IncentiveTriggersService,
  ],
})
export class IncentiveModule {}
