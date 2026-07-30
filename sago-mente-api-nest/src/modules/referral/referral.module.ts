import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserModule } from '../user/user.module';
import { ProviderModule } from '../provider/provider.module';
import { NotificationModule } from '../notification/notification.module';
import { REFERRAL_MODEL, ReferralSchema } from './domain/referral.schema';
import {
  REFERRAL_CODE_MODEL,
  ReferralCodeSchema,
} from './domain/referral-code.schema';
import {
  REFERRAL_REWARD_MODEL,
  ReferralRewardSchema,
} from './domain/referral-reward.schema';
import { COMMISSION_MODEL, CommissionSchema } from './domain/commission.schema';
import {
  MARKETING_MEMBER_MODEL,
  MarketingMemberSchema,
} from './domain/marketing-member.schema';
import { IncentiveSeamService } from './application/incentive.seam';
import { AdminAuditSeamService } from './application/admin-audit.seam';
import { ReferralCodeService } from './application/referral-code.service';
import { ReferralService } from './application/referral.service';
import { ReferralAdminService } from './application/referral-admin.service';
import { CommissionService } from './application/commission.service';
import { MarketingMemberService } from './application/marketing-member.service';
import { ReferralController } from './api/referral.controller';

/**
 * The referral programme: self-serve codes, admin campaign/team codes, the
 * referral pipeline + payout/gift ledger, marketing members and the money
 * commission rail. Registers its five models; imports User/Provider (to inject
 * those models for eligibility/qualification checks) and Notification (points-
 * earned events).
 *
 * SEAMS (see application/*.seam.ts + blockers): the not-yet-ported `incentive`
 * module (config + points crediting) and `admin` module (audit log) are bridged
 * via raw-collection seam services. Replace them when those modules land.
 *
 * EXPORTS: ReferralService (onboarding/triggers), CommissionService
 * (payment/booking accrual + clawback) and ReferralCodeService are consumed by
 * other modules once ported.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: REFERRAL_MODEL, schema: ReferralSchema },
      { name: REFERRAL_CODE_MODEL, schema: ReferralCodeSchema },
      { name: REFERRAL_REWARD_MODEL, schema: ReferralRewardSchema },
      { name: COMMISSION_MODEL, schema: CommissionSchema },
      { name: MARKETING_MEMBER_MODEL, schema: MarketingMemberSchema },
    ]),
    UserModule,
    ProviderModule,
    NotificationModule,
  ],
  controllers: [ReferralController],
  providers: [
    IncentiveSeamService,
    AdminAuditSeamService,
    ReferralCodeService,
    ReferralService,
    ReferralAdminService,
    CommissionService,
    MarketingMemberService,
  ],
  exports: [ReferralService, CommissionService, ReferralCodeService],
})
export class ReferralModule {}
