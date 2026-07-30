/**
 * Ported from presence.controller.ts + presence.routes.ts.
 * Base path (frozen): /api/v1/presence
 *
 *   POST /heartbeat   authenticated — record the caller's heartbeat
 *   GET  /            authenticated — bulk presence lookup via ?userIds=a,b,c
 *
 * Both routes are protected by default (require-auth) — no @Public() decorator.
 */
import { Controller, Get, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { PresenceService } from '../application/presence.service';

@Controller('presence')
export class PresenceController {
  constructor(private readonly service: PresenceService) {}

  @Post('heartbeat')
  async heartbeat(@CurrentUser() user: AuthUser) {
    const userId = user.id;
    const presence = await this.service.recordHeartbeat(userId);
    return ApiResponse.success(presence, 'Presence updated');
  }

  @Get()
  async getPresence(@Query('userIds') userIds?: string) {
    const rawUserIds = typeof userIds === 'string' ? userIds : '';
    const ids = rawUserIds
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    const presence = await this.service.getPresence(ids);
    return ApiResponse.success(presence);
  }
}
