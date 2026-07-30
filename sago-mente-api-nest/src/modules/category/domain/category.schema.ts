/**
 * Ported from `sago-mente-backend/src/modules/category/category.model.ts`.
 * Model name `Category` → collection `categories` (unchanged — the migration
 * freezes collection names). Options copied verbatim: unique name, indexed
 * parentID ref, indexed isActive, timestamps.
 */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types, Schema as MongooseSchema } from 'mongoose';

@Schema({ collection: 'categories', timestamps: true })
export class Category {
  @Prop({ required: [true, 'Category name is required'], unique: true, trim: true })
  name: string;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Category',
    default: null,
    index: true,
  })
  parentID?: Types.ObjectId | null;

  @Prop({ type: Boolean, default: true, index: true })
  isActive: boolean;
}

export type CategoryDocument = HydratedDocument<Category>;
export const CategorySchema = SchemaFactory.createForClass(Category);
export const CATEGORY_MODEL = 'Category';
