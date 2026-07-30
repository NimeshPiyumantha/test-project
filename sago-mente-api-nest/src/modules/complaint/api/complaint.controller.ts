/**
 * Ported from complaint.controller.ts + complaint.routes.ts.
 * Base path (frozen): /api/v1/complaints
 *
 * Route DECLARATION ORDER is preserved from complaint.routes.ts (admin block
 * first, then the user/provider block; `/case-bookings` is declared BEFORE
 * `/:id` so the literal segment is matched first).
 *
 *   GET    /admin/all                 @Roles('admin')  adminCaseQuerySchema
 *   GET    /admin/stats               @Roles('admin')
 *   POST   /admin/:id/assign          @Roles('admin')  assignCaseSchema     + audit
 *   POST   /admin/:id/priority        @Roles('admin')  setPrioritySchema
 *   POST   /admin/:id/invite-respondent @Roles('admin')                     + audit
 *   POST   /admin/:id/resolve         @Roles('admin')  resolveCaseSchema    + audit
 *   POST   /admin/:id/close           @Roles('admin')  closeCaseSchema      + audit
 *   POST   /admin/:id/dismiss         @Roles('admin')  dismissCaseSchema    + audit
 *   POST   /admin/:id/reopen          @Roles('admin')  reopenCaseSchema     + audit
 *   POST   /                          authenticated    openCaseSchema
 *   GET    /                          authenticated    caseQuerySchema
 *   GET    /case-bookings             authenticated    caseBookingQuerySchema
 *   GET    /:id                       authenticated
 *   GET    /:id/messages              authenticated    (inline page/limit)
 *   POST   /:id/messages              authenticated    postMessageSchema
 *   PATCH  /:id/read                  authenticated
 *   POST   /:id/withdraw              authenticated
 *   GET    /:id/audit                 authenticated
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
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import type { Request } from 'express';
import { ZodError, type ZodType } from 'zod';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import {
  ComplaintService,
  type OpenCaseInput,
} from '../application/complaint.service';
import {
  ComplaintCaseType,
  ComplaintCategory,
  ComplaintPartyRole,
  ComplaintPriority,
  ComplaintStatus,
} from '../domain/complaint.schema';
import {
  adminCaseQuerySchema,
  assignCaseBodySchema,
  caseBookingQuerySchema,
  caseQuerySchema,
  closeCaseBodySchema,
  dismissCaseBodySchema,
  openCaseBodySchema,
  postMessageBodySchema,
  reopenCaseBodySchema,
  resolveCaseBodySchema,
  setPriorityBodySchema,
  type AdminCaseQuery,
  type AssignCaseBody,
  type CaseBookingQuery,
  type CaseQuery,
  type CloseCaseBody,
  type DismissCaseBody,
  type OpenCaseBody,
  type PostMessageBody,
  type ReopenCaseBody,
  type ResolveCaseBody,
  type SetPriorityBody,
} from '../dto/complaint.validation';

/** Query validation seam — mirrors ZodBodyPipe but for the `query` slot. */
function parseQuery<T>(schema: ZodType, raw: unknown): T {
  try {
    return (schema.parse({ query: raw }) as { query: T }).query;
  } catch (err) {
    if (err instanceof ZodError) {
      const errors = err.issues.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      throw ApiException.badRequest('Validation failed', errors);
    }
    throw err;
  }
}

function partyRole(user: AuthUser): ComplaintPartyRole {
  const role = user.role ?? user.accountType ?? 'user';
  if (role === 'admin') return ComplaintPartyRole.ADMIN;
  return role === 'provider'
    ? ComplaintPartyRole.PROVIDER
    : ComplaintPartyRole.USER;
}

function isAdmin(user: AuthUser): boolean {
  return user.role === 'admin' || user.accountType === 'admin';
}

@Controller('complaints')
export class ComplaintController {
  constructor(
    private readonly service: ComplaintService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * Best-effort admin-action audit — ported from the controller's `audit()`.
   * SEAM: the admin module (`logAdminAction` → `AuditLog.create`) is not ported,
   * so the row is inserted directly into the raw `auditlogs` collection. Never
   * blocks the action (the side-effect is not part of the API response).
   */
  private async audit(
    req: Request,
    user: AuthUser,
    action: string,
    caseId: string,
  ): Promise<void> {
    try {
      const now = new Date();
      await this.connection.collection('auditlogs').insertOne({
        adminId: user.id,
        adminEmail: user.email ?? '',
        action,
        module: 'complaints',
        targetId: caseId,
        targetType: 'complaint',
        details: null,
        ipAddress:
          (req.headers['x-forwarded-for'] as string) ?? req.ip ?? null,
        createdAt: now,
        updatedAt: now,
      });
    } catch {
      // Audit logging is best-effort — never block the action on it.
    }
  }

  // ── Admin case management ────────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListCases(@Query() rawQuery: unknown, @CurrentUser() user: AuthUser) {
    const q = parseQuery<AdminCaseQuery>(adminCaseQuerySchema, rawQuery);
    const result = await this.service.adminListCases({
      status: q.status as ComplaintStatus | undefined,
      category: q.category as ComplaintCategory | undefined,
      priority: q.priority as ComplaintPriority | undefined,
      assigned: q.assigned,
      search: q.search,
      callerAdminId: user.id,
      page: q.page,
      limit: q.limit,
    });
    return ApiResponse.paginated(result);
  }

