/**
 * Ported verbatim from `sago-mente-backend/src/modules/enrollment/enrollment.validation.ts`.
 *
 * The originals keep the `z.object({ body?, query? })` shape the Express
 * `validate` middleware parsed. In Nest, body is validated by `ZodBodyPipe`
 * (which parses `{ body: value }`) and query by the controller's `parseQuery`
 * helper (which parses `{ query: value }`), so the exact rules and the frozen
 * `"body.<field>"` / `"query.<field>"` error paths are preserved.
 */
import { z } from 'zod';

export const enrollSchema = z.object({
  body: z.object({
    serviceId: z.string().min(1, 'Service ID is required'),
  }),
});

export const enrollmentQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    status: z.enum(['active', 'completed', 'cancelled']).optional(),
    serviceId: z.string().optional(),
  }),
});

export type EnrollBody = z.infer<typeof enrollSchema>['body'];
export type EnrollmentQuery = z.infer<typeof enrollmentQuerySchema>['query'];
