/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/admin/audit-log.model.ts`.
 * Raw mongoose Schema registered via `MongooseModule.forFeature` (never @Prop),
 * matching the `user-profile.schema.ts` convention. Collection: `auditlogs`
 * (default pluralisation of the `AuditLog` model name) — the same collection the
 * complaint / ratings controllers write to through their raw-collection audit seam.
 */
import { Schema, Document, Model } from 'mongoose';

export interface IAuditLog extends Document {
  adminId: string;
  adminEmail: string;
  action: string;
  module: string;
  targetId: string | null;
  targetType: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: Date;
}

export type AuditLogModel = Model<IAuditLog>;

export const AUDIT_LOG_MODEL = 'AuditLog';

export const AuditLogSchema = new Schema<IAuditLog, AuditLogModel>(
  {
    adminId: {
      type: String,
      required: true,
      index: true,
    },
    adminEmail: {
      type: String,
      required: true,
      trim: true,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    module: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    targetId: {
      type: String,
      default: null,
    },
    targetType: {
      type: String,
      default: null,
    },
    details: {
      type: Schema.Types.Mixed,
      default: null,
    },
    ipAddress: {
      type: String,
      default: null,
    },
  },
  { timestamps: true },
);

AuditLogSchema.index({ createdAt: -1 });
AuditLogSchema.index({ module: 1, action: 1 });
