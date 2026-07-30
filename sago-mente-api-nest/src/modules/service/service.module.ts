import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  SERVICE_LISTING_MODEL,
  ServiceListingSchema,
} from './domain/service-listing.schema';
import { Category, CategorySchema } from '../category/domain/category.schema';
import {
  BLOCKED_DATE_MODEL,
  BlockedDateSchema,
} from '../calendar/domain/blocked-date.schema';
import { ProviderModule } from '../provider/provider.module';
import { UserModule } from '../user/user.module';
import { CurrencyModule } from '../currency/currency.module';
import { FilesModule } from '../files/files.module';
import { ServiceService } from './application/service.service';
import { ServiceController } from './api/service.controller';

/**
 * The service (ServiceListing) module — owns the `servicelistings` collection.
 * Registering it here lets the pass-1 seams (calendar/ratings/complaint/enrollment
 * reading `servicelistings` via a raw connection) be retired to inject the real
 * model instead.
 *
 * Category + BlockedDate models are registered via forFeature with the same
 * schema objects their owning modules use (the supported Nest multi-module model
 * pattern — the underlying mongoose model is compiled once per connection name).
 * Provider/User models come from their modules (which export MongooseModule).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SERVICE_LISTING_MODEL, schema: ServiceListingSchema },
      { name: Category.name, schema: CategorySchema },
      { name: BLOCKED_DATE_MODEL, schema: BlockedDateSchema },
    ]),
    ProviderModule,
    UserModule,
    CurrencyModule,
    FilesModule,
  ],
  controllers: [ServiceController],
  providers: [ServiceService],
  // Export the service + the ServiceListing model for downstream consumers.
  exports: [ServiceService, MongooseModule],
})
export class ServiceModule {}
