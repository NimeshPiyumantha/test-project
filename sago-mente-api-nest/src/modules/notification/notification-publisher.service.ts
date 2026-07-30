/**
 * Ported from `sago-mente-backend/src/lib/notification-publisher.ts`.
 * The PRODUCER side of the notification pipeline: enqueues a job on the BullMQ
 * `notification` queue (consumed by sago-notification). Behaviour is preserved —
 * recipient enrichment, priority mapping, idempotency-key → jobId, scheduled
 * delay, and the 5-minute admin cache.
 *
 * Seams: raw `new Queue()` → @nestjs/bullmq `@InjectQueue`; the Provider/UserProfile
 * models and the raw better-auth `user` collection are injected; `logger` → Nest
 * Logger; `appConfig.smtp.adminEmail` → ConfigService(ADMIN_EMAIL). The payload
 * contract comes from @sago/contracts (shared with the consumer).
 */
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  EVENT_META,
  NOTIFICATION_QUEUE,
  NotificationEvent,
  type NotificationJobPayload,
  type NotificationPriority,
} from '@sago/contracts';
import { Queue } from 'bullmq';
import { Connection, Model, Types } from 'mongoose';
import type { Env } from '../../config/env.schema';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../user/domain/user-profile.schema';

type NotificationRecipient = NonNullable<NotificationJobPayload['recipient']>;

function priorityToBullMQ(p?: NotificationPriority): number {
  switch (p) {
    case 'critical':
      return 1;
    case 'high':
      return 3;
    case 'normal':
      return 5;
    case 'low':
      return 10;
    default:
      return 5;
  }
}

function fullName(parts: Array<string | null | undefined>): string | undefined {
  const name = parts
    .map((p) => String(p ?? '').trim())
    .filter(Boolean)
    .join(' ');
  return name || undefined;
}

function wantsEmail(payload: NotificationJobPayload): boolean {
  const channels =
    payload.channels ?? EVENT_META[payload.type]?.defaultChannels ?? [];
  return channels.includes('email');
}

