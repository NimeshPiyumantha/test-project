/**
 * Ported from `sago-mente-backend/src/modules/presence/presence.service.ts`.
 * Logic is copied verbatim; the only seams are the two static-model calls
 * (`UserPresence.*`, `Provider.*`) → injected models. `mongoose.Types.ObjectId`
 * is imported directly from mongoose, unchanged.
 */
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  PRESENCE_MODEL,
  type UserPresenceDocument,
} from '../domain/user-presence.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';

const ONLINE_WINDOW_MS = 2 * 60 * 1000;
const MAX_LOOKUP_IDS = 100;

export type PresenceStatus = {
  userId: string;
  isOnline: boolean;
  lastSeenAt: string | null;
};

@Injectable()
export class PresenceService {
  constructor(
    @InjectModel(PRESENCE_MODEL)
    private readonly UserPresence: Model<UserPresenceDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
  ) {}

  async recordHeartbeat(userId: string): Promise<PresenceStatus> {
    const now = new Date();
    const provider = await this.Provider.findOne({ userId }).select('_id').lean();
    const ids = [userId, provider?._id ? String(provider._id) : null].filter(
      (id): id is string => Boolean(id),
    );

    const [doc] = await Promise.all(
      ids.map((id) =>
        this.UserPresence.findOneAndUpdate(
          { userId: id },
          { $set: { lastSeenAt: now } },
          { new: true, setDefaultsOnInsert: true, upsert: true },
        ).lean(),
      ),
    );

    return {
      userId,
      isOnline: true,
      lastSeenAt: doc?.lastSeenAt
        ? new Date(doc.lastSeenAt).toISOString()
        : now.toISOString(),
    };
  }

  async getPresence(userIds: string[]): Promise<PresenceStatus[]> {
    const uniqueIds = Array.from(
      new Set(userIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    ).slice(0, MAX_LOOKUP_IDS);

    if (!uniqueIds.length) {
      return [];
    }

    const objectIds = uniqueIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    const [rows, providers] = await Promise.all([
      this.UserPresence.find({ userId: { $in: uniqueIds } }).lean(),
      objectIds.length
        ? this.Provider.find({ _id: { $in: objectIds } })
            .select('_id userId')
            .lean<Array<{ _id: Types.ObjectId; userId: string }>>()
        : Promise.resolve<Array<{ _id: Types.ObjectId; userId: string }>>([]),
    ]);

    const providerUserIds = providers
      .map((provider) => String(provider.userId ?? ''))
      .filter(Boolean);
    const missingProviderRows = providerUserIds.filter(
      (providerUserId) => !rows.some((row) => row.userId === providerUserId),
    );
    if (missingProviderRows.length) {
      rows.push(
        ...(await this.UserPresence.find({
          userId: { $in: missingProviderRows },
        }).lean()),
      );
    }

    const byUserId = new Map(rows.map((row) => [row.userId, row]));
    const providerUserIdByProviderId = new Map(
      providers.map((provider) => [
        String(provider._id),
        String(provider.userId),
      ]),
    );
    const cutoff = Date.now() - ONLINE_WINDOW_MS;

    return uniqueIds.map((userId) => {
      const row =
        byUserId.get(userId) ||
        byUserId.get(providerUserIdByProviderId.get(userId) ?? '');
      const lastSeenAt = row?.lastSeenAt ? new Date(row.lastSeenAt) : null;

      return {
        userId,
        isOnline: Boolean(lastSeenAt && lastSeenAt.getTime() >= cutoff),
        lastSeenAt: lastSeenAt ? lastSeenAt.toISOString() : null,
      };
    });
  }
}
