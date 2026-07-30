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
export declare enum NotificationEvent {
    ACCOUNT_VERIFIED = "ACCOUNT_VERIFIED",
    ORGANISATION_EMAIL_VERIFICATION = "ORGANISATION_EMAIL_VERIFICATION",
    PERSONAL_EMAIL_VERIFICATION = "PERSONAL_EMAIL_VERIFICATION",
    PASSWORD_RESET = "PASSWORD_RESET",
    ACCOUNT_DISABLED = "ACCOUNT_DISABLED",
    ACCOUNT_REACTIVATED = "ACCOUNT_REACTIVATED",
    ACCOUNT_DELETION_REQ = "ACCOUNT_DELETION_REQ",
    ACCOUNT_DELETED = "ACCOUNT_DELETED",
    PROVIDER_APPLICATION = "PROVIDER_APPLICATION",
    PROVIDER_APP_RECEIVED = "PROVIDER_APP_RECEIVED",
    PROVIDER_APPROVED = "PROVIDER_APPROVED",
    PROVIDER_REJECTED = "PROVIDER_REJECTED",
    PROVIDER_REVISION_REQUESTED = "PROVIDER_REVISION_REQUESTED",
    USER_APPLICATION = "USER_APPLICATION",
    USER_APPROVED = "USER_APPROVED",
    USER_REJECTED = "USER_REJECTED",
    BOOKING_CREATED = "BOOKING_CREATED",
    BOOKING_CONFIRMED = "BOOKING_CONFIRMED",
    BOOKING_REJECTED = "BOOKING_REJECTED",
    BOOKING_CANCELLED = "BOOKING_CANCELLED",
    BOOKING_DELIVERED = "BOOKING_DELIVERED",
    BOOKING_COMPLETED = "BOOKING_COMPLETED",
    BOOKING_REMINDER = "BOOKING_REMINDER",
    BOOKING_REFUNDED = "BOOKING_REFUNDED",
    BOOKING_ACCEPTED = "BOOKING_ACCEPTED",
    BOOKING_DECLINED = "BOOKING_DECLINED",
    BOOKING_PAYMENT_DUE = "BOOKING_PAYMENT_DUE",
    BOOKING_PAYMENT_REMINDER = "BOOKING_PAYMENT_REMINDER",
    BOOKING_PAYMENT_EXPIRED = "BOOKING_PAYMENT_EXPIRED",
    BOOKING_SLOT_FILLED = "BOOKING_SLOT_FILLED",
    BOOKING_LOST_RACE = "BOOKING_LOST_RACE",
    RESCHEDULE_REQUESTED = "RESCHEDULE_REQUESTED",
    RESCHEDULE_APPROVED = "RESCHEDULE_APPROVED",
    RESCHEDULE_REJECTED = "RESCHEDULE_REJECTED",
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
    MESSAGE_SUBMITTED = "MESSAGE_SUBMITTED",
    MESSAGE_PENDING_REVIEW = "MESSAGE_PENDING_REVIEW",
    MESSAGE_PENDING_RECIPIENT = "MESSAGE_PENDING_RECIPIENT",
    MESSAGE_APPROVED = "MESSAGE_APPROVED",
    MESSAGE_DELIVERED = "MESSAGE_DELIVERED",
    MESSAGE_REJECTED = "MESSAGE_REJECTED",
    RATING_RECEIVED = "RATING_RECEIVED",
    RATING_RESPONDED = "RATING_RESPONDED",
    COMPLAINT_SUBMITTED = "COMPLAINT_SUBMITTED",
    COMPLAINT_RECEIVED = "COMPLAINT_RECEIVED",
    COMPLAINT_MESSAGE = "COMPLAINT_MESSAGE",
    COMPLAINT_RESPONDED = "COMPLAINT_RESPONDED",
    COMPLAINT_RESOLVED = "COMPLAINT_RESOLVED",
    COMPLAINT_REOPENED = "COMPLAINT_REOPENED",
    COMPLAINT_CLOSED = "COMPLAINT_CLOSED",
    COMPLAINT_DISMISSED = "COMPLAINT_DISMISSED",
    SUBSCRIPTION_ACTIVATED = "SUBSCRIPTION_ACTIVATED",
    SUBSCRIPTION_EXPIRING = "SUBSCRIPTION_EXPIRING",
    SUBSCRIPTION_EXPIRED = "SUBSCRIPTION_EXPIRED",
    SUBSCRIPTION_RENEWED = "SUBSCRIPTION_RENEWED",
    SUBSCRIPTION_PAYMENT_FAILED = "SUBSCRIPTION_PAYMENT_FAILED",
    SUBSCRIPTION_DOWNGRADED = "SUBSCRIPTION_DOWNGRADED",
    POINTS_EARNED = "POINTS_EARNED",
    REWARD_REDEEMED = "REWARD_REDEEMED",
    ENROLLMENT_CONFIRMED = "ENROLLMENT_CONFIRMED",
    ENROLLMENT_COMPLETED = "ENROLLMENT_COMPLETED",
    SYSTEM_ANNOUNCEMENT = "SYSTEM_ANNOUNCEMENT",
    INACTIVE_ACCOUNTS = "INACTIVE_ACCOUNTS"
}
export type NotificationCategory = "account" | "provider" | "booking" | "payment" | "proposal" | "message" | "rating" | "subscription" | "incentive" | "enrollment" | "system";
/** Runtime list of every category, in the order they are shown to users. */
export declare const NOTIFICATION_CATEGORIES: readonly ["account", "provider", "booking", "payment", "proposal", "message", "rating", "subscription", "incentive", "enrollment", "system"];
export type NotificationChannel = "email" | "in_app" | "push";
export type NotificationPriority = "low" | "normal" | "high" | "critical";
export type RecipientType = "user" | "provider" | "admin";
/**
 * Maps every event to its category and default metadata.
 * Keep in sync with Section 4 of the architecture doc.
 */
