/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/redemption/redemption.validation.ts`.
 * Kept in the `{ body: … }` / `{ query: … }` shape the Zod pipes expect.
 */
import { z } from 'zod';
import { RedemptionStatus } from '../domain/redemption.schema';

// User: create a redemption request
export const createRedemptionSchema = z.object({
  body: z.object({
    rewardName: z.string().min(1, 'Reward name is required'),
    rewardType: z.string().min(1, 'Reward type is required'),
    pointsSpent: z.number().int().min(1, 'Points must be at least 1'),
  }),
});

// Query filters for redemption history
export const redemptionQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(10).optional(),
    status: z.nativeEnum(RedemptionStatus).optional(),
  }),
});

// Admin: approve or reject a redemption
export const reviewRedemptionSchema = z.object({
  body: z.object({
    adminNotes: z.string().max(500).optional(),
  }),
});

export type CreateRedemptionBody = z.infer<typeof createRedemptionSchema>['body'];
export type RedemptionQuery = z.infer<typeof redemptionQuerySchema>['query'];
export type ReviewRedemptionBody = z.infer<typeof reviewRedemptionSchema>['body'];
