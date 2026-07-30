/**
 * Ported from `sago-mente-backend/src/modules/marketing/suppression.service.ts`.
 * Logic copied VERBATIM; the only seams are the function-module → @Injectable
 * class shape and `SuppressionEntry.<static>` → the injected model. No ApiError
 * is thrown from this service (the controller raises the 404 for removeSuppression).
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  SUPPRESSION_ENTRY_MODEL,
  SuppressionReason,
  type ISuppressionEntry,
} from '../domain/suppression-entry.schema';

/**
 * The do-not-email list. Every send path funnels through filterSuppressed()
 * before a single message is handed to SES.
 */

function normalize(email: string): string {
  return email.trim().toLowerCase();
}

@Injectable()
export class SuppressionService {
  constructor(
    @InjectModel(SUPPRESSION_ENTRY_MODEL)
    private readonly model: Model<ISuppressionEntry>,
  ) {}

  /**
   * Adds an address to the suppression list. Idempotent, and deliberately
   * FIRST-REASON-WINS: an upsert that overwrote `reason` would let a later
   * bounce relabel an explicit unsubscribe, destroying the consent audit trail
   * (spec §6.11 — unsubscribe history must never be lost).
   */
  async suppressEmail(
    email: string,
    reason: SuppressionReason,
    options: { source?: string; createdBy?: string } = {},
  ): Promise<void> {
    await this.model.updateOne(
      { email: normalize(email) },
      {
        $setOnInsert: {
          email: normalize(email),
          reason,
          source: options.source ?? null,
          createdBy: options.createdBy ?? null,
        },
      },
      { upsert: true },
    );
  }

  /** Remove an address from the do-not-email list (admin override). */
  async unsuppressEmail(email: string): Promise<boolean> {
    const res = await this.model.deleteOne({ email: normalize(email) });
    return res.deletedCount > 0;
  }

  async isSuppressed(email: string): Promise<boolean> {
    const found = await this.model.exists({ email: normalize(email) });
    return Boolean(found);
  }

  /**
   * The reason an address is suppressed, or null if it isn't. Lets the public
   * subscribe flow tell a self-service "unsubscribed" address apart from a
   * bounce/complaint/manual block so it can show an accurate message — without a
   * second round-trip in the caller.
   */
  async getSuppressionReason(email: string): Promise<SuppressionReason | null> {
    const found = await this.model
      .findOne({ email: normalize(email) })
      .select('reason')
      .lean();
    return found ? (found.reason as SuppressionReason) : null;
  }

  /**
   * Splits a candidate list into mailable and suppressed addresses.
   *
   * Done as ONE `$in` query rather than a lookup per address: a campaign to 50k
   * recipients would otherwise issue 50k round-trips before it sent anything.
   */
  async filterSuppressed(
    emails: string[],
  ): Promise<{ allowed: string[]; suppressed: string[] }> {
    const normalized = emails.map(normalize);
    if (normalized.length === 0) return { allowed: [], suppressed: [] };

    const entries = await this.model
      .find({ email: { $in: normalized } })
      .select('email')
      .lean();

    const blocked = new Set(entries.map((e) => e.email));
    const allowed: string[] = [];
    const suppressed: string[] = [];

    for (const email of normalized) {
      if (blocked.has(email)) suppressed.push(email);
      else allowed.push(email);
    }

    return { allowed, suppressed };
  }

  async listSuppressions(filters: {
    reason?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const query: Record<string, unknown> = {};
    if (filters.reason) query.reason = filters.reason;
    if (filters.search?.trim()) {
      const safe = filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.email = new RegExp(safe, 'i');
    }

    const [docs, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.model.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }
}
