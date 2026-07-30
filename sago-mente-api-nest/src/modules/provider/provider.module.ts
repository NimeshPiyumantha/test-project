import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PROVIDER_MODEL, ProviderSchema } from './domain/provider.schema';

/**
 * Slice 1 of the provider module: the Provider schema (data layer), including
 * AES-256-GCM bank-detail encryption and the masked/decrypted payment-info
 * methods. Registered so downstream modules can inject the model. The
 * controllers/service (~3k lines) and onboarding-draft model land in later
 * slices — they depend on category (done), industry (done), membership, S3/files,
 * subscription and notification.
 *
 * Once this module exposes a ProviderService, the industry module's
 * delete-reference seam (`connection.collection('providers')`) is replaced by a
 * call into it.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PROVIDER_MODEL, schema: ProviderSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class ProviderModule {}
