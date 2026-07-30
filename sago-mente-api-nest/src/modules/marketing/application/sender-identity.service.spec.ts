import { ApiException } from '../../../common/errors/api.exception';
import { SenderVerificationStatus } from '../domain/sender-identity.schema';
import { SenderIdentityService } from './sender-identity.service';

describe('SenderIdentityService', () => {
  const settings = {
    resolveMailConfig: jest.fn().mockResolvedValue({ transport: 'ses' }),
  };

  it('refuses to deactivate the default sender', async () => {
    const identity = {
      _id: 'sender-id',
      email: 'news@example.com',
      isDefault: true,
      active: true,
      save: jest.fn(),
    };
    const model = { findById: jest.fn().mockResolvedValue(identity) };
    const service = new SenderIdentityService(
      model as never,
      settings as never,
    );

    await expect(service.deactivate('sender-id')).rejects.toEqual(
      ApiException.badRequest(
        'This is the default sender identity. Make another identity the default before deactivating it.',
      ),
    );
    expect(identity.save).not.toHaveBeenCalled();
  });

  it('enforces SES verification before a send', async () => {
    const identity = {
      email: 'news@example.com',
      displayName: 'News',
      replyTo: null,
      active: true,
      allowedRoles: [],
      verificationStatus: SenderVerificationStatus.PENDING,
      lastCheckError: 'DNS pending',
    };
    const model = { findOne: jest.fn().mockResolvedValue(identity) };
    const service = new SenderIdentityService(
      model as never,
      settings as never,
    );

    await expect(service.resolve({})).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('is not verified (pending)'),
    });
  });

  it('enforces allowed roles at the service boundary', async () => {
    const identity = {
      email: 'ceo@example.com',
      displayName: 'CEO',
      replyTo: null,
      active: true,
      allowedRoles: ['admin'],
      verificationStatus: SenderVerificationStatus.VERIFIED,
    };
    const model = { findOne: jest.fn().mockResolvedValue(identity) };
    const service = new SenderIdentityService(
      model as never,
      settings as never,
    );

    await expect(
      service.resolve({ actorRole: 'marketing_executive' }),
    ).rejects.toEqual(
      ApiException.forbidden(
        'You are not permitted to send as ceo@example.com.',
      ),
    );
  });
});
