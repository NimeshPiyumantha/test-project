import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  CONVERSATION_MODEL,
  ConversationSchema,
  MESSAGE_MODEL,
  MessageSchema,
  MODERATION_LOG_MODEL,
  ModerationLogSchema,
} from './domain/message.schema';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { FilesModule } from '../files/files.module';
import { NotificationModule } from '../notification/notification.module';
import { MessageService } from './application/message.service';
import { MessageController } from './api/message.controller';

/**
 * Admin-moderated messaging module. Registers the three collections
 * (Conversation / Message / ModerationLog) and pulls in:
 *   - ProviderModule / UserModule  → Provider + UserProfile models for the
 *     participant alias/canonical-id resolution.
 *   - FilesModule                  → FileStorageService (attachment upload/delete).
 *   - NotificationModule           → NotificationPublisherService (moderation-queue
 *     + delivery/approval/rejection notifications).
 *
 * SEAMS: Booking + ServiceListing are not ported yet — the service reads their raw
 * `bookings` / `servicelistings` collections via the injected Mongoose Connection.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CONVERSATION_MODEL, schema: ConversationSchema },
      { name: MESSAGE_MODEL, schema: MessageSchema },
      { name: MODERATION_LOG_MODEL, schema: ModerationLogSchema },
    ]),
    ProviderModule,
    UserModule,
    FilesModule,
    NotificationModule,
  ],
  controllers: [MessageController],
  providers: [MessageService],
  exports: [MessageService],
})
export class MessageModule {}
