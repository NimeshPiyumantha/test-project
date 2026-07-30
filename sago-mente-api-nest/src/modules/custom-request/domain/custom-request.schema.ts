/**
 * Ported verbatim from `sago-mente-backend/src/modules/custom-request/custom-request.model.ts`.
 * Kept as a RAW mongoose Schema (see the user/provider schemas for why) so the
 * `requestRef` default generator, the sub-schemas, the enum defaults and the
 * indexes are preserved byte-for-byte. Registered via
 * `MongooseModule.forFeature([{ name: CUSTOM_REQUEST_MODEL, schema: CustomRequestSchema }])`.
 * Model name `CustomRequest` → collection `customrequests` (frozen).
 *
 * Seam: the backend imported `Currency` from `../service/service.model`; here it
 * comes from the currency module (its single home) per the migration rule.
 */
import mongoose, { Schema, Document, Model } from 'mongoose';
import crypto from 'crypto';
import { Currency } from '../../currency/domain/currency.enum';

// ── Enums ─────────────────────────────────────────────────
export enum CustomRequestStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  CONFIRMED = 'confirmed',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  DELIVERED = 'delivered',
  COMPLETED = 'completed',
}

export enum Urgency {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

// ── Sub-document interfaces ───────────────────────────────
export interface ITimeSlot {
  from: string; // HH:mm
  to: string; // HH:mm
}

export interface IAttachment {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}

/** User-selected service location (structured address). */
export interface IServiceLocation {
  street?: string | null;
  city?: string | null;
  stateOrRegion?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

// ── Main interface ────────────────────────────────────────
export interface ICustomRequest extends Document {
  requestRef: string;
  userId: string;
  providerId?: mongoose.Types.ObjectId | null;

  title: string;
  description: string;
  categoryId?: mongoose.Types.ObjectId | null;

  // Budget
  budgetMin?: number | null;
  budgetMax?: number | null;
  currency?: string | null;

  // Schedule preferences
  preferredStartDate?: Date | null;
  preferredEndDate?: Date | null;
  preferredDaysOfWeek?: number[] | null;
  preferredTimeSlots?: ITimeSlot[] | null;

  // User-selected service location
  serviceLocation?: IServiceLocation | null;

  urgency?: Urgency | null;
  status: CustomRequestStatus;

  // Optional reference files (screenshots, PDFs, DOCs)
  attachments: IAttachment[];

  // Provider response
  rejectionReason?: string | null;

  createdAt: Date;
  updatedAt: Date;
}

export interface CustomRequestModel extends Model<ICustomRequest> {}

// ── Helper: generate request reference ───────────────────
function generateRequestRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CR-${date}-${rand}`;
}

// ── Time slot sub-schema ─────────────────────────────────
const timeSlotSchema = new Schema<ITimeSlot>(
  {
    from: { type: String, required: true, trim: true },
    to: { type: String, required: true, trim: true },
  },
  { _id: false },
);

// ── Attachment sub-schema ────────────────────────────────
const attachmentSchema = new Schema<IAttachment>(
  {
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    url: { type: String, required: true },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// ── Service location sub-schema ──────────────────────────
const serviceLocationSchema = new Schema<IServiceLocation>(
  {
    street: { type: String, trim: true, default: null },
    city: { type: String, trim: true, default: null },
    stateOrRegion: { type: String, trim: true, default: null },
    postalCode: { type: String, trim: true, default: null },
    country: { type: String, trim: true, default: null },
  },
  { _id: false },
);

// ── Schema ────────────────────────────────────────────────
const customRequestSchema = new Schema<ICustomRequest, CustomRequestModel>(
  {
    requestRef: {
      type: String,
      unique: true,
      default: generateRequestRef,
    },
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      index: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      default: null,
      index: true,
    },

    title: {
      type: String,
      required: [true, 'Title is required'],
      trim: true,
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      default: null,
    },

    // Budget
    budgetMin: { type: Number, default: null, min: 0 },
    budgetMax: { type: Number, default: null, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      default: Currency.LKR,
    },

    // Schedule preferences
    preferredStartDate: { type: Date, default: null },
    preferredEndDate: { type: Date, default: null },
    preferredDaysOfWeek: {
      type: [Number],
      default: null,
    },
    preferredTimeSlots: {
      type: [timeSlotSchema],
      default: null,
    },

    serviceLocation: {
      type: serviceLocationSchema,
      default: null,
    },

    urgency: {
      type: String,
      enum: Object.values(Urgency),
      default: Urgency.MEDIUM,
    },

    status: {
      type: String,
      enum: Object.values(CustomRequestStatus),
      default: CustomRequestStatus.PENDING,
      index: true,
    },

    attachments: { type: [attachmentSchema], default: [] },

    rejectionReason: { type: String, trim: true, default: null },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
customRequestSchema.index({ userId: 1, status: 1 });
customRequestSchema.index({ status: 1, createdAt: -1 });

export const CUSTOM_REQUEST_MODEL = 'CustomRequest';
export const CustomRequestSchema = customRequestSchema;
