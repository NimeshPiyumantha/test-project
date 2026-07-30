/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/payout/payout.validation.ts`.
 * Only the `PayoutRequestStatus` import path is retargeted to the domain schema.
 * The provider routes use `providerListPayoutRequestsSchema` (query) and
 * `payoutRequestIdSchema` (params); the admin schemas are exported for the admin
 * module port (they back the /admin/payout-requests routes — see blockers).
 */
import { z } from 'zod';
import { PayoutRequestStatus } from '../domain/payout.schema';

export const adminListPayoutRequestsSchema = z.object({
  query: z.object({
    status: z.nativeEnum(PayoutRequestStatus).optional(),
    providerId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid provider ID format').optional(),
    requestRef: z.string().optional(),
    dateFrom: z.string().datetime().optional(),
    dateTo: z.string().datetime().optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(10),
  }),
});

export const providerListPayoutRequestsSchema = z.object({
  query: z.object({
    status: z.nativeEnum(PayoutRequestStatus).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(10),
  }),
});

export const payoutRequestIdSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid payout request ID'),
  }),
});

export const approvePayoutRequestSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid payout request ID'),
  }),
  body: z.object({
    adminTransferNotes: z.string().trim().optional(),
  }).default({}),
});

export const completePayoutRequestSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid payout request ID'),
  }),
  body: z.object({
    bankTransferReference: z.string().trim().min(1, 'Bank transfer reference is required'),
    adminTransferNotes: z.string().trim().optional(),
  }).default({} as any),
});

export const rejectPayoutRequestSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid payout request ID'),
  }),
  body: z.object({
    rejectionReason: z.string().trim().min(1, 'Rejection reason is required'),
    adminNotes: z.string().trim().optional(),
  }).default({} as any),
});
