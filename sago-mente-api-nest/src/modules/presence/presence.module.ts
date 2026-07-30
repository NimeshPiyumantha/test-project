import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  PRESENCE_MODEL,
  UserPresenceSchema,
} from './domain/user-presence.schema';
import { ProviderModule } from '../provider/provider.module';
import { PresenceService } from './application/presence.service';
import { PresenceController } from './api/presence.controller';

/**
 * Presence module. Registers the UserPresence schema and pulls in ProviderModule
 * (which re-exports MongooseModule with the Provider model) so the service can
 * resolve a caller's provider `_id` for heartbeats and provider-id presence
 * lookups.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PRESENCE_MODEL, schema: UserPresenceSchema },
    ]),
    ProviderModule,
  ],
  controllers: [PresenceController],
  providers: [PresenceService],
  exports: [PresenceService],
})
export class PresenceModule {}
