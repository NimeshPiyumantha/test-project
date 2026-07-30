/**
 * Ported from `sago-mente-backend/src/modules/referral/marketing-member.service.ts`.
 * Logic copied verbatim; seams: `ApiError`→`ApiException`, module-global models →
 * injected models.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  MARKETING_MEMBER_MODEL,
  CommissionModelType,
  MarketingMemberStatus,
  type ICommissionModel,
  type IMarketingMember,
  type IMarketingMemberPayout,
} from '../domain/marketing-member.schema';
import { COMMISSION_MODEL, CommissionStatus, type ICommission } from '../domain/commission.schema';

export interface MarketingMemberInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  commissionModel: ICommissionModel;
  payout?: IMarketingMemberPayout;
  notes?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class MarketingMemberService {
  constructor(
    @InjectModel(MARKETING_MEMBER_MODEL)
    private readonly marketingMemberModel: Model<IMarketingMember>,
    @InjectModel(COMMISSION_MODEL)
    private readonly commissionModel: Model<ICommission>,
  ) {}

  private normalizeCommissionModel(
    input: Partial<ICommissionModel> | undefined,
  ): ICommissionModel {
    const type = input?.type;
    if (type !== CommissionModelType.FIXED && type !== CommissionModelType.PERCENT) {
      throw ApiException.badRequest("commissionModel.type must be 'fixed' or 'percent'");
    }
    const value = Number(input?.value);
    if (!Number.isFinite(value) || value < 0) {
      throw ApiException.badRequest('commissionModel.value must be a non-negative number');
    }
    if (type === CommissionModelType.PERCENT && value > 100) {
      throw ApiException.badRequest('A percentage commission cannot exceed 100');
    }
    return {
      type,
      value,
      currency: (input?.currency || 'LKR').toUpperCase(),
      maxPerReferral:
        input?.maxPerReferral != null && Number(input.maxPerReferral) >= 0
          ? Number(input.maxPerReferral)
          : null,
    };
  }

  async createMarketingMember(input: MarketingMemberInput, adminId: string) {
    if (!input.name?.trim()) throw ApiException.badRequest('Name is required');
    const email = input.email?.trim().toLowerCase();
    if (!email) throw ApiException.badRequest('Email is required for a marketing member');
    if (!EMAIL_RE.test(email)) throw ApiException.badRequest('Enter a valid email address');
    const member = await this.marketingMemberModel.create({
      name: input.name.trim(),
      email,
      phone: input.phone?.trim() || null,
      commissionModel: this.normalizeCommissionModel(input.commissionModel),
      payout: input.payout ?? {},
      notes: input.notes?.trim() || null,
      createdBy: adminId,
    });
    return member.toObject();
  }

  async listMarketingMembers(filters: {
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));
    const query: Record<string, unknown> = {};
    if (filters.status) query.status = filters.status;
    if (filters.search?.trim()) {
      const safe = filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(safe, 'i');
      query.$or = [{ name: rx }, { email: rx }];
    }
    const [docs, total] = await Promise.all([
      this.marketingMemberModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.marketingMemberModel.countDocuments(query),
    ]);
    return { docs, total, page, limit };
  }

  /** A member plus their commission totals (accrued/approved/paid/reversed). */
  async getMarketingMemberWithSummary(id: string): Promise<any> {
    const member = await this.marketingMemberModel.findById(id).lean();
    if (!member) throw ApiException.notFound('Marketing member not found');

    const rows = await this.commissionModel.aggregate<{
      _id: CommissionStatus;
      total: number;
      count: number;
    }>([
      { $match: { marketingMemberId: member._id } },
      { $group: { _id: '$status', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]);
    const summary: Record<string, { total: number; count: number }> = {};
    for (const s of Object.values(CommissionStatus)) summary[s] = { total: 0, count: 0 };
    for (const r of rows) summary[r._id] = { total: r.total, count: r.count };

    return { ...member, commissionSummary: summary };
  }

  async updateMarketingMember(id: string, input: Partial<MarketingMemberInput>) {
    const member = await this.marketingMemberModel.findById(id);
    if (!member) throw ApiException.notFound('Marketing member not found');
    if (input.name !== undefined) {
      if (!input.name?.trim()) throw ApiException.badRequest('Name cannot be empty');
      member.name = input.name.trim();
    }
    if (input.email !== undefined) {
      const email = input.email?.trim().toLowerCase();
      if (!email) throw ApiException.badRequest('Email is required for a marketing member');
      if (!EMAIL_RE.test(email)) throw ApiException.badRequest('Enter a valid email address');
      member.email = email;
    }
    if (input.phone !== undefined) member.phone = input.phone?.trim() || null;
    if (input.commissionModel !== undefined) {
      member.commissionModel = this.normalizeCommissionModel(input.commissionModel);
    }
    if (input.payout !== undefined) member.payout = input.payout;
    if (input.notes !== undefined) member.notes = input.notes?.trim() || null;
    await member.save();
    return member.toObject();
  }

  async setMarketingMemberStatus(id: string, status: MarketingMemberStatus) {
    if (!Object.values(MarketingMemberStatus).includes(status)) {
      throw ApiException.badRequest('Invalid status');
    }
    const member = await this.marketingMemberModel
      .findByIdAndUpdate(id, { status }, { new: true })
      .lean();
    if (!member) throw ApiException.notFound('Marketing member not found');
    return member;
  }
}
