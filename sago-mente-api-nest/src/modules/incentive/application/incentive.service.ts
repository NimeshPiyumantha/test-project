/**
 * Ported from `sago-mente-backend/src/modules/incentive/incentive.service.ts`.
 * Logic verbatim; seams:
 *   - `IncentivePoint` / `IncentiveBalance` / `Redemption` statics → injected models
 *   - `mongoose.connection.db` / `mongoose.startSession` → injected Connection
 *   - `mongoose.Types.ObjectId` → `Types.ObjectId` (import from mongoose)
 *   - `ApiError` → `ApiException`, `logger` → Nest Logger
 *   - `publishNotification` → NotificationPublisherService (+ NotificationEvent from @sago/contracts)
 *
 * The legacy `incentives` collection and the `incentive_award_locks` collection
 * are accessed raw through the shared connection (unchanged from the backend).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import {
  INCENTIVE_POINT_MODEL,
  type IIncentivePoint,
  type IncentivePointDocument,
} from '../domain/incentive.schema';
import {
  INCENTIVE_BALANCE_MODEL,
  type IIncentiveBalance,
} from '../domain/incentive-balance.schema';
import { REDEMPTION_MODEL, type IRedemption } from '../domain/redemption.schema';
import { PointActionType, POINT_RULES, UserTier } from '../incentive.types';
import type { IPointSummary } from '../incentive.types';
import { IncentiveConfigService } from './incentive-config.service';
import { ApiException } from '../../../common/errors/api.exception';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';

const LEGACY_INCENTIVES_COLLECTION = 'incentives';
const INCENTIVE_AWARD_LOCKS_COLLECTION = 'incentive_award_locks';

// ── Helper: calculate tier from total points ──────────────
function calculateTier(
  totalPoints: number,
  tiers: { tier: string; minPoints: number }[],
): { current: UserTier; next: UserTier | null; pointsToNext: number } {
  if (tiers.length === 0) {
    return {
      current: UserTier.BRONZE,
      next: null,
      pointsToNext: 0,
    };
  }

  let current = tiers[0].tier as UserTier;
  let nextIndex = 1;

  for (let i = tiers.length - 1; i >= 0; i--) {
    if (totalPoints >= tiers[i].minPoints) {
      current = tiers[i].tier as UserTier;
      nextIndex = i + 1;
      break;
    }
  }

  const next = nextIndex < tiers.length ? (tiers[nextIndex].tier as UserTier) : null;
  const pointsToNext = nextIndex < tiers.length ? tiers[nextIndex].minPoints - totalPoints : 0;

  return { current, next, pointsToNext };
}

function normalizeUserId(userId: string): string {
  return String(userId).trim();
}

@Injectable()
export class IncentiveService {
  private readonly logger = new Logger(IncentiveService.name);

  constructor(
    @InjectModel(INCENTIVE_POINT_MODEL)
    private readonly incentivePointModel: Model<IIncentivePoint>,
    @InjectModel(INCENTIVE_BALANCE_MODEL)
    private readonly incentiveBalanceModel: Model<IIncentiveBalance>,
    @InjectModel(REDEMPTION_MODEL)
    private readonly redemptionModel: Model<IRedemption>,
    @InjectConnection() private readonly connection: Connection,
    private readonly configService: IncentiveConfigService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  private buildUserIdMatch(userId: string): Record<string, unknown> {
    const normalizedUserId = normalizeUserId(userId);

    if (!Types.ObjectId.isValid(normalizedUserId)) {
      return { userId: normalizedUserId };
    }

    return {
      userId: {
        $in: [normalizedUserId, new Types.ObjectId(normalizedUserId)],
      },
    };
  }

  private buildScopedMatch(
    userId: string,
    extraMatch: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      ...this.buildUserIdMatch(userId),
      ...extraMatch,
    };
  }

  private async sumPointsAcrossCollections(match: Record<string, unknown>): Promise<number> {
    const db = this.connection.db!;
    const [currentResult, legacyResult] = await Promise.all([
      this.incentivePointModel.collection
        .aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }])
        .toArray(),
      db
        .collection(LEGACY_INCENTIVES_COLLECTION)
        .aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }])
        .toArray(),
    ]);

    return (currentResult[0]?.total ?? 0) + (legacyResult[0]?.total ?? 0);
  }

  private async sumPointsAcrossCollectionsWithSession(
    match: Record<string, unknown>,
    session: ClientSession,
  ): Promise<number> {
    const db = this.connection.db!;
    const [currentResult, legacyResult] = await Promise.all([
      this.incentivePointModel.collection
        .aggregate(
          [{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }],
          { session },
        )
        .toArray(),
      db
        .collection(LEGACY_INCENTIVES_COLLECTION)
        .aggregate(
          [{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }],
          { session },
        )
        .toArray(),
    ]);

    return (currentResult[0]?.total ?? 0) + (legacyResult[0]?.total ?? 0);
  }

  async ensureBalanceSnapshot(userId: string, session?: ClientSession): Promise<void> {
    const normalizedUserId = normalizeUserId(userId);
    const existing = session
      ? await this.incentiveBalanceModel.findOne({ userId: normalizedUserId }).session(session)
      : await this.incentiveBalanceModel.findOne({ userId: normalizedUserId });
    if (existing) return;

    const seededBalance = session
      ? await this.sumPointsAcrossCollectionsWithSession(
          this.buildUserIdMatch(normalizedUserId),
          session,
        )
      : await this.sumPointsAcrossCollections(this.buildUserIdMatch(normalizedUserId));

    const query = this.incentiveBalanceModel.findOneAndUpdate(
      { userId: normalizedUserId },
      {
        $setOnInsert: {
          userId: normalizedUserId,
          balance: seededBalance,
        },
      },
      {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
      },
    );

    if (session) {
      query.session(session);
    }

    await query.exec();
  }

  async applyPointsDelta(userId: string, delta: number, session?: ClientSession): Promise<void> {
    const normalizedUserId = normalizeUserId(userId);
    await this.ensureBalanceSnapshot(normalizedUserId, session);

    const query = this.incentiveBalanceModel.findOneAndUpdate(
      { userId: normalizedUserId },
      { $inc: { balance: delta } },
      { new: true },
    );

    if (session) {
      query.session(session);
    }

    await query.exec();
  }

  private async tryAcquireAwardLock(lockKey: string, session?: ClientSession): Promise<boolean> {
    const lockCollection = this.connection.db!.collection<{
      _id: string;
      createdAt: Date;
    }>(INCENTIVE_AWARD_LOCKS_COLLECTION);

    try {
      await lockCollection.insertOne(
        {
          _id: lockKey,
          createdAt: new Date(),
        },
        session ? { session } : undefined,
      );
      return true;
    } catch (error) {
      const isDuplicateKeyError =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;

      if (isDuplicateKeyError) {
        return false;
      }

      throw error;
    }
  }

  private async releaseAwardLock(lockKey: string, session?: ClientSession): Promise<void> {
    const lockCollection = this.connection.db!.collection<{
      _id: string;
      createdAt: Date;
    }>(INCENTIVE_AWARD_LOCKS_COLLECTION);

    await lockCollection.deleteOne({ _id: lockKey }, session ? { session } : undefined);
  }

  // ── Award points ──────────────────────────────────────────
  async awardPoints(data: {
    userId: string;
    bookingId?: string;
    sourceKey?: string;
    points: number;
    type: PointActionType;
    description?: string;
    session?: ClientSession;
  }): Promise<IncentivePointDocument | null> {
    const normalizedUserId = normalizeUserId(data.userId);
    const pointRule = await this.configService.getPointRule(data.type);
    const createOptions = data.session ? { session: data.session } : undefined;
    const normalizedSourceKey = data.sourceKey?.trim() || undefined;
    const lockKey = normalizedSourceKey
      ? `${normalizedUserId}:${data.type}:${normalizedSourceKey}`
      : null;
    let lockAcquired = false;
    let record;

    try {
      if (lockKey) {
        lockAcquired = await this.tryAcquireAwardLock(lockKey, data.session);
        if (!lockAcquired) {
          const existingQuery = this.incentivePointModel.findOne({
            userId: normalizedUserId,
            type: data.type,
            sourceKey: normalizedSourceKey,
          });
          if (data.session) {
            existingQuery.session(data.session);
          }

          this.logger.log(
            {
              userId: normalizedUserId,
              type: data.type,
              sourceKey: normalizedSourceKey,
            },
            'Skipped duplicate incentive point award',
          );

          return await existingQuery.exec();
        }
      }

      await this.ensureBalanceSnapshot(normalizedUserId, data.session);

      try {
        [record] = await this.incentivePointModel.create(
          [
            {
              userId: normalizedUserId,
              bookingId: data.bookingId
                ? Types.ObjectId.isValid(data.bookingId)
                  ? new Types.ObjectId(data.bookingId)
                  : null
                : null,
              sourceKey: normalizedSourceKey,
              points: data.points,
              type: data.type,
              description:
                data.description ||
                pointRule?.description ||
                POINT_RULES[data.type]?.description ||
                '',
            },
          ],
          createOptions,
        );
      } catch (error) {
        const isDuplicateKeyError =
          !!error &&
          typeof error === 'object' &&
          'code' in error &&
          (error as { code?: number }).code === 11000;

        if (!normalizedSourceKey || !isDuplicateKeyError) {
          throw error;
        }

        const existingQuery = this.incentivePointModel.findOne({
          userId: normalizedUserId,
          type: data.type,
          sourceKey: normalizedSourceKey,
        });
        if (data.session) {
          existingQuery.session(data.session);
        }
        const existing = await existingQuery.exec();
        if (!existing) {
          throw error;
        }

        this.logger.log(
          {
            userId: normalizedUserId,
            type: data.type,
            sourceKey: normalizedSourceKey,
          },
          'Skipped duplicate incentive point award',
        );

        return existing;
      }

      await this.applyPointsDelta(normalizedUserId, data.points, data.session);

      this.logger.log(
        { userId: normalizedUserId, points: data.points, type: data.type },
        'Points awarded',
      );

      this.notifications.publishNotification({
        type: NotificationEvent.POINTS_EARNED,
        recipientId: normalizedUserId,
        data: { points: data.points, type: data.type, description: record.description },
        idempotencyKey: `points-earned:${record._id}`,
      });

      return record;
    } catch (error) {
      if (lockKey && lockAcquired) {
        await this.releaseAwardLock(lockKey, data.session);
      }
      throw error;
    }
  }

  // ── Get user balance ──────────────────────────────────────
  async getUserBalance(userId: string): Promise<number> {
    const normalizedUserId = normalizeUserId(userId);
    const balanceSnapshot = await this.incentiveBalanceModel
      .findOne({
        userId: normalizedUserId,
      })
      .lean<IIncentiveBalance | null>();
    if (balanceSnapshot) {
      return balanceSnapshot.balance;
    }

    return this.sumPointsAcrossCollections(this.buildUserIdMatch(userId));
  }

  // ── Get user summary ──────────────────────────────────────
  async getUserSummary(userId: string, role: string = 'user'): Promise<IPointSummary> {
    // Total points (balance)
    const totalPoints = await this.getUserBalance(userId);

    // This month points (only positive/earned)
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thisMonthPoints = await this.sumPointsAcrossCollections(
      this.buildScopedMatch(userId, {
        points: { $gt: 0 },
        earnedAt: { $gte: monthStart },
      }),
    );

    // Tier calculation (use only positive points for tier)
    const totalEarned = await this.sumPointsAcrossCollections(
      this.buildScopedMatch(userId, { points: { $gt: 0 } }),
    );
    const tiers = await this.configService.getTierConfigForRole(role);
    const tierInfo = calculateTier(totalEarned, tiers);

    // Total rewards redeemed
    const totalRewards = await this.redemptionModel.countDocuments({ userId });

    return {
      totalPoints,
      thisMonthPoints,
      currentTier: tierInfo.current,
      nextTier: tierInfo.next,
      pointsToNextTier: tierInfo.pointsToNext,
      totalRewards,
    };
  }

  // ── Get point history ─────────────────────────────────────
  async getPointHistory(
    userId: string,
    filters: {
      page?: number;
      limit?: number;
      type?: PointActionType;
      fromDate?: string;
      toDate?: string;
    },
  ) {
    const { type, fromDate, toDate, page = 1, limit = 10 } = filters;
    const db = this.connection.db!;
    // Base query: always filter incentives by the logged-in user's ID.
    // This ensures each user only sees their own point records.
    // Additional filters (type, date range) will be added below.
    const query: Record<string, unknown> = this.buildUserIdMatch(userId);
    if (type) query.type = type;
    if (fromDate || toDate) {
      query.earnedAt = {};

      if (fromDate) {
        const from = new Date(fromDate);
        from.setHours(0, 0, 0, 0);
        (query.earnedAt as Record<string, Date>).$gte = from;
      }

      if (toDate) {
        const to = new Date(toDate);
        to.setHours(23, 59, 59, 999);
        (query.earnedAt as Record<string, Date>).$lte = to;
      }
    }

    const skip = (page - 1) * limit;
    const fetchWindow = skip + limit;
    const [currentDocs, legacyDocs, currentTotal, legacyTotal] = await Promise.all([
      this.incentivePointModel.collection
        .find(query)
        .sort({ earnedAt: -1 })
        .limit(fetchWindow)
        .toArray(),
      db
        .collection(LEGACY_INCENTIVES_COLLECTION)
        .find(query)
        .sort({ earnedAt: -1 })
        .limit(fetchWindow)
        .toArray(),
      this.incentivePointModel.collection.countDocuments(query),
      db.collection(LEGACY_INCENTIVES_COLLECTION).countDocuments(query),
    ]);

    const docs = [...currentDocs, ...legacyDocs]
      .sort(
        (a, b) => new Date(String(b.earnedAt)).getTime() - new Date(String(a.earnedAt)).getTime(),
      )
      .slice(skip, skip + limit);

    const total = currentTotal + legacyTotal;

    return { docs, total, page, limit };
  }

  // ── Get single incentive by ID ────────────────────────────
  async getIncentiveById(id: string, requesterId: string, role: string) {
    const db = this.connection.db!;
    const record =
      (await this.incentivePointModel.findById(id).lean()) ??
      (await db
        .collection(LEGACY_INCENTIVES_COLLECTION)
        .findOne({ _id: new Types.ObjectId(id) }));
    if (!record) throw ApiException.notFound('Incentive record not found');

    const isOwner = String(record.userId) === normalizeUserId(requesterId);
    const isAdmin = role === 'admin';

    if (!isOwner && !isAdmin) {
      throw ApiException.forbidden('You do not have access to this record');
    }

    return record;
  }

  // ── Admin: update incentive record ────────────────────────
  async updateIncentive(
    id: string,
    data: {
      points?: number;
      description?: string;
      discount5pctEarned?: boolean;
      discount5pctUsed?: boolean;
    },
  ) {
    const record = await this.incentivePointModel.findById(id);
    if (!record) throw ApiException.notFound('Incentive record not found');
    const originalPoints = record.points;

    if (data.points !== undefined) record.points = data.points;
    if (data.description !== undefined) record.description = data.description;
    if (data.discount5pctEarned !== undefined) record.discount5pctEarned = data.discount5pctEarned;
    if (data.discount5pctUsed !== undefined) record.discount5pctUsed = data.discount5pctUsed;

    const delta = data.points !== undefined ? data.points - originalPoints : 0;
    await record.save();
    if (delta !== 0) {
      await this.applyPointsDelta(record.userId, delta);
    }

    this.logger.log({ id, ...data }, 'Incentive record updated by admin');
    return record;
  }

  // ── Admin: list all incentive records ─────────────────────
  async adminListAllIncentives(filters: {
    page?: number;
    limit?: number;
    type?: PointActionType;
    fromDate?: string;
    toDate?: string;
  }) {
    const { type, fromDate, toDate, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = {};
    if (type) query.type = type;
    if (fromDate || toDate) {
      query.earnedAt = {};
      if (fromDate) (query.earnedAt as Record<string, Date>).$gte = new Date(fromDate);
      if (toDate) (query.earnedAt as Record<string, Date>).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.incentivePointModel.find(query).sort({ earnedAt: -1 }).skip(skip).limit(limit).lean(),
      this.incentivePointModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Admin: incentive stats ──────────────────────────────────
  async adminGetIncentiveStats() {
    const [totalPoints, byType, redemptionStats] = await Promise.all([
      this.incentivePointModel.aggregate([
        { $group: { _id: null, total: { $sum: '$points' }, count: { $sum: 1 } } },
      ]),
      this.incentivePointModel.aggregate([
        { $group: { _id: '$type', total: { $sum: '$points' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ]),
      this.redemptionModel.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            totalPoints: { $sum: '$pointsSpent' },
          },
        },
      ]),
    ]);

    return {
      totalPointsAwarded: totalPoints[0]?.total || 0,
      totalRecords: totalPoints[0]?.count || 0,
      byType: byType.reduce((acc: any, t: any) => {
        acc[t._id] = { total: t.total, count: t.count };
        return acc;
      }, {}),
      redemptions: redemptionStats.reduce((acc: any, r: any) => {
        acc[r._id] = { count: r.count, totalPoints: r.totalPoints };
        return acc;
      }, {}),
    };
  }
}
