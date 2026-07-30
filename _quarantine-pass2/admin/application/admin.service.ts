/**
 * Ported from `sago-mente-backend/src/modules/admin/admin.service.ts`.
 * Logic copied VERBATIM (aggregation expressions, search mapping, CSV export).
 *
 * Seams:
 *   - `ApiError` → `ApiException`.
 *   - `UserProfile` / `Provider` (ported models) → injected (@InjectModel).
 *   - `AuditLog` (admin-local model) → injected.
 *   - UNPORTED models — `ServiceListing`, `Booking`, `Payment`, `CustomRequest`,
 *     `Proposal`, `Message`, `Enrollment`, `Rating`, `Invoice`, `Complaint` — are
 *     read through the injected mongoose `Connection` (raw collections:
 *     `servicelistings`, `bookings`, `payments`, `customrequests`, `proposals`,
 *     `messages`, `enrollments`, `ratings`, `invoices`, `complaints`). Native-driver
 *     `.find().project().sort().limit().toArray()` reproduces the mongoose
 *     `.find().select().sort().limit().lean()` chains byte-for-byte. See blockers.
 *   - `countPendingProviderRegistrations()` (provider.service, unported) is
 *     inlined against the raw better-auth `user` collection (same aggregate).
 *   - Status enums for ported modules are imported (AccountStatus, ComplaintStatus);
 *     ServiceStatus / MessageStatus / EnrollmentStatus are inline seam enums
 *     mirroring the unported models' string values.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  AccountStatus,
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import { ComplaintStatus } from '../../complaint/domain/complaint.schema';
import {
  AUDIT_LOG_MODEL,
  type IAuditLog,
} from '../domain/audit-log.schema';

// ── Seam enums (mirror the unported models' string values) ──
enum ServiceStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  ARCHIVED = 'archived',
}
enum MessageStatus {
  PENDING_REVIEW = 'pending_review',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  DELIVERED = 'delivered',
  READ = 'read',
}
enum EnrollmentStatus {
  ACTIVE = 'active',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
}

type AdminSearchEntityType =
  | 'user'
  | 'provider'
  | 'booking'
  | 'service'
  | 'custom_request'
  | 'proposal'
  | 'complaint';

export interface AdminSearchResult {
  id: string;
  type: AdminSearchEntityType;
  title: string;
  typeLabel: string;
  detail: string;
  href: string;
  createdAt: Date | null;
}

function lkrAmountExpr(lkrField: string, fallbackField: string): Record<string, unknown> {
  return { $ifNull: [`$${lkrField}`, `$${fallbackField}`] };
}

function platformFeeAmountLkrExpr(): Record<string, unknown> {
  return lkrAmountExpr('platformFeeAmountLkr', 'platformFeeAmount');
}

function providerPayoutAmountLkrExpr(): Record<string, unknown> {
  return lkrAmountExpr('providerPayoutAmountLkr', 'providerPayoutAmount');
}

function legacyNormalizedPlatformFeeExpr(): Record<string, unknown> {
  const totalAmount = lkrAmountExpr('totalAmountLkr', 'totalAmount');
  const storedPlatformFee = platformFeeAmountLkrExpr();

  return {
    $cond: [
      { $and: [{ $eq: ['$platformFeePercent', 3] }, { $gt: [totalAmount, 0] }] },
      { $round: [{ $multiply: [totalAmount, 0.3] }, 2] },
      storedPlatformFee,
    ],
  };
}

function legacyNormalizedProviderPayoutExpr(): Record<string, unknown> {
  const totalAmount = lkrAmountExpr('totalAmountLkr', 'totalAmount');
  const storedProviderPayout = providerPayoutAmountLkrExpr();

  return {
    $cond: [
      { $and: [{ $eq: ['$platformFeePercent', 3] }, { $gt: [totalAmount, 0] }] },
      { $round: [{ $multiply: [totalAmount, 0.7] }, 2] },
      storedProviderPayout,
    ],
  };
}

const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const MODULE_NAMES = [
  'users',
  'providers',
  'bookings',
  'payments',
  'services',
  'enrollments',
  'ratings',
  'invoices',
  'complaints',
] as const;

function toCsv(data: Record<string, unknown>[]): string {
  if (data.length === 0) return '';
  const headers = Object.keys(data[0]);
  const rows = data.map((row) =>
    headers
      .map((h) => {
        const val = row[h];
        const str = val === null || val === undefined ? '' : String(val);
        return `"${str.replace(/"/g, '""')}"`;
      })
      .join(','),
  );
  return [headers.join(','), ...rows].join('\n');
}

@Injectable()
export class AdminService {
  constructor(
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(AUDIT_LOG_MODEL)
    private readonly auditLogModel: Model<IAuditLog>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  // Raw-collection seam accessors for the unported models.
  private col(name: string) {
    return this.connection.collection(name);
  }

  // ── countPendingProviderRegistrations (provider.service seam) ──
  private async countPendingProviderRegistrations(): Promise<number> {
    const rows = await this.col('user')
      .aggregate<{ total?: Array<{ count?: number }> }>([
        {
          $match: {
            accountType: 'provider',
            emailVerified: { $ne: true },
            role: { $ne: 'admin' },
          },
        },
        { $addFields: { authUserId: { $toString: '$_id' } } },
        {
          $lookup: {
            from: 'providers',
            localField: 'authUserId',
            foreignField: 'userId',
            as: 'providerApplications',
          },
        },
        { $match: { 'providerApplications.0': { $exists: false } } },
        {
          $facet: {
            total: [{ $count: 'count' }],
          },
        },
      ])
      .next();

    return Number(rows?.total?.[0]?.count ?? 0);
  }

  // ── Unified dashboard stats ─────────────────────────────────
  // Returns flat camelCase fields so the frontend normalizer can map them
  // directly to AdminDashboardStats without deep-flattening nested objects.
  async getDashboardStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const totalAmountLkrExpr = lkrAmountExpr('totalAmountLkr', 'totalAmount');
    const platformFeeAmountLkr = legacyNormalizedPlatformFeeExpr();
    const providerPayoutAmountLkr = legacyNormalizedProviderPayoutExpr();

    const [
      // Users
      totalUsers,
      activeUsers,
      disabledUsers,
      pendingDeletionUsers,
      newUsersThisMonth,

      // Providers
      totalProviders,
      approvedProviders,
      pendingProviders,
      rejectedProviders,
      revisionRequestedProviders,
      pendingProviderRegistrations,

      // Services
      totalServices,
      activeServices,
      draftServices,
      archivedServices,

      // Bookings
      totalBookings,
      pendingBookings,
      confirmedBookings,
      completedBookings,
      cancelledBookings,

      // Payments
      paymentAgg,

      // Messages
      pendingModeration,
      approvedToday,
      rejectedToday,

      // Enrollments
      activeEnrollments,
      completedEnrollmentsThisMonth,

      // Complaints / support cases
      openComplaints,
      totalComplaints,

      // Recent bookings for the dashboard list
      recentBookings,
    ] = await Promise.all([
      // Users
      this.userModel.countDocuments(),
      this.userModel.countDocuments({ accountStatus: AccountStatus.ACTIVE }),
      this.userModel.countDocuments({ accountStatus: AccountStatus.DISABLED }),
      this.userModel.countDocuments({ accountStatus: AccountStatus.PENDING_DELETION }),
      this.userModel.countDocuments({ createdAt: { $gte: startOfMonth } }),

      // Providers
      this.providerModel.countDocuments(),
      this.providerModel.countDocuments({ providerStatus: 'approved' }),
      this.providerModel.countDocuments({ providerStatus: 'pending' }),
      this.providerModel.countDocuments({ providerStatus: 'rejected' }),
      this.providerModel.countDocuments({ providerStatus: 'revision_requested' }),
      this.countPendingProviderRegistrations(),

      // Services
      this.col('servicelistings').countDocuments(),
      this.col('servicelistings').countDocuments({ status: ServiceStatus.ACTIVE }),
      this.col('servicelistings').countDocuments({ status: ServiceStatus.DRAFT }),
      this.col('servicelistings').countDocuments({ status: ServiceStatus.ARCHIVED }),

      // Bookings
      this.col('bookings').countDocuments(),
      this.col('bookings').countDocuments({ status: 'pending' }),
      this.col('bookings').countDocuments({ status: 'confirmed' }),
      this.col('bookings').countDocuments({ status: 'completed' }),
      this.col('bookings').countDocuments({ status: 'cancelled' }),

      // Payments aggregate
      this.col('payments')
        .aggregate([
          { $match: { status: 'paid' } },
          {
            $group: {
              _id: null,
              platformRevenue: { $sum: platformFeeAmountLkr },
              totalTransactions: { $sum: 1 },
              pendingPayouts: {
                $sum: {
                  $cond: [
                    { $eq: ['$providerPayoutStatus', 'pending'] },
                    providerPayoutAmountLkr,
                    0,
                  ],
                },
              },
              refunded: {
                $sum: { $cond: [{ $eq: ['$status', 'refunded'] }, totalAmountLkrExpr, 0] },
              },
            },
          },
        ])
        .toArray(),

      // Messages
      this.col('messages').countDocuments({ status: MessageStatus.PENDING_REVIEW }),
      this.col('messages').countDocuments({
        status: { $in: [MessageStatus.DELIVERED, MessageStatus.APPROVED] },
        moderatedAt: { $gte: startOfDay },
      }),
      this.col('messages').countDocuments({
        status: MessageStatus.REJECTED,
        moderatedAt: { $gte: startOfDay },
      }),

      // Enrollments
      this.col('enrollments').countDocuments({ status: EnrollmentStatus.ACTIVE }),
      this.col('enrollments').countDocuments({
        status: EnrollmentStatus.COMPLETED,
        completedAt: { $gte: startOfMonth },
      }),

      // Complaints / support cases
      this.col('complaints').countDocuments({
        status: {
          $in: [
            ComplaintStatus.OPEN,
            ComplaintStatus.IN_PROGRESS,
            ComplaintStatus.AWAITING_ADMIN,
            ComplaintStatus.AWAITING_COMPLAINANT,
            ComplaintStatus.AWAITING_USER,
            ComplaintStatus.AWAITING_PROVIDER,
          ],
        },
      }),
      this.col('complaints').countDocuments(),

      // Recent bookings (up to 8, newest first)
      this.col('bookings').find().sort({ createdAt: -1 }).limit(8).toArray(),
    ]);

    const pay = paymentAgg[0] || {
      platformRevenue: 0,
      totalTransactions: 0,
      pendingPayouts: 0,
      refunded: 0,
    };

    return {
      // ── Users ──────────────────────────────────
      totalUsers,
      activeUsers,
      disabledUsers,
      pendingDeletionUsers,
      newUsersThisMonth,

      // ── Providers ──────────────────────────────
      totalProviders,
      approvedProviders,
      pendingProviders: pendingProviders + pendingProviderRegistrations,
      rejectedProviders,
      revisionRequestedProviders,

      // ── Services ───────────────────────────────
      totalServices,
      activeServices,
      draftServices,
      archivedServices,

      // ── Bookings ───────────────────────────────
      totalBookings,
      pendingBookings,
      confirmedBookings,
      completedBookings,
      cancelledBookings,

      // ── Payments / Revenue ─────────────────────
      totalRevenue: pay.platformRevenue,
      totalTransactions: pay.totalTransactions,
      pendingPayouts: pay.pendingPayouts,
      refundedAmount: pay.refunded,

      // ── Messages ───────────────────────────────
      pendingModeration,
      approvedToday,
      rejectedToday,

      // ── Enrollments ────────────────────────────
      activeEnrollments,
      completedEnrollmentsThisMonth,

      // ── Complaints / support cases ─────────────
      openComplaints,
      totalComplaints,

      // ── Recent bookings list ───────────────────
      recentBookings,
    };
  }

  async globalSearch(query: string, limit = 10): Promise<AdminSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const regex = new RegExp(escapeRegex(trimmed), 'i');
    const safeLimit = Math.max(1, Math.min(limit, 10));
    const perTypeLimit = Math.max(2, Math.min(4, safeLimit));

    const [users, providers, bookings, services, customRequests, proposals, complaints] =
      await Promise.all([
        this.userModel
          .find({
            $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { membershipNo: regex }],
          })
          .select('_id firstName lastName email membershipNo createdAt')
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .lean(),
        this.providerModel
          .find({
            $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { membershipNo: regex }],
          })
          .select('_id firstName lastName email membershipNo providerStatus createdAt')
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .lean(),
        this.col('bookings')
          .find({
            $or: [
              { bookingRef: regex },
              { serviceType: regex },
              { userMessage: regex },
              { providerNotes: regex },
            ],
          })
          .project({ bookingRef: 1, serviceType: 1, status: 1, requestedDate: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .toArray(),
        this.col('servicelistings')
          .find({
            $or: [{ subject: regex }, { description: regex }, { targetGroup: regex }],
          })
          .project({ subject: 1, status: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .toArray(),
        this.col('customrequests')
          .find({
            $or: [{ requestRef: regex }, { title: regex }, { description: regex }],
          })
          .project({ requestRef: 1, title: 1, status: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .toArray(),
        this.col('proposals')
          .find({
            $or: [{ proposalRef: regex }, { coverLetter: regex }],
          })
          .project({ proposalRef: 1, status: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .toArray(),
        this.col('complaints')
          .find({
            $or: [{ caseRef: regex }, { subject: regex }, { description: regex }],
          })
          .project({ caseRef: 1, subject: 1, status: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(perTypeLimit)
          .toArray(),
      ]);

    const results: AdminSearchResult[] = [
      ...users.map((user) => ({
        id: String(user._id),
        type: 'user' as const,
        title:
          [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
          String(user.email ?? 'User'),
        typeLabel: 'User',
        detail: String(user.email ?? 'No email'),
        href: `/admin/users?user=${encodeURIComponent(String(user._id))}`,
        createdAt: user.createdAt ?? null,
      })),
      ...providers.map((provider) => ({
        id: String(provider._id),
        type: 'provider' as const,
        title:
          [provider.firstName, provider.lastName].filter(Boolean).join(' ').trim() ||
          String(provider.email ?? 'Provider'),
        typeLabel: 'Provider',
        detail: `${String(provider.email ?? 'No email')} • ${String(provider.providerStatus ?? 'unknown')}`,
        href: `/admin/providers?provider=${encodeURIComponent(String(provider._id))}`,
        createdAt: provider.createdAt ?? null,
      })),
      ...bookings.map((booking) => ({
        id: String(booking._id),
        type: 'booking' as const,
        title: String(booking.bookingRef ?? 'Booking'),
        typeLabel: 'Booking',
        detail: `${String(booking.status ?? 'unknown')} • ${String(booking.serviceType ?? 'Service booking')}`,
        href: `/admin/bookings?focus=${encodeURIComponent(String(booking._id))}`,
        createdAt: booking.createdAt ?? null,
      })),
      ...services.map((service) => ({
        id: String(service._id),
        type: 'service' as const,
        title: String(service.subject ?? 'Service'),
        typeLabel: 'Service',
        detail: String(service.status ?? 'unknown'),
        href: '/admin/services',
        createdAt: service.createdAt ?? null,
      })),
      ...customRequests.map((request) => ({
        id: String(request._id),
        type: 'custom_request' as const,
        title: String(request.title ?? request.requestRef ?? 'Custom Request'),
        typeLabel: 'Custom Request',
        detail: `${String(request.requestRef ?? '')}${request.status ? ` • ${String(request.status)}` : ''}`.trim(),
        href: '/admin/custom-requests',
        createdAt: request.createdAt ?? null,
      })),
      ...proposals.map((proposal) => ({
        id: String(proposal._id),
        type: 'proposal' as const,
        title: String(proposal.proposalRef ?? 'Proposal'),
        typeLabel: 'Proposal',
        detail: String(proposal.status ?? 'unknown'),
        href: '/admin/proposals',
        createdAt: proposal.createdAt ?? null,
      })),
      ...complaints.map((complaint) => ({
        id: String(complaint._id),
        type: 'complaint' as const,
        title: String(complaint.subject ?? complaint.caseRef ?? 'Case'),
        typeLabel: 'Case',
        detail: `${String(complaint.caseRef ?? '')} • ${String(complaint.status ?? 'open')}`.trim(),
        href: `/admin/complaints?case=${encodeURIComponent(String(complaint._id))}`,
        createdAt: complaint.createdAt ?? null,
      })),
    ];

    return results
      .sort((a, b) => {
        const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bTime - aTime;
      })
      .slice(0, safeLimit);
  }

  // ═══════════════════════════════════════════════════════════
  // AUDIT LOG
  // ═══════════════════════════════════════════════════════════

  async logAdminAction(data: {
    adminId: string;
    adminEmail: string;
    action: string;
    module: string;
    targetId?: string;
    targetType?: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }) {
    return this.auditLogModel.create(data);
  }

  async getAuditLogs(filters: {
    module?: string;
    action?: string;
    adminId?: string;
    fromDate?: string;
    toDate?: string;
    page?: number;
    limit?: number;
  }) {
    const { module, action, adminId, fromDate, toDate, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};
    if (module) query.module = module;
    if (action) {
      const safeAction = escapeRegex(action.trim().slice(0, 100));
      query.action = new RegExp(safeAction, 'i');
    }
    if (adminId) query.adminId = adminId;
    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) (query.createdAt as any).$gte = new Date(fromDate);
      if (toDate) (query.createdAt as any).$lte = new Date(toDate);
    }

    const [docs, total] = await Promise.all([
      this.auditLogModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      this.auditLogModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ═══════════════════════════════════════════════════════════
  // DATA EXPORT
  // ═══════════════════════════════════════════════════════════

  private moduleFetcher(moduleName: string): (() => Promise<any[]>) | undefined {
    const map: Record<string, () => Promise<any[]>> = {
      users: () => this.userModel.find().lean(),
      providers: () => this.providerModel.find().lean(),
      bookings: () => this.col('bookings').find().toArray(),
      payments: () => this.col('payments').find().toArray(),
      services: () => this.col('servicelistings').find().toArray(),
      enrollments: () => this.col('enrollments').find().toArray(),
      ratings: () => this.col('ratings').find().toArray(),
      invoices: () => this.col('invoices').find().toArray(),
      complaints: () => this.col('complaints').find().toArray(),
    };
    return map[moduleName];
  }

  async exportModule(moduleName: string, format = 'csv') {
    const fetcher = this.moduleFetcher(moduleName);
    if (!fetcher) {
      throw ApiException.badRequest(
        `Unknown module: ${moduleName}. Available: ${MODULE_NAMES.join(', ')}`,
      );
    }

    const data = await fetcher();

    if (format === 'json') {
      return { data, contentType: 'application/json', filename: `${moduleName}.json` };
    }

    // Flatten nested objects for CSV
    const flat = data.map((doc: any) => {
      const obj: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(doc)) {
        if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
          obj[key] = JSON.stringify(value);
        } else {
          obj[key] = value;
        }
      }
      return obj;
    });

    return {
      data: toCsv(flat),
      contentType: 'text/csv',
      filename: `${moduleName}.csv`,
    };
  }
}
