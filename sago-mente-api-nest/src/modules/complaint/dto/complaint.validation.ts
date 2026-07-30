/**
 * Ported verbatim from `sago-mente-backend/src/modules/complaint/complaint.validation.ts`.
 * Enums now come from `../domain/complaint.schema`.
 *
 * The originals keep the `z.object({ body?, query?, params? })` shape the Express
 * `validate` middleware parsed. In Nest, body is validated by `ZodBodyPipe`
 * (which parses `{ body: value }`) and query by the controller's `parseQuery`
 * helper (which parses `{ query: value }`). Schemas whose top level also required
 * `params` cannot be handed to `ZodBodyPipe` directly (params would be missing),
 * so a body-only wrapper is derived per route from `<schema>.shape.body` — this
 * preserves the exact body rules and the frozen `"body.<field>"` error paths.
 * Route params (`id`) are always present on a matched route, so dropping their
 * validation is behaviour-equivalent.
 */
import { z } from 'zod';
import {
  ComplaintCaseType,
  ComplaintCategory,
  ComplaintPriority,
  ComplaintStatus,
} from '../domain/complaint.schema';

// A case is opened either against the user|provider on the other side, or
// against the "platform" (support cases with no counterparty).
const respondentRole = z.enum(['user', 'provider', 'platform']);

export const openCaseSchema = z.object({
  body: z.object({
    caseType: z
      .union([
        z.nativeEnum(ComplaintCaseType),
        z.enum(['party', 'account', 'technical']),
      ])
      .optional()
      .nullable(),
    respondentId: z.string().min(1).optional().nullable(),
    respondentRole: respondentRole,
    bookingId: z.string().min(1).optional().nullable(),
    category: z.nativeEnum(ComplaintCategory),
    subject: z.string().trim().min(1, 'Subject is required').max(200),
    description: z.string().trim().min(1, 'Description is required').max(2000),
  }),
});

export const postMessageSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    body: z.string().trim().min(1, 'Message is required').max(5000),
    // Only honoured for admins (enforced in the service).
    isInternal: z.coerce.boolean().optional().default(false),
  }),
});

export const caseQuerySchema = z.object({
  query: z.object({
    status: z.nativeEnum(ComplaintStatus).optional(),
    role: z.enum(['filed', 'received']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
});

export const adminCaseQuerySchema = z.object({
  query: z.object({
    status: z.nativeEnum(ComplaintStatus).optional(),
    category: z.nativeEnum(ComplaintCategory).optional(),
    priority: z.nativeEnum(ComplaintPriority).optional(),
    search: z.string().trim().max(100).optional(),
    // "me" = assigned to caller, "unassigned" = no owner, or a specific adminId
    assigned: z.string().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
});

export const caseBookingQuerySchema = z.object({
  query: z.object({
    search: z.string().trim().max(100).optional(),
    caseType: z.nativeEnum(ComplaintCaseType).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
});

export const assignCaseSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    // Omit to claim the case for the calling admin; null to unassign.
    assigneeId: z.string().min(1).optional().nullable(),
  }),
});

export const setPrioritySchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({ priority: z.nativeEnum(ComplaintPriority) }),
});

export const resolveCaseSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    resolutionNote: z.string().max(2000).trim().optional().nullable(),
  }),
});

export const closeCaseSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({ note: z.string().max(2000).trim().optional().nullable() }),
});

export const dismissCaseSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    reason: z.string().min(1, 'A reason is required').max(2000).trim(),
  }),
});

export const reopenCaseSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({ note: z.string().max(2000).trim().optional().nullable() }),
});

// ── Body-only wrappers for ZodBodyPipe (see file header) ──
export const openCaseBodySchema = openCaseSchema;
export const postMessageBodySchema = z.object({ body: postMessageSchema.shape.body });
export const assignCaseBodySchema = z.object({ body: assignCaseSchema.shape.body });
export const setPriorityBodySchema = z.object({ body: setPrioritySchema.shape.body });
export const resolveCaseBodySchema = z.object({ body: resolveCaseSchema.shape.body });
export const closeCaseBodySchema = z.object({ body: closeCaseSchema.shape.body });
export const dismissCaseBodySchema = z.object({ body: dismissCaseSchema.shape.body });
export const reopenCaseBodySchema = z.object({ body: reopenCaseSchema.shape.body });

export type OpenCaseBody = z.infer<typeof openCaseSchema>['body'];
export type PostMessageBody = z.infer<typeof postMessageSchema>['body'];
export type CaseQuery = z.infer<typeof caseQuerySchema>['query'];
export type AdminCaseQuery = z.infer<typeof adminCaseQuerySchema>['query'];
export type CaseBookingQuery = z.infer<typeof caseBookingQuerySchema>['query'];
export type AssignCaseBody = z.infer<typeof assignCaseSchema>['body'];
export type SetPriorityBody = z.infer<typeof setPrioritySchema>['body'];
export type ResolveCaseBody = z.infer<typeof resolveCaseSchema>['body'];
export type CloseCaseBody = z.infer<typeof closeCaseSchema>['body'];
export type DismissCaseBody = z.infer<typeof dismissCaseSchema>['body'];
export type ReopenCaseBody = z.infer<typeof reopenCaseSchema>['body'];
