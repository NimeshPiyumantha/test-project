/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/booking/booking.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the required-field
 * messages, the sub-schemas (participant / address / rescheduleRequest), the
 * `bookingRef` default generator, the `pre('validate')` invariant (serviceId OR
 * customRequestId), and ALL indexes (incl. the partial-unique `proposalId`
 * index) survive byte-for-byte. Model name `Booking` → collection `bookings`
 * (frozen — this module OWNS it; the internal module's loose `booking.seam`
 * duplicate should be retired to inject this real model).
 *
 * Seam: `Currency` enum → owned by the currency module
 * (`currency/domain/currency.enum`); the backend imported it from
 * `service/service.model` — same underlying enum.
 */
import mongoose, { Schema, Document, Model } from 'mongoose';
import crypto from 'crypto';
import { Currency } from '../../currency/domain/currency.enum';

// ── Enums ─────────────────────────────────────────────────
export enum BookingStatus {
  /** Awaiting Provider Approval — not payable yet. */
  PENDING = 'pending',
  /** Accepted – Awaiting Payment — provider accepted, "Pay Now" active, 3-day timer running. */
  ACCEPTED = 'accepted',
  /** Payment Secured / Confirmed — first accepted user paid; slot secured, calendars blocked. */
  CONFIRMED = 'confirmed',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  DELIVERED = 'delivered',
  COMPLETED = 'completed',
}

export enum PaymentStatus {
  UNPAID = 'unpaid',
  PAID = 'paid',
  REFUNDED = 'refunded',
}

/**
 * Discriminates the cause of an auto REJECTED / CANCELLED booking.
 * - provider_declined: the provider declined the request during review
 * - payment_expired: user did not pay within the 3-day window after acceptance
 * - slot_filled: another user paid and filled the slot first
 * - lost_race: this user paid but the slot was already full when payment cleared (auto-refunded)
 * - cancelled_by_user / cancelled_by_provider: explicit cancellation (drives display + refund rules)
 */
export enum BookingDeclineReason {
  PROVIDER_DECLINED = 'provider_declined',
  PAYMENT_EXPIRED = 'payment_expired',
  SLOT_FILLED = 'slot_filled',
  LOST_RACE = 'lost_race',
  CANCELLED_BY_USER = 'cancelled_by_user',
  CANCELLED_BY_PROVIDER = 'cancelled_by_provider',
}

export enum BookingCompletionSource {
  CUSTOMER = 'customer',
  PROVIDER = 'provider',
  SYSTEM = 'system',
  ADMIN = 'admin',
}

/** Lifecycle of a post-payment reschedule request (provider-approved). */
export enum RescheduleStatus {
  REQUESTED = 'requested',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export interface IRescheduleRequest {
  status: RescheduleStatus;
  requestedDate: Date;
  requestedEndDate?: Date | null;
  timeSlotFrom?: string | null;
  timeSlotTo?: string | null;
  note?: string | null;
  /** Price difference in LKR for the new date (positive = user owes more, negative = refund due). */
  priceDeltaLkr?: number | null;
  requestedAt: Date;
  respondedAt?: Date | null;
  providerResponseNote?: string | null;
}

// ── Sub-document interfaces ───────────────────────────────
export interface IParticipant {
  name: string;
  email?: string;
  phone?: string;
}

export interface IBookingAddress {
  street: string;
  city: string;
  state?: string | null;
  postalCode?: string | null;
  country: string;
}

// ── Main interface ────────────────────────────────────────
export interface IBooking extends Document {
  bookingRef: string;
  userId: string;
  providerId: mongoose.Types.ObjectId;
  /**
   * Set when the booking comes from a normal service-listing flow.
   * Null when the booking originates from a custom request (see `customRequestId`).
   */
  serviceId: mongoose.Types.ObjectId | null;
  serviceType: string;
  /** When the booking was created from a confirmed custom request. */
  customRequestId?: mongoose.Types.ObjectId | null;
  /** Proposal that was accepted to create this booking (set together with customRequestId). */
  proposalId?: mongoose.Types.ObjectId | null;

