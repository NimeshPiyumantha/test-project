"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NOTIFICATION_DLQ = exports.NOTIFICATION_QUEUE = exports.NotificationJobPayloadSchema = exports.NotificationPrioritySchema = exports.NotificationChannelSchema = exports.EVENT_META = exports.NOTIFICATION_CATEGORIES = exports.NotificationEvent = void 0;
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
const zod_1 = require("zod");
var NotificationEvent;
(function (NotificationEvent) {
    // ── Account ──
    NotificationEvent["ACCOUNT_VERIFIED"] = "ACCOUNT_VERIFIED";
    NotificationEvent["ORGANISATION_EMAIL_VERIFICATION"] = "ORGANISATION_EMAIL_VERIFICATION";
    NotificationEvent["PERSONAL_EMAIL_VERIFICATION"] = "PERSONAL_EMAIL_VERIFICATION";
    NotificationEvent["PASSWORD_RESET"] = "PASSWORD_RESET";
    NotificationEvent["ACCOUNT_DISABLED"] = "ACCOUNT_DISABLED";
    NotificationEvent["ACCOUNT_REACTIVATED"] = "ACCOUNT_REACTIVATED";
    NotificationEvent["ACCOUNT_DELETION_REQ"] = "ACCOUNT_DELETION_REQ";
    NotificationEvent["ACCOUNT_DELETED"] = "ACCOUNT_DELETED";
    // ── Provider ──
    NotificationEvent["PROVIDER_APPLICATION"] = "PROVIDER_APPLICATION";
    NotificationEvent["PROVIDER_APP_RECEIVED"] = "PROVIDER_APP_RECEIVED";
    NotificationEvent["PROVIDER_APPROVED"] = "PROVIDER_APPROVED";
    NotificationEvent["PROVIDER_REJECTED"] = "PROVIDER_REJECTED";
    NotificationEvent["PROVIDER_REVISION_REQUESTED"] = "PROVIDER_REVISION_REQUESTED";
    // ── User (organisation account review) ──
    NotificationEvent["USER_APPLICATION"] = "USER_APPLICATION";
    NotificationEvent["USER_APPROVED"] = "USER_APPROVED";
    NotificationEvent["USER_REJECTED"] = "USER_REJECTED";
    // ── Booking ──
    NotificationEvent["BOOKING_CREATED"] = "BOOKING_CREATED";
    NotificationEvent["BOOKING_CONFIRMED"] = "BOOKING_CONFIRMED";
    NotificationEvent["BOOKING_REJECTED"] = "BOOKING_REJECTED";
    NotificationEvent["BOOKING_CANCELLED"] = "BOOKING_CANCELLED";
    NotificationEvent["BOOKING_DELIVERED"] = "BOOKING_DELIVERED";
    NotificationEvent["BOOKING_COMPLETED"] = "BOOKING_COMPLETED";
    NotificationEvent["BOOKING_REMINDER"] = "BOOKING_REMINDER";
    NotificationEvent["BOOKING_REFUNDED"] = "BOOKING_REFUNDED";
    // First Paid, First Secured (with provider acceptance) flow
    NotificationEvent["BOOKING_ACCEPTED"] = "BOOKING_ACCEPTED";
    NotificationEvent["BOOKING_DECLINED"] = "BOOKING_DECLINED";
    NotificationEvent["BOOKING_PAYMENT_DUE"] = "BOOKING_PAYMENT_DUE";
    NotificationEvent["BOOKING_PAYMENT_REMINDER"] = "BOOKING_PAYMENT_REMINDER";
    NotificationEvent["BOOKING_PAYMENT_EXPIRED"] = "BOOKING_PAYMENT_EXPIRED";
    NotificationEvent["BOOKING_SLOT_FILLED"] = "BOOKING_SLOT_FILLED";
    NotificationEvent["BOOKING_LOST_RACE"] = "BOOKING_LOST_RACE";
    // Reschedule (post-payment, provider-approved)
    NotificationEvent["RESCHEDULE_REQUESTED"] = "RESCHEDULE_REQUESTED";
    NotificationEvent["RESCHEDULE_APPROVED"] = "RESCHEDULE_APPROVED";
    NotificationEvent["RESCHEDULE_REJECTED"] = "RESCHEDULE_REJECTED";
    // ── Payment ──
    NotificationEvent["PAYMENT_CONFIRMED"] = "PAYMENT_CONFIRMED";
    NotificationEvent["PAYMENT_FAILED"] = "PAYMENT_FAILED";
    NotificationEvent["PAYMENT_OVERDUE"] = "PAYMENT_OVERDUE";
    NotificationEvent["PAYOUT_REQUESTED"] = "PAYOUT_REQUESTED";
    NotificationEvent["PAYOUT_REQUEST_APPROVED"] = "PAYOUT_REQUEST_APPROVED";
    NotificationEvent["PAYOUT_REQUEST_COMPLETED"] = "PAYOUT_REQUEST_COMPLETED";
    NotificationEvent["PAYOUT_PROCESSED"] = "PAYOUT_PROCESSED";
    NotificationEvent["INVOICE_GENERATED"] = "INVOICE_GENERATED";
    NotificationEvent["REFUND_REQUESTED"] = "REFUND_REQUESTED";
    NotificationEvent["REFUND_REQUEST_PROVIDER"] = "REFUND_REQUEST_PROVIDER";
    NotificationEvent["REFUND_PROVIDER_RESPONDED"] = "REFUND_PROVIDER_RESPONDED";
    NotificationEvent["REFUND_DECIDED_PROVIDER"] = "REFUND_DECIDED_PROVIDER";
    NotificationEvent["REFUND_APPROVED"] = "REFUND_APPROVED";
    NotificationEvent["REFUND_REJECTED"] = "REFUND_REJECTED";
    // ── Proposal ──
    NotificationEvent["PROPOSAL_SUBMITTED"] = "PROPOSAL_SUBMITTED";
    NotificationEvent["PROPOSAL_PENDING_USER"] = "PROPOSAL_PENDING_USER";
    NotificationEvent["PROPOSAL_APPROVED"] = "PROPOSAL_APPROVED";
    NotificationEvent["PROPOSAL_REJECTED"] = "PROPOSAL_REJECTED";
    NotificationEvent["PROPOSAL_ACCEPTED"] = "PROPOSAL_ACCEPTED";
    NotificationEvent["PROPOSAL_RECEIVED"] = "PROPOSAL_RECEIVED";
    NotificationEvent["PROPOSAL_LOST"] = "PROPOSAL_LOST";
    NotificationEvent["CUSTOM_REQUEST_SUBMITTED"] = "CUSTOM_REQUEST_SUBMITTED";
    NotificationEvent["CUSTOM_REQUEST_APPROVED"] = "CUSTOM_REQUEST_APPROVED";
    NotificationEvent["CUSTOM_REQUEST_REJECTED"] = "CUSTOM_REQUEST_REJECTED";
    // ── Message ──
    NotificationEvent["MESSAGE_SUBMITTED"] = "MESSAGE_SUBMITTED";
    NotificationEvent["MESSAGE_PENDING_REVIEW"] = "MESSAGE_PENDING_REVIEW";
    NotificationEvent["MESSAGE_PENDING_RECIPIENT"] = "MESSAGE_PENDING_RECIPIENT";
    NotificationEvent["MESSAGE_APPROVED"] = "MESSAGE_APPROVED";
    NotificationEvent["MESSAGE_DELIVERED"] = "MESSAGE_DELIVERED";
    NotificationEvent["MESSAGE_REJECTED"] = "MESSAGE_REJECTED";
    // ── Rating ──
    NotificationEvent["RATING_RECEIVED"] = "RATING_RECEIVED";
    NotificationEvent["RATING_RESPONDED"] = "RATING_RESPONDED";
    // ── Complaint / Dispute (support cases) ──
    NotificationEvent["COMPLAINT_SUBMITTED"] = "COMPLAINT_SUBMITTED";
    NotificationEvent["COMPLAINT_RECEIVED"] = "COMPLAINT_RECEIVED";
    NotificationEvent["COMPLAINT_MESSAGE"] = "COMPLAINT_MESSAGE";
    NotificationEvent["COMPLAINT_RESPONDED"] = "COMPLAINT_RESPONDED";
    NotificationEvent["COMPLAINT_RESOLVED"] = "COMPLAINT_RESOLVED";
    NotificationEvent["COMPLAINT_REOPENED"] = "COMPLAINT_REOPENED";
    NotificationEvent["COMPLAINT_CLOSED"] = "COMPLAINT_CLOSED";
    NotificationEvent["COMPLAINT_DISMISSED"] = "COMPLAINT_DISMISSED";
    // ── Subscription ──
    NotificationEvent["SUBSCRIPTION_ACTIVATED"] = "SUBSCRIPTION_ACTIVATED";
    NotificationEvent["SUBSCRIPTION_EXPIRING"] = "SUBSCRIPTION_EXPIRING";
    NotificationEvent["SUBSCRIPTION_EXPIRED"] = "SUBSCRIPTION_EXPIRED";
    NotificationEvent["SUBSCRIPTION_RENEWED"] = "SUBSCRIPTION_RENEWED";
    NotificationEvent["SUBSCRIPTION_PAYMENT_FAILED"] = "SUBSCRIPTION_PAYMENT_FAILED";
    NotificationEvent["SUBSCRIPTION_DOWNGRADED"] = "SUBSCRIPTION_DOWNGRADED";
    // ── Incentive ──
    NotificationEvent["POINTS_EARNED"] = "POINTS_EARNED";
    NotificationEvent["REWARD_REDEEMED"] = "REWARD_REDEEMED";
    // ── Enrollment ──
    NotificationEvent["ENROLLMENT_CONFIRMED"] = "ENROLLMENT_CONFIRMED";
    NotificationEvent["ENROLLMENT_COMPLETED"] = "ENROLLMENT_COMPLETED";
    // ── System ──
    NotificationEvent["SYSTEM_ANNOUNCEMENT"] = "SYSTEM_ANNOUNCEMENT";
    NotificationEvent["INACTIVE_ACCOUNTS"] = "INACTIVE_ACCOUNTS";
})(NotificationEvent || (exports.NotificationEvent = NotificationEvent = {}));
/** Runtime list of every category, in the order they are shown to users. */
exports.NOTIFICATION_CATEGORIES = [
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
];
/**
 * Maps every event to its category and default metadata.
 * Keep in sync with Section 4 of the architecture doc.
 */
