import { resolveUpstream } from './routing';

const OFF = { routeNotificationToService: false };
const ON = { routeNotificationToService: true };

describe('resolveUpstream', () => {
  it('sends the Stripe webhook to the payment service', () => {
    expect(resolveUpstream('/webhooks/stripe', OFF)).toBe('payment');
    expect(resolveUpstream('/webhooks/stripe/', OFF)).toBe('payment');
  });

  it('does not divert a path that merely starts with the webhook prefix string', () => {
    // `/webhooks/stripe-status` is NOT under `/webhooks/stripe`.
    expect(resolveUpstream('/webhooks/stripe-status', OFF)).toBe('api');
  });

  it('forwards domain, auth, docs and health to the backend by default', () => {
    expect(resolveUpstream('/api/v1/bookings/123/accept', OFF)).toBe('api');
    expect(resolveUpstream('/api/auth/sign-in/email', OFF)).toBe('api');
    expect(resolveUpstream('/api/me', OFF)).toBe('api');
    expect(resolveUpstream('/api-docs', OFF)).toBe('api');
    expect(resolveUpstream('/health', OFF)).toBe('api');
  });

  it('keeps notification client routes on the backend while the split flag is OFF', () => {
    expect(resolveUpstream('/api/notifications', OFF)).toBe('api');
    expect(resolveUpstream('/api/notifications/unread-count', OFF)).toBe('api');
    expect(resolveUpstream('/api/preferences', OFF)).toBe('api');
  });

  it('diverts notification client routes to the service when the flag is ON', () => {
    expect(resolveUpstream('/api/notifications', ON)).toBe('notification');
    expect(resolveUpstream('/api/notifications/unread-count?x=1', ON)).toBe(
      'notification',
    );
    expect(resolveUpstream('/api/preferences/', ON)).toBe('notification');
    expect(resolveUpstream('/api/devices', ON)).toBe('notification');
  });

  it('does not divert the domain notification-adjacent routes even when ON', () => {
    // `/api/v1/*` is the domain backend; the split only affects the `/api/*`
    // client surface the notification service actually owns.
    expect(resolveUpstream('/api/v1/notifications', ON)).toBe('api');
  });

  it('ignores query strings and trailing slashes when matching', () => {
    expect(resolveUpstream('/webhooks/stripe?foo=bar', OFF)).toBe('payment');
    expect(resolveUpstream('/api/v1/', OFF)).toBe('api');
  });
});
