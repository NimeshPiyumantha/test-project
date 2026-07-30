/**
 * Shared notification event contract — destined for the `@sago/contracts` package.
 *
 * This file is the source of truth for event types and their payload shapes.
 * It is used by BOTH:
 *   - the main backend (publisher)  — `publishNotification({ type: NotificationEvent.BOOKING_CONFIRMED, ... })`
 *   - the notification service (consumer) — template lookup, channel routing, etc.
 *
 * Until `@sago/contracts` is published, this lives in-repo and must stay byte-identical
 * to the copy in sago-mente-backend. The producer validates on publish, the consumer
 * validates on receive (`NotificationJobPayloadSchema` below) — that is what stops the
 * two sides drifting.
 */
import { z } from 'zod';

export enum NotificationEvent {
  // ── Account ──
  ACCOUNT_VERIFIED = "ACCOUNT_VERIFIED",
  ORGANISATION_EMAIL_VERIFICATION = "ORGANISATION_EMAIL_VERIFICATION",
  PERSONAL_EMAIL_VERIFICATION = "PERSONAL_EMAIL_VERIFICATION",
  PASSWORD_RESET = "PASSWORD_RESET",
  ACCOUNT_DISABLED = "ACCOUNT_DISABLED",
  ACCOUNT_REACTIVATED = "ACCOUNT_REACTIVATED",
  ACCOUNT_DELETION_REQ = "ACCOUNT_DELETION_REQ",
  ACCOUNT_DELETED = "ACCOUNT_DELETED",

  // ── Provider ──
  PROVIDER_APPLICATION = "PROVIDER_APPLICATION",
  PROVIDER_APP_RECEIVED = "PROVIDER_APP_RECEIVED",
  PROVIDER_APPROVED = "PROVIDER_APPROVED",
  PROVIDER_REJECTED = "PROVIDER_REJECTED",
  PROVIDER_REVISION_REQUESTED = "PROVIDER_REVISION_REQUESTED",

  // ── User (organisation account review) ──
  USER_APPLICATION = "USER_APPLICATION",
  USER_APPROVED = "USER_APPROVED",
  USER_REJECTED = "USER_REJECTED",

  // ── Booking ──
  BOOKING_CREATED = "BOOKING_CREATED",
  BOOKING_CONFIRMED = "BOOKING_CONFIRMED",
  BOOKING_REJECTED = "BOOKING_REJECTED",
  BOOKING_CANCELLED = "BOOKING_CANCELLED",
  BOOKING_DELIVERED = "BOOKING_DELIVERED",
  BOOKING_COMPLETED = "BOOKING_COMPLETED",
  BOOKING_REMINDER = "BOOKING_REMINDER",
  BOOKING_REFUNDED = "BOOKING_REFUNDED",
  // First Paid, First Secured (with provider acceptance) flow
  BOOKING_ACCEPTED = "BOOKING_ACCEPTED",
  BOOKING_DECLINED = "BOOKING_DECLINED",
  BOOKING_PAYMENT_DUE = "BOOKING_PAYMENT_DUE",
  BOOKING_PAYMENT_REMINDER = "BOOKING_PAYMENT_REMINDER",
  BOOKING_PAYMENT_EXPIRED = "BOOKING_PAYMENT_EXPIRED",
  BOOKING_SLOT_FILLED = "BOOKING_SLOT_FILLED",
  BOOKING_LOST_RACE = "BOOKING_LOST_RACE",
  // Reschedule (post-payment, provider-approved)
  RESCHEDULE_REQUESTED = "RESCHEDULE_REQUESTED",
  RESCHEDULE_APPROVED = "RESCHEDULE_APPROVED",
  RESCHEDULE_REJECTED = "RESCHEDULE_REJECTED",

  // ── Payment ──
  PAYMENT_CONFIRMED = "PAYMENT_CONFIRMED",
  PAYMENT_FAILED = "PAYMENT_FAILED",
  PAYMENT_OVERDUE = "PAYMENT_OVERDUE",
  PAYOUT_REQUESTED = "PAYOUT_REQUESTED",
  PAYOUT_REQUEST_APPROVED = "PAYOUT_REQUEST_APPROVED",
  PAYOUT_REQUEST_COMPLETED = "PAYOUT_REQUEST_COMPLETED",
  PAYOUT_PROCESSED = "PAYOUT_PROCESSED",
  INVOICE_GENERATED = "INVOICE_GENERATED",
  REFUND_REQUESTED = "REFUND_REQUESTED",
  REFUND_REQUEST_PROVIDER = "REFUND_REQUEST_PROVIDER",
  REFUND_PROVIDER_RESPONDED = "REFUND_PROVIDER_RESPONDED",
  REFUND_DECIDED_PROVIDER = "REFUND_DECIDED_PROVIDER",
  REFUND_APPROVED = "REFUND_APPROVED",
  REFUND_REJECTED = "REFUND_REJECTED",

