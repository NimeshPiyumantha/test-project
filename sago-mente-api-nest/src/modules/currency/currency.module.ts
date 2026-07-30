import { Module } from '@nestjs/common';
import { CurrencyController } from './api/currency.controller';
import { CurrencyService } from './application/currency.service';

@Module({
  controllers: [CurrencyController],
  providers: [CurrencyService],
  // Exported because other modules (service, booking, payment) read LKR
  // conversions from it — cross-module access goes through the exported service,
  // never a second copy of the rate logic.
  exports: [CurrencyService],
})
export class CurrencyModule {}
