/**
 * Ported verbatim from `sago-mente-backend/src/modules/message/message.validation.ts`.
 * Kept in the `{ body: … }` (and `{ params }`, `{ query }`) shape the backend
 * `validate` middleware used, so the frozen `"body.<field>"` error paths are
 * preserved by the ZodBodyPipe.
 */
import { z } from 'zod';

export const sendMessageSchema = z.object({
  body: z.object({
    recipientId: z.string().min(1, 'Recipient ID is required'),
    recipientRole: z.enum(['user', 'provider']),
    subject: z.string().min(1, 'Subject is required').max(200).trim(),
    body: z.string().min(1, 'Message body is required').max(5000).trim(),
    bookingId: z.string().optional(),
    serviceId: z.string().optional(),
    // Used when a provider/user opens a thread tied to a confirmed custom
    // request — there's no service listing to gate the conversation on.
    customRequestId: z.string().optional(),
  }),
});

export const replyMessageSchema = z.object({
  params: z.object({
    conversationId: z.string().min(1),
  }),
  body: z.object({
    body: z.string().min(1, 'Message body is required').max(5000).trim(),
  }),
});

export const editMessageSchema = z.object({
  params: z.object({
    id: z.string().min(1),
  }),
  body: z.object({
    body: z.string().min(1, 'Message body is required').max(5000).trim(),
  }),
});

export const approveMessageSchema = z.object({
  params: z.object({
    id: z.string().min(1),
  }),
  body: z.object({
    adminNote: z.string().trim().optional(),
  }),
});

export const rejectMessageSchema = z.object({
  params: z.object({
    id: z.string().min(1),
  }),
  body: z.object({
    rejectionReason: z.string().min(1, 'Rejection reason is required').trim(),
    warningType: z.enum(['none', 'mild', 'moderate', 'severe']).optional().default('none'),
    adminNote: z.string().trim().optional(),
  }),
});

export const adminNoteSchema = z.object({
  params: z.object({
    id: z.string().min(1),
  }),
  body: z.object({
    note: z.string().min(1, 'Note is required').trim(),
  }),
});

export const messageQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    status: z.enum(['pending_review', 'approved', 'rejected', 'delivered', 'read']).optional(),
  }),
});

export type SendMessageBody = z.infer<typeof sendMessageSchema>['body'];
export type ReplyMessageBody = z.infer<typeof replyMessageSchema>['body'];
export type EditMessageBody = z.infer<typeof editMessageSchema>['body'];
export type ApproveMessageBody = z.infer<typeof approveMessageSchema>['body'];
export type RejectMessageBody = z.infer<typeof rejectMessageSchema>['body'];
export type AdminNoteBody = z.infer<typeof adminNoteSchema>['body'];