  @Roles('admin')
  @Get('admin/stats')
  async adminGetStats() {
    const stats = await this.service.adminGetCaseStats();
    return ApiResponse.success(stats, 'Case stats');
  }

  @Roles('admin')
  @Post('admin/:id/assign')
  async adminAssign(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(assignCaseBodySchema)) body: AssignCaseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.adminAssignCase(id, user.id, body.assigneeId);
    await this.audit(req, user, 'complaint.assign', id);
    return ApiResponse.success(c, 'Case assigned');
  }

  @Roles('admin')
  @Post('admin/:id/priority')
  async adminSetPriority(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(setPriorityBodySchema)) body: SetPriorityBody,
    @CurrentUser() user: AuthUser,
  ) {
    const c = await this.service.adminSetPriority(id, user.id, body.priority);
    return ApiResponse.success(c, 'Priority updated');
  }

  @Roles('admin')
  @Post('admin/:id/invite-respondent')
  async adminInviteRespondent(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.adminInviteRespondent(id, user.id);
    await this.audit(req, user, 'complaint.invite_respondent', id);
    return ApiResponse.success(c, 'Respondent invited');
  }

  @Roles('admin')
  @Post('admin/:id/resolve')
  async adminResolve(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(resolveCaseBodySchema)) body: ResolveCaseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.adminResolveCase(id, user.id, body.resolutionNote);
    await this.audit(req, user, 'complaint.resolve', id);
    return ApiResponse.success(c, 'Case resolved');
  }

  @Roles('admin')
  @Post('admin/:id/close')
  async adminClose(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(closeCaseBodySchema)) body: CloseCaseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.adminCloseCase(id, user.id, body.note);
    await this.audit(req, user, 'complaint.close', id);
    return ApiResponse.success(c, 'Case closed');
  }

  @Roles('admin')
  @Post('admin/:id/dismiss')
  async adminDismiss(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(dismissCaseBodySchema)) body: DismissCaseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.adminDismissCase(id, user.id, body.reason);
    await this.audit(req, user, 'complaint.dismiss', id);
    return ApiResponse.success(c, 'Case dismissed');
  }

  @Roles('admin')
  @Post('admin/:id/reopen')
  async adminReopen(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(reopenCaseBodySchema)) body: ReopenCaseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const c = await this.service.reopenCase(
      id,
      user.id,
      ComplaintPartyRole.ADMIN,
      body.note,
    );
    await this.audit(req, user, 'complaint.reopen', id);
    return ApiResponse.success(c, 'Case reopened');
  }

  // ── User / provider (and admin participating in a thread) ──
  @Post()
  async openCase(
    @Body(new ZodBodyPipe(openCaseBodySchema)) body: OpenCaseBody,
    @CurrentUser() user: AuthUser,
  ) {
    const c = await this.service.openCase(
      user.id,
      partyRole(user),
      body as unknown as OpenCaseInput,
    );
    return ApiResponse.created(c, 'Case opened');
  }

  @Get()
  async listMyCases(@Query() rawQuery: unknown, @CurrentUser() user: AuthUser) {
    const q = parseQuery<CaseQuery>(caseQuerySchema, rawQuery);
    const result = await this.service.listMyCases(user.id, {
      status: q.status as ComplaintStatus | undefined,
      role: q.role,
      page: q.page,
      limit: q.limit,
    });
    return ApiResponse.paginated(result);
  }

  @Get('case-bookings')
  async listCaseBookingOptions(
    @Query() rawQuery: unknown,
    @CurrentUser() user: AuthUser,
  ) {
    const q = parseQuery<CaseBookingQuery>(caseBookingQuerySchema, rawQuery);
    const result = await this.service.listCaseBookingOptions(
      user.id,
      partyRole(user),
      {
        search: q.search,
        page: q.page,
        limit: q.limit,
        caseType: q.caseType as ComplaintCaseType | undefined,
      },
    );
    return ApiResponse.paginated(result);
  }

  @Get(':id')
  async getCase(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const c = await this.service.getCase(id, user.id, isAdmin(user));
    return ApiResponse.success(c, 'Case fetched');
  }

  @Get(':id/messages')
  async getCaseMessages(
    @Param('id') id: string,
    @Query('page') pageRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const page = Number(pageRaw) || 1;
    const limit = Math.min(Number(limitRaw) || 50, 100);
    const result = await this.service.getCaseMessages(id, user.id, isAdmin(user), {
      page,
      limit,
    });
    return ApiResponse.paginated(result);
  }

  @Post(':id/messages')
  async postCaseMessage(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(postMessageBodySchema)) body: PostMessageBody,
    @CurrentUser() user: AuthUser,
  ) {
    const c = await this.service.postCaseMessage(
      id,
      user.id,
      partyRole(user),
      body.body,
      { isInternal: body.isInternal },
    );
    return ApiResponse.created(c, 'Message posted');
  }

  @Patch(':id/read')
  async markCaseRead(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const c = await this.service.markCaseRead(id, user.id, isAdmin(user));
    return ApiResponse.success(c, 'Marked read');
  }

  @Post(':id/withdraw')
  async withdrawCase(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const c = await this.service.withdrawCase(id, user.id);
    return ApiResponse.success(c, 'Case withdrawn');
  }

  @Get(':id/audit')
  async getCaseAuditLog(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const log = await this.service.getCaseAuditLog(id, user.id, isAdmin(user));
    return ApiResponse.success(log, 'Audit log fetched');
  }
}
