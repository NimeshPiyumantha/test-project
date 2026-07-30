/**
 * Ported from `sago-mente-backend/src/modules/referral/commission.service.ts`.
 * Logic copied verbatim; seams: `ApiError`→`ApiException`, module-global models →
 * injected models, `mongoose.Types.ObjectId`→`Types.ObjectId`,
 * `getReferralProgramConfig`→`IncentiveSeamService`, `logger`→Nest `Logger`.
 *
 * EXPORTED: `accrueCommissionForFirstPayment` and `reverseCommissionForPayment`
 * are called by the payment/booking modules on first payment / refund once they
 * port.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { REFERRAL_MODEL, type ReferralDocument } from '../domain/referral.schema';
import { REFERRAL_CODE_MODEL, type ReferralCodeDocument } from '../domain/referral-code.schema';
import { COMMISSION_MODEL, CommissionStatus, type ICommission } from '../domain/commission.schema';
import {
  MARKETING_MEMBER_MODEL,
  CommissionModelType,
  MarketingMemberStatus,
  type ICommissionModel,
  type IMarketingMember,
} from '../domain/marketing-member.schema';
import { IncentiveSeamService } from './incentive.seam';

const DEFAULT_CLAWBACK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class CommissionService {
  private readonly logger = new Logger(CommissionService.name);

  constructor(
    @InjectModel(REFERRAL_MODEL)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(REFERRAL_CODE_MODEL)
    private readonly referralCodeModel: Model<ReferralCodeDocument>,
    @InjectModel(COMMISSION_MODEL)
    private readonly commissionModel: Model<ICommission>,
    @InjectModel(MARKETING_MEMBER_MODEL)
    private readonly marketingMemberModel: Model<IMarketingMember>,
    private readonly incentive: IncentiveSeamService,
  ) {}

  private async clawbackDays(): Promise<number> {
    const config = await this.incentive.getReferralProgramConfig();
    const raw = (config as { commissionClawbackDays?: number }).commissionClawbackDays;
    return typeof raw === 'number' && raw >= 0 ? raw : DEFAULT_CLAWBACK_DAYS;
  }

  /**
   * Compute a commission amount from a member's model and the referred account's
   * first-payment amount. FIXED → the flat value (in the model currency); PERCENT
   * → value% of the payment, optionally capped, in the payment currency.
   */
  computeCommissionAmount(
    model: ICommissionModel,
    paymentAmount: number,
    paymentCurrency: string,
  ): { amount: number; currency: string } {
    if (model.type === CommissionModelType.FIXED) {
      return { amount: Math.max(0, model.value), currency: model.currency || paymentCurrency };
    }
    // PERCENT
    const raw = (Math.max(0, model.value) / 100) * Math.max(0, paymentAmount);
    const capped =
      model.maxPerReferral != null && model.maxPerReferral >= 0
        ? Math.min(raw, model.maxPerReferral)
        : raw;
    return { amount: Math.round(capped * 100) / 100, currency: paymentCurrency };
  }

  /**
   * Accrue a marketing-member commission when a referred account makes its FIRST
   * successful payment. No-op (safe to call on every payment) unless the payer was
   * referred by a marketing-member code and no commission exists yet. Never throws
   * — a commission failure must not break a payment.
   */
  async accrueCommissionForFirstPayment(args: {
    referredUserId: string;
    paymentAmount: number;
    currency: string;
    sourceRef: string;
    session?: ClientSession | null;
  }): Promise<void> {
    try {
      const referral = await this.referralModel
        .findOne({ referredUserId: args.referredUserId })
        .session(args.session ?? null)
        .lean<{
          _id: Types.ObjectId;
          referrerAccountType: string;
          referralCodeId?: Types.ObjectId | null;
          referredAccountType: 'user' | 'provider';
          referralCode?: string | null;
        } | null>();
      if (!referral || referral.referrerAccountType !== 'team' || !referral.referralCodeId) {
        return; // not a marketing referral
      }

      // Idempotent: one commission per referral.
      const existing = await this.commissionModel
        .findOne({ referralId: referral._id })
        .session(args.session ?? null)
        .lean<{ _id: unknown } | null>();
      if (existing) return;

      const code = await this.referralCodeModel
        .findById(referral.referralCodeId)
        .select('marketingMemberId code')
        .session(args.session ?? null)
        .lean<{ marketingMemberId?: Types.ObjectId | null; code?: string } | null>();
      if (!code?.marketingMemberId) return; // legacy anonymous team code — no member to pay

      const member = await this.marketingMemberModel
        .findById(code.marketingMemberId)
        .session(args.session ?? null)
        .lean();
      if (!member || member.status !== MarketingMemberStatus.ACTIVE) return;

      const { amount, currency } = this.computeCommissionAmount(
        member.commissionModel,
        args.paymentAmount,
        args.currency,
      );
      if (!(amount > 0)) return;

      const now = new Date();
      const days = await this.clawbackDays();
      await this.commissionModel.create(
        [
          {
            marketingMemberId: member._id,
            referralId: referral._id,
            referralCode: code.code ?? referral.referralCode ?? null,
            referredUserId: args.referredUserId,
            referredAccountType: referral.referredAccountType,
            modelType: member.commissionModel.type,
            modelValue: member.commissionModel.value,
            baseAmount: args.paymentAmount,
            amount,
            currency,
            status: CommissionStatus.ACCRUED,
            sourcePaymentRef: args.sourceRef,
            qualifiedAt: now,
            clawbackEligibleAt: new Date(now.getTime() + days * DAY_MS),
            idempotencyKey: String(referral._id),
          },
        ],
        { session: args.session ?? undefined },
      );

      this.logger.log(
        `Marketing commission accrued (referralId=${String(referral._id)}, memberId=${String(
          member._id,
        )}, amount=${amount}, currency=${currency})`,
      );
    } catch (err) {
      // Duplicate-key (concurrent first payment) is fine — commission already exists.
      if ((err as { code?: number })?.code === 11000) return;
      this.logger.error(
        `accrueCommissionForFirstPayment failed (referredUserId=${args.referredUserId})`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }

  /**
   * Clawback: reverse an un-paid commission when its qualifying payment is
   * refunded/cancelled within the window. No-op if none or already paid/reversed.
   */
  async reverseCommissionForPayment(
    sourceRef: string,
    reason = 'qualifying payment refunded',
  ): Promise<void> {
    try {
      const commission = await this.commissionModel.findOne({ sourcePaymentRef: sourceRef });
      if (!commission) return;
      if (
        commission.status === CommissionStatus.PAID ||
        commission.status === CommissionStatus.REVERSED
      ) {
        return; // already settled — out of clawback scope
      }
      commission.set({
        status: CommissionStatus.REVERSED,
        reversedAt: new Date(),
        reversedReason: reason,
      });
      await commission.save();
      this.logger.log(
        `Marketing commission reversed (clawback) (commissionId=${String(
          commission._id,
        )}, sourceRef=${sourceRef})`,
      );
    } catch (err) {
      this.logger.error(
        `reverseCommissionForPayment failed (sourceRef=${sourceRef})`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }

  // ── Admin lifecycle ─────────────────────────────────────────

  async listCommissions(filters: {
    status?: string;
    marketingMemberId?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));
    const query: Record<string, unknown> = {};
    if (filters.status) query.status = filters.status;
    if (filters.marketingMemberId && Types.ObjectId.isValid(filters.marketingMemberId)) {
      query.marketingMemberId = new Types.ObjectId(filters.marketingMemberId);
    }
    const [docs, total] = await Promise.all([
      this.commissionModel
        .find(query)
        .populate('marketingMemberId', 'name email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.commissionModel.countDocuments(query),
    ]);
    return { docs, total, page, limit };
  }

  /** Approve an accrued commission for payout (only after the clawback window). */
  async approveCommission(id: string, adminId: string) {
    const commission = await this.commissionModel.findById(id);
    if (!commission) throw ApiException.notFound('Commission not found');
    if (commission.status !== CommissionStatus.ACCRUED) {
      throw ApiException.badRequest(
        `Only accrued commissions can be approved (is ${commission.status})`,
      );
    }
    if (commission.clawbackEligibleAt.getTime() > Date.now()) {
      throw ApiException.badRequest(
        `Commission is still within its clawback window until ${commission.clawbackEligibleAt.toISOString()}`,
      );
    }
    commission.set({
      status: CommissionStatus.APPROVED,
      approvedAt: new Date(),
      approvedBy: adminId,
    });
    await commission.save();
    return commission.toObject();
  }

  /** Mark an approved commission as paid (manual bank transfer). */
  async payCommission(id: string, adminId: string, payoutReference: string) {
    const commission = await this.commissionModel.findById(id);
    if (!commission) throw ApiException.notFound('Commission not found');
    if (commission.status !== CommissionStatus.APPROVED) {
      throw ApiException.badRequest(
        `Only approved commissions can be paid (is ${commission.status})`,
      );
    }
    commission.set({
      status: CommissionStatus.PAID,
      paidAt: new Date(),
      paidBy: adminId,
      payoutReference: payoutReference?.trim() || null,
    });
    await commission.save();
    return commission.toObject();
  }

  /** Manually reverse a commission (admin clawback / correction). */
  async reverseCommission(id: string, reason: string) {
    const commission = await this.commissionModel.findById(id);
    if (!commission) throw ApiException.notFound('Commission not found');
    if (commission.status === CommissionStatus.PAID) {
      throw ApiException.badRequest(
        'A paid commission cannot be reversed here — record a manual adjustment',
      );
    }
    if (commission.status === CommissionStatus.REVERSED) {
      throw ApiException.badRequest('Commission is already reversed');
    }
    commission.set({
      status: CommissionStatus.REVERSED,
      reversedAt: new Date(),
      reversedReason: reason?.trim() || 'manual reversal',
    });
    await commission.save();
    return commission.toObject();
  }
}
