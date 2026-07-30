import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import {
  CASE_AUDIT_LOG_MODEL,
  CASE_MESSAGE_MODEL,
  COMPLAINT_MODEL,
  CaseAuditLogSchema,
  CaseMessageSchema,
  ComplaintSchema,
} from './domain/complaint.schema';
import { ComplaintService } from './application/complaint.service';
import { ComplaintController } from './api/complaint.controller';

/**
 * The complaint / dispute module — the AWS-Support-style CASE lifecycle.
 * Registers its own Complaint / CaseMessage / CaseAuditLog models and imports
 * User + Provider (for injected models) and Notification (publisher). The
 * Booking model is unported — the service reaches the raw `bookings` /
 * `servicelistings` collections through the shared connection (see service seam).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: COMPLAINT_MODEL, schema: ComplaintSchema },
      { name: CASE_MESSAGE_MODEL, schema: CaseMessageSchema },
      { name: CASE_AUDIT_LOG_MODEL, schema: CaseAuditLogSchema },
    ]),
    UserModule,
    ProviderModule,
    NotificationModule,
  ],
  controllers: [ComplaintController],
  providers: [ComplaintService],
  exports: [ComplaintService],
})
export class ComplaintModule {}
