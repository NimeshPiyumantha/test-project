/**
 * Ported from custom-request.controller.ts + custom-request.routes.ts.
 * Base path (frozen): /api/v1/custom-requests
 *
 *   POST   /                    authenticated — multipart or JSON (attachments[] + body)
 *   GET    /                    authenticated — list my requests
 *   GET    /provider/incoming   @Roles('provider')   (declared BEFORE /:id — not shadowed)
 *   GET    /:id                 authenticated
 *   PATCH  /:id                 authenticated — multipart or JSON (owner, editable statuses)
 *   PATCH  /:id/cancel          authenticated
 *   POST   /:id/action          @Roles('provider')  (deprecated → 400)
 *
 * The admin custom-request routes (GET/PATCH /admin/custom-requests…) live in the
 * admin module's route table in the backend; they call CustomRequestService's
 * admin* methods, which are ported + exported here. They are NOT declared on this
 * controller (base path differs) and land with the admin-module port.
 *
 * Multipart: FilesInterceptor('attachments', 10) buffers the files, then
 * CustomRequestUploadInterceptor validates them + normalises the JSON `body`
 * field, so the ZodBodyPipe sees a uniform body (parity with the Express chain
 * upload → validateUploadedFiles → parseMultipartJsonBody → validate).
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import {
  FileStorageService,
  type UploadedFileInput,
} from '../../files/file-storage.service';
import { CustomRequestService } from '../application/custom-request.service';
import { ZodQueryPipe } from '../dto/zod-query.pipe';
import {
  attachmentsMulterOptions,
  CustomRequestUploadInterceptor,
} from './custom-request.upload';
import {
  createCustomRequestSchema,
  customRequestActionBodySchema,
  customRequestQuerySchema,
  updateCustomRequestBodySchema,
  type CreateCustomRequestBody,
  type CustomRequestActionBody,
  type CustomRequestQuery,
  type UpdateCustomRequestBody,
} from '../dto/custom-request.validation';

type MulterFile = UploadedFileInput & { fieldname: string };

@Controller('custom-requests')
export class CustomRequestController {
  constructor(
    private readonly service: CustomRequestService,
    private readonly fileStorage: FileStorageService,
  ) {}

  // ── User: Create custom request ──────────────────────────
  @Post()
  @UseInterceptors(
    FilesInterceptor('attachments', 10, attachmentsMulterOptions),
    CustomRequestUploadInterceptor,
  )
  async createCustomRequest(
    @UploadedFiles() files: MulterFile[] | undefined,
    @Body(new ZodBodyPipe(createCustomRequestSchema)) body: CreateCustomRequestBody,
    @CurrentUser() user: AuthUser,
  ) {
    const userId = user.id;

    const attachments = files?.length
      ? await Promise.all(
          files.map((f) =>
            this.fileStorage.storeFileFromMulter(f, {
              ownerId: userId,
              category: 'documents',
            }),
          ),
        )
      : [];

    const data = await this.service.createCustomRequest(userId, body, attachments);
    return ApiResponse.created(data, 'Custom request created successfully');
  }

  // ── User: List my custom requests ────────────────────────
  @Get()
  async listMyRequests(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(customRequestQuerySchema)) query: CustomRequestQuery,
  ) {
    const result = await this.service.listUserRequests(user.id, query);
    return ApiResponse.paginated(result);
  }

  // ── Provider: List incoming custom requests (before /:id) ─
  @Roles('provider')
  @Get('provider/incoming')
  async listProviderIncoming(
    @CurrentUser() user: AuthUser,
    @Query(new ZodQueryPipe(customRequestQuerySchema)) query: CustomRequestQuery,
  ) {
    const result = await this.service.listProviderIncoming(user.id, query);
    return ApiResponse.paginated(result);
  }

  // ── User: Get single request ─────────────────────────────
  @Get(':id')
  async getRequestById(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const role = (user.role as string) || 'user';
    const data = await this.service.getRequestById(id, user.id, role);
    return ApiResponse.success(data);
  }

  // ── User: Update request ─────────────────────────────────
  @Patch(':id')
  @UseInterceptors(
    FilesInterceptor('attachments', 10, attachmentsMulterOptions),
    CustomRequestUploadInterceptor,
  )
  async updateRequest(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateCustomRequestBodySchema)) body: UpdateCustomRequestBody,
    @CurrentUser() user: AuthUser,
  ) {
    const data = await this.service.updateCustomRequest(id, user.id, body);
    return ApiResponse.success(data, 'Custom request updated');
  }

  // ── User: Cancel request ─────────────────────────────────
  @Patch(':id/cancel')
  async cancelRequest(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const data = await this.service.cancelRequest(id, user.id);
    return ApiResponse.success(data, 'Custom request cancelled');
  }

  // ── Provider: Action (confirm/reject) ────────────────────
  @Roles('provider')
  @Post(':id/action')
  async handleAction(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(customRequestActionBodySchema)) body: CustomRequestActionBody,
    @CurrentUser() user: AuthUser,
  ) {
    const { action, reason, rejectionReason } = body;
    const data = await this.service.handleAction(
      id,
      user.id,
      action,
      reason || rejectionReason,
    );
    return ApiResponse.success(data, `Custom request ${action}ed`);
  }
}
