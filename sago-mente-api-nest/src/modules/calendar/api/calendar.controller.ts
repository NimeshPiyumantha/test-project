/**
 * Ported from calendar.controller.ts + calendar.routes.ts.
 * Base path (frozen): /api/v1/calendar
 *
 *   GET    /blocked-dates            @Roles('provider')  getBlockedDates
 *   POST   /block                    @Roles('provider')  blockDate (201 "Date blocked successfully")
 *   DELETE /block/:id                @Roles('provider')  unblockDate (204)
 *   GET    /availability/:providerId  (authenticated)    getProviderAvailability
 *   GET    /slots/:serviceId          (authenticated)    getSlotAvailabilityForDate  [booking seam]
 *   GET    /admin/:providerId        @Roles('admin')     adminGetProviderDates
 *   POST   /admin/block              @Roles('admin')     adminBlockDate (201 "Date blocked by admin")
 *   DELETE /admin/block/:id          @Roles('admin')     adminUnblockDate (204)
 *
 * Declaration order preserved from the Express router (no shadowing between these
 * distinct paths, but order is kept for fidelity).
 *
 * NOTE (frozen quirk): the admin-block body is validated by `blockDateSchema`,
 * which does NOT declare `providerId`; zod strips it, so `body.providerId` is
 * `undefined` here exactly as in the backend (`req.body = parsed.body`).
 */
import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { CalendarService } from '../application/calendar.service';
import { blockDateSchema, type BlockDateBody } from '../dto/calendar.validation';

@Controller('calendar')
export class CalendarController {
  constructor(private readonly service: CalendarService) {}

  // ── Provider: Get my blocked dates ───────────────────────
  @Roles('provider')
  @Get('blocked-dates')
  async getBlockedDates(
    @CurrentUser() user: AuthUser,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    const providerId = user.id;
    const data = await this.service.getBlockedDates(providerId, fromDate, toDate);
    return ApiResponse.success(data);
  }

  // ── Provider: Block a date ───────────────────────────────
  @Roles('provider')
  @Post('block')
  async blockDate(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(blockDateSchema)) body: BlockDateBody,
  ) {
    const providerId = user.id;
    const data = await this.service.blockDate(providerId, body);
    return ApiResponse.created(data, 'Date blocked successfully');
  }

  // ── Provider: Unblock a date ─────────────────────────────
  @Roles('provider')
  @Delete('block/:id')
  async unblockDate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const providerId = user.id;
    await this.service.unblockDate(id, providerId);
    return ApiResponse.noContent();
  }

  // ── Public: Check provider availability ──────────────────
  @Get('availability/:providerId')
  async getProviderAvailability(
    @Param('providerId') providerId: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    const data = await this.service.getProviderAvailability(
      providerId,
      fromDate,
      toDate,
    );
    return ApiResponse.success(data);
  }

  // ── Public: Get slot availability for a service on a date ──
  @Get('slots/:serviceId')
  async getSlotAvailabilityForDate(
    @Param('serviceId') serviceId: string,
    @Query('date') date: string,
  ) {
    const data = await this.service.getSlotAvailability(serviceId, date);
    return ApiResponse.success(data);
  }

  // ── Admin: View provider's blocked dates ─────────────────
  @Roles('admin')
  @Get('admin/:providerId')
  async adminGetProviderDates(
    @Param('providerId') providerId: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    const data = await this.service.adminGetProviderDates(
      providerId,
      fromDate,
      toDate,
    );
    return ApiResponse.success(data);
  }

  // ── Admin: Block date on behalf of provider ──────────────
  @Roles('admin')
  @Post('admin/block')
  async adminBlockDate(
    @Body(new ZodBodyPipe(blockDateSchema)) body: BlockDateBody,
  ) {
    const providerId = (body as { providerId?: string }).providerId;
    const data = await this.service.adminBlockDate(providerId as string, body);
    return ApiResponse.created(data, 'Date blocked by admin');
  }

  // ── Admin: Unblock date (can override auto-blocked) ──────
  @Roles('admin')
  @Delete('admin/block/:id')
  async adminUnblockDate(@Param('id') id: string) {
    await this.service.adminUnblockDate(id);
    return ApiResponse.noContent();
  }
}
