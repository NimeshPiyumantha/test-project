/**
 * Ported from incentive.controller.ts + incentive.routes.ts.
 * Base path (frozen): /api/v1/incentives
 *
 * Route declaration order is preserved exactly (the redemptions sub-controller
 * is registered first in the module so `/incentives/redemptions` is not
 * shadowed by `/incentives/:id`; within this controller the literal
 * `config` / `admin/*` / `balance` / `summary` / `history` routes precede `:id`).
 *
 *   GET   /config            authenticated
 *   GET   /admin/config      @Roles('admin')          ┐ same handler (getConfig)
 *   PUT   /config            @Roles('admin')          ┐
 *   PATCH /config            @Roles('admin')          ├ same handler (updateConfig)
 *   PUT   /admin/config      @Roles('admin')          │
 *   PATCH /admin/config      @Roles('admin')          ┘
 *   GET   /balance           authenticated
 *   GET   /summary           authenticated
 *   GET   /history           authenticated
 *   POST  /                  @Roles('admin')          awardPoints
 *   GET   /admin/all         @Roles('admin')          adminListAll
 *   GET   /admin/stats       @Roles('admin')          adminGetStats
 *   GET   /:id               authenticated            getIncentiveById
 *   PATCH /:id               @Roles('admin')          ┐ same handler (updateIncentive)
 *   PUT   /:id               @Roles('admin')          ┘
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from '../dto/zod-query.pipe';
import { IncentiveService } from '../application/incentive.service';
import { IncentiveConfigService } from '../application/incentive-config.service';
import {
  awardPointsSchema,
  incentiveQuerySchema,
  updateIncentiveConfigSchema,
  updateIncentiveSchema,
  type AwardPointsBody,
  type IncentiveQuery,
  type UpdateIncentiveBody,
  type UpdateIncentiveConfigBody,
} from '../dto/incentive.validation';

function getAuthUserId(user?: AuthUser, queryUserId?: string): string | undefined {
  return (
    (user?.id as string | undefined) ??
    ((user as { _id?: string } | undefined)?._id) ??
    queryUserId
  );
}

@Controller('incentives')
export class IncentiveController {
  constructor(
    private readonly service: IncentiveService,
    private readonly configService: IncentiveConfigService,
  ) {}

  // ── Public config (authenticated) ──────────────────────
  @Get('config')
  async getConfig() {
    const config = await this.configService.getRuntimeIncentiveConfig();
    return ApiResponse.success(config, 'Incentive config fetched');
  }

  @Roles('admin')
  @Get('admin/config')
  async getAdminConfig() {
    const config = await this.configService.getRuntimeIncentiveConfig();
    return ApiResponse.success(config, 'Incentive config fetched');
  }

  @Roles('admin')
  @Put('config')
  async updateConfigViaPut(
    @Body(new ZodBodyPipe(updateIncentiveConfigSchema)) body: UpdateIncentiveConfigBody,
  ) {
    const result = await this.configService.updateRuntimeIncentiveConfig(body as never);
    return ApiResponse.success(result, 'Incentive config updated');
  }

  @Roles('admin')
  @Patch('config')
  async updateConfigViaPatch(
    @Body(new ZodBodyPipe(updateIncentiveConfigSchema)) body: UpdateIncentiveConfigBody,
  ) {
    const result = await this.configService.updateRuntimeIncentiveConfig(body as never);
    return ApiResponse.success(result, 'Incentive config updated');
  }

  @Roles('admin')
  @Put('admin/config')
  async updateAdminConfigViaPut(
    @Body(new ZodBodyPipe(updateIncentiveConfigSchema)) body: UpdateIncentiveConfigBody,
  ) {
    const result = await this.configService.updateRuntimeIncentiveConfig(body as never);
    return ApiResponse.success(result, 'Incentive config updated');
  }

  @Roles('admin')
  @Patch('admin/config')
  async updateAdminConfigViaPatch(
    @Body(new ZodBodyPipe(updateIncentiveConfigSchema)) body: UpdateIncentiveConfigBody,
  ) {
    const result = await this.configService.updateRuntimeIncentiveConfig(body as never);
    return ApiResponse.success(result, 'Incentive config updated');
  }

  // ── User: get own point balance ────────────────────────
  @Get('balance')
  async getMyBalance(
    @CurrentUser() user: AuthUser,
    @Query('userId') queryUserId?: string,
  ) {
    const userId = getAuthUserId(user, queryUserId);
    if (!userId) {
      throw new Error('User ID is required');
    }

    const balance = await this.service.getUserBalance(userId);
    return ApiResponse.success({ balance }, 'Balance fetched');
  }

  // ── User: get own summary (tier, stats) ────────────────
  @Get('summary')
  async getMySummary(
    @CurrentUser() user: AuthUser,
    @Query('userId') queryUserId?: string,
    @Query('role') queryRole?: string,
  ) {
    // Use auth user if available, otherwise fallback to query (DEV ONLY)
    const userId = getAuthUserId(user, queryUserId);

    const role = user?.role || queryRole || 'user';

    if (!userId) {
      throw new Error('User ID is required');
    }

    const summary = await this.service.getUserSummary(userId, role);

    return ApiResponse.success(summary, 'Summary fetched');
  }

  // ── User: get own point history ────────────────────────
  @Get('history')
  async getMyPointHistory(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(incentiveQuerySchema)) query: IncentiveQuery,
    @Query('userId') queryUserId?: string,
  ) {
    const userId = getAuthUserId(user, queryUserId);
    if (!userId) {
      throw new Error('User ID is required');
    }

    const { page, limit, type, fromDate, toDate } = query;
    const result = await this.service.getPointHistory(userId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      type,
      fromDate,
      toDate,
    });
    return ApiResponse.success(result, 'Point history fetched');
  }

  // ── Admin: award points ────────────────────────────────
  @Roles('admin')
  @Post()
  async awardPoints(@Body(new ZodBodyPipe(awardPointsSchema)) body: AwardPointsBody) {
    const result = await this.service.awardPoints(body as never);
    return ApiResponse.created(result, 'Points awarded');
  }

  // ── Admin: list all incentives ─────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListAll(
    @Query(new ZodQueryPipe(incentiveQuerySchema)) query: IncentiveQuery,
  ) {
    const { page, limit, type, fromDate, toDate } = query;
    const result = await this.service.adminListAllIncentives({
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      type,
      fromDate,
      toDate,
    });
    return ApiResponse.success(result, 'All incentives fetched');
  }

  // ── Admin: incentive stats ─────────────────────────────
  @Roles('admin')
  @Get('admin/stats')
  async adminGetStats() {
    const stats = await this.service.adminGetIncentiveStats();
    return ApiResponse.success(stats, 'Incentive stats');
  }

  // ── User / Admin: get single incentive record ──────────
  @Get(':id')
  async getIncentiveById(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('userId') queryUserId?: string,
  ) {
    const requesterId = getAuthUserId(user, queryUserId);
    if (!requesterId) {
      throw new Error('User ID is required');
    }

    const record = await this.service.getIncentiveById(id, requesterId, user!.role as string);
    return ApiResponse.success(record, 'Incentive fetched');
  }

  // ── Admin: update incentive record ─────────────────────
  @Roles('admin')
  @Patch(':id')
  async updateIncentiveViaPatch(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateIncentiveSchema)) body: UpdateIncentiveBody,
  ) {
    const result = await this.service.updateIncentive(id, body);
    return ApiResponse.success(result, 'Incentive updated');
  }

  @Roles('admin')
  @Put(':id')
  async updateIncentiveViaPut(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateIncentiveSchema)) body: UpdateIncentiveBody,
  ) {
    const result = await this.service.updateIncentive(id, body);
    return ApiResponse.success(result, 'Incentive updated');
  }
}
