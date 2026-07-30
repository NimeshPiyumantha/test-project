/**
 * Ported from payment.controller.ts + payment.routes.ts.
 * Base path (frozen): /api/v1/payments
 *
 * Route DECLARATION ORDER mirrors the Express router exactly — the named
 * provider/admin/verify-session routes are declared BEFORE the catch-all
 * GET `/:id` so they are matched first.
 *
 *   POST   /webhook                      @Public (signature-verified; raw {received:true})
 *   POST   /create-order                 auth              createOrderSchema
 *   POST   /checkout                     auth              checkoutBookingSchema
 *   POST   /checkout/saved-card          auth
 *   GET    /                             auth              paymentQuerySchema
 *   GET    /verify-session/:sessionId    auth
 *   POST   /:id/request-refund           auth              userRefundRequestSchema
 *   PATCH  /:id/upload-proof             auth  (multipart: paymentProof)
 *   GET    /provider/transactions        @Roles('provider') providerTransactionsQuerySchema
 *   GET    /provider/earnings            @Roles('provider') providerEarningsQuerySchema
 *   GET    /provider/summary             @Roles('provider')
 *   GET    /provider/refund-requests     @Roles('provider')
 *   POST   /:id/provider-respond-refund  @Roles('provider')
 *   GET    /admin/all                    @Roles('admin')    paymentQuerySchema
 *   GET    /admin/summary                @Roles('admin')
 *   GET    /admin/economics              @Roles('admin')
 *   PATCH  /admin/economics              @Roles('admin')    paymentEconomicsSchema
 *   PATCH  /admin/:id/refund             @Roles('admin')    refundSchema
 *   GET    /admin/refund-requests        @Roles('admin')
 *   POST   /admin/:id/approve-refund     @Roles('admin')
 *   POST   /admin/:id/reject-refund      @Roles('admin')    refundSchema
 *   PATCH  /admin/:id/payout             @Roles('admin')
 *   PATCH  /admin/:id/confirm            @Roles('admin')
 *   GET    /admin/revenue                @Roles('admin')
 *   GET    /admin/payouts                @Roles('admin')
 *   GET    /:id                          auth
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from '../dto/zod-query.pipe';
import { FileStorageService } from '../../files/file-storage.service';
import { PaymentService } from '../application/payment.service';
import {
  paymentUploadMulterOptions,
  ValidateUploadedFilesInterceptor,
} from './payment.upload';
import {
  createOrderSchema,
  checkoutBookingSchema,
  paymentQuerySchema,
  paymentEconomicsSchema,
  providerEarningsQuerySchema,
  providerTransactionsQuerySchema,
  refundBodySchema,
  userRefundRequestBodySchema,
} from '../dto/payment.validation';

@Controller('payments')
export class PaymentController {
  constructor(
    private readonly service: PaymentService,
    private readonly files: FileStorageService,
  ) {}

  // ── Gateway webhook (no auth — verified by signature) ─────
  @Public()
  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(@Body() body: any) {
    const { paymentId, transactionId } = body;
    if (!paymentId || !transactionId) {
      throw ApiException.badRequest('Missing paymentId or transactionId');
    }

    await this.service.confirmPayment(paymentId, transactionId, body);
    return { received: true };
  }

  // ── User: Create payment order ────────────────────────────
  @Post('create-order')
  async createOrder(
    @CurrentUser('id') userId: string,
    @Body(new ZodBodyPipe(createOrderSchema)) body: any,
  ) {
    const data = await this.service.createOrder(userId, body);
    return ApiResponse.created(data, 'Payment order created');
  }

  // ── User: Stripe Checkout for booking ─────────────────────
  @Post('checkout')
  async checkoutBooking(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBodyPipe(checkoutBookingSchema)) body: any,
  ) {
    const data = await this.service.checkoutBooking(user.id, user.email, user.name, {
      bookingId: body.bookingId,
    });
    return ApiResponse.success(data, 'Checkout session created');
  }

  // ── User: Stripe Checkout with saved card for booking ────
  @Post('checkout/saved-card')
  async checkoutBookingWithSavedCard(@CurrentUser() user: AuthUser, @Body() body: any) {
    const data = await this.service.checkoutBookingWithSavedCard(
      user.id,
      user.email,
      user.name,
      { bookingId: body.bookingId, paymentMethodId: body.paymentMethodId },
    );
    return ApiResponse.success(data, 'Payment processed');
  }

  // ── User: List my payments ────────────────────────────────
  @Get()
  async listMyPayments(
    @CurrentUser('id') userId: string,
    @Query(new ZodQueryPipe(paymentQuerySchema)) query: any,
  ) {
    const result = await this.service.listUserPayments(userId, query);
    return ApiResponse.paginated(result);
  }

  // ── User: Force-verify a checkout session (webhook fallback) ──
  @Get('verify-session/:sessionId')
  async verifyPaymentBySession(
    @CurrentUser('id') userId: string,
    @Param('sessionId') sessionId: string,
  ) {
    const resolvedSessionId = String(sessionId ?? '');
    if (!resolvedSessionId) {
      throw ApiException.badRequest('sessionId is required');
    }

    const payment = await this.service.verifyAndFetchPaymentBySession(
      userId,
      resolvedSessionId,
    );
    return ApiResponse.success(payment, 'Payment session verified');
  }

  // ── User: Submit refund request (admin-gated) ─────────────
  @Post(':id/request-refund')
  async userRequestRefund(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(userRefundRequestBodySchema)) body: any,
  ) {
    const data = await this.service.userRequestRefund(id, userId, body.reason);
    return ApiResponse.success(
      data,
      'Refund request submitted — an admin will review it shortly.',
    );
  }

  // ── User: Upload payment proof (pay-later) ────────────────
  @Patch(':id/upload-proof')
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'paymentProof', maxCount: 1 }],
      paymentUploadMulterOptions,
    ),
    ValidateUploadedFilesInterceptor,
  )
  async uploadPaymentProof(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @UploadedFiles() files: { paymentProof?: Express.Multer.File[] } | undefined,
  ) {
    if (!files?.paymentProof?.[0]) {
      throw ApiException.badRequest('Payment proof file is required');
    }

    const proofFile = await this.files.storeFileFromMulter(files.paymentProof[0], {
      ownerId: userId,
      category: 'documents',
    });
    const data = await this.service.uploadPaymentProof(id, userId, proofFile);
    return ApiResponse.success(data, 'Payment proof uploaded');
  }

  // ── Provider: Transaction history (all statuses) ──────────
  @Roles('provider')
  @Get('provider/transactions')
  async listProviderTransactions(
    @CurrentUser('id') userId: string,
    @Query(new ZodQueryPipe(providerTransactionsQuerySchema)) query: any,
  ) {
    const providerId = await this.service.resolveProviderId(userId);
    const result = await this.service.listProviderTransactions(providerId, query);
    return ApiResponse.paginated(result);
  }

  // ── Provider: Earnings (paid only) ────────────────────────
  @Roles('provider')
  @Get('provider/earnings')
  async listProviderEarnings(
    @CurrentUser('id') userId: string,
    @Query(new ZodQueryPipe(providerEarningsQuerySchema)) query: any,
  ) {
    const providerId = await this.service.resolveProviderId(userId);
    const result = await this.service.listProviderEarnings(providerId, query);
    return ApiResponse.paginated(result);
  }

  @Roles('provider')
  @Get('provider/summary')
  async getProviderSummary(@CurrentUser('id') userId: string) {
    const providerId = await this.service.resolveProviderId(userId);
    const data = await this.service.getProviderSummary(providerId);
    return ApiResponse.success(data);
  }

  // ── Provider: Refund-request inbox ────────────────────────
  @Roles('provider')
  @Get('provider/refund-requests')
  async listProviderRefundRequests(
    @CurrentUser('id') providerUserId: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const result = await this.service.listProviderRefundRequests(providerUserId, {
      status: status ? String(status) : undefined,
      page: Number(page) || 1,
      limit: Number(limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  // ── Provider: Respond to a refund request (agree / dispute) ──
  @Roles('provider')
  @Post(':id/provider-respond-refund')
  async providerRespondRefund(
    @CurrentUser('id') providerUserId: string,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const data = await this.service.providerRespondRefund(
      id,
      providerUserId,
      body.decision,
      body.note,
    );
    return ApiResponse.success(
      data,
      'Response submitted — admin will make the final call.',
    );
  }

  // ── Admin: List all payments ──────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListPayments(
    @Query(new ZodQueryPipe(paymentQuerySchema)) query: any,
  ) {
    const result = await this.service.adminListPayments(query);
    return ApiResponse.paginated(result);
  }

  // ── Admin: Platform summary ───────────────────────────────
  @Roles('admin')
  @Get('admin/summary')
  async adminGetSummary() {
    const data = await this.service.adminGetSummary();
    return ApiResponse.success(data);
  }

  @Roles('admin')
  @Get('admin/economics')
  async adminGetEconomics() {
    const data = await this.service.getPaymentEconomicsConfig();
    return ApiResponse.success(data, 'Payment economics config');
  }

  @Roles('admin')
  @Patch('admin/economics')
  async adminUpdateEconomics(
    @CurrentUser('id') adminId: string,
    @Body(new ZodBodyPipe(paymentEconomicsSchema)) body: any,
  ) {
    const data = await this.service.updatePaymentEconomicsConfig(body, adminId);
    return ApiResponse.success(data, 'Payment economics config updated');
  }

  // ── Admin: Refund payment ─────────────────────────────────
  @Roles('admin')
  @Patch('admin/:id/refund')
  async refundPayment(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(refundBodySchema)) body: any,
  ) {
    const data = await this.service.refundPayment(id, body.reason, body.amount);
    return ApiResponse.success(
      data,
      'Refund initiated — confirmation will follow via webhook',
    );
  }

  // ── Admin: List refund requests in moderation queue ──────
  @Roles('admin')
  @Get('admin/refund-requests')
  async adminListRefundRequests(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const result = await this.service.adminListRefundRequests({
      status: status ? String(status) : undefined,
      page: Number(page) || 1,
      limit: Number(limit) || 20,
    });
    return ApiResponse.paginated(result);
  }

  // ── Admin: Approve a pending refund request ──────────────
  @Roles('admin')
  @Post('admin/:id/approve-refund')
  async adminApproveRefundRequest(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
  ) {
    const data = await this.service.adminApproveRefundRequest(id, adminId);
    return ApiResponse.success(data, 'Refund approved — gateway refund initiated');
  }

  // ── Admin: Reject a pending refund request ───────────────
  @Roles('admin')
  @Post('admin/:id/reject-refund')
  async adminRejectRefundRequest(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(refundBodySchema)) body: any,
  ) {
    const data = await this.service.adminRejectRefundRequest(id, adminId, body.reason);
    return ApiResponse.success(data, 'Refund request rejected');
  }

  // ── Admin: Mark provider payout as paid ───────────────────
  @Roles('admin')
  @Patch('admin/:id/payout')
  async markProviderPaid(@Param('id') id: string) {
    const data = await this.service.markProviderPaid(id);
    return ApiResponse.success(data, 'Provider payout marked as paid');
  }

  // ── Admin: Manually confirm pay-later payment ─────────────
  @Roles('admin')
  @Patch('admin/:id/confirm')
  async adminConfirmPayment(@Param('id') id: string) {
    const data = await this.service.adminConfirmPayment(id);
    return ApiResponse.success(data, 'Payment confirmed');
  }

  // ── Admin: Revenue time-series ──────────────────────────────
  @Roles('admin')
  @Get('admin/revenue')
  async adminGetRevenue(
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const data = await this.service.adminGetRevenue({
      period: period ? String(period) : undefined,
      from: from ? String(from) : undefined,
      to: to ? String(to) : undefined,
    });
    return ApiResponse.success(data, 'Revenue data');
  }

  // ── Admin: Payouts grouped by provider ──────────────────────
  @Roles('admin')
  @Get('admin/payouts')
  async adminGetPayouts(
    @Query('groupBy') groupBy?: string,
    @Query('payoutStatus') payoutStatus?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const data = await this.service.adminGetPayouts({
      groupBy: groupBy ? String(groupBy) : undefined,
      payoutStatus: payoutStatus ? String(payoutStatus) : undefined,
      page: Number(page) || 1,
      limit: Number(limit) || 20,
    });
    return ApiResponse.success(data, 'Payout data');
  }

  // ── Single payment (after named routes) ───────────────────
  @Get(':id')
  async getPaymentById(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const role = (user as any).role || 'user';
    const data = await this.service.getPaymentById(id, user.id, role);
    return ApiResponse.success(data);
  }
}
