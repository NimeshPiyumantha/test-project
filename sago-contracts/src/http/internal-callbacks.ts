/**
 * DESTINED FOR THE PRIVATE PACKAGE `@sago/contracts` (`http/internal-callbacks`).
 * Kept in src/contracts/ only because a private npm package cannot be published
 * from this repo.
 *
 * These are the bodies sago-payments POSTs to sago-api's `/api/v1/internal/*`
 * endpoints (directly, or wrapped in a `payment-notifications` queue job).
 * Producer validates on publish; the consumer in sago-api validates on receive.
 *
 * Field names and optionality are taken verbatim from
 * sago-mente-payment-gateway/src/types/index.ts — do not "tidy" them.
 */
import { z } from 'zod';

/** Every callback may carry the originating Stripe event for traceability. */
const stripeEventMeta = {
  stripeEventId: z.string().optional(),
  stripeEventType: z.string().optional(),
};

export const InternalCallbackPath = {
  paymentConfirm: '/api/v1/internal/payment/confirm',
  paymentFailed: '/api/v1/internal/payment/failed',
  subscriptionUpdate: '/api/v1/internal/subscription/update',
  refundComplete: '/api/v1/internal/refund/complete',
  paymentMethodUpdate: '/api/v1/internal/payment-method/update',
  invoiceNotify: '/api/v1/internal/invoice/notify',
  setupIntentUpdate: '/api/v1/internal/setup-intent/update',
  customerUpdate: '/api/v1/internal/customer/update',
  chargeDispute: '/api/v1/internal/charge/dispute',
} as const;

export type InternalCallbackPath =
  (typeof InternalCallbackPath)[keyof typeof InternalCallbackPath];

export const paymentConfirmPayloadSchema = z.object({
  bookingId: z.string(),
  transactionId: z.string(),
  stripePaymentIntentId: z.string(),
  stripeSessionId: z.string().optional(),
  amount: z.number(),
  currency: z.string(),
  paidAt: z.string(),
  ...stripeEventMeta,
});
export type PaymentConfirmPayload = z.infer<typeof paymentConfirmPayloadSchema>;

export const paymentFailedPayloadSchema = z.object({
  bookingId: z.string(),
  transactionId: z.string(),
  reason: z.string(),
  stripeSessionId: z.string().optional(),
  stripePaymentIntentId: z.string().optional(),
  ...stripeEventMeta,
});
export type PaymentFailedPayload = z.infer<typeof paymentFailedPayloadSchema>;

export const subscriptionUpdatePayloadSchema = z.object({
  userId: z.string(),
  event: z.enum([
    'active',
    'renewed',
    'cancelled',
    'past_due',
    'expired',
    'auto_downgrade',
  ]),
  planId: z.string(),
  currentPeriodStart: z.string(),
  currentPeriodEnd: z.string(),
  stripeSubscriptionId: z.string(),
  stripeSessionId: z.string().optional(),
  stripeInvoiceId: z.string().optional(),
  ...stripeEventMeta,
});
export type SubscriptionUpdatePayload = z.infer<
  typeof subscriptionUpdatePayloadSchema
>;

export const refundCompletePayloadSchema = z.object({
  transactionId: z.string(),
  refundId: z.string(),
  amount: z.number(),
  status: z.enum(['succeeded', 'failed']),
  ...stripeEventMeta,
});
export type RefundCompletePayload = z.infer<typeof refundCompletePayloadSchema>;

export const paymentMethodUpdatePayloadSchema = z.object({
  userId: z.string(),
  event: z.enum(['attached', 'detached', 'updated', 'auto_updated']),
  paymentMethodId: z.string(),
  brand: z.string().optional(),
  last4: z.string().optional(),
  ...stripeEventMeta,
});
export type PaymentMethodUpdatePayload = z.infer<
  typeof paymentMethodUpdatePayloadSchema
>;

export const invoiceNotifyPayloadSchema = z.object({
  userId: z.string(),
  event: z.enum([
    'upcoming',
    'created',
    'finalized',
    'payment_action_required',
  ]),
  stripeInvoiceId: z.string(),
  stripeSubscriptionId: z.string().optional(),
  amountDue: z.number(),
  currency: z.string(),
  dueDate: z.string().optional(),
  ...stripeEventMeta,
});
export type InvoiceNotifyPayload = z.infer<typeof invoiceNotifyPayloadSchema>;

export const setupIntentPayloadSchema = z.object({
  userId: z.string(),
  event: z.enum(['succeeded', 'failed', 'canceled']),
  setupIntentId: z.string(),
  paymentMethodId: z.string().optional(),
  ...stripeEventMeta,
});
export type SetupIntentPayload = z.infer<typeof setupIntentPayloadSchema>;

export const customerUpdatePayloadSchema = z.object({
  userId: z.string(),
  event: z.enum(['created', 'updated', 'deleted']),
  stripeCustomerId: z.string(),
  ...stripeEventMeta,
});
export type CustomerUpdatePayload = z.infer<typeof customerUpdatePayloadSchema>;

export const chargeDisputePayloadSchema = z.object({
  transactionId: z.string(),
  event: z.enum(['created', 'closed']),
  disputeId: z.string(),
  amount: z.number(),
  currency: z.string(),
  reason: z.string().optional(),
  status: z.string().optional(),
  ...stripeEventMeta,
});
export type ChargeDisputePayload = z.infer<typeof chargeDisputePayloadSchema>;
