/**
 * Ported verbatim from `sago-mente-backend/src/modules/complaint/complaint.model.ts`.
 * Kept as RAW mongoose Schemas (not @Schema/@Prop) so the `generateCaseRef`
 * default, the `unreadCount` Map field, the attachment sub-schema, the enum
 * `Object.values(...)` constraints and every compound index are preserved
 * byte-for-byte. Three models live here, registered together via
 * `MongooseModule.forFeature`:
 *   Complaint     → collection `complaints`     (frozen)
 *   CaseMessage   → collection `casemessages`   (frozen)
 *   CaseAuditLog  → collection `caseauditlogs`  (frozen)
 */
import crypto from 'crypto';
import { HydratedDocument, Schema, Types } from 'mongoose';

// ── Enums ─────────────────────────────────────────────────
export enum ComplaintStatus {
  OPEN = 'open', // newly filed, awaiting admin triage
  IN_PROGRESS = 'in_progress', // admin engaged / under discussion
  AWAITING_ADMIN = 'awaiting_admin', // a party replied, waiting on admin
  AWAITING_COMPLAINANT = 'awaiting_complainant', // admin asked for info, waiting on the opener
  AWAITING_USER = 'awaiting_user',
  AWAITING_PROVIDER = 'awaiting_provider',
  RESOLVED = 'resolved', // issue resolved; reopenable
  CLOSED = 'closed', // final — thread locked
  DISMISSED = 'dismissed', // admin rejected
  WITHDRAWN = 'withdrawn', // opener withdrew
}

export enum ComplaintCaseType {
  ISSUE_WITH_PROVIDER = 'issue_with_provider',
  ISSUE_WITH_USER = 'issue_with_user',
  ACCOUNT_BILLING = 'account_billing',
  TECHNICAL_SYSTEM = 'technical_system',
}

export enum ComplaintCategory {
  SERVICE_QUALITY = 'service_quality',
  PROVIDER_NO_SHOW = 'provider_no_show',
  USER_NO_SHOW = 'user_no_show',
  CANCELLATION_RESCHEDULE = 'cancellation_reschedule',
  SERVICE_DELIVERY_DISPUTE = 'service_delivery_dispute',
  INAPPROPRIATE_BEHAVIOUR = 'inappropriate_behaviour',
  COMMUNICATION_ISSUE = 'communication_issue',
  REVIEW_RATING_DISPUTE = 'review_rating_dispute',
  FRAUD_SUSPICIOUS_ACTIVITY = 'fraud_suspicious_activity',
  PAYMENT_FAILED = 'payment_failed',
  CHARGED_BOOKING_NOT_CONFIRMED = 'charged_booking_not_confirmed',
  REFUND_NOT_RECEIVED = 'refund_not_received',
  INCORRECT_CHARGE = 'incorrect_charge',
  INVOICE_ISSUE = 'invoice_issue',
  ACCOUNT_ISSUE = 'account_issue',
  PAYOUT_NOT_RECEIVED = 'payout_not_received',
  INCORRECT_PAYOUT = 'incorrect_payout',
  REFUND_ISSUE = 'refund_issue',
  PAYMENT_STATUS_ISSUE = 'payment_status_issue',
  ACCOUNT_VERIFICATION_ISSUE = 'account_verification_issue',
  PAYMENT_DETAILS_ISSUE = 'payment_details_issue',
  LOGIN_ISSUE = 'login_issue',
  BOOKING_ERROR = 'booking_error',
  PAYMENT_PAGE_ERROR = 'payment_page_error',
  NOTIFICATION_ISSUE = 'notification_issue',
  PROFILE_ISSUE = 'profile_issue',
  CALENDAR_ISSUE = 'calendar_issue',
  SERVICE_LISTING_ISSUE = 'service_listing_issue',
  PAGE_NOT_LOADING = 'page_not_loading',
  SYSTEM_BUG = 'system_bug',
  // Legacy values retained for existing records and backward-compatible reads.
  PAYMENT = 'payment',
  BEHAVIOUR = 'behaviour',
  NO_SHOW = 'no_show',
  FRAUD = 'fraud',
  // Platform-directed categories (no counterparty — handled by support/admins).
  ACCOUNT = 'account',
  TECHNICAL = 'technical',
  OTHER = 'other',
}

export enum ComplaintPriority {
  LOW = 'low',
  NORMAL = 'normal',
  HIGH = 'high',
  URGENT = 'urgent',
}

// Who files / is named in / authors messages on a case.
export enum ComplaintPartyRole {
  USER = 'user',
  PROVIDER = 'provider',
  ADMIN = 'admin',
  // The platform itself — used as the respondent for support cases that have
  // no counterparty (account / technical issues handled by support).
  PLATFORM = 'platform',
}

export enum CaseAuditAction {
  CREATED = 'created',
  MESSAGE_ADDED = 'message_added',
  ASSIGNED = 'assigned',
  PRIORITY_CHANGED = 'priority_changed',
  RESPONDENT_INVITED = 'respondent_invited',
  RESOLVED = 'resolved',
  REOPENED = 'reopened',
  CLOSED = 'closed',
  DISMISSED = 'dismissed',
  WITHDRAWN = 'withdrawn',
}

// Active (non-terminal) statuses. CLOSED/DISMISSED/WITHDRAWN are terminal;
// RESOLVED is terminal-ish but reopenable.
export const TERMINAL_STATUSES = [
  ComplaintStatus.CLOSED,
  ComplaintStatus.DISMISSED,
  ComplaintStatus.WITHDRAWN,
];

