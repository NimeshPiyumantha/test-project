/**
 * Ported verbatim from `sago-mente-backend/src/modules/calendar/calendar.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the required-field
 * messages, the `bookingId` ref, the `timestamps` option and the two indexes
 * (single `providerId` index + the compound unique `{ providerId, date }`) are
 * preserved byte-for-byte. Registered with @nestjs/mongoose via
 * `MongooseModule.forFeature([{ name: 'BlockedDate', schema: BlockedDateSchema }])`.
 * Model name `BlockedDate` → collection `blockeddates` (frozen).
 */
import mongoose, { Document, Model, Schema } from 'mongoose';

export interface IBlockedDate extends Document {
  providerId: string;
  date: Date;
  endDate?: Date | null;
  reason?: string | null;
  isAutoBlocked: boolean;
  bookingId?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BlockedDateModel extends Model<IBlockedDate> {}

const blockedDateSchema = new Schema<IBlockedDate, BlockedDateModel>(
  {
    providerId: {
      type: String,
      required: [true, 'Provider ID is required'],
      index: true,
    },
    date: {
      type: Date,
      required: [true, 'Date is required'],
    },
    endDate: { type: Date, default: null },
    reason: { type: String, trim: true, default: null },
    isAutoBlocked: { type: Boolean, default: false },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
  },
  { timestamps: true },
);

// Prevent duplicate blocks for same provider + date
blockedDateSchema.index({ providerId: 1, date: 1 }, { unique: true });

export const BLOCKED_DATE_MODEL = 'BlockedDate';
export const BlockedDateSchema = blockedDateSchema;
