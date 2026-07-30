import { ApiException } from '../../../common/errors/api.exception';
import { MarketingSettingsService } from './marketing-settings.service';

describe('MarketingSettingsService', () => {
  const configValues: Record<string, unknown> = {
    MARKETING_SES_ENABLED: 'false',
    MARKETING_FROM_EMAIL: 'env@example.com',
    MARKETING_FROM_NAME: 'SAGO Mente',
    MARKETING_REPLY_TO: '',
    MARKETING_SMTP_HOST: 'smtp.example.com',
    MARKETING_SMTP_PORT: 587,
    MARKETING_SMTP_SECURE: 'false',
    MARKETING_SMTP_USER: 'env-user',
    MARKETING_SMTP_PASS: 'env-pass',
    MARKETING_SES_REGION: 'us-east-1',
    MARKETING_SES_CONFIGURATION_SET: '',
  };
  const config = { get: jest.fn((key: string) => configValues[key]) };

  function service(model: Record<string, unknown>) {
    return new MarketingSettingsService(model as never, config as never);
  }

  it('never returns the SMTP password', async () => {
    const model = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          fromEmail: 'db@example.com',
          smtpPass: 'ciphertext',
          smtpUser: 'db-user',
        }),
      }),
    };
    const result = await service(model).getSettingsForAdmin();

    expect(result.smtpPassSet).toBe(true);
    expect(result).not.toHaveProperty('smtpPass');
  });

  it('preserves the existing encrypted password when the form submits blank', async () => {
    const findOne = jest
      .fn()
      .mockResolvedValueOnce({ smtpPass: 'existing-ciphertext' })
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          fromEmail: 'sender@example.com',
          smtpPass: 'existing-ciphertext',
        }),
      });
    const model = { findOne, findOneAndUpdate: jest.fn() };

    await service(model).saveSettings({
      transport: 'smtp',
      fromEmail: 'SENDER@EXAMPLE.COM',
      smtpHost: 'smtp.example.com',
      smtpUser: 'user',
      smtpPass: '',
      updatedBy: 'admin',
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { key: 'default' },
      expect.objectContaining({
        fromEmail: 'sender@example.com',
        smtpPass: 'existing-ciphertext',
      }),
      { upsert: true, new: true },
    );
  });

  it('requires complete SMTP credentials using the frozen messages', async () => {
    await expect(
      service({}).saveSettings({
        transport: 'smtp',
        fromEmail: 'sender@example.com',
        updatedBy: 'admin',
      }),
    ).rejects.toEqual(ApiException.badRequest('SMTP host is required'));
  });
});
