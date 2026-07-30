/**
 * Ported from booking.controller.ts + booking.routes.ts.
 * Base path (frozen): /api/v1/bookings
 *
 * Route DECLARATION ORDER is preserved EXACTLY from booking.routes.ts. In
 * particular the admin `GET /admin/stats` route is declared LAST — AFTER the
 * `GET /:id` param route — exactly as the Express router registered it (the
 * intentional shadow is preserved; NestJS matches in declaration order).
 *
 *   POST   /                         auth                       createBookingSchema
 *   GET    /                         auth                       bookingQuerySchema (query)
 *   GET    /my-calendar              auth
 *   GET    /provider/incoming        @Roles('provider')         bookingQuerySchema (query)
 *   GET    /admin/all                @Roles('admin')            bookingQuerySchema (query)
 *   GET    /:id                      auth
 *   POST   /:id/action              @Roles('provider')          bookingActionSchema
 *   PATCH  /:id/cancel               auth                       cancelBookingSchema
 *   PATCH  /:id/change-date          auth                       changeBookingDateSchema
 *   POST   /:id/reschedule-request   auth                       requestRescheduleSchema
 *   POST   /:id/reschedule-respond  @Roles('provider')          respondRescheduleSchema
 *   PATCH  /:id/acknowledge          auth
 *   PATCH  /:id/confirm             @Roles('provider')          confirmBookingSchema
 *   PATCH  /:id/reject              @Roles('provider')          rejectBookingSchema
 *   PATCH  /:id/delivered           @Roles('provider')
 *   PATCH  /:id/complete            @Roles('provider')
 *   PATCH  /admin/:id/status        @Roles('admin')
 *   PATCH  /admin/:id               @Roles('admin')
 *   GET    /admin/stats             @Roles('admin')
 */
import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { BookingService } from '../application/booking.service';
import {
  createBookingSchema,
  confirmBookingSchema,
  rejectBookingSchema,
  cancelBookingSchema,
  bookingActionSchema,
  bookingQuerySchema,
  changeBookingDateSchema,
  requestRescheduleSchema,
  respondRescheduleSchema,
} from '../dto/booking.validation';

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

@Controller('bookings')
export class BookingController {
  constructor(private readonly bookingService: BookingService) {}

