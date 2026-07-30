import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { COUNTER_MODEL, type ICounter } from './counter.schema';

/**
 * `nextSequence(key)` ported from counter.model.ts — atomic, upsert, returns the
 * incremented value. Mongo is standalone (no transactions), so this atomic
 * `findByIdAndUpdate` is exactly the pattern the project relies on for sequences.
 */
@Injectable()
export class CounterService {
  constructor(
    @InjectModel(COUNTER_MODEL) private readonly model: Model<ICounter>,
  ) {}

  async nextSequence(key: string): Promise<number> {
    const doc = await this.model.findByIdAndUpdate(
      key,
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    return doc!.seq;
  }
}
