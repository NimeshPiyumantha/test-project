/**
 * Ported from service.controller.ts + service.routes.ts.
 * Base path (frozen): /api/v1/services
 *
 * Route DECLARATION ORDER is preserved from service.routes.ts (the provider
 * `/provider/my-services` literal is declared BEFORE `/:id`; the admin `/admin/*`
 * routes keep their original position after the `/:id` param routes).
 *
 *   GET    /                          @Public (optional-auth)  serviceQuerySchema
 *   GET    /provider/my-services      @Roles('provider')
 *   GET    /:id                       @Public (optional-auth)
 *   POST   /:id/click                 authenticated
 *   POST   /:id/brochure-download     authenticated
 *   GET    /:id/delete-refund-impact  @Roles('provider')
 *   POST   /                          @Roles('provider')  (multipart: brochure, coverImage) createServiceSchema
 *   PUT    /:id                       @Roles('provider')  (multipart)                       ┐ same handler
 *   PATCH  /:id                       @Roles('provider')  (multipart) updateServiceSchema   ┘ + validation
 *   DELETE /:id                       @Roles('provider')
 *   PATCH  /:id/status                @Roles('admin')
 *   DELETE /admin/:id                 @Roles('admin')
 *   GET    /admin/stats               @Roles('admin')
 *   GET    /admin/all                 @Roles('admin')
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
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ZodError, type ZodType } from 'zod';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import {
  FileStorageService,
  type IStoredFile,
} from '../../files/file-storage.service';
import { ServiceService } from '../application/service.service';
import {
  serviceUploadMulterOptions,
  ValidateUploadedFilesInterceptor,
} from './service.upload';
import {
  createServiceSchema,
  updateServiceSchema,
  serviceQuerySchema,
  type CreateServiceBody,
  type UpdateServiceBody,
} from '../dto/service.validation';

type ServiceUploadFiles =
  | {
      brochure?: Express.Multer.File[];
      coverImage?: Express.Multer.File[];
    }
  | undefined;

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

@Controller('services')
export class ServiceController {
  constructor(
    private readonly service: ServiceService,
    private readonly files: FileStorageService,
  ) {}

  // ── Helper: extract uploaded files from multer ──────────────
  private async extractServiceFiles(
    files: ServiceUploadFiles,
    ownerId?: string,
  ): Promise<Record<string, IStoredFile>> {
    if (!files) return {};

    const data: Record<string, IStoredFile> = {};

    if (files.brochure?.[0]) {
      data.brochure = await this.files.storeFileFromMulter(files.brochure[0], {
        ownerId,
        category: 'documents',
      });
    }
    if (files.coverImage?.[0]) {
      data.coverImage = await this.files.storeFileFromMulter(files.coverImage[0], {
        ownerId,
        category: 'images',
      });
    }

    return data;
  }

  // ── Public: List services with filters ────────────────────
  @Public()
  @Get()
  async listServices(@Query() rawQuery: unknown, @CurrentUser() user?: AuthUser) {
    parseQuery(serviceQuerySchema, rawQuery);
    const canSeeTest = await this.service.canViewerSeeTest(user);
    const isAdmin = user?.role === 'admin';
    const result = await this.service.listServices(rawQuery as any, {
      canSeeTest,
      isAdmin,
    });
    return ApiResponse.paginated(result);
  }

  // ── Provider: Get own services ────────────────────────────
  @Roles('provider')
  @Get('provider/my-services')
  async getMyServices(
    @Query('page') pageRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const providerId = await this.service.resolveProviderId(user.id);
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 10;
    const result = await this.service.getServicesByProvider(providerId, page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Public: Get service by ID ─────────────────────────────
  @Public()
  @Get(':id')
  async getServiceById(@Param('id') id: string, @CurrentUser() user?: AuthUser) {
    const canSeeTest = await this.service.canViewerSeeTest(user);
    const isAdmin = user?.role === 'admin';
    const data = await this.service.getServiceById(id, { canSeeTest, isAdmin });
    return ApiResponse.success(data);
  }

  // ── Public: Track click ───────────────────────────────────
  @Post(':id/click')
  async trackClick(@Param('id') id: string) {
    await this.service.incrementClickCount(id);
    return ApiResponse.success(null, 'Click tracked');
  }

  // ── Public: Track brochure download ───────────────────────
  @Post(':id/brochure-download')
  async trackBrochureDownload(@Param('id') id: string) {
    await this.service.incrementBrochureDownload(id);
    return ApiResponse.success(null, 'Brochure download tracked');
  }

  // ── Provider: Check delete refund impact ──────────────────
  @Roles('provider')
  @Get(':id/delete-refund-impact')
  async getDeleteRefundImpact(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const providerId = await this.service.resolveProviderId(user.id);
    const data = await this.service.getDeleteRefundImpact(id, providerId);
    return ApiResponse.success(data);
  }

  // ── Provider: Create service listing (multipart/form-data) ─
  @Roles('provider')
  @Post()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'brochure', maxCount: 1 },
        { name: 'coverImage', maxCount: 1 },
      ],
      serviceUploadMulterOptions,
    ),
    ValidateUploadedFilesInterceptor,
  )
  async createService(
    @UploadedFiles() files: ServiceUploadFiles,
    @Body(new ZodBodyPipe(createServiceSchema)) body: CreateServiceBody,
    @CurrentUser() user: AuthUser,
  ) {
    const providerId = await this.service.resolveProviderId(user.id);
    const fileData = await this.extractServiceFiles(files, user.id);
    const data = await this.service.createService(providerId, {
      ...(body as Record<string, unknown>),
      ...fileData,
    } as any);
    return ApiResponse.created(data, 'Service listing created successfully');
  }

  // ── Provider: Update own service (multipart/form-data) ─────
  @Roles('provider')
  @Put(':id')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'brochure', maxCount: 1 },
        { name: 'coverImage', maxCount: 1 },
      ],
      serviceUploadMulterOptions,
    ),
    ValidateUploadedFilesInterceptor,
  )
  async updateServiceViaPut(
    @Param('id') id: string,
    @UploadedFiles() files: ServiceUploadFiles,
    @Body(new ZodBodyPipe(updateServiceSchema)) body: UpdateServiceBody,
    @CurrentUser() user: AuthUser,
  ) {
    return this.doUpdate(id, files, body, user);
  }

  @Roles('provider')
  @Patch(':id')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'brochure', maxCount: 1 },
        { name: 'coverImage', maxCount: 1 },
      ],
      serviceUploadMulterOptions,
    ),
    ValidateUploadedFilesInterceptor,
  )
  async updateServiceViaPatch(
    @Param('id') id: string,
    @UploadedFiles() files: ServiceUploadFiles,
    @Body(new ZodBodyPipe(updateServiceSchema)) body: UpdateServiceBody,
    @CurrentUser() user: AuthUser,
  ) {
    return this.doUpdate(id, files, body, user);
  }

  private async doUpdate(
    id: string,
    files: ServiceUploadFiles,
    body: UpdateServiceBody,
    user: AuthUser,
  ) {
    const providerId = await this.service.resolveProviderId(user.id);
    const fileData = await this.extractServiceFiles(files, user.id);
    const data = await this.service.updateService(id, providerId, {
      ...(body as Record<string, unknown>),
      ...fileData,
    } as any);
    return ApiResponse.success(data, 'Service listing updated successfully');
  }

  // ── Provider: Delete own service ──────────────────────────
  @Roles('provider')
  @Delete(':id')
  async deleteService(
    @Param('id') id: string,
    @Body() body: { deletionReason?: unknown } | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    const providerId = await this.service.resolveProviderId(user.id);
    const deletionReason =
      typeof body?.deletionReason === 'string' ? body.deletionReason : '';
    await this.service.deleteService(id, providerId, deletionReason);
    return ApiResponse.noContent();
  }

  // ── Admin: Update service status ──────────────────────────
  @Roles('admin')
  @Patch(':id/status')
  async adminUpdateStatus(
    @Param('id') id: string,
    @Body() body: { status?: unknown },
  ) {
    if (!body.status) {
      throw ApiException.badRequest('Status is required');
    }
    const validStatuses = ['draft', 'active', 'archived'];
    if (!validStatuses.includes(body.status as string)) {
      throw ApiException.badRequest(
        `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
      );
    }
    const data = await this.service.adminUpdateStatus(id, body.status as string);
    return ApiResponse.success(data, 'Service status updated successfully');
  }

  // ── Admin: Delete any service ─────────────────────────────
  @Roles('admin')
  @Delete('admin/:id')
  async adminDeleteService(@Param('id') id: string) {
    await this.service.adminDeleteService(id);
    return ApiResponse.noContent();
  }

  // ── Admin: service stats ────────────────────────────────────
  @Roles('admin')
  @Get('admin/stats')
  async getAdminStats() {
    const stats = await this.service.getAdminStats();
    return ApiResponse.success(stats);
  }

  // ── Admin: list all services ────────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListAll(
    @Query('page') pageRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('status') statusRaw: string | undefined,
  ) {
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;
    const status = statusRaw ? String(statusRaw) : undefined;
    const result = await this.service.adminListAll(page, limit, status);
    return ApiResponse.paginated(result);
  }
}
