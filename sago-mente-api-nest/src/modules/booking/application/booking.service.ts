/**
 * Ported from `sago-mente-backend/src/modules/booking/booking.service.ts`.
 * Logic copied VERBATIM (race-to-pay atomic counters, status machine, cron
 * auto-progress). Seams:
 *   - `ApiError` → `ApiException` (messages verbatim).
 *   - `Booking` / `SlotCapacity` default-export models → the injected REAL models
 *     (this module OWNS collections `bookings` / `slotcapacities`).
 *   - `ServiceListing` / `Provider` / `UserProfile` / `BlockedDate` models →
 *     injected (all ported). `Invoice` model → injected (invoice ported).
 *   - `convertAmountToLkr` / `getCurrencyRatesSnapshot` → the exported pure fn +
 *     the injected `CurrencyService`.
 *   - `publishNotification` / `NotificationEvent` → `NotificationPublisherService`.
 *   - `accrueCommissionForFirstPayment` / `reverseCommissionForPayment` →
 *     injected `CommissionService` (referral ported).
 *   - incentive `awardBookingCompletedPoints` / `awardFirstBookingBonusIfEligible`
 *     (the original dynamic `import()`) → injected `IncentiveTriggersService`.
 *   - `appConfig.clientUrl` → `ConfigService(CLIENT_URL)[0]`;
 *     `appConfig.payment.payoutHoldDays` → `ConfigService(PAYOUT_HOLD_DAYS)`;
 *     `process.env.NODE_ENV === 'test'` → `ConfigService(NODE_ENV)`.
 *   - The payment module is NOT ported → PAYMENT SEAM: the four `payment.service`
 *     calls + Payment reads + `PayoutEligibilityPolicy.getActiveDisputeStatuses`
 *     go through `BookingPaymentSeamService` (see payment.seam.ts + blockers).
 *   - `canViewerSeeTest` (utils/viewer-test-access) → reproduced as a method.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import mongoose, { Model, type HydratedDocument } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import type { AuthUser } from '../../../common/auth/session.types';
import type { Env } from '../../../config/env.schema';
import { NotificationEvent } from '@sago/contracts';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  CurrencyService,
  convertAmountToLkr,
  type CurrencyRatesSnapshot,
} from '../../currency/application/currency.service';
import { CommissionService } from '../../referral/application/commission.service';
import { IncentiveTriggersService } from '../../incentive/application/incentive-triggers.service';
import {
  SERVICE_LISTING_MODEL,
  DeliveryModeDetail,
  ServiceStatus,
} from '../../service/domain/service-listing.schema';
import { PROVIDER_MODEL } from '../../provider/domain/provider.schema';
import { USER_PROFILE_MODEL } from '../../user/domain/user-profile.schema';
import { BLOCKED_DATE_MODEL } from '../../calendar/domain/blocked-date.schema';
import { INVOICE_MODEL, InvoiceStatus } from '../../invoice/domain/invoice.schema';
import {
  BOOKING_MODEL,
  BookingStatus,
  PaymentStatus,
  BookingDeclineReason,
  RescheduleStatus,
  BookingCompletionSource,
  type IBooking,
} from '../domain/booking.schema';
import { SLOT_CAPACITY_MODEL } from '../domain/slot-capacity.schema';
import { BookingPaymentSeamService } from './payment.seam';
import { computeRefundTier } from './refund-policy';

type IBookingHydrated = HydratedDocument<IBooking>;

/**
 * First Paid, First Secured (with provider acceptance): hours a user has to pay AFTER the
 * provider accepts the booking before it auto-releases. 3 days = 72 hours.
 */
export const PAYMENT_WINDOW_HOURS = 72;

/** Maximum number of competing requests (PENDING + ACCEPTED) allowed for one date & time slot. */
export const MAX_SLOT_REQUESTS = 3;

/**
 * Users cannot book today, tomorrow, or the day after tomorrow.
 * Example: on 2026-07-16, the first bookable day is 2026-07-19.
 */
export const MIN_BOOKING_LEAD_DAYS = 2;

/** Payment reminder milestones (hours after acceptance). The cron emits one notification per milestone. */
const PAYMENT_REMINDER_MILESTONES = [
  { hours: 24, key: '24h' },
  { hours: 48, key: '48h' },
  { hours: 60, key: '60h' },
] as const;

/**
 * Compute the payment deadline from the acceptance time, applying the near-term service-date
 * exception: if the service starts before the standard 3-day window would close, payment is due
 * by the service start (immediate when the service is imminent).
 */
function computePaymentDeadline(acceptedAt: Date, serviceDate: Date): Date {
  const standard = new Date(acceptedAt.getTime() + PAYMENT_WINDOW_HOURS * 60 * 60 * 1000);
  return serviceDate < standard ? serviceDate : standard;
}

function formatTimeRemaining(deadline?: Date | null, now = new Date()): string {
  if (!deadline) return 'Payment Pending';

  const remainingMs = deadline.getTime() - now.getTime();
  if (remainingMs <= 0) return 'Due Now';

  const hours = Math.ceil(remainingMs / (60 * 60 * 1000));
  if (hours < 24) {
    return `${hours} ${hours === 1 ? 'Hour' : 'Hours'} Left`;
  }

  const days = Math.ceil(hours / 24);
  return `${days} ${days === 1 ? 'Day' : 'Days'} Left`;
}

function formatBookingTimeRange(from?: string | null, to?: string | null): string {
  if (from && to) return `${from} - ${to}`;
  if (from) return from;
  if (to) return to;
  return 'Time TBD';
}

function getInitials(name: string): string {
  const parts = name
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) return 'U';
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function formatEmailWeekdayDate(date?: Date | null): string {
  if (!date) return 'Date TBD';
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'Asia/Colombo',
  });
}

function formatEmailLongDate(date?: Date | null): string {
  if (!date) return 'Date TBD';
  return date.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Colombo',
  });
}

function formatEmailShortDate(date?: Date | null): string {
  if (!date) return 'Date TBD';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Colombo',
  });
}

function formatEmailDateTime(date?: Date | null): string {
  if (!date) return 'Date TBD';
  const day = date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Colombo',
  });
  const time = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Colombo',
  });
  return `${day}, ${time}`;
}

function formatEmailMonth(date?: Date | null): string {
  if (!date) return 'DATE';
  return date.toLocaleDateString('en-US', { month: 'long' }).toUpperCase();
}

function formatBookingLocation(
  booking: Pick<IBooking, 'venue' | 'customerAddress' | 'deliveryMethod'>,
): string {
  if (booking.venue?.trim()) return booking.venue.trim();

  if (booking.customerAddress) {
    const address = [
      booking.customerAddress.street,
      booking.customerAddress.city,
      booking.customerAddress.state,
      booking.customerAddress.postalCode,
      booking.customerAddress.country,
    ]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join(', ');
    if (address) return address;
  }

  if (booking.deliveryMethod === 'online') return 'Online session';
  return 'Location to be confirmed';
}

function toPositiveInt(value: unknown, fallback: number, max?: number): number {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;

  const intValue = Math.trunc(numberValue);
  if (intValue < 1) return fallback;

  return max ? Math.min(intValue, max) : intValue;
}

function normalizeListWindow(filters: any) {
  return {
    ...filters,
    page: toPositiveInt(filters?.page, 1),
    limit: toPositiveInt(filters?.limit, 10, 100),
  };
}

function inferServiceDeliveryModeDetail(service: {
  deliveryMethod?: string | null;
  deliveryModeDetail?: DeliveryModeDetail | null;
  address?: { street?: string | null } | null;
}): DeliveryModeDetail {
  if (
    service.deliveryModeDetail &&
    Object.values(DeliveryModeDetail).includes(service.deliveryModeDetail)
  ) {
    return service.deliveryModeDetail;
  }
  const hasAddress = !!service.address?.street?.trim();
  if (service.deliveryMethod === 'on_site') {
    return hasAddress ? DeliveryModeDetail.PROVIDER_LOCATION : DeliveryModeDetail.CUSTOMER_LOCATION;
  }
  if (service.deliveryMethod === 'hybrid') {
    return hasAddress
      ? DeliveryModeDetail.PROVIDER_LOCATION_ONLINE
      : DeliveryModeDetail.CUSTOMER_LOCATION_ONLINE;
  }
  return DeliveryModeDetail.ONLINE_ONLY;
}

/** Service listing + parent category name (e.g. Education) for API responses */
const SERVICE_POPULATE_LIST = {
  path: 'serviceId' as const,
  select:
    'subject title serviceType coverImage brochure updatedAt parentCategoryId status deliveryMethod deliveryModeDetail address serviceCountry providerMapLink onlinePlatform onlineJoinDetails',
  populate: { path: 'parentCategoryId', select: 'name' },
};

const SERVICE_POPULATE_DETAIL = {
  path: 'serviceId' as const,
  select:
    'subject title serviceType coverImage brochure updatedAt deliveryMethod deliveryModeDetail parentCategoryId status address serviceCountry providerMapLink onlinePlatform onlineJoinDetails',
  populate: { path: 'parentCategoryId', select: 'name' },
};

type BookingPricingSnapshotFields = {
  unitPriceLkr?: number | null;
  totalPriceLkr?: number | null;
  exchangeRateToLkr?: number | null;
  exchangeRateUpdatedAt?: string | Date | null;
};

type BookingPricingSource = {
  unitPrice: number;
  totalPrice: number;
  currency: string;
} & BookingPricingSnapshotFields;

type EnrichedBookingPricing<T extends BookingPricingSource> = Omit<
  T,
  'unitPriceLkr' | 'totalPriceLkr' | 'exchangeRateToLkr' | 'exchangeRateUpdatedAt'
> & {
  unitPriceLkr: number | null;
  totalPriceLkr: number | null;
  exchangeRateToLkr: number | null;
  exchangeRateUpdatedAt: string | null;
  customerActions?: {
    confirmService: {
      allowed: boolean;
      reason?: string;
    };
  };
};

type BookingInvoiceFields = {
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  invoiceRef?: string | null;
  invoiceDoc?: {
    _id: string;
    invoiceNumber: string | null;
    status?: InvoiceStatus;
    issuedAt?: string | null;
  } | null;
};

function normalizeIsoDate(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  const time = date.getTime();
  return Number.isNaN(time) ? null : date.toISOString();
}

function hasStoredBookingPricing(booking: BookingPricingSnapshotFields): boolean {
  return (
    Number.isFinite(booking.unitPriceLkr) &&
    Number.isFinite(booking.totalPriceLkr) &&
    Number.isFinite(booking.exchangeRateToLkr)
  );
}

function withStoredBookingPricing<T extends BookingPricingSource>(
  booking: T,
): EnrichedBookingPricing<T> {
  return {
    ...booking,
    unitPriceLkr: (Number.isFinite(booking.unitPriceLkr) ? booking.unitPriceLkr : null) as
      | number
      | null,
    totalPriceLkr: (Number.isFinite(booking.totalPriceLkr) ? booking.totalPriceLkr : null) as
      | number
      | null,
    exchangeRateToLkr: (Number.isFinite(booking.exchangeRateToLkr)
      ? booking.exchangeRateToLkr
      : null) as number | null,
    exchangeRateUpdatedAt: normalizeIsoDate(booking.exchangeRateUpdatedAt),
  };
}

function withComputedBookingPricing<T extends BookingPricingSource>(
  booking: T,
  snapshot: CurrencyRatesSnapshot,
): EnrichedBookingPricing<T> {
  const unitPricing = convertAmountToLkr(booking.unitPrice, booking.currency, snapshot);
  const totalPricing = convertAmountToLkr(booking.totalPrice, booking.currency, snapshot);

  return {
    ...booking,
    unitPriceLkr: unitPricing.amountLkr,
    totalPriceLkr: totalPricing.amountLkr,
    exchangeRateToLkr: totalPricing.exchangeRateToLkr ?? unitPricing.exchangeRateToLkr ?? null,
    exchangeRateUpdatedAt:
      totalPricing.exchangeRateUpdatedAt ?? unitPricing.exchangeRateUpdatedAt ?? null,
  };
}

// ── Helper: calculate total price ─────────────────────────
function calculateTotalPrice(
  unitPrice: number,
  priceType: string,
  numberOfPax: number,
  slotDurationMinutes?: number | null,
): number {
  switch (priceType) {
    case 'hourly_pay': {
      const hours = slotDurationMinutes ? slotDurationMinutes / 60 : 1;
      return unitPrice * hours * numberOfPax;
    }
    case 'per_pax':
      return unitPrice * numberOfPax;
    case 'per_session':
    case 'fixed_price':
    case 'project_base':
    case 'fixed':
    default:
      return unitPrice * numberOfPax;
  }
}

