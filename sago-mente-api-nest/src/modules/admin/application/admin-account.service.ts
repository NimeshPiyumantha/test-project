/**
 * Ported from `sago-mente-backend/src/modules/admin/admin-account.service.ts`.
 * Cascade-delete of a user / provider account. Logic copied VERBATIM (delete
 * order, retained vs deleted counts, better-auth cleanup, audit log, notification).
 *
 * Seams:
 *   - `ApiError` → `ApiException` (messages verbatim).
 *   - `UserProfile` / `Provider` (ported models) → injected (@InjectModel).
 *   - UNPORTED models — Subscription, BillingHistory, SubscriptionCheckoutIntent,
 *     Booking, Payment, Invoice, ServiceListing, Message, Conversation,
 *     ModerationLog, Rating, Enrollment, IncentivePoint, Redemption, BlockedDate,
 *     CustomRequest, Proposal — are reached through the injected mongoose
 *     `Connection` as raw collections (`subscriptions`, `billinghistories`,
 *     `subscriptioncheckoutintents`, `bookings`, `payments`, `invoices`,
 *     `servicelistings`, `messages`, `conversations`, `moderationlogs`, `ratings`,
 *     `enrollments`, `incentivepoints`, `redemptions`, `blockeddates`,
 *     `customrequests`, `proposals`). Native `deleteMany`/`countDocuments`/`find`
 *     reproduce the Mongoose ops. The only ObjectId-typed field queried with a
 *     string is `Rating.user`; Mongoose casts it, so we cast the same way
 *     (`ratingUserRef`). `Rating.provider` / `*.providerId` receive the already-
 *     ObjectId `provider._id`, and every `userId`/`participants`/`BlockedDate.providerId`
 *     field is a String, so those pass through untouched. See blockers.
 *   - `cancelStripeSubscription` (lib/payment-gateway) → `PaymentGatewaySeamService`.
 *   - `deleteStoredFile` (lib/file-storage) → `FileStorageService.deleteStoredFile`.
 *   - `publishNotification` / `NotificationEvent` → `NotificationPublisherService`.
 *   - `logAdminAction` → `AdminService.logAdminAction`.
 *   - `logger` → Nest `Logger`.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import { FileStorageService } from '../../files/file-storage.service';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import { AdminService } from './admin.service';
import { PaymentGatewaySeamService } from './payment-gateway.seam';

// ── Types ──────────────────────────────────────────────────

export interface CascadeDeleteResult {
  userId: string;
  accountType: 'user' | 'provider';
  email: string;
  deletedCounts: Record<string, number>;
  /** Records intentionally retained for legal/financial compliance (audit trail). */
  retainedCounts: Record<string, number>;
  stripeSubscriptionsCancelled: string[];
  filesDeleted: number;
  betterAuthUserDeleted: boolean;
}

interface AdminContext {
  adminId: string;
  adminEmail: string;
  ipAddress?: string;
}

@Injectable()
export class AdminAccountService {
  private readonly logger = new Logger(AdminAccountService.name);

