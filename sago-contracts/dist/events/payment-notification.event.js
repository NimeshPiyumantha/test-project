"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STRIPE_WEBHOOK_JOB_NAME = exports.stripeWebhookJobSchema = exports.STRIPE_WEBHOOK_QUEUE = exports.paymentNotificationJobSchema = exports.paymentNotificationJobTypeSchema = exports.PAYMENT_NOTIFICATIONS_QUEUE = void 0;
/**
 * DESTINED FOR THE PRIVATE PACKAGE `@sago/contracts`
 * (`events/payment-notification.event`). Kept in src/contracts/ only because a
 * private npm package cannot be published from this repo.
 *
 * Payload of the BullMQ queue "payment-notifications" (sago-payments →
 * sago-api). Architecture doc §5: queue names must not change during the
 * migration or in-flight jobs are dropped at cutover.
 */
const zod_1 = require("zod");
/** DO NOT RENAME — sago-api's worker reads this exact queue name. */
exports.PAYMENT_NOTIFICATIONS_QUEUE = 'payment-notifications';
/**
 * BullMQ *job names* on that queue. Verbatim from
 * sago-mente-payment-gateway/src/lib/queue.ts (`JobType`).
 */
exports.paymentNotificationJobTypeSchema = zod_1.z.enum([
    'payment.confirm',
    'payment.failed',
    'subscription.update',
    'refund.complete',
    'payment_method.update',
    'invoice.upcoming',
    'setup_intent.update',
    'customer.update',
    'charge.dispute',
]);
/**
 * The job data envelope. Shape is fixed by the Express implementation:
 * `{ callbackPath, payload, enqueuedAt }`.
 */
exports.paymentNotificationJobSchema = zod_1.z.object({
    callbackPath: zod_1.z.string().min(1),
    payload: zod_1.z.unknown(),
    enqueuedAt: zod_1.z.string(),
});
/**
 * Queue carrying raw Stripe events from the HTTP edge to the processor.
 *
 * NEW in the NestJS port — it does not exist in the Express service, so nothing
 * is being renamed. It closes the defect in webhook.routes.ts:33-40 where the
 * event was processed *after* the 200 had been written and was lost if the
 * process died.
 */
exports.STRIPE_WEBHOOK_QUEUE = 'stripe-webhooks';
exports.stripeWebhookJobSchema = zod_1.z.object({
    eventId: zod_1.z.string().min(1),
    eventType: zod_1.z.string().min(1),
    /** The verified Stripe.Event, serialised. */
    event: zod_1.z.record(zod_1.z.unknown()),
    receivedAt: zod_1.z.string(),
});
exports.STRIPE_WEBHOOK_JOB_NAME = 'stripe.event';
