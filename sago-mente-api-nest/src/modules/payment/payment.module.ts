import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PAYMENT_MODEL, PaymentSchema } from './domain/payment.schema';
import {
  PAYMENT_ECONOMICS_CONFIG_MODEL,
  PaymentEconomicsConfigSchema,
} from './domain/payment-economics.schema';
import { INVOICE_MODEL, InvoiceSchema } from '../invoice/domain/invoice.schema';
import { PROPOSAL_MODEL, ProposalSchema } from '../proposal/domain/proposal.schema';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { CurrencyModule } from '../currency/currency.module';
import { FilesModule } from '../files/files.module';
import { NotificationModule } from '../notification/notification.module';
import { InvoiceModule } from '../invoice/invoice.module';
import { ReferralModule } from '../referral/referral.module';
import { IncentiveModule } from '../incentive/incentive.module';
import { PayoutModule } from '../payout/payout.module';
import { BookingModule } from '../booking/booking.module';
import { PaymentService } from './application/payment.service';
import { PaymentEconomicsService } from './application/payment-economics.service';
import { PaymentGatewayClient } from './infrastructure/payment-gateway.client';
import { PaymentController } from './api/payment.controller';
import { ValidateUploadedFilesInterceptor } from './api/payment.upload';

/**
 * Payment module — OWNS the real `payments` collection (PaymentSchema) plus the
 * admin-editable `payment_economics_configs` collection. Base path (frozen):
 * /api/v1/payments.
 *
 * Real/injected models:
 *   · Payment / PaymentEconomicsConfig — this module's own schemas (forFeature)
 *   · Invoice / Proposal — registered via forFeature with the SAME schema objects
 *     their owning modules use (supported Nest multi-module model pattern)
 *   · Provider / UserProfile — from ProviderModule / UserModule (export MongooseModule)
 *
 * Booking: the loose `booking.seam.schema` + BookingFinalizeSeamService have been
 * RETIRED. This module now imports BookingModule and calls the real
 * BookingService.finalizeSlotOnPayment (full race-to-pay slot claim). The real
 * Booking model / enums come from booking/domain/booking.schema.
 *
 * Collaborating SERVICES come from their modules: InvoiceService (InvoiceModule),
 * CommissionService (ReferralModule), RewardFulfillmentService (IncentiveModule),
 * PayoutService (PayoutModule), CurrencyService (CurrencyModule),
 * NotificationPublisherService (NotificationModule), FileStorageService (FilesModule),
 * BookingService (BookingModule). ConfigService is global.
 *
 * The payment gateway lib is ported as PaymentGatewayClient (fetch → PAYMENT_GATEWAY_URL,
 * bearer INTERNAL_SERVICE_TOKEN).
 *
 * This module OWNS the real Payment schema and exports MongooseModule. The
 * invoice/payout/internal loose `payments` seams have been retired to import it
 * (invoice/payout are circular with this module → resolved via forwardRef).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PAYMENT_MODEL, schema: PaymentSchema },
      { name: PAYMENT_ECONOMICS_CONFIG_MODEL, schema: PaymentEconomicsConfigSchema },
      // Ported schemas reused via the multi-module pattern (compiled once per connection).
      { name: INVOICE_MODEL, schema: InvoiceSchema },
      { name: PROPOSAL_MODEL, schema: ProposalSchema },
    ]),
    ProviderModule,
    UserModule,
    CurrencyModule,
    FilesModule,
    NotificationModule,
    // InvoiceModule/PayoutModule retired their loose `payments` seams and now
    // import PaymentModule for the real Payment model — circular, resolved via forwardRef.
    forwardRef(() => InvoiceModule),
    ReferralModule,
    IncentiveModule,
    forwardRef(() => PayoutModule),
    BookingModule,
  ],
  controllers: [PaymentController],
  providers: [
    PaymentService,
    PaymentEconomicsService,
    PaymentGatewayClient,
    ValidateUploadedFilesInterceptor,
  ],
  // Export the service + the real Payment model for downstream consumers
  // (invoice/payout/internal once their loose seams are retired).
  exports: [PaymentService, MongooseModule],
})
export class PaymentModule {}
