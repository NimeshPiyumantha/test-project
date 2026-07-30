import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Industry, IndustrySchema } from './domain/industry.schema';
import { IndustryService } from './application/industry.service';
import { IndustryController } from './api/industry.controller';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Industry.name, schema: IndustrySchema }]),
  ],
  controllers: [IndustryController],
  providers: [IndustryService],
  // Exported: user / provider modules read resolve(Known)IndustryInput.
  exports: [IndustryService],
})
export class IndustryModule {}
