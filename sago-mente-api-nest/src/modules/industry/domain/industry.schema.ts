/**
 * Ported from `sago-mente-backend/src/modules/industry/industry.model.ts`.
 * Model name `Industry` → collection `industries` (frozen). The 3-letter `code`
 * feeds the provider ID-number scheme; unique+sparse so admin-created industries
 * may omit it until assigned.
 */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'industries', timestamps: true })
export class Industry {
  @Prop({ required: [true, 'Industry name is required'], unique: true, trim: true })
  name: string;

  @Prop({
    type: String,
    trim: true,
    uppercase: true,
    unique: true,
    sparse: true,
    default: undefined,
  })
  code?: string;

  @Prop({ type: Number, default: 0, index: true })
  displayOrder: number;
}

export type IndustryDocument = HydratedDocument<Industry>;
export const IndustrySchema = SchemaFactory.createForClass(Industry);
