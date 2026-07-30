/**
 * Ported VERBATIM from
 * `sago-mente-backend/src/modules/payment/payment-economics.model.ts`.
 * Owns the `payment_economics_configs` collection (admin-editable platform
 * commission). Registered via MongooseModule.forFeature. The backend's
 * `mongoose.models.X || mongoose.model(...)` guard is dropped — Nest compiles
 * the model from the exported schema object.
 */
import { Document, Schema } from 'mongoose';

export interface PaymentEconomicsConfigDocument extends Document {
  key: string;
  platformFeePercent: number;
  updatedBy?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const PaymentEconomicsConfigSchema =
  new Schema<PaymentEconomicsConfigDocument>(
    {
      key: {
        type: String,
        required: true,
        unique: true,
        default: 'default',
        trim: true,
      },
      platformFeePercent: {
        type: Number,
        required: true,
        min: 0,
        max: 100,
        default: 30,
      },
      updatedBy: {
        type: String,
        default: null,
        trim: true,
      },
    },
    {
      collection: 'payment_economics_configs',
      timestamps: true,
    },
  );

export const PAYMENT_ECONOMICS_CONFIG_MODEL = 'PaymentEconomicsConfig';
