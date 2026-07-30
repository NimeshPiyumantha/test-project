import {
  SubscriptionService,
  normalizePlanSlug,
  subscriptionPlanToSlug,
} from './subscription.service';
import { SubscriptionPlan } from '../domain/subscription.schema';

function service() {
  // Deps are unused by the routing tests (we spy on the two methods called).
  return new SubscriptionService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('subscription slug helpers', () => {
  it('subscriptionPlanToSlug maps premium → pro', () => {
    expect(subscriptionPlanToSlug(SubscriptionPlan.FREE_USER)).toBe('free_user');
    expect(subscriptionPlanToSlug(SubscriptionPlan.PREMIUM_USER)).toBe('pro_user');
    expect(subscriptionPlanToSlug(SubscriptionPlan.PREMIUM_PROVIDER)).toBe(
      'pro_provider',
    );
  });

  it('normalizePlanSlug collapses premium aliases to pro', () => {
    expect(normalizePlanSlug('premium_user')).toBe('pro_user');
    expect(normalizePlanSlug('premium_provider')).toBe('pro_provider');
    expect(normalizePlanSlug('free_user')).toBe('free_user');
  });
});

describe('SubscriptionService.syncFreePlanForAccountType', () => {
  it('skips internal staff account types (no customer plan)', async () => {
    const s = service();
    const assign = jest
      .spyOn(s, 'assignFreeSubscription')
      .mockResolvedValue({} as never);
    const setSlug = jest
      .spyOn(s, 'setBetterAuthUserSubscriptionSlug')
      .mockResolvedValue();

    await s.syncFreePlanForAccountType('u1', 'marketing');
    expect(assign).not.toHaveBeenCalled();
    expect(setSlug).not.toHaveBeenCalled();
  });

  it('assigns FREE_USER for a user account', async () => {
    const s = service();
    const assign = jest
      .spyOn(s, 'assignFreeSubscription')
      .mockResolvedValue({} as never);
    jest.spyOn(s, 'setBetterAuthUserSubscriptionSlug').mockResolvedValue();

    await s.syncFreePlanForAccountType('u1', 'user');
    expect(assign).toHaveBeenCalledWith('u1', SubscriptionPlan.FREE_USER);
  });

  it('assigns FREE_PROVIDER for a provider account', async () => {
    const s = service();
    const assign = jest
      .spyOn(s, 'assignFreeSubscription')
      .mockResolvedValue({} as never);
    jest.spyOn(s, 'setBetterAuthUserSubscriptionSlug').mockResolvedValue();

    await s.syncFreePlanForAccountType('u1', 'provider');
    expect(assign).toHaveBeenCalledWith('u1', SubscriptionPlan.FREE_PROVIDER);
  });

  it('never throws even if assignment fails', async () => {
    const s = service();
    jest
      .spyOn(s, 'assignFreeSubscription')
      .mockRejectedValue(new Error('db down'));
    await expect(
      s.syncFreePlanForAccountType('u1', 'user'),
    ).resolves.toBeUndefined();
  });
});
