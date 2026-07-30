/**
 * Ported from message.controller.ts + message.routes.ts.
 * Base path (frozen): /api/v1/messages
 *
 * Route DECLARATION ORDER preserved exactly from message.routes.ts:
 *   POST   /                                   authenticated  (attachments upload)
 *   GET    /                                   authenticated
 *   GET    /unread-count                       authenticated
 *   GET    /conversations/:conversationId      authenticated
 *   POST   /conversations/:conversationId/reply authenticated (attachments upload)
 *   PATCH  /:id/read                           authenticated
 *   PATCH  /:id/edit                           authenticated
 *   DELETE /:id                                authenticated
 *   GET    /admin/pending                      @Roles('admin')
 *   GET    /admin/all                          @Roles('admin')  (query validated)
 *   PATCH  /admin/:id/approve                  @Roles('admin')
 *   PATCH  /admin/:id/reject                   @Roles('admin')
 *   PATCH  /admin/:id/note                     @Roles('admin')
 *   GET    /admin/moderation-logs              @Roles('admin')
 *   GET    /admin/moderation-logs/:id          @Roles('admin')
 *   GET    /admin/moderation-stats             @Roles('admin')
 *
 * Non-admin routes are protected by default (require-auth) — no decorator.
 * The two upload routes chain `FilesInterceptor('attachments', 5, …)` then
 * `ValidateUploadedFilesInterceptor` (mirrors Express `upload.array` +
 * `validateUploadedFiles`), running BEFORE the @Body ZodBodyPipe.
 */
