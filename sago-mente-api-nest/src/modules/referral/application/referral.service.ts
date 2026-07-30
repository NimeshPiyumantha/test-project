/**
 * Ported from `sago-mente-backend/src/modules/referral/referral.service.ts`.
 * Logic copied verbatim. Seams:
 *   - `ApiError`→`ApiException`
 *   - module-global mongoose models → injected models (Referral, ReferralCode,
 *     ReferralReward, UserProfile, Provider)
 *   - `mongoose.connection` (sessions + `authDb()` raw `user` collection) →
 *     injected `Connection`
 *   - the incentive module (ensureBalanceSnapshot / applyPointsDelta /
 *     IncentivePoint.create + config lookups) → `IncentiveSeamService`
 *   - `resolveActiveReferralCode` / `incrementReferralCodeCounter` →
 *     `ReferralCodeService`
 *   - `publishNotification` → `NotificationPublisherService`
 *   - `logger` → Nest `Logger`
 *
 * This service is EXPORTED: the onboarding (user/provider), incentive-trigger and
 * payment modules call `linkReferralFromOnboarding`, `validateReferralCandidate`,
 * `assertReferralLocked`, `processReferralQualification`,
 * `recoverReferralQualificationForAuthenticatedAccount` and
 * `retryPendingReferralRewards` once they port.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  USER_PROFILE_MODEL,
  AccountStatus,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  PROVIDER_MODEL,
  ProviderStatus,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  REFERRAL_MODEL,
  ReferralStatus,
  type IReferral,
  type ReferralAccountType,
  type ReferralReferrerType,
  type ReferralDocument,
} from '../domain/referral.schema';
import {
  REFERRAL_CODE_MODEL,
  ReferralCodeOwnerType,
  type IReferralRewardOverride,
  type ReferralCodeDocument,
} from '../domain/referral-code.schema';
import {
  REFERRAL_REWARD_MODEL,
  ReferralRewardKind,
  ReferralRewardStatus,
  type ReferralRewardDocument,
} from '../domain/referral-reward.schema';
import { ReferralCodeService } from './referral-code.service';
import {
  IncentiveSeamService,
  PointActionType,
  type IReferralProgramConfig,
} from './incentive.seam';

const INVALID_REFERRAL_MESSAGE = 'This referral email is invalid or cannot be used.';
const REFERRAL_LOCK_MESSAGE = 'Referral email can only be entered during onboarding.';

type AuthUserRecord = {
  _id: Types.ObjectId | string;
  email?: string | null;
  emailVerified?: boolean;
  banned?: boolean;
  role?: string | null;
  accountType?: string | null;
};

type EligibleAccount = {
  userId: string;
  accountType: ReferralAccountType;
};

export type ReferralQualificationSource =
  | 'user_profile_created'
  | 'user_email_verified'
  | 'provider_approved';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeUserId(userId: string): string {
  return String(userId).trim();
}

function toBetterAuthId(userId: string): Types.ObjectId | string {
  return Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();
  return (
    message.includes(
      'transaction numbers are only allowed on a replica set member or mongos',
    ) ||
    message.includes('transaction not supported') ||
    message.includes('replica set')
  );
}

interface ReferralRewardPlan {
  points: number;
  giftRewardName: string | null;
}

@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(REFERRAL_MODEL)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(REFERRAL_CODE_MODEL)
    private readonly referralCodeModel: Model<ReferralCodeDocument>,
    @InjectModel(REFERRAL_REWARD_MODEL)
    private readonly referralRewardModel: Model<ReferralRewardDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userProfileModel: Model<UserProfileDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    private readonly referralCodeService: ReferralCodeService,
    private readonly incentive: IncentiveSeamService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  private authDb() {
    return this.connection.db!;
  }

  private referralIdempotencyKey(referrerUserId: string, referredUserId: string): string {
    return `${PointActionType.REFERRAL_BONUS}:${normalizeUserId(referrerUserId)}:${normalizeUserId(referredUserId)}`;
  }

  private async runWithOptionalTransaction(
    operation: (session?: ClientSession) => Promise<void>,
  ): Promise<void> {
    const session = await this.connection.startSession();

    try {
      try {
        await session.withTransaction(async () => {
          await operation(session);
        });
      } catch (error) {
        if (!isTransactionUnsupportedError(error)) {
          throw error;
        }

        this.logger.warn(
          'MongoDB transactions are unavailable; falling back to non-transactional referral reward flow',
        );

        return await operation();
      }
    } finally {
      await session.endSession();
    }
  }

  private async findAuthUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const normalizedEmail = normalizeEmail(email);
    return this.authDb()
      .collection('user')
      .findOne<AuthUserRecord>(
        { email: normalizedEmail },
        {
          projection: {
            _id: 1,
            email: 1,
            emailVerified: 1,
            banned: 1,
            role: 1,
            accountType: 1,
          },
        },
      );
  }

  private async findAuthUserById(userId: string): Promise<AuthUserRecord | null> {
    return this.authDb()
      .collection('user')
      .findOne<AuthUserRecord>(
        { _id: toBetterAuthId(userId) } as Record<string, unknown>,
        {
          projection: {
            _id: 1,
            email: 1,
            emailVerified: 1,
            banned: 1,
            role: 1,
            accountType: 1,
          },
        },
      );
  }

  private async resolveEligibleAccountByAuthUser(
    authUser: AuthUserRecord | null,
  ): Promise<EligibleAccount | null> {
    if (!authUser || authUser.banned === true || authUser.emailVerified !== true) {
      return null;
    }

    const userId = String(authUser._id);
    const accountType = authUser.accountType === 'provider' ? 'provider' : 'user';

    if (accountType === 'provider') {
      const provider = await this.providerModel
        .findOne({
          userId,
          providerStatus: ProviderStatus.APPROVED,
        })
        .select('_id')
        .lean();
      return provider ? { userId, accountType: 'provider' } : null;
    }

    const profile = await this.userProfileModel
      .findOne({
        userId,
        accountStatus: AccountStatus.ACTIVE,
      })
      .select('_id')
      .lean();

    return profile ? { userId, accountType: 'user' } : null;
  }

  private async resolveEligibleReferrerByEmail(
    email: string,
  ): Promise<EligibleAccount | null> {
    const authUser = await this.findAuthUserByEmail(email);
    return this.resolveEligibleAccountByAuthUser(authUser);
  }

  private async resolveCurrentEligibleReferrer(
    userId: string,
  ): Promise<EligibleAccount | null> {
    const authUser = await this.findAuthUserById(userId);
    return this.resolveEligibleAccountByAuthUser(authUser);
  }

  private async referredAccountIsQualified(
    referredUserId: string,
    referredAccountType: ReferralAccountType,
  ): Promise<boolean> {
    if (referredAccountType === 'provider') {
      const provider = await this.providerModel
        .findOne({
          userId: referredUserId,
          providerStatus: ProviderStatus.APPROVED,
        })
        .select('_id')
        .lean();
      return !!provider;
    }

    const profile = await this.userProfileModel
      .findOne({
        userId: referredUserId,
      })
      .select('_id')
      .lean();

    return !!profile;
  }

  private safeReferralError(): ApiException {
    return ApiException.badRequest(INVALID_REFERRAL_MESSAGE);
  }

  private fallbackQualificationSource(
    accountType: ReferralAccountType,
  ): ReferralQualificationSource {
    return accountType === 'provider' ? 'provider_approved' : 'user_email_verified';
  }

  private async getReferralByReferredUserId(
    referredUserId: string,
  ): Promise<ReferralDocument | null> {
    return this.referralModel
      .findOne({
        referredUserId: normalizeUserId(referredUserId),
      })
      .exec();
  }

  async validateReferralCandidate(
    introducerEmail: string | null | undefined,
    submitterEmail: string,
  ): Promise<void> {
    if (!introducerEmail) return;

    const normalizedReferral = normalizeEmail(introducerEmail);
    if (!normalizedReferral) return;

    if (normalizedReferral === normalizeEmail(submitterEmail)) {
      throw ApiException.badRequest(INVALID_REFERRAL_MESSAGE);
    }

    const referrer = await this.resolveEligibleReferrerByEmail(normalizedReferral);
    if (!referrer) {
      throw this.safeReferralError();
    }
  }

  async assertReferralLocked(
    existingIntroducerEmail: string | null | undefined,
    nextIntroducerEmail: string | null | undefined,
  ): Promise<void> {
    if (nextIntroducerEmail === undefined) {
      return;
    }

    const current = existingIntroducerEmail ? normalizeEmail(existingIntroducerEmail) : null;
    const next = nextIntroducerEmail ? normalizeEmail(nextIntroducerEmail) : null;

    if (current === next) {
      return;
    }

    throw ApiException.conflict(REFERRAL_LOCK_MESSAGE);
  }

  async linkReferralForReferredAccount(
    referredUserId: string,
    referredAccountType: ReferralAccountType,
    submitterEmail: string,
    introducerEmail: string | null | undefined,
    session?: ClientSession,
  ): Promise<ReferralDocument | null> {
    if (!introducerEmail) return null;

    const normalizedReferredUserId = normalizeUserId(referredUserId);
    const normalizedReferralEmail = normalizeEmail(introducerEmail);

    if (!normalizedReferralEmail || normalizedReferralEmail === normalizeEmail(submitterEmail)) {
      throw this.safeReferralError();
    }

    const referrer = await this.resolveEligibleReferrerByEmail(normalizedReferralEmail);
    if (!referrer) {
      throw this.safeReferralError();
    }

    if (normalizeUserId(referrer.userId) === normalizedReferredUserId) {
      throw this.safeReferralError();
    }

    try {
      const [referral] = await this.referralModel.create(
        [
          {
            referrerUserId: normalizeUserId(referrer.userId),
            referrerAccountType: referrer.accountType,
            referredUserId: normalizedReferredUserId,
            referredAccountType,
            status: ReferralStatus.LINKED,
            idempotencyKey: this.referralIdempotencyKey(
              referrer.userId,
              normalizedReferredUserId,
            ),
          },
        ],
        session ? { session } : undefined,
      );

      return referral as ReferralDocument;
    } catch (error) {
      const duplicateError =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;

      if (!duplicateError) {
        throw error;
      }

      const existingQuery = this.referralModel.findOne({
        referredUserId: normalizedReferredUserId,
      });
      if (session) {
        existingQuery.session(session);
      }
      const existing = await existingQuery.exec();
      if (
        existing &&
        normalizeUserId(existing.referrerUserId as string) === normalizeUserId(referrer.userId)
      ) {
        return existing;
      }

      throw ApiException.conflict(REFERRAL_LOCK_MESSAGE);
    }
  }

  private referralCodeIdempotencyKey(
    code: ReferralCodeDocument,
    referredUserId: string,
  ): string {
    const ownerKey = code.ownerUserId
      ? normalizeUserId(code.ownerUserId)
      : `team:${String(code._id)}`;
    return `${PointActionType.REFERRAL_BONUS}:${ownerKey}:${normalizeUserId(referredUserId)}`;
  }

  private referrerTypeForCode(code: ReferralCodeDocument): ReferralReferrerType {
    if (code.ownerType === ReferralCodeOwnerType.PROVIDER) return 'provider';
    if (code.ownerType === ReferralCodeOwnerType.USER) return 'user';
    return 'team';
  }

  /**
   * Links a referral from a referral code/link captured at onboarding. For
   * account-owned codes the owner becomes the referrer; for standalone team /
   * campaign codes the referral is tracked with a "team" referrer (no account).
   * Idempotent on the referred account (unique referredUserId).
   */
  async linkReferralByCode(
    referredUserId: string,
    referredAccountType: ReferralAccountType,
    referralCode: string | null | undefined,
    session?: ClientSession,
  ): Promise<ReferralDocument | null> {
    if (!referralCode) return null;

    const normalizedReferredUserId = normalizeUserId(referredUserId);
    const code = await this.referralCodeService.resolveActiveReferralCode(referralCode);
    if (!code) {
      // Unknown/disabled codes are silently ignored so onboarding never breaks.
      this.logger.log(
        `Ignoring unknown/inactive referral code at onboarding (referralCode=${referralCode})`,
      );
      return null;
    }

    if (code.ownerUserId && normalizeUserId(code.ownerUserId) === normalizedReferredUserId) {
      throw this.safeReferralError();
    }

    const referrerAccountType = this.referrerTypeForCode(code);

    try {
      const [referral] = await this.referralModel.create(
        [
          {
            referrerUserId: code.ownerUserId ? normalizeUserId(code.ownerUserId) : null,
            referrerAccountType,
            referredUserId: normalizedReferredUserId,
            referredAccountType,
            status: ReferralStatus.LINKED,
            linkSource: 'code',
            referralCode: code.code,
            referralCodeId: code._id as Types.ObjectId,
            idempotencyKey: this.referralCodeIdempotencyKey(code, normalizedReferredUserId),
          },
        ],
        session ? { session } : undefined,
      );

      await this.referralCodeService.incrementReferralCodeCounter(
        code._id as Types.ObjectId,
        'signups',
        1,
        session,
      );

      return referral as ReferralDocument;
    } catch (error) {
      const duplicateError =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;

      if (!duplicateError) {
        throw error;
      }

      // Already linked (by email or another code) — keep the first attribution.
      const existingQuery = this.referralModel.findOne({
        referredUserId: normalizedReferredUserId,
      });
      if (session) existingQuery.session(session);
      const existing = await existingQuery.exec();
      if (existing) return existing;

      throw ApiException.conflict(REFERRAL_LOCK_MESSAGE);
    }
  }

  /**
   * Single onboarding entry point. A referral CODE takes precedence over an
   * introducer EMAIL when both are supplied.
   */
  async linkReferralFromOnboarding(
    referredUserId: string,
    referredAccountType: ReferralAccountType,
    submitterEmail: string,
    options: { introducerEmail?: string | null; referralCode?: string | null },
    session?: ClientSession,
  ): Promise<ReferralDocument | null> {
    if (options.referralCode) {
      return this.linkReferralByCode(
        referredUserId,
        referredAccountType,
        options.referralCode,
        session,
      );
    }
    return this.linkReferralForReferredAccount(
      referredUserId,
      referredAccountType,
      submitterEmail,
      options.introducerEmail,
      session,
    );
  }

  private async markReferralOutcome(
    referralId: string,
    status: ReferralStatus,
    fields: Partial<{
      qualificationSource: string;
      qualifiedAt: Date;
      rewardedAt: Date | null;
      awardedPoints: number | null;
      finalizedReason: string | null;
      lastError: string | null;
      referrerAccountType: ReferralReferrerType;
    }>,
  ): Promise<void> {
    await this.referralModel
      .findByIdAndUpdate(referralId, {
        $set: {
          status,
          ...fields,
        },
      })
      .exec();
  }

  /**
   * Computes the reward owed for a qualified referral from the global referral
   * config, overlaid with any per-code reward override. Points are keyed by the
   * referrer type (user / provider / team).
   */
  private async resolveReferralRewardPlan(
    referral: ReferralDocument,
    referrerType: ReferralReferrerType,
  ): Promise<ReferralRewardPlan> {
    const config: IReferralProgramConfig = await this.incentive.getReferralProgramConfig();

    if (!config.enabled) {
      return { points: 0, giftRewardName: null };
    }

    // Marketing/team referrers are paid on the COMMISSION rail (money), accrued on
    // the referred account's first payment (see commission.service) — never on the
    // points rail. Only user/provider referrers earn incentive points here.
    if (referrerType === 'team') {
      return { points: 0, giftRewardName: null };
    }

    let override: IReferralRewardOverride | null = null;
    if (referral.referralCodeId) {
      const codeDoc = await this.referralCodeModel
        .findById(referral.referralCodeId)
        .select('rewardOverride')
        .lean<{ rewardOverride: IReferralRewardOverride | null } | null>();
      override = codeDoc?.rewardOverride ?? null;
    }

    // User & provider referral points come from POINT_RULES.REFERRAL_BONUS (the
    // long-standing, admin-editable source). (Team referrers returned early above —
    // they're paid on the commission rail, not points.)
    const rule = await this.incentive.getPointRule(PointActionType.REFERRAL_BONUS);
    const basePoints =
      referrerType === 'provider' ? Number(rule?.provider ?? 0) : Number(rule?.user ?? 0);

    const wantsPoints = config.rewardKind === 'points' || config.rewardKind === 'both';
    const wantsGift = config.rewardKind === 'gift' || config.rewardKind === 'both';

    const resolvedPoints =
      override?.points != null ? Number(override.points) : Number(basePoints);
    const points =
      wantsPoints && Number.isFinite(resolvedPoints) && resolvedPoints > 0 ? resolvedPoints : 0;

    const giftRewardName = wantsGift
      ? (override?.giftRewardName ?? config.giftRewardName) || null
      : null;

    return { points, giftRewardName };
  }

  /** Idempotently records a referral payout in the company-side ledger. */
  private async recordReferralReward(args: {
    referral: ReferralDocument;
    referrerType: ReferralReferrerType;
    referrerUserId: string | null;
    kind: ReferralRewardKind;
    status: ReferralRewardStatus;
    points?: number | null;
    incentivePointId?: Types.ObjectId | null;
    giftRewardName?: string | null;
  }): Promise<void> {
    const idempotencyKey = `${String(args.referral._id)}:${args.kind}`;
    try {
      await this.referralRewardModel.create({
        referralId: args.referral._id,
        referralCode: args.referral.referralCode ?? null,
        beneficiaryUserId: args.referrerUserId,
        beneficiaryType: args.referrerType as unknown as ReferralCodeOwnerType,
        kind: args.kind,
        status: args.status,
        points: args.points ?? null,
        incentivePointId: args.incentivePointId ?? null,
        giftRewardName: args.giftRewardName ?? null,
        idempotencyKey,
      });
    } catch (error) {
      const duplicate =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;
      if (!duplicate) throw error;
    }
  }

  async processReferralQualification(
    referredUserId: string,
    qualificationSource: ReferralQualificationSource,
  ): Promise<void> {
    const normalizedReferredUserId = normalizeUserId(referredUserId);
    const referral = await this.getReferralByReferredUserId(normalizedReferredUserId);

    if (!referral) return;
    if (
      referral.status === ReferralStatus.REWARDED ||
      referral.status === ReferralStatus.QUALIFIED_NO_REWARD
    ) {
      return;
    }

    const referredAuthUser = await this.findAuthUserById(normalizedReferredUserId);
    if (!referredAuthUser || referredAuthUser.emailVerified !== true) {
      return;
    }
    if (
      !(await this.referredAccountIsQualified(
        normalizedReferredUserId,
        referral.referredAccountType,
      ))
    ) {
      return;
    }

    const isTeamReferral = referral.referrerAccountType === 'team';

    // Resolve the paying referrer. Account referrals must still have an eligible
    // referrer; team/campaign codes have no account and always "qualify".
    let referrerType: ReferralReferrerType;
    let referrerUserId: string | null;
    if (isTeamReferral) {
      referrerType = 'team';
      referrerUserId = null;
    } else {
      const currentReferrer = await this.resolveCurrentEligibleReferrer(
        referral.referrerUserId as string,
      );
      if (!currentReferrer) {
        await this.markReferralOutcome(referral.id, ReferralStatus.QUALIFIED_NO_REWARD, {
          qualificationSource,
          qualifiedAt: referral.qualifiedAt ?? new Date(),
          rewardedAt: null,
          awardedPoints: 0,
          finalizedReason: 'referrer_ineligible',
          lastError: null,
        });
        await this.referralCodeService.incrementReferralCodeCounter(
          referral.referralCodeId,
          'qualified',
        );
        return;
      }
      referrerType = currentReferrer.accountType;
      referrerUserId = currentReferrer.userId;
    }

    let plan: ReferralRewardPlan;
    try {
      plan = await this.resolveReferralRewardPlan(referral, referrerType);
    } catch (error) {
      const safeMessage =
        error instanceof Error ? error.message.slice(0, 200) : 'Referral config lookup failed';
      await this.referralModel
        .findByIdAndUpdate(referral._id, {
          $set: {
            status: ReferralStatus.PENDING_RETRY,
            qualificationSource,
            qualifiedAt: referral.qualifiedAt ?? new Date(),
            referrerAccountType: referrerType,
            lastError: safeMessage,
          },
        })
        .exec();
      throw error;
    }

    const hasReward = plan.points > 0 || !!plan.giftRewardName;
    if (!hasReward) {
      await this.markReferralOutcome(referral.id, ReferralStatus.QUALIFIED_NO_REWARD, {
        qualificationSource,
        qualifiedAt: referral.qualifiedAt ?? new Date(),
        rewardedAt: null,
        awardedPoints: 0,
        finalizedReason: 'rule_disabled',
        lastError: null,
        referrerAccountType: referrerType,
      });
      await this.referralCodeService.incrementReferralCodeCounter(
        referral.referralCodeId,
        'qualified',
      );
      return;
    }

    const lock = await this.referralModel
      .findOneAndUpdate(
        {
          _id: referral._id,
          status: { $in: [ReferralStatus.LINKED, ReferralStatus.PENDING_RETRY] },
        },
        {
          $set: {
            status: ReferralStatus.REWARD_PROCESSING,
            qualificationSource,
            qualifiedAt: referral.qualifiedAt ?? new Date(),
            lastError: null,
            referrerAccountType: referrerType,
          },
        },
        { new: true },
      )
      .exec();

    if (!lock) {
      return;
    }

    try {
      // Credit incentive points to account referrers (team codes have no balance).
      const creditPoints = !!referrerUserId && plan.points > 0;

      if (creditPoints) {
        let createdPointId: Types.ObjectId | null = null;
        await this.runWithOptionalTransaction(async (session) => {
          await this.incentive.ensureBalanceSnapshot(referrerUserId as string, session);

          const createdPointObjectId = await this.incentive.createReferralIncentivePoint(
            {
              userId: referrerUserId as string,
              points: plan.points,
              type: PointActionType.REFERRAL_BONUS,
              description: 'Referral onboarding completed',
            },
            session,
          );
          createdPointId = createdPointObjectId;

          try {
            await this.incentive.applyPointsDelta(referrerUserId as string, plan.points, session);

            const updatedReferral = await this.referralModel
              .findOneAndUpdate(
                { _id: lock._id, status: ReferralStatus.REWARD_PROCESSING },
                {
                  $set: {
                    status: ReferralStatus.REWARDED,
                    rewardedAt: new Date(),
                    awardedPoints: plan.points,
                    finalizedReason: null,
                    lastError: null,
                  },
                },
                { new: true, session },
              )
              .exec();

            if (!updatedReferral) {
              throw ApiException.conflict('Referral reward was already finalized');
            }
          } catch (error) {
            if (!session) {
              await Promise.all([
                this.incentive.deleteIncentivePoint(createdPointObjectId),
                this.incentive.applyPointsDelta(referrerUserId as string, -plan.points),
              ]);
            }
            throw error;
          }
        });

        await this.recordReferralReward({
          referral: lock,
          referrerType,
          referrerUserId,
          kind: ReferralRewardKind.POINTS,
          status: ReferralRewardStatus.GRANTED,
          points: plan.points,
          incentivePointId: createdPointId,
        });

        this.notifications.publishNotification({
          type: NotificationEvent.POINTS_EARNED,
          recipientId: referrerUserId as string,
          data: {
            points: plan.points,
            type: PointActionType.REFERRAL_BONUS,
            description: 'Referral onboarding completed',
          },
          idempotencyKey: `points-earned:referral:${lock._id}`,
        });
      } else {
        // No balance to credit (team referral, or gift-only payout). Finalize the
        // referral directly; any owed points are logged as a pending company payout.
        const updatedReferral = await this.referralModel
          .findOneAndUpdate(
            { _id: lock._id, status: ReferralStatus.REWARD_PROCESSING },
            {
              $set: {
                status: ReferralStatus.REWARDED,
                rewardedAt: new Date(),
                awardedPoints: 0,
                finalizedReason: isTeamReferral && plan.points > 0 ? 'team_manual_payout' : null,
                lastError: null,
              },
            },
            { new: true },
          )
          .exec();

        if (!updatedReferral) {
          throw ApiException.conflict('Referral reward was already finalized');
        }

        if (plan.points > 0) {
          await this.recordReferralReward({
            referral: lock,
            referrerType,
            referrerUserId,
            kind: ReferralRewardKind.POINTS,
            status: ReferralRewardStatus.PENDING,
            points: plan.points,
          });
        }
      }

      // Gifts are recorded as pending company-side fulfillment for every referrer
      // type; an admin (or a later auto-fulfillment hook) marks them fulfilled.
      if (plan.giftRewardName) {
        await this.recordReferralReward({
          referral: lock,
          referrerType,
          referrerUserId,
          kind: ReferralRewardKind.GIFT,
          status: ReferralRewardStatus.PENDING,
          giftRewardName: plan.giftRewardName,
        });
      }

      await this.referralCodeService.incrementReferralCodeCounter(
        referral.referralCodeId,
        'qualified',
      );
      await this.referralCodeService.incrementReferralCodeCounter(
        referral.referralCodeId,
        'rewarded',
      );

      this.logger.log(
        `Referral reward finalized (referredUserId=${normalizedReferredUserId}, referrerUserId=${String(
          referrerUserId,
        )}, referrerType=${referrerType}, qualificationSource=${qualificationSource}, points=${
          creditPoints ? plan.points : 0
        }, gift=${String(plan.giftRewardName)})`,
      );
    } catch (error) {
      const safeMessage =
        error instanceof Error ? error.message.slice(0, 200) : 'Referral award failed';

      await this.referralModel
        .findByIdAndUpdate(lock._id, {
          $set: {
            status: ReferralStatus.PENDING_RETRY,
            qualificationSource,
            lastError: safeMessage,
          },
        })
        .exec();

      throw error;
    }
  }

  async recoverReferralQualificationForAuthenticatedAccount(
    referredUserId: string,
  ): Promise<void> {
    const referral = await this.getReferralByReferredUserId(referredUserId);
    if (!referral) {
      return;
    }

    await this.processReferralQualification(
      referral.referredUserId,
      this.fallbackQualificationSource(referral.referredAccountType),
    );
  }

  async retryPendingReferralRewards(limit = 25): Promise<{
    attempted: number;
    rewarded: number;
    qualifiedNoReward: number;
    stillPending: number;
    failed: number;
  }> {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const pending = await this.referralModel
      .find({
        status: ReferralStatus.PENDING_RETRY,
      })
      .sort({ updatedAt: 1, createdAt: 1 })
      .limit(safeLimit)
      .lean<IReferral[]>()
      .exec();

    let rewarded = 0;
    let qualifiedNoReward = 0;
    let stillPending = 0;
    let failed = 0;

    for (const referral of pending) {
      const source =
        referral.qualificationSource === 'user_profile_created' ||
        referral.qualificationSource === 'user_email_verified' ||
        referral.qualificationSource === 'provider_approved'
          ? referral.qualificationSource
          : this.fallbackQualificationSource(referral.referredAccountType);

      try {
        await this.processReferralQualification(referral.referredUserId, source);
      } catch (error) {
        failed += 1;
        this.logger.error(
          `Referral retry failed (referredUserId=${referral.referredUserId}, source=${source})`,
          error instanceof Error ? error.stack : undefined,
        );
      }

      const latest = await this.referralModel
        .findOne({ referredUserId: referral.referredUserId })
        .lean<IReferral | null>()
        .exec();

      if (!latest) {
        continue;
      }

      if (latest.status === ReferralStatus.REWARDED) {
        rewarded += 1;
        continue;
      }

      if (latest.status === ReferralStatus.QUALIFIED_NO_REWARD) {
        qualifiedNoReward += 1;
        continue;
      }

      if (latest.status === ReferralStatus.PENDING_RETRY) {
        stillPending += 1;
      }
    }

    return {
      attempted: pending.length,
      rewarded,
      qualifiedNoReward,
      stillPending,
      failed,
    };
  }
}
