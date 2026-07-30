/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/marketing/marketing-contact.model.ts`.
 * Kept as a RAW mongoose Schema so every index, enum, default and validator
 * survives byte-for-byte. Model name `MarketingContact` → collection
 * `marketing_contacts` (frozen). Registered via MongooseModule.forFeature.
 */
import mongoose, { Document, Schema } from 'mongoose';
import { Region } from './region';

/**
 * A CRM contact — a company/person the marketing team actively manages
 * (spec §6.4). Unlike a MarketingSubscriber (who opted in themselves on the
 * website), a contact is usually added by staff or imported from a list.
 *
 * Both are mailable audiences: a campaign can target subscribers, contacts, or
 * both. Suppression is checked across both by email address.
 *
 * SINCE THE REDESIGN this is also the projection of platform accounts. The CRM
 * had no link to UserProfile or Provider at all, so the Mailer spec's "User" and
 * "Service Provider" tabs had no data behind them. A sync now writes those
 * accounts here with `origin` + `userId`/`providerId`, which gives one table that
 * filters, sorts, segments and exports uniformly — see marketing-sync.service.
 */

export enum ContactStatus {
  PROSPECTIVE = 'prospective',
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  CONVERTED = 'converted',
  UNSUBSCRIBED = 'unsubscribed',
  BLACKLISTED = 'blacklisted',
}

/** Statuses a campaign may mail. Unsubscribed/blacklisted are never mailable. */
export const MAILABLE_CONTACT_STATUSES: ContactStatus[] = [
  ContactStatus.PROSPECTIVE,
  ContactStatus.ACTIVE,
  ContactStatus.INACTIVE,
  ContactStatus.CONVERTED,
];

/**
 * Where a contact came from (SAGO Mailer spec §3.1 quick filters; plan §5.1).
 *
 * The CRM had NO link to platform accounts — no userId, no providerId, no sync.
 * The spec's "User" and "Service Provider" tabs had no data source at all. This
 * is the discriminator those tabs filter on.
 */
export enum ContactOrigin {
  /** Projected from a UserProfile by the sync. */
  PLATFORM_USER = 'platform_user',
  /** Projected from a Provider by the sync. */
  PLATFORM_PROVIDER = 'platform_provider',
  /** Came in through the public newsletter subscribe. */
  SUBSCRIBER = 'subscriber',
  /** CSV/XLSX import. */
  IMPORTED = 'imported',
  /** Typed in by staff. */
  MANUAL = 'manual',
  /** Internal SAGO staff (Ms. Molly, Ms. Ling…). The dry-run audience. */
  INTERNAL = 'internal',
}

export interface IMarketingContact extends Document {
  /** Lowercased — the duplicate key for imports and suppression joins. */
  email: string;

  /**
   * Link to the platform account this was projected from, when there is one.
   *
   * Nullable because most contacts have no account: an imported lead or a
   * newsletter subscriber is a real contact who has never registered.
   */
  userId: string | null;
  providerId: string | null;
  origin: ContactOrigin;
  /** Links the CRM row to the newsletter identity without duplicating the email. */
  subscriberId: mongoose.Types.ObjectId | null;

  companyName: string | null;
  /** Legacy free-text contact name. `picName` is the spec's field; kept in step. */
  contactPerson: string | null;
  /** Spec §3.1: "PIC Name" — the person in charge at the company. */
  picName: string | null;
  designation: string | null;
  /**
   * Legacy single phone. The spec needs TWO numbers and the platform already has
   * both — `organisation.contactNumber` (the company line) and `contact.number`
   * (the person's). One field cannot hold them, so this is retained for existing
   * rows and imports while the two below are authoritative.
   */
  phone: string | null;
  /** Spec §3.1: "Company Contact Number / General Number". */
  companyContactNumber: string | null;
  /** Spec §3.1: "PIC Contact Number". */
  picContactNumber: string | null;

  /** Industry sector, free text (imports bring arbitrary values). */
  sector: string | null;
  /** Ref to the 19 seeded Industries. A String holding an ObjectId, matching how
   *  Provider.industry and UserProfile.industry already store it — NOT a real
   *  ref, so .populate() will not work here either. */
  industryId: string | null;
  location: string | null;
  /** Spec §3.1 "Region" filter. See region.ts — provinces, not districts. */
  region: Region;
  /** Finer-grained than region, free text. Not what Region filters on. */
  district: string | null;
  status: ContactStatus;
  source: string | null;
  interests: string[];
  /** Admin/marketing user id who owns the relationship. */
  ownerId: string | null;
  notes: string | null;
  eventParticipation: string[];
  lastContactedAt: Date | null;
  /**
   * A test fixture, not a real person. EXCLUDED from every audience.
   *
   * The platform's `isTestUser` / `isTestProvider` flags are currently honoured
   * only by service browse and booking — nothing filters them out of marketing.
   * Once platform accounts sync into the CRM, a launch blast would otherwise mail
   * our own test fixtures. Set by the sync from those flags, and settable by hand
   * for a manually-added test contact.
   */
  isTest: boolean;
  /** ImportBatch that created this row, if any — lets you undo/trace a bad import. */
  importBatchId: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const marketingContactSchema = new Schema<IMarketingContact>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    companyName: { type: String, default: null, trim: true },
    contactPerson: { type: String, default: null, trim: true },
    designation: { type: String, default: null, trim: true },
    phone: { type: String, default: null, trim: true },
    sector: { type: String, default: null, trim: true, index: true },
    userId: { type: String, default: null, index: true, sparse: true },
    providerId: { type: String, default: null, index: true, sparse: true },
    origin: {
      type: String,
      enum: Object.values(ContactOrigin),
      default: ContactOrigin.MANUAL,
      index: true,
    },
    subscriberId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingSubscriber',
      default: null,
    },
    picName: { type: String, default: null, trim: true },
    companyContactNumber: { type: String, default: null, trim: true },
    picContactNumber: { type: String, default: null, trim: true },
    industryId: { type: String, default: null, index: true },
    location: { type: String, default: null, trim: true },
    region: {
      type: String,
      enum: Object.values(Region),
      default: Region.UNKNOWN,
      index: true,
    },
    district: { type: String, default: null, trim: true },
    status: {
      type: String,
      enum: Object.values(ContactStatus),
      default: ContactStatus.PROSPECTIVE,
      index: true,
    },
    source: { type: String, default: null },
    interests: { type: [String], default: [] },
    ownerId: { type: String, default: null },
    notes: { type: String, default: null },
    eventParticipation: { type: [String], default: [] },
    lastContactedAt: { type: Date, default: null },
    isTest: { type: Boolean, default: false, index: true },
    importBatchId: { type: Schema.Types.ObjectId, ref: 'ImportBatch', default: null },
  },
  { timestamps: true, collection: 'marketing_contacts' },
);

// Segment rules filter on these combinations (spec §6.6).
marketingContactSchema.index({ status: 1, sector: 1 });
marketingContactSchema.index({ status: 1, interests: 1 });
marketingContactSchema.index({ companyName: 'text', contactPerson: 'text' });

// The CRM's own tabs and filters (Mailer spec §3.1). Every list view is
// origin-scoped ("Users" / "Service Providers" tabs) and then narrowed, so
// origin leads each of these.
marketingContactSchema.index({ origin: 1, status: 1 });
marketingContactSchema.index({ origin: 1, region: 1 });
marketingContactSchema.index({ origin: 1, industryId: 1 });
// The sync's per-account upsert lookup.
marketingContactSchema.index({ origin: 1, createdAt: -1 });

export const MARKETING_CONTACT_MODEL = 'MarketingContact';
export const MarketingContactSchema = marketingContactSchema;
