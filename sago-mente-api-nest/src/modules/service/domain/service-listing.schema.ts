/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/service/service.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the required-field
 * messages, sub-schema validators, `pre('save')` hook and the address
 * conditional validator survive byte-for-byte. Model name `ServiceListing` →
 * collection `servicelistings` (frozen — matches the complaint module's seam).
 *
 * Seams (import, do not redeclare):
 *   - `Currency` enum → the currency module owns it (`currency/domain/currency.enum`).
 *   - `IStoredFile` → the files building block (`files/file-storage.service`).
 * All other enums (PriceType, Duration, DeliveryMethod, …) stay service-owned.
 */
import mongoose, { Schema, Document, Model } from 'mongoose';
import type { IStoredFile } from '../../files/file-storage.service';
import { Currency } from '../../currency/domain/currency.enum';

export { Currency };

// ── Enums ─────────────────────────────────────────────────
export enum PriceType {
  PROJECT_BASE = 'project_base',
  HOURLY_PAY = 'hourly_pay',
  FIXED_PRICE = 'fixed_price',
}

export enum Duration {
  ONE_HOUR = '1_hour',
  TWO_HOURS = '2_hours',
  THREE_HOURS = '3_hours',
  FOUR_HOURS = '4_hours',
  ONE_DAY = '1_day',
  TWO_DAYS = '2_days',
}

export enum DeliveryMethod {
  ONLINE = 'online',
  ON_SITE = 'on_site',
  HYBRID = 'hybrid',
}

export enum DeliveryModeDetail {
  PROVIDER_LOCATION = 'provider_location',
  PROVIDER_LOCATION_ONLINE = 'provider_location_online',
  CUSTOMER_LOCATION = 'customer_location',
  ONLINE_ONLY = 'online_only',
  CUSTOMER_LOCATION_ONLINE = 'customer_location_online',
}

export enum ServiceStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  ARCHIVED = 'archived',
}

// ── Sub-document interfaces ───────────────────────────────
export interface IDeliveryLocations {
  local: boolean;
  international: boolean;
}

export interface IServiceAvailability {
  months: number[]; // 1–12
  daysOfWeek: number[]; // 0–6 (Sun–Sat)
  weeksOfMonth?: number[] | null; // 1–4 (optional)
}

export interface IServiceTimeSlot {
  from: string; // "09:00"
  to: string; // "17:00"
}

// ── Address sub-document interface ───────────────────────
export interface IServiceAddress {
  street: string;
  city: string;
  state?: string | null;
  postalCode?: string | null;
  country: string;
}

// ── Main interface ────────────────────────────────────────
export interface IServiceListing extends Document {
  providerId: mongoose.Types.ObjectId;

  /** Denormalized from Provider.isTestProvider — drives test-only visibility.
   *  Kept in sync on service create and when an admin toggles the provider. */
  isTestProvider: boolean;

  parentCategoryId: mongoose.Types.ObjectId;
  subCategoryId?: mongoose.Types.ObjectId | null;

  subject: string;
  objectives: string;
  description: string;

  targetGroup: string;
  keywords: string[];

  minPax: number;
  maxPax?: number | null;
  maxBookingsPerSlot: number;

  price: number;
  currency: string;
  priceType: PriceType;

  deliveryMethod: DeliveryMethod;
  deliveryModeDetail?: DeliveryModeDetail | null;
  providerMapLink?: string | null;
  onlinePlatform?: string | null;
  onlineJoinDetails?: string | null;
  deliveryLanguages: string[];
  deliveryLocations: IDeliveryLocations;
  serviceCountry?: string | null;
  address?: IServiceAddress | null;

  // Service period — start/end datetime defines the duration
  startDate: Date;
  endDate: Date;

  // Availability & scheduling
  availability: IServiceAvailability | null;
  timeSlots: IServiceTimeSlot[];

  // Files
  coverImage: IStoredFile | null;
  brochure: IStoredFile | null;

  brochureDownloadCount: number;
  clickCount: number;

  // ── Service type & training-program fields ────────────────
  /** Listing kind. Free-form (e.g. "service", "webinar", "class"); the value
   *  "training_program" unlocks the enrollment lifecycle. */
  serviceType: string;
  title?: string | null;

  // Training-program-only (serviceType === "training_program")
  curriculum?: string | null;
  level?: string | null;
  totalDuration?: string | null;
  totalLessons?: number | null;
  totalModules?: number | null;
  prerequisites?: string | null;
  learningOutcomes: string[];
  /** Capacity cap; null = unlimited. */
  maxEnrollments?: number | null;
  /** Active enrollments — incremented on enroll, decremented on cancel. */
  enrollmentCount: number;

