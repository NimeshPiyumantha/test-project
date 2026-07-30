/**
 * Ported from `sago-mente-backend/src/modules/admin/inactive-accounts.service.ts`.
 * Logic copied verbatim. Seams:
 *   - `mongoose.connection.db.collection("user")` (the better-auth `user`
 *     collection) → the injected mongoose `Connection` (@InjectConnection).
 *   - `getInactivityThresholdDays()` → `SettingsService.getInactivityThresholdDays()`.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import type { Collection } from 'mongodb';
import { SettingsService } from './settings.service';

const DAY_MS = 24 * 60 * 60 * 1000;

interface RawUser {
  _id: unknown;
  name?: string | null;
  email?: string | null;
  accountType?: string | null;
  role?: string | null;
  banned?: boolean | null;
  createdAt?: Date | null;
  lastLoginAt?: Date | null;
  lastActivityAt?: Date | null;
  inactivityNotifiedAt?: Date | null;
}

export interface InactiveAccount {
  id: string;
  name: string | null;
  email: string | null;
  accountType: 'user' | 'provider';
  lastLoginAt: Date | null;
  lastActivityAt: Date | null;
  /** Effective last-active instant (activity ?? login ?? account creation). */
  lastActiveAt: Date | null;
  daysInactive: number;
}

/**
 * Mongo filter for accounts whose effective last-active time is before `cutoff`.
 * Effective = lastActivityAt ?? lastLoginAt ?? createdAt. Admins and banned
 * accounts are excluded. `$ne: null` guards against BSON's `null < Date` being
 * true, so a null activity field never masquerades as an old date.
 */
function inactiveFilter(cutoff: Date): Record<string, unknown> {
  return {
    role: { $ne: 'admin' },
    banned: { $ne: true }, // matches false / null / missing
    $or: [
      { lastActivityAt: { $ne: null, $lt: cutoff } },
      { lastActivityAt: null, lastLoginAt: { $ne: null, $lt: cutoff } },
      { lastActivityAt: null, lastLoginAt: null, createdAt: { $lt: cutoff } },
    ],
  };
}

function effectiveLastActive(u: RawUser): Date | null {
  return u.lastActivityAt ?? u.lastLoginAt ?? u.createdAt ?? null;
}

function toView(u: RawUser, now: Date): InactiveAccount {
  const last = effectiveLastActive(u);
  const daysInactive = last
    ? Math.floor((now.getTime() - new Date(last).getTime()) / DAY_MS)
    : 0;
  return {
    id: String(u._id),
    name: u.name ?? null,
    email: u.email ?? null,
    accountType: u.accountType === 'provider' ? 'provider' : 'user',
    lastLoginAt: u.lastLoginAt ?? null,
    lastActivityAt: u.lastActivityAt ?? null,
    lastActiveAt: last,
    daysInactive,
  };
}

@Injectable()
export class InactiveAccountsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly settings: SettingsService,
  ) {}

  private userCollection(): Collection<RawUser> {
    const col = this.connection.db?.collection<RawUser>('user');
    if (!col) throw new Error('Database not connected');
    return col;
  }

  /**
   * Paginated list of currently-inactive accounts (for the admin panel view).
   * `thresholdDays` defaults to the effective admin/config threshold.
   */
  async listInactiveAccounts(opts: {
    page?: number;
    limit?: number;
    type?: 'user' | 'provider';
    thresholdDays?: number;
  }): Promise<{
    docs: InactiveAccount[];
    total: number;
    page: number;
    limit: number;
    thresholdDays: number;
  }> {
    const page = Math.max(1, opts.page ?? 1);
    const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
    const thresholdDays =
      opts.thresholdDays ?? (await this.settings.getInactivityThresholdDays());

    const now = new Date();
    const cutoff = new Date(now.getTime() - thresholdDays * DAY_MS);
    const filter = inactiveFilter(cutoff);
    if (opts.type) filter.accountType = opts.type;

    const col = this.userCollection();
    const [rows, total] = await Promise.all([
      col
        .find(filter)
        .project<RawUser>({
          name: 1,
          email: 1,
          accountType: 1,
          role: 1,
          createdAt: 1,
          lastLoginAt: 1,
          lastActivityAt: 1,
        })
        .sort({ lastActivityAt: 1, lastLoginAt: 1, createdAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      col.countDocuments(filter),
    ]);

    return {
      docs: rows.map((r) => toView(r, now)),
      total,
      page,
      limit,
      thresholdDays,
    };
  }

  /**
   * Worker helper: find accounts that have JUST become inactive (not yet reported
   * — `inactivityNotifiedAt` null/missing), stamp them as notified, and return the
   * per-type counts for the admin digest. Bounded by `batchSize`.
   */
  async collectAndMarkNewlyInactive(opts: {
    thresholdDays: number;
    batchSize: number;
    now?: Date;
  }): Promise<{ userCount: number; providerCount: number; total: number }> {
    const now = opts.now ?? new Date();
    const cutoff = new Date(now.getTime() - opts.thresholdDays * DAY_MS);
    const filter = {
      ...inactiveFilter(cutoff),
      inactivityNotifiedAt: null, // null/missing → not yet reported
    };

    const col = this.userCollection();
    const rows = await col
      .find(filter)
      .project<RawUser>({ accountType: 1 })
      .limit(opts.batchSize)
      .toArray();

    if (rows.length === 0) return { userCount: 0, providerCount: 0, total: 0 };

    const ids = rows.map((r) => r._id);
    await col.updateMany(
      { _id: { $in: ids as never[] } },
      { $set: { inactivityNotifiedAt: now } },
    );

    const providerCount = rows.filter((r) => r.accountType === 'provider').length;
    const userCount = rows.length - providerCount;
    return { userCount, providerCount, total: rows.length };
  }

  /** Ensure the indexes the inactive-account queries rely on. Idempotent. */
  async ensureInactivityIndexes(): Promise<void> {
    const col = this.userCollection();
    await col.createIndex({ lastActivityAt: 1, lastLoginAt: 1 });
    await col.createIndex({ inactivityNotifiedAt: 1 });
  }
}