  // ── User: Create booking ──────────────────────────────────
  @Post()
  async createBooking(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(createBookingSchema)) body: any,
  ): Promise<any> {
    const userId = user.id;
    const canSeeTest = await this.bookingService.canViewerSeeTest(user);
    const data = await this.bookingService.createBooking(userId, body, { canSeeTest });
    return ApiResponse.created(data, 'Booking created successfully');
  }

  // ── User: List my bookings ────────────────────────────────
  @Get()
  async listMyBookings(@CurrentUser() user: AuthUser, @Query() rawQuery: unknown) {
    const userId = user.id;
    const query = parseQuery(bookingQuerySchema, rawQuery);
    const result = await this.bookingService.listUserBookings(userId, query);
    return ApiResponse.paginated(result);
  }

  // ── User: My calendar (booked slots) ──────────────────────
  @Get('my-calendar')
  async getMyCalendar(
    @CurrentUser() user: AuthUser,
    @Query('fromDate') fromDate: string,
    @Query('toDate') toDate: string,
  ) {
    const userId = user.id;
    const data = await this.bookingService.getUserCalendar(userId, fromDate, toDate);
    return ApiResponse.success(data);
  }

  // ── Provider: List incoming bookings ──────────────────────
  @Roles('provider')
  @Get('provider/incoming')
  async listProviderBookings(@CurrentUser() user: AuthUser, @Query() rawQuery: unknown) {
    const providerId = user.id;
    const query = parseQuery(bookingQuerySchema, rawQuery);
    const result = await this.bookingService.listProviderBookings(providerId, query);
    return ApiResponse.paginated(result);
  }

  // ── Admin: List all bookings ──────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListBookings(@Query() rawQuery: unknown) {
    const query = parseQuery(bookingQuerySchema, rawQuery);
    const result = await this.bookingService.adminListBookings(query);
    return ApiResponse.paginated(result);
  }

  // ── User/Provider: Get booking by ID ──────────────────────
  @Get(':id')
  async getBookingById(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const requesterId = user.id;
    const role = (user as any).role || 'user';
    const data = await this.bookingService.getBookingById(id, requesterId, role);
    return ApiResponse.success(data);
  }

  // ── Provider: Unified action (accept/decline/cancel/delivered/complete) ──
  @Roles('provider')
  @Post(':id/action')
  async bookingAction(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(bookingActionSchema)) body: any,
  ) {
    const providerId = user.id;
    const { action, ...payload } = body;

    let data;
    let message: string;

    switch (action) {
      // "accept" is the new name; "confirm" kept as a backward-compatible alias.
      case 'accept':
      case 'confirm':
        data = await this.bookingService.confirmBooking(id, providerId, payload);
        message = 'Booking accepted — awaiting payment';
        break;
      // "decline" is the new name; "reject" kept as a backward-compatible alias.
      case 'decline':
      case 'reject':
        data = await this.bookingService.rejectBooking(id, providerId, payload.rejectionReason);
        message = 'Booking declined';
        break;
      case 'cancel': {
        const cancellationReason =
          typeof payload.cancellationReason === 'string'
            ? payload.cancellationReason.trim()
            : '';
        if (!cancellationReason) {
          throw ApiException.badRequest('Cancellation reason is required');
        }

        // Provider-initiated cancellation → full refund + unblock both calendars.
        data = await this.bookingService.providerCancelBooking(
          id,
          providerId,
          cancellationReason,
        );
        message = 'Booking cancelled';
        break;
      }
      case 'reschedule-respond':
        data = await this.bookingService.respondReschedule(id, providerId, payload);
        message = 'Reschedule request resolved';
        break;
      case 'delivered':
        data = await this.bookingService.markDelivered(id, providerId);
        message = 'Booking marked as delivered';
        break;
      case 'complete':
        data = await this.bookingService.markCompleted(id, providerId);
        message = 'Booking completed';
        break;
      default:
        throw ApiException.badRequest('Invalid action');
    }

    return ApiResponse.success(data, message);
  }

  // ── User: Cancel booking ──────────────────────────────────
  @Patch(':id/cancel')
  async cancelBooking(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(cancelBookingSchema)) body: any,
  ) {
    const userId = user.id;
    const cancellationReason =
      typeof body.cancellationReason === 'string' ? body.cancellationReason.trim() : '';
    if (!cancellationReason) {
      throw ApiException.badRequest('Cancellation reason is required');
    }
    const data = await this.bookingService.cancelBooking(id, userId, cancellationReason);
    return ApiResponse.success(data, 'Booking cancelled');
  }

  // ── User: Change date before payment ──────────────────────
  @Patch(':id/change-date')
  async changeBookingDate(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(changeBookingDateSchema)) body: any,
  ) {
    const userId = user.id;
    const data = await this.bookingService.changeBookingDateBeforePayment(id, userId, body);
    return ApiResponse.success(data, 'Booking date updated — awaiting provider re-confirmation');
  }

  // ── User: Request reschedule after payment ────────────────
  @Post(':id/reschedule-request')
  async requestReschedule(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(requestRescheduleSchema)) body: any,
  ) {
    const userId = user.id;
    const data = await this.bookingService.requestReschedule(id, userId, body);
    return ApiResponse.success(data, 'Reschedule request submitted');
  }

  // ── Provider: Respond to reschedule request ───────────────
  @Roles('provider')
  @Post(':id/reschedule-respond')
  async respondReschedule(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(respondRescheduleSchema)) body: any,
  ) {
    const providerId = user.id;
    const data = await this.bookingService.respondReschedule(id, providerId, body);
    return ApiResponse.success(data, 'Reschedule request resolved');
  }

  // ── User: Acknowledge delivery ────────────────────────────
  @Patch(':id/acknowledge')
  async userAcknowledgeDelivery(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const userId = user.id;
    const data = await this.bookingService.userAcknowledgeDelivery(id, userId);
    return ApiResponse.success(data, 'Service confirmed — booking completed');
  }

  // ── Provider: Accept booking (or update details) ──────────
  @Roles('provider')
  @Patch(':id/confirm')
  async confirmBooking(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(confirmBookingSchema)) body: any,
  ) {
    const providerId = user.id;
    const data = await this.bookingService.confirmBooking(id, providerId, body);
    return ApiResponse.success(data, 'Booking accepted — awaiting payment');
  }

  // ── Provider: Reject booking ──────────────────────────────
  @Roles('provider')
  @Patch(':id/reject')
  async rejectBooking(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(rejectBookingSchema)) body: any,
  ) {
    const providerId = user.id;
    const data = await this.bookingService.rejectBooking(id, providerId, body.rejectionReason);
    return ApiResponse.success(data, 'Booking rejected');
  }

  // ── Provider: Mark as delivered ───────────────────────────
  @Roles('provider')
  @Patch(':id/delivered')
  async markDelivered(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const providerId = user.id;
    const data = await this.bookingService.markDelivered(id, providerId);
    return ApiResponse.success(data, 'Booking marked as delivered');
  }

  // ── Provider: Mark as completed ───────────────────────────
  @Roles('provider')
  @Patch(':id/complete')
  async markCompleted(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const providerId = user.id;
    const data = await this.bookingService.markCompleted(id, providerId);
    return ApiResponse.success(data, 'Booking completed');
  }

  // ── Admin: Force status change ────────────────────────────
  @Roles('admin')
  @Patch('admin/:id/status')
  async adminUpdateStatus(@Param('id') id: string, @Body() body: any) {
    const data = await this.bookingService.adminUpdateStatus(id, body.status);
    return ApiResponse.success(data, 'Booking status updated');
  }

  // ── Admin: Edit booking details ───────────────────────────
  @Roles('admin')
  @Patch('admin/:id')
  async adminEditBooking(@Param('id') id: string, @Body() body: any) {
    const data = await this.bookingService.adminEditBooking(id, body);
    return ApiResponse.success(data, 'Booking updated by admin');
  }

  // ── Admin: booking stats ──────────────────────────────────
  @Roles('admin')
  @Get('admin/stats')
  async getAdminStats() {
    const stats = await this.bookingService.getAdminStats();
    return ApiResponse.success(stats);
  }
}
