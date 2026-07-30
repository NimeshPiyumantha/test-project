/**
 * Ported VERBATIM from `marketing-segment.model.ts`. Raw mongoose Schema.
 * Model name `MarketingSegment` → collection `marketing_segments` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * A saved audience (spec §6.6). Two flavours:
 *
 *  - DYNAMIC: stores FILTER RULES. The membership is resolved fresh at send
 *    time, so a segment like "Verified Subscribers" automatically picks up
 *    people who verified after the segment was saved.
 *  - STATIC: stores an explicit email list. Membership never changes.
 *
 * Dynamic is the default because a campaign built on a stale snapshot is the
 * usual cause of "why didn't the new signups get it?".
 */

export enum SegmentType {
  DYNAMIC = 'dynamic',
  STATIC = 'static',
}

/** Which population(s) a segment draws from. */
export enum AudienceSource {
  SUBSCRIBERS = 'subscribers',
  CONTACTS = 'contacts',
  BOTH = 'both',
}

/**
 * Filter rules for a dynamic segment. Every field is optional and ANDed
 * together; empty rules mean "everyone mailable in the chosen source".
 */
export interface ISegmentRules {
  audienceSource: AudienceSource;
  /** Subscriber-only: restrict to these signup sources. */
  sources?: string[];
  interests?: string[];
  /** Contact-only filters. */
  sectors?: string[];
  locations?: string[];
  designations?: string[];
  contactStatuses?: string[];
  eventParticipation?: string[];
  /** Only include records created on/after this date. */
  createdAfter?: Date | null;
  /** Contact-only: exclude anyone contacted since this date (re-engagement). */
  notContactedSince?: Date | null;
}

export interface IMarketingSegment extends Document {
  name: string;
  description: string | null;
  type: SegmentType;
  rules: ISegmentRules;
  /** STATIC only — the frozen member list (lowercased emails). */
  staticEmails: string[];
  /** Cached count from the last preview. Display only; never used for sending. */
  lastCount: number;
  lastCountAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const segmentRulesSchema = new Schema<ISegmentRules>(
  {
    audienceSource: {
      type: String,
      enum: Object.values(AudienceSource),
      default: AudienceSource.SUBSCRIBERS,
    },
    sources: { type: [String], default: undefined },
    interests: { type: [String], default: undefined },
    sectors: { type: [String], default: undefined },
    locations: { type: [String], default: undefined },
    designations: { type: [String], default: undefined },
    contactStatuses: { type: [String], default: undefined },
    eventParticipation: { type: [String], default: undefined },
    createdAfter: { type: Date, default: null },
    notContactedSince: { type: Date, default: null },
  },
  { _id: false },
);

const marketingSegmentSchema = new Schema<IMarketingSegment>(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: null, trim: true },
    type: {
      type: String,
      enum: Object.values(SegmentType),
      default: SegmentType.DYNAMIC,
    },
    rules: { type: segmentRulesSchema, default: () => ({}) },
    staticEmails: { type: [String], default: [] },
    lastCount: { type: Number, default: 0 },
    lastCountAt: { type: Date, default: null },
    createdBy: { type: String, required: true },
  },
  { timestamps: true, collection: 'marketing_segments' },
);

export const MARKETING_SEGMENT_MODEL = 'MarketingSegment';
export const MarketingSegmentSchema = marketingSegmentSchema;