  // ── Proposal ──
  PROPOSAL_SUBMITTED = "PROPOSAL_SUBMITTED",
  PROPOSAL_PENDING_USER = "PROPOSAL_PENDING_USER",
  PROPOSAL_APPROVED = "PROPOSAL_APPROVED",
  PROPOSAL_REJECTED = "PROPOSAL_REJECTED",
  PROPOSAL_ACCEPTED = "PROPOSAL_ACCEPTED",
  PROPOSAL_RECEIVED = "PROPOSAL_RECEIVED",
  PROPOSAL_LOST = "PROPOSAL_LOST",
  CUSTOM_REQUEST_SUBMITTED = "CUSTOM_REQUEST_SUBMITTED",
  CUSTOM_REQUEST_APPROVED = "CUSTOM_REQUEST_APPROVED",
  CUSTOM_REQUEST_REJECTED = "CUSTOM_REQUEST_REJECTED",

  // ── Message ──
  MESSAGE_SUBMITTED = "MESSAGE_SUBMITTED",
  MESSAGE_PENDING_REVIEW = "MESSAGE_PENDING_REVIEW",
  MESSAGE_PENDING_RECIPIENT = "MESSAGE_PENDING_RECIPIENT",
  MESSAGE_APPROVED = "MESSAGE_APPROVED",
  MESSAGE_DELIVERED = "MESSAGE_DELIVERED",
  MESSAGE_REJECTED = "MESSAGE_REJECTED",

  // ── Rating ──
  RATING_RECEIVED = "RATING_RECEIVED",
  RATING_RESPONDED = "RATING_RESPONDED",

  // ── Complaint / Dispute (support cases) ──
  COMPLAINT_SUBMITTED = "COMPLAINT_SUBMITTED",
  COMPLAINT_RECEIVED = "COMPLAINT_RECEIVED",
  COMPLAINT_MESSAGE = "COMPLAINT_MESSAGE",
  COMPLAINT_RESPONDED = "COMPLAINT_RESPONDED",
  COMPLAINT_RESOLVED = "COMPLAINT_RESOLVED",
  COMPLAINT_REOPENED = "COMPLAINT_REOPENED",
  COMPLAINT_CLOSED = "COMPLAINT_CLOSED",
  COMPLAINT_DISMISSED = "COMPLAINT_DISMISSED",

  // ── Subscription ──
  SUBSCRIPTION_ACTIVATED = "SUBSCRIPTION_ACTIVATED",
  SUBSCRIPTION_EXPIRING = "SUBSCRIPTION_EXPIRING",
  SUBSCRIPTION_EXPIRED = "SUBSCRIPTION_EXPIRED",
  SUBSCRIPTION_RENEWED = "SUBSCRIPTION_RENEWED",
  SUBSCRIPTION_PAYMENT_FAILED = "SUBSCRIPTION_PAYMENT_FAILED",
  SUBSCRIPTION_DOWNGRADED = "SUBSCRIPTION_DOWNGRADED",

  // ── Incentive ──
  POINTS_EARNED = "POINTS_EARNED",
  REWARD_REDEEMED = "REWARD_REDEEMED",

  // ── Enrollment ──
  ENROLLMENT_CONFIRMED = "ENROLLMENT_CONFIRMED",
  ENROLLMENT_COMPLETED = "ENROLLMENT_COMPLETED",

  // ── System ──
  SYSTEM_ANNOUNCEMENT = "SYSTEM_ANNOUNCEMENT",
  INACTIVE_ACCOUNTS = "INACTIVE_ACCOUNTS",
}

export type NotificationCategory =
  | "account"
  | "provider"
  | "booking"
  | "payment"
  | "proposal"
  | "message"
  | "rating"
  | "subscription"
  | "incentive"
  | "enrollment"
  | "system";

/** Runtime list of every category, in the order they are shown to users. */
export const NOTIFICATION_CATEGORIES = [
  "account",
  "provider",
  "booking",
  "payment",
  "proposal",
  "message",
  "rating",
  "subscription",
  "incentive",
  "enrollment",
  "system",
] as const satisfies readonly NotificationCategory[];

