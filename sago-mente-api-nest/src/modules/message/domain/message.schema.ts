/**
 * Ported verbatim from `sago-mente-backend/src/modules/message/message.model.ts`.
 * Kept as RAW mongoose Schemas (not @Schema/@Prop) so the sub-schema, the Map
 * `unreadCount`, the `participants` length validator, indexes and enum options
 * are preserved byte-for-byte. Three models live in one file exactly as the
 * backend did. Registered via `MongooseModule.forFeature`:
 *   Conversation  → collection `conversations`
 *   Message       → collection `messages`
 *   ModerationLog → collection `moderationlogs`
 * (collection names frozen — the migration keeps the mongoose defaults for the
 * `Conversation` / `Message` / `ModerationLog` model names).
 */
import { Document, Schema, Types } from 'mongoose';

// ── Enums ─────────────────────────────────────────────────
export enum MessageStatus {
  PENDING_REVIEW = 'pending_review',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  DELIVERED = 'delivered',
  READ = 'read',
}

export enum ParticipantRole {
  USER = 'user',
  PROVIDER = 'provider',
  ADMIN = 'admin',
}

export enum WarningType {
  NONE = 'none',
  MILD = 'mild', // friendly reminder about guidelines
  MODERATE = 'moderate', // formal warning, repeat may lead to restriction
  SEVERE = 'severe', // final warning, next violation = account action
}

// ── Attachment sub-document ───────────────────────────────
export interface IAttachment {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}

const attachmentSchema = new Schema<IAttachment>(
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

// ── Conversation interface ────────────────────────────────
export interface IConversation {
  participants: string[]; // exactly 2 user IDs (user + provider)
  subject: string;
  bookingId: Types.ObjectId | null;
  serviceId: Types.ObjectId | null;
  /**
   * Set when the thread originated from an accepted custom-request proposal.
   * Lets the provider and user follow-up on bespoke work without needing a
   * regular service listing — paired with `bookingId` once the booking row
   * is materialised in `acceptProposal`.
   */
  customRequestId: Types.ObjectId | null;
  lastMessageAt: Date;
  lastMessagePreview: string;
  unreadCount: Map<string, number>; // userId → unread count
  createdAt: Date;
  updatedAt: Date;
}

export type ConversationDocument = IConversation & Document;

const conversationSchema = new Schema<IConversation>(
  {
    participants: {
      type: [String],
      required: true,
      validate: {
        validator: (v: string[]) => v.length === 2,
        message: 'Conversation must have exactly 2 participants',
      },
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
      maxlength: 200,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      default: null,
    },
    customRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'CustomRequest',
      default: null,
      index: true,
    },
    lastMessageAt: { type: Date, default: Date.now },
    lastMessagePreview: { type: String, default: '' },
    unreadCount: {
      type: Map,
      of: Number,
      default: {},
    },
  },
  { timestamps: true },
);

conversationSchema.index({ participants: 1 });
conversationSchema.index({
  participants: 1,
  bookingId: 1,
  serviceId: 1,
  customRequestId: 1,
});
conversationSchema.index({ lastMessageAt: -1 });

// ── Message interface ─────────────────────────────────────
export interface IMessage {
  conversationId: Types.ObjectId;
  subject: string | null;
  bookingId: Types.ObjectId | null;
  serviceId: Types.ObjectId | null;
  customRequestId: Types.ObjectId | null;
  senderId: string;
  senderRole: ParticipantRole;
  recipientId: string;
  recipientRole: ParticipantRole;
  body: string;
  attachments: IAttachment[];
  status: MessageStatus;
  isDirectMessage: boolean;

  // Moderation
  moderatedBy: string | null;
  moderatedAt: Date | null;
  rejectionReason: string | null;
  warningType: WarningType;

  // Admin internal notes
  adminNote: string | null;

  // Read tracking
  readAt: Date | null;

  // Edit tracking
  isEdited: boolean;
  editedAt: Date | null;
  editWindow: Date; // can edit until this time

  createdAt: Date;
  updatedAt: Date;
}

export type MessageDocument = IMessage & Document;

const messageSchema = new Schema<IMessage>(
  {
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    subject: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
      index: true,
    },
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      default: null,
      index: true,
    },
    customRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'CustomRequest',
      default: null,
      index: true,
    },
    senderId: { type: String, required: true, index: true },
    senderRole: {
      type: String,
      enum: Object.values(ParticipantRole),
      required: true,
    },
    recipientId: { type: String, required: true, index: true },
    recipientRole: {
      type: String,
      enum: Object.values(ParticipantRole),
      required: true,
    },
    body: {
      type: String,
      required: [true, 'Message body is required'],
      trim: true,
      maxlength: 5000,
    },
    attachments: { type: [attachmentSchema], default: [] },
    status: {
      type: String,
      enum: Object.values(MessageStatus),
      default: MessageStatus.PENDING_REVIEW,
      index: true,
    },
    isDirectMessage: { type: Boolean, default: false },

    // Moderation
    moderatedBy: { type: String, default: null },
    moderatedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, default: null },
    warningType: {
      type: String,
      enum: Object.values(WarningType),
      default: WarningType.NONE,
    },

    // Admin notes
    adminNote: { type: String, trim: true, default: null },

    // Read tracking
    readAt: { type: Date, default: null },

    // Edit tracking
    isEdited: { type: Boolean, default: false },
    editedAt: { type: Date, default: null },
    editWindow: { type: Date, required: true },
  },
  { timestamps: true },
);

messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ status: 1, createdAt: -1 }); // admin moderation queue
messageSchema.index({ recipientId: 1, status: 1 }); // inbox queries

// ── Moderation action enum ────────────────────────────────
export enum ModerationAction {
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

// ── ModerationLog interface ───────────────────────────────
export interface IModerationLog {
  messageId: Types.ObjectId;
  conversationId: Types.ObjectId;
  adminId: string;
  action: ModerationAction;
  rejectionReason: string | null;
  warningType: WarningType;
  adminNote: string | null;
  senderId: string;
  senderRole: ParticipantRole;
  recipientId: string;
  recipientRole: ParticipantRole;
  messagePreview: string;
  moderatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type ModerationLogDocument = IModerationLog & Document;

const moderationLogSchema = new Schema<IModerationLog>(
  {
    messageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      required: true,
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    adminId: { type: String, required: true, index: true },
    action: {
      type: String,
      enum: Object.values(ModerationAction),
      required: true,
      index: true,
    },
    rejectionReason: { type: String, trim: true, default: null },
    warningType: {
      type: String,
      enum: Object.values(WarningType),
      default: WarningType.NONE,
    },
    adminNote: { type: String, trim: true, default: null },
    senderId: { type: String, required: true, index: true },
    senderRole: {
      type: String,
      enum: Object.values(ParticipantRole),
      required: true,
    },
    recipientId: { type: String, required: true },
    recipientRole: {
      type: String,
      enum: Object.values(ParticipantRole),
      required: true,
    },
    messagePreview: { type: String, required: true, maxlength: 200 },
    moderatedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

moderationLogSchema.index({ action: 1, moderatedAt: -1 });
moderationLogSchema.index({ senderId: 1, action: 1 });
moderationLogSchema.index({ adminId: 1, moderatedAt: -1 });

// ── Model name constants + exported schemas ───────────────
export const CONVERSATION_MODEL = 'Conversation';
export const MESSAGE_MODEL = 'Message';
export const MODERATION_LOG_MODEL = 'ModerationLog';

export const ConversationSchema = conversationSchema;
export const MessageSchema = messageSchema;
export const ModerationLogSchema = moderationLogSchema;
