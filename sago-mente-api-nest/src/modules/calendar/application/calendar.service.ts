/**
 * Ported from `sago-mente-backend/src/modules/calendar/calendar.service.ts`.
 * Logic copied verbatim; the only seams are `ApiError`→`ApiException`,
 * `BlockedDate.<static>`→ the injected model, and the `getSlotAvailability`
 * booking seam (see below).
 *
 * SEAM — getSlotAvailability:
 *   The backend controller's `GET /calendar/slots/:serviceId` route delegates to
 *   `booking.service.getSlotAvailability`. The booking module is NOT ported yet,
 *   so that function's logic (and its private helpers `assertBookingLeadTime`,
 *   `toDayStart`, `earliestBookableDay`, `countPaidSlot`, `countSlotCapacityCounter`,
 *   `countEffectivePaidSlot`, `countSlotBookings`, `isSlotPaidFull`,
 *   `enforceBookingRecordCap`) is reproduced here VERBATIM, reading the still-unported
 *   `servicelistings`, `bookings` and `slotcapacities` collections directly through
 *   the injected Connection. Constants `MIN_BOOKING_LEAD_DAYS = 2`,
 *   `MAX_SLOT_REQUESTS = 3` and the enum string literals
 *   (ServiceStatus.ACTIVE='active'; BookingStatus pending/accepted/confirmed/
 *   delivered/completed; PaymentStatus.PAID='paid') are inlined from the booking
 *   domain. When the booking module is ported this should move to a call into
 *   BookingService.getSlotAvailability and the raw-collection code deleted.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema';
import { ApiException } from '../../../common/errors/api.exception';
import {
  BLOCKED_DATE_MODEL,
  type IBlockedDate,
} from '../domain/blocked-date.schema';

// ── Booking-domain constants (inlined from booking.service until it is ported) ──
const MIN_BOOKING_LEAD_DAYS = 2;
const MAX_SLOT_REQUESTS = 3;
const SERVICE_STATUS_ACTIVE = 'active';
const BOOKING_STATUS_PENDING = 'pending';
const BOOKING_STATUS_ACCEPTED = 'accepted';
const BOOKING_STATUS_CONFIRMED = 'confirmed';
const BOOKING_STATUS_DELIVERED = 'delivered';
const BOOKING_STATUS_COMPLETED = 'completed';
const PAYMENT_STATUS_PAID = 'paid';

type SlotPaidUsage = { count: number; pax: number };

@Injectable()
export class CalendarService {
  constructor(
    @InjectModel(BLOCKED_DATE_MODEL)
    private readonly model: Model<IBlockedDate>,
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ── Get provider's blocked dates ──────────────────────────
  async getBlockedDates(providerId: string, fromDate?: string, toDate?: string) {
    const query: Record<string, unknown> = { providerId };

    if (fromDate || toDate) {
      query.date = {};
      if (fromDate) (query.date as any).$gte = new Date(fromDate);
      if (toDate) (query.date as any).$lte = new Date(toDate);
    }

    return this.model.find(query).sort({ date: 1 }).lean();
  }

  // ── Block a date or range ─────────────────────────────────
  async blockDate(providerId: string, data: any) {
    const date = new Date(data.date);
    const endDate = data.endDate ? new Date(data.endDate) : null;

    if (endDate && endDate < date) {
      throw ApiException.badRequest('End date must be after start date');
    }

    // If range, create individual blocked dates
    if (endDate) {
      const dates: any[] = [];
      const current = new Date(date);
      while (current <= endDate) {
        dates.push({
          providerId,
          date: new Date(current),
          endDate: null,
          reason: data.reason || null,
          isAutoBlocked: false,
        });
        current.setDate(current.getDate() + 1);
      }

      const created: any[] = [];
      for (const entry of dates) {
        try {
          const doc = await this.model.create(entry);
          created.push(doc);
        } catch (err: any) {
          if (err.code !== 11000) throw err;
          // Skip already blocked dates
        }
      }
      return created;
    }

    try {
      return await this.model.create({
        providerId,
        date,
        reason: data.reason || null,
        isAutoBlocked: false,
      });
    } catch (err: any) {
      if (err.code === 11000) {
        throw ApiException.conflict('This date is already blocked');
      }
      throw err;
    }
  }

  // ── Unblock a date ────────────────────────────────────────
  async unblockDate(id: string, providerId: string) {
    const blocked = await this.model.findById(id);
    if (!blocked) throw ApiException.notFound('Blocked date not found');
    if (blocked.providerId !== providerId) {
      throw ApiException.forbidden('You can only manage your own calendar');
    }
    if (blocked.isAutoBlocked) {
      throw ApiException.badRequest(
        'Cannot unblock a date that was auto-blocked from a booking. Cancel the booking instead.',
      );
    }

    await this.model.findByIdAndDelete(id);
  }

  // ── Get provider availability (public) ────────────────────
  async getProviderAvailability(
    providerId: string,
    fromDate?: string,
    toDate?: string,
  ) {
    const query: Record<string, unknown> = { providerId };

    // Default: next 30 days
    const from = fromDate ? new Date(fromDate) : new Date();
    const to = toDate
      ? new Date(toDate)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    query.date = { $gte: from, $lte: to };

    const blockedDates = await this.model
      .find(query)
      .select('date reason isAutoBlocked')
      .sort({ date: 1 })
      .lean();

    return {
      providerId,
      fromDate: from,
      toDate: to,
      blockedDates,
    };
  }

  // ── Admin: Get provider blocked dates ─────────────────────
  async adminGetProviderDates(
    providerId: string,
    fromDate?: string,
    toDate?: string,
  ) {
    const query: Record<string, unknown> = { providerId };
    if (fromDate || toDate) {
      query.date = {};
      if (fromDate) (query.date as any).$gte = new Date(fromDate);
      if (toDate) (query.date as any).$lte = new Date(toDate);
    }
    return this.model.find(query).sort({ date: 1 }).lean();
  }

  // ── Admin: Block date on behalf of provider ───────────────
  async adminBlockDate(providerId: string, data: any) {
    return this.blockDate(providerId, data);
  }

  // ── Admin: Unblock date (override — can unblock auto-blocked too) ──
  async adminUnblockDate(id: string) {
    const blocked = await this.model.findById(id);
    if (!blocked) throw ApiException.notFound('Blocked date not found');
    await this.model.findByIdAndDelete(id);
  }

  // ──────────────────────────────────────────────────────────
  // SEAM: booking.service.getSlotAvailability (see file header)
  // ──────────────────────────────────────────────────────────
  async getSlotAvailability(serviceId: string, date: string) {
    const service: any = await this.connection
      .collection('servicelistings')
      .findOne({ _id: new Types.ObjectId(serviceId) });
    if (!service) throw ApiException.notFound('Service not found');
    if (service.status !== SERVICE_STATUS_ACTIVE) {
      return { available: false, reason: 'Service is not active', slots: [] };
    }

    const requestedDate = new Date(date);
    const dayOfWeek = requestedDate.getUTCDay(); // 0-6

    try {
      this.assertBookingLeadTime(requestedDate);
    } catch (err) {
      if (err instanceof ApiException) {
        return { available: false, reason: err.message, slots: [] };
      }
      throw err;
    }

    // Check if date is within service period
    if (requestedDate < service.startDate || requestedDate > service.endDate) {
      return { available: false, reason: 'Date outside service period', slots: [] };
    }

    // Check if day of week is available
    if (
      service.availability?.daysOfWeek?.length &&
      !service.availability.daysOfWeek.includes(dayOfWeek)
    ) {
      return {
        available: false,
        reason: 'Service not available on this day',
        slots: [],
      };
    }

    // Check if date is blocked by provider
    const dayStart = this.toDayStart(requestedDate);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const blocked = await this.model.findOne({
      providerId: service.providerId.toString(),
      date: { $gte: dayStart, $lte: dayEnd },
    });

    if (blocked && !blocked.isAutoBlocked) {
      return { available: false, reason: 'Provider blocked this date', slots: [] };
    }

    // Build slot availability. Race-to-pay: only PAID bookings consume capacity;
    // PENDING requests are non-binding (many users may request the same slot).
    const slots: any[] = [];
    for (const slot of service.timeSlots) {
      const [paid, pendingRequests] = await Promise.all([
        this.countEffectivePaidSlot(service._id, requestedDate, slot.from, slot.to),
        this.countSlotBookings(service._id, requestedDate, slot.from, slot.to),
      ]);
      const bookingCount = paid.count;
      const totalPax = paid.pax;

      const remainingBookings = service.maxBookingsPerSlot - bookingCount;
      const remainingPax = service.maxPax != null ? service.maxPax - totalPax : null;
      const isFull = this.isSlotPaidFull(service, paid);

      slots.push({
        from: slot.from,
        to: slot.to,
        bookingCount,
        maxBookings: service.maxBookingsPerSlot,
        remainingBookings: Math.max(0, remainingBookings),
        totalPax,
        maxPax: service.maxPax ?? null,
        remainingPax: remainingPax !== null ? Math.max(0, remainingPax) : null,
        // How many unpaid requests (awaiting approval + awaiting payment) compete for this
        // slot — transparency hint for users and providers.
        pendingRequests: Math.max(0, pendingRequests),
        // Max competing requests allowed before the slot stops accepting new ones.
        maxRequests: MAX_SLOT_REQUESTS,
        isFull,
      });
    }

    return {
      available: true,
      serviceId: service._id,
      date: dayStart,
      dayOfWeek,
      slots,
    };
  }

  // ── SEAM helpers (verbatim from booking.service) ───────────
  private toDayStart(date: Date): Date {
    const d = new Date(date);
    d.setUTCHours(0, 0, 0, 0);
    return d;
  }

  private earliestBookableDay(now = new Date()): Date {
    const earliest = this.toDayStart(now);
    earliest.setUTCDate(earliest.getUTCDate() + MIN_BOOKING_LEAD_DAYS + 1);
    return earliest;
  }

  private assertBookingLeadTime(requestedDate: Date): void {
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    if (this.toDayStart(requestedDate) < this.earliestBookableDay()) {
      throw ApiException.badRequest(
        'Please choose a date at least 3 calendar days from today',
      );
    }
  }

  private async countSlotBookings(
    serviceId: Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ): Promise<number> {
    const dayStart = this.toDayStart(date);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const match: Record<string, unknown> = {
      serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      status: { $in: [BOOKING_STATUS_PENDING, BOOKING_STATUS_ACCEPTED] },
    };

    if (timeSlotFrom && timeSlotTo) {
      match.timeSlotFrom = timeSlotFrom;
      match.timeSlotTo = timeSlotTo;
    }

    return this.connection.collection('bookings').countDocuments(match);
  }

  private async countPaidSlot(
    serviceId: Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ): Promise<SlotPaidUsage> {
    const dayStart = this.toDayStart(date);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const match: Record<string, unknown> = {
      serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      paymentStatus: PAYMENT_STATUS_PAID,
      status: {
        $in: [
          BOOKING_STATUS_CONFIRMED,
          BOOKING_STATUS_DELIVERED,
          BOOKING_STATUS_COMPLETED,
        ],
      },
    };
    if (timeSlotFrom && timeSlotTo) {
      match.timeSlotFrom = timeSlotFrom;
      match.timeSlotTo = timeSlotTo;
    }

    const result = await this.connection
      .collection('bookings')
      .aggregate([
        { $match: match },
        { $group: { _id: null, count: { $sum: 1 }, pax: { $sum: '$numberOfPax' } } },
      ])
      .toArray();
    return { count: result[0]?.count ?? 0, pax: result[0]?.pax ?? 0 };
  }

  private async countSlotCapacityCounter(
    serviceId: Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ): Promise<SlotPaidUsage> {
    if (!timeSlotFrom || !timeSlotTo) return { count: 0, pax: 0 };
    const counter = await this.connection.collection('slotcapacities').findOne(
      {
        serviceId,
        requestedDate: this.toDayStart(date),
        timeSlotFrom,
        timeSlotTo,
      },
      { projection: { paidCount: 1, paidPax: 1 } },
    );

    return { count: counter?.paidCount ?? 0, pax: counter?.paidPax ?? 0 };
  }

  private async countEffectivePaidSlot(
    serviceId: Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ): Promise<SlotPaidUsage> {
    const [bookings, counter] = await Promise.all([
      this.countPaidSlot(serviceId, date, timeSlotFrom, timeSlotTo),
      this.countSlotCapacityCounter(serviceId, date, timeSlotFrom, timeSlotTo),
    ]);

    return {
      count: Math.max(bookings.count, counter.count),
      pax: Math.max(bookings.pax, counter.pax),
    };
  }

  private enforceBookingRecordCap(service: {
    maxPax?: number | null;
    maxBookingsPerSlot: number;
  }): boolean {
    if (service.maxPax == null) return true;
    return service.maxBookingsPerSlot > 1;
  }

  private isSlotPaidFull(
    service: { maxPax?: number | null; maxBookingsPerSlot: number },
    usage: SlotPaidUsage,
  ): boolean {
    const recordFull =
      this.enforceBookingRecordCap(service) &&
      usage.count >= service.maxBookingsPerSlot;
    const paxFull = service.maxPax != null && service.maxPax - usage.pax <= 0;
    return recordFull || paxFull;
  }
}