// ── Helper: compute slot duration in minutes ─────────────
function computeSlotDurationMinutes(from?: string | null, to?: string | null): number | null {
  if (!from || !to) return null;
  const [fh, fm] = from.split(':').map(Number);
  const [th, tm] = to.split(':').map(Number);
  if ([fh, fm, th, tm].some((n) => Number.isNaN(n))) return null;
  const start = fh * 60 + fm;
  let end = th * 60 + tm;
  if (end <= start) end += 24 * 60; // overnight slot
  return end - start;
}

function parseSlotClock(value?: string | null): { hours: number; minutes: number } | null {
  const match = value?.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

function toUtcDatePart(date?: Date | null): string | null {
  if (!date) return null;
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return null;
  return value.toISOString().slice(0, 10);
}

function dateAtColomboClock(date: Date, clock: { hours: number; minutes: number }): Date | null {
  const datePart = toUtcDatePart(date);
  if (!datePart) return null;
  const value = new Date(
    `${datePart}T${String(clock.hours).padStart(2, '0')}:${String(clock.minutes).padStart(
      2,
      '0',
    )}:00+05:30`,
  );
  return Number.isNaN(value.getTime()) ? null : value;
}

function resolveBookingDeliveryEndTime(
  booking: Pick<
    IBooking,
    | 'confirmedDate'
    | 'confirmedEndDate'
    | 'requestedDate'
    | 'requestedEndDate'
    | 'timeSlotFrom'
    | 'timeSlotTo'
  >,
): Date | null {
  const activeStart = booking.confirmedDate ?? booking.requestedDate;
  const activeEnd = booking.confirmedEndDate ?? booking.requestedEndDate ?? null;
  const slotEnd = parseSlotClock(booking.timeSlotTo);

  if (slotEnd) {
    const endTime = dateAtColomboClock(activeEnd ?? activeStart, slotEnd);
    const slotStart = parseSlotClock(booking.timeSlotFrom);
    if (endTime && !activeEnd && slotStart) {
      const startMinutes = slotStart.hours * 60 + slotStart.minutes;
      const endMinutes = slotEnd.hours * 60 + slotEnd.minutes;
      if (endMinutes <= startMinutes) {
        endTime.setUTCDate(endTime.getUTCDate() + 1);
      }
    }
    if (endTime) return endTime;
  }

  const fallback = activeEnd ?? activeStart;
  if (!fallback) return null;
  const endOfDay = dateAtColomboClock(fallback, { hours: 23, minutes: 59 });
  return endOfDay;
}

// ── Helper: normalize date to start of day UTC ───────────
function toDayStart(date: Date): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function earliestBookableDay(now = new Date()): Date {
  const earliest = toDayStart(now);
  earliest.setUTCDate(earliest.getUTCDate() + MIN_BOOKING_LEAD_DAYS + 1);
  return earliest;
}

/**
 * When `maxPax` is set and `maxBookingsPerSlot` is the schema default (1), capacity is
 * shared by **participant total** only — multiple booking documents are allowed until
 * `maxPax` is reached. When `maxBookingsPerSlot > 1`, both limits apply (e.g. max 5
 * separate reservations and 20 pax total).
 */
function enforceBookingRecordCap(service: {
  maxPax?: number | null;
  maxBookingsPerSlot: number;
}): boolean {
  if (service.maxPax == null) return true;
  return service.maxBookingsPerSlot > 1;
}

// ── Race-to-pay: PAID-only slot occupancy ─────────────────
type SlotPaidUsage = { count: number; pax: number };

function isSlotPaidFull(
  service: { maxPax?: number | null; maxBookingsPerSlot: number },
  usage: SlotPaidUsage,
): boolean {
  const recordFull = enforceBookingRecordCap(service) && usage.count >= service.maxBookingsPerSlot;
  const paxFull = service.maxPax != null && service.maxPax - usage.pax <= 0;
  return recordFull || paxFull;
}

type SlotKey = {
  serviceId: mongoose.Types.ObjectId;
  requestedDate: Date;
  timeSlotFrom: string;
  timeSlotTo: string;
};

function slotKeyOf(booking: {
  serviceId: mongoose.Types.ObjectId | null;
  requestedDate: Date;
  timeSlotFrom?: string | null;
  timeSlotTo?: string | null;
}): SlotKey | null {
  if (!booking.serviceId || !booking.timeSlotFrom || !booking.timeSlotTo) return null;
  return {
    serviceId: booking.serviceId,
    requestedDate: toDayStart(booking.requestedDate),
    timeSlotFrom: booking.timeSlotFrom,
    timeSlotTo: booking.timeSlotTo,
  };
}

function slotKeysEqual(a: SlotKey | null, b: SlotKey | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.serviceId.toString() === b.serviceId.toString() &&
    a.requestedDate.getTime() === b.requestedDate.getTime() &&
    a.timeSlotFrom === b.timeSlotFrom &&
    a.timeSlotTo === b.timeSlotTo
  );
}

export type AlternativeSlot = { date: string; from: string; to: string };
export type FinalizeOutcome = 'won' | 'lost';

// ── Lean shapes for the injected cross-module models. Concrete (not `any`) so
// `.findOne()/.findById().lean()` type as a single doc, not a `Doc | Doc[]` union.
interface LeanProvider {
  _id: mongoose.Types.ObjectId;
  firstName?: string;
  lastName?: string;
  email?: string;
  userId: string;
  membershipNo?: string | null;
  businessName?: string | null;
  isTestProvider?: boolean;
}
interface LeanUserProfile {
  _id?: mongoose.Types.ObjectId;
  userId: string;
  firstName?: string;
  lastName?: string;
  name?: string | null;
  email?: string;
  membershipNo?: string | null;
  isTestUser?: boolean;
}
interface LeanService {
  _id: mongoose.Types.ObjectId;
  status: string;
  startDate: Date;
  endDate: Date;
  availability?: { daysOfWeek?: number[] } | null;
  timeSlots: Array<{ from: string; to: string }>;
  maxBookingsPerSlot: number;
  maxPax?: number | null;
  minPax: number;
  providerId: mongoose.Types.ObjectId;
  subject: string;
  price: number;
  priceType: string;
  currency: string;
  isTestProvider?: boolean;
  deliveryMethod?: string | null;
  deliveryModeDetail?: DeliveryModeDetail | null;
  address?: { street?: string | null } | null;
}
interface LeanBlockedDate {
  _id: mongoose.Types.ObjectId;
  isAutoBlocked: boolean;
}
interface LeanSlotCapacity {
  paidCount: number;
  paidPax: number;
}

