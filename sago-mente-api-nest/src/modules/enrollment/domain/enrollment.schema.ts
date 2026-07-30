/**
 * Ported verbatim from `sago-mente-backend/src/modules/enrollment/enrollment.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the enum
 * `Object.values(...)` constraint, the field defaults, the `timestamps`, the
 * partial-unique `{ userId, serviceId }` index (one active enrollment per user
 * per program) and the `{ serviceId, status }` index are preserved byte-for-byte.
 * Registered via `MongooseModule.forFeature([{ name: ENROLLMENT_MODEL, ... }])`.
 *   Enrollment → collection `enrollments` (frozen)
 */
import { HydratedDocument, Schema, Types } from 'mongoose';

// ── Enums ─────────────────────────────────────────────────
export enum EnrollmentStatus {
  ACTIVE = 'active',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
}

// ── Interface ─────────────────────────────────────────────
export interface IEnrollment {
  serviceId: Types.ObjectId; // training_program service
  userId: string; // Better Auth user ID
  status: EnrollmentStatus;
  enrolledAt: Date;
  completedAt: Date | null;
  cancelledAt: Date | null;
  paymentId: Types.ObjectId | null; // null if free program
  createdAt: Date;
  updatedAt: Date;
}
export type EnrollmentDocument = HydratedDocument<IEnrollment>;

// ── Schema ────────────────────────────────────────────────
const enrollmentSchema = new Schema(
  {
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      required: [true, 'Service ID is required'],
      index: true,
    },
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(EnrollmentStatus),
      default: EnrollmentStatus.ACTIVE,
      index: true,
    },
    enrolledAt: { type: Date, default: Date.now },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
    },
  },
  { timestamps: true },
);

// One active enrollment per user per program
enrollmentSchema.index(
  { userId: 1, serviceId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: EnrollmentStatus.ACTIVE },
  },
);

enrollmentSchema.index({ serviceId: 1, status: 1 });

export const ENROLLMENT_MODEL = 'Enrollment';
export const EnrollmentSchema = enrollmentSchema;
