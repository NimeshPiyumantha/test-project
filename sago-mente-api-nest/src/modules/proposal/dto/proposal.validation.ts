/**
 * Ported verbatim from `sago-mente-backend/src/modules/proposal/proposal.validation.ts`.
 * The verbatim schemas are kept in their `{ params?, body?, query? }` shape so the
 * frozen `"body.<field>"` / `"query.<field>"` error paths are preserved.
 *
 * `submitProposalSchema` also carries a `params` object (the customRequestId path
 * param). Since the `ZodBodyPipe` re-wraps the value as `{ body: … }` and parses
 * the WHOLE schema, a body-only derivation (`submitProposalBodySchema`) is added
 * for the pipe — identical to how the custom-request module derives its body-only
 * schemas. The verbatim `submitProposalSchema` is retained for parity/tests.
 */
import { z } from 'zod';

/** multipart/form-data delivers every non-file field as a string. Empty
 *  strings mean "omitted"; JSON-looking strings (objects/arrays) are parsed. */
const emptyToUndefined = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? undefined : v;

const jsonString = (v: unknown) => {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t === '') return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return v; // let the downstream schema produce a clear validation error
  }
};

const negotiationMode = z.enum(['accept', 'propose']).nullable().optional();

const proposedSlot = z.object({
  date: z.string().min(1),
  time: z.string().min(1),
  meridiem: z.enum(['AM', 'PM']),
});

export const submitProposalSchema = z.object({
  params: z.object({
    customRequestId: z.string().min(1, 'Custom request ID is required'),
  }),
  body: z.object({
    coverLetter: z
      .string()
      .min(20, 'Cover letter must be at least 20 characters')
      .max(3000, 'Cover letter must be at most 3000 characters')
      .trim(),
    proposedBudget: z.preprocess(
      emptyToUndefined,
      z.coerce.number().min(0).nullable().optional(),
    ),
    currency: z
      .enum(['LKR', 'MYR', 'USD', 'EUR', 'GBP', 'SGD'], {
        errorMap: () => ({
          message: 'Currency must be one of LKR, MYR, USD, EUR, GBP, or SGD',
        }),
      })
      .nullable()
      .optional(),
    estimatedDuration: z.string().max(100).trim().nullable().optional(),

    // ── Optional structured negotiation (BFF may send these alongside
    //    coverLetter; arrays/objects arrive as JSON strings in multipart) ──
    scheduleMode: negotiationMode,
    proposedSlots: z.preprocess(
      jsonString,
      z.array(proposedSlot).max(20).optional(),
    ),
    budgetMode: negotiationMode,
    budgetJustification: z.string().max(1000).trim().nullable().optional(),
    locationMode: negotiationMode,
    proposedLocation: z.string().max(300).trim().nullable().optional(),
    locationReason: z.string().max(1000).trim().nullable().optional(),
  }),
});

export const proposalAdminActionSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    reason: z.string().trim().optional(),
  }),
});

export const proposalQuerySchema = z.object({
  query: z.object({
    status: z
      .enum(['pending_review', 'approved', 'rejected', 'accepted', 'disabled'])
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

// ── Body-only derivation for the ZodBodyPipe (submit carries a params object) ──
export const submitProposalBodySchema = z.object({
  body: submitProposalSchema.shape.body,
});

export type SubmitProposalBody = z.infer<typeof submitProposalSchema>['body'];
