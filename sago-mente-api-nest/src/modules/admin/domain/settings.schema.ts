/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/admin/settings.model.ts`.
 * A single-document collection (`_id: "system"`); any null field falls back to
 * the corresponding env/config default. Registered via forFeature.
 */
import { Schema, Document } from 'mongoose';

export interface ISystemSettings extends Document<string> {
  _id: string;
  /** Admin override for the inactive-account threshold (days). Null → config default. */
  inactivityThresholdDays: number | null;
  updatedBy: string | null;
  updatedAt?: Date;
  createdAt?: Date;
}

export const SETTINGS_ID = 'system';
export const SYSTEM_SETTINGS_MODEL = 'SystemSettings';

export const SystemSettingsSchema = new Schema<ISystemSettings>(
  {
    _id: { type: String, default: SETTINGS_ID },
    inactivityThresholdDays: { type: Number, default: null, min: 1, max: 3650 },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true, _id: false },
);
