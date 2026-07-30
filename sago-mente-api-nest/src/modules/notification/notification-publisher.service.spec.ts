import { NotificationEvent } from '@sago/contracts';
import { NotificationPublisherService } from './notification-publisher.service';

const flush = () => new Promise((r) => setImmediate(r));

function make(queueAdd = jest.fn().mockResolvedValue({})) {
  const queue = { add: queueAdd };
  const connection = { db: null };
  const config = { get: () => '' };
  const svc = new NotificationPublisherService(
    queue as never,
    connection as never,
    {} as never, // userModel — unused when recipient is pre-filled
    {} as never, // providerModel
    config as never,
  );
  return { svc, queueAdd };
}

describe('NotificationPublisherService.publishNotification', () => {
  it('enqueues with sanitized jobId and mapped priority when the recipient is pre-filled', async () => {
    const { svc, queueAdd } = make();
    svc.publishNotification({
      type: NotificationEvent.ACCOUNT_VERIFIED,
      recipientId: 'u1',
      recipient: { email: 'a@b.c', name: 'A' },
      data: { verifyUrl: 'x' },
      idempotencyKey: 'verify:u1:123',
    });
    await flush();

    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [type, payload, opts] = queueAdd.mock.calls[0];
    expect(type).toBe(NotificationEvent.ACCOUNT_VERIFIED);
    expect(payload.recipient.email).toBe('a@b.c');
    // ":" is illegal in a BullMQ jobId → replaced with "-".
    expect(opts.jobId).toBe('verify-u1-123');
    // ACCOUNT_VERIFIED default priority is "normal" → 5.
    expect(opts.priority).toBe(5);
    expect(opts.delay).toBe(0);
  });

  it('does not throw if the queue add rejects (fire-and-forget)', async () => {
    const { svc, queueAdd } = make(jest.fn().mockRejectedValue(new Error('redis')));
    expect(() =>
      svc.publishNotification({
        type: NotificationEvent.PASSWORD_RESET,
        recipientId: 'u1',
        recipient: { email: 'a@b.c', name: 'A' },
        data: {},
        idempotencyKey: 'password-reset:u1:9',
      }),
    ).not.toThrow();
    await flush();
    expect(queueAdd).toHaveBeenCalled();
  });

  it('computes a scheduled delay from scheduledAt', async () => {
    const { svc, queueAdd } = make();
    const future = new Date(Date.now() + 60_000).toISOString();
    svc.publishNotification({
      type: NotificationEvent.BOOKING_REMINDER,
      recipientId: 'u1',
      recipient: { email: 'a@b.c', name: 'A' },
      data: {},
      scheduledAt: future,
    });
    await flush();
    const opts = queueAdd.mock.calls[0][2];
    expect(opts.delay).toBeGreaterThan(0);
    expect(opts.delay).toBeLessThanOrEqual(60_000);
  });
});
