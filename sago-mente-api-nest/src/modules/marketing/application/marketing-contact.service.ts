/**
 * Ported from `sago-mente-backend/src/modules/marketing/marketing-contact.service.ts`.
 * Logic copied VERBATIM; seams are the function-module → @Injectable class shape,
 * the model statics → injected models (MarketingContact / ContactNote /
 * CampaignRecipient), the suppression free functions → the injected
 * SuppressionService, and `ApiError` → `ApiException`.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  MARKETING_CONTACT_MODEL,
  ContactStatus,
  ContactOrigin,
  type IMarketingContact,
} from '../domain/marketing-contact.schema';
import { CONTACT_NOTE_MODEL, type IContactNote } from '../domain/contact-note.schema';
import {
  CAMPAIGN_RECIPIENT_MODEL,
  type ICampaignRecipient,
} from '../domain/campaign-recipient.schema';
import { SuppressionReason } from '../domain/suppression-entry.schema';
import { SuppressionService } from './suppression.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ── Segments — the CRM's left sidebar and summary cards ─────────────────── */

/**
 * The CRM's navigation vocabulary (docx §3.1), which is NOT the stored enum.
 *
 * The sidebar and cards slice by WHERE A CONTACT CAME FROM (origin), while the
 * stored `status` tracks lifecycle. Conflating them was the trap: "Users" is not
 * a status, and "Do Not Contact" is not an origin.
 */
export type ContactSegment =
  | 'all'
  | 'users'
  | 'providers'
  | 'subscribers'
  | 'imported'
  | 'do-not-contact';

/**
 * `do-not-contact` wins over origin: someone who opted out is unmailable
 * whatever they are, so they must not also appear under Users. Every other
 * segment therefore EXCLUDES the opted-out, or the counts would double-count and
 * the tabs would offer a staff member an address the send path then refuses.
 */
const UNMAILABLE: ContactStatus[] = [ContactStatus.UNSUBSCRIBED, ContactStatus.BLACKLISTED];

/**
 * The four statuses the CRM SHOWS (docx §3.1), derived from what is stored.
 */
export type DisplayStatus = 'active' | 'email-sent' | 'inactive' | 'do-not-contact';

@Injectable()
export class MarketingContactService {
  constructor(
    @InjectModel(MARKETING_CONTACT_MODEL)
    private readonly contactModel: Model<IMarketingContact>,
    @InjectModel(CONTACT_NOTE_MODEL)
    private readonly noteModel: Model<IContactNote>,
    @InjectModel(CAMPAIGN_RECIPIENT_MODEL)
    private readonly recipientModel: Model<ICampaignRecipient>,
    private readonly suppression: SuppressionService,
  ) {}

  /**
   * Segment → Mongo query.
   */
  segmentQuery(segment: ContactSegment): Record<string, unknown> {
    if (segment === 'do-not-contact') return { status: { $in: UNMAILABLE } };

    const mailable = { status: { $nin: UNMAILABLE } };
    switch (segment) {
      case 'users':
        return { ...mailable, origin: ContactOrigin.PLATFORM_USER };
      case 'providers':
        return { ...mailable, origin: ContactOrigin.PLATFORM_PROVIDER };
      case 'subscribers':
        return { ...mailable, origin: ContactOrigin.SUBSCRIBER };
      case 'imported':
        return { ...mailable, origin: ContactOrigin.IMPORTED };
      default:
        return mailable;
    }
  }

  /**
   * Counts for the CRM summary cards.
   *
   * One aggregation, not six countDocuments: the card row is the first thing the
   * page renders, and six round trips to Atlas is the difference between the CRM
   * feeling instant and feeling broken.
   */
  async getSegmentCounts(): Promise<Record<ContactSegment, number>> {
    const rows = await this.contactModel.aggregate<{
      _id: { origin: string; unmailable: boolean };
      count: number;
    }>([
      {
        $group: {
          _id: {
            origin: '$origin',
            unmailable: { $in: ['$status', UNMAILABLE] },
          },
          count: { $sum: 1 },
        },
      },
    ]);

    const counts: Record<ContactSegment, number> = {
      all: 0,
      users: 0,
      providers: 0,
      subscribers: 0,
      imported: 0,
      'do-not-contact': 0,
    };

    for (const row of rows) {
      if (row._id.unmailable) {
        counts['do-not-contact'] += row.count;
        continue; // Deliberately not counted anywhere else — see segmentQuery.
      }
      counts.all += row.count;
      switch (row._id.origin) {
        case ContactOrigin.PLATFORM_USER:
          counts.users += row.count;
          break;
        case ContactOrigin.PLATFORM_PROVIDER:
          counts.providers += row.count;
          break;
        case ContactOrigin.SUBSCRIBER:
          counts.subscribers += row.count;
          break;
        case ContactOrigin.IMPORTED:
          counts.imported += row.count;
          break;
      }
    }

    return counts;
  }