exports.EVENT_META = {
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
// ── Runtime contract ────────────────────────────────────────────────────────
// The zod mirror of the interface above. Producers validate on publish,
// consumers validate on receive.
exports.NotificationChannelSchema = zod_1.z.enum(['email', 'in_app', 'push']);
exports.NotificationPrioritySchema = zod_1.z.enum([
    'low',
    'normal',
    'high',
    'critical',
]);
exports.NotificationJobPayloadSchema = zod_1.z.object({
    type: zod_1.z.nativeEnum(NotificationEvent),
    recipientId: zod_1.z.string().min(1),
    recipient: zod_1.z
        .object({
        email: zod_1.z.string().email().optional(),
        name: zod_1.z.string().optional(),
        deviceTokens: zod_1.z.array(zod_1.z.string()).optional(),
    })
        .optional(),
    data: zod_1.z.record(zod_1.z.unknown()).default({}),
    channels: zod_1.z.array(exports.NotificationChannelSchema).optional(),
    priority: exports.NotificationPrioritySchema.optional(),
    idempotencyKey: zod_1.z.string().min(8).max(128).optional(),
    scheduledAt: zod_1.z.string().datetime().optional(),
    groupKey: zod_1.z.string().max(128).optional(),
});
/** Queue names. NEVER rename these — in-flight jobs are dropped at cutover. */
exports.NOTIFICATION_QUEUE = 'notification';
exports.NOTIFICATION_DLQ = 'notification-dlq';
