/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/incentive.validation.ts`.
 * Kept in the `{ body: … }` / `{ query: … }` shape the Zod pipes expect so the
 * frozen `"body.<field>"` / `"query.<field>"` error paths are preserved.
 */
import { z } from 'zod';
import { POINT_RULES, PointActionType } from '../incentive.types';

const supportedPointRuleKeys = new Set(Object.keys(POINT_RULES));

// Admin: award or adjust points for a user
export const awardPointsSchema = z.object({
  body: z.object({
    userId: z.string().min(1, 'User ID is required'),
    bookingId: z
      .string()
      .regex(/^[0-9a-fA-F]{24}$/, 'bookingId must be a valid 24-char hex ObjectId')
      .optional()
      .nullable(),
    points: z.number().int('Points must be an integer'),
    type: z.nativeEnum(PointActionType, {
      errorMap: () => ({ message: 'Invalid point action type' }),
    }),
    description: z.string().max(500).optional(),
  }),
});

// Query filters for point history
export const incentiveQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(10).optional(),
    type: z.nativeEnum(PointActionType).optional(),
    fromDate: z.string().optional(),
    toDate: z.string().optional(),
  }),
});

// Admin: update an incentive record
export const updateIncentiveSchema = z.object({
  body: z.object({
    points: z.number().int('Points must be an integer').optional(),
    description: z.string().max(500).optional(),
    discount5pctEarned: z.boolean().optional(),
    discount5pctUsed: z.boolean().optional(),
  }),
});

const pointRuleSchema = z.object({
  user: z.number().int().min(0),
  provider: z.number().int().min(0),
  description: z.string().trim().min(1).max(500),
});

const tierEntrySchema = z.object({
  tier: z.string().trim().min(1).max(100),
  minPoints: z.number().int().min(0),
  benefits: z.array(z.string().trim().min(1).max(200)).optional().default([]),
});

const rewardCatalogEntrySchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().trim().min(1).max(100),
  pointsCost: z.number().int().min(0),
  description: z.string().trim().min(1).max(500),
  enabled: z.boolean().optional().default(true),
  roles: z
    .array(z.enum(['user', 'provider']))
    .min(1)
    .refine((roles) => new Set(roles).size === roles.length, {
      message: 'Reward roles must be unique',
    }),
});

const referralConfigSchema = z.object({
  enabled: z.boolean().optional(),
  rewardKind: z.enum(['points', 'gift', 'both']).optional(),
  points: z
    .object({
      team: z.number().int().min(0),
    })
    .partial()
    .optional(),
  giftRewardName: z.string().trim().max(200).nullable().optional(),
  codePrefix: z
    .string()
    .trim()
    .min(1)
    .max(12)
    .regex(/^[A-Za-z0-9]+$/, 'Code prefix must be alphanumeric')
    .optional(),
});

export const updateIncentiveConfigSchema = z.object({
  body: z
    .object({
      referralConfig: referralConfigSchema.optional(),
      pointRules: z
        .record(z.string(), pointRuleSchema)
        .refine(
          (rules) =>
            Object.keys(rules).every((key) => supportedPointRuleKeys.has(key)),
          {
            message:
              'Point rules must use supported backend trigger keys only',
          },
        )
        .optional(),
      tierConfig: z
        .object({
          user: z.array(tierEntrySchema).optional(),
          provider: z.array(tierEntrySchema).optional(),
        })
        .refine(
          (tiers) =>
            Object.values(tiers).every((entries) => {
              if (!entries) return true;
              if (entries.length === 0) return false;

              const names = entries.map((entry) => entry.tier.trim().toLowerCase());
              const thresholds = entries.map((entry) => entry.minPoints);
              const bronze = entries.find((entry) => entry.tier.trim().toLowerCase() === 'bronze');

              return (
                bronze?.minPoints === 0 &&
                new Set(names).size === names.length &&
                new Set(thresholds).size === thresholds.length &&
                thresholds.every(
                  (threshold, index) => index === 0 || threshold > thresholds[index - 1],
                )
              );
            }),
          {
            message: 'Tier thresholds must be ordered, unique, and start with Bronze at 0',
          },
        )
        .optional(),
      rewardCatalog: z
        .array(rewardCatalogEntrySchema)
        .refine(
          (rewards) =>
            new Set(rewards.map((reward) => reward.type.trim().toLowerCase())).size ===
            rewards.length,
          {
            message: 'Reward identifiers must be unique',
          },
        )
        .optional(),
    })
    .refine(
      (value) =>
        value.pointRules !== undefined ||
        value.tierConfig !== undefined ||
        value.rewardCatalog !== undefined ||
        value.referralConfig !== undefined,
      {
        message: 'At least one incentive config section is required',
      },
    ),
});

export type AwardPointsBody = z.infer<typeof awardPointsSchema>['body'];
export type IncentiveQuery = z.infer<typeof incentiveQuerySchema>['query'];
export type UpdateIncentiveBody = z.infer<typeof updateIncentiveSchema>['body'];
export type UpdateIncentiveConfigBody = z.infer<
  typeof updateIncentiveConfigSchema
>['body'];
