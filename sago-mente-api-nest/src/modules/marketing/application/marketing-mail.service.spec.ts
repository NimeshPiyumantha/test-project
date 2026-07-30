import { MarketingMailService } from './marketing-mail.service';

describe('MarketingMailService token contracts', () => {
  const values: Record<string, unknown> = {
    MARKETING_TOKEN_SECRET: 'test-marketing-secret',
    BETTER_AUTH_SECRET: 'auth-secret',
    MARKETING_VERIFY_EXPIRES: '48h',
    CLIENT_URL: ['https://app.example.com'],
  };
  const config = { get: jest.fn((key: string) => values[key]) };
  const settings = {};
  const service = new MarketingMailService(settings as never, config as never);

  it('creates deterministic, case-normalized unsubscribe tokens', () => {
    const token = service.unsubscribeToken('Person@Example.com');
    expect(token).toHaveLength(64);
    expect(service.unsubscribeToken(' person@example.com ')).toBe(token);
    expect(service.verifyUnsubscribeToken('PERSON@example.com', token)).toBe(
      true,
    );
    expect(service.verifyUnsubscribeToken('person@example.com', 'bad')).toBe(
      false,
    );
  });

  it('creates random verification tokens stored as hashes with the original expiry', () => {
    const before = Date.now();
    const first = service.createVerifyToken();
    const second = service.createVerifyToken();

    expect(first.token).not.toBe(second.token);
    expect(first.hash).toBe(service.hashVerifyToken(first.token));
    expect(first.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 48 * 60 * 60 * 1000,
    );
  });

  it('builds the frozen frontend verification and unsubscribe URLs', () => {
    expect(service.verifyUrl('a b')).toBe(
      'https://app.example.com/marketing/verify?token=a%20b',
    );
    const url = new URL(
      service.unsubscribeUrl('person@example.com', 'campaign'),
    );
    expect(url.pathname).toBe('/unsubscribe');
    expect(url.searchParams.get('email')).toBe('person@example.com');
    expect(url.searchParams.get('c')).toBe('campaign');
    expect(
      service.verifyUnsubscribeToken(
        'person@example.com',
        url.searchParams.get('token')!,
      ),
    ).toBe(true);
  });
});
