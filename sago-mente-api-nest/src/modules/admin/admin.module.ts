import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import { FilesModule } from '../files/files.module';
import { CustomRequestModule } from '../custom-request/custom-request.module';
import { ProposalModule } from '../proposal/proposal.module';
import { PayoutModule } from '../payout/payout.module';

import { AUDIT_LOG_MODEL, AuditLogSchema } from './domain/audit-log.schema';
import {
  SYSTEM_SETTINGS_MODEL,
  SystemSettingsSchema,
} from './domain/settings.schema';

import { AdminService } from './application/admin.service';
import { AdminAccountService } from './application/admin-account.service';
import { SettingsService } from './application/settings.service';
import { InactiveAccountsService } from './application/inactive-accounts.service';
import { PaymentGatewaySeamService } from './application/payment-gateway.seam';
import { AdminController } from './api/admin.controller';
import { AdminAccountController } from './api/admin-account.controller';
import { AdminCustomRequestController } from './api/admin-custom-request.controller';
import { AdminProposalController } from './api/admin-proposal.controller';
import { AdminPayoutController } from './api/admin-payout.controller';
import { ValidateUploadedFilesInterceptor } from './api/admin.upload';

/**
 * Admin Control Panel (/api/v1/admin/*) — unified dashboard, global search,
 * audit log, data export, system settings, inactive-account view, and cascade
 * account deletion. Everything is guarded @Roles('admin').
 *
 * Owns two real models via forFeature: AuditLog (`auditlogs`) and SystemSettings
 * (`system` single-doc). UserProfile / Provider come from their modules (which
 * export MongooseModule). Every OTHER cross-module collection (bookings, payments,
 * invoices, servicelistings, messages, conversations, moderationlogs, ratings,
 * enrollments, incentivepoints, redemptions, blockeddates, customrequests,
 * proposals, complaints, subscriptions, subscriptioncheckoutintents,
 * billinghistories, plus the better-auth user/session/account/verification
 * collections) is read/written through the raw mongoose Connection seam — see
 * blockers. FilesModule / NotificationModule supply the file-delete and
 * account-deleted notification side effects; PaymentGatewaySeamService reproduces
 * the single `cancelStripeSubscription` gateway call.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AUDIT_LOG_MODEL, schema: AuditLogSchema },
      { name: SYSTEM_SETTINGS_MODEL, schema: SystemSettingsSchema },
    ]),
    UserModule,
    ProviderModule,
    NotificationModule,
    FilesModule,
    // The /admin/custom-requests, /admin/proposals and /admin/payout-requests
    // routes are mounted under /admin in the backend router but delegate to these
    // feature modules' admin* service methods (each module exports its service).
    CustomRequestModule,
    ProposalModule,
    PayoutModule,
  ],
  controllers: [
    AdminController,
    AdminAccountController,
    AdminCustomRequestController,
    AdminProposalController,
    AdminPayoutController,
  ],
  providers: [
    AdminService,
    AdminAccountService,
    SettingsService,
    InactiveAccountsService,
    PaymentGatewaySeamService,
    // Backs the /admin/payout-requests/:id/complete transfer-receipt upload
    // (validateUploadedFiles port); needs ConfigService (global).
    ValidateUploadedFilesInterceptor,
  ],
  exports: [AdminService],
})
export class AdminModule {}
