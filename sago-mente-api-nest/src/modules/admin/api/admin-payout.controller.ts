/**
 * Ported from admin.routes.ts (the `/admin/payout-requests*` block) + the admin*
 * handlers of payout.controller.ts. Base path (frozen): /api/v1/admin —
 * guarded @Roles('admin') (class-level).
 *
 * Declaration order (frozen, copied from admin.routes.ts):
 *   GET   /payout-requests                  validate(adminListPayoutRequestsSchema)
 *   GET   /payout-requests/:id              validate(payoutRequestIdSchema)
 *   PATCH /payout-requests/:id/approve      validate(approvePayoutRequestSchema)
 *   PATCH /payout-requests/:id/complete     upload.single("transferReceipt")
 *                                           → validateUploadedFiles
 *                                           → validate(completePayoutRequestSchema)
 *   PATCH /payout-requests/:id/reject       validate(rejectPayoutRequestSchema)
 *
 * These routes call PayoutService's admin* methods (ported + exported by
 * PayoutModule). Each backend route runs the `validate` middleware, which parses
 * the WHOLE `{ body, query, params }` in one pass — reproduced faithfully by
 * `validateRequest(schema, req)` (see dto/validate-request.ts) rather than the
 * per-segment Zod pipes, which cannot express a combined params+body schema.
 *
 * The admin validation schemas are imported from the payout module's dto (they are
 * exported there specifically to back these admin routes). The `/complete` route's
 * transfer-receipt file is stored through FileStorageService.storeFileFromMulter,
 * mirroring the backend `storeFileFromMulter(req.file)`.
 */
import {
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { PayoutService } from '../../payout/application/payout.service';
import { FileStorageService } from '../../files/file-storage.service';
import {
  adminListPayoutRequestsSchema,
  payoutRequestIdSchema,
  approvePayoutRequestSchema,
  completePayoutRequestSchema,
  rejectPayoutRequestSchema,
} from '../../payout/dto/payout.validation';
import { validateRequest } from '../dto/validate-request';
import {
  payoutReceiptUploadMulterOptions,
  ValidateUploadedFilesInterceptor,
} from './admin.upload';

@Roles('admin')
@Controller('admin')
export class AdminPayoutController {
  constructor(
    private readonly service: PayoutService,
    private readonly files: FileStorageService,
  ) {}

  // ── Admin: List Payout Requests ───────────────────────────
  @Get('payout-requests')
  async listAdminPayoutRequests(@Req() req: Request) {
    validateRequest(adminListPayoutRequestsSchema, req);
    const data = await this.service.listAdminPayoutRequests(req.query);
    return ApiResponse.paginated(data);
  }

  // ── Admin: Get Payout Request Details ─────────────────────
  @Get('payout-requests/:id')
  async getAdminPayoutRequestDetails(
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    validateRequest(payoutRequestIdSchema, req);
    const data = await this.service.getAdminPayoutRequestDetails(id);
    return ApiResponse.success(data);
  }

  // ── Admin: Approve Payout Request ─────────────────────────
  @Patch('payout-requests/:id/approve')
  async approveAdminPayoutRequest(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const body = validateRequest<{ adminTransferNotes?: string }>(
      approvePayoutRequestSchema,
      req,
    );
    const { adminTransferNotes } = body || {};

    const data = await this.service.approveAdminPayoutRequest(
      id,
      user.id,
      user.email,
      adminTransferNotes,
    );

    return ApiResponse.success(data, 'Payout request approved successfully');
  }

  // ── Admin: Complete Payout Request ────────────────────────
  @Patch('payout-requests/:id/complete')
  @UseInterceptors(
    FileInterceptor('transferReceipt', payoutReceiptUploadMulterOptions),
    ValidateUploadedFilesInterceptor,
  )
  async completeAdminPayoutRequest(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    const body = validateRequest<{
      bankTransferReference: string;
      adminTransferNotes?: string;
    }>(completePayoutRequestSchema, req);
    const { bankTransferReference, adminTransferNotes } = body || {};

    if (!file) {
      throw ApiException.badRequest('Transfer receipt is required');
    }

    const transferReceipt = await this.files.storeFileFromMulter(file);

    const data = await this.service.completeAdminPayoutRequest(
      id,
      user.id,
      user.email,
      {
        bankTransferReference,
        adminTransferNotes,
        transferReceipt,
      },
    );

    return ApiResponse.success(data, 'Payout request completed successfully');
  }

  // ── Admin: Reject Payout Request ──────────────────────────
  @Patch('payout-requests/:id/reject')
  async rejectAdminPayoutRequest(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const body = validateRequest<{
      rejectionReason: string;
      adminNotes?: string;
    }>(rejectPayoutRequestSchema, req);
    const { rejectionReason, adminNotes } = body || {};

    const data = await this.service.rejectAdminPayoutRequest(
      id,
      user.id,
      user.email,
      {
        rejectionReason,
        adminNotes,
      },
    );

    return ApiResponse.success(data, 'Payout request rejected successfully');
  }
}
