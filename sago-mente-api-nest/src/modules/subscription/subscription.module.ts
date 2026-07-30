import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import {
  SUBSCRIPTION_MODEL,
  SubscriptionSchema,
} from './domain/subscription.schema';
import { PLAN_MASTER_MODEL, PlanMasterSchema } from './domain/plan-master.schema';
import {
  BILLING_HISTORY_MODEL,
  BillingHistorySchema,
} from './domain/billing-history.schema';
import { BillingHistoryService } from './application/billing-history.service';
import { SubscriptionService } from './application/subscription.service';

/**
 * Seeding slice: models + free-plan assignment + slug sync. Imports User/Provider
 * (denormalization writes) and Notification (SUBSCRIPTION_ACTIVATED). The Stripe
 * checkout/billing controller is a later slice.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SUBSCRIPTION_MODEL, schema: SubscriptionSchema },
      { name: PLAN_MASTER_MODEL, schema: PlanMasterSchema },
      { name: BILLING_HISTORY_MODEL, schema: BillingHistorySchema },
    ]),
    UserModule,
    ProviderModule,
    NotificationModule,
  ],
  providers: [SubscriptionService, BillingHistoryService],
  exports: [SubscriptionService, BillingHistoryService],
})
export class SubscriptionModule {}
