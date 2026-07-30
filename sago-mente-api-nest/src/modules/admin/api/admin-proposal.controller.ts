/**
 * Ported from admin.routes.ts (the `/admin/proposals*` block) + the admin*
 * handlers of proposal.controller.ts. Base path (frozen): /api/v1/admin —
 * guarded @Roles('admin') (class-level).
 *
 * Declaration order (frozen, copied from admin.routes.ts):
 *   GET   /proposals/stats
 *   GET   /proposals/request/:customRequestId
 *   GET   /proposals
 *   PATCH /proposals/:id/approve
 *   PATCH /proposals/:id/reject
 *
 * These routes call ProposalService's admin* methods (ported + exported by
 * ProposalModule). No `validate` middleware is chained on them in the backend, so
 * query params are read raw here (Number(...) || default), as the source does.
 */
import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ProposalService } from '../../proposal/application/proposal.service';

@Roles('admin')
@Controller('admin')
export class AdminProposalController {
  constructor(private readonly service: ProposalService) {}

  // ── Admin: Stats ─────────────────────────────────────────
  @Get('proposals/stats')
  async adminGetStats() {
    const stats = await this.service.adminGetStats();
    return ApiResponse.success(stats);
  }

  // ── Admin: List all proposals for a specific custom request ──
  @Get('proposals/request/:customRequestId')
  async adminListProposalsForRequest(
    @Param('customRequestId') customRequestId: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    const result = await this.service.adminListProposalsForRequest(
      String(customRequestId),
      {
        status: query.status ? String(query.status) : undefined,
        page: Number(query.page) || 1,
        limit: Number(query.limit) || 20,
      },
    );
    return ApiResponse.paginated(result);
  }

  // ── Admin: List proposals ────────────────────────────────
  @Get('proposals')
  async adminListProposals(@Query() query: Record<string, string | undefined>) {
    const result = await this.service.adminListProposals({
      status: query.status ? String(query.status) : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  // ── Admin: Approve proposal ──────────────────────────────
  @Patch('proposals/:id/approve')
  async adminApprove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const data = await this.service.adminApprove(String(id), user.id);
    return ApiResponse.success(data, 'Proposal approved');
  }

  // ── Admin: Reject proposal ───────────────────────────────
  @Patch('proposals/:id/reject')
  async adminReject(
    @Param('id') id: string,
    @Body() body: { reason?: string } | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const { reason } = body ?? {};
    const data = await this.service.adminReject(String(id), user.id, reason);
    return ApiResponse.success(data, 'Proposal rejected');
  }
}
