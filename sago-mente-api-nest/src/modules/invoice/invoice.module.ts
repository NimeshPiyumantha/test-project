import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { INVOICE_MODEL, InvoiceSchema } from './domain/invoice.schema';
import { InvoiceService } from './application/invoice.service';
import { InvoiceController } from './api/invoice.controller';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { NotificationModule } from '../notification/notification.module';
import { PaymentModule } from '../payment/payment.module';
import { BookingModule } from '../booking/booking.module';

/**
 * Invoice module. Owns the `Invoice` collection; reads Payment/Booking through
 * loose SEAM models (see payment-ref.schema.ts) until those modules land, and
 * injects the ported Provider/UserProfile models (via ProviderModule/UserModule)
 * plus the notification producer. `CounterService` is available globally
 * (CounterModule is @Global).
 *
 * `InvoiceService` is exported so the payment module (when ported) can call
 * `generateInvoice` on payment confirmation.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: INVOICE_MODEL, schema: InvoiceSchema },
    ]),
    ProviderModule,
    UserModule,
    NotificationModule,
    // Real Payment/Booking models now come from their owning modules; the loose
    // ref seams were retired. PaymentModule ↔ InvoiceModule is a legitimate
    // circular dependency (payment needs InvoiceService), resolved via forwardRef.
    forwardRef(() => PaymentModule),
    BookingModule,
  ],
  controllers: [InvoiceController],
  providers: [InvoiceService],
  exports: [InvoiceService],
})
export class InvoiceModule {}
