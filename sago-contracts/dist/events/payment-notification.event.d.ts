/**
 * DESTINED FOR THE PRIVATE PACKAGE `@sago/contracts`
 * (`events/payment-notification.event`). Kept in src/contracts/ only because a
 * private npm package cannot be published from this repo.
 *
 * Payload of the BullMQ queue "payment-notifications" (sago-payments →
 * sago-api). Architecture doc §5: queue names must not change during the
 * migration or in-flight jobs are dropped at cutover.
 */
import { z } from 'zod';
/** DO NOT RENAME — sago-api's worker reads this exact queue name. */
export declare const PAYMENT_NOTIFICATIONS_QUEUE = "payment-notifications";
/**
 * BullMQ *job names* on that queue. Verbatim from
 * sago-mente-payment-gateway/src/lib/queue.ts (`JobType`).
 */
export declare const paymentNotificationJobTypeSchema: z.ZodEnum<["payment.confirm", "payment.failed", "subscription.update", "refund.complete", "payment_method.update", "invoice.upcoming", "setup_intent.update", "customer.update", "charge.dispute"]>;
export type PaymentNotificationJobType = z.infer<typeof paymentNotificationJobTypeSchema>;
/**
 * The job data envelope. Shape is fixed by the Express implementation:
 * `{ callbackPath, payload, enqueuedAt }`.
 */
export declare const paymentNotificationJobSchema: z.ZodObject<{
    callbackPath: z.ZodString;
    payload: z.ZodUnknown;
    enqueuedAt: z.ZodString;
}, "strip", z.ZodTypeAny, {
    callbackPath: string;
    enqueuedAt: string;
    payload?: unknown;
}, {
    callbackPath: string;
    enqueuedAt: string;
    payload?: unknown;
}>;
export type PaymentNotificationJob = z.infer<typeof paymentNotificationJobSchema>;
/**
 * Queue carrying raw Stripe events from the HTTP edge to the processor.
 *
 * NEW in the NestJS port — it does not exist in the Express service, so nothing
 * is being renamed. It closes the defect in webhook.routes.ts:33-40 where the
 * event was processed *after* the 200 had been written and was lost if the
 * process died.
 */
export declare const STRIPE_WEBHOOK_QUEUE = "stripe-webhooks";
export declare const stripeWebhookJobSchema: z.ZodObject<{
    eventId: z.ZodString;
    eventType: z.ZodString;
    /** The verified Stripe.Event, serialised. */
    event: z.ZodRecord<z.ZodString, z.ZodUnknown>;
    receivedAt: z.ZodString;
}, "strip", z.ZodTypeAny, {
    eventId: string;
    eventType: string;
    event: Record<string, unknown>;
    receivedAt: string;
}, {
    eventId: string;
    eventType: string;
    event: Record<string, unknown>;
    receivedAt: string;
}>;
export type StripeWebhookJob = z.infer<typeof stripeWebhookJobSchema>;
export declare const STRIPE_WEBHOOK_JOB_NAME = "stripe.event";
