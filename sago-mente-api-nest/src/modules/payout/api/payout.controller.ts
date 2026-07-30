/**
 * Ported from payout.controller.ts + payout.routes.ts (the PROVIDER routes only).
 * Base path (frozen): /api/v1/providers — mounted BEFORE the provider router so
 * the static `/payout-requests` paths are not swallowed by provider's `/:id`
 * (see routes/index.ts). The synthesis step must import PayoutModule BEFORE
 * ProviderModule to preserve that registration order.
 *
 *   POST /payout-requests       @Roles('provider')  createPayoutRequest
 *   GET  /payout-requests       @Roles('provider')  listProviderPayoutRequests  — validate(query)
 *   GET  /payout-requests/:id   @Roles('provider')  getProviderPayoutRequestDetails — validate(params)
 *
 * The ADMIN payout routes (GET/PATCH /admin/payout-requests…) live in the
 * backend's admin route table (admin.routes.ts). They call PayoutService's
 * admin* methods, which are ported + exported here. They are NOT declared on
 * this controller (base path differs) and land with the admin-module port —
 * mirroring how the proposal / custom-request modules leave their /admin routes
 * to the admin module. See blockers.
 *
 * The provider LIST route intentionally returns a RAW `{ success: true, ...data }`
 * object (backend `res.json({ success: true, ...data })`) — NOT the ApiResponse
 * paginated envelope — so its bytes stay frozen (data already carries
 * `summary` / `data` / `pagination`).
 */
import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodQueryPipe } from '../../invoice/api/zod-query.pipe';
import { ZodParamPipe } from './zod-param.pipe';
import { PayoutService } from '../application/payout.service';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  providerListPayoutRequestsSchema,
  payoutRequestIdSchema,
} from '../dto/payout.validation';

@Controller('providers')
export class PayoutController {
  constructor(
    private readonly service: PayoutService,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
  ) {}

  private async resolveProviderId(userId: string): Promise<string> {
    const provider = await this.Provider.findOne({ userId }).select('_id').lean();
    if (!provider) throw ApiException.notFound('Provider profile not found');
    return provider._id.toString();
  }

  // ── Provider: Create Payout Request ───────────────────────
  @Roles('provider')
  @Post('payout-requests')
  async createPayoutRequest(@CurrentUser() user: AuthUser) {
    const providerId = await this.resolveProviderId(user.id);
    const data = await this.service.createPayoutRequest(providerId);
    return ApiResponse.created(data, 'Payout request created successfully');
  }

  // ── Provider: List Payout Requests ────────────────────────
  @Roles('provider')
  @Get('payout-requests')
  async listProviderPayoutRequests(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(providerListPayoutRequestsSchema)) query: any,
  ) {
    const providerId = await this.resolveProviderId(user.id);
    const data = await this.service.listProviderPayoutRequests(providerId, query);
    return { success: true, ...data };
  }

  // ── Provider: Get Payout Request Details ──────────────────
  @Roles('provider')
  @Get('payout-requests/:id')
  async getProviderPayoutRequestDetails(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodParamPipe(payoutRequestIdSchema)) id: string,
  ) {
    const providerId = await this.resolveProviderId(user.id);
    const data = await this.service.getProviderPayoutRequestDetails(id, providerId);
    return ApiResponse.success(data);
  }
}
