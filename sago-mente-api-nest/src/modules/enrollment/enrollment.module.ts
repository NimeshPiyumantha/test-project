import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationModule } from '../notification/notification.module';
import { ServiceModule } from '../service/service.module';
import { ENROLLMENT_MODEL, EnrollmentSchema } from './domain/enrollment.schema';
import { EnrollmentService } from './application/enrollment.service';
import { EnrollmentController } from './api/enrollment.controller';

/**
 * The enrollment module — the training-program enrollment lifecycle. Owns the
 * `Enrollment` collection and imports Notification (publisher). The service
 * module (ServiceListing) is unported: a loose SEAM model (see
 * `service-listing-ref.schema.ts`) is registered here so the `serviceId`
 * `.populate()` joins resolve and the seat-counter reads/writes on the
 * `servicelistings` collection work — delete it when the service module lands.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ENROLLMENT_MODEL, schema: EnrollmentSchema },
    ]),
    ServiceModule,
    NotificationModule,
  ],
  controllers: [EnrollmentController],
  providers: [EnrollmentService],
  exports: [EnrollmentService],
})
export class EnrollmentModule {}
