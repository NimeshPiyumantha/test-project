/**
 * SEAM — `SubscriptionCheckoutIntent` (subscription/subscription-checkout-intent.model.ts)
 * is NOT ported. The internal service only ever does `updateOne` on it (mark a
 * checkout intent completed/failed), so a LOOSE (`strict: false`) model bound to
 * the `subscriptioncheckoutintents` collection preserves the call verbatim.
 * Deleted once the real model is ported.
 */
import { Schema } from 'mongoose';

export const CHECKOUT_INTENT_MODEL = 'SubscriptionCheckoutIntent';

export const CheckoutIntentSeamSchema = new Schema(
  {},
  { strict: false, collection: 'subscriptioncheckoutintents', timestamps: true },
);
