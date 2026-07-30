/**
 * Ported verbatim from `sago-mente-backend/src/modules/calendar/calendar.validation.ts`.
 * Kept in the `{ body: … }` / `{ query: … }` shape so the frozen
 * `"body.<field>"` error paths are preserved. Only `blockDateSchema` is applied
 * through the ZodBodyPipe (body validation); `blockedDateQuerySchema` validated
 * the (always-string) query in Express — it is trivially permissive and has no
 * NestJS query-pipe equivalent, so it is retained here for reference only.
 */
import { z } from 'zod';

export const blockDateSchema = z.object({
  body: z.object({
    date: z.string().min(1, 'Date is required'),
    endDate: z.string().optional().nullable(),
    reason: z.string().trim().optional().nullable(),
  }),
});

export const blockedDateQuerySchema = z.object({
  query: z.object({
    fromDate: z.string().optional(),
    toDate: z.string().optional(),
  }),
});

export type BlockDateBody = z.infer<typeof blockDateSchema>['body'];