@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);

  constructor(
    @InjectModel(BOOKING_MODEL) private readonly bookingModel: Model<IBooking>,
    @InjectModel(SLOT_CAPACITY_MODEL) private readonly slotCapacityModel: Model<LeanSlotCapacity>,
    @InjectModel(SERVICE_LISTING_MODEL) private readonly serviceModel: Model<LeanService>,
    @InjectModel(PROVIDER_MODEL) private readonly providerModel: Model<LeanProvider>,
    @InjectModel(USER_PROFILE_MODEL) private readonly userProfileModel: Model<LeanUserProfile>,
    @InjectModel(BLOCKED_DATE_MODEL) private readonly blockedDateModel: Model<LeanBlockedDate>,
    @InjectModel(INVOICE_MODEL) private readonly invoiceModel: Model<any>,
    private readonly currency: CurrencyService,
    private readonly publisher: NotificationPublisherService,
    private readonly commission: CommissionService,
    private readonly incentiveTriggers: IncentiveTriggersService,
    private readonly paymentSeam: BookingPaymentSeamService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get clientUrl(): string {
    return (this.config.get('CLIENT_URL', { infer: true }) as unknown as string[])[0];
  }

  private get isTestEnv(): boolean {
    return this.config.get('NODE_ENV', { infer: true }) === 'test';
  }

  private assertBookingLeadTime(requestedDate: Date): void {
    if (this.isTestEnv) return;
    if (toDayStart(requestedDate) < earliestBookableDay()) {
      throw ApiException.badRequest('Please choose a date at least 3 calendar days from today');
    }
  }

  /**
   * Whether the current viewer may see test-provider content. Ported from
   * `utils/viewer-test-access.ts`. True for admins, test users, and test
   * providers (their own listings must not 404 for them); false for everyone
   * else including anonymous visitors.
   */
  async canViewerSeeTest(authUser?: { id: string; role?: string } | null): Promise<boolean> {
    if (!authUser) return false;
    if ((authUser.role ?? 'user') === 'admin') return true;

    const profile = await this.userProfileModel
      .findOne({ userId: authUser.id })
      .select('isTestUser')
      .lean();
    if ((profile as { isTestUser?: boolean } | null)?.isTestUser) return true;

    const provider = await this.providerModel
      .findOne({ userId: authUser.id })
      .select('isTestProvider')
      .lean();
    return !!(provider as { isTestProvider?: boolean } | null)?.isTestProvider;
  }

  // ── Helper: auto-block dates on confirmation ──────────────
  private async autoBlockDates(
    providerId: string,
    bookingId: mongoose.Types.ObjectId,
    startDate: Date,
    endDate?: Date | null,
  ): Promise<void> {
    const current = toDayStart(startDate);
    const end = toDayStart(endDate ?? startDate);

    while (current <= end) {
      try {
        await this.blockedDateModel.create({
          providerId,
          date: new Date(current),
          reason: 'Booked',
          isAutoBlocked: true,
          bookingId,
        });
      } catch (err: any) {
        if (err.code !== 11000) throw err;
      }
      current.setDate(current.getDate() + 1);
    }
  }

  // ── Helper: remove auto-blocked dates ─────────────────────
  private async removeAutoBlockedDates(bookingId: mongoose.Types.ObjectId): Promise<void> {
    await this.blockedDateModel.deleteMany({ bookingId, isAutoBlocked: true });
  }

  // ── Helper: count unpaid competing requests for a slot ────
  private async countSlotBookings(
    serviceId: mongoose.Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ) {
    const dayStart = toDayStart(date);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const match: Record<string, unknown> = {
      serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      status: { $in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
    };

    if (timeSlotFrom && timeSlotTo) {
      match.timeSlotFrom = timeSlotFrom;
      match.timeSlotTo = timeSlotTo;
    }

    return this.bookingModel.countDocuments(match);
  }

  private async countActiveSlotRequests(
    serviceId: mongoose.Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
    excludeBookingId?: mongoose.Types.ObjectId,
  ): Promise<number> {
    const dayStart = toDayStart(date);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const match: Record<string, unknown> = {
      serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      status: { $in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
    };
    if (timeSlotFrom && timeSlotTo) {
      match.timeSlotFrom = timeSlotFrom;
      match.timeSlotTo = timeSlotTo;
    }
    if (excludeBookingId) match._id = { $ne: excludeBookingId };

    return this.bookingModel.countDocuments(match);
  }

  private async countPaidSlot(
    serviceId: mongoose.Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
    excludeBookingId?: mongoose.Types.ObjectId,
  ): Promise<SlotPaidUsage> {
    const dayStart = toDayStart(date);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const match: Record<string, unknown> = {
      serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      paymentStatus: PaymentStatus.PAID,
      status: {
        $in: [BookingStatus.CONFIRMED, BookingStatus.DELIVERED, BookingStatus.COMPLETED],
      },
    };
    if (timeSlotFrom && timeSlotTo) {
      match.timeSlotFrom = timeSlotFrom;
      match.timeSlotTo = timeSlotTo;
    }
    if (excludeBookingId) match._id = { $ne: excludeBookingId };

    const result = await this.bookingModel.aggregate([
      { $match: match },
      { $group: { _id: null, count: { $sum: 1 }, pax: { $sum: '$numberOfPax' } } },
    ]);
    return { count: result[0]?.count ?? 0, pax: result[0]?.pax ?? 0 };
  }

  private async countSlotCapacityCounter(
    serviceId: mongoose.Types.ObjectId,
    date: Date,
    timeSlotFrom?: string | null,
    timeSlotTo?: string | null,
  ): Promise<SlotPaidUsage> {
    if (!timeSlotFrom || !timeSlotTo) return { count: 0, pax: 0 };
    const counter = await this.slotCapacityModel
      .findOne({
        serviceId,
        requestedDate: toDayStart(date),
        timeSlotFrom,
        timeSlotTo,
      })
      .select('paidCount paidPax')
      .lean();

    return { count: counter?.paidCount ?? 0, pax: counter?.paidPax ?? 0 };
  }

  private async countEffectivePaidSlot(
    serviceId: mongoose.Types.ObjectId,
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

  /**
   * Atomically reserve one paid seat for a slot. Returns the updated counter doc on
   * success, or null if no capacity remains (caller treats null as "lost the race").
   * Race-safe without transactions: the conditional `findOneAndUpdate` only increments
   * when the current counts still fit the caps.
   */
  private async claimSlotSeat(
    service: { _id?: unknown; maxPax?: number | null; maxBookingsPerSlot: number },
    key: SlotKey,
    numberOfPax: number,
  ): Promise<{ paidCount: number; paidPax: number } | null> {
    // Ensure the counter exists (idempotent; concurrent inserts collide on the
    // unique index and are ignored).
    try {
      await this.slotCapacityModel.updateOne(
        key,
        { $setOnInsert: { paidCount: 0, paidPax: 0 } },
        { upsert: true },
      );
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }

    const filter: Record<string, unknown> = { ...key };
    if (enforceBookingRecordCap(service)) {
      filter.paidCount = { $lt: service.maxBookingsPerSlot };
    }
    if (service.maxPax != null) {
      filter.paidPax = { $lte: service.maxPax - numberOfPax };
    }

    const updated = await this.slotCapacityModel
      .findOneAndUpdate(
        filter,
        { $inc: { paidCount: 1, paidPax: numberOfPax } },
        { new: true },
      )
      .lean();

    return updated ? { paidCount: updated.paidCount, paidPax: updated.paidPax } : null;
  }

  /** Free a paid seat (e.g. a won booking is later cancelled/refunded), never below zero. */
  private async releaseSlotSeat(key: SlotKey, numberOfPax: number): Promise<void> {
    await this.slotCapacityModel.updateOne(
      { ...key, paidCount: { $gt: 0 } },
      { $inc: { paidCount: -1, paidPax: -numberOfPax } },
    );
  }

  // ── Helper: look up both booking participants for notifications ──
  private async lookupBookingParticipants(booking: {
    userId: string;
    providerId: mongoose.Types.ObjectId;
  }) {
    const [userProfile, provider] = await Promise.all([
      this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email membershipNo')
        .lean(),
      this.providerModel
        .findById(booking.providerId)
        .select('firstName lastName email userId membershipNo')
        .lean(),
    ]);
    return {
      userName: userProfile ? `${userProfile.firstName} ${userProfile.lastName}` : 'User',
      userMembershipNo: userProfile?.membershipNo ?? null,
      userEmail: userProfile?.email ?? '',
      providerName: provider ? `${provider.firstName} ${provider.lastName}` : 'Provider',
      providerMembershipNo: provider?.membershipNo ?? null,
      providerEmail: provider?.email ?? '',
      providerUserId: provider?.userId ?? '',
    };
  }

  private async assertLinkedServiceExists(
    serviceId: mongoose.Types.ObjectId | null,
  ): Promise<void> {
    // Custom-request bookings have no service listing — there's nothing to assert.
    if (!serviceId) return;
    const exists = await this.serviceModel.exists({ _id: serviceId });
    if (!exists) {
      throw ApiException.notFound('This service is no longer available');
    }
  }

  /** Bookings store `providerId` as Provider application _id, not Better Auth user id. */
  private async resolveProviderDocumentId(
    userId: string,
  ): Promise<mongoose.Types.ObjectId | null> {
    const provider = await this.providerModel.findOne({ userId }).select('_id').lean();
    if (!provider?._id) return null;
    return provider._id as mongoose.Types.ObjectId;
  }

  // ── Enrichment ────────────────────────────────────────────
  private async appendCustomerActionsBatch<T extends BookingPricingSource>(
    bookings: Array<EnrichedBookingPricing<T>>,
  ): Promise<Array<EnrichedBookingPricing<T>>> {
    const deliveredBookingIds = bookings
      .map((b: any) => b._id)
      .filter(
        (id, index, _self) =>
          id && (bookings[index] as any).status === BookingStatus.DELIVERED,
      );

    const paymentMap = new Map();
    if (deliveredBookingIds.length > 0) {
      const payments = await this.paymentSeam.findPaidPaymentsForBookings(deliveredBookingIds);
      for (const p of payments) {
        paymentMap.set(String(p.bookingId), p);
      }
    }

    return bookings.map((booking: any) => {
      if (!booking._id || !booking.status) return booking;

      let confirmAllowed = false;
      let confirmReason: string | undefined = undefined;

      if (booking.status === BookingStatus.DELIVERED) {
        const payment = paymentMap.get(String(booking._id));
        if (!payment) {
          confirmAllowed = false;
          confirmReason = 'PAYMENT_NOT_FOUND';
        } else {
          const isDisputed = this.paymentSeam
            .getActiveDisputeStatuses()
            .includes(payment.refundRequestStatus);
          if (isDisputed) {
            confirmAllowed = false;
            confirmReason = 'ACTIVE_DISPUTE';
          } else if (
            payment.settlementAvailableAt &&
            new Date(payment.settlementAvailableAt).getTime() <= Date.now()
          ) {
            confirmAllowed = false;
            confirmReason = 'REVIEW_WINDOW_EXPIRED';
          } else {
            confirmAllowed = true;
          }
        }
      } else if (booking.status === BookingStatus.COMPLETED) {
        confirmAllowed = false;
        confirmReason = 'BOOKING_ALREADY_COMPLETED';
      } else {
        return booking;
      }

      return {
        ...booking,
        customerActions: {
          confirmService: {
            allowed: confirmAllowed,
            ...(confirmReason ? { reason: confirmReason } : {}),
          },
        },
      };
    });
  }

  private async appendInvoiceRefsBatch<T extends BookingPricingSource>(
    bookings: Array<EnrichedBookingPricing<T>>,
  ): Promise<Array<EnrichedBookingPricing<T> & BookingInvoiceFields>> {
    const bookingIds = Array.from(
      new Set(
        bookings
          .map((booking: any) => booking?._id)
          .filter(Boolean)
          .map((id) => String(id)),
      ),
    );

    if (!bookingIds.length)
      return bookings as Array<EnrichedBookingPricing<T> & BookingInvoiceFields>;

    const invoices = await this.invoiceModel
      .find({
        bookingId: { $in: bookingIds },
        status: { $ne: InvoiceStatus.VOID },
      })
      .select('_id bookingId invoiceNumber status issuedAt createdAt')
      .sort({ createdAt: -1 })
      .lean();

    const invoiceByBookingId = new Map<string, (typeof invoices)[number]>();
    for (const invoice of invoices) {
      const bookingId = String((invoice as any).bookingId);
      if (!invoiceByBookingId.has(bookingId)) {
        invoiceByBookingId.set(bookingId, invoice);
      }
    }

    return bookings.map((booking: any) => {
      const invoice = invoiceByBookingId.get(String(booking._id));
      if (!invoice) return booking;

      const invoiceNumber = (invoice as any).invoiceNumber ?? null;

      return {
        ...booking,
        invoiceId: String((invoice as any)._id),
        invoiceNumber,
        invoiceRef: invoiceNumber,
        invoiceDoc: {
          _id: String((invoice as any)._id),
          invoiceNumber,
          status: (invoice as any).status,
          issuedAt: normalizeIsoDate((invoice as any).issuedAt),
        },
      };
    });
  }

  private async enrichBookingDoc<T extends BookingPricingSource>(
    booking: T,
  ): Promise<EnrichedBookingPricing<T> & BookingInvoiceFields> {
    const priced = hasStoredBookingPricing(booking)
      ? withStoredBookingPricing(booking)
      : withComputedBookingPricing(booking, await this.currency.getCurrencyRatesSnapshot());
    const [withCustomerActions] = await this.appendCustomerActionsBatch([priced]);
    const [withInvoiceRefs] = await this.appendInvoiceRefsBatch([withCustomerActions]);
    return withInvoiceRefs;
  }

  private async enrichBookingDocs<T extends BookingPricingSource>(
    bookings: T[],
  ): Promise<Array<EnrichedBookingPricing<T> & BookingInvoiceFields>> {
    if (!bookings.length)
      return [] as Array<EnrichedBookingPricing<T> & BookingInvoiceFields>;

    const needsComputedPricing = bookings.some((booking) => !hasStoredBookingPricing(booking));
    let pricedBookings;

    if (!needsComputedPricing) {
      pricedBookings = bookings.map((booking) => withStoredBookingPricing(booking));
    } else {
      const snapshot = await this.currency.getCurrencyRatesSnapshot();
      pricedBookings = bookings.map((booking) =>
        hasStoredBookingPricing(booking)
          ? withStoredBookingPricing(booking)
          : withComputedBookingPricing(booking, snapshot),
      );
    }

    const withCustomerActions = await this.appendCustomerActionsBatch(pricedBookings);
    return this.appendInvoiceRefsBatch(withCustomerActions) as any;
  }

  // ── Get slot availability for a service on a date ─────────
  async getSlotAvailability(serviceId: string, date: string) {
    const service = await this.serviceModel.findById(serviceId);
    if (!service) throw ApiException.notFound('Service not found');
    if (service.status !== ServiceStatus.ACTIVE) {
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
      return { available: false, reason: 'Service not available on this day', slots: [] };
    }

    // Check if date is blocked by provider
    const dayStart = toDayStart(requestedDate);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const blocked = await this.blockedDateModel.findOne({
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
        this.countEffectivePaidSlot(
          service._id as mongoose.Types.ObjectId,
          requestedDate,
          slot.from,
          slot.to,
        ),
        this.countSlotBookings(
          service._id as mongoose.Types.ObjectId,
          requestedDate,
          slot.from,
          slot.to,
        ),
      ]);
      const bookingCount = paid.count;
      const totalPax = paid.pax;

      const remainingBookings = service.maxBookingsPerSlot - bookingCount;
      const remainingPax = service.maxPax != null ? service.maxPax - totalPax : null;
      const isFull = isSlotPaidFull(service, paid);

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

  // ── Race-to-pay: find alternative open slots for "slot full" notifications ──
  private async findAlternativeSlots(
    booking: { serviceId: mongoose.Types.ObjectId | null },
    limit = 5,
    daysToScan = 14,
  ): Promise<AlternativeSlot[]> {
    if (!booking.serviceId) return [];
    const results: AlternativeSlot[] = [];
    const base = toDayStart(new Date());

    for (let i = 1; i <= daysToScan && results.length < limit; i++) {
      const day = new Date(base);
      day.setUTCDate(day.getUTCDate() + i);
      let availability: Awaited<ReturnType<BookingService['getSlotAvailability']>>;
      try {
        availability = await this.getSlotAvailability(String(booking.serviceId), day.toISOString());
      } catch {
        continue;
      }
      if (!availability.available || !availability.slots?.length) continue;
      for (const slot of availability.slots) {
        if ((slot as { isFull: boolean }).isFull) continue;
        results.push({ date: day.toISOString(), from: slot.from, to: slot.to });
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  // ── Race-to-pay: decline the unpaid rivals once a slot fills ──
  private async cascadeDeclineUnpaidRivals(
    winner: IBookingHydrated,
    service: { maxPax?: number | null; maxBookingsPerSlot: number },
    usage: SlotPaidUsage,
  ): Promise<void> {
    if (!winner.serviceId || !winner.timeSlotFrom || !winner.timeSlotTo) return;

    const recordFull =
      enforceBookingRecordCap(service) && usage.count >= service.maxBookingsPerSlot;
    const remainingPax = service.maxPax != null ? service.maxPax - usage.pax : null;
    // Nothing to do while seats remain for everyone.
    if (!recordFull && (remainingPax === null || remainingPax > 0)) return;

    const dayStart = toDayStart(winner.requestedDate);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const rivals = await this.bookingModel.find({
      serviceId: winner.serviceId,
      requestedDate: { $gte: dayStart, $lte: dayEnd },
      timeSlotFrom: winner.timeSlotFrom,
      timeSlotTo: winner.timeSlotTo,
      // Rivals still competing for the slot are awaiting approval or awaiting payment.
      status: { $in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
      paymentStatus: PaymentStatus.UNPAID,
      _id: { $ne: winner._id },
    });
    if (!rivals.length) return;

    const alternatives = await this.findAlternativeSlots(winner);
    const provider = await this.providerModel
      .findById(winner.providerId)
      .select('businessName firstName lastName membershipNo')
      .lean();
    const providerName =
      (provider as { businessName?: string | null } | null)?.businessName?.trim() ||
      (provider ? `${provider.firstName} ${provider.lastName}`.trim() : '') ||
      'Provider';

    for (const rival of rivals) {
      // Keep rivals that can still fit when only pax (not record) capacity binds.
      const noRoom =
        recordFull || (remainingPax !== null ? rival.numberOfPax > remainingPax : false);
      if (!noRoom) continue;

      rival.set({
        status: BookingStatus.REJECTED,
        declineReason: BookingDeclineReason.SLOT_FILLED,
        rejectionReason:
          'This time slot was confirmed by another customer who completed payment first.',
      });
      await rival.save();

      const rivalUser = await this.userProfileModel
        .findOne({ userId: rival.userId })
        .select('firstName lastName email')
        .lean();
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_SLOT_FILLED,
        recipientId: rival.userId,
        recipient: rivalUser
          ? { email: rivalUser.email, name: `${rivalUser.firstName} ${rivalUser.lastName}` }
          : undefined,
        data: {
          bookingRef: rival.bookingRef,
          bookingId: String(rival._id),
          serviceName: rival.serviceType,
          recipientName: rivalUser ? `${rivalUser.firstName} ${rivalUser.lastName}` : 'there',
          providerName,
          providerMembershipNo: provider?.membershipNo ?? null,
          bookingDate: rival.requestedDate,
          bookingDateLabel: formatEmailWeekdayDate(rival.requestedDate),
          slotMonthLabel: formatEmailMonth(rival.requestedDate),
          selectedTimeSlot: formatBookingTimeRange(rival.timeSlotFrom, rival.timeSlotTo),
          locationLabel: formatBookingLocation(rival),
          findAnotherSlotUrl: rival.serviceId
            ? `${this.clientUrl}/user/dashboard/services/${encodeURIComponent(String(rival.serviceId))}`
            : `${this.clientUrl}/user/dashboard/services`,
          availableBookingsUrl: `${this.clientUrl}/user/dashboard/bookings`,
          alternatives,
        },
        priority: 'high',
        groupKey: `booking:${rival.bookingRef}`,
        idempotencyKey: `booking-slot-filled:${rival._id}`,
      });
    }
  }

  // ── Race-to-pay: a paid user who lost the race — refund + notify ──
  private async handleLostRace(booking: IBookingHydrated, reason: string): Promise<void> {
    if (booking.status === BookingStatus.PENDING || booking.status === BookingStatus.ACCEPTED) {
      booking.set({
        status: BookingStatus.REJECTED,
        declineReason: BookingDeclineReason.LOST_RACE,
        rejectionReason: reason,
      });
      await booking.save();
    }

    let refundRef: string | null = null;
    try {
      const refund = await this.paymentSeam.refundPaidBookingPayment(
        booking._id as mongoose.Types.ObjectId,
        `Auto-refund — slot already full when payment cleared (${booking.bookingRef})`,
        'system',
      );
      if (refund.status === 'refunded') {
        refundRef = refund.paymentRef ?? null;
        booking.set({ paymentStatus: PaymentStatus.REFUNDED });
        await booking.save();
      }
    } catch (err) {
      this.logger.error({ err, bookingId: booking._id }, 'Failed to auto-refund lost-race booking');
    }

    const alternatives = await this.findAlternativeSlots(booking);
    const lostUser = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email')
      .lean();
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_LOST_RACE,
      recipientId: booking.userId,
      recipient: lostUser
        ? { email: lostUser.email, name: `${lostUser.firstName} ${lostUser.lastName}` }
        : undefined,
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        recipientName: lostUser ? `${lostUser.firstName} ${lostUser.lastName}` : 'there',
        refundRef,
        alternatives,
      },
      priority: 'high',
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-lost-race:${booking._id}`,
    });
  }

  // ── Race-to-pay: notify the winner their slot is secured ──
  private async notifyBookingWon(booking: IBookingHydrated): Promise<void> {
    const wonUser = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email membershipNo')
      .lean();
    const wonProvider = await this.providerModel
      .findById(booking.providerId)
      .select('firstName lastName membershipNo')
      .lean();
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_CONFIRMED,
      recipientId: booking.userId,
      recipient: wonUser
        ? { email: wonUser.email, name: `${wonUser.firstName} ${wonUser.lastName}` }
        : undefined,
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        providerName: wonProvider
          ? `${wonProvider.firstName} ${wonProvider.lastName}`
          : 'Provider',
        providerMembershipNo: wonProvider?.membershipNo ?? null,
        date: booking.confirmedDate ?? booking.requestedDate,
        time: booking.timeSlotFrom ? `${booking.timeSlotFrom} - ${booking.timeSlotTo}` : 'TBD',
        recipientName: wonUser ? `${wonUser.firstName} ${wonUser.lastName}` : 'there',
        recipientMembershipNo: wonUser?.membershipNo ?? null,
        bookingUrl: `${this.clientUrl}/user/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`,
      },
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-confirmed:${booking._id}`,
    });
  }

  // ── Provider accepted the request — activate "Pay Now" and start the 3-day clock ──
  private async notifyBookingAccepted(booking: IBookingHydrated): Promise<void> {
    const acceptedUser = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email membershipNo')
      .lean();
    const acceptedProvider = await this.providerModel
      .findById(booking.providerId)
      .select('firstName lastName membershipNo')
      .lean();
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_ACCEPTED,
      recipientId: booking.userId,
      recipient: acceptedUser
        ? { email: acceptedUser.email, name: `${acceptedUser.firstName} ${acceptedUser.lastName}` }
        : undefined,
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        providerName: acceptedProvider
          ? `${acceptedProvider.firstName} ${acceptedProvider.lastName}`
          : 'Provider',
        providerMembershipNo: acceptedProvider?.membershipNo ?? null,
        recipientName: acceptedUser
          ? `${acceptedUser.firstName} ${acceptedUser.lastName}`
          : 'there',
        recipientMembershipNo: acceptedUser?.membershipNo ?? null,
        date: booking.requestedDate,
        time: booking.timeSlotFrom ? `${booking.timeSlotFrom} - ${booking.timeSlotTo}` : 'TBD',
        amount: booking.totalPrice,
        currency: booking.currency,
        paymentDueAt: booking.paymentDueAt,
        bookingUrl: `${this.clientUrl}/user/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`,
      },
      priority: 'high',
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-accepted:${booking._id}`,
    });
  }

  /**
   * Race-to-pay slot claim, invoked when a payment is confirmed. Atomically claims a
   * paid seat for the slot. The first payment(s) up to capacity win and are CONFIRMED;
   * a payment that arrives after the slot filled (or for an expired/cancelled request)
   * loses, is auto-refunded, and the user is notified with alternative slots.
   *
   * Idempotent: a replayed payment callback for an already-won booking returns "won"
   * without re-claiming. The race runs among ACCEPTED bookings (provider already approved).
   */
  async finalizeSlotOnPayment(
    bookingId: string | mongoose.Types.ObjectId,
  ): Promise<FinalizeOutcome> {
    const booking = await this.bookingModel.findById(bookingId);
    if (!booking) return 'lost';

    // Idempotent replay — already the confirmed-and-paid winner.
    if (
      booking.status === BookingStatus.CONFIRMED &&
      booking.paymentStatus === PaymentStatus.PAID
    ) {
      return 'won';
    }

    // The request was auto-declined / cancelled before the payment cleared — they paid
    // for nothing, so refund + notify.
    if (booking.status === BookingStatus.REJECTED || booking.status === BookingStatus.CANCELLED) {
      await this.handleLostRace(booking, 'Your request was no longer active when payment cleared');
      return 'lost';
    }

    // A booking past the race stage (already delivered/completed, or confirmed under a legacy
    // flow) already holds its slot — just mark it paid. The race-to-pay core below runs only
    // for ACCEPTED bookings (the only status from which "Pay Now" is reachable).
    if (booking.status !== BookingStatus.ACCEPTED) {
      const nextStatus = [BookingStatus.DELIVERED, BookingStatus.COMPLETED].includes(booking.status)
        ? booking.status
        : BookingStatus.CONFIRMED;
      booking.set({
        status: nextStatus,
        paymentStatus: PaymentStatus.PAID,
        paidAt: new Date(),
        confirmedAt:
          nextStatus === BookingStatus.CONFIRMED ? new Date() : booking.confirmedAt || null,
      });
      await booking.save();
      const svc = booking.serviceId
        ? await this.serviceModel.findById(booking.serviceId).lean()
        : null;
      const k = svc ? slotKeyOf(booking) : null;
      if (svc && k) await this.claimSlotSeat(svc, k, booking.numberOfPax); // best-effort counter sync
      return 'won';
    }

    const service = booking.serviceId
      ? await this.serviceModel.findById(booking.serviceId).lean()
      : null;
    const key = service ? slotKeyOf(booking) : null;

    // Slot-bound bookings must win a seat; slotless / custom-request bookings always pass.
    let usage: SlotPaidUsage | null = null;
    if (service && key) {
      const claimed = await this.claimSlotSeat(service, key, booking.numberOfPax);
      if (!claimed) {
        await this.handleLostRace(
          booking,
          'This slot was filled by another customer before your payment cleared',
        );
        return 'lost';
      }
      usage = { count: claimed.paidCount, pax: claimed.paidPax };
    }

    // Atomically flip to the paid+confirmed winner, only from ACCEPTED (guards against a
    // concurrent expiry sweep flipping it to REJECTED).
    const confirmedDate = booking.requestedDate;
    const confirmedEndDate = booking.requestedEndDate ?? null;
    const won = await this.bookingModel.findOneAndUpdate(
      { _id: booking._id, status: BookingStatus.ACCEPTED },
      {
        $set: {
          status: BookingStatus.CONFIRMED,
          paymentStatus: PaymentStatus.PAID,
          paidAt: new Date(),
          confirmedAt: new Date(),
          confirmedDate,
          confirmedEndDate,
        },
      },
      { new: true },
    );

    if (!won) {
      // Lost the flip (swept to expired concurrently) — release the seat we took.
      if (service && key) await this.releaseSlotSeat(key, booking.numberOfPax);
      await this.handleLostRace(booking, 'Your request expired before payment cleared');
      return 'lost';
    }

    // WON — auto-block dates and decline the unpaid rivals if the slot is now full.
    await this.autoBlockDates(
      won.providerId.toString(),
      won._id as mongoose.Types.ObjectId,
      confirmedDate,
      confirmedEndDate,
    );
    if (service && usage) {
      await this.cascadeDeclineUnpaidRivals(won, service, usage);
    }
    await this.notifyBookingWon(won);

    // Marketing-member commission: accrue on the customer's first successful
    // payment. Idempotent (one per referral) + fire-and-forget so a commission
    // failure never blocks the booking.
    void this.commission.accrueCommissionForFirstPayment({
      referredUserId: won.userId,
      paymentAmount: won.totalPriceLkr ?? won.totalPrice,
      currency: won.totalPriceLkr != null ? 'LKR' : won.currency,
      sourceRef: String(won._id),
    });

    this.logger.log({ bookingRef: won.bookingRef }, 'Race-to-pay: slot won and confirmed');
    return 'won';
  }

  // ── Create booking ────────────────────────────────────────
  async createBooking(
    userId: string,
    data: any,
    viewer: { canSeeTest?: boolean } = {},
  ): Promise<any> {
    const service = await this.serviceModel.findById(data.serviceId);
    if (!service) throw ApiException.notFound('Service not found');
    // Test-provider services are bookable only by test users/admins; for anyone
    // else they don't "exist".
    if (service.isTestProvider && !viewer.canSeeTest) {
      throw ApiException.notFound('Service not found');
    }
    if (service.status !== 'active') throw ApiException.badRequest('Service is not active');
    const deliveryModeDetail = inferServiceDeliveryModeDetail(service);

    const requestedDate = new Date(data.requestedDate);
    this.assertBookingLeadTime(requestedDate);

    // Validate date is within service period
    if (requestedDate < service.startDate || requestedDate > service.endDate) {
      throw ApiException.badRequest('Requested date is outside the service period');
    }

    // Validate day of week is available
    const dayOfWeek = requestedDate.getUTCDay();
    if (
      service.availability?.daysOfWeek?.length &&
      !service.availability.daysOfWeek.includes(dayOfWeek)
    ) {
      throw ApiException.badRequest('Service is not available on this day of the week');
    }

    // Validate pax against service limits
    if (data.numberOfPax < service.minPax) {
      throw ApiException.badRequest(`Minimum ${service.minPax} participants required`);
    }
    if (service.maxPax != null && data.numberOfPax > service.maxPax) {
      throw ApiException.badRequest(`Maximum ${service.maxPax} participants allowed`);
    }

    // Check if date is blocked by provider (manual blocks only)
    const dayStart = toDayStart(requestedDate);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCHours(23, 59, 59, 999);

    const blocked = await this.blockedDateModel.findOne({
      providerId: service.providerId.toString(),
      date: { $gte: dayStart, $lte: dayEnd },
      isAutoBlocked: false,
    });
    if (blocked) {
      throw ApiException.conflict('Provider is not available on the requested date');
    }

    // Validate time slot if provided
    const timeSlotFrom = data.timeSlotFrom || null;
    const timeSlotTo = data.timeSlotTo || null;
    // How many other requests already compete for this slot (transparency for the user).
    let otherSlotRequests = 0;

    if (timeSlotFrom && timeSlotTo && service.timeSlots.length > 0) {
      const validSlot = service.timeSlots.some(
        (s: any) => s.from === timeSlotFrom && s.to === timeSlotTo,
      );
      if (!validSlot) {
        throw ApiException.badRequest('Invalid time slot — not offered by this service');
      }

      // First Paid, First Secured: a request does NOT reserve the slot — up to 3 users may
      // compete for the same slot and the first ACCEPTED user to PAY wins. We refuse a new
      // request when the slot is already fully booked by PAID bookings (no chance to win)…
      const paid = await this.countEffectivePaidSlot(
        service._id as mongoose.Types.ObjectId,
        requestedDate,
        timeSlotFrom,
        timeSlotTo,
      );
      if (isSlotPaidFull(service, paid)) {
        throw ApiException.conflict('This time slot is already fully booked');
      }
      if (service.maxPax != null && paid.pax + data.numberOfPax > service.maxPax) {
        throw ApiException.conflict(
          `Only ${service.maxPax - paid.pax} participant spots remaining in this slot`,
        );
      }

      // …or when it already has the maximum number of competing requests.
      const activeRequests = await this.countActiveSlotRequests(
        service._id as mongoose.Types.ObjectId,
        requestedDate,
        timeSlotFrom,
        timeSlotTo,
      );
      if (activeRequests >= MAX_SLOT_REQUESTS) {
        throw ApiException.conflict(
          'This date & time has reached its booking limit. Please select another available date.',
        );
      }
      otherSlotRequests = activeRequests;
    }

    // Prevent user from booking own service
    if (userId === service.providerId.toString()) {
      throw ApiException.badRequest('You cannot book your own service');
    }

    const requestedDeliveryMethod = data.deliveryMethod || service.deliveryMethod;
    const allowedDeliveryMethods =
      service.deliveryMethod === 'hybrid' ? ['online', 'on_site'] : [service.deliveryMethod];
    if (!allowedDeliveryMethods.includes(requestedDeliveryMethod)) {
      throw ApiException.badRequest('Selected delivery method is not available for this service');
    }

    const needsCustomerAddress =
      requestedDeliveryMethod === 'on_site' &&
      (deliveryModeDetail === DeliveryModeDetail.CUSTOMER_LOCATION ||
        deliveryModeDetail === DeliveryModeDetail.CUSTOMER_LOCATION_ONLINE);
    const customerAddress = data.customerAddress;
    if (needsCustomerAddress) {
      if (
        !customerAddress ||
        typeof customerAddress !== 'object' ||
        !String(customerAddress.street ?? '').trim() ||
        !String(customerAddress.city ?? '').trim() ||
        !String(customerAddress.country ?? '').trim()
      ) {
        throw ApiException.badRequest(
          'Customer service address is required for customer-location bookings',
        );
      }
    }

    const slotDurationMinutes = computeSlotDurationMinutes(timeSlotFrom, timeSlotTo);
    const totalPrice = calculateTotalPrice(
      service.price,
      service.priceType,
      data.numberOfPax,
      slotDurationMinutes,
    );
    const pricingSnapshot = await this.currency.getCurrencyRatesSnapshot();
    const unitPricing = convertAmountToLkr(service.price, service.currency, pricingSnapshot);
    const totalPricing = convertAmountToLkr(totalPrice, service.currency, pricingSnapshot);
    const exchangeRateUpdatedAt =
      totalPricing.exchangeRateUpdatedAt ?? unitPricing.exchangeRateUpdatedAt ?? null;

    const booking = await this.bookingModel.create({
      userId,
      providerId: service.providerId,
      serviceId: service._id,
      serviceType: service.subject,
      requestedDate,
      requestedEndDate: data.requestedEndDate ? new Date(data.requestedEndDate) : null,
      requestedTimeSlot: data.requestedTimeSlot || null,
      timeSlotFrom,
      timeSlotTo,
      alternativeDate: data.alternativeDate ? new Date(data.alternativeDate) : null,
      numberOfPax: data.numberOfPax,
      participants: data.participants || [],
      unitPrice: service.price,
      totalPrice,
      unitPriceLkr: unitPricing.amountLkr,
      totalPriceLkr: totalPricing.amountLkr,
      exchangeRateToLkr: totalPricing.exchangeRateToLkr ?? unitPricing.exchangeRateToLkr ?? null,
      exchangeRateUpdatedAt: exchangeRateUpdatedAt ? new Date(exchangeRateUpdatedAt) : null,
      currency: service.currency,
      priceType: service.priceType,
      slotDurationMinutes,
      deliveryMethod: requestedDeliveryMethod,
      userMessage: data.userMessage || null,
      customerAddress: needsCustomerAddress
        ? {
            street: String(customerAddress.street ?? '').trim(),
            city: String(customerAddress.city ?? '').trim(),
            ...(String(customerAddress.state ?? '').trim()
              ? { state: String(customerAddress.state ?? '').trim() }
              : {}),
            ...(String(customerAddress.postalCode ?? '').trim()
              ? { postalCode: String(customerAddress.postalCode ?? '').trim() }
              : {}),
            country: String(customerAddress.country ?? '').trim(),
          }
        : null,
      customerMapLink:
        needsCustomerAddress && typeof data.customerMapLink === 'string'
          ? data.customerMapLink.trim() || null
          : null,
      locationInstructions:
        needsCustomerAddress && typeof data.locationInstructions === 'string'
          ? data.locationInstructions.trim() || null
          : null,
      status: BookingStatus.PENDING,
      paymentStatus: PaymentStatus.UNPAID,
      // First Paid, First Secured: the request is NOT payable yet — the provider must accept
      // it first, which starts the 3-day payment window. paymentDueAt stays null until then.
      paymentDueAt: null,
    });

    this.logger.log(
      { bookingRef: booking.bookingRef, userId, serviceId: data.serviceId, timeSlotFrom, timeSlotTo },
      'Booking created',
    );

    // The user is NOT emailed at creation — "Pay Now" is not active yet and the
    // "Awaiting Provider Approval" status (plus the transparency note about other
    // bookings on this slot) is surfaced in the create response and the FE/app.

    // Notify the provider about the new booking request
    const [createdProvider, createdCustomer] = await Promise.all([
      this.providerModel
        .findById(booking.providerId)
        .select('firstName lastName email userId membershipNo')
        .lean(),
      this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email membershipNo userId')
        .lean(),
    ]);
    if (createdProvider) {
      const customerName = createdCustomer
        ? [createdCustomer.firstName, createdCustomer.lastName].filter(Boolean).join(' ').trim()
        : '';
      const customerIdentifier = createdCustomer?.membershipNo || booking.userId;

      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_CREATED,
        recipientId: createdProvider.userId,
        recipient: {
          email: createdProvider.email,
          name: `${createdProvider.firstName} ${createdProvider.lastName}`,
        },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: booking._id.toString(),
          serviceName: booking.serviceType,
          recipientName: `${createdProvider.firstName} ${createdProvider.lastName}`,
          recipientMembershipNo: createdProvider.membershipNo ?? null,
          customerName,
          customerMembershipNo: createdCustomer?.membershipNo ?? null,
          customerId: booking.userId,
          customerIdentifier,
          date: booking.requestedDate,
          reviewUrl: `${this.clientUrl}/provider/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`,
        },
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-created:${booking._id}`,
      });
    }

    const enriched = await this.enrichBookingDoc(booking.toObject());
    // Transparency: tell the FE how many other bookings already compete for this slot.
    return { ...enriched, othersOnSlot: otherSlotRequests };
  }

  // ── List user bookings ────────────────────────────────────
  async listUserBookings(userId: string, filters: any) {
    const { status, serviceType, fromDate, toDate, page, limit } = normalizeListWindow(filters);

    const query: Record<string, unknown> = { userId };
    if (status) query.status = status;
    if (serviceType) query.serviceType = serviceType;
    if (fromDate || toDate) {
      query.requestedDate = {};
      if (fromDate) (query.requestedDate as any).$gte = new Date(fromDate);
      if (toDate) (query.requestedDate as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.bookingModel
        .find(query)
        .populate(SERVICE_POPULATE_LIST)
        .populate('providerId', 'firstName lastName membershipNo')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.bookingModel.countDocuments(query),
    ]);

    return { docs: await this.enrichBookingDocs(docs), total, page, limit };
  }

  // ── List provider incoming bookings ───────────────────────
  async listProviderBookings(providerUserId: string, filters: any) {
    const { status, serviceType, fromDate, toDate, page, limit } = normalizeListWindow(filters);

    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId) {
      return { docs: [], total: 0, page, limit };
    }

    const query: Record<string, unknown> = {
      providerId: providerDocId,
    };
    if (status) query.status = status;
    if (serviceType) query.serviceType = serviceType;
    if (fromDate || toDate) {
      query.requestedDate = {};
      if (fromDate) (query.requestedDate as any).$gte = new Date(fromDate);
      if (toDate) (query.requestedDate as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [rawDocs, total] = await Promise.all([
      this.bookingModel
        .find(query)
        .populate(SERVICE_POPULATE_LIST)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.bookingModel.countDocuments(query),
    ]);

    // Booking.userId is a Better Auth user id string — not a Mongoose ref —
    // so we can't `.populate("userId")`. Manually attach the user's profile
    // so the provider board can show the customer membership number while
    // still retaining the name/email for admin and messaging contexts.
    const userIds = [...new Set(rawDocs.map((d) => d.userId).filter(Boolean) as string[])];
    const userProfiles = userIds.length
      ? await this.userProfileModel
          .find({ userId: { $in: userIds } })
          .select('userId firstName lastName name email membershipNo')
          .lean()
      : [];
    const userMap = new Map(userProfiles.map((u) => [u.userId, u]));

    const docs = rawDocs.map((d) => {
      if (typeof d.userId !== 'string') return d;
      const profile = userMap.get(d.userId);
      if (!profile) return d;
      const fullName =
        [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() || null;
      return {
        ...d,
        // Preserve the original string id under `userIdRaw` so any caller
        // that needs the auth id still has it. Replace `userId` with an
        // object that exposes the customer's real name to the FE mapper.
        userIdRaw: d.userId,
        userId: {
          _id: d.userId,
          firstName: profile.firstName ?? null,
          lastName: profile.lastName ?? null,
          name: fullName,
          email: profile.email ?? null,
          membershipNo: profile.membershipNo ?? null,
        },
      };
    });

    return { docs: await this.enrichBookingDocs(docs as any), total, page, limit };
  }

  // ── Get booking by ID ─────────────────────────────────────
  async getBookingById(id: string, requesterId: string, role: string) {
    // Raw fetch for access check (providerId is ObjectId, not populated)
    const raw = await this.bookingModel.findById(id).lean();
    if (!raw) throw ApiException.notFound('Booking not found');

    const providerDocId = await this.resolveProviderDocumentId(requesterId);
    const isOwner = raw.userId === requesterId;
    const isProvider =
      providerDocId != null && raw.providerId?.toString() === providerDocId.toString();
    const isAdmin = role === 'admin';

    if (!isOwner && !isProvider && !isAdmin) {
      throw ApiException.forbidden('You do not have access to this booking');
    }

    // Return with populated refs for display
    const booking = await this.bookingModel
      .findById(id)
      .populate(SERVICE_POPULATE_DETAIL)
      .populate('providerId', 'firstName lastName membershipNo')
      .lean();

    return booking ? this.enrichBookingDoc(booking) : booking;
  }

  // ── Provider: Accept a booking request (or update delivery details) ──────────
  async confirmBooking(id: string, providerUserId: string, data: any) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (
      ![BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.CONFIRMED].includes(
        booking.status,
      )
    ) {
      throw ApiException.badRequest(`Cannot update a booking that is ${booking.status}`);
    }

    // ── Accept path: PENDING → ACCEPTED (Awaiting Payment) ──
    if (booking.status === BookingStatus.PENDING) {
      const acceptedAt = new Date();
      booking.set({
        status: BookingStatus.ACCEPTED,
        acceptedAt,
        // 3-day window from acceptance, shortened when the service date is sooner.
        paymentDueAt: computePaymentDeadline(acceptedAt, booking.requestedDate),
        ...(data.meetingLink !== undefined ? { meetingLink: data.meetingLink || null } : {}),
        ...(data.venue !== undefined ? { venue: data.venue || null } : {}),
        ...(data.providerNotes !== undefined
          ? { providerNotes: data.providerNotes || null }
          : {}),
      });
      await booking.save();

      try {
        await this.paymentSeam.ensureAcceptedBookingInvoice(booking as any);
      } catch (err) {
        this.logger.warn(
          { bookingRef: booking.bookingRef, bookingId: booking._id, err },
          'Failed to generate invoice for accepted booking',
        );
      }

      // No calendar block yet — the slot is secured only on payment.
      await this.notifyBookingAccepted(booking);
      this.logger.log(
        { bookingRef: booking.bookingRef, providerUserId, paymentDueAt: booking.paymentDueAt },
        'Booking accepted — payment window started',
      );
      return this.enrichBookingDoc(booking.toObject());
    }

    // ── Detail-update path: ACCEPTED / CONFIRMED ──
    const datesChanged =
      booking.status === BookingStatus.CONFIRMED &&
      (data.confirmedDate != null || data.confirmedEndDate != null);
    const confirmedDate = data.confirmedDate
      ? new Date(data.confirmedDate)
      : (booking.confirmedDate ?? booking.requestedDate);
    const confirmedEndDate = data.confirmedEndDate
      ? new Date(data.confirmedEndDate)
      : (booking.confirmedEndDate ?? booking.requestedEndDate);

    booking.set({
      ...(data.confirmedDate != null ? { confirmedDate } : {}),
      ...(data.confirmedEndDate != null ? { confirmedEndDate } : {}),
      ...(data.meetingLink !== undefined ? { meetingLink: data.meetingLink || null } : {}),
      ...(data.venue !== undefined ? { venue: data.venue || null } : {}),
      ...(data.providerNotes !== undefined ? { providerNotes: data.providerNotes || null } : {}),
    });
    await booking.save();

    if (datesChanged) {
      // A confirmed booking's dates moved — re-apply the provider's calendar block.
      await this.removeAutoBlockedDates(booking._id as mongoose.Types.ObjectId);
      await this.autoBlockDates(
        booking.providerId.toString(),
        booking._id as mongoose.Types.ObjectId,
        confirmedDate,
        confirmedEndDate,
      );
    }

    this.logger.log({ bookingRef: booking.bookingRef, providerUserId }, 'Booking details updated');

    return this.enrichBookingDoc(booking.toObject());
  }

  /** Explicit alias for the accept action (PENDING → ACCEPTED). */
  async acceptBooking(id: string, providerUserId: string, data: any) {
    return this.confirmBooking(id, providerUserId, data);
  }

  // ── Provider: Reject booking ──────────────────────────────
  async rejectBooking(id: string, providerUserId: string, rejectionReason: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (booking.status !== BookingStatus.PENDING) {
      throw ApiException.badRequest(`Booking is already ${booking.status}`);
    }

    booking.set({
      status: BookingStatus.REJECTED,
      declineReason: BookingDeclineReason.PROVIDER_DECLINED,
      rejectionReason,
    });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, providerUserId },
      'Booking declined by provider',
    );

    // Notify the user that the provider declined their booking
    const rejectUser = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email')
      .lean();
    if (rejectUser) {
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_DECLINED,
        recipientId: booking.userId,
        recipient: {
          email: rejectUser.email,
          name: `${rejectUser.firstName} ${rejectUser.lastName}`,
        },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: booking._id.toString(),
          serviceName: booking.serviceType,
          rejectionReason,
          recipientName: `${rejectUser.firstName} ${rejectUser.lastName}`,
        },
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-rejected:${booking._id}`,
      });
    }

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── User: Cancel booking ──────────────────────────────────
  async cancelBooking(id: string, userId: string, cancellationReason: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only cancel your own bookings');
    }
    if (
      ![BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.CONFIRMED].includes(
        booking.status,
      )
    ) {
      throw ApiException.badRequest(`Cannot cancel a booking that is ${booking.status}`);
    }

    // Paid bookings → compute the policy tier and open a refund review for the partial amount.
    let refundPercent: number | null = null;
    if (booking.paymentStatus === PaymentStatus.PAID) {
      const serviceDate = booking.confirmedDate ?? booking.requestedDate;
      refundPercent = computeRefundTier(serviceDate);
      await this.paymentSeam.openCancellationRefundReview(
        booking._id as mongoose.Types.ObjectId,
        refundPercent,
        `Customer cancelled booking ${booking.bookingRef} (${refundPercent}% policy refund): ${cancellationReason}`,
      );
    }

    // Free the secured slot seat and unblock the provider's calendar if this booking was paid.
    if (booking.status === BookingStatus.CONFIRMED) {
      await this.removeAutoBlockedDates(booking._id as mongoose.Types.ObjectId);
      const key = slotKeyOf(booking);
      if (key && booking.paymentStatus === PaymentStatus.PAID) {
        await this.releaseSlotSeat(key, booking.numberOfPax);
      }
    }

    booking.set({
      status: BookingStatus.CANCELLED,
      declineReason: BookingDeclineReason.CANCELLED_BY_USER,
      cancellationReason,
      cancelledAt: new Date(),
    });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, userId, refundPercent },
      'Booking cancelled by user',
    );

    // Notify both user and provider about cancellation
    const cancelParties = await this.lookupBookingParticipants(booking);
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_CANCELLED,
      recipientId: cancelParties.providerUserId,
      recipient: { email: cancelParties.providerEmail, name: cancelParties.providerName },
      data: {
        bookingRef: booking.bookingRef,
        bookingId: booking._id.toString(),
        serviceName: booking.serviceType,
        cancellationReason,
        recipientName: cancelParties.providerName,
        cancelledBy: cancelParties.userName,
      },
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-cancelled:${booking._id}:provider`,
    });
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_CANCELLED,
      recipientId: booking.userId,
      recipient: { email: cancelParties.userEmail, name: cancelParties.userName },
      data: {
        bookingRef: booking.bookingRef,
        bookingId: booking._id.toString(),
        serviceName: booking.serviceType,
        cancellationReason,
        recipientName: cancelParties.userName,
        cancelledBy: cancelParties.userName,
      },
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-cancelled:${booking._id}:user`,
    });

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Provider: Cancel a booking ────────────────────────────
  async providerCancelBooking(id: string, providerUserId: string, cancellationReason: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (
      ![BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.CONFIRMED].includes(
        booking.status,
      )
    ) {
      throw ApiException.badRequest(`Cannot cancel a booking that is ${booking.status}`);
    }

    const refundResult =
      booking.paymentStatus === PaymentStatus.PAID
        ? await this.paymentSeam.refundPaidBookingPayment(
            booking._id as mongoose.Types.ObjectId,
            `Provider cancelled booking ${booking.bookingRef}: ${cancellationReason}`,
            providerUserId,
            'provider' as any,
          )
        : null;

    if (booking.status === BookingStatus.CONFIRMED) {
      await this.removeAutoBlockedDates(booking._id as mongoose.Types.ObjectId);
      const key = slotKeyOf(booking);
      if (key && booking.paymentStatus === PaymentStatus.PAID) {
        await this.releaseSlotSeat(key, booking.numberOfPax);
      }
    }

    booking.set({
      status: BookingStatus.CANCELLED,
      declineReason: BookingDeclineReason.CANCELLED_BY_PROVIDER,
      ...(refundResult?.status === 'refunded' ? { paymentStatus: PaymentStatus.REFUNDED } : {}),
      cancellationReason,
      cancelledAt: new Date(),
    });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, providerUserId },
      'Booking cancelled by provider — full refund issued',
    );

    const parties = await this.lookupBookingParticipants(booking);
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_CANCELLED,
      recipientId: booking.userId,
      recipient: { email: parties.userEmail, name: parties.userName },
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        cancellationReason,
        recipientName: parties.userName,
        cancelledBy: parties.providerName,
        fullRefund: booking.paymentStatus === PaymentStatus.REFUNDED,
      },
      priority: 'high',
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-cancelled-by-provider:${booking._id}`,
    });

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Provider: Mark as delivered ────────────────────────────
  async markDelivered(id: string, providerUserId: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (booking.status !== BookingStatus.CONFIRMED) {
      throw ApiException.badRequest('Only confirmed bookings can be marked as delivered');
    }
    if (booking.paymentStatus !== PaymentStatus.PAID) {
      throw ApiException.badRequest('Only paid bookings can be marked as delivered');
    }

    const deliveryEndTime = resolveBookingDeliveryEndTime(booking);
    if (deliveryEndTime && deliveryEndTime.getTime() > Date.now()) {
      throw ApiException.badRequest(
        'This booking can be marked as delivered only after the final scheduled end time',
      );
    }

    await this.transitionToDelivered(booking);

    // Notify user
    const deliverUser = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email')
      .lean();
    if (deliverUser) {
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_DELIVERED,
        recipientId: booking.userId,
        recipient: {
          email: deliverUser.email,
          name: `${deliverUser.firstName} ${deliverUser.lastName}`,
        },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: booking._id.toString(),
          serviceName: booking.serviceType,
          recipientName: `${deliverUser.firstName} ${deliverUser.lastName}`,
        },
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-delivered:${booking._id}`,
      });
    }

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Shared delivery routine ─────────────────────────────
  private async transitionToDelivered(
    booking: IBookingHydrated,
    autoNotes?: string,
  ): Promise<IBookingHydrated> {
    if (booking.status === BookingStatus.DELIVERED || booking.status === BookingStatus.COMPLETED) {
      return booking;
    }

    const updateData: any = {
      status: BookingStatus.DELIVERED,
      deliveredAt: new Date(),
    };

    if (autoNotes) {
      updateData.providerNotes = booking.providerNotes
        ? `${booking.providerNotes}\n${autoNotes}`
        : autoNotes;
    }

    booking.set(updateData);
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, autoNotes: !!autoNotes },
      'Booking transitioned to delivered',
    );

    if (booking.deliveredAt) {
      // PAYOUT_HOLD_DAYS is added to env.schema by synthesis (see envSchemaSnippet).
      const holdDays = Number((this.config.get as any)('PAYOUT_HOLD_DAYS') ?? 7);
      const holdMs = holdDays * 24 * 60 * 60 * 1000;
      const settlementDate = new Date(booking.deliveredAt.getTime() + holdMs);

      await this.paymentSeam.setSettlementOnDeliver(
        booking._id as mongoose.Types.ObjectId,
        settlementDate,
      );
    }

    return booking;
  }

  // ── Shared completion routine ─────────────────────────────
  private async transitionToCompleted(
    booking: IBookingHydrated,
    completedBy: 'provider' | 'user' | 'system' | 'admin',
    bypassDeliveredCheck: boolean = false,
  ): Promise<IBookingHydrated> {
    if (booking.status === BookingStatus.COMPLETED) {
      return booking;
    }
    if (!bypassDeliveredCheck && booking.status !== BookingStatus.DELIVERED) {
      throw ApiException.badRequest('Only delivered bookings can be completed');
    }

    let completionSource: BookingCompletionSource | null = null;
    if (completedBy === 'user') {
      completionSource = BookingCompletionSource.CUSTOMER;
    } else if (completedBy === 'provider') {
      completionSource = BookingCompletionSource.PROVIDER;
    } else if (completedBy === 'system') {
      completionSource = BookingCompletionSource.SYSTEM;
    } else if (completedBy === 'admin') {
      completionSource = BookingCompletionSource.ADMIN;
    }

    booking.set({
      status: BookingStatus.COMPLETED,
      completedAt: new Date(),
      completionSource,
    });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, completedBy },
      'Booking transitioned to completed',
    );

    // Award incentive points to both user and provider — provider user id needed for points
    const provider = await this.providerModel
      .findById(booking.providerId)
      .select('userId')
      .lean();
    if (provider?.userId) {
      try {
        await this.incentiveTriggers.awardBookingCompletedPoints(
          booking.userId,
          provider.userId,
          String(booking._id),
        );
        await this.incentiveTriggers.awardFirstBookingBonusIfEligible(
          booking.userId,
          String(booking._id),
        );
      } catch (err) {
        this.logger.warn(
          { err, bookingId: booking._id },
          'Failed to award booking completion points (non-critical)',
        );
      }
    }

    const parties = await this.lookupBookingParticipants(booking);
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_COMPLETED,
      recipientId: booking.userId,
      recipient: { email: parties.userEmail, name: parties.userName },
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        recipientName: parties.userName,
        completedBy,
      },
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-completed:${booking._id}:user`,
    });
    this.publisher.publishNotification({
      type: NotificationEvent.BOOKING_COMPLETED,
      recipientId: parties.providerUserId,
      recipient: { email: parties.providerEmail, name: parties.providerName },
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        recipientName: parties.providerName,
        completedBy,
      },
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `booking-completed:${booking._id}:provider`,
    });

    return booking;
  }

  // ── Centralized customer completion helper ─────────────────
  async transitionToCustomerCompleted(booking: IBookingHydrated): Promise<IBookingHydrated> {
    if (booking.status === BookingStatus.COMPLETED) {
      return booking;
    }
    if (booking.status !== BookingStatus.DELIVERED) {
      throw ApiException.badRequest('Only delivered bookings can be completed by the customer');
    }

    // Find associated payment
    const payment = await this.paymentSeam.findPaidPaymentForBooking(
      booking._id as mongoose.Types.ObjectId,
    );
    if (!payment) {
      throw ApiException.badRequest('Associated paid payment not found');
    }

    // Ensure there is no active payout block (dispute)
    const isDisputed = this.paymentSeam
      .getActiveDisputeStatuses()
      .includes(payment.refundRequestStatus);
    if (isDisputed) {
      throw ApiException.badRequest('Cannot complete booking while an active dispute/case exists.');
    }

    if (
      payment.settlementAvailableAt &&
      new Date(payment.settlementAvailableAt).getTime() <= Date.now()
    ) {
      throw ApiException.badRequest('The customer review period has expired.');
    }

    // Immediately release settlement
    await this.paymentSeam.releaseSettlementNow(payment._id);

    // Transition booking to completed
    await this.transitionToCompleted(booking, 'user');

    return booking;
  }

  // ── User: Acknowledge delivery ────────────────────────────
  async userAcknowledgeDelivery(id: string, userId: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only acknowledge your own bookings');
    }
    if (booking.status === BookingStatus.COMPLETED) {
      // Idempotent — already completed (likely via cron or provider action)
      return this.enrichBookingDoc(booking.toObject());
    }
    if (booking.status !== BookingStatus.DELIVERED) {
      throw ApiException.badRequest(
        `Cannot confirm a ${booking.status} booking — wait until the provider marks it delivered`,
      );
    }

    const completed = await this.transitionToCustomerCompleted(booking);
    return this.enrichBookingDoc(completed.toObject());
  }

  // ── Provider: Mark as completed ───────────────────────────
  async markCompleted(id: string, providerUserId: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (booking.status !== BookingStatus.DELIVERED) {
      throw ApiException.badRequest('Only delivered bookings can be marked as completed');
    }

    const completed = await this.transitionToCompleted(booking, 'provider');
    return this.enrichBookingDoc(completed.toObject());
  }

  // ── Validate a target date/slot for a (re)schedule, enforcing the 3-request cap ──
  private async assertSlotBookable(
    service: {
      _id: unknown;
      startDate: Date;
      endDate: Date;
      availability?: any;
      timeSlots: any[];
      maxPax?: number | null;
      maxBookingsPerSlot: number;
    },
    requestedDate: Date,
    timeSlotFrom: string | null,
    timeSlotTo: string | null,
    numberOfPax: number,
    excludeBookingId: mongoose.Types.ObjectId,
  ) {
    this.assertBookingLeadTime(requestedDate);

    if (requestedDate < service.startDate || requestedDate > service.endDate) {
      throw ApiException.badRequest('Requested date is outside the service period');
    }
    const dayOfWeek = requestedDate.getUTCDay();
    if (
      service.availability?.daysOfWeek?.length &&
      !service.availability.daysOfWeek.includes(dayOfWeek)
    ) {
      throw ApiException.badRequest('Service is not available on this day of the week');
    }

    if (timeSlotFrom && timeSlotTo) {
      const validSlot = service.timeSlots.some(
        (s: any) => s.from === timeSlotFrom && s.to === timeSlotTo,
      );
      if (!validSlot)
        throw ApiException.badRequest('Invalid time slot — not offered by this service');

      const paid = await this.countPaidSlot(
        service._id as mongoose.Types.ObjectId,
        requestedDate,
        timeSlotFrom,
        timeSlotTo,
        excludeBookingId,
      );
      if (isSlotPaidFull(service, paid)) {
        throw ApiException.conflict('This time slot is already fully booked');
      }
      const activeRequests = await this.countActiveSlotRequests(
        service._id as mongoose.Types.ObjectId,
        requestedDate,
        timeSlotFrom,
        timeSlotTo,
        excludeBookingId,
      );
      if (activeRequests >= MAX_SLOT_REQUESTS) {
        throw ApiException.conflict(
          'This date & time has reached its booking limit. Please select another available date.',
        );
      }
    }
  }

  // ── User: Change the date BEFORE payment ──────────────────
  async changeBookingDateBeforePayment(id: string, userId: string, data: any) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only change your own bookings');
    }
    if (![BookingStatus.PENDING, BookingStatus.ACCEPTED].includes(booking.status)) {
      throw ApiException.badRequest('The date can only be changed before payment');
    }
    if (booking.paymentStatus !== PaymentStatus.UNPAID) {
      throw ApiException.badRequest(
        'This booking is already paid — submit a reschedule request instead',
      );
    }
    if (!booking.serviceId) {
      throw ApiException.badRequest('This booking is not tied to a schedulable service');
    }

    const service = await this.serviceModel.findById(booking.serviceId);
    if (!service) throw ApiException.notFound('Service not found');

    const requestedDate = new Date(data.requestedDate);
    const timeSlotFrom = data.timeSlotFrom ?? booking.timeSlotFrom ?? null;
    const timeSlotTo = data.timeSlotTo ?? booking.timeSlotTo ?? null;
    await this.assertSlotBookable(
      service as any,
      requestedDate,
      timeSlotFrom,
      timeSlotTo,
      booking.numberOfPax,
      booking._id as mongoose.Types.ObjectId,
    );

    booking.set({
      requestedDate,
      requestedEndDate: data.requestedEndDate
        ? new Date(data.requestedEndDate)
        : booking.requestedEndDate,
      requestedTimeSlot: data.requestedTimeSlot ?? booking.requestedTimeSlot,
      timeSlotFrom,
      timeSlotTo,
      slotDurationMinutes: computeSlotDurationMinutes(timeSlotFrom, timeSlotTo),
      // Back to the start of the flow — provider must re-accept, which restarts the timer.
      status: BookingStatus.PENDING,
      acceptedAt: null,
      paymentDueAt: null,
    });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, userId },
      'Booking date changed before payment',
    );

    // Ask the provider to re-confirm the new date.
    const [provider, customer] = await Promise.all([
      this.providerModel
        .findById(booking.providerId)
        .select('firstName lastName email userId membershipNo')
        .lean(),
      this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email membershipNo userId')
        .lean(),
    ]);
    if (provider) {
      const customerName = customer
        ? [customer.firstName, customer.lastName].filter(Boolean).join(' ').trim()
        : '';
      const customerIdentifier = customer?.membershipNo || booking.userId;

      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_CREATED,
        recipientId: provider.userId,
        recipient: { email: provider.email, name: `${provider.firstName} ${provider.lastName}` },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          serviceName: booking.serviceType,
          recipientName: `${provider.firstName} ${provider.lastName}`,
          recipientMembershipNo: provider.membershipNo ?? null,
          customerName,
          customerMembershipNo: customer?.membershipNo ?? null,
          customerId: booking.userId,
          customerIdentifier,
          date: booking.requestedDate,
          dateChanged: true,
          reviewUrl: `${this.clientUrl}/provider/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`,
        },
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-date-changed:${booking._id}:${requestedDate.getTime()}`,
      });
    }

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── User: Request a reschedule AFTER payment ──────────────
  async requestReschedule(id: string, userId: string, data: any) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    if (booking.userId !== userId) {
      throw ApiException.forbidden('You can only reschedule your own bookings');
    }
    if (
      booking.status !== BookingStatus.CONFIRMED ||
      booking.paymentStatus !== PaymentStatus.PAID
    ) {
      throw ApiException.badRequest('Only confirmed, paid bookings can be rescheduled');
    }
    if (booking.rescheduleRequest?.status === RescheduleStatus.REQUESTED) {
      throw ApiException.badRequest('A reschedule request is already pending for this booking');
    }
    if (!data.requestedDate) throw ApiException.badRequest('A new date is required');

    const service = booking.serviceId
      ? await this.serviceModel.findById(booking.serviceId).lean()
      : null;
    await this.assertLinkedServiceExists(booking.serviceId);

    const requestedDate = new Date(data.requestedDate);
    const timeSlotFrom = data.timeSlotFrom ?? booking.timeSlotFrom ?? null;
    const timeSlotTo = data.timeSlotTo ?? booking.timeSlotTo ?? null;
    if (service) {
      await this.assertSlotBookable(
        service,
        requestedDate,
        timeSlotFrom,
        timeSlotTo,
        booking.numberOfPax,
        booking._id as mongoose.Types.ObjectId,
      );
    }

    booking.set({
      rescheduleRequest: {
        status: RescheduleStatus.REQUESTED,
        requestedDate,
        requestedEndDate: data.requestedEndDate ? new Date(data.requestedEndDate) : null,
        timeSlotFrom,
        timeSlotTo,
        note: data.note ?? null,
        priceDeltaLkr: data.priceDeltaLkr ?? null,
        requestedAt: new Date(),
        respondedAt: null,
        providerResponseNote: null,
      },
    });
    await booking.save();

    this.logger.log({ bookingRef: booking.bookingRef, userId }, 'Reschedule requested');

    const [provider, customer] = await Promise.all([
      this.providerModel
        .findById(booking.providerId)
        .select('firstName lastName email userId membershipNo')
        .lean(),
      this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email membershipNo')
        .lean(),
    ]);

    if (provider) {
      const customerName = customer ? `${customer.firstName} ${customer.lastName}`.trim() : 'Customer';
      const providerBookingUrl = `${this.clientUrl}/provider/bookings/${encodeURIComponent(String(booking._id))}`;

      this.publisher.publishNotification({
        type: NotificationEvent.RESCHEDULE_REQUESTED,
        recipientId: provider.userId,
        recipient: { email: provider.email, name: `${provider.firstName} ${provider.lastName}` },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          serviceName: booking.serviceType,
          recipientName: `${provider.firstName} ${provider.lastName}`,
          recipientMembershipNo: provider.membershipNo ?? null,
          customerName,
          customerMembershipNo: customer?.membershipNo ?? null,
          customerInitials: getInitials(customerName),
          originalDate: booking.confirmedDate ?? booking.requestedDate,
          originalDateLabel: formatEmailLongDate(booking.confirmedDate ?? booking.requestedDate),
          originalTime: formatBookingTimeRange(booking.timeSlotFrom, booking.timeSlotTo),
          newDate: booking.rescheduleRequest?.requestedDate,
          newDateLabel: formatEmailLongDate(booking.rescheduleRequest?.requestedDate),
          newDateShortLabel: formatEmailShortDate(booking.rescheduleRequest?.requestedDate),
          newTime: formatBookingTimeRange(
            booking.rescheduleRequest?.timeSlotFrom,
            booking.rescheduleRequest?.timeSlotTo,
          ),
          note: data.note ?? null,
          reason: data.note ?? 'Customer requested a new schedule',
          reviewUrl: providerBookingUrl,
          acceptUrl: `${providerBookingUrl}?reschedule=approve`,
          declineUrl: `${providerBookingUrl}?reschedule=reject`,
        },
        priority: 'high',
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `reschedule-requested:${booking._id}:${booking.rescheduleRequest?.requestedAt?.getTime()}`,
      });
    }

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Provider: Respond to a reschedule request ─────────────
  async respondReschedule(id: string, providerUserId: string, data: any) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');
    await this.assertLinkedServiceExists(booking.serviceId);
    const providerDocId = await this.resolveProviderDocumentId(providerUserId);
    if (!providerDocId || booking.providerId.toString() !== providerDocId.toString()) {
      throw ApiException.forbidden('You can only manage bookings for your own services');
    }
    if (booking.rescheduleRequest?.status !== RescheduleStatus.REQUESTED) {
      throw ApiException.badRequest('There is no pending reschedule request for this booking');
    }

    const approve = data.decision === 'approve';
    const req = booking.rescheduleRequest;
    const originalDate = booking.confirmedDate ?? booking.requestedDate;
    const originalTime = formatBookingTimeRange(booking.timeSlotFrom, booking.timeSlotTo);
    const requestedDate = req.requestedDate ? new Date(req.requestedDate) : null;
    const requestedTime = formatBookingTimeRange(req.timeSlotFrom, req.timeSlotTo);
    const respondedAt = new Date();

    if (approve) {
      const newDate = new Date(req.requestedDate);
      const newEndDate = req.requestedEndDate ? new Date(req.requestedEndDate) : null;
      const service = booking.serviceId
        ? await this.serviceModel.findById(booking.serviceId).lean()
        : null;
      const oldSlotKey = slotKeyOf(booking);
      const candidateSlotKey =
        service && req.timeSlotFrom && req.timeSlotTo
          ? {
              serviceId: booking.serviceId as mongoose.Types.ObjectId,
              requestedDate: toDayStart(newDate),
              timeSlotFrom: req.timeSlotFrom,
              timeSlotTo: req.timeSlotTo,
            }
          : null;
      const slotChanged = !slotKeysEqual(oldSlotKey, candidateSlotKey);
      let claimedNewSlot = false;
      let bookingSaved = false;
      let claimedUsage: SlotPaidUsage | null = null;

      if (service) {
        await this.assertSlotBookable(
          service,
          newDate,
          req.timeSlotFrom ?? null,
          req.timeSlotTo ?? null,
          booking.numberOfPax,
          booking._id as mongoose.Types.ObjectId,
        );
      }

      if (service && candidateSlotKey && slotChanged) {
        const claimed = await this.claimSlotSeat(service, candidateSlotKey, booking.numberOfPax);
        if (!claimed) {
          throw ApiException.conflict('This time slot is already fully booked');
        }
        claimedNewSlot = true;
        claimedUsage = { count: claimed.paidCount, pax: claimed.paidPax };
      }

      // Move the confirmed dates; the existing payment is preserved.
      try {
        await this.removeAutoBlockedDates(booking._id as mongoose.Types.ObjectId);
        booking.set({
          confirmedDate: newDate,
          confirmedEndDate: newEndDate,
          requestedDate: newDate,
          requestedEndDate: newEndDate,
          ...(req.timeSlotFrom ? { timeSlotFrom: req.timeSlotFrom } : {}),
          ...(req.timeSlotTo ? { timeSlotTo: req.timeSlotTo } : {}),
          'rescheduleRequest.status': RescheduleStatus.APPROVED,
          'rescheduleRequest.respondedAt': respondedAt,
          'rescheduleRequest.providerResponseNote': data.note ?? null,
        });
        await booking.save();
        bookingSaved = true;
        if (oldSlotKey && slotChanged) {
          await this.releaseSlotSeat(oldSlotKey, booking.numberOfPax);
        }
        await this.autoBlockDates(
          booking.providerId.toString(),
          booking._id as mongoose.Types.ObjectId,
          newDate,
          newEndDate,
        );
        if (service && claimedUsage) {
          await this.cascadeDeclineUnpaidRivals(booking, service, claimedUsage);
        }
      } catch (err) {
        if (claimedNewSlot && candidateSlotKey && !bookingSaved) {
          await this.releaseSlotSeat(candidateSlotKey, booking.numberOfPax);
        }
        throw err;
      }
    } else {
      booking.set({
        'rescheduleRequest.status': RescheduleStatus.REJECTED,
        'rescheduleRequest.respondedAt': respondedAt,
        'rescheduleRequest.providerResponseNote': data.note ?? null,
      });
      await booking.save();
    }

    this.logger.log(
      { bookingRef: booking.bookingRef, providerUserId, approve },
      'Reschedule request resolved',
    );

    // NOTE: price-difference settlement (top-up when the new date costs more, refund/credit when
    // it costs less) is surfaced via `priceDeltaLkr` and handled by support/admin — there is no
    // wallet or partial top-up checkout in the current gateway. See plan "Out of scope".
    const user = await this.userProfileModel
      .findOne({ userId: booking.userId })
      .select('firstName lastName email')
      .lean();
    const recipientName = user ? `${user.firstName} ${user.lastName}` : 'there';
    const bookingUrl = `${this.clientUrl}/user/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`;
    const approvedNewDate = approve ? booking.confirmedDate : requestedDate;
    const approvedNewTime = approve
      ? formatBookingTimeRange(booking.timeSlotFrom, booking.timeSlotTo)
      : requestedTime;

    this.publisher.publishNotification({
      type: approve
        ? NotificationEvent.RESCHEDULE_APPROVED
        : NotificationEvent.RESCHEDULE_REJECTED,
      recipientId: booking.userId,
      recipient: user
        ? { email: user.email, name: `${user.firstName} ${user.lastName}` }
        : undefined,
      data: {
        bookingRef: booking.bookingRef,
        bookingId: String(booking._id),
        serviceName: booking.serviceType,
        recipientName,
        customerName: recipientName,
        originalDate,
        originalDateLabel: formatEmailLongDate(originalDate),
        originalTime,
        newDate: approvedNewDate,
        newDateLabel: formatEmailLongDate(approvedNewDate),
        newDateShortLabel: formatEmailShortDate(approvedNewDate),
        newTime: approvedNewTime,
        approvedAt: respondedAt,
        approvedAtLabel: formatEmailDateTime(respondedAt),
        bookingUrl,
        priceDeltaLkr: req.priceDeltaLkr ?? null,
        note: data.note ?? null,
      },
      priority: 'high',
      groupKey: `booking:${booking.bookingRef}`,
      idempotencyKey: `reschedule-${approve ? 'approved' : 'rejected'}:${booking._id}:${req.requestedAt?.getTime()}`,
    });

    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Auto-progress: cron entry point (called from booking-progress.worker) ──
  async autoProgressBookings(): Promise<{
    autoDelivered: number;
    autoCompleted: number;
    autoExpired: number;
    remindersSent: number;
  }> {
    const now = new Date();
    const STUCK_CONFIRMED_THRESHOLD_HOURS = 24;
    const DELIVERED_AUTO_COMPLETE_DAYS = 7;

    // ── Auto-release: accepted bookings past their 3-day payment window ──
    const expiredRequests = await this.bookingModel.find({
      status: BookingStatus.ACCEPTED,
      paymentStatus: PaymentStatus.UNPAID,
      paymentDueAt: { $ne: null, $lt: now },
    });

    let autoExpired = 0;
    for (const booking of expiredRequests) {
      booking.set({
        status: BookingStatus.REJECTED,
        declineReason: BookingDeclineReason.PAYMENT_EXPIRED,
        rejectionReason:
          'Your booking is released as you have not made payment within 3 days upon the acceptance of booking.',
      });
      await booking.save();
      await this.paymentSeam.cancelPendingPaymentsForBooking(
        booking._id as mongoose.Types.ObjectId,
      );
      autoExpired++;

      const alternatives = await this.findAlternativeSlots(booking);
      const expiredUser = await this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email')
        .lean();
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_PAYMENT_EXPIRED,
        recipientId: booking.userId,
        recipient: expiredUser
          ? { email: expiredUser.email, name: `${expiredUser.firstName} ${expiredUser.lastName}` }
          : undefined,
        data: {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          serviceName: booking.serviceType,
          recipientName: expiredUser ? `${expiredUser.firstName} ${expiredUser.lastName}` : 'there',
          alternatives,
          browseUrl: `${this.clientUrl}/user/dashboard/services`,
        },
        priority: 'high',
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-payment-expired:${booking._id}`,
      });
    }

    // ── Payment reminders: accepted-but-unpaid bookings at 24h / 48h / 60h since acceptance ──
    const pendingPayment = await this.bookingModel.find({
      status: BookingStatus.ACCEPTED,
      paymentStatus: PaymentStatus.UNPAID,
      acceptedAt: { $ne: null },
    });

    let remindersSent = 0;
    for (const booking of pendingPayment) {
      if (!booking.acceptedAt) continue;
      const elapsedHours = (now.getTime() - booking.acceptedAt.getTime()) / (60 * 60 * 1000);
      const milestone = PAYMENT_REMINDER_MILESTONES.find(
        (m) => elapsedHours >= m.hours && elapsedHours < m.hours + 1.5,
      );
      if (!milestone) continue;

      const reminderUser = await this.userProfileModel
        .findOne({ userId: booking.userId })
        .select('firstName lastName email')
        .lean();
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_PAYMENT_REMINDER,
        recipientId: booking.userId,
        recipient: reminderUser
          ? {
              email: reminderUser.email,
              name: `${reminderUser.firstName} ${reminderUser.lastName}`,
            }
          : undefined,
        data: {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          serviceName: booking.serviceType,
          recipientName: reminderUser
            ? `${reminderUser.firstName} ${reminderUser.lastName}`
            : 'there',
          amount: booking.totalPrice,
          currency: booking.currency,
          paymentDueAt: booking.paymentDueAt,
          paymentUrl: `${this.clientUrl}/user/dashboard/bookings?booking=${encodeURIComponent(String(booking._id))}`,
          timeRemainingLabel: formatTimeRemaining(booking.paymentDueAt, now),
          milestone: milestone.key,
        },
        priority: 'high',
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-reminder:${booking._id}:${milestone.key}`,
      });
      remindersSent++;
    }

    // ── Auto-deliver: confirmed bookings whose end time was >24h ago ──
    const stuckCutoff = new Date(now.getTime() - STUCK_CONFIRMED_THRESHOLD_HOURS * 60 * 60 * 1000);
    const stuckConfirmed = await this.bookingModel.find({
      status: BookingStatus.CONFIRMED,
      $or: [
        { confirmedEndDate: { $lt: stuckCutoff } },
        { confirmedEndDate: null, requestedEndDate: { $lt: stuckCutoff } },
        { confirmedEndDate: null, requestedEndDate: null, requestedDate: { $lt: stuckCutoff } },
      ],
    });

    let autoDelivered = 0;
    for (const booking of stuckConfirmed) {
      await this.transitionToDelivered(booking, '[auto-delivered by system after end time + 24h]');
      autoDelivered++;

      // Notify both parties so the user can confirm/dispute and the provider knows
      const parties = await this.lookupBookingParticipants(booking);
      this.publisher.publishNotification({
        type: NotificationEvent.BOOKING_DELIVERED,
        recipientId: booking.userId,
        recipient: { email: parties.userEmail, name: parties.userName },
        data: {
          bookingRef: booking.bookingRef,
          bookingId: String(booking._id),
          serviceName: booking.serviceType,
          recipientName: parties.userName,
          autoDelivered: true,
        },
        groupKey: `booking:${booking.bookingRef}`,
        idempotencyKey: `booking-auto-delivered:${booking._id}`,
      });
    }

    // ── Auto-complete: delivered bookings older than 7 days ──
    const completeCutoff = new Date(
      now.getTime() - DELIVERED_AUTO_COMPLETE_DAYS * 24 * 60 * 60 * 1000,
    );
    const stuckDelivered = await this.bookingModel.find({
      status: BookingStatus.DELIVERED,
      deliveredAt: { $lt: completeCutoff },
    });

    let autoCompleted = 0;
    for (const booking of stuckDelivered) {
      try {
        await this.transitionToCompleted(booking, 'system');
        autoCompleted++;
      } catch (err) {
        this.logger.warn({ err, bookingId: booking._id }, 'Failed to auto-complete booking');
      }
    }

    this.logger.log(
      { autoDelivered, autoCompleted, autoExpired, remindersSent },
      'Booking auto-progress cron complete',
    );
    return { autoDelivered, autoCompleted, autoExpired, remindersSent };
  }

  // ── Admin: List all bookings ──────────────────────────────
  async adminListBookings(filters: any) {
    const { status, paymentStatus, serviceType, fromDate, toDate, page, limit } =
      normalizeListWindow(filters);

    const query: Record<string, unknown> = {};
    if (status) query.status = status;
    if (paymentStatus) query.paymentStatus = paymentStatus;
    if (serviceType) query.serviceType = serviceType;
    if (fromDate || toDate) {
      query.requestedDate = {};
      if (fromDate) (query.requestedDate as any).$gte = new Date(fromDate);
      if (toDate) (query.requestedDate as any).$lte = new Date(toDate);
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      this.bookingModel
        .find(query)
        .populate(SERVICE_POPULATE_LIST)
        .populate('providerId', 'firstName lastName membershipNo')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.bookingModel.countDocuments(query),
    ]);

    return { docs: await this.enrichBookingDocs(docs), total, page, limit };
  }

  // ── Admin: Force status change ────────────────────────────
  async adminUpdateStatus(id: string, status: string) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');

    if (status === BookingStatus.COMPLETED) {
      const completed = await this.transitionToCompleted(booking, 'admin', true);
      return this.enrichBookingDoc(completed.toObject());
    }

    booking.set({ status });
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, newStatus: status },
      'Admin updated booking status',
    );
    return this.enrichBookingDoc(booking.toObject());
  }

  // ── Admin: Edit booking details ──────────────────────────────
  async adminEditBooking(id: string, data: Record<string, unknown>) {
    const booking = await this.bookingModel.findById(id);
    if (!booking) throw ApiException.notFound('Booking not found');

    // Allow editing specific fields only
    const allowed = [
      'requestedDate',
      'requestedTime',
      'numberOfPax',
      'totalPrice',
      'notes',
      'adminNotes',
    ];
    const update: Record<string, unknown> = {};
    for (const key of allowed) {
      if (data[key] !== undefined) update[key] = data[key];
    }

    booking.set(update);
    await booking.save();

    this.logger.log(
      { bookingRef: booking.bookingRef, fields: Object.keys(update) },
      'Admin edited booking',
    );
    return this.enrichBookingDoc(booking.toObject());
  }

  // ── User: My calendar (booked slots) ─────────────────────
  async getUserCalendar(userId: string, fromDate?: string, toDate?: string) {
    const from = fromDate ? new Date(fromDate) : new Date();
    const to = toDate ? new Date(toDate) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const bookings = await this.bookingModel
      .find({
        userId,
        // Confirmed = slot secured (blocked); pending/accepted = in-flight commitments shown for visibility.
        status: { $in: [BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.CONFIRMED] },
        requestedDate: { $gte: from, $lte: to },
      })
      .select(
        'requestedDate requestedEndDate timeSlotFrom timeSlotTo serviceId status bookingRef numberOfPax',
      )
      .populate('serviceId', 'subject coverImage brochure updatedAt')
      .sort({ requestedDate: 1 })
      .lean();

    return { userId, fromDate: from, toDate: to, bookings };
  }

  // ── Admin: booking stats ─────────────────────────────────────
  async getAdminStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const [byStatus, total, thisMonth] = await Promise.all([
      this.bookingModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      this.bookingModel.countDocuments(),
      this.bookingModel.countDocuments({ createdAt: { $gte: startOfMonth } }),
    ]);
    return { total, thisMonth, byStatus };
  }
}

export { computeRefundTier } from './refund-policy';
