import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { BOOKING_MODEL, BookingSchema } from './domain/booking.schema';
import {
  SLOT_CAPACITY_MODEL,
  SlotCapacitySchema,
} from './domain/slot-capacity.schema';
import { INVOICE_MODEL, InvoiceSchema } from '../invoice/domain/invoice.schema';

import { ServiceModule } from '../service/service.module';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { CalendarModule } from '../calendar/calendar.module';
import { CurrencyModule } from '../currency/currency.module';
import { NotificationModule } from '../notification/notification.module';
import { ReferralModule } from '../referral/referral.module';
import { IncentiveModule } from '../incentive/incentive.module';

import { BookingService } from './application/booking.service';
import { BookingPaymentSeamService } from './application/payment.seam';
import { BookingController } from './api/booking.controller';

/**
 * The booking module — the highest-transactional-density flow (race-to-pay).
 * OWNS collections `bookings` (Booking) and `slotcapacities` (SlotCapacity):
 * both raw schemas are registered here via forFeature. The internal module's
 * loose `booking.seam` duplicate model + its `BookingFinalizeSeamService`
 * reproduction should be retired to inject THIS real model / call
 * `BookingService.finalizeSlotOnPayment` (see blockers).
 *
 * ServiceListing / Provider / UserProfile / BlockedDate models come from their
 * owning modules (all export MongooseModule). Invoice model is registered via
 * forFeature with the same schema object its module uses (the supported Nest
 * multi-module model pattern — invoice.module exports only InvoiceService).
 * Currency / Notification / Referral (CommissionService) / Incentive
 * (IncentiveTriggersService) are imported for their exported services.
 *
 * PAYMENT SEAM: the payment module is unported, so the four payment.service
 * calls + Payment reads go through `BookingPaymentSeamService` against the raw
 * `payments` collection (see application/payment.seam.ts + blockers).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: BOOKING_MODEL, schema: BookingSchema },
      { name: SLOT_CAPACITY_MODEL, schema: SlotCapacitySchema },
      { name: INVOICE_MODEL, schema: InvoiceSchema },
    ]),
    ServiceModule,
    ProviderModule,
    UserModule,
    CalendarModule,
    CurrencyModule,
    NotificationModule,
    ReferralModule,
    IncentiveModule,
  ],
  controllers: [BookingController],
  providers: [BookingService, BookingPaymentSeamService],
  // Export the service + the Booking/SlotCapacity models so downstream
  // consumers (payment finalize callback, cron worker) can inject them.
  exports: [BookingService, MongooseModule],
})
export class BookingModule {}