  constructor(
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminService: AdminService,
    private readonly storage: FileStorageService,
    private readonly gateway: PaymentGatewaySeamService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  // Raw-collection seam accessors for the unported models.
  private col(name: string) {
    return this.connection.collection(name);
  }

  /** Mongoose casts a string given for the ObjectId `Rating.user` field. */
  private ratingUserRef(userId: string): unknown {
    return Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
  }

  // ── Helpers ────────────────────────────────────────────────

  /** Safely cancel a Stripe subscription — logs and continues on failure. */
  private async safeCancelStripeSubscription(stripeSubId: string): Promise<boolean> {
    try {
      await this.gateway.cancelStripeSubscription(stripeSubId, { immediate: true });
      this.logger.log(
        `Stripe subscription cancelled (admin cascade delete): ${stripeSubId}`,
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Failed to cancel Stripe subscription ${stripeSubId} — may already be cancelled: ${String(err)}`,
      );
      return false;
    }
  }

  /** Safely delete a file from S3 — never throws. */
  private async safeDeleteFile(storedName: string | null | undefined): Promise<boolean> {
    if (!storedName) return false;
    try {
      await this.storage.deleteStoredFile(storedName);
      return true;
    } catch {
      return false;
    }
  }

  /** Delete all files from a provider's uploads (profile photo, cv, video, documents). */
  private async deleteProviderFiles(provider: any): Promise<number> {
    let count = 0;
    if (await this.safeDeleteFile(provider.profilePhoto?.storedName)) count++;
    if (await this.safeDeleteFile(provider.cv?.storedName)) count++;
    if (await this.safeDeleteFile(provider.video?.storedName)) count++;
    for (const doc of provider.documents ?? []) {
      if (await this.safeDeleteFile(doc.storedName)) count++;
    }
    return count;
  }

  /** Delete all files from service listings (cover images, brochures). */
  private async deleteServiceFiles(services: any[]): Promise<number> {
    let count = 0;
    for (const svc of services) {
      if (await this.safeDeleteFile(svc.coverImage?.storedName)) count++;
      if (await this.safeDeleteFile(svc.brochure?.storedName)) count++;
    }
    return count;
  }

  private authUserIdCandidates(userId: string): Record<string, unknown>[] {
    const betterAuthObjId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : null;

    return betterAuthObjId ? [{ userId }, { userId: betterAuthObjId }] : [{ userId }];
  }

  private async findBetterAuthUserById(userId: string): Promise<Record<string, any> | null> {
    const db = this.connection.db;
    if (!db) return null;

    const betterAuthId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : userId;

    return db.collection('user').findOne({ _id: betterAuthId } as Record<string, unknown>, {
      projection: {
        _id: 1,
        email: 1,
        name: 1,
        role: 1,
        accountType: 1,
        emailVerified: 1,
      },
    });
  }

  private async deletePendingRegistration(
    targetUserId: string,
    admin: AdminContext,
    expectedAccountType: 'user' | 'provider',
  ): Promise<CascadeDeleteResult> {
    const [authUser, userProfile, provider] = await Promise.all([
      this.findBetterAuthUserById(targetUserId),
      this.userModel.findOne({ userId: targetUserId }).select('_id').lean(),
      this.providerModel.findOne({ userId: targetUserId }).select('_id').lean(),
    ]);

    if (!authUser) {
      throw ApiException.notFound(
        expectedAccountType === 'provider' ? 'Provider not found' : 'User not found',
      );
    }

    const accountType = authUser.accountType === 'provider' ? 'provider' : 'user';
    if (accountType !== expectedAccountType) {
      throw ApiException.notFound(
        expectedAccountType === 'provider' ? 'Provider not found' : 'User not found',
      );
    }

    if (authUser.role === 'admin') {
      throw ApiException.conflict('Admin accounts cannot be deleted as pending registrations');
    }

    if (authUser.emailVerified === true || userProfile || provider) {
      throw ApiException.conflict(
        'Only unverified registrations without profile data can use this delete path',
      );
    }

    const email = String(authUser.email ?? '')
      .trim()
      .toLowerCase();
    if (!email) {
      throw ApiException.conflict('Pending registration is missing its email address');
    }

    const db = this.connection.db!;
    const userIdOr = this.authUserIdCandidates(targetUserId);

    this.logger.log(
      `Starting admin delete for pending registration (targetUserId=${targetUserId}, email=${email}, accountType=${accountType}, adminId=${admin.adminId})`,
    );

    const [
      subscriptionsResult,
      checkoutIntentsResult,
      sessionsResult,
      accountsResult,
      verificationsResult,
      authUserResult,
    ] = await Promise.all([
      this.col('subscriptions').deleteMany({ userId: targetUserId }),
      this.col('subscriptioncheckoutintents').deleteMany({ userId: targetUserId }),
      db.collection('session').deleteMany({ $or: userIdOr } as Record<string, unknown>),
      db.collection('account').deleteMany({ $or: userIdOr } as Record<string, unknown>),
      db.collection('verification').deleteMany({ identifier: email } as Record<string, unknown>),
      db.collection('user').deleteOne({ _id: authUser._id } as Record<string, unknown>),
    ]);

    const deletedCounts = {
      subscriptions: subscriptionsResult.deletedCount,
      checkoutIntents: checkoutIntentsResult.deletedCount,
      sessions: sessionsResult.deletedCount,
      accounts: accountsResult.deletedCount,
      verifications: verificationsResult.deletedCount,
      authUsers: authUserResult.deletedCount,
    };
    const betterAuthUserDeleted = authUserResult.deletedCount > 0;

    await this.adminService.logAdminAction({
      adminId: admin.adminId,
      adminEmail: admin.adminEmail,
      action: 'DELETE_PENDING_REGISTRATION',
      module: 'admin',
      targetId: targetUserId,
      targetType: accountType,
      details: {
        email,
        accountType,
        deletedCounts,
        betterAuthUserDeleted,
      },
      ipAddress: admin.ipAddress,
    });

    this.logger.log(
      `Admin delete for pending registration completed (targetUserId=${targetUserId}, email=${email}, accountType=${accountType})`,
    );

    return {
      userId: targetUserId,
      accountType,
      email,
      deletedCounts,
      retainedCounts: {},
      stripeSubscriptionsCancelled: [],
      filesDeleted: 0,
      betterAuthUserDeleted,
    };
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN: DELETE USER ACCOUNT (CASCADE)
  // ═══════════════════════════════════════════════════════════

  async deleteUserAccount(
    targetUserId: string,
    admin: AdminContext,
  ): Promise<CascadeDeleteResult> {
    // 1. Verify user exists
    const userProfile = await this.userModel.findOne({ userId: targetUserId });
    if (!userProfile) {
      return this.deletePendingRegistration(targetUserId, admin, 'user');
    }

    const email = userProfile.email;
    const deletedCounts: Record<string, number> = {};
    const retainedCounts: Record<string, number> = {};
    const cancelledSubs: string[] = [];
    let filesDeleted = 0;

    this.logger.log(
      `Starting admin cascade delete for USER (targetUserId=${targetUserId}, email=${email}, adminId=${admin.adminId})`,
    );

    // 2. Cancel all Stripe subscriptions (DB rows are deleted below — Stripe-side
    //    must be cancelled first or we'd lose the stripeSubscriptionId).
    const subscriptions = await this.col('subscriptions').find({ userId: targetUserId }).toArray();
    for (const sub of subscriptions) {
      if (sub.stripeSubscriptionId) {
        const cancelled = await this.safeCancelStripeSubscription(sub.stripeSubscriptionId);
        if (cancelled) cancelledSubs.push(sub.stripeSubscriptionId);
      }
    }

    // 3. Delete uploaded files (user profile photo) — PII
    if (await this.safeDeleteFile(userProfile.profilePhoto?.storedName)) filesDeleted++;

    // 4. Count records we are intentionally RETAINING for legal/financial audit.
    //    These remain in the DB referencing the old userId. When the user
    //    re-registers with the same email, Better Auth issues a new userId so
    //    these orphaned records don't surface in their fresh account.
    const [
      bookingsRetained,
      paymentsRetained,
      invoicesRetained,
      ratingsRetained,
      billingHistoryRetained,
    ] = await Promise.all([
      this.col('bookings').countDocuments({ userId: targetUserId }),
      this.col('payments').countDocuments({ userId: targetUserId }),
      this.col('invoices').countDocuments({ userId: targetUserId }),
      this.col('ratings').countDocuments({ user: this.ratingUserRef(targetUserId) }),
      this.col('billinghistories').countDocuments({ userId: targetUserId }),
    ]);

    // 5. Delete pure-user / non-financial data only.
    const [
      enrollmentsDeleted,
      incentiveDeleted,
      redemptionsDeleted,
      customRequestsDeleted,
      subscriptionsDeleted,
      checkoutIntentsDeleted,
    ] = await Promise.all([
      this.col('enrollments').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('incentivepoints').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('redemptions').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('customrequests').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('subscriptions').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('subscriptioncheckoutintents').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
    ]);

    // 5. Delete messages & conversations where user is a participant
    const conversations = await this.col('conversations').find({ participants: targetUserId }).project({ _id: 1 }).toArray();
    const conversationIds = conversations.map((c) => c._id);
    const [messagesDeleted, moderationLogsDeleted, conversationsDeleted] = await Promise.all([
      conversationIds.length
        ? this.col('messages').deleteMany({ conversationId: { $in: conversationIds } }).then((r) => r.deletedCount)
        : 0,
      conversationIds.length
        ? this.col('moderationlogs').deleteMany({ conversationId: { $in: conversationIds } }).then((r) => r.deletedCount)
        : 0,
      this.col('conversations').deleteMany({ participants: targetUserId }).then((r) => r.deletedCount),
    ]);

    // 6. Delete the UserProfile document
    await this.userModel.deleteOne({ userId: targetUserId });

    // 7. Delete Better Auth user record
    let betterAuthDeleted = false;
    try {
      const db = this.connection.db;
      if (db) {
        // Better Auth's mongodbAdapter stores user._id as a BSON ObjectId.
        // Querying by string _id won't match — use email (string field) to reliably
        // find and delete the auth user. For session/account, userId may be stored
        // as either a string or ObjectId depending on the adapter version, so try both.
        const betterAuthObjId = Types.ObjectId.isValid(targetUserId)
          ? new Types.ObjectId(targetUserId)
          : null;
        const userIdOr = betterAuthObjId
          ? ([{ userId: targetUserId }, { userId: betterAuthObjId }] as Record<string, unknown>[])
          : ([{ userId: targetUserId }] as Record<string, unknown>[]);

        const [userResult] = await Promise.all([
          db.collection('user').deleteOne({ email } as Record<string, unknown>),
          db.collection('session').deleteMany({ $or: userIdOr } as Record<string, unknown>),
          db.collection('account').deleteMany({ $or: userIdOr } as Record<string, unknown>),
          db.collection('verification').deleteMany({ identifier: email } as Record<string, unknown>),
        ]);
        betterAuthDeleted = userResult.deletedCount > 0;
      }
    } catch (err) {
      this.logger.warn(
        `Failed to delete Better Auth user record (targetUserId=${targetUserId}): ${String(err)}`,
      );
    }

    // 8. Record audit log
    deletedCounts.enrollments = enrollmentsDeleted;
    deletedCounts.incentivePoints = incentiveDeleted;
    deletedCounts.redemptions = redemptionsDeleted;
    deletedCounts.customRequests = customRequestsDeleted;
    deletedCounts.subscriptions = subscriptionsDeleted;
    deletedCounts.checkoutIntents = checkoutIntentsDeleted;
    deletedCounts.messages = messagesDeleted;
    deletedCounts.moderationLogs = moderationLogsDeleted;
    deletedCounts.conversations = conversationsDeleted;
    deletedCounts.userProfile = 1;

    retainedCounts.bookings = bookingsRetained;
    retainedCounts.payments = paymentsRetained;
    retainedCounts.invoices = invoicesRetained;
    retainedCounts.ratings = ratingsRetained;
    retainedCounts.billingHistory = billingHistoryRetained;

    await this.adminService.logAdminAction({
      adminId: admin.adminId,
      adminEmail: admin.adminEmail,
      action: 'CASCADE_DELETE_USER',
      module: 'admin',
      targetId: targetUserId,
      targetType: 'user',
      details: {
        email,
        deletedCounts,
        retainedCounts,
        stripeSubscriptionsCancelled: cancelledSubs,
        filesDeleted,
        betterAuthUserDeleted: betterAuthDeleted,
      },
      ipAddress: admin.ipAddress,
    });

    // 9. Send account deleted notification (best effort — email might be unreachable after)
    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DELETED,
      recipientId: targetUserId,
      recipient: { email, name: `${userProfile.firstName} ${userProfile.lastName}` },
      data: { reason: 'Account deleted by administrator' },
      idempotencyKey: `admin-delete-user:${targetUserId}`,
      priority: 'critical',
    });

    this.logger.log(
      `Admin cascade delete for USER completed (targetUserId=${targetUserId}, email=${email})`,
    );

    return {
      userId: targetUserId,
      accountType: 'user',
      email,
      deletedCounts,
      retainedCounts,
      stripeSubscriptionsCancelled: cancelledSubs,
      filesDeleted,
      betterAuthUserDeleted: betterAuthDeleted,
    };
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN: DELETE PROVIDER ACCOUNT (CASCADE)
  // ═══════════════════════════════════════════════════════════

  async deleteProviderAccount(
    targetUserId: string,
    admin: AdminContext,
  ): Promise<CascadeDeleteResult> {
    // 1. Verify provider exists
    const provider = await this.providerModel.findOne({ userId: targetUserId });
    if (!provider) {
      return this.deletePendingRegistration(targetUserId, admin, 'provider');
    }

    const providerId = provider._id;
    const email = provider.email;
    const deletedCounts: Record<string, number> = {};
    const retainedCounts: Record<string, number> = {};
    const cancelledSubs: string[] = [];
    let filesDeleted = 0;

    this.logger.log(
      `Starting admin cascade delete for PROVIDER (targetUserId=${targetUserId}, providerId=${String(providerId)}, email=${email}, adminId=${admin.adminId})`,
    );

    // 2. Cancel all Stripe subscriptions
    const subscriptions = await this.col('subscriptions').find({ userId: targetUserId }).toArray();
    for (const sub of subscriptions) {
      if (sub.stripeSubscriptionId) {
        const cancelled = await this.safeCancelStripeSubscription(sub.stripeSubscriptionId);
        if (cancelled) cancelledSubs.push(sub.stripeSubscriptionId);
      }
    }

    // 3. Delete uploaded files — provider profile + service listings
    filesDeleted += await this.deleteProviderFiles(provider);

    const services = await this.col('servicelistings').find({ providerId }).project({ coverImage: 1, brochure: 1 }).toArray();
    filesDeleted += await this.deleteServiceFiles(services);

    // 4. Count provider-side financial records we are RETAINING (compliance).
    const [
      providerBookingsRetained,
      providerPaymentsRetained,
      providerInvoicesRetained,
      providerRatingsRetained,
    ] = await Promise.all([
      this.col('bookings').countDocuments({ providerId }),
      this.col('payments').countDocuments({ providerId }),
      this.col('invoices').countDocuments({ providerId }),
      this.col('ratings').countDocuments({ provider: providerId }),
    ]);

    // 5. Delete non-financial provider-side data only.
    const [
      servicesDeleted,
      proposalsDeleted,
      blockedDatesDeleted,
    ] = await Promise.all([
      this.col('servicelistings').deleteMany({ providerId }).then((r) => r.deletedCount),
      this.col('proposals').deleteMany({ providerId }).then((r) => r.deletedCount),
      this.col('blockeddates').deleteMany({ providerId: targetUserId }).then((r) => r.deletedCount),
    ]);

    // 5. Delete user-side data (provider also has a UserProfile + user-facing data)
    const userProfile = await this.userModel.findOne({ userId: targetUserId });
    if (userProfile) {
      if (await this.safeDeleteFile(userProfile.profilePhoto?.storedName)) filesDeleted++;
    }

    // Count user-side financial records we are RETAINING.
    const [
      userBookingsRetained,
      userPaymentsRetained,
      userInvoicesRetained,
      userRatingsRetained,
      userBillingHistoryRetained,
    ] = await Promise.all([
      this.col('bookings').countDocuments({ userId: targetUserId }),
      this.col('payments').countDocuments({ userId: targetUserId }),
      this.col('invoices').countDocuments({ userId: targetUserId }),
      this.col('ratings').countDocuments({ user: this.ratingUserRef(targetUserId) }),
      this.col('billinghistories').countDocuments({ userId: targetUserId }),
    ]);

    // Delete non-financial user-side data only.
    const [
      enrollmentsDeleted,
      incentiveDeleted,
      redemptionsDeleted,
      customRequestsDeleted,
      subscriptionsDeleted,
      checkoutIntentsDeleted,
    ] = await Promise.all([
      this.col('enrollments').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('incentivepoints').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('redemptions').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('customrequests').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('subscriptions').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
      this.col('subscriptioncheckoutintents').deleteMany({ userId: targetUserId }).then((r) => r.deletedCount),
    ]);

    // 6. Delete messages & conversations where provider is a participant
    const conversations = await this.col('conversations').find({ participants: targetUserId }).project({ _id: 1 }).toArray();
    const conversationIds = conversations.map((c) => c._id);
    const [messagesDeleted, moderationLogsDeleted, conversationsDeleted] = await Promise.all([
      conversationIds.length
        ? this.col('messages').deleteMany({ conversationId: { $in: conversationIds } }).then((r) => r.deletedCount)
        : 0,
      conversationIds.length
        ? this.col('moderationlogs').deleteMany({ conversationId: { $in: conversationIds } }).then((r) => r.deletedCount)
        : 0,
      this.col('conversations').deleteMany({ participants: targetUserId }).then((r) => r.deletedCount),
    ]);

    // 7. Delete profile documents
    await Promise.all([
      this.providerModel.deleteOne({ userId: targetUserId }),
      userProfile ? this.userModel.deleteOne({ userId: targetUserId }) : Promise.resolve(),
    ]);

    // 8. Delete Better Auth user record
    let betterAuthDeleted = false;
    try {
      const db = this.connection.db;
      if (db) {
        // Better Auth's mongodbAdapter stores user._id as a BSON ObjectId.
        // Querying by string _id won't match — use email (string field) to reliably
        // find and delete the auth user. For session/account, userId may be stored
        // as either a string or ObjectId depending on the adapter version, so try both.
        const betterAuthObjId = Types.ObjectId.isValid(targetUserId)
          ? new Types.ObjectId(targetUserId)
          : null;
        const userIdOr = betterAuthObjId
          ? ([{ userId: targetUserId }, { userId: betterAuthObjId }] as Record<string, unknown>[])
          : ([{ userId: targetUserId }] as Record<string, unknown>[]);

        const [userResult] = await Promise.all([
          db.collection('user').deleteOne({ email } as Record<string, unknown>),
          db.collection('session').deleteMany({ $or: userIdOr } as Record<string, unknown>),
          db.collection('account').deleteMany({ $or: userIdOr } as Record<string, unknown>),
          db.collection('verification').deleteMany({ identifier: email } as Record<string, unknown>),
        ]);
        betterAuthDeleted = userResult.deletedCount > 0;
      }
    } catch (err) {
      this.logger.warn(
        `Failed to delete Better Auth user record (targetUserId=${targetUserId}): ${String(err)}`,
      );
    }

    // 9. Record audit log
    deletedCounts.services = servicesDeleted;
    deletedCounts.proposals = proposalsDeleted;
    deletedCounts.blockedDates = blockedDatesDeleted;
    deletedCounts.enrollments = enrollmentsDeleted;
    deletedCounts.incentivePoints = incentiveDeleted;
    deletedCounts.redemptions = redemptionsDeleted;
    deletedCounts.customRequests = customRequestsDeleted;
    deletedCounts.subscriptions = subscriptionsDeleted;
    deletedCounts.checkoutIntents = checkoutIntentsDeleted;
    deletedCounts.messages = messagesDeleted;
    deletedCounts.moderationLogs = moderationLogsDeleted;
    deletedCounts.conversations = conversationsDeleted;
    deletedCounts.provider = 1;
    deletedCounts.userProfile = userProfile ? 1 : 0;

    retainedCounts.bookings = providerBookingsRetained + userBookingsRetained;
    retainedCounts.payments = providerPaymentsRetained + userPaymentsRetained;
    retainedCounts.invoices = providerInvoicesRetained + userInvoicesRetained;
    retainedCounts.ratings = providerRatingsRetained + userRatingsRetained;
    retainedCounts.billingHistory = userBillingHistoryRetained;

    await this.adminService.logAdminAction({
      adminId: admin.adminId,
      adminEmail: admin.adminEmail,
      action: 'CASCADE_DELETE_PROVIDER',
      module: 'admin',
      targetId: targetUserId,
      targetType: 'provider',
      details: {
        email,
        providerId: String(providerId),
        deletedCounts,
        retainedCounts,
        stripeSubscriptionsCancelled: cancelledSubs,
        filesDeleted,
        betterAuthUserDeleted: betterAuthDeleted,
      },
      ipAddress: admin.ipAddress,
    });

    // 10. Send account deleted notification
    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DELETED,
      recipientId: targetUserId,
      recipient: { email, name: `${provider.firstName} ${provider.lastName}` },
      data: { reason: 'Account deleted by administrator' },
      idempotencyKey: `admin-delete-provider:${targetUserId}`,
      priority: 'critical',
    });

    this.logger.log(
      `Admin cascade delete for PROVIDER completed (targetUserId=${targetUserId}, providerId=${String(providerId)}, email=${email})`,
    );

    return {
      userId: targetUserId,
      accountType: 'provider',
      email,
      deletedCounts,
      retainedCounts,
      stripeSubscriptionsCancelled: cancelledSubs,
      filesDeleted,
      betterAuthUserDeleted: betterAuthDeleted,
    };
  }
}
