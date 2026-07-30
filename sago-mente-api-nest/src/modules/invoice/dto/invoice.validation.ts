import { z } from 'zod';

const dateString = z.string().refine((val) => !isNaN(Date.parse(val)), {
  message: 'Invalid date format (expected ISO 8601 e.g. 2026-01-15)',
});

export const invoiceQuerySchema = z.object({
  query: z.object({
    status: z.enum(['draft', 'issued', 'unpaid', 'paid', 'void']).optional(),
    fromDate: dateString.optional(),
    toDate: dateString.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});

export const generateInvoiceSchema = z.object({
  body: z.object({
    paymentId: z.string().min(1, 'Payment ID is required'),
  }),
});

export type GenerateInvoiceBody = z.infer<typeof generateInvoiceSchema>['body'];
