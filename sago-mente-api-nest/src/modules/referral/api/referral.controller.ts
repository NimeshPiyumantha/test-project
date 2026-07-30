/**
 * Ported from referral.controller.ts + referral.routes.ts.
 * Base path (frozen): /referrals   (mounted under the global /api/v1 prefix)
 *
 * Route DECLARATION ORDER is preserved exactly from referral.routes.ts.
 *
 *   POST   /track                                @Public   (trackClickSchema)
 *   GET    /validate-code                        @Public
 *   GET    /me                                   auth
 *   GET    /admin/codes                          @Roles('admin') (listCodesQuerySchema)
 *   POST   /admin/codes                          @Roles('admin') (createCampaignCodeSchema)
 *   PATCH  /admin/codes/:id                      @Roles('admin') (updateCampaignCodeSchema)
 *   PATCH  /admin/codes/:id/status               @Roles('admin') (setCodeStatusSchema)
 *   GET    /admin/overview                       @Roles('admin')
 *   GET    /admin/referrals                      @Roles('admin') (pipelineQuerySchema)
 *   GET    /admin/stats/referrers                @Roles('admin')
 *   GET    /admin/stats/campaigns                @Roles('admin')
 *   GET    /admin/rewards                        @Roles('admin') (ledgerQuerySchema)
 *   PATCH  /admin/rewards/:id/fulfill            @Roles('admin') (rewardActionSchema)
 *   PATCH  /admin/rewards/:id/cancel             @Roles('admin') (rewardActionSchema)
 *   POST   /admin/retry                          @Roles('admin') (retrySchema)
 *   GET    /admin/marketing-members             @Roles('admin')
 *   POST   /admin/marketing-members             @Roles('admin')
 *   GET    /admin/marketing-members/:id         @Roles('admin')
 *   PATCH  /admin/marketing-members/:id         @Roles('admin')
 *   PATCH  /admin/marketing-members/:id/status  @Roles('admin')
 *   GET    /admin/commissions                    @Roles('admin')
 *   PATCH  /admin/commissions/:id/approve        @Roles('admin')
 *   PATCH  /admin/commissions/:id/pay            @Roles('admin')
 *   PATCH  /admin/commissions/:id/reverse        @Roles('admin')
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from './zod-query.pipe';
import { ReferralCodeService } from '../application/referral-code.service';
import { ReferralAdminService } from '../application/referral-admin.service';
import { ReferralService } from '../application/referral.service';
import { CommissionService } from '../application/commission.service';
import { MarketingMemberService } from '../application/marketing-member.service';
import { AdminAuditSeamService } from '../application/admin-audit.seam';
import { ReferralCodeOwnerType } from '../domain/referral-code.schema';
import { MarketingMemberStatus } from '../domain/marketing-member.schema';
import {
  trackClickSchema,
  createCampaignCodeSchema,
  updateCampaignCodeBodySchema,
  setCodeStatusBodySchema,
  rewardActionBodySchema,
  retrySchema,
  listCodesQuerySchema,
  pipelineQuerySchema,
  ledgerQuerySchema,
  type TrackClickBody,
  type CreateCampaignCodeBody,
  type UpdateCampaignCodeBody,
  type SetCodeStatusBody,
  type RewardActionBody,
  type RetryBody,
} from '../dto/referral.validation';

@Controller('referrals')
export class ReferralController {
  constructor(
    private readonly codeService: ReferralCodeService,
    private readonly adminService: ReferralAdminService,
    private readonly referralService: ReferralService,
    private readonly commissionService: CommissionService,
    private readonly marketingService: MarketingMemberService,
    private readonly audit: AdminAuditSeamService,
  ) {}

  private adminContext(req: Request, user: AuthUser) {
    return {
      adminId: user.id,
      adminEmail: user.email,
      ipAddress: req.ip,
    };
  }

  // ── Public: track a referral-link click ───────────────────────────────────
  @Public()
  @Post('track')
  async trackClick(@Body(new ZodBodyPipe(trackClickSchema)) body: TrackClickBody) {
    const tracked = await this.codeService.trackReferralCodeClick(String(body.code));
    return ApiResponse.success({ tracked });
  }

  // ── Public: live-validate a referral code (for onboarding UX) ─────────────
  @Public()
  @Get('validate-code')
  async validateCode(@Query('code') codeQuery?: string) {
    const code = String(codeQuery ?? '').trim();
    if (!code) {
      return ApiResponse.success({ valid: false });
    }
    const resolved = await this.codeService.resolveActiveReferralCode(code);
    return ApiResponse.success({ valid: !!resolved, ownerType: resolved?.ownerType ?? null });
  }

  // ── Self-serve: my referral code + link + stats ───────────────────────────
  @Get('me')
  async getMyReferral(@CurrentUser() user: AuthUser) {
    const userId = user.id;
    const accountType =
      (user as { accountType?: string }).accountType === 'provider'
        ? ReferralCodeOwnerType.PROVIDER
        : ReferralCodeOwnerType.USER;

    const code = await this.codeService.ensureReferralCodeForAccount(userId, accountType);

    return ApiResponse.success({
      code: code.code,
      link: this.codeService.buildReferralLink(code.code),
      ownerType: code.ownerType,
      status: code.status,
      stats: {
        clicks: code.clicks,
        signups: code.signups,
        qualified: code.qualified,
        rewarded: code.rewarded,
      },
    });
  }

  // ── Admin: referral code management ───────────────────────────────────────
  @Roles('admin')
  @Get('admin/codes')
  async listCodes(@Query(new ZodQueryPipe(listCodesQuerySchema)) query: Record<string, unknown>) {
    const { docs, total, page, limit } = await this.codeService.listReferralCodes(query);
    return ApiResponse.paginated({ docs, total, page, limit });
  }

  @Roles('admin')
  @Post('admin/codes')
  async createCode(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(createCampaignCodeSchema)) body: CreateCampaignCodeBody,
  ) {
    const ctx = this.adminContext(req, user);
    const code = await this.codeService.createCampaignCode(body, ctx.adminId);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral_code.create',
      module: 'referral',
      targetId: String(code._id),
      targetType: 'ReferralCode',
      details: { code: code.code, ownerType: code.ownerType, label: code.label },
    });

    return ApiResponse.created(code, 'Referral code created');
  }

  @Roles('admin')
  @Patch('admin/codes/:id')
  async updateCode(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateCampaignCodeBodySchema)) body: UpdateCampaignCodeBody,
  ) {
    const ctx = this.adminContext(req, user);
    const code = await this.codeService.updateReferralCode(String(id), body);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral_code.update',
      module: 'referral',
      targetId: String(code._id),
      targetType: 'ReferralCode',
      details: { code: code.code },
    });

    return ApiResponse.success(code, 'Referral code updated');
  }

  @Roles('admin')
  @Patch('admin/codes/:id/status')
  async setCodeStatus(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(setCodeStatusBodySchema)) body: SetCodeStatusBody,
  ) {
    const ctx = this.adminContext(req, user);
    const code = await this.codeService.setReferralCodeStatus(String(id), body.status);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral_code.status',
      module: 'referral',
      targetId: String(code._id),
      targetType: 'ReferralCode',
      details: { code: code.code, status: code.status },
    });

    return ApiResponse.success(code, 'Referral code status updated');
  }

  // ── Admin: tracking / stats ───────────────────────────────────────────────
  @Roles('admin')
  @Get('admin/overview')
  async getOverview() {
    const stats = await this.adminService.getReferralOverviewStats();
    return ApiResponse.success(stats);
  }

  @Roles('admin')
  @Get('admin/referrals')
  async getPipeline(@Query(new ZodQueryPipe(pipelineQuerySchema)) query: Record<string, unknown>) {
    const { docs, total, page, limit } = await this.adminService.listReferralPipeline(query);
    return ApiResponse.paginated({ docs, total, page, limit });
  }

  @Roles('admin')
  @Get('admin/stats/referrers')
  async getReferrerStats(@Query('limit') limitQuery?: string) {
    const limit = limitQuery ? Number(limitQuery) : undefined;
    const data = await this.adminService.getPerReferrerStats(limit);
    return ApiResponse.success(data);
  }

  @Roles('admin')
  @Get('admin/stats/campaigns')
  async getCampaignStats(@Query('limit') limitQuery?: string) {
    const limit = limitQuery ? Number(limitQuery) : undefined;
    const data = await this.adminService.getCampaignPerformance(limit);
    return ApiResponse.success(data);
  }

  // ── Admin: payout / gift ledger ───────────────────────────────────────────
  @Roles('admin')
  @Get('admin/rewards')
  async getLedger(@Query(new ZodQueryPipe(ledgerQuerySchema)) query: Record<string, unknown>) {
    const { docs, total, page, limit } = await this.adminService.listReferralRewardsLedger(query);
    return ApiResponse.paginated({ docs, total, page, limit });
  }

  @Roles('admin')
  @Patch('admin/rewards/:id/fulfill')
  async fulfillReward(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(rewardActionBodySchema)) body: RewardActionBody,
  ) {
    const ctx = this.adminContext(req, user);
    const reward = await this.adminService.fulfillReferralReward(String(id), ctx.adminId, body.notes);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral_reward.fulfill',
      module: 'referral',
      targetId: String(reward._id),
      targetType: 'ReferralReward',
      details: {
        kind: reward.kind,
        giftRewardName: reward.giftRewardName,
        points: reward.points,
      },
    });

    return ApiResponse.success(reward, 'Referral reward fulfilled');
  }

  @Roles('admin')
  @Patch('admin/rewards/:id/cancel')
  async cancelReward(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(rewardActionBodySchema)) body: RewardActionBody,
  ) {
    const ctx = this.adminContext(req, user);
    const reward = await this.adminService.cancelReferralReward(String(id), ctx.adminId, body.notes);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral_reward.cancel',
      module: 'referral',
      targetId: String(reward._id),
      targetType: 'ReferralReward',
      details: { kind: reward.kind },
    });

    return ApiResponse.success(reward, 'Referral reward cancelled');
  }

  // ── Admin: manually retry pending referral rewards ────────────────────────
  @Roles('admin')
  @Post('admin/retry')
  async retryPending(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(retrySchema)) body: RetryBody,
  ) {
    const ctx = this.adminContext(req, user);
    const limit = body.limit ? Number(body.limit) : undefined;
    const result = await this.referralService.retryPendingReferralRewards(limit);

    await this.audit.logAdminAction({
      ...ctx,
      action: 'referral.retry',
      module: 'referral',
      details: result,
    });

    return ApiResponse.success(result, 'Referral retry completed');
  }

  // ── Admin: Marketing members ──────────────────────────────────────────────
  @Roles('admin')
  @Get('admin/marketing-members')
  async listMarketingMembers(@Query() query: Record<string, unknown>) {
    const result = await this.marketingService.listMarketingMembers({
      status: query.status ? String(query.status) : undefined,
      search: query.search ? String(query.search) : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  @Roles('admin')
  @Post('admin/marketing-members')
  async createMarketingMember(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const member = await this.marketingService.createMarketingMember(body as never, ctx.adminId);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.member.create',
      module: 'referral',
      targetId: String(member._id),
    });
    return ApiResponse.created(member, 'Marketing member created');
  }

  @Roles('admin')
  @Get('admin/marketing-members/:id')
  async getMarketingMember(@Param('id') id: string): Promise<any> {
    const member = await this.marketingService.getMarketingMemberWithSummary(id);
    return ApiResponse.success(member);
  }

  @Roles('admin')
  @Patch('admin/marketing-members/:id')
  async updateMarketingMember(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const member = await this.marketingService.updateMarketingMember(id, body as never);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.member.update',
      module: 'referral',
      targetId: String(id),
    });
    return ApiResponse.success(member, 'Marketing member updated');
  }

  @Roles('admin')
  @Patch('admin/marketing-members/:id/status')
  async setMarketingMemberStatus(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const member = await this.marketingService.setMarketingMemberStatus(
      id,
      body.status as MarketingMemberStatus,
    );
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.member.status',
      module: 'referral',
      targetId: String(id),
      details: { status: body.status },
    });
    return ApiResponse.success(member, 'Marketing member status updated');
  }

  // ── Admin: Commissions (money ledger) ─────────────────────────────────────
  @Roles('admin')
  @Get('admin/commissions')
  async listCommissions(@Query() query: Record<string, unknown>) {
    const result = await this.commissionService.listCommissions({
      status: query.status ? String(query.status) : undefined,
      marketingMemberId: query.marketingMemberId ? String(query.marketingMemberId) : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  @Roles('admin')
  @Patch('admin/commissions/:id/approve')
  async approveCommission(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const ctx = this.adminContext(req, user);
    const c = await this.commissionService.approveCommission(id, ctx.adminId);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'commission.approve',
      module: 'referral',
      targetId: String(id),
    });
    return ApiResponse.success(c, 'Commission approved');
  }

  @Roles('admin')
  @Patch('admin/commissions/:id/pay')
  async payCommission(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const c = await this.commissionService.payCommission(
      id,
      ctx.adminId,
      body.payoutReference as string,
    );
    await this.audit.logAdminAction({
      ...ctx,
      action: 'commission.pay',
      module: 'referral',
      targetId: String(id),
      details: { payoutReference: body.payoutReference },
    });
    return ApiResponse.success(c, 'Commission marked paid');
  }

  @Roles('admin')
  @Patch('admin/commissions/:id/reverse')
  async reverseCommission(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const c = await this.commissionService.reverseCommission(id, body.reason as string);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'commission.reverse',
      module: 'referral',
      targetId: String(id),
      details: { reason: body.reason },
    });
    return ApiResponse.success(c, 'Commission reversed');
  }
}
