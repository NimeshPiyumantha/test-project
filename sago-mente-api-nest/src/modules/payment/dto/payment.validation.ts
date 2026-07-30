/**
 * Ported VERBATIM from
 * `sago-mente-backend/src/modules/payment/payment.validation.ts`.
 * Body schemas stay wrapped as `{ body: ... }` for `ZodBodyPipe`; query schemas
 * stay wrapped as `{ query: ... }` for `ZodQueryPipe`.
 */
import { z } from 'zod';

const billingInfoSchema = z.object({
  name: z.string().min(1, 'Billing name is required').trim(),
  email: z.string().email('Valid billing email required').trim(),
  phone: z.string().trim().optional().nullable(),
  company: z.string().trim().optional().nullable(),
  address: z.string().trim().optional().nullable(),
});

export const createOrderSchema = z.object({
  body: z.object({
    bookingId: z.string().min(1, 'Booking ID is required'),
    paymentOption: z.enum(['pay_now', 'pay_later']),
    billingInfo: billingInfoSchema.optional().nullable(),
    paymentMethod: z.string().trim().optional().nullable(),
  }),
});

export const checkoutBookingSchema = z.object({
  body: z.object({
    bookingId: z.string().min(1, 'Booking ID is required'),
  }),
});

const dateString = z.string().refine((val) => !isNaN(Date.parse(val)), {
  message: 'Invalid date format (expected ISO 8601 e.g. 2026-01-15)',
});

export const paymentQuerySchema = z.object({
  query: z.object({
    status: z
      .enum([
        'pending',
        'processing',
        'awaiting_proof',
        'paid',
        'failed',
        'refunded',
        'cancelled',
      ])
      .optional(),
    paymentOption: z.enum(['pay_now', 'pay_later']).optional(),
    // Narrow to a single booking's payment (exact lookup by Booking _id).
    bookingId: z.string().trim().min(1).optional(),
    fromDate: dateString.optional(),
    toDate: dateString.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

export const providerEarningsQuerySchema = z.object({
  query: z.object({
    status: z.enum(['pending', 'hold', 'available']).optional(),
    fromDate: dateString.optional(),
    toDate: dateString.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

export const providerTransactionsQuerySchema = z.object({
  query: z.object({
    status: z
      .enum([
        'pending',
        'processing',
        'awaiting_proof',
        'paid',
        'failed',
        'refunded',
        'cancelled',
      ])
      .optional(),
    paymentOption: z.enum(['pay_now', 'pay_later']).optional(),
    search: z.string().trim().optional(),
    fromDate: dateString.optional(),
    toDate: dateString.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

export const userRefundRequestSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    reason: z
      .string()
      .min(5, 'Please provide at least 5 characters explaining the refund')
      .max(500, 'Reason must be 500 characters or fewer')
      .trim(),
  }),
});

export const refundSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    reason: z.string().min(1, 'Refund reason is required').trim(),
    // Major units (e.g. 100.00 = full ringgit). Omit for full refund.
    amount: z.coerce
      .number()
      .positive('Refund amount must be greater than zero')
      .optional(),
  }),
});

export const paymentEconomicsSchema = z.object({
  body: z.object({
    platformFeePercent: z.coerce
      .number()
      .min(0, 'Platform commission cannot be negative')
      .max(100, 'Platform commission cannot exceed 100'),
  }),
});

// ── Body-only wrappers for ZodBodyPipe ────────────────────
// The `validate` middleware parsed `{ body, query, params }` in one shot; the
// Nest split validates body and query separately. Schemas that also declare
// `params` (their `id` route param) would fail a body-only `{ body }` parse, so
// a body-only wrapper is derived per route from `<schema>.shape.body` — matching
// the complaint/payout convention. Field paths (`body.reason`, …) stay frozen.
export const userRefundRequestBodySchema = z.object({
  body: userRefundRequestSchema.shape.body,
});
export const refundBodySchema = z.object({ body: refundSchema.shape.body });
