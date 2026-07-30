/**
 * Ported from proposal.controller.ts + proposal.routes.ts.
 * Base path (frozen): /api/v1/proposals — declaration order preserved.
 *
 *   POST  /:customRequestId        @Roles('provider')  (multipart: proposalDocument)
 *   GET   /provider/my-proposals   @Roles('provider')
 *   GET   /request/:customRequestId (authenticated)
 *   PATCH /:id/accept              (authenticated)
 *
 * The ADMIN proposal routes (GET/PATCH /admin/proposals…) live in the backend's
 * admin route table (admin.routes.ts). They call ProposalService's admin* methods,
 * which are ported + exported here. They are NOT declared on this controller (base
 * path differs) and land with the admin-module port — mirroring how the
 * custom-request module leaves its /admin/custom-requests routes to the admin module.
 */
import {
  Body,
  Controller,
  Param,
  Patch,
  Post,
  Get,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { ApiResponse } from '../../../common/http/api-response';
import { ZodBodyPipe } from '../../../common/http/zod-validation.pipe';
import { ZodQueryPipe } from '../dto/zod-query.pipe';
import { ProposalService } from '../application/proposal.service';
import {
  FileStorageService,
  type IStoredFile,
} from '../../files/file-storage.service';
import {
  proposalUploadMulterOptions,
  ValidateUploadedFilesInterceptor,
} from './proposal.upload';
import {
  submitProposalBodySchema,
  proposalQuerySchema,
  type SubmitProposalBody,
} from '../dto/proposal.validation';

@Controller('proposals')
export class ProposalController {
  constructor(
    private readonly service: ProposalService,
    private readonly files: FileStorageService,
  ) {}

  // ── Provider: Submit proposal with optional PDF ─────────
  @Roles('provider')
  @Post(':customRequestId')
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'proposalDocument', maxCount: 1 }],
      proposalUploadMulterOptions,
    ),
    ValidateUploadedFilesInterceptor,
  )
  async submitProposal(
    @CurrentUser('id') providerUserId: string,
    @Param('customRequestId') customRequestId: string,
    @UploadedFiles()
    files: { proposalDocument?: Express.Multer.File[] } | undefined,
    @Body(new ZodBodyPipe(submitProposalBodySchema)) body: SubmitProposalBody,
  ) {
    // Handle PDF upload
    let storedFile: IStoredFile | null = null;
    if (files?.proposalDocument?.[0]) {
      storedFile = await this.files.storeFileFromMulter(files.proposalDocument[0], {
        ownerId: providerUserId,
        category: 'documents',
      });
    }

    const data = await this.service.submitProposal(
      providerUserId,
      String(customRequestId),
      body,
      storedFile,
    );
    return ApiResponse.created(data, 'Proposal submitted successfully');
  }

  // ── Provider: List my proposals ─────────────────────────
  @Roles('provider')
  @Get('provider/my-proposals')
  async listMyProposals(
    @CurrentUser('id') providerUserId: string,
    @Query(new ZodQueryPipe(proposalQuerySchema)) query: any,
  ) {
    const result = await this.service.listProviderProposals(providerUserId, query);
    return ApiResponse.paginated(result);
  }

  // ── User: List approved proposals for a request ─────────
  @Get('request/:customRequestId')
  async listRequestProposals(
    @CurrentUser('id') userId: string,
    @Param('customRequestId') customRequestId: string,
    @Query(new ZodQueryPipe(proposalQuerySchema)) query: any,
  ) {
    const result = await this.service.listRequestProposals(
      userId,
      String(customRequestId),
      query,
    );
    return ApiResponse.paginated(result);
  }

  // ── User: Accept a proposal ─────────────────────────────
  @Patch(':id/accept')
  async acceptProposal(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    const data = await this.service.acceptProposal(userId, String(id));
    return ApiResponse.success(data, 'Proposal accepted');
  }
}
