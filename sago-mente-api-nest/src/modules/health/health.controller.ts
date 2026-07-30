import { Controller, Get } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';

/**
 * Ported from `sago-mente-backend/src/app.ts` — GET /health returns
 * `{ status, timestamp }`, un-enveloped (§1.1). It is mounted at the app root,
 * NOT under /api/v1, so it declares its own full path.
 */
@Controller()
export class HealthController {
  @Public()
  @Get('health')
  health(): { status: string; timestamp: string } {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }
}
