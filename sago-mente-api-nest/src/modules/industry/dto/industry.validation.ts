/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/industry/industry.validation.ts`.
 */
import { z } from 'zod';

const industryCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2,5}$/, 'Code must be 2–5 letters');

export const createIndustrySchema = z.object({
  body: z.object({
    name: z.string().min(1, 'Industry name is required').trim(),
    code: industryCode.optional(),
    displayOrder: z.number().int().optional(),
  }),
});

export const updateIndustrySchema = z.object({
  body: z.object({
    name: z.string().min(1).trim().optional(),
    code: industryCode.optional(),
    displayOrder: z.number().int().optional(),
  }),
});

export type CreateIndustryBody = z.infer<typeof createIndustrySchema>['body'];
export type UpdateIndustryBody = z.infer<typeof updateIndustrySchema>['body'];
