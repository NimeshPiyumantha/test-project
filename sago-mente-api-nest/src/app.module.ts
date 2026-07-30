import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { BullModule } from '@nestjs/bullmq';
import IORedis from 'ioredis';
import { LoggerModule } from 'nestjs-pino';

import { validateEnv } from './config/env.schema';
import { mongooseFactory } from './config/database.config';
import { loggerFactory } from './config/logger.config';
import { RedisModule } from './config/redis.module';
import { CounterModule } from './common/counter/counter.module';

import { ResponseInterceptor } from './common/http/response.interceptor';
import { HttpExceptionFilter } from './common/errors/exception.filter';

import { AuthModule } from './auth/auth.module';
import { HealthController } from './modules/health/health.controller';
import { CurrencyModule } from './modules/currency/currency.module';
import { CategoryModule } from './modules/category/category.module';
import { IndustryModule } from './modules/industry/industry.module';
import { UserModule } from './modules/user/user.module';
import { ProviderModule } from './modules/provider/provider.module';
import { MembershipModule } from './modules/membership/membership.module';
import { FilesModule } from './modules/files/files.module';
import { NotificationModule } from './modules/notification/notification.module';
import { SubscriptionModule } from './modules/subscription/subscription.module';
import { PresenceModule } from './modules/presence/presence.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { InvoiceModule } from './modules/invoice/invoice.module';
import { RatingsModule } from './modules/ratings/ratings.module';
import { ComplaintModule } from './modules/complaint/complaint.module';
import { IncentiveModule } from './modules/incentive/incentive.module';
import { ReferralModule } from './modules/referral/referral.module';
import { MessageModule } from './modules/message/message.module';
import { CustomRequestModule } from './modules/custom-request/custom-request.module';
import { ProposalModule } from './modules/proposal/proposal.module';
import { EnrollmentModule } from './modules/enrollment/enrollment.module';
import { TestUploadModule } from './modules/test-upload/test-upload.module';
import { ServiceModule } from './modules/service/service.module';
import { PayoutModule } from './modules/payout/payout.module';
import { InternalModule } from './modules/internal/internal.module';
import { BookingModule } from './modules/booking/booking.module';
import { PaymentModule } from './modules/payment/payment.module';
import { AdminModule } from './modules/admin/admin.module';
import { MarketingModule } from './modules/marketing/marketing.module';

/**
 * sago-api root module. Ported incrementally: the platform (config, Mongo,
 * logger, Redis) plus the response envelope + exception filter registered ONCE
 * globally, then one feature module per ported backend module. Currency is the
 * first; each subsequent module is added to `imports` as it lands.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: loggerFactory,
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: mongooseFactory,
    }),
    // BullMQ producer connection (notification queue). maxRetriesPerRequest:null
    // is required by BullMQ. Same queue name as the Express publisher.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<import('./config/env.schema').Env, true>) => ({
        connection: new IORedis(config.get('REDIS_URL', { infer: true }), {
          maxRetriesPerRequest: null,
        }),
      }),
    }),
    RedisModule,
    CounterModule, // global: atomic sequence primitive
    AuthModule, // global: better-auth instance + AuthGuard/RolesGuard (default-deny)

    CurrencyModule,
    CategoryModule,
    IndustryModule,
    UserModule,
    ProviderModule,
    MembershipModule,
    FilesModule,
    NotificationModule,
    SubscriptionModule,
    PresenceModule,
    CalendarModule,
    InvoiceModule,
    RatingsModule,
    ComplaintModule,
    IncentiveModule,
    ReferralModule,
    MessageModule,
    CustomRequestModule,
    ProposalModule,
    EnrollmentModule,
    TestUploadModule,
    ServiceModule,
    PayoutModule,
    InternalModule,
    BookingModule,
    PaymentModule,
    AdminModule,
    MarketingModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
