/**
 * Ported from `sago-mente-backend/src/modules/complaint/complaint.service.ts`.
 * Logic copied VERBATIM. Seams:
 *   - `ApiError` → `ApiException`.
 *   - `Complaint` / `CaseMessage` / `CaseAuditLog` default-export models → the
 *     three injected models (`@InjectModel`).
 *   - `Provider` / `UserProfile` models → injected (both modules are ported).
 *   - `publishNotification` / `publishNotificationToAdmins` lib functions →
 *     `NotificationPublisherService` methods (`NotificationEvent` from @sago/contracts).
 *   - The `Booking` model is NOT ported yet → BOOKING SEAM: the raw `bookings`
 *     collection is queried through the injected mongoose `Connection`. The two
 *     `.populate()` joins in `listCaseBookingOptions` are reproduced with explicit
 *     lookups (`servicelistings` raw collection for the service, the injected
 *     Provider model for the provider) — see blockers.
 *   - `BookingStatus` / `PaymentStatus` enums are ported inline (small pure enums
 *     mirroring booking.model.ts) since the booking module is unported.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { NotificationEvent } from '@sago/contracts';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  CASE_AUDIT_LOG_MODEL,
  CASE_MESSAGE_MODEL,
  COMPLAINT_MODEL,
  CaseAuditAction,
  ComplaintCaseType,
  ComplaintCategory,
  ComplaintPartyRole,
  ComplaintPriority,
  ComplaintStatus,
  TERMINAL_STATUSES,
  type CaseAuditLogDocument,
  type CaseMessageDocument,
  type ComplaintDocument,
} from '../domain/complaint.schema';
import {
  CASE_TYPE_BY_ROLE,
  isCategoryAllowedForCase,
} from '../domain/complaint.constants';

// ── Booking enums (seam — mirror `booking/booking.model.ts`) ──
enum BookingStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  CONFIRMED = 'confirmed',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  DELIVERED = 'delivered',
  COMPLETED = 'completed',
}
enum PaymentStatus {
  UNPAID = 'unpaid',
  PAID = 'paid',
  REFUNDED = 'refunded',
}

const ADMIN_BUCKET = 'admin';
const ACTIVE_STATUSES = [
  ComplaintStatus.OPEN,
  ComplaintStatus.IN_PROGRESS,
  ComplaintStatus.AWAITING_ADMIN,
  ComplaintStatus.AWAITING_COMPLAINANT,
  ComplaintStatus.AWAITING_USER,
  ComplaintStatus.AWAITING_PROVIDER,
];
const PARTY_BOOKING_STATUSES = [
  BookingStatus.ACCEPTED,
  BookingStatus.CONFIRMED,
  BookingStatus.DELIVERED,
  BookingStatus.COMPLETED,
];

type CaseDoc = ComplaintDocument;

export interface OpenCaseInput {
  caseType?: ComplaintCaseType | 'party' | 'account' | 'technical' | null;
  // Absent for platform-directed cases (account / technical).
  respondentId?: string | null;
  respondentRole: ComplaintPartyRole;
  bookingId?: string | null;
  category: ComplaintCategory;
  subject: string;
  description: string;
}

// ── Pure helpers ─────────────────────────────────────────
function truncatePreview(body: string, max = 140): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function cleanPlainText(value: string, max: number, label: string): string {
  const clean = String(value ?? '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .split('')
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) throw ApiException.badRequest(`${label} is required`);
  if (clean.length > max) throw ApiException.badRequest(`${label} is too long`);
  return clean;
}

function viewerIsParty(
  c: CaseDoc,
  userId: string,
): 'complainant' | 'respondent' | null {
  if (c.complainantId === userId) return 'complainant';
  if (c.respondentId === userId) return 'respondent';
  return null;
}

function bumpUnread(c: CaseDoc, key: string, by = 1) {
  const current = c.unreadCount?.get(key) ?? 0;
  c.unreadCount.set(key, current + by);
}

function awaitingStatusFor(role: ComplaintPartyRole): ComplaintStatus {
  return role === ComplaintPartyRole.PROVIDER
    ? ComplaintStatus.AWAITING_PROVIDER
    : ComplaintStatus.AWAITING_USER;
}

function isPartyCaseType(caseType?: ComplaintCaseType | null): boolean {
  return (
    caseType === ComplaintCaseType.ISSUE_WITH_PROVIDER ||
    caseType === ComplaintCaseType.ISSUE_WITH_USER
  );
}

function assertPartyBookingEligible(booking: {
  status?: BookingStatus | string | null;
  paymentStatus?: PaymentStatus | string | null;
}): void {
  if (
    !PARTY_BOOKING_STATUSES.includes(booking.status as BookingStatus) ||
    booking.paymentStatus !== PaymentStatus.PAID
  ) {
    throw ApiException.badRequest(
      'Selected booking must be provider accepted and successfully paid for this support case',
    );
  }
}

function serviceName(booking: {
  serviceId?: unknown;
  serviceType?: string | null;
}): string {
  const service = booking.serviceId as {
    title?: string;
    subject?: string;
    serviceType?: string;
  } | null;
  return (
    service?.title ||
    service?.subject ||
    service?.serviceType ||
    booking.serviceType ||
    'Service'
  );
}

function bookingDate(booking: {
  confirmedDate?: Date | string | null;
  requestedDate?: Date | string | null;
}): Date | string | null | undefined {
  return booking.confirmedDate ?? booking.requestedDate;
}

@Injectable()
export class ComplaintService {
  constructor(
    @InjectModel(COMPLAINT_MODEL)
    private readonly complaintModel: Model<ComplaintDocument>,
    @InjectModel(CASE_MESSAGE_MODEL)
    private readonly caseMessageModel: Model<CaseMessageDocument>,
    @InjectModel(CASE_AUDIT_LOG_MODEL)
    private readonly caseAuditLogModel: Model<CaseAuditLogDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly publisher: NotificationPublisherService,
  ) {}

  // ── Booking seam (raw `bookings` collection until booking module ports) ──
  private async findBookingById(
    id: string,
  ): Promise<Record<string, unknown> | null> {
    return this.connection
      .collection('bookings')
      .findOne({ _id: new Types.ObjectId(id) });
  }

  // ── Case access / audit / notification helpers (need injected deps) ──
  private async loadAccessible(
    id: string,
    userId: string,
    isAdmin: boolean,
  ): Promise<CaseDoc> {
    if (!Types.ObjectId.isValid(id))
      throw ApiException.badRequest('Invalid case id');
    const c = await this.complaintModel.findById(id);
    if (!c) throw ApiException.notFound('Case not found');
    const viewerParty = viewerIsParty(c, userId);
    if (!isAdmin && !viewerParty) {
      throw ApiException.forbidden('You are not a party to this case');
    }
    if (!isAdmin && viewerParty === 'respondent' && !c.respondentInvited) {
      throw ApiException.forbidden('You are not a party to this case');
    }
    return c;
  }

  private async writeAudit(
    caseId: Types.ObjectId,
    actorId: string,
    actorRole: ComplaintPartyRole,
    action: CaseAuditAction,
    extra: {
      fromStatus?: string | null;
      toStatus?: string | null;
      note?: string | null;
    } = {},
  ) {
    await this.caseAuditLogModel.create({
      caseId,
      actorId,
      actorRole,
      action,
      fromStatus: extra.fromStatus ?? null,
      toStatus: extra.toStatus ?? null,
      note: extra.note ?? null,
    });
  }

  private normalizeCaseType(
    complainantRole: ComplaintPartyRole,
    input: OpenCaseInput,
  ): ComplaintCaseType {
    if (
      complainantRole !== ComplaintPartyRole.USER &&
      complainantRole !== ComplaintPartyRole.PROVIDER
    ) {
      throw ApiException.forbidden('Only users and providers can open support cases');
    }
    if (
      input.caseType &&
      Object.values(ComplaintCaseType).includes(input.caseType as ComplaintCaseType)
    ) {
      return input.caseType as ComplaintCaseType;
    }
    if (input.caseType === 'account')
      return CASE_TYPE_BY_ROLE[complainantRole].account;
    if (input.caseType === 'technical')
      return CASE_TYPE_BY_ROLE[complainantRole].technical;
    if (input.respondentRole === ComplaintPartyRole.PLATFORM) {
      if (input.category === ComplaintCategory.TECHNICAL) {
        return CASE_TYPE_BY_ROLE[complainantRole].technical;
      }
      return CASE_TYPE_BY_ROLE[complainantRole].account;
    }
    return CASE_TYPE_BY_ROLE[complainantRole].party;
  }

  private async resolveProviderUserId(providerDocId: unknown): Promise<string> {
    if (!providerDocId || !Types.ObjectId.isValid(String(providerDocId))) {
      throw ApiException.badRequest('Booking does not have a valid provider');
    }
    const provider = await this.providerModel
      .findById(providerDocId as string)
      .select('userId')
      .lean();
    if (!provider?.userId)
      throw ApiException.badRequest('Booking does not have a valid provider');
    return String(provider.userId);
  }

  private async verifyUserAccount(userId: string): Promise<void> {
    const user = await this.userModel.findOne({ userId }).select('_id').lean();
    if (!user) throw ApiException.badRequest('Booking does not have a valid user');
  }

  private async resolveCaseParties(
    complainantId: string,
    complainantRole: ComplaintPartyRole,
    caseType: ComplaintCaseType,
    input: OpenCaseInput,
  ): Promise<{
    respondentId: string | null;
    respondentRole: ComplaintPartyRole;
    bookingId: string | null;
  }> {
    const isUserPartyCase =
      complainantRole === ComplaintPartyRole.USER &&
      caseType === ComplaintCaseType.ISSUE_WITH_PROVIDER;
    const isProviderPartyCase =
      complainantRole === ComplaintPartyRole.PROVIDER &&
      caseType === ComplaintCaseType.ISSUE_WITH_USER;

    if (!isUserPartyCase && !isProviderPartyCase) {
      if (input.bookingId && !Types.ObjectId.isValid(input.bookingId)) {
        throw ApiException.badRequest('Invalid booking id');
      }
      if (input.bookingId) {
        const booking = await this.findBookingById(input.bookingId);
        if (!booking) throw ApiException.notFound('Booking not found');
        if (
          complainantRole === ComplaintPartyRole.USER &&
          String(booking.userId) !== complainantId
        ) {
          throw ApiException.forbidden('You do not have access to this booking');
        }
        if (complainantRole === ComplaintPartyRole.PROVIDER) {
          const provider = await this.providerModel
            .findOne({ userId: complainantId })
            .select('_id')
            .lean();
          if (!provider?._id || String(booking.providerId) !== String(provider._id)) {
            throw ApiException.forbidden('You do not have access to this booking');
          }
        }
      }
      return {
        respondentId: null,
        respondentRole: ComplaintPartyRole.PLATFORM,
        bookingId: input.bookingId ?? null,
      };
    }

    if (!input.bookingId || !Types.ObjectId.isValid(input.bookingId)) {
      throw ApiException.badRequest('Related booking is required');
    }

    const booking = await this.findBookingById(input.bookingId);
    if (!booking) throw ApiException.notFound('Booking not found');
    assertPartyBookingEligible(booking);

    if (isUserPartyCase) {
      if (String(booking.userId) !== complainantId) {
        throw ApiException.forbidden('You do not have access to this booking');
      }
      const providerUserId = await this.resolveProviderUserId(booking.providerId);
      if (input.respondentId && input.respondentId !== providerUserId) {
        throw ApiException.badRequest('Respondent does not match the selected booking');
      }
      return {
        respondentId: providerUserId,
        respondentRole: ComplaintPartyRole.PROVIDER,
        bookingId: String(booking._id),
      };
    }

    const provider = await this.providerModel
      .findOne({ userId: complainantId })
      .select('_id')
      .lean();
    if (!provider?._id || String(booking.providerId) !== String(provider._id)) {
      throw ApiException.forbidden('You do not have access to this booking');
    }
    if (!booking.userId) throw ApiException.badRequest('Booking does not have a valid user');
    await this.verifyUserAccount(String(booking.userId));
    if (input.respondentId && input.respondentId !== String(booking.userId)) {
      throw ApiException.badRequest('Respondent does not match the selected booking');
    }
    return {
      respondentId: String(booking.userId),
      respondentRole: ComplaintPartyRole.USER,
      bookingId: String(booking._id),
    };
  }

  // ── Open a case ──────────────────────────────────────────
  async openCase(
    complainantId: string,
    complainantRole: ComplaintPartyRole,
    input: OpenCaseInput,
  ) {
    const caseType = this.normalizeCaseType(complainantRole, input);
    if (!isCategoryAllowedForCase(complainantRole, caseType, input.category)) {
      throw ApiException.badRequest('Category is not valid for this support case');
    }
    const subject = cleanPlainText(input.subject, 200, 'Subject');
    const description = cleanPlainText(input.description, 2000, 'Description');
    const parties = await this.resolveCaseParties(
      complainantId,
      complainantRole,
      caseType,
      input,
    );

    if (parties.respondentId && parties.respondentId === complainantId) {
      throw ApiException.badRequest('You cannot open a case against yourself');
    }

    const c = await this.complaintModel.create({
      complainantId,
      complainantRole,
      respondentId: parties.respondentId,
      respondentRole: parties.respondentRole,
      bookingId: parties.bookingId,
      caseType,
      category: input.category,
      subject,
      description,
      status: ComplaintStatus.OPEN,
      lastMessageAt: new Date(),
      lastMessagePreview: truncatePreview(description),
    });

    // First thread message = the description.
    await this.caseMessageModel.create({
      caseId: c._id,
      authorId: complainantId,
      authorRole: complainantRole,
      body: description,
    });
    bumpUnread(c, ADMIN_BUCKET);
    await c.save();

    await this.writeAudit(
      c._id,
      complainantId,
      complainantRole,
      CaseAuditAction.CREATED,
      { toStatus: ComplaintStatus.OPEN },
    );

    void this.publisher.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.COMPLAINT_SUBMITTED,
      recipientId: adminId,
      data: {
        caseId: String(c._id),
        caseRef: c.caseRef,
        category: c.category,
        subject: c.subject,
        complainantRole: c.complainantRole,
      },
      idempotencyKey: `complaint-submitted:${c._id}:${adminId}`,
      groupKey: `complaint:${c._id}`,
    }));
    return c;
  }

  // ── Lists & reads ────────────────────────────────────────
  async listMyCases(
    userId: string,
    opts: {
      status?: ComplaintStatus;
      role?: 'filed' | 'received';
      page: number;
      limit: number;
    },
  ) {
    const filter: Record<string, unknown> = {};
    if (opts.role === 'filed') filter.complainantId = userId;
    else if (opts.role === 'received') {
      filter.respondentId = userId;
      filter.respondentInvited = true;
    } else {
      filter.$or = [
        { complainantId: userId },
        { respondentId: userId, respondentInvited: true },
      ];
    }
    if (opts.status) filter.status = opts.status;

    const skip = (opts.page - 1) * opts.limit;
    const [docs, total] = await Promise.all([
      this.complaintModel
        .find(filter)
        .sort({ lastMessageAt: -1 })
        .skip(skip)
        .limit(opts.limit)
        .lean(),
      this.complaintModel.countDocuments(filter),
    ]);
    return { docs, total, page: opts.page, limit: opts.limit };
  }

  async getCase(id: string, userId: string, isAdmin: boolean) {
    return this.loadAccessible(id, userId, isAdmin);
  }

  async getCaseMessages(
    id: string,
    userId: string,
    isAdmin: boolean,
    opts: { page: number; limit: number },
  ) {
    await this.loadAccessible(id, userId, isAdmin);
    const filter: Record<string, unknown> = { caseId: id };
    // Internal admin notes are never shown to the parties.
    if (!isAdmin) filter.isInternal = false;

    const skip = (opts.page - 1) * opts.limit;
    const [docs, total] = await Promise.all([
      this.caseMessageModel
        .find(filter)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(opts.limit)
        .lean(),
      this.caseMessageModel.countDocuments(filter),
    ]);
    return { docs, total, page: opts.page, limit: opts.limit };
  }

  async markCaseRead(id: string, userId: string, isAdmin: boolean) {
    const c = await this.loadAccessible(id, userId, isAdmin);
    c.unreadCount.set(isAdmin ? ADMIN_BUCKET : userId, 0);
    await c.save();
    return c;
  }

  // ── Post a message to the thread ─────────────────────────
  async postCaseMessage(
    id: string,
    authorId: string,
    authorRole: ComplaintPartyRole,
    body: string,
    opts: { isInternal?: boolean } = {},
  ) {
    const isAdmin = authorRole === ComplaintPartyRole.ADMIN;
    const c = await this.loadAccessible(id, authorId, isAdmin);
    const cleanBody = cleanPlainText(
      body,
      5000,
      opts.isInternal ? 'Internal note' : 'Message',
    );

    if (c.status === ComplaintStatus.CLOSED) {
      throw ApiException.badRequest(
        'This case is closed and can no longer receive messages',
      );
    }
    if (
      c.status === ComplaintStatus.DISMISSED ||
      c.status === ComplaintStatus.WITHDRAWN
    ) {
      throw ApiException.badRequest('This case is no longer active');
    }

    const isInternal = isAdmin && Boolean(opts.isInternal);

    await this.caseMessageModel.create({
      caseId: c._id,
      authorId,
      authorRole,
      body: cleanBody,
      isInternal,
    });

    if (!isInternal) {
      c.lastMessageAt = new Date();
      c.lastMessagePreview = truncatePreview(cleanBody);

      const fromStatus = c.status;
      if (isAdmin) {
        if (!TERMINAL_STATUSES.includes(c.status))
          c.status = awaitingStatusFor(c.complainantRole);
        bumpUnread(c, c.complainantId);
        if (c.respondentInvited && c.respondentId) bumpUnread(c, c.respondentId);
      } else {
        // A party replied → admin needs to act. Reopens a resolved case.
        if (c.status === ComplaintStatus.RESOLVED) {
          c.status = ComplaintStatus.IN_PROGRESS;
          await this.writeAudit(c._id, authorId, authorRole, CaseAuditAction.REOPENED, {
            fromStatus,
            toStatus: c.status,
          });
          void this.publisher.publishNotificationToAdmins((adminId) => ({
            type: NotificationEvent.COMPLAINT_REOPENED,
            recipientId: adminId,
            data: { caseId: String(c._id), caseRef: c.caseRef, subject: c.subject },
            idempotencyKey: `complaint-reopened:${c._id}:${adminId}`,
            groupKey: `complaint:${c._id}`,
          }));
        } else {
          c.status = ComplaintStatus.AWAITING_ADMIN;
        }
        bumpUnread(c, ADMIN_BUCKET);
      }
    }
    await c.save();

    await this.writeAudit(c._id, authorId, authorRole, CaseAuditAction.MESSAGE_ADDED, {
      note: isInternal ? 'internal note' : null,
    });

    // Notify the other side (internal notes never notify the parties).
    if (!isInternal) {
      if (isAdmin) {
        this.publisher.publishNotification({
          type: NotificationEvent.COMPLAINT_MESSAGE,
          recipientId: c.complainantId,
          data: { caseId: String(c._id), caseRef: c.caseRef, subject: c.subject },
          idempotencyKey: `complaint-message:${c._id}:${authorId}:${Date.now()}`,
          groupKey: `complaint:${c._id}`,
        });
        if (c.respondentInvited && c.respondentId) {
          this.publisher.publishNotification({
            type: NotificationEvent.COMPLAINT_MESSAGE,
            recipientId: c.respondentId,
            data: { caseId: String(c._id), caseRef: c.caseRef, subject: c.subject },
            idempotencyKey: `complaint-message:${c._id}:resp:${Date.now()}`,
            groupKey: `complaint:${c._id}`,
          });
        }
      } else {
        void this.publisher.publishNotificationToAdmins((adminId) => ({
          type: NotificationEvent.COMPLAINT_MESSAGE,
          recipientId: adminId,
          data: { caseId: String(c._id), caseRef: c.caseRef, subject: c.subject },
          idempotencyKey: `complaint-message:${c._id}:${authorId}:${adminId}:${Date.now()}`,
          groupKey: `complaint:${c._id}`,
        }));
      }
    }

    return c;
  }

  // ── Complainant withdraws ────────────────────────────────
  async withdrawCase(id: string, complainantId: string) {
    const c = await this.loadAccessible(id, complainantId, false);
    if (c.complainantId !== complainantId) {
      throw ApiException.forbidden(
        'Only the person who opened the case can withdraw it',
      );
    }
    if (!ACTIVE_STATUSES.includes(c.status)) {
      throw ApiException.badRequest('Only an active case can be withdrawn');
    }
    const fromStatus = c.status;
    c.status = ComplaintStatus.WITHDRAWN;
    await c.save();
    await this.writeAudit(c._id, complainantId, c.complainantRole, CaseAuditAction.WITHDRAWN, {
      fromStatus,
      toStatus: c.status,
    });
    this.notifyBothParties(c, NotificationEvent.COMPLAINT_DISMISSED, 'withdrawn');
    return c;
  }

  // ── Admin ────────────────────────────────────────────────
  private notifyBothParties(c: CaseDoc, type: NotificationEvent, tag: string) {
    const recipients = [c.complainantId, c.respondentId].filter(
      (id): id is string => Boolean(id),
    );
    for (const recipientId of recipients) {
      this.publisher.publishNotification({
        type,
        recipientId,
        data: {
          caseId: String(c._id),
          caseRef: c.caseRef,
          subject: c.subject,
          status: c.status,
          resolutionNote: c.resolutionNote ?? '',
        },
        idempotencyKey: `complaint-${tag}:${c._id}:${recipientId}`,
        groupKey: `complaint:${c._id}`,
      });
    }
  }

  async adminListCases(opts: {
    status?: ComplaintStatus;
    category?: ComplaintCategory;
    priority?: ComplaintPriority;
    assigned?: string;
    search?: string;
    callerAdminId: string;
    page: number;
    limit: number;
  }) {
    const filter: Record<string, unknown> = {};
    if (opts.status) filter.status = opts.status;
    if (opts.category) filter.category = opts.category;
    if (opts.priority) filter.priority = opts.priority;
    if (opts.assigned === 'me') filter.assignedAdminId = opts.callerAdminId;
    else if (opts.assigned === 'unassigned') filter.assignedAdminId = null;
    else if (opts.assigned) filter.assignedAdminId = opts.assigned;
    if (opts.search?.trim()) {
      const safe = opts.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: safe, $options: 'i' };
      filter.$or = [{ caseRef: regex }, { subject: regex }];
    }

    const skip = (opts.page - 1) * opts.limit;
    const [docs, total] = await Promise.all([
      this.complaintModel
        .find(filter)
        .sort({ lastMessageAt: -1 })
        .skip(skip)
        .limit(opts.limit)
        .lean(),
      this.complaintModel.countDocuments(filter),
    ]);
    return { docs, total, page: opts.page, limit: opts.limit };
  }

  async adminGetCaseStats() {
    const rows = await this.complaintModel.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const byStatus: Record<string, number> = {};
    let total = 0;
    for (const r of rows) {
      byStatus[r._id] = r.count;
      total += r.count;
    }
    const openLike =
      (byStatus[ComplaintStatus.OPEN] ?? 0) +
      (byStatus[ComplaintStatus.IN_PROGRESS] ?? 0) +
      (byStatus[ComplaintStatus.AWAITING_ADMIN] ?? 0) +
      (byStatus[ComplaintStatus.AWAITING_COMPLAINANT] ?? 0) +
      (byStatus[ComplaintStatus.AWAITING_USER] ?? 0) +
      (byStatus[ComplaintStatus.AWAITING_PROVIDER] ?? 0);
    return { total, open: openLike, byStatus };
  }

  async adminAssignCase(id: string, adminId: string, assigneeId?: string | null) {
    const c = await this.loadAccessible(id, adminId, true);
    const target = assigneeId === undefined ? adminId : assigneeId; // omit → claim it
    c.assignedAdminId = target;
    if (c.status === ComplaintStatus.OPEN) c.status = ComplaintStatus.IN_PROGRESS;
    await c.save();
    await this.writeAudit(c._id, adminId, ComplaintPartyRole.ADMIN, CaseAuditAction.ASSIGNED, {
      note: target ? `assigned to ${target}` : 'unassigned',
    });
    return c;
  }

  async adminSetPriority(id: string, adminId: string, priority: ComplaintPriority) {
    const c = await this.loadAccessible(id, adminId, true);
    const prev = c.priority;
    c.priority = priority;
    await c.save();
    await this.writeAudit(
      c._id,
      adminId,
      ComplaintPartyRole.ADMIN,
      CaseAuditAction.PRIORITY_CHANGED,
      { note: `${prev} → ${priority}` },
    );
    return c;
  }

  async adminInviteRespondent(id: string, adminId: string) {
    const c = await this.loadAccessible(id, adminId, true);
    if (!c.respondentId) {
      throw ApiException.badRequest('This case has no respondent to invite');
    }
    if (c.respondentInvited) return c;
    c.respondentInvited = true;
    if (c.status === ComplaintStatus.OPEN) c.status = ComplaintStatus.IN_PROGRESS;
    await c.save();
    await this.writeAudit(
      c._id,
      adminId,
      ComplaintPartyRole.ADMIN,
      CaseAuditAction.RESPONDENT_INVITED,
      { note: 'respondent invited to the discussion' },
    );
    this.publisher.publishNotification({
      type: NotificationEvent.COMPLAINT_RECEIVED,
      recipientId: c.respondentId,
      data: {
        caseId: String(c._id),
        caseRef: c.caseRef,
        subject: c.subject,
        invited: true,
      },
      idempotencyKey: `complaint-invited:${c._id}`,
      groupKey: `complaint:${c._id}`,
    });
    return c;
  }

  async adminResolveCase(
    id: string,
    adminId: string,
    resolutionNote?: string | null,
  ) {
    const c = await this.loadAccessible(id, adminId, true);
    if (TERMINAL_STATUSES.includes(c.status)) {
      throw ApiException.badRequest('This case is already closed');
    }
    const fromStatus = c.status;
    c.status = ComplaintStatus.RESOLVED;
    c.resolutionNote = resolutionNote
      ? cleanPlainText(resolutionNote, 2000, 'Resolution note')
      : null;
    c.resolvedBy = adminId;
    c.resolvedAt = new Date();
    await c.save();
    await this.writeAudit(c._id, adminId, ComplaintPartyRole.ADMIN, CaseAuditAction.RESOLVED, {
      fromStatus,
      toStatus: c.status,
      note: c.resolutionNote ?? null,
    });
    this.notifyBothParties(c, NotificationEvent.COMPLAINT_RESOLVED, 'resolved');
    return c;
  }

  async adminCloseCase(id: string, adminId: string, note?: string | null) {
    const c = await this.loadAccessible(id, adminId, true);
    if (c.status === ComplaintStatus.CLOSED) return c;
    const fromStatus = c.status;
    c.status = ComplaintStatus.CLOSED;
    c.closedBy = adminId;
    c.closedAt = new Date();
    await c.save();
    await this.writeAudit(c._id, adminId, ComplaintPartyRole.ADMIN, CaseAuditAction.CLOSED, {
      fromStatus,
      toStatus: c.status,
      note: note ? cleanPlainText(note, 2000, 'Closing note') : null,
    });
    this.notifyBothParties(c, NotificationEvent.COMPLAINT_CLOSED, 'closed');
    return c;
  }

  async adminDismissCase(id: string, adminId: string, reason: string) {
    const c = await this.loadAccessible(id, adminId, true);
    if (TERMINAL_STATUSES.includes(c.status)) {
      throw ApiException.badRequest('This case is already closed');
    }
    const fromStatus = c.status;
    const cleanReason = cleanPlainText(reason, 2000, 'Dismissal reason');
    c.status = ComplaintStatus.DISMISSED;
    c.resolutionNote = cleanReason;
    c.resolvedBy = adminId;
    c.resolvedAt = new Date();
    await c.save();
    await this.writeAudit(c._id, adminId, ComplaintPartyRole.ADMIN, CaseAuditAction.DISMISSED, {
      fromStatus,
      toStatus: c.status,
      note: cleanReason,
    });
    this.notifyBothParties(c, NotificationEvent.COMPLAINT_DISMISSED, 'dismissed');
    return c;
  }

  async reopenCase(
    id: string,
    actorId: string,
    actorRole: ComplaintPartyRole,
    note?: string | null,
  ) {
    const isAdmin = actorRole === ComplaintPartyRole.ADMIN;
    const c = await this.loadAccessible(id, actorId, isAdmin);
    if (c.status !== ComplaintStatus.RESOLVED) {
      throw ApiException.badRequest('Only a resolved case can be reopened');
    }
    const fromStatus = c.status;
    c.status = ComplaintStatus.IN_PROGRESS;
    await c.save();
    await this.writeAudit(c._id, actorId, actorRole, CaseAuditAction.REOPENED, {
      fromStatus,
      toStatus: c.status,
      note: note ? cleanPlainText(note, 2000, 'Reopen reason') : null,
    });
    void this.publisher.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.COMPLAINT_REOPENED,
      recipientId: adminId,
      data: { caseId: String(c._id), caseRef: c.caseRef, subject: c.subject },
      idempotencyKey: `complaint-reopened:${c._id}:${adminId}`,
      groupKey: `complaint:${c._id}`,
    }));
    return c;
  }

  async getCaseAuditLog(id: string, userId: string, isAdmin: boolean) {
    await this.loadAccessible(id, userId, isAdmin);
    return this.caseAuditLogModel.find({ caseId: id }).sort({ createdAt: 1 }).lean();
  }

  async listCaseBookingOptions(
    userId: string,
    role: ComplaintPartyRole,
    opts: {
      search?: string;
      page: number;
      limit: number;
      caseType?: ComplaintCaseType;
    },
  ) {
    if (role !== ComplaintPartyRole.USER && role !== ComplaintPartyRole.PROVIDER) {
      throw ApiException.forbidden('Only users and providers can select related bookings');
    }

    const search = opts.search?.trim();
    const query: Record<string, unknown> = {};
    if (role === ComplaintPartyRole.USER) {
      query.userId = userId;
    } else {
      const provider = await this.providerModel
        .findOne({ userId })
        .select('_id')
        .lean();
      if (!provider?._id)
        return { docs: [], total: 0, page: opts.page, limit: opts.limit };
      query.providerId = provider._id;
    }
    if (isPartyCaseType(opts.caseType)) {
      query.status = { $in: PARTY_BOOKING_STATUSES };
      query.paymentStatus = PaymentStatus.PAID;
    }
    if (search) {
      query.$or = [
        { bookingRef: { $regex: search, $options: 'i' } },
        { serviceType: { $regex: search, $options: 'i' } },
      ];
    }

    // BOOKING SEAM: `Booking.find(...).populate('serviceId').populate('providerId')`
    // is reproduced with raw `bookings` reads + explicit lookups. The native
    // driver applies `sort` before the projection, matching the mongoose chain.
    const skip = (opts.page - 1) * opts.limit;
    const bookings = this.connection.collection('bookings');
    const [rawDocs, total] = await Promise.all([
      bookings
        .find(query)
        .project({
          _id: 1,
          bookingRef: 1,
          userId: 1,
          providerId: 1,
          serviceId: 1,
          serviceType: 1,
          requestedDate: 1,
          confirmedDate: 1,
          timeSlotFrom: 1,
          status: 1,
          paymentStatus: 1,
        })
        .sort({ requestedDate: -1, createdAt: -1 })
        .skip(skip)
        .limit(opts.limit)
        .toArray(),
      bookings.countDocuments(query),
    ]);

    // populate('serviceId', 'title subject serviceType') → raw `servicelistings`.
    const serviceIds = [
      ...new Set(
        rawDocs
          .map((b) => (b.serviceId ? String(b.serviceId) : ''))
          .filter(Boolean),
      ),
    ].map((sid) => new Types.ObjectId(sid));
    const services = serviceIds.length
      ? await this.connection
          .collection('servicelistings')
          .find({ _id: { $in: serviceIds } })
          .project({ title: 1, subject: 1, serviceType: 1 })
          .toArray()
      : [];
    const serviceMap = new Map(services.map((s) => [String(s._id), s]));

    // populate('providerId', 'membershipNo') → injected Provider model (ported).
    const providerIds =
      role === ComplaintPartyRole.USER
        ? [
            ...new Set(
              rawDocs
                .map((b) => (b.providerId ? String(b.providerId) : ''))
                .filter(Boolean),
            ),
          ]
        : [];
    const providers = providerIds.length
      ? await this.providerModel
          .find({ _id: { $in: providerIds } })
          .select('membershipNo')
          .lean()
      : [];
    const providerMap = new Map(providers.map((p) => [String(p._id), p]));

    const userIds =
      role === ComplaintPartyRole.PROVIDER
        ? [...new Set(rawDocs.map((b) => String(b.userId)).filter(Boolean))]
        : [];
    const users = userIds.length
      ? await this.userModel
          .find({ userId: { $in: userIds } })
          .select('userId membershipNo')
          .lean()
      : [];
    const userMap = new Map(users.map((u) => [u.userId, u]));

    const docs = rawDocs.map((raw: Record<string, unknown>) => {
      const booking: Record<string, unknown> = {
        ...raw,
        serviceId: raw.serviceId ? serviceMap.get(String(raw.serviceId)) ?? null : null,
      };
      const provider =
        role === ComplaintPartyRole.USER
          ? (providerMap.get(String(raw.providerId)) as {
              membershipNo?: string | null;
            } | null) ?? null
          : null;
      const member =
        role === ComplaintPartyRole.USER
          ? provider?.membershipNo ?? null
          : userMap.get(String(raw.userId))?.membershipNo ?? null;
      return {
        bookingId: String(booking._id),
        bookingReference: booking.bookingRef,
        serviceName: serviceName(
          booking as { serviceId?: unknown; serviceType?: string | null },
        ),
        otherPartyMembershipNumber: member,
        scheduledDateTime: bookingDate(
          booking as {
            confirmedDate?: Date | string | null;
            requestedDate?: Date | string | null;
          },
        ),
        scheduledTime: booking.timeSlotFrom ?? null,
        bookingStatus: booking.status,
      };
    });

    return { docs, total, page: opts.page, limit: opts.limit };
  }
}
