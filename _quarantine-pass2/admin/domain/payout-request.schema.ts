/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/payout/payout.model.ts`.
 *
 * The payout module is NOT ported yet (it also mounts provider routes under
 * `/api/v1/providers`), but the admin route table owns the `/admin/payout-requests`
 * endpoints, which operate on this collection. Registering the schema here (admin
 * SEAM) keeps the admin module self-contained; when the payout module lands it
 * registers its own identical copy on the same `payoutrequests` collection
 * (@nestjs/mongoose dedupes the model registration per connection).
 *
 * `uploadedFileSchema` is imported from the ported provider domain so the embedded
 * transferReceipt sub-document is byte-identical to the backend.
 */
import { Schema, Document, Model, Types } from 'mongoose';
import {
  uploadedFileSchema,
  type IUploadedFile,
} from '../../provider/domain/provider.schema';

export enum PayoutRequestStatus {
  REQUESTED = 'requested',
  APPROVED = 'approved',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  REJECTED = 'rejected',
  /** Temporarily suspended because a customer refund dispute is open on one or more included payments. */
  ON_HOLD = 'on_hold',
}

export interface IPayoutRequest extends Document {
  requestRef: string;
  providerId: Types.ObjectId;
  paymentIds: Types.ObjectId[];
  totalAmount: number;
  currency: string;
  status: PayoutRequestStatus;
  requestedAt: Date;
  reviewedAt?: Date | null;
  completedAt?: Date | null;
  reviewedBy?: string | null;
  rejectionReason?: string | null;
  bankTransferReference?: string | null;
  adminNotes?: string | null;
  /** Timestamp when this request was placed ON_HOLD due to a refund dispute. */
  heldAt?: Date | null;
  /** Human-readable reason for the hold, e.g. "Refund dispute opened by customer". */
  holdReason?: string | null;
  transferReceipt?: IUploadedFile | null;
  transferredBy?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const PAYOUT_REQUEST_MODEL = 'PayoutRequest';

export const PayoutRequestSchema = new Schema<IPayoutRequest>(
  {
    requestRef: { type: String, required: true, unique: true },
    providerId: { type: Schema.Types.ObjectId, ref: 'Provider', required: true, index: true },
    paymentIds: [{ type: Schema.Types.ObjectId, ref: 'Payment', required: true }],
    totalAmount: { type: Number, required: true },
    currency: { type: String, required: true, default: 'LKR' },
    status: {
      type: String,
      enum: Object.values(PayoutRequestStatus),
      default: PayoutRequestStatus.REQUESTED,
      index: true,
    },
    requestedAt: { type: Date, default: Date.now },
    reviewedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    reviewedBy: { type: String, default: null },
    rejectionReason: { type: String, default: null },
    bankTransferReference: { type: String, default: null },
    adminNotes: { type: String, default: null },
    transferReceipt: { type: uploadedFileSchema, default: null },
    transferredBy: { type: String, default: null },
    heldAt: { type: Date, default: null },
    holdReason: { type: String, default: null },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
  },
);
