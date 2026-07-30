/**
 * Ported VERBATIM from
 * `sago-mente-backend/src/modules/booking/slot-capacity.model.ts`.
 * Kept as a RAW mongoose Schema so the compound unique index
 * (`uniq_slot_capacity`) that makes "first to pay wins" race-safe WITHOUT
 * transactions (standalone Mongo) survives byte-for-byte. Model name
 * `SlotCapacity` → collection `slotcapacities` (frozen — this module OWNS it).
 *
 * Atomic per-slot paid-seat counter for the race-to-pay booking flow. Capacity
 * is consumed only when a user PAYS. A single conditional `findOneAndUpdate`
 * reserves a seat only when room remains.
 */
import mongoose, { Schema, Document, Model } from 'mongoose';

export interface ISlotCapacity extends Document {
  serviceId: mongoose.Types.ObjectId;
  requestedDate: Date; // day-normalized
  timeSlotFrom: string; // "09:00"
  timeSlotTo: string; // "10:00"
  paidCount: number;
  paidPax: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SlotCapacityModel extends Model<ISlotCapacity> {}

const slotCapacitySchema = new Schema<ISlotCapacity, SlotCapacityModel>(
  {
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceListing',
      required: true,
    },
    requestedDate: { type: Date, required: true },
    timeSlotFrom: { type: String, required: true },
    timeSlotTo: { type: String, required: true },
    paidCount: { type: Number, default: 0, min: 0 },
    paidPax: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

// One counter per concrete slot — concurrent inserts collide here (E11000) and retry.
slotCapacitySchema.index(
  { serviceId: 1, requestedDate: 1, timeSlotFrom: 1, timeSlotTo: 1 },
  { unique: true, name: 'uniq_slot_capacity' },
);

export const SLOT_CAPACITY_MODEL = 'SlotCapacity';
export const SlotCapacitySchema = slotCapacitySchema;
