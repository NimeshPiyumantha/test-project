/**
 * Ported from
 * `sago-mente-backend/src/modules/incentive/fulfillment/reward-fulfillment.service.ts`.
 * Logic verbatim; seams: `RewardFulfillment` / `Provider` statics → injected
 * models, `ApiError` → `ApiException`, `logger` → Nest Logger, and
 * `mongoose.ClientSession` → `ClientSession` from mongoose.
 *
 * `reserveBestFinancialRewardForCheckout`, `releaseReservedRewardForPayment` and
 * `consumeReservedRewardForPayment` are consumed by the payment/booking checkout
 * flow (not yet ported); they are exported service methods here for when it lands.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  REWARD_FULFILLMENT_MODEL,
  RewardFulfillmentStatus,
  RewardFulfillmentType,
  type IRewardFulfillment,
  type RewardFulfillmentDocument,
} from '../domain/reward-fulfillment.schema';
import type { RedemptionDocument } from '../domain/redemption.schema';
import { ApiException } from '../../../common/errors/api.exception';

type AccountType = 'user' | 'provider';

type FinancialRewardSelection = {
  fulfillment: RewardFulfillmentDocument;
  benefitAmount: number;
  benefitAmountLkr: number;
  label: string;
};

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
const RESERVATION_TTL_MS = 60 * 60 * 1000;

type RewardFulfillmentPlan = {
  fulfillmentType: RewardFulfillmentType;
  status: RewardFulfillmentStatus;
  expiresAt: Date | null;
  usageLimit: number;
  metadata: Record<string, unknown>;
};

function normalizeLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s—-]+/g, ' ');
}

function rewardAliasKey(type: string, name: string): string[] {
  return [
    type.trim().toLowerCase(),
    normalizeLabel(name),
    `${type.trim().toLowerCase()}::${normalizeLabel(name)}`,
  ];
}

function mapRewardToPlan(rewardType: string, rewardName: string): RewardFulfillmentPlan | null {
  const now = Date.now();
  const aliases = new Set(rewardAliasKey(rewardType, rewardName));

  if (
    aliases.has('discount') ||
    aliases.has('user_discount') ||
    aliases.has('user discount') ||
    aliases.has('10% discount on next booking') ||
    aliases.has('10% off next booking') ||
    aliases.has('discount_next_booking_10') ||
    aliases.has('discount_10_next_booking')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.PERCENTAGE_DISCOUNT,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + SIXTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        discountType: 'percentage',
        discountValue: 10,
        stackable: false,
        appliesTo: 'next_booking',
      },
    };
  }

  if (
    aliases.has('credit') ||
    aliases.has('$50 credit') ||
    aliases.has('lkr 500 platform credit') ||
    aliases.has('platform_credit_500')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.PLATFORM_CREDIT,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + SIXTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        creditAmountLkr: 500,
        stackable: false,
      },
    };
  }

  if (aliases.has('lkr 1,000 platform credit') || aliases.has('platform_credit_1000')) {
    return {
      fulfillmentType: RewardFulfillmentType.PLATFORM_CREDIT,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + SIXTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        creditAmountLkr: 1000,
        stackable: false,
      },
    };
  }

  if (
    aliases.has('featured_listing') ||
    aliases.has('provider_badge') ||
    aliases.has('provider badge') ||
    aliases.has('featured listing 7 days') ||
    aliases.has('featured listing (7 days)') ||
    aliases.has('featured_listing_7_days')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.FEATURED_LISTING,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000),
      usageLimit: 1,
      metadata: {
        featureType: 'featured_listing',
        durationDays: 7,
        startAt: new Date(now).toISOString(),
      },
    };
  }

  if (aliases.has('featured listing 14 days') || aliases.has('featured_listing_14_days')) {
    return {
      fulfillmentType: RewardFulfillmentType.FEATURED_LISTING,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + 14 * 24 * 60 * 60 * 1000),
      usageLimit: 1,
      metadata: {
        featureType: 'featured_listing',
        durationDays: 14,
        startAt: new Date(now).toISOString(),
      },
    };
  }

  if (
    aliases.has('premium_badge') ||
    aliases.has('shared_reward') ||
    aliases.has('shared reward') ||
    aliases.has('premium badge') ||
    aliases.has('premium profile badge') ||
    aliases.has('premium_profile_badge')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.PROFILE_BADGE,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + THIRTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        badgeType: 'premium_profile',
      },
    };
  }

  if (
    aliases.has('priority_support') ||
    aliases.has('priority support') ||
    aliases.has('priority customer support')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.PRIORITY_SUPPORT,
      status: RewardFulfillmentStatus.ACTIVE,
      expiresAt: new Date(now + THIRTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        priorityLevel: 'priority',
      },
    };
  }

  if (
    aliases.has('service_upgrade') ||
    aliases.has('free service upgrade') ||
    aliases.has('free strategy session') ||
    aliases.has('free_strategy_session')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.STRATEGY_SESSION,
      status: RewardFulfillmentStatus.PENDING_SCHEDULE,
      expiresAt: new Date(now + SIXTY_DAYS_MS),
      usageLimit: 1,
      metadata: {
        sessionType: 'strategy',
      },
    };
  }

  if (
    aliases.has('cash_bonus_25') ||
    aliases.has('$25 cash bonus') ||
    aliases.has('lkr 2,500 cash bonus') ||
    aliases.has('cash_bonus_2500')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.CASH_BONUS,
      status: RewardFulfillmentStatus.PENDING_FINANCE_REVIEW,
      expiresAt: null,
      usageLimit: 1,
      metadata: {
        amountLkr: 2500,
      },
    };
  }

  if (
    aliases.has('cash_bonus_50') ||
    aliases.has('$50 cash bonus') ||
    aliases.has('lkr 5,000 cash bonus') ||
    aliases.has('cash_bonus_5000')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.CASH_BONUS,
      status: RewardFulfillmentStatus.PENDING_FINANCE_REVIEW,
      expiresAt: null,
      usageLimit: 1,
      metadata: {
        amountLkr: 5000,
      },
    };
  }

  if (
    aliases.has('cash_bonus_100') ||
    aliases.has('$100 cash bonus') ||
    aliases.has('lkr 10,000 cash bonus') ||
    aliases.has('cash_bonus_10000')
  ) {
    return {
      fulfillmentType: RewardFulfillmentType.CASH_BONUS,
      status: RewardFulfillmentStatus.PENDING_FINANCE_REVIEW,
      expiresAt: null,
      usageLimit: 1,
      metadata: {
        amountLkr: 10000,
      },
    };
  }

  return null;
}

function isExpired(fulfillment: Pick<RewardFulfillmentDocument, 'expiresAt'>, now = new Date()) {
  return Boolean(fulfillment.expiresAt && fulfillment.expiresAt.getTime() < now.getTime());
}

function isReservationStale(
  fulfillment: Pick<RewardFulfillmentDocument, 'reservedAt'>,
  now = Date.now(),
) {
  return !fulfillment.reservedAt || now - fulfillment.reservedAt.getTime() > RESERVATION_TTL_MS;
}

function convertLkrCreditToBookingCurrency(
  amountLkr: number,
  currency: string,
  exchangeRateToLkr?: number | null,
): number {
  if (currency.toUpperCase() === 'LKR') {
    return amountLkr;
  }

  if (!exchangeRateToLkr || exchangeRateToLkr <= 0) {
    return 0;
  }

  return Math.round((amountLkr / exchangeRateToLkr) * 100) / 100;
}

@Injectable()
export class RewardFulfillmentService {
  private readonly logger = new Logger(RewardFulfillmentService.name);

  constructor(
    @InjectModel(REWARD_FULFILLMENT_MODEL)
    private readonly rewardFulfillmentModel: Model<IRewardFulfillment>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
  ) {}

  private async inferAccountType(
    redemption: Pick<RedemptionDocument, 'userId' | 'accountType'>,
  ): Promise<AccountType> {
    if (redemption.accountType === 'provider') return 'provider';
    if (redemption.accountType === 'user') return 'user';

    const provider = await this.providerModel
      .findOne({ userId: redemption.userId })
      .select('_id')
      .lean();

    return provider ? 'provider' : 'user';
  }

  private async findProviderIdForAccount(
    userId: string,
    accountType: AccountType,
    session?: ClientSession,
  ): Promise<Types.ObjectId | null> {
    if (accountType !== 'provider') return null;

    const query = this.providerModel.findOne({ userId }).select('_id').lean();
    if (session) {
      query.session(session);
    }
    const provider = await query;
    return (provider?._id as Types.ObjectId | undefined) ?? null;
  }

  async ensureRewardFulfillment(
    redemption: RedemptionDocument,
    session?: ClientSession,
  ): Promise<RewardFulfillmentDocument> {
    const existingQuery = this.rewardFulfillmentModel.findOne({
      redemptionId: redemption._id,
    });
    if (session) {
      existingQuery.session(session);
    }
    const existing = await existingQuery;
    if (existing) {
      return existing;
    }

    const accountType = await this.inferAccountType(redemption);
    const providerId = await this.findProviderIdForAccount(
      redemption.userId,
      accountType,
      session,
    );
    const plan = mapRewardToPlan(redemption.rewardType, redemption.rewardName);

    if (!plan) {
      throw ApiException.badRequest(
        `Reward fulfillment is not configured for ${redemption.rewardName}`,
      );
    }

    const [created] = await this.rewardFulfillmentModel.create(
      [
        {
          redemptionId: redemption._id,
          userId: redemption.userId,
          providerId,
          accountType,
          rewardType: redemption.rewardType,
          rewardName: redemption.rewardName,
          fulfillmentType: plan.fulfillmentType,
          status: plan.status,
          expiresAt: plan.expiresAt,
          usedAt: null,
          reservedAt: null,
          reservedForPaymentId: null,
          usageLimit: plan.usageLimit,
          usedCount: 0,
          metadata: plan.metadata,
        },
      ],
      session ? { session } : undefined,
    );

    this.logger.log(
      {
        redemptionId: redemption._id.toString(),
        rewardType: redemption.rewardType,
        fulfillmentType: plan.fulfillmentType,
      },
      'Reward fulfillment created',
    );

    return created as RewardFulfillmentDocument;
  }

  async reserveBestFinancialRewardForCheckout(params: {
    userId: string;
    subtotalAfterBaseDiscount: number;
    currency: string;
    exchangeRateToLkr?: number | null;
    paymentId: Types.ObjectId;
  }): Promise<FinancialRewardSelection | null> {
    const now = new Date();
    const candidates = await this.rewardFulfillmentModel
      .find({
        userId: params.userId,
        accountType: 'user',
        fulfillmentType: {
          $in: [RewardFulfillmentType.PERCENTAGE_DISCOUNT, RewardFulfillmentType.PLATFORM_CREDIT],
        },
        status: {
          $in: [RewardFulfillmentStatus.ACTIVE, RewardFulfillmentStatus.RESERVED],
        },
        usedCount: { $lt: 1 },
      })
      .sort({ createdAt: 1 });

    for (const fulfillment of candidates) {
      if (isExpired(fulfillment, now)) {
        fulfillment.status = RewardFulfillmentStatus.EXPIRED;
        fulfillment.reservedAt = null;
        fulfillment.reservedForPaymentId = null;
        await fulfillment.save();
        continue;
      }

      if (
        fulfillment.status === RewardFulfillmentStatus.RESERVED &&
        String(fulfillment.reservedForPaymentId) !== String(params.paymentId) &&
        !isReservationStale(fulfillment)
      ) {
        continue;
      }

      let benefitAmount = 0;
      let benefitAmountLkr = 0;

      if (fulfillment.fulfillmentType === RewardFulfillmentType.PERCENTAGE_DISCOUNT) {
        const discountValue = Number(fulfillment.metadata.discountValue ?? 0);
        benefitAmount = Math.round((params.subtotalAfterBaseDiscount * discountValue) / 100);
        benefitAmountLkr =
          params.currency.toUpperCase() === 'LKR'
            ? benefitAmount
            : Math.round(benefitAmount * Number(params.exchangeRateToLkr ?? 0) * 100) / 100;
      } else if (fulfillment.fulfillmentType === RewardFulfillmentType.PLATFORM_CREDIT) {
        const amountLkr = Number(fulfillment.metadata.creditAmountLkr ?? 0);
        const converted = convertLkrCreditToBookingCurrency(
          amountLkr,
          params.currency,
          params.exchangeRateToLkr,
        );
        benefitAmount = Math.min(params.subtotalAfterBaseDiscount, converted);
        benefitAmountLkr = Math.min(
          amountLkr,
          params.currency.toUpperCase() === 'LKR'
            ? benefitAmount
            : Math.round(benefitAmount * Number(params.exchangeRateToLkr ?? 0) * 100) / 100,
        );
      }

      if (benefitAmount <= 0) {
        continue;
      }

      fulfillment.status = RewardFulfillmentStatus.RESERVED;
      fulfillment.reservedAt = now;
      fulfillment.reservedForPaymentId = params.paymentId;
      await fulfillment.save();

      return {
        fulfillment,
        benefitAmount,
        benefitAmountLkr,
        label: fulfillment.rewardName,
      };
    }

    return null;
  }

  async releaseReservedRewardForPayment(
    paymentId: string | Types.ObjectId,
  ): Promise<void> {
    await this.rewardFulfillmentModel.updateMany(
      {
        reservedForPaymentId: paymentId,
        status: RewardFulfillmentStatus.RESERVED,
      },
      {
        $set: {
          status: RewardFulfillmentStatus.ACTIVE,
          reservedAt: null,
          reservedForPaymentId: null,
        },
      },
    );
  }

  async consumeReservedRewardForPayment(
    paymentId: string | Types.ObjectId,
  ): Promise<void> {
    const fulfillment = await this.rewardFulfillmentModel.findOne({
      reservedForPaymentId: paymentId,
      status: RewardFulfillmentStatus.RESERVED,
    });

    if (!fulfillment) return;

    fulfillment.status = RewardFulfillmentStatus.USED;
    fulfillment.usedCount = Math.min(fulfillment.usageLimit, fulfillment.usedCount + 1);
    fulfillment.usedAt = new Date();
    fulfillment.reservedAt = null;
    fulfillment.reservedForPaymentId = null;
    await fulfillment.save();
  }

  async getRedemptionFulfillment(redemptionId: string | Types.ObjectId) {
    return this.rewardFulfillmentModel.findOne({ redemptionId }).lean();
  }
}