export type NotificationChannel = "email" | "in_app" | "push";

export type NotificationPriority = "low" | "normal" | "high" | "critical";

export type RecipientType = "user" | "provider" | "admin";

/**
 * Maps every event to its category and default metadata.
 * Keep in sync with Section 4 of the architecture doc.
 */
export const EVENT_META: Record<
  NotificationEvent,
  {
    category: NotificationCategory;
    defaultChannels: NotificationChannel[];
    priority: NotificationPriority;
    mandatory: boolean;
    recipientType: RecipientType | "both";
  }
> = {
  // Account
  [NotificationEvent.ACCOUNT_VERIFIED]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "normal",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.ORGANISATION_EMAIL_VERIFICATION]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.PERSONAL_EMAIL_VERIFICATION]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.PASSWORD_RESET]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.ACCOUNT_DISABLED]: {
    category: "account",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.ACCOUNT_REACTIVATED]: {
    category: "account",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.ACCOUNT_DELETION_REQ]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.ACCOUNT_DELETED]: {
    category: "account",
    defaultChannels: ["email"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },

  // Provider
  [NotificationEvent.PROVIDER_APPLICATION]: {
    category: "provider",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.USER_APPLICATION]: {
    category: "account",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.USER_APPROVED]: {
    category: "account",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.USER_REJECTED]: {
    category: "account",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.PROVIDER_APP_RECEIVED]: {
    category: "provider",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROVIDER_APPROVED]: {
    category: "provider",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROVIDER_REJECTED]: {
    category: "provider",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROVIDER_REVISION_REQUESTED]: {
    category: "provider",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },

  // Booking
  [NotificationEvent.BOOKING_CREATED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.BOOKING_CONFIRMED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_REJECTED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_CANCELLED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.BOOKING_DELIVERED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_COMPLETED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.BOOKING_REMINDER]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.BOOKING_REFUNDED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "both",
  },
  // First Paid, First Secured (with provider acceptance)
  [NotificationEvent.BOOKING_ACCEPTED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_DECLINED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_PAYMENT_DUE]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_PAYMENT_REMINDER]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_PAYMENT_EXPIRED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_SLOT_FILLED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.BOOKING_LOST_RACE]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  // Reschedule
  [NotificationEvent.RESCHEDULE_REQUESTED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.RESCHEDULE_APPROVED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.RESCHEDULE_REJECTED]: {
    category: "booking",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },

  // Payment
  [NotificationEvent.PAYMENT_CONFIRMED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "both",
  },
  [NotificationEvent.PAYMENT_FAILED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.PAYMENT_OVERDUE]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.PAYOUT_REQUESTED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.PAYOUT_REQUEST_APPROVED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PAYOUT_REQUEST_COMPLETED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PAYOUT_PROCESSED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.INVOICE_GENERATED]: {
    category: "payment",
    defaultChannels: ["email"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.REFUND_REQUESTED]: {
    category: "payment",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "admin",
  },
  [NotificationEvent.REFUND_REQUEST_PROVIDER]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "provider",
  },
  [NotificationEvent.REFUND_PROVIDER_RESPONDED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.REFUND_DECIDED_PROVIDER]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "provider",
  },
  [NotificationEvent.REFUND_APPROVED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.REFUND_REJECTED]: {
    category: "payment",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "user",
  },

  // Proposal
  [NotificationEvent.PROPOSAL_SUBMITTED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.PROPOSAL_PENDING_USER]: {
    category: "proposal",
    defaultChannels: ["in_app"],
    priority: "low",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.PROPOSAL_APPROVED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROPOSAL_REJECTED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROPOSAL_ACCEPTED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.PROPOSAL_RECEIVED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.PROPOSAL_LOST]: {
    category: "proposal",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.CUSTOM_REQUEST_SUBMITTED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.CUSTOM_REQUEST_APPROVED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.CUSTOM_REQUEST_REJECTED]: {
    category: "proposal",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },

  // Message
  [NotificationEvent.MESSAGE_SUBMITTED]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "low",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.MESSAGE_PENDING_REVIEW]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "admin",
  },
  [NotificationEvent.MESSAGE_PENDING_RECIPIENT]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.MESSAGE_APPROVED]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.MESSAGE_DELIVERED]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.MESSAGE_REJECTED]: {
    category: "message",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },

  // Rating
  [NotificationEvent.RATING_RECEIVED]: {
    category: "rating",
    defaultChannels: ["in_app"],
    priority: "low",
    mandatory: false,
    recipientType: "provider",
  },
  [NotificationEvent.RATING_RESPONDED]: {
    category: "rating",
    defaultChannels: ["in_app"],
    priority: "low",
    mandatory: false,
    recipientType: "user",
  },

  // Complaint / Dispute (filed by a user or provider, moderated by admins)
  [NotificationEvent.COMPLAINT_SUBMITTED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: true,
    recipientType: "admin",
  },
  [NotificationEvent.COMPLAINT_RECEIVED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_MESSAGE]: {
    category: "system",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_RESPONDED]: {
    category: "system",
    defaultChannels: ["in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_RESOLVED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_REOPENED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_CLOSED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },
  [NotificationEvent.COMPLAINT_DISMISSED]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "both",
  },

  // Subscription
  [NotificationEvent.SUBSCRIPTION_ACTIVATED]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.SUBSCRIPTION_EXPIRING]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.SUBSCRIPTION_EXPIRED]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "high",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.SUBSCRIPTION_RENEWED]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.SUBSCRIPTION_PAYMENT_FAILED]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.SUBSCRIPTION_DOWNGRADED]: {
    category: "subscription",
    defaultChannels: ["email", "in_app"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },

  // Incentive
  [NotificationEvent.POINTS_EARNED]: {
    category: "incentive",
    defaultChannels: ["email", "in_app"],
    priority: "low",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.REWARD_REDEEMED]: {
    category: "incentive",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },

  // Enrollment
  [NotificationEvent.ENROLLMENT_CONFIRMED]: {
    category: "enrollment",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },
  [NotificationEvent.ENROLLMENT_COMPLETED]: {
    category: "enrollment",
    defaultChannels: ["email", "in_app"],
    priority: "normal",
    mandatory: false,
    recipientType: "user",
  },

  // System
  [NotificationEvent.SYSTEM_ANNOUNCEMENT]: {
    category: "system",
    defaultChannels: ["email", "in_app"],
    priority: "critical",
    mandatory: true,
    recipientType: "user",
  },
  [NotificationEvent.INACTIVE_ACCOUNTS]: {
    category: "system",
    defaultChannels: ["in_app", "email"],
    priority: "normal",
    mandatory: false,
    recipientType: "admin",
  },
};

