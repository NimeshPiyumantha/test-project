import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  BLOCKED_DATE_MODEL,
  BlockedDateSchema,
} from './domain/blocked-date.schema';
import { CalendarService } from './application/calendar.service';
import { CalendarController } from './api/calendar.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: BLOCKED_DATE_MODEL, schema: BlockedDateSchema },
    ]),
  ],
  controllers: [CalendarController],
  providers: [CalendarService],
  // Exported: the BlockedDate model is owned here; when booking/service modules
  // are ported they consume it (auto-block on confirmation, slot availability).
  // Export the model registration + the service so they can be shared.
  exports: [CalendarService, MongooseModule],
})
export class CalendarModule {}
