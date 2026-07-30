/**
 * Ported from invoice.controller.ts + invoice.routes.ts.
 * Base path (frozen): /api/v1/invoices
 *
 *   GET  /              (authenticated)      listMyInvoices        — validate(query)
 *   GET  /provider/my   @Roles('provider')   listProviderInvoices  — validate(query)
 *   GET  /admin/all     @Roles('admin')      adminListInvoices     — no validation
 *   POST /generate      @Roles('admin')      generateInvoice       — validate(body)
 *   GET  /:id           (authenticated)      getInvoiceById
 *   GET  /:id/download  (authenticated)      downloadInvoice
 *
 * Declaration order is frozen: the static GET routes are declared BEFORE the
 * `/:id` param route so Nest registers them first (Express matches in order).
 */
import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from './zod-query.pipe';
import { InvoiceService } from '../application/invoice.service';
import {
  invoiceQuerySchema,
  generateInvoiceSchema,
  type GenerateInvoiceBody,
} from '../dto/invoice.validation';

@Controller('invoices')
export class InvoiceController {
  constructor(private readonly service: InvoiceService) {}

  // ── User: List my invoices ────────────────────────────────
  @Get()
  async listMyInvoices(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(invoiceQuerySchema)) query: any,
  ) {
    const userId = user.id;
    const result = await this.service.listUserInvoices(userId, query);
    return ApiResponse.paginated(result);
  }

  // ── Provider: List invoices for my services ──────────────
  @Roles('provider')
  @Get('provider/my')
  async listProviderInvoices(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(invoiceQuerySchema)) query: any,
  ) {
    const authUserId = user.id;
    const result = await this.service.listProviderInvoices(authUserId, query);
    return ApiResponse.paginated(result);
  }

  // ── Admin: List all invoices ────────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListInvoices(@Query() query: any) {
    const result = await this.service.adminListInvoices(query);
    return ApiResponse.paginated(result);
  }

  // ── Admin: Generate invoice for a payment ─────────────────
  @Roles('admin')
  @Post('generate')
  async generateInvoice(
    @Body(new ZodBodyPipe(generateInvoiceSchema)) body: GenerateInvoiceBody,
  ) {
    const data = await this.service.generateInvoice(body.paymentId);
    return ApiResponse.created(data, 'Invoice generated');
  }

  // ── Get invoice by ID ─────────────────────────────────────
  @Get(':id')
  async getInvoiceById(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const requesterId = user.id;
    const role = (user as any).role || 'user';
    const data = await this.service.getInvoiceById(id, requesterId, role);
    return ApiResponse.success(data);
  }

  // ── Download invoice PDF ──────────────────────────────────
  @Get(':id/download')
  async downloadInvoice(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const requesterId = user.id;
    const role = (user as any).role || 'user';
    const data = await this.service.getInvoiceForDownload(id, requesterId, role);
    // TODO: Generate actual PDF with pdfkit and stream it
    // For now, return JSON data
    return ApiResponse.success(data, 'Invoice data (PDF generation TODO)');
  }
}
