/**
 * Ported from admin.controller.ts + admin.routes.ts.
 * Base path (frozen): /api/v1/admin — guarded @Roles('admin') (class-level,
 * mirroring `requireAuth + requireRole("admin")` on every route). Response
 * messages / envelope shapes copied verbatim.
 *
 * Route declaration order (this controller): dashboard, search, audit-log POST,
 * audit-log GET, export/:module, settings GET, settings PATCH, inactive-accounts.
 * (The custom-requests / proposals / payout-requests admin routes mounted under
 * /admin in the Express router are owned by those modules — see blockers.)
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
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { AdminService } from '../application/admin.service';
import { SettingsService } from '../application/settings.service';
import { InactiveAccountsService } from '../application/inactive-accounts.service';

interface LogActionBody {
  action: string;
  module: string;
  targetId?: string;
  targetType?: string;
  details?: Record<string, unknown>;
}

@Roles('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly settingsService: SettingsService,
    private readonly inactiveAccountsService: InactiveAccountsService,
  ) {}

  // ── Unified dashboard ───────────────────────────────────────
  @Get('dashboard')
  async getDashboard() {
    const stats = await this.adminService.getDashboardStats();
    return ApiResponse.success(stats, 'Dashboard stats');
  }

  @Get('search')
  async search(@Query('q') q?: string, @Query('limit') limit?: string) {
    const query = q ? String(q) : '';
    const lim = limit ? Number(limit) : 10;
    const results = await this.adminService.globalSearch(query, lim);
    return ApiResponse.success(results, 'Admin search results');
  }

  // ── Audit log: record action ────────────────────────────────
  @Post('audit-log')
  async logAction(
    @Body() body: LogActionBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const adminId = user.id;
    const adminEmail = user.email;
    const ipAddress =
      req.ip || req.headers['x-forwarded-for']?.toString() || null;

    const log = await this.adminService.logAdminAction({
      adminId,
      adminEmail,
      action: body.action,
      module: body.module,
      targetId: body.targetId,
      targetType: body.targetType,
      details: body.details,
      ipAddress: ipAddress ?? undefined,
    });
    return ApiResponse.created(log, 'Action logged');
  }

  // ── Audit log: list ─────────────────────────────────────────
  @Get('audit-log')
  async getAuditLogs(@Query() query: Record<string, string | undefined>) {
    const result = await this.adminService.getAuditLogs({
      module: query.module ? String(query.module) : undefined,
      action: query.action ? String(query.action) : undefined,
      adminId: query.adminId ? String(query.adminId) : undefined,
      fromDate: query.fromDate ? String(query.fromDate) : undefined,
      toDate: query.toDate ? String(query.toDate) : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  // ── Data export ─────────────────────────────────────────────
  @Get('export/:module')
  async exportModule(
    @Param('module') moduleName: string,
    @Query('format') formatQuery: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const format = formatQuery || 'csv';
    const result = await this.adminService.exportModule(moduleName, format);

    if (format === 'json') {
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('Content-Type', 'application/json');
      res.json(result.data);
      return;
    }

    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('Content-Type', 'text/csv');
    res.send(result.data);
  }

  // ── System settings (admin-editable) ────────────────────────
  @Get('settings')
  async getSettings() {
    const settings = await this.settingsService.getSystemSettings();
    return ApiResponse.success(settings, 'System settings');
  }

  @Patch('settings')
  async updateSettings(
    @Body() body: { inactivityThresholdDays?: number | null },
    @CurrentUser() user: AuthUser,
  ) {
    const raw = body?.inactivityThresholdDays;
    let inactivityThresholdDays: number | null | undefined;

    if (raw === null) {
      inactivityThresholdDays = null; // clear override → revert to default
    } else if (raw !== undefined) {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        throw ApiException.badRequest(
          'inactivityThresholdDays must be an integer between 1 and 3650',
        );
      }
      inactivityThresholdDays = n;
    }

    const settings = await this.settingsService.updateSystemSettings(
      { inactivityThresholdDays },
      user.id,
    );
    return ApiResponse.success(settings, 'System settings updated');
  }

  // ── Inactive accounts (view) ────────────────────────────────
  @Get('inactive-accounts')
  async getInactiveAccounts(@Query() query: Record<string, string | undefined>) {
    const type =
      query.type === 'user' || query.type === 'provider'
        ? (query.type as 'user' | 'provider')
        : undefined;

    const result = await this.inactiveAccountsService.listInactiveAccounts({
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      type,
    });

    return {
      success: true,
      data: result.docs,
      meta: { thresholdDays: result.thresholdDays },
      pagination: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: Math.ceil(result.total / result.limit),
      },
    };
  }
}
