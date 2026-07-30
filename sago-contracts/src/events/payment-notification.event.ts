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
export const PAYMENT_NOTIFICATIONS_QUEUE = 'payment-notifications';

/**
 * BullMQ *job names* on that queue. Verbatim from
 * sago-mente-payment-gateway/src/lib/queue.ts (`JobType`).
 */
export const paymentNotificationJobTypeSchema = z.enum([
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
export type PaymentNotificationJobType = z.infer<
  typeof paymentNotificationJobTypeSchema
>;

/**
 * The job data envelope. Shape is fixed by the Express implementation:
 * `{ callbackPath, payload, enqueuedAt }`.
 */
export const paymentNotificationJobSchema = z.object({
  callbackPath: z.string().min(1),
  payload: z.unknown(),
  enqueuedAt: z.string(),
});
export type PaymentNotificationJob = z.infer<
  typeof paymentNotificationJobSchema
>;

/**
 * Queue carrying raw Stripe events from the HTTP edge to the processor.
 *
 * NEW in the NestJS port — it does not exist in the Express service, so nothing
 * is being renamed. It closes the defect in webhook.routes.ts:33-40 where the
 * event was processed *after* the 200 had been written and was lost if the
 * process died.
 */
export const STRIPE_WEBHOOK_QUEUE = 'stripe-webhooks';

export const stripeWebhookJobSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.string().min(1),
  /** The verified Stripe.Event, serialised. */
  event: z.record(z.unknown()),
  receivedAt: z.string(),
});
export type StripeWebhookJob = z.infer<typeof stripeWebhookJobSchema>;

export const STRIPE_WEBHOOK_JOB_NAME = 'stripe.event';
