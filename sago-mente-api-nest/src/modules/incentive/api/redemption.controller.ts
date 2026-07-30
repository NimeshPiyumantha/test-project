/**
 * Ported from redemption.controller.ts + redemption.routes.ts.
 * Base path (frozen): /api/v1/incentives/redemptions
 *
 * Registered BEFORE IncentiveController in the module so these routes are not
 * shadowed by `/incentives/:id`. Declaration order preserved:
 *
 *   POST  /                 authenticated            createRedemption
 *   GET   /                 authenticated            getMyRedemptions
 *   GET   /admin/all        @Roles('admin')          adminListAll
 *   GET   /:id              authenticated            getRedemptionById
 *   PATCH /:id/approve      @Roles('admin')          approveRedemption
 *   PATCH /:id/reject       @Roles('admin')          rejectRedemption
 *   PATCH /:id/process      @Roles('admin')          processRedemption
 */
import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from '../dto/zod-query.pipe';
import { RedemptionService } from '../application/redemption.service';
import { RedemptionStatus } from '../domain/redemption.schema';
import {
  createRedemptionSchema,
  redemptionQuerySchema,
  reviewRedemptionSchema,
  type CreateRedemptionBody,
  type RedemptionQuery,
  type ReviewRedemptionBody,
} from '../dto/redemption.validation';

@Controller('incentives/redemptions')
export class RedemptionController {
  constructor(private readonly service: RedemptionService) {}

  // ── User: create a redemption request ──────────────────
  @Post()
  async createRedemption(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(createRedemptionSchema)) body: CreateRedemptionBody,
  ) {
    const requesterRole =
      (user?.accountType as string | undefined) ??
      (user?.role as string | undefined) ??
      'user';
    const result = await this.service.createRedemption(user.id, requesterRole, body);
    return ApiResponse.created(result, 'Redemption request created');
  }

  // ── User: list own redemptions ─────────────────────────
  @Get()
  async getMyRedemptions(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(redemptionQuerySchema)) query: RedemptionQuery,
  ) {
    const { page, limit, status } = query;
    const result = await this.service.listUserRedemptions(user.id, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      status: status as RedemptionStatus | undefined,
    });
    return ApiResponse.success(result, 'Redemptions fetched');
  }

  // ── Admin: list all redemptions ────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListAll(
    @Query(new ZodQueryPipe(redemptionQuerySchema)) query: RedemptionQuery,
  ) {
    const { page, limit, status } = query;
    const result = await this.service.adminListAllRedemptions({
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      status: status as RedemptionStatus | undefined,
    });
    return ApiResponse.success(result, 'All redemptions fetched');
  }

  // ── User / Admin: get single redemption ────────────────
  @Get(':id')
  async getRedemptionById(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const record = await this.service.getRedemptionById(id, user.id, user.role as string);
    return ApiResponse.success(record, 'Redemption fetched');
  }

  // ── Admin: approve ─────────────────────────────────────
  @Roles('admin')
  @Patch(':id/approve')
  async approveRedemption(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(reviewRedemptionSchema)) body: ReviewRedemptionBody,
  ) {
    const result = await this.service.approveRedemption(id, user.id, body.adminNotes);
    return ApiResponse.success(result, 'Redemption approved');
  }

  // ── Admin: reject ──────────────────────────────────────
  @Roles('admin')
  @Patch(':id/reject')
  async rejectRedemption(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(reviewRedemptionSchema)) body: ReviewRedemptionBody,
  ) {
    const result = await this.service.rejectRedemption(id, user.id, body.adminNotes);
    return ApiResponse.success(result, 'Redemption rejected, points refunded');
  }

  // ── Admin: process ─────────────────────────────────────
  @Roles('admin')
  @Patch(':id/process')
  async processRedemption(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const result = await this.service.processRedemption(id, user.id);
    return ApiResponse.success(result, 'Redemption processed');
  }
}
