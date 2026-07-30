/**
 * Ported from
 * `sago-mente-backend/src/modules/incentive/redemption/redemption.service.ts`.
 * Logic verbatim; seams: models → injected, `ApiError` → `ApiException`,
 * `logger` → Nest Logger, `publishNotification` → NotificationPublisherService,
 * `mongoose.startSession` → `this.connection.startSession()`, and the
 * cross-file helpers (`applyPointsDelta`, `ensureBalanceSnapshot`,
 * `getRewardCatalog`, `ensureRewardFulfillment`, `getRedemptionFulfillment`) →
 * injected services.
 *
 * `runWithOptionalTransaction` is preserved verbatim (it already degrades to a
 * non-transactional flow on a standalone Mongo, which is the deployment here).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import {
  REDEMPTION_MODEL,
  RedemptionStatus,
  type IRedemption,
  type RedemptionDocument,
} from '../domain/redemption.schema';
import {
  INCENTIVE_POINT_MODEL,
  type IIncentivePoint,
} from '../domain/incentive.schema';
import {
  INCENTIVE_BALANCE_MODEL,
  type IIncentiveBalance,
} from '../domain/incentive-balance.schema';
import { PointActionType } from '../incentive.types';
import { IncentiveConfigService } from './incentive-config.service';
import { IncentiveService } from './incentive.service';
import { RewardFulfillmentService } from './reward-fulfillment.service';
import { ApiException } from '../../../common/errors/api.exception';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';

function normalizeUserId(userId: string): string {
  return String(userId).trim();
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();
  return (
    message.includes('transaction numbers are only allowed on a replica set member or mongos') ||
    message.includes('transaction not supported') ||
    message.includes('replica set')
  );
}

@Injectable()
export class RedemptionService {
  private readonly logger = new Logger(RedemptionService.name);

  constructor(
    @InjectModel(REDEMPTION_MODEL)
    private readonly redemptionModel: Model<IRedemption>,
    @InjectModel(INCENTIVE_POINT_MODEL)
    private readonly incentivePointModel: Model<IIncentivePoint>,
    @InjectModel(INCENTIVE_BALANCE_MODEL)
    private readonly incentiveBalanceModel: Model<IIncentiveBalance>,
    @InjectConnection() private readonly connection: Connection,
    private readonly configService: IncentiveConfigService,
    private readonly incentiveService: IncentiveService,
    private readonly rewardFulfillmentService: RewardFulfillmentService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  private async runWithOptionalTransaction<T>(
    operation: (session?: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();

    try {
      let result: T | undefined;

      try {
        await session.withTransaction(async () => {
          result = await operation(session);
        });
      } catch (error) {
        if (!isTransactionUnsupportedError(error)) {
          throw error;
        }

        const errorMessage = error instanceof Error ? error.message : 'Unknown transaction error';

        this.logger.warn(
          { error: errorMessage },
          'MongoDB transactions are unavailable; falling back to non-transactional redemption flow',
        );

        return await operation();
      }

      if (result === undefined) {
        throw ApiException.internal('Transaction completed without a result');
      }

      return result;
    } finally {
      await session.endSession();
    }
  }

  // ── Create a redemption request ───────────────────────────
  async createRedemption(
    userId: string,
    requesterRole: string,
    data: { rewardName: string; rewardType: string; pointsSpent: number },
  ): Promise<RedemptionDocument> {
    // Validate reward exists in catalog
    const rewardCatalog = await this.configService.getRewardCatalog();
    const reward = rewardCatalog.find(
      (r) => r.name === data.rewardName && r.type === data.rewardType,
    );
    if (!reward) {
      throw ApiException.badRequest('Invalid reward selection');
    }

    if (reward.enabled === false) {
      throw ApiException.badRequest('This reward is currently unavailable');
    }

    const normalizedRole =
      requesterRole === 'provider' || requesterRole === 'admin_provider'
        ? 'provider'
        : requesterRole === 'user' || requesterRole === 'admin_user'
          ? 'user'
          : requesterRole;

    if (!reward.roles.includes(normalizedRole)) {
      throw ApiException.badRequest('This reward is not available for your account');
    }

    // Validate points cost matches catalog
    if (data.pointsSpent !== reward.pointsCost) {
      throw ApiException.badRequest(`This reward costs ${reward.pointsCost} points`);
    }

    const normalizedUserId = normalizeUserId(userId);
    const finalizedRedemption = await this.runWithOptionalTransaction(async (session) => {
      await this.incentiveService.ensureBalanceSnapshot(normalizedUserId, session);

      const updatedBalance = await this.incentiveBalanceModel.findOneAndUpdate(
        {
          userId: normalizedUserId,
          balance: { $gte: data.pointsSpent },
        },
        {
          $inc: { balance: -data.pointsSpent },
        },
        {
          new: true,
          session,
        },
      );

      if (!updatedBalance) {
        const currentBalanceQuery = this.incentiveBalanceModel.findOne({
          userId: normalizedUserId,
        });
        if (session) {
          currentBalanceQuery.session(session);
        }
        const currentBalance = (await currentBalanceQuery)?.balance ?? 0;

        throw ApiException.badRequest(
          `Insufficient points. You have ${currentBalance} points but need ${data.pointsSpent}`,
        );
      }

      try {
        const [createdRedemption] = await this.redemptionModel.create(
          [
            {
              userId: normalizedUserId,
              accountType:
                normalizedRole === 'provider' || normalizedRole === 'user' ? normalizedRole : null,
              rewardName: reward.name,
              rewardType: reward.type,
              pointsSpent: reward.pointsCost,
              description: reward.description,
              status: RedemptionStatus.PENDING,
            },
          ],
          session ? { session } : undefined,
        );

        await this.incentivePointModel.create(
          [
            {
              userId: normalizedUserId,
              points: -reward.pointsCost,
              type: PointActionType.REDEMPTION,
              description: `Redeemed: ${reward.name}`,
            },
          ],
          session ? { session } : undefined,
        );

        return createdRedemption as RedemptionDocument;
      } catch (error) {
        if (!session) {
          await this.incentiveService.applyPointsDelta(normalizedUserId, reward.pointsCost);
        }
        throw error;
      }
    });

    this.logger.log(
      { userId: normalizedUserId, rewardName: reward.name, pointsSpent: reward.pointsCost },
      'Redemption request created',
    );

    this.notifications.publishNotification({
      type: NotificationEvent.REWARD_REDEEMED,
      recipientId: normalizedUserId,
      data: { rewardName: reward.name, pointsSpent: reward.pointsCost },
      idempotencyKey: `reward-redeemed:${finalizedRedemption._id}`,
    });

    return finalizedRedemption;
  }

  // ── List user's redemptions ───────────────────────────────
  async listUserRedemptions(
    userId: string,
    filters: { page?: number; limit?: number; status?: RedemptionStatus },
  ) {
    const { status, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = { userId };
    if (status) query.status = status;

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.redemptionModel.find(query).sort({ redeemedAt: -1 }).skip(skip).limit(limit).lean(),
      this.redemptionModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Get single redemption by ID ───────────────────────────
  async getRedemptionById(id: string, requesterId: string, role: string) {
    const record = await this.redemptionModel.findById(id).lean();
    if (!record) throw ApiException.notFound('Redemption not found');

    const isOwner = record.userId === requesterId;
    const isAdmin = role === 'admin';

    if (!isOwner && !isAdmin) {
      throw ApiException.forbidden('You do not have access to this record');
    }

    return record;
  }

  // ── Admin: approve a redemption ───────────────────────────
  async approveRedemption(id: string, adminUserId: string, adminNotes?: string) {
    const redemption = await this.redemptionModel.findOneAndUpdate(
      {
        _id: id,
        status: RedemptionStatus.PENDING,
      },
      {
        $set: {
          status: RedemptionStatus.APPROVED,
          approvedBy: adminUserId,
          approvedAt: new Date(),
          adminNotes: adminNotes || null,
        },
      },
      { new: true },
    );
    if (!redemption) {
      const existing = await this.redemptionModel.findById(id).lean();
      if (!existing) throw ApiException.notFound('Redemption not found');
      throw ApiException.badRequest(`Cannot approve a redemption that is ${existing.status}`);
    }

    this.logger.log({ id, adminUserId }, 'Redemption approved');

    return redemption;
  }

  // ── Admin: reject a redemption (refund points) ────────────
  async rejectRedemption(
    id: string,
    adminUserId: string,
    adminNotes?: string,
  ): Promise<RedemptionDocument> {
    const finalizedRedemption = await this.runWithOptionalTransaction(async (session) => {
      const updatedRedemption = await this.redemptionModel.findOneAndUpdate(
        {
          _id: id,
          status: RedemptionStatus.PENDING,
        },
        {
          $set: {
            status: RedemptionStatus.REJECTED,
            approvedBy: adminUserId,
            rejectedAt: new Date(),
            adminNotes: adminNotes || null,
          },
        },
        { new: true, session },
      );

      if (!updatedRedemption) {
        const existingQuery = this.redemptionModel.findById(id).lean();
        if (session) {
          existingQuery.session(session);
        }
        const existing = await existingQuery;
        if (!existing) throw ApiException.notFound('Redemption not found');
        throw ApiException.badRequest(`Cannot reject a redemption that is ${existing.status}`);
      }

      try {
        await this.incentiveService.applyPointsDelta(
          updatedRedemption.userId,
          updatedRedemption.pointsSpent,
          session,
        );

        await this.incentivePointModel.create(
          [
            {
              userId: updatedRedemption.userId,
              points: updatedRedemption.pointsSpent,
              type: PointActionType.REDEMPTION_REFUND,
              description: `Refund: ${updatedRedemption.rewardName} redemption rejected`,
            },
          ],
          session ? { session } : undefined,
        );

        return updatedRedemption as RedemptionDocument;
      } catch (error) {
        if (!session) {
          await Promise.all([
            this.incentiveService.applyPointsDelta(
              updatedRedemption.userId,
              -updatedRedemption.pointsSpent,
            ),
            this.redemptionModel.findByIdAndUpdate(updatedRedemption._id, {
              $set: {
                status: RedemptionStatus.PENDING,
                approvedBy: null,
                rejectedAt: null,
                adminNotes: null,
              },
            }),
          ]);
        }
        throw error;
      }
    });

    this.logger.log(
      { id, adminUserId, pointsRefunded: finalizedRedemption.pointsSpent },
      'Redemption rejected, points refunded',
    );

    this.notifications.publishNotification({
      type: NotificationEvent.POINTS_EARNED,
      recipientId: finalizedRedemption.userId,
      data: {
        points: finalizedRedemption.pointsSpent,
        type: PointActionType.REDEMPTION_REFUND,
        description: `Refund: ${finalizedRedemption.rewardName} redemption rejected`,
      },
      idempotencyKey: `points-earned:refund:${finalizedRedemption._id}`,
    });

    return finalizedRedemption;
  }

  // ── Admin: process a redemption ───────────────────────────
  async processRedemption(id: string, adminUserId: string) {
    const existing = await this.redemptionModel.findById(id);
    if (!existing) {
      throw ApiException.notFound('Redemption not found');
    }

    if (existing.status === RedemptionStatus.PROCESSED) {
      const fulfillment = await this.rewardFulfillmentService.getRedemptionFulfillment(
        existing._id,
      );

      this.logger.log({ id, adminUserId }, 'Redemption already processed');

      return {
        redemption: existing,
        fulfillment,
      };
    }

    if (existing.status !== RedemptionStatus.APPROVED) {
      throw ApiException.badRequest(
        `Cannot process a redemption that is ${existing.status}. Must be approved first.`,
      );
    }

    const result = await this.runWithOptionalTransaction(async (session) => {
      const redemptionQuery = this.redemptionModel.findOne({
        _id: id,
        status: RedemptionStatus.APPROVED,
      });
      if (session) {
        redemptionQuery.session(session);
      }
      const redemption = await redemptionQuery;

      if (!redemption) {
        const fallbackQuery = this.redemptionModel.findById(id);
        if (session) {
          fallbackQuery.session(session);
        }
        const fallback = await fallbackQuery;
        if (!fallback) throw ApiException.notFound('Redemption not found');
        throw ApiException.badRequest(
          `Cannot process a redemption that is ${fallback.status}. Must be approved first.`,
        );
      }

      const fulfillment = await this.rewardFulfillmentService.ensureRewardFulfillment(
        redemption,
        session,
      );
      redemption.status = RedemptionStatus.PROCESSED;
      redemption.processedAt = new Date();
      await redemption.save(session ? { session } : undefined);

      return {
        redemption,
        fulfillment,
      };
    });

    this.logger.log({ id, adminUserId }, 'Redemption processed with fulfillment');

    return result;
  }

  // ── Admin: list all redemptions ───────────────────────────
  async adminListAllRedemptions(filters: {
    page?: number;
    limit?: number;
    status?: RedemptionStatus;
  }) {
    const { status, page = 1, limit = 10 } = filters;

    const query: Record<string, unknown> = {};
    if (status) query.status = status;

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.redemptionModel.find(query).sort({ redeemedAt: -1 }).skip(skip).limit(limit).lean(),
      this.redemptionModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }
}
