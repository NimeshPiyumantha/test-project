/**
 * Ported from `sago-mente-backend/src/modules/marketing/marketing-segment.service.ts`.
 * Logic copied VERBATIM; the only seams are the function-module → @Injectable
 * class shape, the model statics → injected models (MarketingSegment /
 * MarketingSubscriber / MarketingContact), the `filterSuppressed` free function →
 * the injected SuppressionService, and `ApiError` → `ApiException`.
 *
 * `resolveAudience` / `resolveSegment` are the audience engine the campaign and
 * MailCraft services (later passes) will inject — exported as public methods so
 * they can reuse the exact exclusion order rather than re-implement it.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  MARKETING_SEGMENT_MODEL,
  AudienceSource,
  SegmentType,
  type ISegmentRules,
  type IMarketingSegment,
} from '../domain/marketing-segment.schema';
import {
  MARKETING_SUBSCRIBER_MODEL,
  MAILABLE_SUBSCRIBER_STATUSES,
  type IMarketingSubscriber,
} from '../domain/marketing-subscriber.schema';
import {
  MARKETING_CONTACT_MODEL,
  MAILABLE_CONTACT_STATUSES,
  type IMarketingContact,
} from '../domain/marketing-contact.schema';
import { SuppressionService } from './suppression.service';

/**
 * Audience resolution — turns segment rules into an actual recipient list.
 *
 * This is the single most safety-critical function in the module: it is what
 * stands between "send campaign" and mailing someone who opted out. The
 * exclusion order is deliberate and must not be reordered:
 *
 *   1. status filter   — only mailable statuses are queried at all
 *   2. rule filters    — the marketer's targeting
 *   3. de-duplication  — one person may be BOTH a subscriber and a contact
 *   4. suppression     — the do-not-email list, checked LAST so nothing can
 *                        re-add an address after it has been removed
 */

export interface AudienceMember {
  email: string;
  name: string | null;
  subscriberId: string | null;
  contactId: string | null;
  /** Personalization tokens for this recipient. */
  tokens: Record<string, unknown>;
}

export interface ResolvedAudience {
  members: AudienceMember[];
  /** How many candidates were dropped, and why — powers the pre-send summary. */
  excluded: {
    suppressed: number;
    duplicates: number;
  };
  /** Candidates before any exclusions. */
  totalCandidates: number;
}

/**
 * Test fixtures are excluded from EVERY audience, unconditionally.
 *
 * Not a rule option — there is no legitimate campaign whose audience is "our own
 * test accounts", and making it optional means someone eventually forgets. The
 * platform's isTestUser/isTestProvider flags are honoured only by service browse
 * and booking today, so without this a launch blast mails our own fixtures.
 *
 * `$ne: true` rather than `false`: rows written before this field existed have no
 * `isTest` at all, and `isTest: false` would silently exclude every one of them.
 */
const NOT_TEST = { isTest: { $ne: true } };

function buildSubscriberQuery(rules: ISegmentRules): Record<string, unknown> {
  const query: Record<string, unknown> = {
    status: { $in: MAILABLE_SUBSCRIBER_STATUSES },
    ...NOT_TEST,
  };
  if (rules.sources?.length) query.source = { $in: rules.sources };
  if (rules.interests?.length) query.interests = { $in: rules.interests };
  if (rules.createdAfter) query.createdAt = { $gte: rules.createdAfter };
  return query;
}

function buildContactQuery(rules: ISegmentRules): Record<string, unknown> {
  const query: Record<string, unknown> = {
    status: {
      $in: rules.contactStatuses?.length
        ? rules.contactStatuses.filter((s) =>
            (MAILABLE_CONTACT_STATUSES as string[]).includes(s),
          )
        : MAILABLE_CONTACT_STATUSES,
    },
    ...NOT_TEST,
  };
  if (rules.sectors?.length) query.sector = { $in: rules.sectors };
  if (rules.locations?.length) query.location = { $in: rules.locations };
  if (rules.designations?.length) query.designation = { $in: rules.designations };
  if (rules.interests?.length) query.interests = { $in: rules.interests };
  if (rules.eventParticipation?.length) {
    query.eventParticipation = { $in: rules.eventParticipation };
  }
  if (rules.createdAfter) query.createdAt = { $gte: rules.createdAfter };
  if (rules.notContactedSince) {
    // "Not contacted since X" must include people never contacted at all.
    query.$or = [
      { lastContactedAt: null },
      { lastContactedAt: { $lt: rules.notContactedSince } },
    ];
  }
  return query;
}

@Injectable()
export class MarketingSegmentService {
  constructor(
    @InjectModel(MARKETING_SEGMENT_MODEL)
    private readonly segmentModel: Model<IMarketingSegment>,
    @InjectModel(MARKETING_SUBSCRIBER_MODEL)
    private readonly subscriberModel: Model<IMarketingSubscriber>,
    @InjectModel(MARKETING_CONTACT_MODEL)
    private readonly contactModel: Model<IMarketingContact>,
    private readonly suppression: SuppressionService,
  ) {}

