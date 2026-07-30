/**
 * Ported verbatim from `sago-mente-backend/src/modules/ratings/rating.validation.ts`.
 * Kept in the `{ body: … }` shape the ZodBodyPipe expects so the frozen
 * `"body.<field>"` error paths are preserved.
 */
import { z } from 'zod';

// Validation schemas for creating and updating ratings, ensuring that the input data adheres to the expected structure and constraints (e.g., rating must be between 1 and 5, comment is optional and has a maximum length).
export const createRatingSchema = z
  .object({
    body: z.object({
      // A review is either tied to a booking (bookingId) or a standalone
      // service review (service, no booking). One of the two must identify
      // the target — enforced by the refine below.
      service: z.string().min(1, 'Service is required').optional(),
      provider: z.string().min(1, 'Provider is required').optional(),
      bookingId: z.string().min(1, 'Booking ID is required').optional(),
      rating: z.number().min(1).max(5).optional(),
      comment: z.string().max(500).optional(),
    }),
  })
  .refine((data) => Boolean(data.body.bookingId) || Boolean(data.body.service), {
    message: 'Either a booking or a service is required to review',
    path: ['body', 'service'],
  })
  .refine(
    (data) =>
      data.body.rating !== undefined ||
      (data.body.comment?.trim().length ?? 0) > 0,
    {
      message: 'Rating or comment is required',
      path: ['body', 'rating'],
    },
  );

// Validation schema for updating a rating, allowing optional fields for rating and comment, with the same constraints as the creation schema.
export const updateRatingSchema = z.object({
  body: z.object({
    rating: z.number().min(1).max(5).optional(),
    comment: z.string().max(500).optional(),
  }),
});

// Validation schema for provider responding to a review
export const providerResponseSchema = z.object({
  body: z.object({
    providerResponse: z.string().min(1, 'Response is required').max(500),
  }),
});

export type CreateRatingBody = z.infer<typeof createRatingSchema>['body'];
export type UpdateRatingBody = z.infer<typeof updateRatingSchema>['body'];
export type ProviderResponseBody = z.infer<
  typeof providerResponseSchema
>['body'];
