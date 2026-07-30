/**
 * Ported from rating.controller.ts + rating.routes.ts.
 * Base path (frozen): /api/v1/ratings
 * Route DECLARATION ORDER preserved exactly from rating.routes.ts.
 *
 *   POST   /                                   (auth)             createRating
 *   GET    /                    @Public                           getRatings
 *   GET    /mine                                (auth)            getMyRatings
 *   GET    /booking/:bookingId/eligibility      (auth)            getBookingReviewEligibility
 *   GET    /provider/:providerId/summary        @Roles('provider') getProviderRatingSummary
 *   GET    /provider/:providerId/services       @Roles('provider') getProviderServiceRatings
 *   POST   /:id/respond                         @Roles('provider') respondToRating
 *   POST   /:id/helpful                         (auth)            markHelpful
 *   POST   /:id/not-helpful                     (auth)            markNotHelpful
 *   PUT    /:id                                 (auth)  ┐ same handler + validation
 *   PATCH  /:id                                 (auth)  ┘        updateRating
 *   DELETE /:id                                 (auth)            deleteRating
 *   GET    /admin/all                           @Roles('admin')  adminListRatings
 *   GET    /admin/stats                         @Roles('admin')  adminGetStats
 *   DELETE /admin/:id                           @Roles('admin')  adminDeleteRating
 *   PATCH  /admin/:id/visibility                @Roles('admin')  adminToggleVisibility
 *
 * Inline `if (!req.authUser)` guards from the Express controller are dropped:
 * protected routes are rejected by the global AuthGuard before reaching here.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { RatingService } from '../application/rating.service';
import {
  createRatingSchema,
  updateRatingSchema,
  providerResponseSchema,
  type CreateRatingBody,
  type UpdateRatingBody,
  type ProviderResponseBody,
} from '../dto/rating.validation';

/** Helper to safely extract string from query/params (ported). */
const getString = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
};

@Controller('ratings')
export class RatingController {
  constructor(private readonly service: RatingService) {}

