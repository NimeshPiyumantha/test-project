/**
 * Ported from `sago-mente-backend/src/modules/message/message.service.ts`.
 * Logic preserved verbatim; only the framework seams change:
 *   - module-level model imports → `@InjectModel` on Message / Conversation /
 *     ModerationLog / Provider / UserProfile.
 *   - `ApiError.*` → `ApiException.*` (same status codes + messages).
 *   - `logger.info/error` → Nest `Logger.log/error`.
 *   - `deleteStoredFile` → `FileStorageService.deleteStoredFile`.
 *   - `publishNotification` / `publishNotificationToAdmins` / `NotificationEvent`
 *     → `NotificationPublisherService` + `@sago/contracts`.
 *   - `mongoose.connection.db` → `@InjectConnection` Connection (the raw
 *     better-auth `user` collection lookups).
 *
 * SEAMS (Booking + ServiceListing not ported yet): the two `.findById(...).lean()`
 * reads and the two aggregation `$lookup` `from`s hit the raw collections
 * `bookings` / `servicelistings` via the injected Connection. `ServiceStatus` is
 * mirrored inline (source of truth: service.model.ts). See blockers.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import { FileStorageService } from '../../files/file-storage.service';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  CONVERSATION_MODEL,
  MESSAGE_MODEL,
  MODERATION_LOG_MODEL,
  MessageStatus,
  ModerationAction,
  ParticipantRole,
  WarningType,
  type ConversationDocument,
  type IAttachment,
  type MessageDocument,
  type ModerationLogDocument,
} from '../domain/message.schema';

// SEAM: service module not ported — mirror of `ServiceStatus` (service.model.ts).
enum ServiceStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  ARCHIVED = 'archived',
}

// SEAM: raw collection names for the unported Booking / ServiceListing models
// (default mongoose pluralisation, frozen collection names).
const BOOKING_COLLECTION = 'bookings';
const SERVICE_LISTING_COLLECTION = 'servicelistings';

// Edit window: 15 minutes after sending
const EDIT_WINDOW_MINUTES = 15;
const VISIBLE_TO_RECIPIENT_STATUSES = [
  MessageStatus.DELIVERED,
  MessageStatus.READ,
  MessageStatus.APPROVED,
] as const;

function editDeadline(): Date {
  const d = new Date();
  d.setMinutes(d.getMinutes() + EDIT_WINDOW_MINUTES);
  return d;
}

function truncatePreview(text: string, maxLength = 100): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  return [
    ...new Set(values.filter((value): value is string => !!value && value.trim().length > 0)),
  ];
}

function isObjectIdLike(value: string): boolean {
  return Types.ObjectId.isValid(value);
}

function getOtherParticipantId(participants: unknown, viewerAliases: Set<string>): string {
  if (!Array.isArray(participants)) return '';

  for (const participant of participants) {
    if (typeof participant !== 'string') continue;
    if (!viewerAliases.has(participant)) {
      return participant;
    }
  }

  return '';
}

function getViewerUnreadCount(unreadCount: unknown, viewerAliases: Set<string>): number {
  if (!unreadCount || typeof unreadCount !== 'object') return 0;

  const counts = unreadCount as Record<string, unknown>;
  let maxCount = 0;

  for (const alias of viewerAliases) {
    const rawValue = counts[alias];
    const value =
      typeof rawValue === 'number'
        ? rawValue
        : typeof rawValue === 'string'
          ? Number(rawValue)
          : Number.NaN;

    if (Number.isFinite(value) && value > maxCount) {
      maxCount = value;
    }
  }

  return maxCount;
}

function toIdString(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value instanceof Types.ObjectId) return value.toString();
  if (
    typeof value === 'object' &&
    typeof (value as { toString?: () => string }).toString === 'function'
  ) {
    const text = (value as { toString: () => string }).toString();
    return text && text !== '[object Object]' ? text : null;
  }
  return null;
}

function toObjectIdOrNull(value: unknown): Types.ObjectId | null {
  const id = toIdString(value);
  return id && Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null;
}

function buildConversationContextFilter(
  bookingId?: string,
  serviceId?: string,
  customRequestId?: string,
): Record<string, unknown> {
  const customRequestObjectId = toObjectIdOrNull(customRequestId);
  if (customRequestObjectId) {
    return { customRequestId: customRequestObjectId };
  }

  const bookingObjectId = toObjectIdOrNull(bookingId);
  if (bookingObjectId) {
    return { bookingId: bookingObjectId };
  }

  const serviceObjectId = toObjectIdOrNull(serviceId);
  if (serviceObjectId) {
    return {
      bookingId: null,
      serviceId: serviceObjectId,
      customRequestId: null,
    };
  }

  return {
    bookingId: null,
    serviceId: null,
    customRequestId: null,
  };
}

function buildConversationAliasQueries(
  senderAliases: string[],
  recipientAliases: string[],
  contextFilter: Record<string, unknown>,
) {
  const queries: Record<string, unknown>[] = [];

  for (const senderAlias of senderAliases) {
    for (const recipientAlias of recipientAliases) {
      if (senderAlias === recipientAlias) continue;
      queries.push({
        participants: { $all: [senderAlias, recipientAlias], $size: 2 },
        ...contextFilter,
      });
    }
  }

  return queries;
}

function buildInactiveServiceReason(status: ServiceStatus | null | undefined): string | null {
  if (status === ServiceStatus.DRAFT || status === ServiceStatus.ARCHIVED) {
    return 'Provider service is inactive or draft right now.';
  }
  return null;
}

type LinkedServiceState = {
  serviceId: string | null;
  status: ServiceStatus | null;
  isDeleted: boolean;
  interactionDisabled: boolean;
  interactionDisabledReason: string | null;
};

@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name);

  constructor(
    @InjectModel(MESSAGE_MODEL)
    private readonly messageModel: Model<MessageDocument>,
    @InjectModel(CONVERSATION_MODEL)
    private readonly conversationModel: Model<ConversationDocument>,
    @InjectModel(MODERATION_LOG_MODEL)
    private readonly moderationLogModel: Model<ModerationLogDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly fileStorage: FileStorageService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  private async findProviderParticipant(participantId: string) {
    if (isObjectIdLike(participantId)) {
      const byId = await this.providerModel
        .findById(participantId)
        .select('_id userId')
        .lean();
      if (byId) return byId;
    }

    return this.providerModel.findOne({ userId: participantId }).select('_id userId').lean();
  }

  private async findUserProfileParticipant(participantId: string) {
    if (isObjectIdLike(participantId)) {
      const byId = await this.userModel.findById(participantId).select('_id userId').lean();
      if (byId) return byId;
    }

    return this.userModel.findOne({ userId: participantId }).select('_id userId').lean();
  }

  private async resolveParticipantLookup(participantId: string, role: ParticipantRole) {
    if (role === ParticipantRole.PROVIDER) {
      const provider = await this.findProviderParticipant(participantId);
      if (provider) {
        const canonicalId = provider._id.toString();
        return {
          canonicalId,
          aliases: uniqueStrings([participantId, canonicalId, provider.userId]),
        };
      }
    }

    if (role === ParticipantRole.USER) {
      const profile = await this.findUserProfileParticipant(participantId);
      if (profile) {
        const canonicalId = profile.userId;
        return {
          canonicalId,
          aliases: uniqueStrings([participantId, canonicalId, profile._id.toString()]),
        };
      }
    }

    return {
      canonicalId: participantId,
      aliases: [participantId],
    };
  }

  private async getViewerAliases(userId: string): Promise<Set<string>> {
    const aliases = new Set<string>([userId]);

    const [provider, profile] = await Promise.all([
      this.findProviderParticipant(userId),
      this.findUserProfileParticipant(userId),
    ]);

    if (provider) {
      aliases.add(provider._id.toString());
      aliases.add(provider.userId);
    }

    if (profile) {
      aliases.add(profile._id.toString());
      aliases.add(profile.userId);
    }

    return aliases;
  }

  private async hasConversationMessageAccess(
    conversationId: unknown,
    viewerAliases: Set<string>,
  ): Promise<boolean> {
    const id = toIdString(conversationId);
    if (!id || !Types.ObjectId.isValid(id)) return false;

    const match = await this.messageModel.exists({
      conversationId: new Types.ObjectId(id),
      $or: [{ senderId: { $in: [...viewerAliases] } }, { recipientId: { $in: [...viewerAliases] } }],
    });

    return Boolean(match);
  }

  /**
   * Return the display name and profile photo URL for the other participant.
   *
   * Priority order:
   *   Provider participant (participantId = Provider ObjectId):
   *     1. Provider document firstName + lastName
   *     2. Provider document profilePhoto.url
   *     3. Fallback to Better Auth user name when provider doc has no name
   *   User participant (participantId = auth userId):
   *     1. UserProfile document firstName + lastName
   *     2. UserProfile document profilePhoto.url
   *     3. Fallback to Better Auth user name when no UserProfile found
   */
  private async resolveParticipantInfo(
    participantId: string,
  ): Promise<{ name: string | null; photoUrl: string | null }> {
    const db = this.connection.db!;

    // Provider path: participantId is the Provider document's ObjectId
    if (isObjectIdLike(participantId)) {
      try {
        const provider = (await this.providerModel
          .findById(participantId)
          .select('firstName lastName userId profilePhoto')
          .lean()) as {
          firstName?: string;
          lastName?: string;
          userId?: string;
          profilePhoto?: { url?: string } | null;
        } | null;

        if (provider) {
          const name =
            [provider.firstName, provider.lastName].filter(Boolean).join(' ').trim() || null;
          const photoUrl = provider.profilePhoto?.url ?? null;
          if (name) return { name, photoUrl };
          // Name not on provider doc — try auth user as fallback
          if (provider.userId && isObjectIdLike(provider.userId)) {
            try {
              const authUser = await db
                .collection('user')
                .findOne(
                  { _id: new Types.ObjectId(provider.userId) },
                  { projection: { name: 1 } },
                );
              const authUserName = typeof authUser?.name === 'string' ? authUser.name.trim() : '';
              if (authUserName) return { name: authUserName, photoUrl };
            } catch {
              /* fall through */
            }
          }
          return { name: null, photoUrl };
        }
      } catch {
        /* fall through */
      }
    }

    // User path: participantId is the auth userId
    try {
      const profile = (await this.userModel
        .findOne({ userId: participantId })
        .select('firstName lastName profilePhoto')
        .lean()) as {
        firstName?: string;
        lastName?: string;
        profilePhoto?: { url?: string } | null;
      } | null;

      if (profile) {
        const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() || null;
        const photoUrl = profile.profilePhoto?.url ?? null;
        return { name, photoUrl };
      }
    } catch {
      /* fall through */
    }

    // Final fallback: Better Auth user name field
    try {
      if (isObjectIdLike(participantId)) {
        const authUser = await db
          .collection('user')
          .findOne({ _id: new Types.ObjectId(participantId) }, { projection: { name: 1 } });
        const name = typeof authUser?.name === 'string' ? authUser.name.trim() : null;
        return { name: name || null, photoUrl: null };
      }
    } catch {
      /* fall through */
    }

    return { name: null, photoUrl: null };
  }

  private async resolveNotificationRecipientId(
    participantId: string,
    role?: ParticipantRole | string,
  ): Promise<string> {
    const normalizedRole = String(role ?? '').toLowerCase();

    if (normalizedRole === ParticipantRole.PROVIDER) {
      const provider = await this.findProviderParticipant(participantId);
      return provider?.userId ?? participantId;
    }

    if (normalizedRole === ParticipantRole.USER) {
      const profile = await this.findUserProfileParticipant(participantId);
      return profile?.userId ?? participantId;
    }

    const [provider, profile] = await Promise.all([
      this.findProviderParticipant(participantId),
      this.findUserProfileParticipant(participantId),
    ]);

    return provider?.userId ?? profile?.userId ?? participantId;
  }

  private async resolveLinkedServiceState(input: {
    serviceId?: string | Types.ObjectId | null;
    bookingId?: string | Types.ObjectId | null;
  }): Promise<LinkedServiceState> {
    let effectiveServiceId = toIdString(input.serviceId);

    if (!effectiveServiceId) {
      const bookingId = toIdString(input.bookingId);
      if (bookingId && Types.ObjectId.isValid(bookingId)) {
        const booking = await this.connection
          .collection(BOOKING_COLLECTION)
          .findOne({ _id: new Types.ObjectId(bookingId) }, { projection: { serviceId: 1 } });
        effectiveServiceId = toIdString(booking?.serviceId);
      }
    }

    if (!effectiveServiceId) {
      return {
        serviceId: null,
        status: null,
        isDeleted: false,
        interactionDisabled: false,
        interactionDisabledReason: null,
      };
    }

    // SEAM: original `ServiceListing.findById(effectiveServiceId)` — guard the
    // raw-collection lookup with an ObjectId validity check (an invalid id is
    // treated as "not found", i.e. deleted).
    const service = Types.ObjectId.isValid(effectiveServiceId)
      ? ((await this.connection
          .collection(SERVICE_LISTING_COLLECTION)
          .findOne(
            { _id: new Types.ObjectId(effectiveServiceId) },
            { projection: { _id: 1, status: 1 } },
          )) as { _id: Types.ObjectId; status?: ServiceStatus } | null)
      : null;

    if (!service) {
      return {
        serviceId: effectiveServiceId,
        status: null,
        isDeleted: true,
        interactionDisabled: true,
        interactionDisabledReason: 'This service is no longer available.',
      };
    }

    const interactionDisabled = service.status !== ServiceStatus.ACTIVE;

    return {
      serviceId: effectiveServiceId,
      status: service.status ?? null,
      isDeleted: false,
      interactionDisabled,
      interactionDisabledReason: interactionDisabled
        ? buildInactiveServiceReason(service.status)
        : null,
    };
  }

  /** Find or create a conversation between two participants */
  private async findOrCreateConversation(
    participantA: string,
    participantARole: ParticipantRole,
    participantB: string,
    participantBRole: ParticipantRole,
    subject: string,
    bookingId?: string,
    serviceId?: string,
    customRequestId?: string,
  ) {
    const [resolvedA, resolvedB] = await Promise.all([
      this.resolveParticipantLookup(participantA, participantARole),
      this.resolveParticipantLookup(participantB, participantBRole),
    ]);

    if (resolvedA.canonicalId === resolvedB.canonicalId) {
      throw ApiException.badRequest('Cannot send a message to yourself');
    }

    const userParticipant =
      participantARole === ParticipantRole.USER
        ? resolvedA.canonicalId
        : participantBRole === ParticipantRole.USER
          ? resolvedB.canonicalId
          : resolvedA.canonicalId;
    const providerParticipant =
      participantARole === ParticipantRole.PROVIDER
        ? resolvedA.canonicalId
        : participantBRole === ParticipantRole.PROVIDER
          ? resolvedB.canonicalId
          : resolvedB.canonicalId;
    const orderedParticipants = uniqueStrings([userParticipant, providerParticipant]);
    const contextFilter = buildConversationContextFilter(bookingId, serviceId, customRequestId);

    // Check if this exact booking/service/custom-request thread already exists.
    const existing = await this.conversationModel.findOne({
      participants: { $all: orderedParticipants, $size: 2 },
      ...contextFilter,
    });

    if (existing) {
      let changed = false;

      const nextServiceId = toObjectIdOrNull(serviceId);
      if (nextServiceId && existing.serviceId?.toString() !== nextServiceId.toString()) {
        existing.serviceId = nextServiceId;
        changed = true;
      }

      const nextBookingId = toObjectIdOrNull(bookingId);
      if (nextBookingId && existing.bookingId?.toString() !== nextBookingId.toString()) {
        existing.bookingId = nextBookingId;
        changed = true;
      }

      const nextCustomRequestId = toObjectIdOrNull(customRequestId);
      if (
        nextCustomRequestId &&
        existing.customRequestId?.toString() !== nextCustomRequestId.toString()
      ) {
        existing.customRequestId = nextCustomRequestId;
        changed = true;
      }

      const nextSubject = subject.trim();
      if (nextSubject && existing.subject !== nextSubject) {
        existing.subject = nextSubject;
        changed = true;
      }

      if (changed) {
        await existing.save();
      }

      return existing;
    }

    const legacyQueries = buildConversationAliasQueries(
      resolvedA.aliases,
      resolvedB.aliases,
      contextFilter,
    );
    if (legacyQueries.length > 0) {
      const legacyConversation = await this.conversationModel.findOne({ $or: legacyQueries });
      if (legacyConversation) {
        let changed = false;

        const nextServiceId = toObjectIdOrNull(serviceId);
        if (nextServiceId && legacyConversation.serviceId?.toString() !== nextServiceId.toString()) {
          legacyConversation.serviceId = nextServiceId;
          changed = true;
        }

        const nextBookingId = toObjectIdOrNull(bookingId);
        if (nextBookingId && legacyConversation.bookingId?.toString() !== nextBookingId.toString()) {
          legacyConversation.bookingId = nextBookingId;
          changed = true;
        }

        const nextCustomRequestId = toObjectIdOrNull(customRequestId);
        if (
          nextCustomRequestId &&
          legacyConversation.customRequestId?.toString() !== nextCustomRequestId.toString()
        ) {
          legacyConversation.customRequestId = nextCustomRequestId;
          changed = true;
        }

        const nextSubject = subject.trim();
        if (nextSubject && legacyConversation.subject !== nextSubject) {
          legacyConversation.subject = nextSubject;
          changed = true;
        }

        if (changed) {
          await legacyConversation.save();
        }

        return legacyConversation;
      }
    }

    return this.conversationModel.create({
      participants: orderedParticipants,
      subject,
      bookingId: toObjectIdOrNull(bookingId),
      serviceId: toObjectIdOrNull(serviceId),
      customRequestId: toObjectIdOrNull(customRequestId),
      lastMessageAt: new Date(),
      lastMessagePreview: '',
      unreadCount: {
        [orderedParticipants[0] ?? participantA]: 0,
        [orderedParticipants[1] ?? participantB]: 0,
      },
    });
  }

  // Fire admin + sender notifications when a message enters the moderation queue.
  // Best-effort: never throws so a transient lookup failure can't break sending.
  private async notifyOnMessageSubmitted(message: {
    _id: unknown;
    senderId: string;
    senderRole: ParticipantRole | string;
    recipientId: string;
    recipientRole: ParticipantRole | string;
    conversationId: unknown;
    subject?: string | null;
    bookingId?: unknown;
    serviceId?: unknown;
    customRequestId?: unknown;
    body: string;
  }): Promise<void> {
    try {
      const conversationId = message.conversationId?.toString() ?? '';
      const messageId = (message._id as { toString: () => string })?.toString() ?? '';
      const preview = truncatePreview(message.body, 120);

      const [senderInfo, recipientInfo] = await Promise.all([
        this.resolveParticipantInfo(message.senderId),
        this.resolveParticipantInfo(message.recipientId),
      ]);
      // Fan out to every admin so multi-admin teams don't lose moderation queue items.
      await this.notifications.publishNotificationToAdmins((adminId) => ({
        type: NotificationEvent.MESSAGE_PENDING_REVIEW,
        recipientId: adminId,
        data: {
          messageId,
          conversationId,
          senderId: message.senderId,
          recipientId: message.recipientId,
          senderName: senderInfo.name ?? 'A user',
          recipientName: recipientInfo.name ?? 'another user',
          subject: message.subject ?? '',
          bookingId: toIdString(message.bookingId) ?? '',
          serviceId: toIdString(message.serviceId) ?? '',
          customRequestId: toIdString(message.customRequestId) ?? '',
          preview,
        },
        idempotencyKey: `message-pending:${messageId}:${adminId}`,
        groupKey: `conversation:${conversationId}`,
      }));
    } catch (err) {
      this.logger.error({ err, messageId: message._id }, 'Failed to publish message-submit notifications');
    }
  }

  // ── Send message ────────────────────────────────────────────
  async sendMessage(
    senderId: string,
    senderRole: string,
    data: {
      recipientId: string;
      recipientRole: string;
      subject: string;
      body: string;
      bookingId?: string;
      serviceId?: string;
      customRequestId?: string;
      attachments?: IAttachment[];
    },
  ) {
    // ALL messages go through admin review — no direct delivery bypass
    const status = MessageStatus.PENDING_REVIEW;
    const linkedService = await this.resolveLinkedServiceState({
      serviceId: data.serviceId,
      bookingId: data.bookingId,
    });

    if (linkedService.isDeleted) {
      throw ApiException.notFound(
        linkedService.interactionDisabledReason ?? 'This service is no longer available.',
      );
    }

    // Custom-request threads have no service listing and shouldn't be gated by
    // service availability. Only enforce the "inactive service" check when this
    // message is genuinely tied to a real service.
    if (linkedService.interactionDisabled && !data.customRequestId) {
      throw ApiException.badRequest(
        linkedService.interactionDisabledReason ?? 'Provider service is inactive or draft right now.',
      );
    }

    const conversation = await this.findOrCreateConversation(
      senderId,
      senderRole as ParticipantRole,
      data.recipientId,
      data.recipientRole as ParticipantRole,
      data.subject,
      data.bookingId,
      linkedService.serviceId ?? data.serviceId,
      data.customRequestId,
    );

    const message = await this.messageModel.create({
      conversationId: conversation._id,
      subject: data.subject.trim(),
      bookingId: toObjectIdOrNull(data.bookingId),
      serviceId: toObjectIdOrNull(linkedService.serviceId ?? data.serviceId),
      customRequestId: toObjectIdOrNull(data.customRequestId),
      senderId,
      senderRole: senderRole as ParticipantRole,
      recipientId: data.recipientId,
      recipientRole: data.recipientRole as ParticipantRole,
      body: data.body,
      attachments: data.attachments || [],
      status,
      isDirectMessage: false, // all messages are admin-moderated
      editWindow: editDeadline(),
    });

    // Update conversation metadata
    const preview = data.body.length > 100 ? data.body.slice(0, 100) + '...' : data.body;
    conversation.lastMessageAt = new Date();
    conversation.lastMessagePreview = preview;
    // No unread increment yet — only when admin approves and delivers

    await conversation.save();

    await this.notifyOnMessageSubmitted(message);

    this.logger.log(
      { messageId: message._id, senderId, recipientId: data.recipientId, status },
      'Message sent',
    );

    return message;
  }

  // ── Reply to a message thread ───────────────────────────────
  async replyToConversation(
    senderId: string,
    senderRole: string,
    conversationId: string,
    body: string,
    attachments?: IAttachment[],
  ) {
    const conversation = await this.conversationModel.findById(conversationId);
    if (!conversation) throw ApiException.notFound('Conversation not found');
    const linkedService = await this.resolveLinkedServiceState({
      serviceId: conversation.serviceId,
      bookingId: conversation.bookingId,
    });

    if (linkedService.isDeleted) {
      throw ApiException.notFound(
        linkedService.interactionDisabledReason ?? 'This service is no longer available.',
      );
    }

    if (linkedService.interactionDisabled) {
      throw ApiException.badRequest(
        linkedService.interactionDisabledReason ?? 'Provider service is inactive or draft right now.',
      );
    }

    const senderAliases = await this.getViewerAliases(senderId);
    const senderIsParticipant = conversation.participants.some((participant) =>
      senderAliases.has(participant),
    );

    // Sender must be a participant
    if (
      !senderIsParticipant &&
      !(await this.hasConversationMessageAccess(conversation._id, senderAliases))
    ) {
      throw ApiException.forbidden('You are not a participant in this conversation');
    }

    const lastMsg = await this.messageModel
      .findOne({ conversationId: conversation._id })
      .sort({ createdAt: -1 })
      .lean();

    // Determine recipient (the other participant)
    const recipientId =
      conversation.participants.find((participant) => !senderAliases.has(participant)) ??
      (lastMsg && senderAliases.has(lastMsg.senderId) ? lastMsg.recipientId : undefined) ??
      (lastMsg && senderAliases.has(lastMsg.recipientId) ? lastMsg.senderId : undefined);
    if (!recipientId) {
      throw ApiException.badRequest('Unable to resolve conversation recipient');
    }

    // Determine recipient role from the last message in thread
    let recipientRole: ParticipantRole = ParticipantRole.USER;
    if (lastMsg) {
      if (senderAliases.has(lastMsg.senderId)) {
        recipientRole = lastMsg.recipientRole;
      } else if (senderAliases.has(lastMsg.recipientId)) {
        recipientRole = lastMsg.senderRole;
      } else if (lastMsg.senderId === recipientId) {
        recipientRole = lastMsg.senderRole;
      } else {
        recipientRole = lastMsg.recipientRole;
      }
    }

    // ALL replies go through admin review
    const status = MessageStatus.PENDING_REVIEW;

    const message = await this.messageModel.create({
      conversationId: conversation._id,
      subject: conversation.subject ?? null,
      bookingId: conversation.bookingId ?? null,
      serviceId: conversation.serviceId ?? null,
      customRequestId: conversation.customRequestId ?? null,
      senderId,
      senderRole: senderRole as ParticipantRole,
      recipientId,
      recipientRole,
      body,
      attachments: attachments || [],
      status,
      isDirectMessage: false,
      editWindow: editDeadline(),
    });

    const preview = body.length > 100 ? body.slice(0, 100) + '...' : body;
    conversation.lastMessageAt = new Date();
    conversation.lastMessagePreview = preview;
    // No unread increment — only when admin approves

    await conversation.save();

    await this.notifyOnMessageSubmitted(message);

    this.logger.log({ messageId: message._id, conversationId, senderId }, 'Reply sent');
    return message;
  }

  // ── Get inbox (conversations list) ──────────────────────────
  async getInbox(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const viewerAliases = await this.getViewerAliases(userId);
    const viewerAliasList = [...viewerAliases];
    const messageConversationIds = await this.messageModel.distinct('conversationId', {
      $or: [{ senderId: { $in: viewerAliasList } }, { recipientId: { $in: viewerAliasList } }],
    });

    const [result] = await this.conversationModel.aggregate([
      {
        $match: {
          $or: [{ participants: { $in: viewerAliasList } }, { _id: { $in: messageConversationIds } }],
        },
      },
      {
        $lookup: {
          from: this.messageModel.collection.name,
          let: {
            conversationId: '$_id',
            viewerAliases: viewerAliasList,
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ['$conversationId', '$$conversationId'],
                },
              },
            },
            { $sort: { createdAt: -1 } },
            {
              $match: {
                $expr: {
                  $or: [
                    { $in: ['$senderId', '$$viewerAliases'] },
                    { $in: ['$status', VISIBLE_TO_RECIPIENT_STATUSES] },
                  ],
                },
              },
            },
            {
              $limit: 1,
            },
            {
              $project: {
                body: 1,
                createdAt: 1,
                senderId: 1,
                recipientId: 1,
              },
            },
          ],
          as: 'visibleMessage',
        },
      },
      {
        $addFields: {
          visibleMessage: { $arrayElemAt: ['$visibleMessage', 0] },
        },
      },
      {
        $match: {
          visibleMessage: { $ne: null },
        },
      },
      {
        $lookup: {
          from: BOOKING_COLLECTION,
          localField: 'bookingId',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, serviceId: 1 } }],
          as: 'linkedBooking',
        },
      },
      {
        $addFields: {
          effectiveServiceId: {
            $ifNull: [
              '$serviceId',
              {
                $let: {
                  vars: { booking: { $arrayElemAt: ['$linkedBooking', 0] } },
                  in: '$$booking.serviceId',
                },
              },
            ],
          },
        },
      },
      {
        $lookup: {
          from: SERVICE_LISTING_COLLECTION,
          localField: 'effectiveServiceId',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, status: 1 } }],
          as: 'linkedService',
        },
      },
      {
        $addFields: {
          linkedService: { $arrayElemAt: ['$linkedService', 0] },
        },
      },
      {
        $match: {
          $or: [{ effectiveServiceId: null }, { linkedService: { $ne: null } }],
        },
      },
      {
        $addFields: {
          lastMessageAt: '$visibleMessage.createdAt',
          lastMessageSenderId: '$visibleMessage.senderId',
          lastMessageRecipientId: '$visibleMessage.recipientId',
          lastMessagePreview: {
            $cond: [
              { $gt: [{ $strLenCP: '$visibleMessage.body' }, 100] },
              { $concat: [{ $substrCP: ['$visibleMessage.body', 0, 100] }, '...'] },
              '$visibleMessage.body',
            ],
          },
        },
      },
      {
        $sort: {
          lastMessageAt: -1,
        },
      },
      {
        $facet: {
          docs: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                visibleMessage: 0,
                linkedBooking: 0,
              },
            },
          ],
          meta: [{ $count: 'total' }],
        },
      },
    ]);

    const docs = await Promise.all(
      (result?.docs ?? []).map(async (conversation: any) => {
        const { visibleMessage, ...rest } = conversation as {
          visibleMessage?: { body?: string; createdAt?: Date };
          [key: string]: unknown;
        };
        const preview = typeof rest.lastMessagePreview === 'string' ? rest.lastMessagePreview : '';
        const linkedServiceStatus =
          typeof rest.linkedService === 'object' &&
          rest.linkedService &&
          typeof (rest.linkedService as { status?: unknown }).status === 'string'
            ? ((rest.linkedService as { status: ServiceStatus }).status ?? null)
            : null;
        const otherParticipantId =
          getOtherParticipantId(rest.participants, viewerAliases) ||
          getOtherParticipantId(
            [toIdString(rest.lastMessageSenderId), toIdString(rest.lastMessageRecipientId)],
            viewerAliases,
          );
        const { name: peerDisplayName, photoUrl: peerPhotoUrl } = otherParticipantId
          ? await this.resolveParticipantInfo(otherParticipantId)
          : { name: null, photoUrl: null };

        return {
          ...rest,
          otherParticipant: otherParticipantId
            ? {
                _id: otherParticipantId,
                ...(peerDisplayName ? { name: peerDisplayName } : {}),
                ...(peerPhotoUrl ? { photoUrl: peerPhotoUrl } : {}),
              }
            : undefined,
          lastMessagePreview: truncatePreview(preview),
          lastMessageAt:
            visibleMessage?.createdAt ??
            (rest.lastMessageAt as Date | string | undefined) ??
            new Date(),
          viewerUnreadCount: getViewerUnreadCount(rest.unreadCount, viewerAliases),
          linkedServiceId: toIdString(rest.effectiveServiceId),
          linkedServiceStatus,
          interactionDisabled:
            linkedServiceStatus !== null && linkedServiceStatus !== ServiceStatus.ACTIVE,
          interactionDisabledReason: buildInactiveServiceReason(linkedServiceStatus),
        };
      }),
    );

    const total = result?.meta?.[0]?.total ?? 0;

    return { docs, total, page, limit };
  }

  // ── Get messages in a conversation ──────────────────────────
  async getConversationMessages(userId: string, conversationId: string, page = 1, limit = 50): Promise<any> {
    const conversation = await this.conversationModel.findById(conversationId);
    if (!conversation) throw ApiException.notFound('Conversation not found');
    const linkedService = await this.resolveLinkedServiceState({
      serviceId: conversation.serviceId,
      bookingId: conversation.bookingId,
    });

    if (linkedService.isDeleted) {
      throw ApiException.notFound(
        linkedService.interactionDisabledReason ?? 'This service is no longer available.',
      );
    }

    const viewerAliases = await this.getViewerAliases(userId);

    const canReadConversation =
      conversation.participants.some((participant) => viewerAliases.has(participant)) ||
      (await this.hasConversationMessageAccess(conversation._id, viewerAliases));

    if (!canReadConversation) {
      throw ApiException.forbidden('You are not a participant in this conversation');
    }

    const skip = (page - 1) * limit;
    const viewerAliasList = [...viewerAliases];
    const [docs, total] = await Promise.all([
      this.messageModel
        .find({
          conversationId,
          // Show: delivered/read messages to both, pending/rejected only to sender
          $or: [
            { status: { $in: [MessageStatus.DELIVERED, MessageStatus.READ, MessageStatus.APPROVED] } },
            { senderId: { $in: viewerAliasList } },
          ],
        })
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.messageModel.countDocuments({ conversationId }),
    ]);

    const decoratedDocs = docs.map((message) => ({
      ...message,
      viewerIsSender: viewerAliases.has(message.senderId),
      viewerIsRecipient: viewerAliases.has(message.recipientId),
    }));

    return { docs: decoratedDocs, total, page, limit };
  }

  // ── Mark message as read ────────────────────────────────────
  async markAsRead(userId: string, messageId: string) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    const viewerAliases = await this.getViewerAliases(userId);
    if (!viewerAliases.has(message.recipientId)) {
      throw ApiException.forbidden('You can only mark your own messages as read');
    }

    if (message.status !== MessageStatus.DELIVERED) {
      throw ApiException.badRequest('Message is not in delivered state');
    }

    message.status = MessageStatus.READ;
    message.readAt = new Date();
    await message.save();

    // Decrement unread count on conversation
    const conversation = await this.conversationModel.findById(message.conversationId);
    if (conversation) {
      const counterKey =
        [...viewerAliases].find((alias) => (conversation.unreadCount.get(alias) || 0) > 0) ??
        message.recipientId;
      const nextUnreadCount = await this.messageModel.countDocuments({
        conversationId: message.conversationId,
        recipientId: { $in: [...viewerAliases] },
        status: MessageStatus.DELIVERED,
      });

      conversation.unreadCount.set(counterKey, nextUnreadCount);

      // Keep legacy alias keys aligned so the inbox badge clears reliably.
      for (const alias of viewerAliases) {
        conversation.unreadCount.set(alias, nextUnreadCount);
      }

      await conversation.save();
    }

    return message;
  }

  // ── Get unread count ────────────────────────────────────────
  async getUnreadCount(userId: string) {
    const viewerAliases = await this.getViewerAliases(userId);
    const count = await this.messageModel.countDocuments({
      recipientId: { $in: [...viewerAliases] },
      status: MessageStatus.DELIVERED,
    });
    return { unreadCount: count };
  }

  // ── Edit message (within edit window) ───────────────────────
  async editMessage(userId: string, messageId: string, newBody: string) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    const viewerAliases = await this.getViewerAliases(userId);
    if (!viewerAliases.has(message.senderId)) {
      throw ApiException.forbidden('You can only edit your own messages');
    }

    if (new Date() > message.editWindow) {
      throw ApiException.badRequest('Edit window has expired (15 minutes)');
    }

    message.body = newBody;
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    this.logger.log({ messageId, userId }, 'Message edited');
    return message;
  }

  // ── Delete message (within edit window) ─────────────────────
  async deleteMessage(userId: string, messageId: string) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    const viewerAliases = await this.getViewerAliases(userId);
    if (!viewerAliases.has(message.senderId)) {
      throw ApiException.forbidden('You can only delete your own messages');
    }

    if (new Date() > message.editWindow) {
      throw ApiException.badRequest('Delete window has expired (15 minutes)');
    }

    if (message.attachments?.length) {
      await Promise.all(message.attachments.map((a) => this.fileStorage.deleteStoredFile(a.storedName)));
    }

    await message.deleteOne();
    this.logger.log({ messageId, userId }, 'Message deleted');
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN MODERATION
  // ═══════════════════════════════════════════════════════════

  // ── Approve message ─────────────────────────────────────────
  async approveMessage(adminId: string, messageId: string, adminNote?: string) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    if (message.status !== MessageStatus.PENDING_REVIEW) {
      throw ApiException.badRequest(`Message is already ${message.status}`);
    }

    const now = new Date();
    message.status = MessageStatus.DELIVERED;
    message.moderatedBy = adminId;
    message.moderatedAt = now;
    if (adminNote) message.adminNote = adminNote;
    await message.save();

    const conversation = await this.conversationModel.findById(message.conversationId);
    const participantIds = conversation?.participants ?? [];

    const [recipientNotificationId, senderNotificationId] = await Promise.all([
      this.resolveNotificationRecipientId(message.recipientId, message.recipientRole),
      this.resolveNotificationRecipientId(message.senderId, message.senderRole),
    ]);

    // Refresh per-viewer counters. Only messages addressed to that viewer count as unread.
    if (conversation) {
      for (const participantId of uniqueStrings([
        ...participantIds,
        message.senderId,
        message.recipientId,
      ])) {
        const aliases = await this.getViewerAliases(participantId);
        const nextUnreadCount = await this.messageModel.countDocuments({
          conversationId: message.conversationId,
          recipientId: { $in: [...aliases] },
          status: MessageStatus.DELIVERED,
        });

        for (const alias of aliases) {
          conversation.unreadCount.set(alias, nextUnreadCount);
        }
      }

      await conversation.save();
    }

    // Create moderation log entry
    const preview = message.body.length > 200 ? message.body.slice(0, 200) : message.body;
    await this.moderationLogModel.create({
      messageId: message._id,
      conversationId: message.conversationId,
      adminId,
      action: ModerationAction.APPROVED,
      rejectionReason: null,
      warningType: WarningType.NONE,
      adminNote: adminNote || null,
      senderId: message.senderId,
      senderRole: message.senderRole,
      recipientId: message.recipientId,
      recipientRole: message.recipientRole,
      messagePreview: preview,
      moderatedAt: now,
    });

    // Notify the recipient about delivery and the sender about approval.
    // Keep groupKey consistent so the UI groups notifications per conversation thread.
    const groupKey = `conversation:${message.conversationId?.toString() ?? ''}`;

    if (recipientNotificationId) {
      this.notifications.publishNotification({
        type: NotificationEvent.MESSAGE_DELIVERED,
        recipientId: recipientNotificationId,
        data: {
          messageId: message._id?.toString() ?? '',
          senderId: message.senderId,
          conversationId: message.conversationId?.toString() ?? '',
          subject: message.subject ?? conversation?.subject ?? '',
          bookingId: toIdString(message.bookingId ?? conversation?.bookingId) ?? '',
          serviceId: toIdString(message.serviceId ?? conversation?.serviceId) ?? '',
          customRequestId: toIdString(message.customRequestId ?? conversation?.customRequestId) ?? '',
          preview,
        },
        idempotencyKey: `message-delivered:${message._id}:${recipientNotificationId}`,
        groupKey,
      });
    }

    if (senderNotificationId) {
      this.notifications.publishNotification({
        type: NotificationEvent.MESSAGE_APPROVED,
        recipientId: senderNotificationId,
        data: {
          messageId: message._id?.toString() ?? '',
          recipientId: message.recipientId,
          conversationId: message.conversationId?.toString() ?? '',
          subject: message.subject ?? conversation?.subject ?? '',
          bookingId: toIdString(message.bookingId ?? conversation?.bookingId) ?? '',
          serviceId: toIdString(message.serviceId ?? conversation?.serviceId) ?? '',
          customRequestId: toIdString(message.customRequestId ?? conversation?.customRequestId) ?? '',
          preview,
        },
        idempotencyKey: `message-approved:${message._id}:${senderNotificationId}`,
        groupKey,
      });
    }

    this.logger.log({ messageId, adminId }, 'Message approved');
    return message;
  }

  // ── Reject message ──────────────────────────────────────────
  async rejectMessage(
    adminId: string,
    messageId: string,
    rejectionReason: string,
    warningType: string = 'none',
    adminNote?: string,
  ) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    if (message.status !== MessageStatus.PENDING_REVIEW) {
      throw ApiException.badRequest(`Message is already ${message.status}`);
    }

    const now = new Date();
    message.status = MessageStatus.REJECTED;
    message.moderatedBy = adminId;
    message.moderatedAt = now;
    message.rejectionReason = rejectionReason;
    message.warningType = warningType as WarningType;
    if (adminNote) message.adminNote = adminNote;
    await message.save();

    // Create moderation log entry
    const preview = message.body.length > 200 ? message.body.slice(0, 200) : message.body;
    await this.moderationLogModel.create({
      messageId: message._id,
      conversationId: message.conversationId,
      adminId,
      action: ModerationAction.REJECTED,
      rejectionReason,
      warningType: warningType as WarningType,
      adminNote: adminNote || null,
      senderId: message.senderId,
      senderRole: message.senderRole,
      recipientId: message.recipientId,
      recipientRole: message.recipientRole,
      messagePreview: preview,
      moderatedAt: now,
    });

    const senderNotificationId = await this.resolveNotificationRecipientId(
      message.senderId,
      message.senderRole,
    );
    const conversation = await this.conversationModel.findById(message.conversationId);

    // Notify sender that their message was rejected
    this.notifications.publishNotification({
      type: NotificationEvent.MESSAGE_REJECTED,
      recipientId: senderNotificationId,
      data: {
        messageId: message._id?.toString() ?? '',
        rejectionReason,
        conversationId: message.conversationId?.toString() ?? '',
        subject: message.subject ?? conversation?.subject ?? '',
        bookingId: toIdString(message.bookingId ?? conversation?.bookingId) ?? '',
        serviceId: toIdString(message.serviceId ?? conversation?.serviceId) ?? '',
        customRequestId: toIdString(message.customRequestId ?? conversation?.customRequestId) ?? '',
      },
      idempotencyKey: `message-rejected:${message._id}`,
      groupKey: `conversation:${message.conversationId?.toString() ?? ''}`,
    });

    this.logger.log(
      { messageId, adminId, reason: rejectionReason, warningType },
      'Message rejected with warning',
    );
    return message;
  }

  // ── Get pending moderation queue ────────────────────────────
  private async listMessagesWithConversationDetails(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
    sort: Record<string, 1 | -1>,
  ) {
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      this.messageModel.aggregate([
        { $match: filter },
        { $sort: sort },
        {
          $lookup: {
            from: this.conversationModel.collection.name,
            localField: 'conversationId',
            foreignField: '_id',
            as: 'conversation',
          },
        },
        {
          $addFields: {
            conversation: { $arrayElemAt: ['$conversation', 0] },
          },
        },
        {
          $addFields: {
            subject: { $ifNull: ['$subject', '$conversation.subject'] },
            bookingId: { $ifNull: ['$bookingId', '$conversation.bookingId'] },
            serviceId: { $ifNull: ['$serviceId', '$conversation.serviceId'] },
            customRequestId: {
              $ifNull: ['$customRequestId', '$conversation.customRequestId'],
            },
          },
        },
        {
          $project: {
            conversation: 0,
          },
        },
        { $skip: skip },
        { $limit: limit },
      ]),
      this.messageModel.countDocuments(filter),
    ]);

    return { docs, total, page, limit };
  }

  async getPendingMessages(page = 1, limit = 20) {
    return this.listMessagesWithConversationDetails(
      { status: MessageStatus.PENDING_REVIEW },
      page,
      limit,
      { createdAt: -1 },
    );
  }

  // ── Admin: get all messages ─────────────────────────────────
  async adminListMessages(page = 1, limit = 20, status?: string) {
    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;

    return this.listMessagesWithConversationDetails(filter, page, limit, { createdAt: -1 });
  }

  // ── Admin: add internal note ────────────────────────────────
  async addAdminNote(adminId: string, messageId: string, note: string) {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw ApiException.notFound('Message not found');

    message.adminNote = note;
    await message.save();

    this.logger.log({ messageId, adminId }, 'Admin note added');
    return message;
  }

  // ═══════════════════════════════════════════════════════════
  // MODERATION LOG QUERIES
  // ═══════════════════════════════════════════════════════════

  // ── Get moderation logs (admin) ─────────────────────────────
  async getModerationLogs(
    page = 1,
    limit = 20,
    filters: { action?: string; adminId?: string; senderId?: string } = {},
  ) {
    const skip = (page - 1) * limit;
    const query: any = {};
    if (filters.action) query.action = filters.action;
    if (filters.adminId) query.adminId = filters.adminId;
    if (filters.senderId) query.senderId = filters.senderId;

    const [docs, total] = await Promise.all([
      this.moderationLogModel.find(query).sort({ moderatedAt: -1 }).skip(skip).limit(limit).lean(),
      this.moderationLogModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Get moderation log by message ID ────────────────────────
  async getModerationLogByMessageId(messageId: string) {
    return this.moderationLogModel
      .find({ messageId: new Types.ObjectId(messageId) })
      .sort({ moderatedAt: -1 })
      .lean();
  }

  // ── Get moderation stats (admin dashboard) ──────────────────
  async getModerationStats() {
    const [total, pending, totalApproved, totalRejected, recentLogs] = await Promise.all([
      this.messageModel.countDocuments({}),
      this.messageModel.countDocuments({ status: MessageStatus.PENDING_REVIEW }),
      this.moderationLogModel.countDocuments({ action: ModerationAction.APPROVED }),
      this.moderationLogModel.countDocuments({ action: ModerationAction.REJECTED }),
      this.moderationLogModel.find().sort({ moderatedAt: -1 }).limit(10).lean(),
    ]);

    // Warning breakdown
    const warningBreakdown = await this.moderationLogModel.aggregate([
      { $match: { action: ModerationAction.REJECTED } },
      { $group: { _id: '$warningType', count: { $sum: 1 } } },
    ]);

    return {
      total,
      pending,
      approved: totalApproved,
      rejected: totalRejected,
      totalApproved,
      totalRejected,
      totalModerated: totalApproved + totalRejected,
      warningBreakdown,
      recentActivity: recentLogs,
    };
  }
}
