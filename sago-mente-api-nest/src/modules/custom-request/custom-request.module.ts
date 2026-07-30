import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Category, CategorySchema } from '../category/domain/category.schema';
import { CategoryModule } from '../category/category.module';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { NotificationModule } from '../notification/notification.module';
import { FilesModule } from '../files/files.module';
import {
  CUSTOM_REQUEST_MODEL,
  CustomRequestSchema,
} from './domain/custom-request.schema';
import { CustomRequestService } from './application/custom-request.service';
import { CustomRequestController } from './api/custom-request.controller';
import { CustomRequestUploadInterceptor } from './api/custom-request.upload';

/**
 * Custom-request module (base path /api/v1/custom-requests).
 *
 * - Registers the CustomRequest model, plus a local registration of the Category
 *   model (CategoryModule exports only CategoryService, not its model) for the
 *   subcategory-expansion query in listProviderIncoming.
 * - Imports Provider/User (each re-exports its Mongoose model), CategoryModule
 *   (resolveCategoryInputs), NotificationModule (publisher) and FilesModule (S3).
 * - Exports CustomRequestService: the admin module consumes its admin* methods
 *   for the /admin/custom-requests routes.
 * - SEAM: the Proposal model is not ported yet — listProviderIncoming reads the
 *   raw `proposals` collection via the injected Connection.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CUSTOM_REQUEST_MODEL, schema: CustomRequestSchema },
      { name: Category.name, schema: CategorySchema },
    ]),
    CategoryModule,
    ProviderModule,
    UserModule,
    NotificationModule,
    FilesModule,
  ],
  controllers: [CustomRequestController],
  providers: [CustomRequestService, CustomRequestUploadInterceptor],
  exports: [CustomRequestService],
})
export class CustomRequestModule {}
