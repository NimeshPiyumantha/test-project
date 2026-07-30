/**
 * Ported from admin-account.controller.ts + admin.routes.ts.
 * Base path (frozen): /api/v1/admin — guarded @Roles('admin') (class-level).
 *
 *   DELETE /users/:userId      — cascade-delete a user account
 *   DELETE /providers/:userId  — cascade-delete a provider account
 *
 * Response messages copied verbatim.
 */
import { Controller, Delete, Param, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { AdminAccountService } from '../application/admin-account.service';

@Roles('admin')
@Controller('admin')
export class AdminAccountController {
  constructor(private readonly accountService: AdminAccountService) {}

  // ── DELETE /admin/users/:userId ────────────────────────────
  @Delete('users/:userId')
  async deleteUser(
    @Param('userId') targetUserId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const adminId = user.id;
    const adminEmail = user.email;
    const fwd = req.headers['x-forwarded-for'];
    const ipAddress = req.ip || (Array.isArray(fwd) ? fwd[0] : fwd) || undefined;

    const result = await this.accountService.deleteUserAccount(targetUserId, {
      adminId,
      adminEmail,
      ipAddress,
    });

    return ApiResponse.success(
      result,
      'User account and all related data deleted successfully',
    );
  }

  // ── DELETE /admin/providers/:userId ────────────────────────
  @Delete('providers/:userId')
  async deleteProvider(
    @Param('userId') targetUserId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const adminId = user.id;
    const adminEmail = user.email;
    const fwd = req.headers['x-forwarded-for'];
    const ipAddress = req.ip || (Array.isArray(fwd) ? fwd[0] : fwd) || undefined;

    const result = await this.accountService.deleteProviderAccount(targetUserId, {
      adminId,
      adminEmail,
      ipAddress,
    });

    return ApiResponse.success(
      result,
      'Provider account and all related data deleted successfully',
    );
  }
}
