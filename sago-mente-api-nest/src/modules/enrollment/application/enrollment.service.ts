/**
 * Ported from `sago-mente-backend/src/modules/enrollment/enrollment.service.ts`.
 * Logic copied VERBATIM. Seams:
 *   - `ApiError` → `ApiException`.
 *   - `Enrollment` default-export model → injected `enrollmentModel` (@InjectModel).
 *   - `ServiceListing` (NOT ported yet) → injected loose (`strict:false`)
 *     `ServiceListing` model (SEAM: `service-listing-ref.schema.ts`). It is a real
 *     registered model — required so the `.populate('serviceId', ...)` joins on the
 *     Enrollment `serviceId` ref resolve, and so `findById` / `updateOne` on the
 *     `servicelistings` collection behave exactly as the source (see blockers).
 *   - `ServiceStatus` enum → inlined seam enum (value frozen: `'active'`).
 *   - `publishNotification` / `NotificationEvent` → `NotificationPublisherService`
 *     (event from @sago/contracts).
 *   - `logger` → Nest `Logger` (log calls are side-effects, not response bytes).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { NotificationEvent } from '@sago/contracts';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  ENROLLMENT_MODEL,
  EnrollmentStatus,
  type EnrollmentDocument,
} from '../domain/enrollment.schema';
import {
  SERVICE_LISTING_MODEL,
  ServiceStatus,
} from '../../service/domain/service-listing.schema';

@Injectable()
export class EnrollmentService {
  private readonly logger = new Logger(EnrollmentService.name);

  constructor(
    @InjectModel(ENROLLMENT_MODEL)
    private readonly enrollmentModel: Model<EnrollmentDocument>,
    // SEAM: ServiceListing model not ported — loose model over `servicelistings`.
    @InjectModel(SERVICE_LISTING_MODEL)
    private readonly serviceListingModel: Model<any>,
    private readonly publisher: NotificationPublisherService,
  ) {}

  // ── Enroll in a training program ────────────────────────────
  async enroll(userId: string, serviceId: string) {
    const service = await this.serviceListingModel.findById(serviceId);
    if (!service) throw ApiException.notFound('Training program not found');

    if (service.serviceType !== 'training_program') {
      throw ApiException.badRequest(
        'Enrollment is only available for training programs',
      );
    }

    if (service.status !== ServiceStatus.ACTIVE) {
      throw ApiException.badRequest('Training program is not active');
    }

    if (
      service.maxEnrollments != null &&
      service.enrollmentCount >= service.maxEnrollments
    ) {
      throw ApiException.badRequest('This training program is full');
    }

    // Check if already enrolled (active)
    const existing = await this.enrollmentModel.findOne({
      userId,
      serviceId,
      status: EnrollmentStatus.ACTIVE,
    });
    if (existing) {
      throw ApiException.conflict('You are already enrolled in this program');
    }

    const enrollment = await this.enrollmentModel.create({
      serviceId,
      userId,
      status: EnrollmentStatus.ACTIVE,
      enrolledAt: new Date(),
      paymentId: service.price > 0 ? null : null, // TODO: link to payment when payment flow is integrated
    });

    // Track capacity usage (atomic to avoid races with concurrent enrollments).
    await this.serviceListingModel.updateOne(
      { _id: serviceId },
      { $inc: { enrollmentCount: 1 } },
    );

    this.logger.log(
      { enrollmentId: enrollment._id, userId, serviceId },
      'User enrolled in program',
    );

    this.publisher.publishNotification({
      type: NotificationEvent.ENROLLMENT_CONFIRMED,
      recipientId: userId,
      data: {
        serviceName: service.subject,
        enrollmentId: enrollment._id.toString(),
      },
      idempotencyKey: `enrollment-confirmed:${enrollment._id}`,
    });

    return enrollment;
  }

  // ── Get my enrollments ──────────────────────────────────────
  async getMyEnrollments(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const filter = { userId };

    const [docs, total] = await Promise.all([
      this.enrollmentModel
        .find(filter)
        .sort({ enrolledAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('serviceId', 'subject description price currency status')
        .lean(),
      this.enrollmentModel.countDocuments(filter),
    ]);

    return { docs, total, page, limit };
  }

  // ── Get enrollment by ID ────────────────────────────────────
  async getEnrollmentById(userId: string, enrollmentId: string) {
    const enrollment = await this.enrollmentModel
      .findById(enrollmentId)
      .populate('serviceId', 'subject description price currency status')
      .lean();

    if (!enrollment) throw ApiException.notFound('Enrollment not found');

    if (enrollment.userId !== userId) {
      throw ApiException.forbidden('You can only view your own enrollments');
    }

    return enrollment;
  }

  // ── Mark enrollment as complete ─────────────────────────────
  async markComplete(userId: string, enrollmentId: string) {
    const enrollment = await this.enrollmentModel.findById(enrollmentId);
    if (!enrollment) throw ApiException.notFound('Enrollment not found');

    if (enrollment.userId !== userId) {
      throw ApiException.forbidden('You can only complete your own enrollments');
    }

    if (enrollment.status !== EnrollmentStatus.ACTIVE) {
      throw ApiException.badRequest(`Enrollment is already ${enrollment.status}`);
    }

    enrollment.status = EnrollmentStatus.COMPLETED;
    enrollment.completedAt = new Date();
    await enrollment.save();

    this.logger.log({ enrollmentId, userId }, 'Enrollment marked complete');

    this.publisher.publishNotification({
      type: NotificationEvent.ENROLLMENT_COMPLETED,
      recipientId: userId,
      data: { enrollmentId },
      idempotencyKey: `enrollment-completed:${enrollmentId}`,
    });

    return enrollment;
  }

  // ── Cancel enrollment ───────────────────────────────────────
  async cancelEnrollment(userId: string, enrollmentId: string) {
    const enrollment = await this.enrollmentModel.findById(enrollmentId);
    if (!enrollment) throw ApiException.notFound('Enrollment not found');

    if (enrollment.userId !== userId) {
      throw ApiException.forbidden('You can only cancel your own enrollments');
    }

    if (enrollment.status !== EnrollmentStatus.ACTIVE) {
      throw ApiException.badRequest(
        `Cannot cancel — enrollment is already ${enrollment.status}`,
      );
    }

    enrollment.status = EnrollmentStatus.CANCELLED;
    enrollment.cancelledAt = new Date();
    await enrollment.save();

    // Free the seat (guard against dropping below zero).
    await this.serviceListingModel.updateOne(
      { _id: enrollment.serviceId, enrollmentCount: { $gt: 0 } },
      { $inc: { enrollmentCount: -1 } },
    );

    this.logger.log({ enrollmentId, userId }, 'Enrollment cancelled');
    return enrollment;
  }

  // ── Get enrollees for a program (provider) ──────────────────
  async getProgramEnrollees(serviceId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const filter = { serviceId, status: EnrollmentStatus.ACTIVE };

    const [docs, total] = await Promise.all([
      this.enrollmentModel
        .find(filter)
        .sort({ enrolledAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.enrollmentModel.countDocuments(filter),
    ]);

    return { docs, total, page, limit };
  }

  // ── Admin: list all enrollments ─────────────────────────────
  async adminListEnrollments(
    page = 1,
    limit = 20,
    status?: string,
    serviceId?: string,
  ) {
    const skip = (page - 1) * limit;
    const filter: any = {};
    if (status) filter.status = status;
    if (serviceId) filter.serviceId = serviceId;

    const [docs, total] = await Promise.all([
      this.enrollmentModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('serviceId', 'subject')
        .lean(),
      this.enrollmentModel.countDocuments(filter),
    ]);

    return { docs, total, page, limit };
  }

  // ── Admin: Get enrollment detail ─────────────────────────────
  async adminGetEnrollmentById(enrollmentId: string) {
    const enrollment = await this.enrollmentModel
      .findById(enrollmentId)
      .populate('serviceId', 'subject description price currency status')
      .lean();

    if (!enrollment) throw ApiException.notFound('Enrollment not found');
    return enrollment;
  }

  // ── Admin: Update enrollment status ─────────────────────────
  async adminUpdateStatus(enrollmentId: string, status: string) {
    const enrollment = await this.enrollmentModel.findById(enrollmentId);
    if (!enrollment) throw ApiException.notFound('Enrollment not found');

    const validStatuses = Object.values(EnrollmentStatus);
    if (!validStatuses.includes(status as EnrollmentStatus)) {
      throw ApiException.badRequest(
        `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
      );
    }

    enrollment.status = status as EnrollmentStatus;
    if (status === EnrollmentStatus.COMPLETED)
      enrollment.completedAt = new Date();
    if (status === EnrollmentStatus.CANCELLED)
      enrollment.cancelledAt = new Date();
    await enrollment.save();

    this.logger.log({ enrollmentId, status }, 'Admin updated enrollment status');
    return enrollment;
  }

  // ── Admin: Delete enrollment ────────────────────────────────
  async adminDeleteEnrollment(enrollmentId: string) {
    const enrollment = await this.enrollmentModel.findById(enrollmentId);
    if (!enrollment) throw ApiException.notFound('Enrollment not found');
    await enrollment.deleteOne();
    this.logger.log({ enrollmentId }, 'Admin deleted enrollment');
  }

  // ── Admin: enrollment stats ──────────────────────────────────
  async getAdminStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const [byStatus, total, completedThisMonth] = await Promise.all([
      this.enrollmentModel.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      this.enrollmentModel.countDocuments(),
      this.enrollmentModel.countDocuments({
        status: 'completed',
        completedAt: { $gte: startOfMonth },
      }),
    ]);
    return { total, completedThisMonth, byStatus };
  }
}
