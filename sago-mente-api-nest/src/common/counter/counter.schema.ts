/**
 * Ported verbatim from `sago-mente-backend/src/lib/counter.model.ts`.
 * Atomic sequence counters (findByIdAndUpdate $inc) — race-safe sequential IDs
 * for membership numbers, invoices, etc. Model `Counter` → collection `counters`.
 */
import { Schema } from 'mongoose';

export interface ICounter {
  _id: string; // counter name, e.g. "membership-PV"
  seq: number;
}

const counterSchema = new Schema<ICounter>({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

export const COUNTER_MODEL = 'Counter';
export const CounterSchema = counterSchema;