const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class NotificationPublisherService {
  private readonly logger = new Logger(NotificationPublisherService.name);
  private cachedAdminIds: string[] | null = null;
  private cachedAt = 0;

  constructor(
    @InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue<NotificationJobPayload>,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private adminEmail(): string {
    return this.config.get('ADMIN_EMAIL', { infer: true });
  }

  private async resolveAuthUserRecipient(
    recipientId: string,
  ): Promise<NotificationRecipient | undefined> {
    const db = this.connection.db;
    if (!db) return undefined;
    const idQueries: Record<string, unknown>[] = [{ _id: recipientId }];
    if (Types.ObjectId.isValid(recipientId)) {
      idQueries.push({ _id: new Types.ObjectId(recipientId) });
    }
    const user = await db
      .collection('user')
      .findOne({ $or: idQueries }, { projection: { email: 1, name: 1 } });
    if (!user?.email) return undefined;
    return {
      email: String(user.email),
      name:
        typeof user.name === 'string' && user.name.trim()
          ? user.name.trim()
          : undefined,
    };
  }

  private async resolveUserProfileRecipient(
    userId: string,
  ): Promise<NotificationRecipient | undefined> {
    const profile = await this.userModel
      .findOne({ userId })
      .select('firstName lastName email')
      .lean();
    if (!profile?.email) return undefined;
    return {
      email: profile.email,
      name: fullName([profile.firstName, profile.lastName]),
    };
  }

  private async resolveProviderRecipient(
    recipientId: string,
  ): Promise<NotificationRecipient | undefined> {
    const byUserId = await this.providerModel
      .findOne({ userId: recipientId })
      .select('firstName lastName email')
      .lean();
    const provider =
      byUserId ??
      (Types.ObjectId.isValid(recipientId)
        ? await this.providerModel
            .findById(recipientId)
            .select('firstName lastName email')
            .lean()
        : null);
    if (!provider?.email) return undefined;
    return {
      email: provider.email,
      name: fullName([provider.firstName, provider.lastName]),
    };
  }

  private resolveAdminRecipient(): NotificationRecipient | undefined {
    const email = this.adminEmail();
    return email ? { email, name: 'Admin' } : undefined;
  }

  private async resolveMissingRecipient(
    payload: NotificationJobPayload,
  ): Promise<NotificationRecipient | undefined> {
    const meta = EVENT_META[payload.type];
    if (meta?.recipientType === 'admin' || payload.recipientId === 'admin') {
      return (
        (await this.resolveAuthUserRecipient(payload.recipientId)) ??
        this.resolveAdminRecipient()
      );
    }
    if (
      meta?.recipientType === 'provider' ||
      payload.data?.recipientRole === 'provider' ||
      payload.data?.isProviderNotification === true
    ) {
      return (
        (await this.resolveProviderRecipient(payload.recipientId)) ??
        (await this.resolveAuthUserRecipient(payload.recipientId))
      );
    }
    if (meta?.recipientType === 'user') {
      return (
        (await this.resolveUserProfileRecipient(payload.recipientId)) ??
        (await this.resolveAuthUserRecipient(payload.recipientId))
      );
    }
    return (
      (await this.resolveUserProfileRecipient(payload.recipientId)) ??
      (await this.resolveProviderRecipient(payload.recipientId)) ??
      (await this.resolveAuthUserRecipient(payload.recipientId))
    );
  }

  private async withResolvedRecipient(
    payload: NotificationJobPayload,
  ): Promise<NotificationJobPayload> {
    if (
      !wantsEmail(payload) ||
      (payload.recipient?.email && payload.recipient?.name)
    ) {
      return payload;
    }
    const resolved = await this.resolveMissingRecipient(payload);
    if (!resolved) {
      this.logger.warn(
        { type: payload.type, recipientId: payload.recipientId },
        'Email-capable notification has no resolvable recipient email',
      );
      return payload;
    }
    return {
      ...payload,
      recipient: {
        email: payload.recipient?.email ?? resolved.email,
        name: payload.recipient?.name ?? resolved.name,
        deviceTokens: payload.recipient?.deviceTokens ?? resolved.deviceTokens,
      },
    };
  }

  /** Fire-and-forget: never throws, never blocks the caller. */
  publishNotification(payload: NotificationJobPayload): void {
    const delay = payload.scheduledAt
      ? Math.max(0, new Date(payload.scheduledAt).getTime() - Date.now())
      : 0;

    this.withResolvedRecipient(payload)
      .then((enriched) =>
        this.queue.add(enriched.type, enriched, {
          delay,
          jobId: enriched.idempotencyKey?.replaceAll(':', '-'),
          priority: priorityToBullMQ(
            enriched.priority ?? EVENT_META[enriched.type]?.priority,
          ),
        }),
      )
      .catch((err) => {
        this.logger.error(
          { err, type: payload.type, recipientId: payload.recipientId },
          'Failed to enqueue notification',
        );
      });
  }

  private async loadAdminIds(): Promise<string[]> {
    const db = this.connection.db;
    if (!db) return [];
    const adminsByRole = await db
      .collection('user')
      .find({ role: 'admin' }, { projection: { _id: 1 } })
      .toArray();
    const ids = adminsByRole.map((u) => String(u._id));
    if (ids.length === 0) {
      const adminEmail = this.adminEmail();
      if (adminEmail) {
        const byEmail = await db
          .collection('user')
          .findOne({ email: adminEmail }, { projection: { _id: 1 } });
        if (byEmail) ids.push(String(byEmail._id));
      }
    }
    if (ids.length === 0) {
      this.logger.warn(
        'No admin user resolved for notifications — set role:"admin" on a user or configure ADMIN_EMAIL',
      );
    }
    return ids;
  }

  async getAdminRecipientIds(): Promise<string[]> {
    if (this.cachedAdminIds && Date.now() - this.cachedAt < ADMIN_CACHE_TTL_MS) {
      return this.cachedAdminIds;
    }
    try {
      this.cachedAdminIds = await this.loadAdminIds();
      this.cachedAt = Date.now();
      return this.cachedAdminIds;
    } catch (err) {
      this.logger.error({ err }, 'Failed to resolve admin recipients');
      return this.cachedAdminIds ?? [];
    }
  }

  async getAdminRecipientId(): Promise<string> {
    const ids = await this.getAdminRecipientIds();
    return ids[0] ?? 'admin';
  }

  async publishNotificationToAdmins(
    buildPayload: (adminId: string) => NotificationJobPayload,
  ): Promise<void> {
    const ids = await this.getAdminRecipientIds();
    if (ids.length === 0) {
      this.publishNotification(buildPayload('admin'));
      return;
    }
    for (const id of ids) this.publishNotification(buildPayload(id));
  }
}

export { NotificationEvent };
