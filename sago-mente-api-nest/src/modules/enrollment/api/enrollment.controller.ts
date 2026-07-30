/**
 * Ported from enrollment.controller.ts + enrollment.routes.ts.
 * Base path (frozen): /api/v1/enrollments
 *
 * Route DECLARATION ORDER is preserved from enrollment.routes.ts. The literal
 * `/my-enrollments` is declared BEFORE `/:id`; the admin literals `/admin/all`
 * and `/admin/stats` are declared BEFORE `/admin/:id` so they are matched first
 * (do NOT reorder — the shadowing is intentional).
 *
 *   POST   /                              authenticated    enrollSchema
 *   GET    /my-enrollments                authenticated    (inline page/limit)
 *   GET    /:id                           authenticated
 *   PATCH  /:id/complete                  authenticated
 *   PATCH  /:id/cancel                    authenticated
 *   GET    /program/:serviceId/enrollees  @Roles('provider','admin')  (inline page/limit)
 *   GET    /admin/all                     @Roles('admin')  enrollmentQuerySchema
 *   GET    /admin/stats                   @Roles('admin')
 *   GET    /admin/:id                     @Roles('admin')
 *   PATCH  /admin/:id/status              @Roles('admin')  (body.status; service-validated)
 *   DELETE /admin/:id                     @Roles('admin')
 */
import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { EnrollmentService } from '../application/enrollment.service';
import {
  enrollSchema,
  enrollmentQuerySchema,
  type EnrollBody,
  type EnrollmentQuery,
} from '../dto/enrollment.validation';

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

@Controller('enrollments')
export class EnrollmentController {
  constructor(private readonly service: EnrollmentService) {}

  // ── Enroll in a training program ────────────────────────────
  @Post()
  async enroll(
    @Body(new ZodBodyPipe(enrollSchema)) body: EnrollBody,
    @CurrentUser() user: AuthUser,
  ) {
    const userId = user.id;
    const enrollment = await this.service.enroll(userId, body.serviceId);
    return ApiResponse.created(enrollment, 'Enrolled successfully');
  }

  // ── Get my enrollments ──────────────────────────────────────
  @Get('my-enrollments')
  async getMyEnrollments(
    @Query('page') pageRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const userId = user.id;
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;
    const result = await this.service.getMyEnrollments(userId, page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Get enrollment by ID ────────────────────────────────────
  @Get(':id')
  async getEnrollmentById(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const userId = user.id;
    const enrollment = await this.service.getEnrollmentById(userId, id);
    return ApiResponse.success(enrollment);
  }

  // ── Mark complete ───────────────────────────────────────────
  @Patch(':id/complete')
  async markComplete(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const userId = user.id;
    const enrollment = await this.service.markComplete(userId, id);
    return ApiResponse.success(enrollment, 'Enrollment completed');
  }

  // ── Cancel enrollment ───────────────────────────────────────
  @Patch(':id/cancel')
  async cancelEnrollment(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const userId = user.id;
    const enrollment = await this.service.cancelEnrollment(userId, id);
    return ApiResponse.success(enrollment, 'Enrollment cancelled');
  }

  // ── Get enrollees for a program (provider) ──────────────────
  @Roles('provider', 'admin')
  @Get('program/:serviceId/enrollees')
  async getProgramEnrollees(
    @Param('serviceId') serviceId: string,
    @Query('page') pageRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
  ) {
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;
    const result = await this.service.getProgramEnrollees(serviceId, page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Admin: list all enrollments ─────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListEnrollments(@Query() rawQuery: unknown) {
    const q = parseQuery<EnrollmentQuery>(enrollmentQuerySchema, rawQuery);
    const page = Number(q.page) || 1;
    const limit = Number(q.limit) || 20;
    const status = q.status ? String(q.status) : undefined;
    const serviceId = q.serviceId ? String(q.serviceId) : undefined;
    const result = await this.service.adminListEnrollments(
      page,
      limit,
      status,
      serviceId,
    );
    return ApiResponse.paginated(result);
  }

  // ── Admin: enrollment stats ─────────────────────────────────
  @Roles('admin')
  @Get('admin/stats')
  async getAdminStats() {
    const stats = await this.service.getAdminStats();
    return ApiResponse.success(stats);
  }

  // ── Admin: Get enrollment detail ────────────────────────────
  @Roles('admin')
  @Get('admin/:id')
  async adminGetEnrollmentById(@Param('id') id: string) {
    const enrollment = await this.service.adminGetEnrollmentById(id);
    return ApiResponse.success(enrollment);
  }

  // ── Admin: Update enrollment status ─────────────────────────
  @Roles('admin')
  @Patch('admin/:id/status')
  async adminUpdateStatus(
    @Param('id') id: string,
    @Body() body: { status: string },
  ) {
    const enrollment = await this.service.adminUpdateStatus(id, body.status);
    return ApiResponse.success(enrollment, 'Enrollment status updated');
  }

  // ── Admin: Delete enrollment ────────────────────────────────
  @Roles('admin')
  @Delete('admin/:id')
  async adminDeleteEnrollment(@Param('id') id: string) {
    await this.service.adminDeleteEnrollment(id);
    return ApiResponse.success(null, 'Enrollment deleted');
  }
}