  displayStatus(contact: {
    status: ContactStatus;
    lastContactedAt?: Date | null;
  }): DisplayStatus {
    if (UNMAILABLE.includes(contact.status)) return 'do-not-contact';
    if (contact.status === ContactStatus.INACTIVE) return 'inactive';
    if (contact.lastContactedAt) return 'email-sent';
    return 'active';
  }

  /* ── CRUD ────────────────────────────────────────────────────────────────── */

  async listContacts(filters: {
    /** Sidebar segment — origin-based, and the reason the tabs can filter at all. */
    segment?: ContactSegment;
    status?: string;
    sector?: string;
    industryId?: string;
    region?: string;
    /** Assigned PIC. Stored as `ownerId`; the UI calls it Assigned PIC. */
    ownerId?: string;
    location?: string;
    designation?: string;
    source?: string;
    interest?: string;
    /** Date added, inclusive. ISO dates. */
    addedFrom?: string;
    addedTo?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const query: Record<string, unknown> = {
      ...this.segmentQuery(filters.segment ?? 'all'),
    };

    // An explicit status filter refines the segment; it must not resurrect the
    // opted-out that segmentQuery excluded, so only narrow within `all`.
    if (filters.status && filters.segment !== 'do-not-contact') {
      query.status = filters.status;
    }
    if (filters.sector) query.sector = filters.sector;
    if (filters.industryId) query.industryId = filters.industryId;
    if (filters.region) query.region = filters.region;
    if (filters.ownerId) query.ownerId = filters.ownerId;
    if (filters.location) query.location = filters.location;
    if (filters.designation) query.designation = filters.designation;
    if (filters.source) query.source = filters.source;
    if (filters.interest) query.interests = filters.interest;

    if (filters.addedFrom || filters.addedTo) {
      const range: Record<string, Date> = {};
      if (filters.addedFrom) range.$gte = new Date(filters.addedFrom);
      if (filters.addedTo) {
        // Inclusive: a user picking "to 17 Jul" means the whole of the 17th, not
        // 00:00 — otherwise a day's contacts silently vanish from the results.
        const to = new Date(filters.addedTo);
        to.setHours(23, 59, 59, 999);
        range.$lte = to;
      }
      query.createdAt = range;
    }

    if (filters.search?.trim()) {
      const rx = new RegExp(escapeRegex(filters.search.trim()), 'i');
      query.$or = [
        { email: rx },
        { companyName: rx },
        { contactPerson: rx },
        { picName: rx },
        { designation: rx },
      ];
    }

    const [docs, total] = await Promise.all([
      this.contactModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.contactModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  async getContact(id: string): Promise<IMarketingContact> {
    const contact = await this.contactModel.findById(id);
    if (!contact) throw ApiException.notFound('Contact not found');
    return contact;
  }

  async createContact(input: {
    email: string;
    companyName?: string | null;
    contactPerson?: string | null;
    designation?: string | null;
    phone?: string | null;
    sector?: string | null;
    location?: string | null;
    status?: ContactStatus;
    source?: string | null;
    interests?: string[];
    ownerId?: string | null;
    notes?: string | null;
    eventParticipation?: string[];
  }): Promise<IMarketingContact> {
    const email = input.email?.trim().toLowerCase();
    if (!email || !EMAIL_RE.test(email)) {
      throw ApiException.badRequest('A valid email address is required');
    }

    const existing = await this.contactModel.findOne({ email });
    if (existing) throw ApiException.conflict('A contact with this email already exists');

    // A previously-unsubscribed address may be re-added as a CRM record (you may
    // still want to call them), but it stays on the do-not-email list and is
    // created already marked as such — never silently mailable again (spec §6.11).
    const suppressed = await this.suppression.isSuppressed(email);

    return this.contactModel.create({
      ...input,
      email,
      status: suppressed
        ? ContactStatus.UNSUBSCRIBED
        : input.status ?? ContactStatus.PROSPECTIVE,
      interests: input.interests ?? [],
      eventParticipation: input.eventParticipation ?? [],
    });
  }

  async updateContact(
    id: string,
    updates: Record<string, unknown>,
    adminId: string,
  ): Promise<IMarketingContact> {
    // Email is the dedupe/suppression key across the module — changing it would
    // orphan campaign history and suppression entries. Not editable.
    delete updates.email;

    const contact = await this.contactModel.findById(id);
    if (!contact) throw ApiException.notFound('Contact not found');

    const nextStatus = updates.status as ContactStatus | undefined;
    if (nextStatus === ContactStatus.UNSUBSCRIBED || nextStatus === ContactStatus.BLACKLISTED) {
      await this.suppression.suppressEmail(contact.email, SuppressionReason.MANUAL, {
        source: 'admin:contact',
        createdBy: adminId,
      });
    } else if (
      nextStatus &&
      (contact.status === ContactStatus.UNSUBSCRIBED ||
        contact.status === ContactStatus.BLACKLISTED)
    ) {
      // Moving OFF an opted-out status is an explicit admin override.
      await this.suppression.unsuppressEmail(contact.email);
    }

    Object.assign(contact, updates);
    await contact.save();
    return contact;
  }

  async deleteContact(id: string): Promise<void> {
    const res = await this.contactModel.findByIdAndDelete(id);
    if (!res) throw ApiException.notFound('Contact not found');
    await this.noteModel.deleteMany({ contactId: id });
  }

  /* ── Notes & history ─────────────────────────────────────────────────────── */

  async addNote(input: {
    contactId: string;
    note: string;
    createdBy: string;
    createdByName?: string | null;
  }) {
    if (!input.note?.trim()) throw ApiException.badRequest('Note text is required');
    await this.getContact(input.contactId); // 404 rather than an orphaned note

    return this.noteModel.create({
      contactId: input.contactId,
      note: input.note.trim(),
      createdBy: input.createdBy,
      createdByName: input.createdByName ?? null,
    });
  }

  async listNotes(contactId: string) {
    return this.noteModel.find({ contactId }).sort({ createdAt: -1 }).lean();
  }

  /**
   * Full contact history (spec §6.4): notes plus every campaign this address was
   * ever sent, with what they did with it.
   */
  async getContactHistory(id: string) {
    const contact = await this.getContact(id);

    const [notes, campaigns] = await Promise.all([
      this.noteModel.find({ contactId: id }).sort({ createdAt: -1 }).lean(),
      this.recipientModel
        .find({ email: contact.email })
        .populate('campaignId', 'name subject sentAt')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);

    return { contact, notes, campaigns };
  }

  /** Distinct values for the filter dropdowns — derived from the data, not hardcoded. */
  async getContactFilterOptions() {
    const [sectors, locations, designations, sources] = await Promise.all([
      this.contactModel.distinct('sector'),
      this.contactModel.distinct('location'),
      this.contactModel.distinct('designation'),
      this.contactModel.distinct('source'),
    ]);

    const clean = (values: unknown[]) =>
      values.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).sort();

    return {
      sectors: clean(sectors),
      locations: clean(locations),
      designations: clean(designations),
      sources: clean(sources),
    };
  }

  async getContactStats() {
    const byStatus = await this.contactModel.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);

    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of byStatus) {
      counts[row._id] = row.count;
      total += row.count;
    }

    return {
      total,
      prospective: counts[ContactStatus.PROSPECTIVE] ?? 0,
      active: counts[ContactStatus.ACTIVE] ?? 0,
      converted: counts[ContactStatus.CONVERTED] ?? 0,
      inactive: counts[ContactStatus.INACTIVE] ?? 0,
      unsubscribed: counts[ContactStatus.UNSUBSCRIBED] ?? 0,
    };
  }
}
