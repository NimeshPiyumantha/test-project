import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { InvoiceModule } from '../invoice/invoice.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { IncentiveModule } from '../incentive/incentive.module';
import { NotificationModule } from '../notification/notification.module';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { PaymentModule } from '../payment/payment.module';
import { BookingModule } from '../booking/booking.module';

import { INVOICE_MODEL, InvoiceSchema } from '../invoice/domain/invoice.schema';
import {
  SUBSCRIPTION_MODEL,
  SubscriptionSchema,
} from '../subscription/domain/subscription.schema';
import {
  PLAN_MASTER_MODEL,
  PlanMasterSchema,
} from '../subscription/domain/plan-master.schema';
import {
  CHECKOUT_INTENT_MODEL,
  CheckoutIntentSeamSchema,
} from './domain/checkout-intent.seam.schema';

import { InternalService } from './application/internal.service';
import { PaymentGatewaySeamService } from './application/payment-gateway.seam';
import { InternalController } from './api/internal.controller';

/**
 * Internal service-to-service callbacks (/api/v1/internal/*) — sago-payment →
 * sago-api. Guarded by the shared service token.
 *
 * SEAMS (loose ref models until those modules are ported): Payment
 * (payment.seam), Booking (booking.seam — also drives the race-to-pay slot flip
 * via BookingFinalizeSeamService), SubscriptionCheckoutIntent (checkout-intent.seam).
 *
 * Invoice/Subscription/PlanMaster models are registered via forFeature with the
 * same schema objects their owning modules use (supported Nest multi-module
 * model pattern); the owning modules are also imported for their SERVICES
 * (InvoiceService, SubscriptionService, BillingHistoryService). Provider/User
 * models come from their modules (which export MongooseModule).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CHECKOUT_INTENT_MODEL, schema: CheckoutIntentSeamSchema },
      { name: INVOICE_MODEL, schema: InvoiceSchema },
      { name: SUBSCRIPTION_MODEL, schema: SubscriptionSchema },
      { name: PLAN_MASTER_MODEL, schema: PlanMasterSchema },
    ]),
    InvoiceModule,
    SubscriptionModule,
    IncentiveModule,
    NotificationModule,
    ProviderModule,
    UserModule,
    PaymentModule,
    BookingModule,
  ],
  controllers: [InternalController],
  providers: [
    InternalService,
    PaymentGatewaySeamService,
  ],
  exports: [InternalService],
})
export class InternalModule {}
