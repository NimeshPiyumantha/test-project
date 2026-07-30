/**
 * Ported verbatim from `sago-mente-backend/src/modules/ratings/rating.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the field options, the
 * `reviewSource` enum, and — crucially — the partial-unique index on `bookingId`
 * (`rating_booking_unique`) are preserved byte-for-byte. Registered via
 * `MongooseModule.forFeature([{ name: 'Rating', schema: RatingSchema }])`.
 * Model name `Rating` → collection `ratings` (frozen).
 *
 * The `user`/`service`/`provider`/`bookingId` refs ("User"/"ServiceListing"/
 * "Provider"/"Booking") are declared exactly as the source has them; the service
 * never relies on Mongoose `.populate()` across them (those models are not all
 * registered on this connection) — it does manual joins instead (see the service).
 */
import { Document, Schema, Types } from 'mongoose';

export interface IRating {
  user: Types.ObjectId;
  service: Types.ObjectId;
  provider?: Types.ObjectId | null;
  bookingId?: Types.ObjectId | null;
  bookingCompletedAt?: Date | null;
  reviewSource: 'service' | 'booking';
  rating?: number;
  comment?: string;
  providerResponse?: string | null;
  providerRespondedAt?: Date | null;
  isVisible: boolean;
  hiddenReason?: string | null;
  helpfulCount: number;
  helpfulBy: string[];
  notHelpfulCount: number;
  notHelpfulBy: string[];
  createdAt: Date;
  updatedAt: Date;
}

export type RatingDocument = IRating & Document;

const ratingSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    service: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      required: true,
      index: true,
    },

    provider: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      index: true, // no required → safe for old data
    },

    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      index: true,
      default: null,
    },
    bookingCompletedAt: {
      type: Date,
      default: null,
      index: true,
    },
    reviewSource: {
      type: String,
      enum: ['service', 'booking'],
      default: 'service',
      index: true,
    },

    rating: {
      type: Number,
      required: false,
      min: 1,
      max: 5,
    },
    comment: {
      type: String,
      trim: true,
      maxlength: 500,
    },

    // Provider's reply to this review
    providerResponse: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    providerRespondedAt: {
      type: Date,
      default: null,
    },

    // Admin moderation
    isVisible: {
      type: Boolean,
      default: true,
      index: true,
    },
    hiddenReason: {
      type: String,
      trim: true,
      default: null,
    },

    // How many users found this review helpful
    helpfulCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Track which users marked this as helpful (prevents duplicate votes)
    helpfulBy: {
      type: [String],
      default: [],
    },
    // Track users who found this review not helpful.
    notHelpfulCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    notHelpfulBy: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true },
);

// One review is allowed for one completed booking. Same customer/provider/service
// pairs can be reviewed again when they belong to a different booking.
ratingSchema.index(
  { bookingId: 1 },
  {
    unique: true,
    name: 'rating_booking_unique',
    partialFilterExpression: { bookingId: { $type: 'objectId' } },
  },
);

export const RATING_MODEL = 'Rating';
export const RatingSchema = ratingSchema;
