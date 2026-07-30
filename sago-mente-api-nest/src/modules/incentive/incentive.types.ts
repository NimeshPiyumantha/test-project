/**
 * Ported verbatim from `sago-mente-backend/src/modules/incentive/incentive.types.ts`.
 * Enums, point rules, tier thresholds, reward catalog and referral-config
 * defaults are copied byte-for-byte — they are the frozen source of truth for
 * point values and reward pricing.
 */

// ── Point action types ────────────────────────────────────
export enum PointActionType {
  BOOKING_COMPLETED = 'booking_completed',
  REVIEW_POSTED = 'review_posted',
  REFERRAL_BONUS = 'referral_bonus',
  FIVE_STAR_RATING = 'five_star_rating',
  QUICK_RESPONSE = 'quick_response',
  JOBS_MILESTONE = 'jobs_milestone',
  COMPLETE_TRAINING = 'complete_training',
  MONTHLY_ACHIEVEMENT = 'monthly_achievement',
  ADMIN_ADJUSTMENT = 'admin_adjustment',
  SUBSCRIPTION_UPGRADE = 'subscription_upgrade',
  PAYMENT_SUCCESS = 'payment_success',
  FIRST_BOOKING = 'first_booking',
  REDEMPTION = 'redemption',
  REDEMPTION_REFUND = 'redemption_refund',
}

// ── User / Provider tier levels ───────────────────────────
export enum UserTier {
  BRONZE = 'bronze',
  SILVER = 'silver',
  GOLD = 'gold',
  PLATINUM = 'platinum',
}

// ── Point rules per action (user vs provider) ─────────────
export const POINT_RULES: Record<string, { user: number; provider: number; description: string }> =
  {
    [PointActionType.BOOKING_COMPLETED]: {
      user: 50,
      provider: 100,
      description: 'Complete a booking',
    },
    [PointActionType.REVIEW_POSTED]: {
      user: 20,
      provider: 0,
      description: 'Leave a review',
    },
    [PointActionType.REFERRAL_BONUS]: {
      user: 0,
      provider: 0,
      description: 'Refer a friend',
    },
    [PointActionType.FIVE_STAR_RATING]: {
      user: 0,
      provider: 100,
      description: '5-star rating received',
    },
    [PointActionType.QUICK_RESPONSE]: {
      user: 0,
      provider: 50,
      description: 'Quick response bonus',
    },
    [PointActionType.JOBS_MILESTONE]: {
      user: 0,
      provider: 500,
      description: 'Complete 10 jobs milestone',
    },
    [PointActionType.COMPLETE_TRAINING]: {
      user: 25,
      provider: 25,
      description: 'Complete training',
    },
    [PointActionType.MONTHLY_ACHIEVEMENT]: {
      user: 50,
      provider: 50,
      description: 'Monthly achievement',
    },
    [PointActionType.SUBSCRIPTION_UPGRADE]: {
      user: 0,
      provider: 0,
      description: 'Premium Plan Upgrade',
    },
    [PointActionType.PAYMENT_SUCCESS]: {
      user: 10,
      provider: 15,
      description: 'Successful payment',
    },
    [PointActionType.FIRST_BOOKING]: {
      user: 100,
      provider: 0,
      description: 'Complete your first booking',
    },
    [PointActionType.ADMIN_ADJUSTMENT]: {
      user: 0,
      provider: 0,
      description: 'Admin adjustment',
    },
  };

// ── Tier thresholds ───────────────────────────────────────
export const TIER_CONFIG: Record<
  string,
  { tier: UserTier; minPoints: number; benefits: string[] }[]
> = {
  user: [
    { tier: UserTier.BRONZE, minPoints: 0, benefits: [] },
    {
      tier: UserTier.SILVER,
      minPoints: 500,
      benefits: ['5% booking discount', 'Priority support'],
    },
    {
      tier: UserTier.GOLD,
      minPoints: 1000,
      benefits: ['10% booking discount', 'Priority support', 'Free upgrades'],
    },
    {
      tier: UserTier.PLATINUM,
      minPoints: 2000,
      benefits: ['15% booking discount', 'Dedicated support', 'Free upgrades', 'Exclusive events'],
    },
  ],
  provider: [
    { tier: UserTier.BRONZE, minPoints: 0, benefits: [] },
    {
      tier: UserTier.SILVER,
      minPoints: 1000,
      benefits: ['5% booking discount', 'Priority support'],
    },
    {
      tier: UserTier.GOLD,
      minPoints: 2000,
      benefits: ['10% booking discount', 'Priority support', 'Free upgrades'],
    },
    {
      tier: UserTier.PLATINUM,
      minPoints: 3000,
      benefits: ['15% booking discount', 'Dedicated support', 'Free upgrades', 'Exclusive events'],
    },
  ],
};