/**
 * The payload shape expected on the BullMQ `notification` queue.
 * Publishers in the main backend MUST conform to this shape.
 */
export interface NotificationJobPayload {
  type: NotificationEvent;
  recipientId: string;
  /** Optional explicit recipient contact info — avoids a main-backend lookup round-trip. */
  recipient?: {
    email?: string;
    name?: string;
    deviceTokens?: string[];
  };
  /** Template variables. Must match the event's template contract. */
  data: Record<string, unknown>;
  /** Override default channels (rare). */
  channels?: NotificationChannel[];
  /** Override default priority (rare). */
  priority?: NotificationPriority;
  /** Idempotency key — prevents duplicate sends on retries/double-publishes. */
  idempotencyKey?: string;
  /** For scheduled reminders (e.g., BOOKING_REMINDER). */
  scheduledAt?: string; // ISO
  /** For grouping in the in-app feed (e.g., "booking:BK-20260420-A1F"). */
  groupKey?: string;
}

// ── Runtime contract ────────────────────────────────────────────────────────
// The zod mirror of the interface above. Producers validate on publish,
// consumers validate on receive.

export const NotificationChannelSchema = z.enum(['email', 'in_app', 'push']);
export const NotificationPrioritySchema = z.enum([
  'low',
  'normal',
  'high',
  'critical',
]);

export const NotificationJobPayloadSchema = z.object({
  type: z.nativeEnum(NotificationEvent),
  recipientId: z.string().min(1),
  recipient: z
    .object({
      email: z.string().email().optional(),
      name: z.string().optional(),
      deviceTokens: z.array(z.string()).optional(),
    })
    .optional(),
  data: z.record(z.unknown()).default({}),
  channels: z.array(NotificationChannelSchema).optional(),
  priority: NotificationPrioritySchema.optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
  scheduledAt: z.string().datetime().optional(),
  groupKey: z.string().max(128).optional(),
});

/** Queue names. NEVER rename these — in-flight jobs are dropped at cutover. */
export const NOTIFICATION_QUEUE = 'notification';
export const NOTIFICATION_DLQ = 'notification-dlq';