  status: ServiceStatus;

  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceListingModel extends Model<IServiceListing> {
  findByProvider(providerId: string): Promise<IServiceListing[]>;
}

// ── File sub-document schema (matches IStoredFile) ────────
const storedFileSchema = new Schema(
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

// ── Availability sub-schema ───────────────────────────────
const availabilitySchema = new Schema<IServiceAvailability>(
  {
    months: { type: [Number], default: [] },
    daysOfWeek: { type: [Number], default: [] },
    weeksOfMonth: { type: [Number], default: null },
  },
  { _id: false },
);

// ── Time slot sub-schema ─────────────────────────────────
const timeSlotSchema = new Schema<IServiceTimeSlot>(
  {
    from: { type: String, required: true, trim: true },
    to: { type: String, required: true, trim: true },
  },
  { _id: false },
);

// ── Address sub-schema ──────────────────────────────────
const addressSchema = new Schema<IServiceAddress>(
  {
    street: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, trim: true, default: null },
    postalCode: { type: String, trim: true, default: null },
    country: { type: String, required: true, trim: true },
  },
  { _id: false },
);

// ── Schema ────────────────────────────────────────────────
const serviceListingSchema = new Schema<IServiceListing, ServiceListingModel>(
  {
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      required: [true, 'Provider ID is required'],
      index: true,
    },

    // Denormalized from Provider.isTestProvider (see IServiceListing)
    isTestProvider: { type: Boolean, default: false, index: true },

    parentCategoryId: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Parent category is required'],
      index: true,
    },
    subCategoryId: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      default: null,
    },

    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
    },
    objectives: {
      type: String,
      required: [true, 'Objectives are required'],
      trim: true,
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },

    targetGroup: {
      type: String,
      required: [true, 'Target group is required'],
      trim: true,
    },
    keywords: {
      type: [String],
      default: [],
    },

    minPax: {
      type: Number,
      required: [true, 'Minimum pax is required'],
      min: [1, 'Minimum pax must be at least 1'],
      default: 1,
    },
    maxPax: {
      type: Number,
      min: [1, 'Maximum pax must be at least 1'],
      default: null,
    },
    maxBookingsPerSlot: {
      type: Number,
      min: [1, 'Max bookings per slot must be at least 1'],
      default: 1,
    },

    price: {
      type: Number,
      required: [true, 'Price is required'],
      min: [0, 'Price cannot be negative'],
    },
    currency: {
      type: String,
      enum: Object.values(Currency),
      required: [true, 'Currency is required'],
      default: Currency.MYR,
      trim: true,
    },
    priceType: {
      type: String,
      enum: Object.values(PriceType),
      required: [true, 'Price type is required'],
    },

    deliveryMethod: {
      type: String,
      enum: Object.values(DeliveryMethod),
      required: [true, 'Delivery method is required'],
    },
    deliveryModeDetail: {
      type: String,
      enum: Object.values(DeliveryModeDetail),
      default: null,
    },
    providerMapLink: { type: String, trim: true, default: null },
    onlinePlatform: { type: String, trim: true, default: null },
    onlineJoinDetails: { type: String, trim: true, default: null },
    deliveryLanguages: {
      type: [String],
      required: [true, 'At least one delivery language is required'],
      validate: {
        validator: (v: string[]) => v.length > 0,
        message: 'At least one delivery language is required',
      },
    },
    deliveryLocations: {
      local: { type: Boolean, default: false },
      international: { type: Boolean, default: false },
    },
    serviceCountry: { type: String, trim: true, default: null },
    address: {
      type: addressSchema,
      default: null,
      validate: {
        validator: function (this: IServiceListing, val: IServiceAddress | null) {
          if (this.status === ServiceStatus.DRAFT) return true;
          if (
            (this.deliveryModeDetail === DeliveryModeDetail.PROVIDER_LOCATION ||
              this.deliveryModeDetail ===
                DeliveryModeDetail.PROVIDER_LOCATION_ONLINE) &&
            val == null
          ) {
            return false;
          }
          return true;
        },
        message: 'Address is required for services delivered at your location',
      },
    },

    // Service period — start/end datetime defines the duration
    startDate: {
      type: Date,
      required: [true, 'Start date is required'],
    },
    endDate: {
      type: Date,
      required: [true, 'End date is required'],
    },

    // Availability & scheduling
    availability: { type: availabilitySchema, default: null },
    timeSlots: { type: [timeSlotSchema], default: [] },

    // Files
    coverImage: { type: storedFileSchema, default: null },
    brochure: { type: storedFileSchema, default: null },

    brochureDownloadCount: { type: Number, default: 0 },
    clickCount: { type: Number, default: 0 },

    // ── Service type & training-program fields ────────────────
    serviceType: { type: String, trim: true, default: 'service', index: true },
    title: { type: String, trim: true, default: null },

    curriculum: { type: String, default: null },
    level: { type: String, trim: true, default: null },
    totalDuration: { type: String, trim: true, default: null },
    totalLessons: { type: Number, min: 0, default: null },
    totalModules: { type: Number, min: 0, default: null },
    prerequisites: { type: String, default: null },
    learningOutcomes: { type: [String], default: [] },
    maxEnrollments: { type: Number, min: 1, default: null },
    enrollmentCount: { type: Number, min: 0, default: 0 },

    status: {
      type: String,
      enum: Object.values(ServiceStatus),
      default: ServiceStatus.DRAFT,
      index: true,
    },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
serviceListingSchema.index({ subject: 'text', description: 'text', keywords: 'text' });
serviceListingSchema.index({ status: 1, parentCategoryId: 1 });
// Supports the browse "Language" filter (deliveryLanguages $in [...]).
serviceListingSchema.index({ deliveryLanguages: 1 });

// ── Indexes for date-range & slot queries ─────────────────
serviceListingSchema.index({ startDate: 1, endDate: 1 });

// ── Validation ────────────────────────────────────────────
serviceListingSchema.pre('save', function (next) {
  if (this.maxPax != null && this.maxPax < this.minPax) {
    return next(new Error('maxPax must be greater than or equal to minPax'));
  }
  if (this.endDate <= this.startDate) {
    return next(new Error('endDate must be after startDate'));
  }
  next();
});

// ── Static methods ────────────────────────────────────────
serviceListingSchema.statics.findByProvider = function (providerId: string) {
  return this.find({ providerId }).sort({ createdAt: -1 });
};

export const SERVICE_LISTING_MODEL = 'ServiceListing';
export const ServiceListingSchema = serviceListingSchema;