// ── Reward catalog ────────────────────────────────────────
export interface IRewardDefinition {
  name: string;
  type: string;
  pointsCost: number;
  description: string;
  roles: string[];
  enabled?: boolean;
}

export const REWARD_CATALOG: IRewardDefinition[] = [
  {
    name: '$25 Cash Bonus',
    type: 'cash_bonus_25',
    pointsCost: 500,
    description: 'Get $25 cash bonus',
    roles: ['user', 'provider'],
    enabled: true,
  },
  {
    name: '$50 Cash Bonus',
    type: 'cash_bonus_50',
    pointsCost: 1000,
    description: 'Get $50 cash bonus',
    roles: ['user', 'provider'],
    enabled: true,
  },
  {
    name: '$100 Cash Bonus',
    type: 'cash_bonus_100',
    pointsCost: 2000,
    description: 'Get $100 cash bonus',
    roles: ['user', 'provider'],
    enabled: true,
  },
  {
    name: '10% Off Next Booking',
    type: 'discount',
    pointsCost: 200,
    description: 'Get 10% discount on your next service',
    roles: ['user'],
    enabled: true,
  },
  {
    name: '$50 Credit',
    type: 'credit',
    pointsCost: 1000,
    description: 'Get $50 credit towards any service',
    roles: ['user'],
    enabled: true,
  },
  {
    name: 'Featured Listing (7 days)',
    type: 'featured_listing',
    pointsCost: 1500,
    description: 'Feature your listing for 7 days',
    roles: ['provider'],
    enabled: true,
  },
  {
    name: 'Premium Badge',
    type: 'premium_badge',
    pointsCost: 2000,
    description: 'Get a premium badge on your profile',
    roles: ['provider'],
    enabled: true,
  },
  {
    name: 'Priority Support',
    type: 'priority_support',
    pointsCost: 1500,
    description: '24/7 priority customer support',
    roles: ['user', 'provider'],
    enabled: true,
  },
  {
    name: 'Free Service Upgrade',
    type: 'service_upgrade',
    pointsCost: 800,
    description: 'Upgrade to premium service tier',
    roles: ['user'],
    enabled: true,
  },
];

// ── Referral programme config ─────────────────────────────
export type ReferralRewardKindSetting = 'points' | 'gift' | 'both';

export interface IReferralProgramConfig {
  /** Master switch — when false, referral codes still link but pay out nothing. */
  enabled: boolean;
  /** What a qualified referral grants: points, a gift, or both. */
  rewardKind: ReferralRewardKindSetting;
  /**
   * Points awarded to a standalone team/campaign code referral (logged as a
   * pending company-side payout, since team codes have no points balance).
   * User & provider referral points are sourced from POINT_RULES.REFERRAL_BONUS.
   */
  points: { team: number };
  /**
   * Name of the catalog reward granted as a gift (must match a REWARD_CATALOG
   * entry name). Null disables gift payout regardless of rewardKind.
   */
  giftRewardName: string | null;
  /** Prefix for auto-generated referral codes, e.g. "SAGO" → "SAGO-7F3K9Q". */
  codePrefix: string;
  /**
   * Marketing-member COMMISSION clawback window (days). A commission accrues on
   * the referred account's first payment but can't be approved/paid until this
   * many days pass; if that payment is refunded in-window the commission reverses.
   */
  commissionClawbackDays: number;
}

export const DEFAULT_REFERRAL_CONFIG: IReferralProgramConfig = {
  enabled: true,
  rewardKind: 'points',
  points: { team: 0 },
  giftRewardName: null,
  codePrefix: 'SAGO',
  commissionClawbackDays: 30,
};

// ── Interfaces ────────────────────────────────────────────
export interface IPointBalance {
  totalPoints: number;
  userId: string;
}

export interface IPointSummary {
  totalPoints: number;
  thisMonthPoints: number;
  currentTier: UserTier;
  nextTier: UserTier | null;
  pointsToNextTier: number;
  totalRewards: number;
}
