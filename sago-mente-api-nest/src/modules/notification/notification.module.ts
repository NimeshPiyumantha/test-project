import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { NOTIFICATION_QUEUE } from '@sago/contracts';
import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationPublisherService } from './notification-publisher.service';

/**
 * The notification producer. Registers the BullMQ `notification` queue with the
 * SAME job options as the Express publisher (retry semantics must not change),
 * and imports User/Provider for recipient resolution.
 */
@Module({
  imports: [
    BullModule.registerQueue({
      name: NOTIFICATION_QUEUE,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 7 * 24 * 3600 },
        removeOnFail: { age: 30 * 24 * 3600 },
      },
    }),
    UserModule,
    ProviderModule,
  ],
  providers: [NotificationPublisherService],
  exports: [NotificationPublisherService],
})
export class NotificationModule {}
