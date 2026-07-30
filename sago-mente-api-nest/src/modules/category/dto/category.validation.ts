/**
 * Ported verbatim from `sago-mente-backend/src/modules/category/category.validation.ts`.
 * Kept in the `{ body: … }` shape the ZodBodyPipe expects (so the frozen
 * `"body.<field>"` error paths are preserved).
 */
import { z } from 'zod';

export const createCategorySchema = z.object({
  body: z.object({
    name: z.string().min(1, 'Category name is required').trim(),
    parentID: z.string().nullable().optional(),
  }),
});

export const updateCategorySchema = z.object({
  body: z.object({
    name: z.string().min(1).trim().optional(),
    parentID: z.string().nullable().optional(),
    isActive: z.boolean().optional(),
  }),
});

export const providerCreateSubCategorySchema = z.object({
  body: z.object({
    name: z.string().min(1, 'Category name is required').trim(),
    parentID: z.string().min(1, 'Parent category ID is required'),
  }),
});

export type CreateCategoryBody = z.infer<typeof createCategorySchema>['body'];
export type UpdateCategoryBody = z.infer<typeof updateCategorySchema>['body'];
export type ProviderCreateSubCategoryBody = z.infer<
  typeof providerCreateSubCategorySchema
>['body'];
