/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/custom-request/custom-request.validation.ts`.
 * Kept in the `{ body, query, params }` shapes the backend `validate()` used.
 *
 * The `ZodBodyPipe` / `ZodQueryPipe` only supply the `body` / `query` slice, so
 * two body-only derivations are exported for the update/action routes whose
 * verbatim schema also carries a `params` object (the `id` path param, which is
 * always present because the route matched). Body error paths (`"body.<field>"`)
 * are preserved because the pipes re-wrap the value as `{ body: … }`.
 */
import { z } from 'zod';

const timeFormat = z.string().regex(/^\d{2}:\d{2}$/, 'Time must be HH:MM format');

const timeSlotSchema = z.object({
  from: timeFormat,
  to: timeFormat,
});

const serviceLocationSchema = z.object({
  street: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  stateOrRegion: z.string().trim().max(120).nullable().optional(),
  postalCode: z.string().trim().max(30).nullable().optional(),
  country: z.string().trim().max(120).nullable().optional(),
});

export const createCustomRequestSchema = z.object({
  body: z.object({
    title: z
      .string()
      .min(5, 'Title must be at least 5 characters')
      .max(120, 'Title must be at most 120 characters')
      .trim(),
    description: z
      .string()
      .min(20, 'Description must be at least 20 characters')
      .max(2000, 'Description must be at most 2000 characters')
      .trim(),
    categoryId: z.string().nullable().optional(),
    budgetMin: z.number().min(0).nullable().optional(),
    budgetMax: z.number().min(0).nullable().optional(),
    currency: z
      .enum(['LKR', 'MYR', 'USD', 'EUR', 'GBP', 'SGD'], {
        errorMap: () => ({
          message: 'Currency must be one of LKR, MYR, USD, EUR, GBP, or SGD',
        }),
      })
      .nullable()
      .optional(),
    preferredStartDate: z.string().nullable().optional(),
    preferredEndDate: z.string().nullable().optional(),
    preferredDaysOfWeek: z.array(z.number().int().min(0).max(6)).nullable().optional(),
    preferredTimeSlots: z.array(timeSlotSchema).nullable().optional(),
    serviceLocation: serviceLocationSchema.nullable().optional(),
    urgency: z
      .enum(['high', 'medium', 'low'], {
        errorMap: () => ({
          message: 'Urgency must be high, medium, or low',
        }),
      })
      .nullable()
      .optional(),
  }),
});

export const updateCustomRequestSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z
    .object({
      title: z
        .string()
        .min(5, 'Title must be at least 5 characters')
        .max(120, 'Title must be at most 120 characters')
        .trim()
        .optional(),
      description: z
        .string()
        .min(20, 'Description must be at least 20 characters')
        .max(2000, 'Description must be at most 2000 characters')
        .trim()
        .optional(),
      categoryId: z.string().nullable().optional(),
      budgetMin: z.number().min(0).nullable().optional(),
      budgetMax: z.number().min(0).nullable().optional(),
      currency: z
        .enum(['LKR', 'MYR', 'USD', 'EUR', 'GBP', 'SGD'], {
          errorMap: () => ({
            message: 'Currency must be one of LKR, MYR, USD, EUR, GBP, or SGD',
          }),
        })
        .nullable()
        .optional(),
      preferredStartDate: z.string().nullable().optional(),
      preferredEndDate: z.string().nullable().optional(),
      preferredDaysOfWeek: z.array(z.number().int().min(0).max(6)).nullable().optional(),
      preferredTimeSlots: z.array(timeSlotSchema).nullable().optional(),
      serviceLocation: serviceLocationSchema.nullable().optional(),
      urgency: z
        .enum(['high', 'medium', 'low'], {
          errorMap: () => ({
            message: 'Urgency must be high, medium, or low',
          }),
        })
        .nullable()
        .optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided',
    }),
});

export const customRequestActionSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    action: z.enum(['confirm', 'reject']),
    reason: z.string().trim().optional(),
    rejectionReason: z.string().trim().optional(),
  }),
});

export const customRequestQuerySchema = z.object({
  query: z.object({
    status: z
      .enum(['pending', 'approved', 'confirmed', 'rejected', 'cancelled', 'delivered', 'completed'])
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

// ── Body-only derivations for the ZodBodyPipe (update/action carry params) ──
export const updateCustomRequestBodySchema = z.object({
  body: updateCustomRequestSchema.shape.body,
});

export const customRequestActionBodySchema = z.object({
  body: customRequestActionSchema.shape.body,
});

export type CreateCustomRequestBody = z.infer<typeof createCustomRequestSchema>['body'];
export type UpdateCustomRequestBody = z.infer<
  typeof updateCustomRequestBodySchema
>['body'];
export type CustomRequestActionBody = z.infer<
  typeof customRequestActionBodySchema
>['body'];
export type CustomRequestQuery = z.infer<typeof customRequestQuerySchema>['query'];
