/**
 * Ported from admin.routes.ts (the `/admin/custom-requests*` block) + the admin*
 * handlers of custom-request.controller.ts. Base path (frozen): /api/v1/admin —
 * guarded @Roles('admin') (class-level, mirroring `requireAuth + requireRole("admin")`).
 *
 * Declaration order (frozen, copied from admin.routes.ts):
 *   GET   /custom-requests/stats
 *   GET   /custom-requests
 *   PATCH /custom-requests/:id/approve
 *   PATCH /custom-requests/:id/reject
 *
 * These routes are mounted under /admin in the backend router but call
 * CustomRequestService's admin* methods (ported + exported by CustomRequestModule).
 * No `validate` middleware is chained on them in the backend, so query params are
 * read raw here (Number(...) || default), exactly as the source controller does.
 */
import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { CustomRequestService } from '../../custom-request/application/custom-request.service';

@Roles('admin')
@Controller('admin')
export class AdminCustomRequestController {
  constructor(private readonly service: CustomRequestService) {}

  // ── Admin: Stats ────────────────────────────────────────────
  @Get('custom-requests/stats')
  async adminGetStats() {
    const stats = await this.service.adminGetStats();
    return ApiResponse.success(stats);
  }

  // ── Admin: List custom requests ─────────────────────────────
  @Get('custom-requests')
  async adminListRequests(@Query() query: Record<string, string | undefined>) {
    const result = await this.service.adminListRequests({
      status: query.status ? String(query.status) : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  // ── Admin: Approve custom request ───────────────────────────
  @Patch('custom-requests/:id/approve')
  async adminApprove(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const data = await this.service.adminApprove(String(id), user.id);
    return ApiResponse.success(data, 'Custom request approved');
  }

  // ── Admin: Reject custom request ────────────────────────────
  @Patch('custom-requests/:id/reject')
  async adminReject(
    @Param('id') id: string,
    @Body() body: { reason?: string } | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const { reason } = body ?? {};
    const data = await this.service.adminReject(String(id), user.id, reason);
    return ApiResponse.success(data, 'Custom request rejected');
  }
}