  // Schedule
  requestedDate: Date;
  requestedEndDate?: Date | null;
  requestedTimeSlot?: string | null;
  timeSlotFrom?: string | null; // "09:00"
  timeSlotTo?: string | null; // "10:00"
  alternativeDate?: Date | null;
  confirmedDate?: Date | null;
  confirmedEndDate?: Date | null;

  // Participants
  numberOfPax: number;
  participants: IParticipant[];

  // Pricing (snapshot from service at booking time)
  unitPrice: number;
  totalPrice: number;
  unitPriceLkr?: number | null;
  totalPriceLkr?: number | null;
  exchangeRateToLkr?: number | null;
  exchangeRateUpdatedAt?: Date | null;
  currency: string;
  priceType: string;
  slotDurationMinutes: number | null;

  // Status
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  /**
   * Deadline to pay before the booking auto-releases. Set on provider ACCEPTANCE
   * (acceptedAt + 3 days, shortened when the service date is sooner). Null while PENDING.
   */
  paymentDueAt?: Date | null;
  /** When the provider accepted the request and the 3-day payment window started. */
  acceptedAt?: Date | null;
  /** Why an auto REJECTED / CANCELLED booking was declined (see BookingDeclineReason). */
  declineReason?: BookingDeclineReason | null;
  /** When the booking was paid (mirrors payment.paidAt for slot bookkeeping). */
  paidAt?: Date | null;
  /** Post-payment reschedule request awaiting / resolved by provider review. */
  rescheduleRequest?: IRescheduleRequest | null;

  // Communication
  userMessage?: string | null;
  providerNotes?: string | null;
  rejectionReason?: string | null;
  cancellationReason?: string | null;
  /** Snapshot kept when a provider deletes the service listing after booking. */
  serviceDeletionReason?: string | null;
  serviceDeletedAt?: Date | null;
  serviceDeletedTitle?: string | null;

  // Delivery
  deliveryMethod: string;
  meetingLink?: string | null;
  venue?: string | null;
  customerAddress?: IBookingAddress | null;
  customerMapLink?: string | null;
  locationInstructions?: string | null;