export declare const EVENT_META: Record<NotificationEvent, {
    category: NotificationCategory;
    defaultChannels: NotificationChannel[];
    priority: NotificationPriority;
    mandatory: boolean;
    recipientType: RecipientType | "both";
}>;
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
    scheduledAt?: string;
    /** For grouping in the in-app feed (e.g., "booking:BK-20260420-A1F"). */
    groupKey?: string;
}
export declare const NotificationChannelSchema: z.ZodEnum<["email", "in_app", "push"]>;
export declare const NotificationPrioritySchema: z.ZodEnum<["low", "normal", "high", "critical"]>;
export declare const NotificationJobPayloadSchema: z.ZodObject<{
    type: z.ZodNativeEnum<typeof NotificationEvent>;
    recipientId: z.ZodString;
    recipient: z.ZodOptional<z.ZodObject<{
        email: z.ZodOptional<z.ZodString>;
        name: z.ZodOptional<z.ZodString>;
        deviceTokens: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    }, "strip", z.ZodTypeAny, {
        email?: string | undefined;
        name?: string | undefined;
        deviceTokens?: string[] | undefined;
    }, {
        email?: string | undefined;
        name?: string | undefined;
        deviceTokens?: string[] | undefined;
    }>>;
    data: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    channels: z.ZodOptional<z.ZodArray<z.ZodEnum<["email", "in_app", "push"]>, "many">>;
    priority: z.ZodOptional<z.ZodEnum<["low", "normal", "high", "critical"]>>;
    idempotencyKey: z.ZodOptional<z.ZodString>;
    scheduledAt: z.ZodOptional<z.ZodString>;
    groupKey: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    type: NotificationEvent;
    recipientId: string;
    data: Record<string, unknown>;
    recipient?: {
        email?: string | undefined;
        name?: string | undefined;
        deviceTokens?: string[] | undefined;
    } | undefined;
    channels?: ("email" | "in_app" | "push")[] | undefined;
    priority?: "low" | "normal" | "high" | "critical" | undefined;
    idempotencyKey?: string | undefined;
    scheduledAt?: string | undefined;
    groupKey?: string | undefined;
}, {
    type: NotificationEvent;
    recipientId: string;
    recipient?: {
        email?: string | undefined;
        name?: string | undefined;
        deviceTokens?: string[] | undefined;
    } | undefined;
    data?: Record<string, unknown> | undefined;
    channels?: ("email" | "in_app" | "push")[] | undefined;
    priority?: "low" | "normal" | "high" | "critical" | undefined;
    idempotencyKey?: string | undefined;
    scheduledAt?: string | undefined;
    groupKey?: string | undefined;
}>;
/** Queue names. NEVER rename these — in-flight jobs are dropped at cutover. */
export declare const NOTIFICATION_QUEUE = "notification";
export declare const NOTIFICATION_DLQ = "notification-dlq";