import {
  Body,
  Controller,
  Delete,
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
import { FileStorageService } from '../../files/file-storage.service';
import { MessageService } from '../application/message.service';
import {
  ValidateUploadedFilesInterceptor,
  attachmentsMulterOptions,
} from './attachments.upload';
import { ZodQueryPipe } from './zod-query.pipe';
import {
  adminNoteSchema,
  approveMessageSchema,
  editMessageSchema,
  messageQuerySchema,
  rejectMessageSchema,
  replyMessageSchema,
  sendMessageSchema,
  type AdminNoteBody,
  type ApproveMessageBody,
  type EditMessageBody,
  type RejectMessageBody,
  type ReplyMessageBody,
  type SendMessageBody,
} from '../dto/message.validation';

function getParticipantRole(user: AuthUser | undefined): 'user' | 'provider' {
  if (user?.accountType === 'provider' || user?.role === 'provider') {
    return 'provider';
  }
  return 'user';
}

@Controller('messages')
export class MessageController {
  constructor(
    private readonly service: MessageService,
    private readonly fileStorage: FileStorageService,
  ) {}

  // ── Send message ────────────────────────────────────────────
  @Post()
  @UseInterceptors(
    FilesInterceptor('attachments', 5, attachmentsMulterOptions),
    ValidateUploadedFilesInterceptor,
  )
  async sendMessage(
    @CurrentUser() user: AuthUser,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body(new ZodBodyPipe(sendMessageSchema)) body: SendMessageBody,
  ) {
    const senderId = user.id;
    const senderRole = getParticipantRole(user);

    const attachments = files?.length
      ? await Promise.all(
          files.map((f) =>
            this.fileStorage.storeFileFromMulter(f, { ownerId: senderId, category: 'documents' }),
          ),
        )
      : [];

    const message = await this.service.sendMessage(senderId, senderRole, {
      ...body,
      attachments,
    });

    return ApiResponse.created(message, 'Message sent');
  }

  // ── Get inbox ───────────────────────────────────────────────
  @Get()
  async getInbox(
    @CurrentUser() user: AuthUser,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const userId = user.id;
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;

    const result = await this.service.getInbox(userId, page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Get unread count ────────────────────────────────────────
  @Get('unread-count')
  async getUnreadCount(@CurrentUser() user: AuthUser) {
    const userId = user.id;
    const result = await this.service.getUnreadCount(userId);
    return ApiResponse.success(result);
  }

  // ── Get conversation messages ───────────────────────────────
  @Get('conversations/:conversationId')
  async getConversationMessages(
    @CurrentUser() user: AuthUser,
    @Param('conversationId') conversationId: string,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const userId = user.id;
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 50;

    const result = await this.service.getConversationMessages(userId, conversationId, page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Reply to conversation ───────────────────────────────────
  @Post('conversations/:conversationId/reply')
  @UseInterceptors(
    FilesInterceptor('attachments', 5, attachmentsMulterOptions),
    ValidateUploadedFilesInterceptor,
  )
  async replyToConversation(
    @CurrentUser() user: AuthUser,
    @Param('conversationId') conversationId: string,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body(new ZodBodyPipe(replyMessageSchema)) body: ReplyMessageBody,
  ) {
    const senderId = user.id;
    const senderRole = getParticipantRole(user);

    const attachments = files?.length
      ? await Promise.all(
          files.map((f) =>
            this.fileStorage.storeFileFromMulter(f, { ownerId: senderId, category: 'documents' }),
          ),
        )
      : [];

    const message = await this.service.replyToConversation(
      senderId,
      senderRole,
      conversationId,
      body.body,
      attachments,
    );

    return ApiResponse.created(message, 'Reply sent');
  }

  // ── Mark as read ────────────────────────────────────────────
  @Patch(':id/read')
  async markAsRead(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const userId = user.id;
    const message = await this.service.markAsRead(userId, id);
    return ApiResponse.success(message, 'Message marked as read');
  }

  // ── Edit message ────────────────────────────────────────────
  @Patch(':id/edit')
  async editMessage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(editMessageSchema)) body: EditMessageBody,
  ) {
    const userId = user.id;
    const message = await this.service.editMessage(userId, id, body.body);
    return ApiResponse.success(message, 'Message edited');
  }

  // ── Delete message ──────────────────────────────────────────
  @Delete(':id')
  async deleteMessage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const userId = user.id;
    await this.service.deleteMessage(userId, id);
    return ApiResponse.noContent();
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN
  // ═══════════════════════════════════════════════════════════

  // ── Get pending moderation queue ────────────────────────────
  @Roles('admin')
  @Get('admin/pending')
  async getPendingMessages(
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;
    const result = await this.service.getPendingMessages(page, limit);
    return ApiResponse.paginated(result);
  }

  // ── Admin list all messages ─────────────────────────────────
  @Roles('admin')
  @Get('admin/all')
  async adminListMessages(
    @Query(new ZodQueryPipe(messageQuerySchema))
    query: { page?: string; limit?: string; status?: string },
  ) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const status = query.status ? String(query.status) : undefined;
    const result = await this.service.adminListMessages(page, limit, status);
    return ApiResponse.paginated(result);
  }

  // ── Approve message ─────────────────────────────────────────
  @Roles('admin')
  @Patch('admin/:id/approve')
  async approveMessage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(approveMessageSchema)) body: ApproveMessageBody,
  ) {
    const adminId = user.id;
    const message = await this.service.approveMessage(adminId, id, body.adminNote);
    return ApiResponse.success(message, 'Message approved and delivered');
  }

  // ── Reject message ──────────────────────────────────────────
  @Roles('admin')
  @Patch('admin/:id/reject')
  async rejectMessage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(rejectMessageSchema)) body: RejectMessageBody,
  ) {
    const adminId = user.id;
    const message = await this.service.rejectMessage(
      adminId,
      id,
      body.rejectionReason,
      body.warningType || 'none',
      body.adminNote,
    );
    return ApiResponse.success(message, 'Message rejected');
  }

  // ── Admin add note ──────────────────────────────────────────
  @Roles('admin')
  @Patch('admin/:id/note')
  async addAdminNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(adminNoteSchema)) body: AdminNoteBody,
  ) {
    const adminId = user.id;
    const message = await this.service.addAdminNote(adminId, id, body.note);
    return ApiResponse.success(message, 'Admin note added');
  }

  // ── Get moderation logs ─────────────────────────────────────
  @Roles('admin')
  @Get('admin/moderation-logs')
  async getModerationLogs(
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('action') action?: string,
    @Query('adminId') adminId?: string,
    @Query('senderId') senderId?: string,
  ) {
    const page = Number(pageRaw) || 1;
    const limit = Number(limitRaw) || 20;
    const filters = {
      action: action ? String(action) : undefined,
      adminId: adminId ? String(adminId) : undefined,
      senderId: senderId ? String(senderId) : undefined,
    };
    const result = await this.service.getModerationLogs(page, limit, filters);
    return ApiResponse.paginated(result);
  }

  // ── Get moderation log for a specific message ───────────────
  @Roles('admin')
  @Get('admin/moderation-logs/:id')
  async getModerationLogByMessage(@Param('id') id: string) {
    const logs = await this.service.getModerationLogByMessageId(id);
    return ApiResponse.success(logs);
  }

  // ── Get moderation stats (dashboard) ────────────────────────
  @Roles('admin')
  @Get('admin/moderation-stats')
  async getModerationStats() {
    const stats = await this.service.getModerationStats();
    return ApiResponse.success(stats);
  }
}
