import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PROPOSAL_MODEL, ProposalSchema } from './domain/proposal.schema';
import {
  CUSTOM_REQUEST_MODEL,
  CustomRequestSchema,
} from '../custom-request/domain/custom-request.schema';
import { ProposalService } from './application/proposal.service';
import { ProposalController } from './api/proposal.controller';
import { ValidateUploadedFilesInterceptor } from './api/proposal.upload';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { CategoryModule } from '../category/category.module';
import { FilesModule } from '../files/files.module';
import { NotificationModule } from '../notification/notification.module';

/**
 * Proposal module (base path /api/v1/proposals).
 *
 * - Owns the `Proposal` collection.
 * - Registers the ported `CustomRequest` schema too, so `@InjectModel` gives real
 *   document behaviour (.set/.save, requestRef default, timestamps) AND Proposal's
 *   `.populate('customRequestId')` resolves. `@nestjs/mongoose` dedupes the model
 *   registration, so this reuses the compiled model when the custom-request module
 *   is also loaded (identical schema either way).
 * - Imports Provider/User (each re-exports its Mongoose model), CategoryModule
 *   (resolveCategoryInputs + it registers the `Category` model the nested
 *   categoryId→Category populate needs), FilesModule (S3 upload/delete) and
 *   NotificationModule (publisher).
 * - Exports ProposalService: the admin module consumes its admin* methods for the
 *   /admin/proposals routes, mirroring the custom-request module.
 * - SEAM: the booking module is NOT ported — acceptProposal reads/writes the raw
 *   `bookings` collection via the injected Connection (see proposal.service.ts).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PROPOSAL_MODEL, schema: ProposalSchema },
      { name: CUSTOM_REQUEST_MODEL, schema: CustomRequestSchema },
    ]),
    ProviderModule,
    UserModule,
    CategoryModule,
    FilesModule,
    NotificationModule,
  ],
  controllers: [ProposalController],
  providers: [ProposalService, ValidateUploadedFilesInterceptor],
  exports: [ProposalService],
})
export class ProposalModule {}
