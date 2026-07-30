import { Controller, Get, Query } from '@nestjs/common';
import { Public } from '../../../common/decorators/public.decorator';
import { ApiResponse } from '../../../common/http/api-response';
import { CurrencyService } from '../application/currency.service';

/**
 * Ported from `currency.controller.ts` + `currency.routes.ts`.
 * Route (frozen): GET /api/v1/currency/rates
 *
 * PUBLIC — FX rates power LKR price display on the anonymous browse page. The
 * service returns non-sensitive reference data only.
 */
@Controller('currency')
export class CurrencyController {
  constructor(private readonly currency: CurrencyService) {}

  @Public()
  @Get('rates')
  async getRates(@Query('forceRefresh') forceRefresh?: string) {
    // Verbatim from the Express controller: String(...).toLowerCase() === "true".
    const force = String(forceRefresh).toLowerCase() === 'true';
    const data = await this.currency.getPublicCurrencyRates(force);
    return ApiResponse.success(data);
  }
}
