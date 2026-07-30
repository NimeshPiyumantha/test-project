import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { COUNTER_MODEL, CounterSchema } from './counter.schema';
import { CounterService } from './counter.service';

/**
 * Global — the atomic counter is a shared primitive (membership, invoice,
 * booking, referral all consume it).
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([{ name: COUNTER_MODEL, schema: CounterSchema }]),
  ],
  providers: [CounterService],
  exports: [CounterService],
})
export class CounterModule {}
