import { ApiException } from '../../../common/errors/api.exception';
import { SubscriberStatus } from '../domain/marketing-subscriber.schema';
import { SuppressionReason } from '../domain/suppression-entry.schema';
import { MarketingSubscriberService } from './marketing-subscriber.service';

describe('MarketingSubscriberService', () => {
  const suppression = {
    suppressEmail: jest.fn(),
    unsuppressEmail: jest.fn(),
    getSuppressionReason: jest.fn(),
    isSuppressed: jest.fn(),
  };

  beforeEach(() => jest.clearAllMocks());

  function serviceWith(subscriber: Record<string, unknown> | null) {
    const model = { findById: jest.fn().mockResolvedValue(subscriber) };
    return new MarketingSubscriberService(
      model as never,
      suppression as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('writes durable suppression before saving an unsubscribe status', async () => {
    const calls: string[] = [];
    suppression.suppressEmail.mockImplementation(async () => {
      calls.push('suppress');
    });
    const subscriber = {
      email: 'person@example.com',
      status: SubscriberStatus.VERIFIED,
      unsubscribedAt: null,
      save: jest.fn(async () => {
        calls.push('save');
      }),
    };

    await serviceWith(subscriber).updateSubscriberStatus(
      'subscriber-id',
      SubscriberStatus.UNSUBSCRIBED,
      'admin-id',
    );

    expect(suppression.suppressEmail).toHaveBeenCalledWith(
      'person@example.com',
      SuppressionReason.UNSUBSCRIBED,
      { source: 'admin', createdBy: 'admin-id' },
    );
    expect(subscriber.unsubscribedAt).toBeInstanceOf(Date);
    expect(subscriber.status).toBe(SubscriberStatus.UNSUBSCRIBED);
    expect(calls).toEqual(['suppress', 'save']);
  });

  it('maps bounce and complaint statuses to their matching suppression reasons', async () => {
    for (const [status, reason] of [
      [SubscriberStatus.BOUNCED, SuppressionReason.BOUNCED],
      [SubscriberStatus.COMPLAINED, SuppressionReason.COMPLAINED],
    ] as const) {
      const subscriber = {
        email: `${status}@example.com`,
        status: SubscriberStatus.VERIFIED,
        save: jest.fn(),
      };
      await serviceWith(subscriber).updateSubscriberStatus(
        'id',
        status,
        'admin',
      );
      expect(suppression.suppressEmail).toHaveBeenLastCalledWith(
        subscriber.email,
        reason,
        { source: 'admin', createdBy: 'admin' },
      );
    }
  });

  it('removes suppression when an admin explicitly verifies a subscriber', async () => {
    const subscriber = {
      email: 'person@example.com',
      status: SubscriberStatus.SUPPRESSED,
      verifiedAt: null,
      save: jest.fn(),
    };

    await serviceWith(subscriber).updateSubscriberStatus(
      'id',
      SubscriberStatus.VERIFIED,
      'admin',
    );

    expect(suppression.unsuppressEmail).toHaveBeenCalledWith(
      'person@example.com',
    );
    expect(subscriber.verifiedAt).toBeInstanceOf(Date);
    expect(subscriber.status).toBe(SubscriberStatus.VERIFIED);
  });

  it('preserves the frozen not-found error', async () => {
    await expect(
      serviceWith(null).updateSubscriberStatus(
        'missing',
        SubscriberStatus.VERIFIED,
        'admin',
      ),
    ).rejects.toEqual(ApiException.notFound('Subscriber not found'));
  });

  it('returns suppressed without creating or emailing a blocked address', async () => {
    suppression.getSuppressionReason = jest
      .fn()
      .mockResolvedValue(SuppressionReason.BOUNCED);
    const model = { findOne: jest.fn(), create: jest.fn() };
    const mail = { createVerifyToken: jest.fn(), send: jest.fn() };
    const service = new MarketingSubscriberService(
      model as never,
      suppression as never,
      mail as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.subscribe({ email: 'blocked@example.com' }),
    ).resolves.toBe('suppressed');
    expect(model.findOne).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('keeps unsubscribe context read-only and hides email for an invalid token', async () => {
    const mail = { verifyUnsubscribeToken: jest.fn().mockReturnValue(false) };
    const service = new MarketingSubscriberService(
      {} as never,
      suppression as never,
      mail as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.unsubscribeContext('person@example.com', 'invalid'),
    ).resolves.toEqual({
      valid: false,
      email: null,
      alreadyUnsubscribed: false,
    });
    expect(suppression.isSuppressed).not.toHaveBeenCalled();
  });

  it('writes suppression before changing subscriber and contact status', async () => {
    const order: string[] = [];
    suppression.suppressEmail = jest.fn(async () => {
      order.push('suppress');
    });
    const model = {
      updateOne: jest.fn(async () => {
        order.push('subscriber');
      }),
    };
    const contact = {
      updateOne: jest.fn(async () => {
        order.push('contact');
      }),
    };
    const mail = { verifyUnsubscribeToken: jest.fn().mockReturnValue(true) };
    const consent = { recordWithdrawal: jest.fn() };
    const events = { create: jest.fn() };
    const service = new MarketingSubscriberService(
      model as never,
      suppression as never,
      mail as never,
      consent as never,
      contact as never,
      {} as never,
      {} as never,
      events as never,
    );

    await service.unsubscribe('person@example.com', 'valid');
    expect(order[0]).toBe('suppress');
    expect(model.updateOne).toHaveBeenCalled();
    expect(contact.updateOne).toHaveBeenCalled();
    expect(consent.recordWithdrawal).toHaveBeenCalled();
  });
});
