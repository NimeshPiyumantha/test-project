/**
 * The real AuthSideEffects — replaces the loud no-op now that the notification
 * publisher and the subscription seeding are ported. The two email hooks and the
 * free-plan seeding fire exactly as the Express `auth.config.ts` /
 * `auth-user-subscription.ts` did.
 *
 * Still deferred (documented): `touchActivity` (user-activity module) and
 * `assertOfficialOrganisationEmail` (identity org-email lib) remain no-ops — they
 * gate last-activity tracking and org-domain sign-up validation, neither of which
 * affects session/role resolution or free-plan seeding.
 */
import { Injectable } from '@nestjs/common';
import { NotificationEvent } from '@sago/contracts';
import { NotificationPublisherService } from '../modules/notification/notification-publisher.service';
import { SubscriptionService } from '../modules/subscription/application/subscription.service';
import type { AuthSideEffects } from './auth-side-effects';

// The backend labels are derived from EMAIL_VERIFY_EXPIRES / PASSWORD_RESET_EXPIRES
// (both default to 10 minutes — see better-auth.factory.ts constants).
const EXPIRES_LABEL = '10 minutes';

@Injectable()
export class RealAuthSideEffects implements AuthSideEffects {
  constructor(
    private readonly notifications: NotificationPublisherService,
    private readonly subscriptions: SubscriptionService,
  ) {}

  sendVerificationEmail({
    user,
    frontendUrl,
  }: {
    user: { id: string; email: string; name: string; accountType?: string };
    frontendUrl: string;
  }): void {
    const raw = user.accountType;
    const accountType: 'provider' | 'user' | 'marketing' =
      raw === 'provider' ? 'provider' : raw === 'marketing' ? 'marketing' : 'user';
    const accountTypeLabel =
      accountType === 'provider'
        ? 'provider'
        : accountType === 'marketing'
          ? 'marketing team'
          : 'user';

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_VERIFIED,
      recipientId: user.id,
      recipient: { email: user.email, name: user.name },
      data: {
        verifyUrl: frontendUrl,
        recipientName: user.name,
        expiresLabel: EXPIRES_LABEL,
        accountType,
        accountTypeLabel,
        isProvider: accountType === 'provider',
      },
      idempotencyKey: `verify:${user.id}:${Date.now()}`,
    });
  }

  sendResetPassword({
    user,
    frontendUrl,
  }: {
    user: { id: string; email: string; name: string };
    frontendUrl: string;
  }): void {
    this.notifications.publishNotification({
      type: NotificationEvent.PASSWORD_RESET,
      recipientId: user.id,
      recipient: { email: user.email, name: user.name },
      data: {
        resetUrl: frontendUrl,
        recipientName: user.name,
        expiresLabel: EXPIRES_LABEL,
      },
      idempotencyKey: `password-reset:${user.id}:${Date.now()}`,
    });
  }

  async onUserCreated(user: {
    id: string;
    accountType?: string;
  }): Promise<void> {
    await this.subscriptions.syncFreePlanForAccountType(
      user.id,
      user.accountType ?? 'user',
    );
  }

  // Deferred — see class doc.
  touchActivity(): void {}
  assertOfficialOrganisationEmail(): void {}
}