  // Timestamps
  confirmedAt?: Date | null;
  deliveredAt?: Date | null;
  completedAt?: Date | null;
  cancelledAt?: Date | null;
  completionSource?: BookingCompletionSource | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BookingModel extends Model<IBooking> {}

// ── Helper: generate booking reference ────────────────────
function generateBookingRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BK-${date}-${rand}`;
}

// ── Participant sub-schema ────────────────────────────────
const participantSchema = new Schema<IParticipant>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, default: null },
    phone: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const bookingAddressSchema = new Schema<IBookingAddress>(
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
const bookingSchema = new Schema<IBooking, BookingModel>(
  {
    bookingRef: {
      type: String,
      unique: true,
      default: generateBookingRef,
    },
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      index: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      required: [true, 'Provider ID is required'],
      index: true,
    },
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      default: null,
      index: true,
    },
    serviceType: {
      type: String,
      required: true,
    },
    // Custom-request-sourced bookings (proposal accepted by user).
    // Either serviceId OR customRequestId must be set — validated below.
    customRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'CustomRequest',
      default: null,
      index: true,
    },
    proposalId: {
      type: Schema.Types.ObjectId,
      ref: 'Proposal',
      default: null,
    },

    // Schedule
    requestedDate: {
      type: Date,
      required: [true, 'Requested date is required'],
    },
    requestedEndDate: { type: Date, default: null },
    requestedTimeSlot: { type: String, trim: true, default: null },
    timeSlotFrom: { type: String, trim: true, default: null },
    timeSlotTo: { type: String, trim: true, default: null },
    alternativeDate: { type: Date, default: null },
    confirmedDate: { type: Date, default: null },
    confirmedEndDate: { type: Date, default: null },

    // Participants
    numberOfPax: {
      type: Number,
      required: [true, 'Number of participants is required'],
      min: [1, 'At least 1 participant'],
    },
    participants: {
      type: [participantSchema],
      default: [],
    },

    // Pricing
    unitPrice: { type: Number, required: true, min: 0 },
    totalPrice: { type: Number, required: true, min: 0 },
    unitPriceLkr: { type: Number, default: null, min: 0 },
    totalPriceLkr: { type: Number, default: null, min: 0 },
    exchangeRateToLkr: { type: Number, default: null, min: 0 },
    exchangeRateUpdatedAt: { type: Date, default: null },
    currency: {
      type: String,
      enum: Object.values(Currency),
      required: true,
      default: Currency.MYR,
    },
    priceType: { type: String, required: true },
    slotDurationMinutes: { type: Number, default: null, min: 0 },

    // Status
    status: {
      type: String,
      enum: Object.values(BookingStatus),
      default: BookingStatus.PENDING,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: Object.values(PaymentStatus),
      default: PaymentStatus.UNPAID,
    },
    paymentDueAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    declineReason: {
      type: String,
      enum: Object.values(BookingDeclineReason),
      default: null,
    },
    paidAt: { type: Date, default: null },
    rescheduleRequest: {
      type: new Schema<IRescheduleRequest>(
        {
          status: {
            type: String,
            enum: Object.values(RescheduleStatus),
            required: true,
          },
          requestedDate: { type: Date, required: true },
          requestedEndDate: { type: Date, default: null },
          timeSlotFrom: { type: String, trim: true, default: null },
          timeSlotTo: { type: String, trim: true, default: null },
          note: { type: String, trim: true, default: null },
          priceDeltaLkr: { type: Number, default: null },
          requestedAt: { type: Date, required: true },
          respondedAt: { type: Date, default: null },
          providerResponseNote: { type: String, trim: true, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    // Communication
    userMessage: { type: String, trim: true, default: null },
    providerNotes: { type: String, trim: true, default: null },
    rejectionReason: { type: String, trim: true, default: null },
    cancellationReason: { type: String, trim: true, default: null },
    serviceDeletionReason: { type: String, trim: true, default: null },
    serviceDeletedAt: { type: Date, default: null },
    serviceDeletedTitle: { type: String, trim: true, default: null },

    // Delivery
    deliveryMethod: { type: String, required: true },
    meetingLink: { type: String, trim: true, default: null },
    venue: { type: String, trim: true, default: null },
    customerAddress: { type: bookingAddressSchema, default: null },
    customerMapLink: { type: String, trim: true, default: null },
    locationInstructions: { type: String, trim: true, default: null },

    // Timestamps
    confirmedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    completionSource: {
      type: String,
      enum: Object.values(BookingCompletionSource),
      default: null,
    },
  },
  { timestamps: true },
);

// ── Validators ────────────────────────────────────────────
// Every booking is either tied to a real service listing OR sourced from an
// accepted custom-request proposal. Reject any document that has neither.
bookingSchema.pre('validate', function (next) {
  if (!this.serviceId && !this.customRequestId) {
    return next(new Error('Either serviceId or customRequestId must be set'));
  }
  next();
});

// ── Indexes ───────────────────────────────────────────────
bookingSchema.index({ userId: 1, status: 1 });
bookingSchema.index({ providerId: 1, status: 1 });
bookingSchema.index({ requestedDate: 1 });
// Slot availability: count bookings per service + date + slot
bookingSchema.index({ serviceId: 1, requestedDate: 1, timeSlotFrom: 1, timeSlotTo: 1, status: 1 });
// 3-day payment-window expiry sweep (race-to-pay, starts on provider acceptance)
bookingSchema.index({ status: 1, paymentDueAt: 1 });
// NOTE: the atomic "first to pay wins" guard is enforced by the SlotCapacity
// counter collection (see slot-capacity.schema.ts) — not by a unique index here,
// because group/multi-capacity slots legitimately hold multiple paid bookings.
// One booking per accepted proposal (idempotent on retry)
bookingSchema.index(
  { proposalId: 1 },
  { unique: true, partialFilterExpression: { proposalId: { $type: 'objectId' } } },
);

export const BOOKING_MODEL = 'Booking';
export const BookingSchema = bookingSchema;