  // Create a new rating
  @Post()
  async createRating(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(createRatingSchema)) body: CreateRatingBody,
  ) {
    const result = await this.service.createRating(user.id, body);
    return ApiResponse.created(result, 'Rating created');
  }

  // Get all ratings, with optional filtering by service ID
  @Public()
  @Get()
  async getRatings(
    @Query('serviceId') serviceIdQuery?: string,
    @Query('providerId') providerIdQuery?: string,
  ): Promise<any> {
    const serviceId = getString(serviceIdQuery);
    const providerId = getString(providerIdQuery);
    const result = await this.service.getRatings({ serviceId, providerId });
    return ApiResponse.success(result, 'Ratings fetched');
  }

  // Get ratings submitted by the current authenticated user
  @Get('mine')
  async getMyRatings(@CurrentUser() user: AuthUser) {
    const result = await this.service.getMyRatings(user.id);
    return ApiResponse.success(result, 'My ratings fetched');
  }

  // Get whether a specific booking can be reviewed by the logged-in customer
  @Get('booking/:bookingId/eligibility')
  async getBookingReviewEligibility(
    @CurrentUser() user: AuthUser,
    @Param('bookingId') bookingId: string,
  ) {
    const result = await this.service.getBookingReviewEligibility(
      user.id,
      bookingId,
    );
    return ApiResponse.success(result, 'Review eligibility fetched');
  }

  // Provider: overall rating summary
  @Roles('provider')
  @Get('provider/:providerId/summary')
  async getProviderRatingSummary(
    @CurrentUser() user: AuthUser,
    @Param('providerId') providerIdParam: string,
  ) {
    const providerId = getString(providerIdParam);

    if (!providerId) {
      return ApiResponse.success(null, 'Provider ID is required', 400);
    }

    const authProviderId = await this.service.resolveAuthProviderId(user.id);
    if (authProviderId !== providerId) {
      throw ApiException.forbidden(
        "Not authorized to view another provider's ratings",
      );
    }

    const result = await this.service.getProviderRatingSummary(providerId);
    return ApiResponse.success(result, 'Provider rating summary');
  }

  // Provider: per-service rating breakdown
  @Roles('provider')
  @Get('provider/:providerId/services')
  async getProviderServiceRatings(
    @CurrentUser() user: AuthUser,
    @Param('providerId') providerIdParam: string,
  ) {
    const providerId = getString(providerIdParam);

    if (!providerId) {
      return ApiResponse.success(null, 'Provider ID is required', 400);
    }

    const authProviderId = await this.service.resolveAuthProviderId(user.id);
    if (authProviderId !== providerId) {
      throw ApiException.forbidden(
        "Not authorized to view another provider's ratings",
      );
    }

    const result = await this.service.getProviderServiceRatings(providerId);
    return ApiResponse.success(result, 'Provider service ratings');
  }

  // Provider: respond to a review
  @Roles('provider')
  @Post(':id/respond')
  async respondToRating(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(providerResponseSchema)) body: ProviderResponseBody,
  ) {
    const providerId = await this.service.resolveAuthProviderId(user.id);
    const result = await this.service.respondToRating(
      id,
      providerId,
      body.providerResponse,
    );
    return ApiResponse.success(result, 'Response added');
  }

  // User: mark a review as helpful
  @Post(':id/helpful')
  async markHelpful(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const result = await this.service.markHelpful(id, user.id);
    return ApiResponse.success(result, 'Marked as helpful');
  }

  @Post(':id/not-helpful')
  async markNotHelpful(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const result = await this.service.markNotHelpful(id, user.id);
    return ApiResponse.success(result, 'Marked as not helpful');
  }

  // Update a rating
  @Put(':id')
  async updateViaPut(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateRatingSchema)) body: UpdateRatingBody,
  ) {
    const result = await this.service.updateRating(id, user.id, body);
    return ApiResponse.success(result, 'Rating updated');
  }

  @Patch(':id')
  async updateViaPatch(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateRatingSchema)) body: UpdateRatingBody,
  ) {
    const result = await this.service.updateRating(id, user.id, body);
    return ApiResponse.success(result, 'Rating updated');
  }

  // Delete a rating
  @Delete(':id')
  async deleteRating(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.service.deleteRating(id, user.id);
    return ApiResponse.success(null, 'Rating deleted');
  }

  // ── Admin routes ────────────────────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListRatings(
    @Query('page') pageQuery?: string,
    @Query('limit') limitQuery?: string,
    @Query('providerId') providerId?: string,
    @Query('rating') rating?: string,
    @Query('isVisible') isVisible?: string,
  ) {
    const page = Number(pageQuery) || 1;
    const limit = Number(limitQuery) || 20;
    const filters = {
      providerId: providerId ? String(providerId) : undefined,
      rating: rating ? Number(rating) : undefined,
      isVisible: isVisible ? String(isVisible) : undefined,
    };
    const result = await this.service.adminListRatings(page, limit, filters);
    return ApiResponse.paginated(result);
  }

  @Roles('admin')
  @Get('admin/stats')
  async adminGetStats() {
    const stats = await this.service.adminGetStats();
    return ApiResponse.success(stats, 'Rating stats');
  }

  @Roles('admin')
  @Delete('admin/:id')
  async adminDeleteRating(@Param('id') id: string) {
    await this.service.adminDeleteRating(id);
    return ApiResponse.success(null, 'Rating deleted');
  }

  @Roles('admin')
  @Patch('admin/:id/visibility')
  async adminToggleVisibility(
    @Param('id') id: string,
    @Body() body: { isVisible?: boolean; reason?: string },
  ) {
    const { isVisible, reason } = body;
    const result = await this.service.adminToggleVisibility(
      id,
      isVisible as boolean,
      reason,
    );
    return ApiResponse.success(
      result,
      isVisible ? 'Rating made visible' : 'Rating hidden',
    );
  }
}
