import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  PAYOUT_REQUEST_MODEL,
  PayoutRequestSchema,
} from './domain/payout.schema';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import { PaymentModule } from '../payment/payment.module';
import { PayoutService } from './application/payout.service';
import { PayoutController } from './api/payout.controller';

/**
 * Payout module. Mounted at /api/v1/providers (BEFORE the provider router — the
 * `/payout-requests` paths must not be swallowed by provider `/:id`; route order
 * is preserved by registering PayoutController and, later, keeping it ahead of
 * the provider controller).
 *
 * SEAM: the Payment model is unported — registered here as a loose ref
 * (payment-ref.schema, collection 'payments'). This replaces the backend's
 * `mongoose.model("Payment")` string lookups (plan §1.5 trap) with a proper
 * injected model. Retire it when the payment module lands.
 *
 * CounterService is global (CounterModule); ConfigService is global.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PAYOUT_REQUEST_MODEL, schema: PayoutRequestSchema },
    ]),
    ProviderModule,
    NotificationModule,
    // Loose `payments` seam retired: the real Payment model now comes from
    // PaymentModule. PaymentModule imports PayoutModule (PayoutService), so this
    // is a legitimate circular dependency resolved via forwardRef.
    forwardRef(() => PaymentModule),
  ],
  controllers: [PayoutController],
  providers: [PayoutService],
  exports: [PayoutService],
})
export class PayoutModule {}
