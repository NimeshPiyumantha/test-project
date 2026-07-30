/**
 * Ported verbatim from `sago-mente-backend/src/modules/presence/presence.model.ts`.
 * Kept as a RAW mongoose Schema so the unique/indexed `userId`, the
 * `default: Date.now` on `lastSeenAt` and the 30-day TTL index on `lastSeenAt`
 * are preserved byte-for-byte. Registered with @nestjs/mongoose via
 * `MongooseModule.forFeature([{ name: 'UserPresence', schema: UserPresenceSchema }])`.
 * Model name `UserPresence` → collection `userpresences` (frozen).
 */
import { Schema, type InferSchemaType } from 'mongoose';

const userPresenceSchema = new Schema(
  {
    userId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    lastSeenAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { timestamps: true },
);

userPresenceSchema.index(
  { lastSeenAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 },
);

export type UserPresenceDocument = InferSchemaType<typeof userPresenceSchema>;

export const PRESENCE_MODEL = 'UserPresence';
export const UserPresenceSchema = userPresenceSchema;
