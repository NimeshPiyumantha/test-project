/**
 * Ported from `sago-mente-backend/src/modules/referral/referral-admin.service.ts`.
 * Logic copied verbatim; seams: `ApiError`→`ApiException`, module-global models →
 * injected models.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { REFERRAL_MODEL, ReferralStatus, type ReferralDocument } from '../domain/referral.schema';
import {
  REFERRAL_CODE_MODEL,
  ReferralCodeStatus,
  type ReferralCodeDocument,
} from '../domain/referral-code.schema';
import { COMMISSION_MODEL, CommissionStatus, type ICommission } from '../domain/commission.schema';
import {
  REFERRAL_REWARD_MODEL,
  ReferralRewardKind,
  ReferralRewardStatus,
  type ReferralRewardDocument,
} from '../domain/referral-reward.schema';

export interface PipelineFilters {
  page?: number;
  limit?: number;
  status?: ReferralStatus;
  linkSource?: 'email' | 'code';
  referralCode?: string;
  referrerUserId?: string;
}

export interface LedgerFilters {
  page?: number;
  limit?: number;
  kind?: ReferralRewardKind;
  status?: ReferralRewardStatus;
  beneficiaryUserId?: string;
}

@Injectable()
export class ReferralAdminService {
  constructor(
    @InjectModel(REFERRAL_MODEL)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(REFERRAL_CODE_MODEL)
    private readonly referralCodeModel: Model<ReferralCodeDocument>,
    @InjectModel(COMMISSION_MODEL)
    private readonly commissionModel: Model<ICommission>,
    @InjectModel(REFERRAL_REWARD_MODEL)
    private readonly referralRewardModel: Model<ReferralRewardDocument>,
  ) {}

  /** Aggregate headline metrics for the admin referrals overview. */
  async getReferralOverviewStats(): Promise<{
    codes: { total: number; active: number };
    referrals: Record<string, number> & { total: number };
    points: { granted: number; pending: number };
    gifts: { pending: number; fulfilled: number };
    commissions: { accrued: number; approved: number; paid: number; currency: string };
  }> {
    const [
      totalCodes,
      activeCodes,
      statusGroups,
      pointsGranted,
      pointsPending,
      giftsPending,
      giftsFulfilled,
      commissionGroups,
    ] = await Promise.all([
      this.referralCodeModel.countDocuments({}),
      this.referralCodeModel.countDocuments({ status: ReferralCodeStatus.ACTIVE }),
      this.referralModel.aggregate<{ _id: ReferralStatus; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      this.referralRewardModel.aggregate<{ _id: null; total: number }>([
        { $match: { kind: ReferralRewardKind.POINTS, status: ReferralRewardStatus.GRANTED } },
        { $group: { _id: null, total: { $sum: '$points' } } },
      ]),
      this.referralRewardModel.aggregate<{ _id: null; total: number }>([
        { $match: { kind: ReferralRewardKind.POINTS, status: ReferralRewardStatus.PENDING } },
        { $group: { _id: null, total: { $sum: '$points' } } },
      ]),
      this.referralRewardModel.countDocuments({
        kind: ReferralRewardKind.GIFT,
        status: ReferralRewardStatus.PENDING,
      }),
      this.referralRewardModel.countDocuments({
        kind: ReferralRewardKind.GIFT,
        status: ReferralRewardStatus.FULFILLED,
      }),
      this.commissionModel.aggregate<{ _id: CommissionStatus; total: number }>([
        { $group: { _id: '$status', total: { $sum: '$amount' } } },
      ]),
    ]);

    const commissionByStatus: Record<string, number> = {};
    for (const g of commissionGroups) commissionByStatus[g._id] = g.total;

    const referrals: Record<string, number> & { total: number } = { total: 0 };
    for (const status of Object.values(ReferralStatus)) {
      referrals[status] = 0;
    }
    for (const group of statusGroups) {
      referrals[group._id] = group.count;
      referrals.total += group.count;
    }

    return {
      codes: { total: totalCodes, active: activeCodes },
      referrals,
      points: {
        granted: pointsGranted[0]?.total ?? 0,
        pending: pointsPending[0]?.total ?? 0,
      },
      gifts: { pending: giftsPending, fulfilled: giftsFulfilled },
      commissions: {
        accrued: commissionByStatus[CommissionStatus.ACCRUED] ?? 0,
        approved: commissionByStatus[CommissionStatus.APPROVED] ?? 0,
        paid: commissionByStatus[CommissionStatus.PAID] ?? 0,
        currency: 'LKR',
      },
    };
  }

  /** Paginated list of every referral with its current state. */
  async listReferralPipeline(filters: PipelineFilters) {
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 20)));

    const query: Record<string, unknown> = {};
    if (filters.status) query.status = filters.status;
    if (filters.linkSource) query.linkSource = filters.linkSource;
    if (filters.referralCode) query.referralCode = filters.referralCode.trim().toUpperCase();
    if (filters.referrerUserId) query.referrerUserId = filters.referrerUserId.trim();

    const [docs, total] = await Promise.all([
      this.referralModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.referralModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  /** Per-referrer leaderboard for account-owned referrals (user/provider). */
  async getPerReferrerStats(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
    return this.referralModel.aggregate([
      { $match: { referrerUserId: { $ne: null }, referrerAccountType: { $ne: 'team' } } },
      {
        $group: {
          _id: { referrerUserId: '$referrerUserId', referrerAccountType: '$referrerAccountType' },
          signups: { $sum: 1 },
          qualified: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [ReferralStatus.REWARDED, ReferralStatus.QUALIFIED_NO_REWARD],
                  ],
                },
                1,
                0,
              ],
            },
          },
          rewarded: {
            $sum: { $cond: [{ $eq: ['$status', ReferralStatus.REWARDED] }, 1, 0] },
          },
          pointsAwarded: { $sum: { $ifNull: ['$awardedPoints', 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          referrerUserId: '$_id.referrerUserId',
          referrerAccountType: '$_id.referrerAccountType',
          signups: 1,
          qualified: 1,
          rewarded: 1,
          pointsAwarded: 1,
        },
      },
      { $sort: { rewarded: -1, signups: -1 } },
      { $limit: safeLimit },
    ]);
  }

  /** Per-code / per-campaign performance (works for team and account codes). */
  async getCampaignPerformance(limit = 100) {
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
    return this.referralCodeModel.aggregate([
      {
        $project: {
          _id: 0,
          codeId: '$_id',
          code: 1,
          ownerType: 1,
          ownerUserId: 1,
          label: 1,
          campaignId: 1,
          status: 1,
          clicks: 1,
          signups: 1,
          qualified: 1,
          rewarded: 1,
          conversionRate: {
            $cond: [{ $gt: ['$signups', 0] }, { $divide: ['$rewarded', '$signups'] }, 0],
          },
        },
      },
      { $sort: { rewarded: -1, signups: -1 } },
      { $limit: safeLimit },
    ]);
  }

  /** Paginated payout/gift ledger for finance reconciliation. */
  async listReferralRewardsLedger(filters: LedgerFilters) {
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 20)));

    const query: Record<string, unknown> = {};
    if (filters.kind) query.kind = filters.kind;
    if (filters.status) query.status = filters.status;
    if (filters.beneficiaryUserId) query.beneficiaryUserId = filters.beneficiaryUserId.trim();

    const [docs, total] = await Promise.all([
      this.referralRewardModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.referralRewardModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  /** Marks a ledger reward (gift or pending company payout) as fulfilled. */
  async fulfillReferralReward(
    rewardId: string,
    adminId: string,
    notes?: string | null,
  ): Promise<ReferralRewardDocument> {
    const reward = await this.referralRewardModel.findById(rewardId).exec();
    if (!reward) {
      throw ApiException.notFound('Referral reward not found');
    }
    if (reward.status === ReferralRewardStatus.CANCELLED) {
      throw ApiException.conflict('Cannot fulfill a cancelled reward');
    }

    reward.status = ReferralRewardStatus.FULFILLED;
    reward.fulfilledBy = adminId;
    reward.fulfilledAt = new Date();
    if (notes !== undefined) reward.notes = notes?.trim() || null;
    await reward.save();
    return reward;
  }

  /** Voids a ledger reward (e.g. fraud / mistaken payout). */
  async cancelReferralReward(
    rewardId: string,
    adminId: string,
    notes?: string | null,
  ): Promise<ReferralRewardDocument> {
    const reward = await this.referralRewardModel.findById(rewardId).exec();
    if (!reward) {
      throw ApiException.notFound('Referral reward not found');
    }

    reward.status = ReferralRewardStatus.CANCELLED;
    reward.fulfilledBy = adminId;
    reward.fulfilledAt = new Date();
    if (notes !== undefined) reward.notes = notes?.trim() || null;
    await reward.save();
    return reward;
  }
}
