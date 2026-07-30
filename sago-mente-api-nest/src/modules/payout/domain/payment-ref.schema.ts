/**
 * SEAM — the `payment` module is NOT yet ported, but the payout service both
 * reads Payment docs directly (`.find(...).lean()`, `.updateMany(...)`) and
 * `.populate()`s them off the PayoutRequest `paymentIds` ref ("Payment").
 * Mongoose `populate()` requires the referenced model to be registered on the
 * connection, so a raw @InjectConnection collection alone is not enough here.
 *
 * This loose (`strict:false`) schema registers the model NAME "Payment" against
 * the frozen `payments` collection so populate resolves and direct `.lean()`
 * reads return every DB field. When the real payment module lands, DELETE this
 * and this module's forFeature entry for it, and import that module instead —
 * its canonical schema owns the collection.
 *
 * The enum LITERALS below mirror the (unported) payment module's
 * `PaymentStatusEnum` / `PayoutStatus` / `RefundRequestStatus` +
 * `PayoutEligibilityPolicy.getActiveDisputeStatuses()`, so the payout query/
 * update logic stays byte-identical. Replace with the real imports when payment
 * ports.
 */
import { Schema } from 'mongoose';

export const PAYMENT_MODEL = 'Payment';

export const PaymentRefSchema = new Schema(
  {},
  { strict: false, collection: 'payments', timestamps: true },
);

// Seam: values copied from payment.model.ts.
export const PAYMENT_STATUS_PAID = 'paid'; // PaymentStatusEnum.PAID
export const PAYOUT_STATUS_PENDING = 'pending'; // PayoutStatus.PENDING
export const PAYOUT_STATUS_PAID = 'paid'; // PayoutStatus.PAID

// Seam: PayoutEligibilityPolicy.getActiveDisputeStatuses() —
// [RefundRequestStatus.PENDING_PROVIDER, RefundRequestStatus.PENDING_ADMIN].
export function getActiveDisputeStatuses(): string[] {
  return ['pending_provider', 'pending_admin'];
}
