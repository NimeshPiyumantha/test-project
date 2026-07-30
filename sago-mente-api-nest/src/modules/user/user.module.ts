import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  USER_PROFILE_MODEL,
  UserProfileSchema,
} from './domain/user-profile.schema';

/**
 * Slice 1 of the user module: the UserProfile schema (data layer), registered so
 * downstream modules can inject the model and so its indexes build at boot.
 * The controllers/service (~3k lines) land in later slices — they depend on the
 * membership-numbering, subscription, notification and files ports.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: USER_PROFILE_MODEL, schema: UserProfileSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class UserModule {}
