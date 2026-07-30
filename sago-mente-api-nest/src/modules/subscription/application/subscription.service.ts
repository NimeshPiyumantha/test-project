/**
 * The seeding slice of subscription, ported from `subscription.service.ts` +
 * `auth-user-subscription.ts`. Covers exactly what account creation needs:
 * `assignFreeSubscription`, the plan-slug sync across the auth user / profile /
 * provider rows, and `syncFreePlanForAccountType`.
 *
 * DEFERRED to a later slice (they depend on the payment-gateway lib → sago-payment):
 * checkout, upgrade/downgrade, cancel, renew, admin stats. Only the free-tier
 * path is here — it is the better-auth `onUserCreated` side-effect.
 *
 * Seams: statics inlined; `mongoose.connection` → @InjectConnection; the
 * UserProfile/Provider denormalization writes inject those models; billing +
 * notification go through their ported services.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { NotificationEvent } from '@sago/contracts';
import { Connection, Model, Types } from 'mongoose';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  type UserProfileDocument,
} from '../../user/domain/user-profile.schema';
import {
  BillingAction,
  BillingStatus,
} from '../domain/billing-history.schema';
import {
  PLAN_MASTER_MODEL,
  type PlanMasterDocument,
} from '../domain/plan-master.schema';
import {
  SUBSCRIPTION_MODEL,
  SubscriptionPlan,
  SubscriptionStatus,
  type SubscriptionDocument,
} from '../domain/subscription.schema';
import { BillingHistoryService } from './billing-history.service';

// Legacy hardcoded config (fallback when DB plans aren't seeded) — verbatim.
export const PLAN_CONFIG: Record<
  SubscriptionPlan,
  { price: number; currency: string; durationDays: number; storageMB: number }
> = {
  [SubscriptionPlan.FREE_USER]: { price: 0, currency: 'MYR', durationDays: 365, storageMB: 100 },
  [SubscriptionPlan.PREMIUM_USER]: { price: 29.99, currency: 'MYR', durationDays: 30, storageMB: 1024 },
  [SubscriptionPlan.FREE_PROVIDER]: { price: 0, currency: 'MYR', durationDays: 365, storageMB: 100 },
  [SubscriptionPlan.PREMIUM_PROVIDER]: { price: 49.99, currency: 'MYR', durationDays: 30, storageMB: 5120 },
  [SubscriptionPlan.PRO_USER]: { price: 29.99, currency: 'MYR', durationDays: 30, storageMB: 1024 },
  [SubscriptionPlan.PRO_PROVIDER]: { price: 49.99, currency: 'MYR', durationDays: 30, storageMB: 5120 },
};

const PLAN_SLUG_MAP: Record<SubscriptionPlan, string> = {
  [SubscriptionPlan.FREE_USER]: 'free_user',
  [SubscriptionPlan.PREMIUM_USER]: 'pro_user',
  [SubscriptionPlan.FREE_PROVIDER]: 'free_provider',
  [SubscriptionPlan.PREMIUM_PROVIDER]: 'pro_provider',
  [SubscriptionPlan.PRO_USER]: 'pro_user',
  [SubscriptionPlan.PRO_PROVIDER]: 'pro_provider',
};

export function subscriptionPlanToSlug(plan: SubscriptionPlan): string {
  return PLAN_SLUG_MAP[plan] ?? String(plan);
}

export function normalizePlanSlug(plan: string): string {
  const map: Record<string, string> = {
    premium_user: 'pro_user',
    premium_provider: 'pro_provider',
  };
  return map[plan] ?? plan;
}

function resolvePlanMeta(plan: SubscriptionPlan | string): {
  slug: string;
  name: string;
} {
  const map: Record<string, { slug: string; name: string }> = {
    [SubscriptionPlan.FREE_USER]: { slug: 'free_user', name: 'Free User' },
    [SubscriptionPlan.PREMIUM_USER]: { slug: 'pro_user', name: 'Pro User' },
    [SubscriptionPlan.FREE_PROVIDER]: { slug: 'free_provider', name: 'Free Provider' },
    [SubscriptionPlan.PREMIUM_PROVIDER]: { slug: 'pro_provider', name: 'Pro Provider' },
    [SubscriptionPlan.PRO_USER]: { slug: 'pro_user', name: 'Pro User' },
    [SubscriptionPlan.PRO_PROVIDER]: { slug: 'pro_provider', name: 'Pro Provider' },
  };
  return map[plan] || { slug: String(plan), name: String(plan) };
}

function createPeriod(durationDays: number) {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + durationDays);
  return { start, end };
}

// accountTypes that represent paying customers (see auth-user-subscription.ts).
const CUSTOMER_ACCOUNT_TYPES = new Set(['user', 'provider']);

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    @InjectModel(SUBSCRIPTION_MODEL)
    private readonly subModel: Model<SubscriptionDocument>,
    @InjectModel(PLAN_MASTER_MODEL)
    private readonly planModel: Model<PlanMasterDocument>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userModel: Model<UserProfileDocument>,
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly billing: BillingHistoryService,
    private readonly notifications: NotificationPublisherService,
  ) {}

  private findActiveByUserId(userId: string) {
    return this.subModel
      .findOne({ userId, status: SubscriptionStatus.ACTIVE })
      .sort({ createdAt: -1 });
  }
  private findByUserId(userId: string) {
    return this.subModel.findOne({ userId }).sort({ createdAt: -1 });
  }

  /** Better Auth `user` row — mirror the active plan slug (id or _id match). */
  async setBetterAuthUserSubscriptionSlug(
    userId: string,
    subscriptionPlanSlug: string,
  ): Promise<void> {
    const db = this.connection.db;
    if (!db) {
      this.logger.warn('setBetterAuthUserSubscriptionSlug: no db connection');
      return;
    }
    const col = db.collection('user');
    let res = await col.updateOne({ id: userId }, { $set: { subscriptionPlanSlug } });
    if (res.matchedCount === 0 && Types.ObjectId.isValid(userId)) {
      res = await col.updateOne(
        { _id: new Types.ObjectId(userId) },
        { $set: { subscriptionPlanSlug } },
      );
    }
    if (res.matchedCount === 0) {
      this.logger.warn({ userId }, 'setBetterAuthUserSubscriptionSlug: no user row matched');
    }
  }

  async syncSubscriptionPlanSlugEverywhere(userId: string): Promise<void> {
    const sub = (await this.findActiveByUserId(userId)) ?? (await this.findByUserId(userId));
    if (!sub) return;
    const slug = normalizePlanSlug(subscriptionPlanToSlug(sub.plan));
    await this.setBetterAuthUserSubscriptionSlug(userId, slug);
    await this.userModel.updateOne({ userId }, { $set: { subscriptionPlanSlug: slug } });
    await this.providerModel.updateOne({ userId }, { $set: { subscriptionPlanSlug: slug } });
  }

  private async resolvePlanConfig(plan: SubscriptionPlan) {
    const slug = PLAN_SLUG_MAP[plan];
    if (slug) {
      const dbPlan = await this.planModel.findOne({ slug });
      if (dbPlan) {
        return {
          price: dbPlan.price,
          currency: dbPlan.currency,
          durationDays: dbPlan.durationDays,
          storageMB: dbPlan.storageMB,
        };
      }
    }
    return PLAN_CONFIG[plan];
  }

  /** Assign the free tier on sign-up / provider approval (idempotent). */
  async assignFreeSubscription(
    userId: string,
    plan: SubscriptionPlan.FREE_USER | SubscriptionPlan.FREE_PROVIDER,
  ): Promise<SubscriptionDocument> {
    const existing = await this.findActiveByUserId(userId);
    if (existing) {
      if (
        plan === SubscriptionPlan.FREE_PROVIDER &&
        existing.plan === SubscriptionPlan.FREE_USER
      ) {
        existing.plan = SubscriptionPlan.FREE_PROVIDER;
        await existing.save();
        await this.syncSubscriptionPlanSlugEverywhere(userId);
        this.logger.log({ userId, plan }, 'Subscription upgraded to free_provider');
        const meta = resolvePlanMeta(plan);
        await this.billing.createRecord({
          userId,
          subscriptionId: String(existing._id),
          planSlug: meta.slug,
          planName: meta.name,
          action: BillingAction.UPGRADE,
          details: 'Upgraded to Free Provider on provider approval',
          amount: 0,
          currency: 'MYR',
          status: BillingStatus.SUCCESS,
          paymentMethod: null,
          periodStart: existing.currentPeriodStart,
          periodEnd: existing.currentPeriodEnd,
        });
        return existing;
      }
      return existing;
    }

    const config = await this.resolvePlanConfig(plan);
    const { start, end } = createPeriod(config.durationDays);
    const subscription = await this.subModel.create({
      userId,
      plan,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      autoRenew: true,
      payments: [],
    });
    await this.syncSubscriptionPlanSlugEverywhere(userId);
    this.logger.log({ userId, plan }, 'Free subscription assigned');

    this.notifications.publishNotification({
      type: NotificationEvent.SUBSCRIPTION_ACTIVATED,
      recipientId: userId,
      data: { planName: resolvePlanMeta(plan).name, periodEnd: end.toISOString() },
      idempotencyKey: `subscription-activated:${subscription._id}`,
    });

    const meta = resolvePlanMeta(plan);
    await this.billing.createRecord({
      userId,
      subscriptionId: String(subscription._id),
      planSlug: meta.slug,
      planName: meta.name,
      action: BillingAction.NEW_SUBSCRIPTION,
      details: `${meta.name} assigned on sign-up`,
      amount: 0,
      currency: config.currency,
      status: BillingStatus.SUCCESS,
      paymentMethod: null,
      periodStart: start,
      periodEnd: end,
    });
    return subscription;
  }

  /** Ported from auth-user-subscription.ts — the better-auth onUserCreated hook. */
  async syncFreePlanForAccountType(
    userId: string,
    accountType: string,
  ): Promise<void> {
    if (!CUSTOMER_ACCOUNT_TYPES.has(accountType)) {
      this.logger.debug(
        { userId, accountType },
        'syncFreePlanForAccountType: internal staff account — no customer plan assigned',
      );
      return;
    }
    const plan =
      accountType === 'provider'
        ? SubscriptionPlan.FREE_PROVIDER
        : SubscriptionPlan.FREE_USER;
    try {
      await this.assignFreeSubscription(userId, plan);
      await this.setBetterAuthUserSubscriptionSlug(userId, subscriptionPlanToSlug(plan));
    } catch (err) {
      this.logger.error(
        { err, userId, accountType },
        'syncFreePlanForAccountType: subscription assignment failed',
      );
    }
  }
}
