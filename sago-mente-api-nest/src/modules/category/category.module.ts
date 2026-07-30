import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Category, CategorySchema } from './domain/category.schema';
import { CategoryService } from './application/category.service';
import { CategoryController } from './api/category.controller';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Category.name, schema: CategorySchema }]),
  ],
  controllers: [CategoryController],
  providers: [CategoryService],
  // Exported: provider / proposal / custom-request read resolveCategoryInputs.
  exports: [CategoryService],
})
export class CategoryModule {}
