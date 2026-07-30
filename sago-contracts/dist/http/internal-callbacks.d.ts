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
export declare const InternalCallbackPath: {
    readonly paymentConfirm: "/api/v1/internal/payment/confirm";
    readonly paymentFailed: "/api/v1/internal/payment/failed";
    readonly subscriptionUpdate: "/api/v1/internal/subscription/update";
    readonly refundComplete: "/api/v1/internal/refund/complete";
    readonly paymentMethodUpdate: "/api/v1/internal/payment-method/update";
    readonly invoiceNotify: "/api/v1/internal/invoice/notify";
    readonly setupIntentUpdate: "/api/v1/internal/setup-intent/update";
    readonly customerUpdate: "/api/v1/internal/customer/update";
    readonly chargeDispute: "/api/v1/internal/charge/dispute";
};
export type InternalCallbackPath = (typeof InternalCallbackPath)[keyof typeof InternalCallbackPath];
export declare const paymentConfirmPayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    bookingId: z.ZodString;
    transactionId: z.ZodString;
    stripePaymentIntentId: z.ZodString;
    stripeSessionId: z.ZodOptional<z.ZodString>;
    amount: z.ZodNumber;
    currency: z.ZodString;
    paidAt: z.ZodString;
}, "strip", z.ZodTypeAny, {
    bookingId: string;
    transactionId: string;
    stripePaymentIntentId: string;
    amount: number;
    currency: string;
    paidAt: string;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}, {
    bookingId: string;
    transactionId: string;
    stripePaymentIntentId: string;
    amount: number;
    currency: string;
    paidAt: string;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}>;
export type PaymentConfirmPayload = z.infer<typeof paymentConfirmPayloadSchema>;
export declare const paymentFailedPayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    bookingId: z.ZodString;
    transactionId: z.ZodString;
    reason: z.ZodString;
    stripeSessionId: z.ZodOptional<z.ZodString>;
    stripePaymentIntentId: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    bookingId: string;
    transactionId: string;
    reason: string;
    stripePaymentIntentId?: string | undefined;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}, {
    bookingId: string;
    transactionId: string;
    reason: string;
    stripePaymentIntentId?: string | undefined;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}>;
export type PaymentFailedPayload = z.infer<typeof paymentFailedPayloadSchema>;
export declare const subscriptionUpdatePayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    userId: z.ZodString;
    event: z.ZodEnum<["active", "renewed", "cancelled", "past_due", "expired", "auto_downgrade"]>;
    planId: z.ZodString;
    currentPeriodStart: z.ZodString;
    currentPeriodEnd: z.ZodString;
    stripeSubscriptionId: z.ZodString;
    stripeSessionId: z.ZodOptional<z.ZodString>;
    stripeInvoiceId: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    event: "active" | "renewed" | "cancelled" | "past_due" | "expired" | "auto_downgrade";
    userId: string;
    planId: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    stripeSubscriptionId: string;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    stripeInvoiceId?: string | undefined;
}, {
    event: "active" | "renewed" | "cancelled" | "past_due" | "expired" | "auto_downgrade";
    userId: string;
    planId: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    stripeSubscriptionId: string;
    stripeSessionId?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    stripeInvoiceId?: string | undefined;
}>;
export type SubscriptionUpdatePayload = z.infer<typeof subscriptionUpdatePayloadSchema>;
export declare const refundCompletePayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    transactionId: z.ZodString;
    refundId: z.ZodString;
    amount: z.ZodNumber;
    status: z.ZodEnum<["succeeded", "failed"]>;
}, "strip", z.ZodTypeAny, {
    status: "succeeded" | "failed";
    transactionId: string;
    amount: number;
    refundId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}, {
    status: "succeeded" | "failed";
    transactionId: string;
    amount: number;
    refundId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}>;
export type RefundCompletePayload = z.infer<typeof refundCompletePayloadSchema>;
export declare const paymentMethodUpdatePayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    userId: z.ZodString;
    event: z.ZodEnum<["attached", "detached", "updated", "auto_updated"]>;
    paymentMethodId: z.ZodString;
    brand: z.ZodOptional<z.ZodString>;
    last4: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    event: "attached" | "detached" | "updated" | "auto_updated";
    userId: string;
    paymentMethodId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    brand?: string | undefined;
    last4?: string | undefined;
}, {
    event: "attached" | "detached" | "updated" | "auto_updated";
    userId: string;
    paymentMethodId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    brand?: string | undefined;
    last4?: string | undefined;
}>;
export type PaymentMethodUpdatePayload = z.infer<typeof paymentMethodUpdatePayloadSchema>;
export declare const invoiceNotifyPayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    userId: z.ZodString;
    event: z.ZodEnum<["upcoming", "created", "finalized", "payment_action_required"]>;
    stripeInvoiceId: z.ZodString;
    stripeSubscriptionId: z.ZodOptional<z.ZodString>;
    amountDue: z.ZodNumber;
    currency: z.ZodString;
    dueDate: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    event: "upcoming" | "created" | "finalized" | "payment_action_required";
    currency: string;
    userId: string;
    stripeInvoiceId: string;
    amountDue: number;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    stripeSubscriptionId?: string | undefined;
    dueDate?: string | undefined;
}, {
    event: "upcoming" | "created" | "finalized" | "payment_action_required";
    currency: string;
    userId: string;
    stripeInvoiceId: string;
    amountDue: number;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    stripeSubscriptionId?: string | undefined;
    dueDate?: string | undefined;
}>;
export type InvoiceNotifyPayload = z.infer<typeof invoiceNotifyPayloadSchema>;
export declare const setupIntentPayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    userId: z.ZodString;
    event: z.ZodEnum<["succeeded", "failed", "canceled"]>;
    setupIntentId: z.ZodString;
    paymentMethodId: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    event: "succeeded" | "failed" | "canceled";
    userId: string;
    setupIntentId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    paymentMethodId?: string | undefined;
}, {
    event: "succeeded" | "failed" | "canceled";
    userId: string;
    setupIntentId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    paymentMethodId?: string | undefined;
}>;
export type SetupIntentPayload = z.infer<typeof setupIntentPayloadSchema>;
export declare const customerUpdatePayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    userId: z.ZodString;
    event: z.ZodEnum<["created", "updated", "deleted"]>;
    stripeCustomerId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    event: "updated" | "created" | "deleted";
    userId: string;
    stripeCustomerId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}, {
    event: "updated" | "created" | "deleted";
    userId: string;
    stripeCustomerId: string;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
}>;
export type CustomerUpdatePayload = z.infer<typeof customerUpdatePayloadSchema>;
export declare const chargeDisputePayloadSchema: z.ZodObject<{
    stripeEventId: z.ZodOptional<z.ZodString>;
    stripeEventType: z.ZodOptional<z.ZodString>;
    transactionId: z.ZodString;
    event: z.ZodEnum<["created", "closed"]>;
    disputeId: z.ZodString;
    amount: z.ZodNumber;
    currency: z.ZodString;
    reason: z.ZodOptional<z.ZodString>;
    status: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    event: "created" | "closed";
    transactionId: string;
    amount: number;
    currency: string;
    disputeId: string;
    status?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    reason?: string | undefined;
}, {
    event: "created" | "closed";
    transactionId: string;
    amount: number;
    currency: string;
    disputeId: string;
    status?: string | undefined;
    stripeEventId?: string | undefined;
    stripeEventType?: string | undefined;
    reason?: string | undefined;
}>;
export type ChargeDisputePayload = z.infer<typeof chargeDisputePayloadSchema>;