// ── Helper: generate case reference (mirrors generateBookingRef) ──
function generateCaseRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CASE-${date}-${rand}`;
}

// ── Document interfaces (typing only — schema is the source of truth) ──
export interface IComplaint {
  caseRef: string;
  complainantId: string;
  complainantRole: ComplaintPartyRole;
  respondentId: string | null;
  respondentRole: ComplaintPartyRole;
  respondentInvited: boolean;
  bookingId: Types.ObjectId | null;
  caseType: ComplaintCaseType | null;
  category: ComplaintCategory;
  subject: string;
  description: string;
  status: ComplaintStatus;
  priority: ComplaintPriority;
  assignedAdminId: string | null;
  lastMessageAt: Date;
  lastMessagePreview: string;
  unreadCount: Map<string, number>;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  closedBy: string | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
export type ComplaintDocument = HydratedDocument<IComplaint>;

export interface ICaseMessage {
  caseId: Types.ObjectId;
  authorId: string;
  authorRole: ComplaintPartyRole;
  body: string;
  attachments: unknown[];
  isInternal: boolean;
  readBy: string[];
  createdAt: Date;
  updatedAt: Date;
}
export type CaseMessageDocument = HydratedDocument<ICaseMessage>;

export interface ICaseAuditLog {
  caseId: Types.ObjectId;
  actorId: string;
  actorRole: ComplaintPartyRole;
  action: CaseAuditAction;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type CaseAuditLogDocument = HydratedDocument<ICaseAuditLog>;

// ── Complaint (the case) ──────────────────────────────────
const complaintSchema = new Schema(
  {
    caseRef: { type: String, unique: true, default: generateCaseRef, index: true },

    // Filer
    complainantId: { type: String, required: true, index: true },
    complainantRole: {
      type: String,
      enum: Object.values(ComplaintPartyRole),
      required: true,
    },

    // Party complained about. Null for platform-directed cases (account /
    // technical) that have no counterparty.
    respondentId: { type: String, default: null, index: true },
    respondentRole: {
      type: String,
      enum: Object.values(ComplaintPartyRole),
      required: true,
    },
    // The respondent only joins the discussion thread once an admin invites them.
    respondentInvited: { type: Boolean, default: false },

    // Optional booking context
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      index: true,
      default: null,
    },

    caseType: {
      type: String,
      enum: Object.values(ComplaintCaseType),
      default: null,
      index: true,
    },

    category: {
      type: String,
      enum: Object.values(ComplaintCategory),
      required: true,
    },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },

    status: {
      type: String,
      enum: Object.values(ComplaintStatus),
      default: ComplaintStatus.OPEN,
      index: true,
    },
    priority: {
      type: String,
      enum: Object.values(ComplaintPriority),
      default: ComplaintPriority.NORMAL,
      index: true,
    },

    // Admin ownership
    assignedAdminId: { type: String, default: null, index: true },

    // Denormalised thread summary (for list UIs)
    lastMessageAt: { type: Date, default: Date.now },
    lastMessagePreview: { type: String, default: '' },
    // userId → unread count; the literal "admin" key is the shared admin bucket.
    unreadCount: { type: Map, of: Number, default: {} },

    // Outcome
    resolutionNote: { type: String, trim: true, maxlength: 2000, default: null },
    resolvedBy: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    closedBy: { type: String, default: null },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

complaintSchema.index({ complainantId: 1, createdAt: -1 });
complaintSchema.index({ respondentId: 1, createdAt: -1 });
complaintSchema.index({ status: 1, createdAt: -1 });

// ── Attachment sub-document (mirrors message attachment) ──
const attachmentSchema = new Schema(
  {
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    url: { type: String, required: true },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// ── CaseMessage (the discussion thread) ───────────────────
const caseMessageSchema = new Schema(
  {
    caseId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: true,
      index: true,
    },
    authorId: { type: String, required: true, index: true },
    authorRole: {
      type: String,
      enum: Object.values(ComplaintPartyRole),
      required: true,
    },
    body: { type: String, required: true, trim: true, maxlength: 5000 },
    attachments: { type: [attachmentSchema], default: [] },
    // Admin-only internal note — never surfaced to the parties.
    isInternal: { type: Boolean, default: false, index: true },
    // userIds that have read this message.
    readBy: { type: [String], default: [] },
  },
  { timestamps: true },
);

caseMessageSchema.index({ caseId: 1, createdAt: 1 });

// ── CaseAuditLog (status/action trail — mirrors ModerationLog) ──
const caseAuditLogSchema = new Schema(
  {
    caseId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: true,
      index: true,
    },
    actorId: { type: String, required: true, index: true },
    actorRole: {
      type: String,
      enum: Object.values(ComplaintPartyRole),
      required: true,
    },
    action: {
      type: String,
      enum: Object.values(CaseAuditAction),
      required: true,
      index: true,
    },
    fromStatus: { type: String, default: null },
    toStatus: { type: String, default: null },
    note: { type: String, trim: true, default: null },
  },
  { timestamps: true },
);

caseAuditLogSchema.index({ caseId: 1, createdAt: 1 });

export const COMPLAINT_MODEL = 'Complaint';
export const CASE_MESSAGE_MODEL = 'CaseMessage';
export const CASE_AUDIT_LOG_MODEL = 'CaseAuditLog';

export const ComplaintSchema = complaintSchema;
export const CaseMessageSchema = caseMessageSchema;
export const CaseAuditLogSchema = caseAuditLogSchema;
