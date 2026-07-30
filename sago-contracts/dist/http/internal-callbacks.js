"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.chargeDisputePayloadSchema = exports.customerUpdatePayloadSchema = exports.setupIntentPayloadSchema = exports.invoiceNotifyPayloadSchema = exports.paymentMethodUpdatePayloadSchema = exports.refundCompletePayloadSchema = exports.subscriptionUpdatePayloadSchema = exports.paymentFailedPayloadSchema = exports.paymentConfirmPayloadSchema = exports.InternalCallbackPath = void 0;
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
const zod_1 = require("zod");
/** Every callback may carry the originating Stripe event for traceability. */
const stripeEventMeta = {
    stripeEventId: zod_1.z.string().optional(),
    stripeEventType: zod_1.z.string().optional(),
};
exports.InternalCallbackPath = {
    paymentConfirm: '/api/v1/internal/payment/confirm',
    paymentFailed: '/api/v1/internal/payment/failed',
    subscriptionUpdate: '/api/v1/internal/subscription/update',
    refundComplete: '/api/v1/internal/refund/complete',
    paymentMethodUpdate: '/api/v1/internal/payment-method/update',
    invoiceNotify: '/api/v1/internal/invoice/notify',
    setupIntentUpdate: '/api/v1/internal/setup-intent/update',
    customerUpdate: '/api/v1/internal/customer/update',
    chargeDispute: '/api/v1/internal/charge/dispute',
};
exports.paymentConfirmPayloadSchema = zod_1.z.object({
    bookingId: zod_1.z.string(),
    transactionId: zod_1.z.string(),
    stripePaymentIntentId: zod_1.z.string(),
    stripeSessionId: zod_1.z.string().optional(),
    amount: zod_1.z.number(),
    currency: zod_1.z.string(),
    paidAt: zod_1.z.string(),
    ...stripeEventMeta,
});
exports.paymentFailedPayloadSchema = zod_1.z.object({
    bookingId: zod_1.z.string(),
    transactionId: zod_1.z.string(),
    reason: zod_1.z.string(),
    stripeSessionId: zod_1.z.string().optional(),
    stripePaymentIntentId: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
exports.subscriptionUpdatePayloadSchema = zod_1.z.object({
    userId: zod_1.z.string(),
    event: zod_1.z.enum([
        'active',
        'renewed',
        'cancelled',
        'past_due',
        'expired',
        'auto_downgrade',
    ]),
    planId: zod_1.z.string(),
    currentPeriodStart: zod_1.z.string(),
    currentPeriodEnd: zod_1.z.string(),
    stripeSubscriptionId: zod_1.z.string(),
    stripeSessionId: zod_1.z.string().optional(),
    stripeInvoiceId: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
exports.refundCompletePayloadSchema = zod_1.z.object({
    transactionId: zod_1.z.string(),
    refundId: zod_1.z.string(),
    amount: zod_1.z.number(),
    status: zod_1.z.enum(['succeeded', 'failed']),
    ...stripeEventMeta,
});
exports.paymentMethodUpdatePayloadSchema = zod_1.z.object({
    userId: zod_1.z.string(),
    event: zod_1.z.enum(['attached', 'detached', 'updated', 'auto_updated']),
    paymentMethodId: zod_1.z.string(),
    brand: zod_1.z.string().optional(),
    last4: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
exports.invoiceNotifyPayloadSchema = zod_1.z.object({
    userId: zod_1.z.string(),
    event: zod_1.z.enum([
        'upcoming',
        'created',
        'finalized',
        'payment_action_required',
    ]),
    stripeInvoiceId: zod_1.z.string(),
    stripeSubscriptionId: zod_1.z.string().optional(),
    amountDue: zod_1.z.number(),
    currency: zod_1.z.string(),
    dueDate: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
exports.setupIntentPayloadSchema = zod_1.z.object({
    userId: zod_1.z.string(),
    event: zod_1.z.enum(['succeeded', 'failed', 'canceled']),
    setupIntentId: zod_1.z.string(),
    paymentMethodId: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
exports.customerUpdatePayloadSchema = zod_1.z.object({
    userId: zod_1.z.string(),
    event: zod_1.z.enum(['created', 'updated', 'deleted']),
    stripeCustomerId: zod_1.z.string(),
    ...stripeEventMeta,
});
exports.chargeDisputePayloadSchema = zod_1.z.object({
    transactionId: zod_1.z.string(),
    event: zod_1.z.enum(['created', 'closed']),
    disputeId: zod_1.z.string(),
    amount: zod_1.z.number(),
    currency: zod_1.z.string(),
    reason: zod_1.z.string().optional(),
    status: zod_1.z.string().optional(),
    ...stripeEventMeta,
});