  /**
   * Resolves rules to a concrete, de-duplicated, suppression-filtered list.
   *
   * Note the `.lean()` reads: a 50k-recipient campaign would otherwise hydrate 50k
   * Mongoose documents just to read two fields off each.
   */
  async resolveAudience(rules: ISegmentRules): Promise<ResolvedAudience> {
    const source = rules.audienceSource ?? AudienceSource.SUBSCRIBERS;
    const wantSubscribers =
      source === AudienceSource.SUBSCRIBERS || source === AudienceSource.BOTH;
    const wantContacts = source === AudienceSource.CONTACTS || source === AudienceSource.BOTH;

    const [subscribers, contacts] = await Promise.all([
      wantSubscribers
        ? this.subscriberModel.find(buildSubscriberQuery(rules)).select('email name').lean()
        : Promise.resolve([]),
      wantContacts
        ? this.contactModel
            .find(buildContactQuery(rules))
            .select('email contactPerson companyName')
            .lean()
        : Promise.resolve([]),
    ]);

    const totalCandidates = subscribers.length + contacts.length;

    // Step 3 — de-dupe. Subscribers win over contacts on collision: a verified
    // double opt-in is stronger consent than an imported CRM row.
    const byEmail = new Map<string, AudienceMember>();

    for (const s of subscribers) {
      byEmail.set(s.email, {
        email: s.email,
        name: s.name ?? null,
        subscriberId: String(s._id),
        contactId: null,
        tokens: {
          email: s.email,
          name: s.name ?? '',
          firstName: (s.name ?? '').split(' ')[0] ?? '',
        },
      });
    }

    for (const c of contacts) {
      if (byEmail.has(c.email)) continue;
      byEmail.set(c.email, {
        email: c.email,
        name: c.contactPerson ?? null,
        subscriberId: null,
        contactId: String(c._id),
        tokens: {
          email: c.email,
          name: c.contactPerson ?? '',
          firstName: (c.contactPerson ?? '').split(' ')[0] ?? '',
          contactPerson: c.contactPerson ?? '',
          companyName: c.companyName ?? '',
        },
      });
    }

    const duplicates = totalCandidates - byEmail.size;

    // Step 4 — suppression, last.
    const { allowed, suppressed } = await this.suppression.filterSuppressed([
      ...byEmail.keys(),
    ]);
    const allowedSet = new Set(allowed);

    const members = [...byEmail.values()].filter((m) => allowedSet.has(m.email));

    return {
      members,
      excluded: { suppressed: suppressed.length, duplicates },
      totalCandidates,
    };
  }

  /** Resolves a saved segment (static list or dynamic rules) to an audience. */
  async resolveSegment(segmentId: string): Promise<ResolvedAudience> {
    const segment = await this.segmentModel.findById(segmentId);
    if (!segment) throw ApiException.notFound('Segment not found');

    if (segment.type === SegmentType.STATIC) {
      const emails = segment.staticEmails.map((e) => e.toLowerCase());
      const { allowed, suppressed } = await this.suppression.filterSuppressed(emails);
      const unique = new Set(allowed);
      return {
        members: [...unique].map((email) => ({
          email,
          name: null,
          subscriberId: null,
          contactId: null,
          tokens: { email, name: '', firstName: '' },
        })),
        excluded: {
          suppressed: suppressed.length,
          duplicates: emails.length - new Set(emails).size,
        },
        totalCandidates: emails.length,
      };
    }

    return this.resolveAudience(segment.rules);
  }

  /* ── CRUD ────────────────────────────────────────────────────────────────── */

  async listSegments(filters: { page?: number; limit?: number }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const [docs, total] = await Promise.all([
      this.segmentModel
        .find()
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.segmentModel.countDocuments(),
    ]);

    return { docs, total, page, limit };
  }

  async createSegment(input: {
    name: string;
    description?: string | null;
    type?: SegmentType;
    rules?: ISegmentRules;
    staticEmails?: string[];
    createdBy: string;
  }) {
    if (!input.name?.trim()) throw ApiException.badRequest('Segment name is required');

    const segment = await this.segmentModel.create({
      name: input.name.trim(),
      description: input.description ?? null,
      type: input.type ?? SegmentType.DYNAMIC,
      rules: input.rules ?? { audienceSource: AudienceSource.SUBSCRIBERS },
      staticEmails: (input.staticEmails ?? []).map((e) => e.trim().toLowerCase()),
      createdBy: input.createdBy,
    });

    // Cache a count so the list page has something to show without re-resolving.
    const audience = await this.resolveSegment(String(segment._id));
    segment.lastCount = audience.members.length;
    segment.lastCountAt = new Date();
    await segment.save();

    return segment;
  }

  async updateSegment(id: string, updates: Record<string, unknown>) {
    const segment = await this.segmentModel.findByIdAndUpdate(id, updates, { new: true });
    if (!segment) throw ApiException.notFound('Segment not found');
    return segment;
  }

  async deleteSegment(id: string) {
    const res = await this.segmentModel.findByIdAndDelete(id);
    if (!res) throw ApiException.notFound('Segment not found');
  }

  /**
   * Pre-send audience summary (spec §6.8): total selected, what was excluded, and
   * the final count that will actually be mailed.
   */
  async previewAudience(input: { segmentId?: string; rules?: ISegmentRules }) {
    const audience = input.segmentId
      ? await this.resolveSegment(input.segmentId)
      : await this.resolveAudience(
          input.rules ?? { audienceSource: AudienceSource.SUBSCRIBERS },
        );

    return {
      totalCandidates: audience.totalCandidates,
      excludedSuppressed: audience.excluded.suppressed,
      excludedDuplicates: audience.excluded.duplicates,
      finalCount: audience.members.length,
      sample: audience.members.slice(0, 10).map((m) => ({ email: m.email, name: m.name })),
    };
  }
}
