import { FileStorageService, isSafeStoredName } from './file-storage.service';

function svc(overrides: Record<string, unknown> = {}) {
  const defaults: Record<string, unknown> = {
    AWS_REGION: 'ap-south-1',
    AWS_S3_BUCKET: 'sago-bucket',
    AWS_S3_KEY_PREFIX: 'uploads',
    AWS_S3_PUBLIC_URL: '',
    ...overrides,
  };
  const config = { get: (k: string) => defaults[k] } as never;
  return new FileStorageService(config);
}

describe('isSafeStoredName', () => {
  it('accepts nested per-user keys and legacy flat names', () => {
    expect(isSafeStoredName('users/abc/documents/uuid.pdf')).toBe(true);
    expect(isSafeStoredName('uuid.jpg')).toBe(true);
  });

  it('rejects traversal, absolute, doubled-slash, backslash, empty, oversized', () => {
    expect(isSafeStoredName('../secret')).toBe(false);
    expect(isSafeStoredName('/abs/path')).toBe(false);
    expect(isSafeStoredName('a//b')).toBe(false);
    expect(isSafeStoredName('a\\b')).toBe(false);
    expect(isSafeStoredName('trailing/')).toBe(false);
    expect(isSafeStoredName('')).toBe(false);
    expect(isSafeStoredName('x'.repeat(513))).toBe(false);
  });
});

describe('FileStorageService key handling', () => {
  it('objectKey prepends the keyPrefix, storedNameFromKey strips it', () => {
    const s = svc();
    expect(s.objectKey('users/a/cv/x.pdf')).toBe('uploads/users/a/cv/x.pdf');
    expect(s.storedNameFromKey('uploads/users/a/cv/x.pdf')).toBe(
      'users/a/cv/x.pdf',
    );
  });

  it('objectKey with an empty prefix is the identity', () => {
    const s = svc({ AWS_S3_KEY_PREFIX: '' });
    expect(s.objectKey('x.pdf')).toBe('x.pdf');
  });

  it('publicUrlForStoredName prefers the CDN base URL when set', () => {
    const s = svc({ AWS_S3_PUBLIC_URL: 'https://cdn.example.com' });
    expect(s.publicUrlForStoredName('public/img/x.png')).toBe(
      'https://cdn.example.com/uploads/public/img/x.png',
    );
  });

  it('publicUrlForStoredName falls back to the virtual-hosted S3 URL', () => {
    const s = svc();
    expect(s.publicUrlForStoredName('public/img/x.png')).toBe(
      'https://sago-bucket.s3.ap-south-1.amazonaws.com/uploads/public/img/x.png',
    );
  });

  it('us-east-1 uses the region-less host', () => {
    const s = svc({ AWS_REGION: 'us-east-1' });
    expect(s.publicUrlForStoredName('public/x.png')).toBe(
      'https://sago-bucket.s3.amazonaws.com/uploads/public/x.png',
    );
  });

  it('getObjectStream rejects an unsafe name with 400', async () => {
    await expect(svc().getObjectStream('../etc/passwd')).rejects.toMatchObject({
      statusCode: 400,
      message: 'Invalid file identifier',
    });
  });

  it('getObjectStream errors clearly when the bucket is unconfigured', async () => {
    await expect(
      svc({ AWS_S3_BUCKET: '' }).getObjectStream('users/a/x.pdf'),
    ).rejects.toMatchObject({ statusCode: 500 });
  });
});
