/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/referral.validation.ts`.
 * Enums now come from `../domain/*.schema`.
 *
 * The originals keep the `z.object({ body?, query?, params? })` shape the Express
 * `validate` middleware parsed. In Nest, body is validated by `ZodBodyPipe`
 * (which parses `{ body: value }`) and query by `ZodQueryPipe` (which parses
 * `{ query: value }`). Schemas whose top level also required `params` cannot be
 * handed to `ZodBodyPipe` directly (params would be missing), so a body-only
 * wrapper is derived per route from `<schema>.shape.body` — this preserves the
 * exact body rules and the frozen `"body.<field>"` error paths. Route params
 * (`id`) are always present on a matched route, so dropping their validation is
 * behaviour-equivalent.
 */
import { z } from 'zod';
import { ReferralCodeOwnerType, ReferralCodeStatus } from '../domain/referral-code.schema';
import { ReferralStatus } from '../domain/referral.schema';
import { ReferralRewardKind, ReferralRewardStatus } from '../domain/referral-reward.schema';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const rewardOverrideSchema = z
  .object({
    points: z.number().int().min(0).nullable().optional(),
    giftRewardName: z.string().trim().max(200).nullable().optional(),
  })
  .nullable();

export const trackClickSchema = z.object({
  body: z.object({
    code: z.string().trim().min(1).max(64),
  }),
});

export const createCampaignCodeSchema = z.object({
  body: z.object({
    label: z.string().trim().min(1, 'A label is required').max(120),
    ownerType: z
      .nativeEnum(ReferralCodeOwnerType)
      .optional()
      .default(ReferralCodeOwnerType.TEAM),
    ownerUserId: z.string().trim().min(1).nullable().optional(),
    campaignId: z.string().trim().max(120).nullable().optional(),
    customCode: z
      .string()
      .trim()
      .min(3)
      .max(40)
      .regex(/^[A-Za-z0-9-]+$/, 'Code may only contain letters, numbers and dashes')
      .nullable()
      .optional(),
    rewardOverride: rewardOverrideSchema.optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  }),
});

export const updateCampaignCodeSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({
    label: z.string().trim().max(120).nullable().optional(),
    campaignId: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    rewardOverride: rewardOverrideSchema.optional(),
  }),
});

export const setCodeStatusSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({
    status: z.nativeEnum(ReferralCodeStatus),
  }),
});

export const listCodesQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    ownerType: z.nativeEnum(ReferralCodeOwnerType).optional(),
    status: z.nativeEnum(ReferralCodeStatus).optional(),
    campaignId: z.string().trim().optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export const pipelineQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    status: z.nativeEnum(ReferralStatus).optional(),
    linkSource: z.enum(['email', 'code']).optional(),
    referralCode: z.string().trim().max(64).optional(),
    referrerUserId: z.string().trim().optional(),
  }),
});

export const ledgerQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    kind: z.nativeEnum(ReferralRewardKind).optional(),
    status: z.nativeEnum(ReferralRewardStatus).optional(),
    beneficiaryUserId: z.string().trim().optional(),
  }),
});

export const rewardActionSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({
    notes: z.string().trim().max(500).nullable().optional(),
  }),
});

export const retrySchema = z.object({
  body: z.object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
});

// ── Body-only wrappers for ZodBodyPipe (see file header) ─────────────────────
export const updateCampaignCodeBodySchema = z.object({
  body: updateCampaignCodeSchema.shape.body,
});
export const setCodeStatusBodySchema = z.object({
  body: setCodeStatusSchema.shape.body,
});
export const rewardActionBodySchema = z.object({
  body: rewardActionSchema.shape.body,
});

export type CreateCampaignCodeBody = z.infer<typeof createCampaignCodeSchema>['body'];
export type UpdateCampaignCodeBody = z.infer<typeof updateCampaignCodeSchema>['body'];
export type SetCodeStatusBody = z.infer<typeof setCodeStatusSchema>['body'];
export type TrackClickBody = z.infer<typeof trackClickSchema>['body'];
export type RewardActionBody = z.infer<typeof rewardActionSchema>['body'];
export type RetryBody = z.infer<typeof retrySchema>['body'];
