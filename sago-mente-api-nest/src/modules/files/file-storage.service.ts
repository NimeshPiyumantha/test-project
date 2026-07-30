/**
 * Ported from `sago-mente-backend/src/lib/file-storage.ts` + the read helpers of
 * `files.service.ts`. One injectable owns S3 for the whole app: private bucket,
 * per-owner key layout (`users/<ownerId>/<category>/<uuid>.<ext>`), the public
 * (`public/…`) namespace for inbox-reachable images, and the streaming read used
 * by the /files proxy.
 *
 * Seams: `appConfig.s3.*` → ConfigService, `logger` → Nest Logger. Multer is
 * decoupled — callers pass a minimal `UploadedFileInput` (the fields actually
 * used), so this service does not depend on multer's types.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { ApiException } from '../../common/errors/api.exception';
import type { Env } from '../../config/env.schema';

export const FILE_CATEGORIES = [
  'profile-photo',
  'cv',
  'video',
  'documents',
  'images',
] as const;
export type FileCategory = (typeof FILE_CATEGORIES)[number];

export interface StoreFileOptions {
  ownerId?: string;
  category?: FileCategory;
}

export interface UploadedFileInput {
  buffer?: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface IStoredFile {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}

export interface FileObjectStream {
  body: Readable;
  contentType?: string;
  contentLength?: number;
  contentDisposition?: string;
}

const OWNER_ROOT = 'users';
export const PUBLIC_ROOT = 'public';
const DEFAULT_TTL_SECONDS = 300;

/** Validate a persisted storedName (nested per-user or legacy flat), blocking
 *  traversal/absolute/empty segments. Pure — exported for reuse. */
export function isSafeStoredName(value: string): boolean {
  if (!value || value.length > 512) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  if (value.includes('\\') || value.includes('..') || value.includes('//')) {
    return false;
  }
  return /^[A-Za-z0-9._\-/]+$/.test(value);
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '');
}

function mimeTypeToExt(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'application/pdf': '.pdf',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
  };
  return map[mime] || '.bin';
}

function isInlineRenderableStoredName(storedName: string): boolean {
  return /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(storedName);
}

@Injectable()
export class FileStorageService {
  private readonly logger = new Logger(FileStorageService.name);
  private client: S3Client | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get region(): string {
    return this.config.get('AWS_REGION', { infer: true });
  }
  private get bucket(): string {
    return this.config.get('AWS_S3_BUCKET', { infer: true });
  }
  private get keyPrefix(): string {
    return this.config.get('AWS_S3_KEY_PREFIX', { infer: true });
  }
  private get publicBaseUrl(): string {
    return this.config.get('AWS_S3_PUBLIC_URL', { infer: true });
  }

  private s3(): S3Client {
    if (!this.client) this.client = new S3Client({ region: this.region });
    return this.client;
  }

  private ensureBucketConfigured(): void {
    if (!this.bucket) {
      throw new Error(
        'AWS S3 is not configured: set AWS_S3_BUCKET (and AWS_REGION) in the environment.',
      );
    }
  }

  /** Full S3 key from the persisted storedName (prepends the global keyPrefix). */
  objectKey(storedName: string): string {
    return this.keyPrefix ? `${this.keyPrefix}/${storedName}` : storedName;
  }

  /** Inverse of objectKey — strip the keyPrefix back off an S3 key. */
  storedNameFromKey(key: string): string {
    const prefix = this.keyPrefix;
    if (prefix && key.startsWith(`${prefix}/`)) return key.slice(prefix.length + 1);
    return key;
  }

  private buildStoredName(
    sourceName: string,
    mimeType: string,
    options: StoreFileOptions,
  ): string {
    const ext = path.extname(sourceName) || mimeTypeToExt(mimeType);
    const fileName = `${randomUUID()}${ext}`;
    const owner = options.ownerId ? sanitizeSegment(options.ownerId) : '';
    if (owner && options.category) {
      return `${OWNER_ROOT}/${owner}/${options.category}/${fileName}`;
    }
    return fileName;
  }

  private proxyPathForStoredName(storedName: string): string {
    const encoded = storedName.split('/').map(encodeURIComponent).join('/');
    return `/api/v1/files/${encoded}`;
  }

  publicUrlForStoredName(storedName: string): string {
    const key = this.objectKey(storedName)
      .split('/')
      .map(encodeURIComponent)
      .join('/');
    if (this.publicBaseUrl) return `${this.publicBaseUrl}/${key}`;
    this.ensureBucketConfigured();
    const host =
      this.region === 'us-east-1'
        ? `${this.bucket}.s3.amazonaws.com`
        : `${this.bucket}.s3.${this.region}.amazonaws.com`;
    return `https://${host}/${key}`;
  }

  private async uploadBuffer(
    key: string,
    body: Buffer,
    contentType: string,
    cacheControl = 'private, no-store, max-age=0',
  ): Promise<void> {
    this.ensureBucketConfigured();
    await this.s3().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ServerSideEncryption: 'AES256',
        CacheControl: cacheControl,
      }),
    );
  }

  async storeFileFromMulter(
    file: UploadedFileInput,
    options: StoreFileOptions = {},
  ): Promise<IStoredFile> {
    if (!file.buffer) {
      throw new Error(
        'Uploaded file has no buffer — use memoryStorage() for uploads destined for S3.',
      );
    }
    const storedName = this.buildStoredName(
      file.originalname,
      file.mimetype,
      options,
    );
    await this.uploadBuffer(this.objectKey(storedName), file.buffer, file.mimetype);
    return {
      originalName: file.originalname,
      storedName,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      url: this.proxyPathForStoredName(storedName),
      uploadedAt: new Date(),
    };
  }

  async storePublicImageFromMulter(
    file: UploadedFileInput,
    subdir: string,
  ): Promise<IStoredFile & { publicUrl: string }> {
    if (!file.buffer) {
      throw new Error(
        'Uploaded file has no buffer — use memoryStorage() for uploads destined for S3.',
      );
    }
    const ext = path.extname(file.originalname) || mimeTypeToExt(file.mimetype);
    const storedName = `${PUBLIC_ROOT}/${sanitizeSegment(subdir)}/${randomUUID()}${ext}`;
    await this.uploadBuffer(
      this.objectKey(storedName),
      file.buffer,
      file.mimetype,
      'public, max-age=31536000, immutable',
    );
    return {
      originalName: file.originalname,
      storedName,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      url: this.proxyPathForStoredName(storedName),
      uploadedAt: new Date(),
      publicUrl: this.publicUrlForStoredName(storedName),
    };
  }

  async storeFileFromBuffer(
    buffer: Buffer,
    originalName: string,
    mimeType: string,
    options: StoreFileOptions = {},
  ): Promise<IStoredFile> {
    const storedName = this.buildStoredName(originalName, mimeType, options);
    await this.uploadBuffer(this.objectKey(storedName), buffer, mimeType);
    return {
      originalName,
      storedName,
      mimeType,
      sizeBytes: buffer.length,
      url: this.proxyPathForStoredName(storedName),
      uploadedAt: new Date(),
    };
  }

  async deleteStoredFile(storedName: string): Promise<void> {
    if (!storedName || !this.bucket) return;
    const key = this.objectKey(storedName);
    try {
      await this.s3().send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      this.logger.log({ storedName, key }, 'File deleted from S3');
    } catch (err) {
      this.logger.warn({ err, storedName, key }, 'Failed to delete file from S3');
    }
  }

  /** Short-lived signed URL the browser can follow directly to S3. */
  async getSignedReadUrl(
    storedName: string,
    ttlSeconds = DEFAULT_TTL_SECONDS,
  ): Promise<string> {
    if (!isSafeStoredName(storedName)) {
      throw ApiException.badRequest('Invalid file identifier');
    }
    if (!this.bucket) throw ApiException.internal('File storage is not configured');
    return getSignedUrl(
      this.s3(),
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(storedName),
        ResponseCacheControl:
          'private, no-store, no-cache, must-revalidate, max-age=0',
        ResponseContentDisposition: isInlineRenderableStoredName(storedName)
          ? 'inline'
          : undefined,
      }),
      { expiresIn: ttlSeconds },
    );
  }

  /** Fetch an object's bytes for server-side streaming (works for private objects). */
  async getObjectStream(storedName: string): Promise<FileObjectStream> {
    if (!isSafeStoredName(storedName)) {
      throw ApiException.badRequest('Invalid file identifier');
    }
    if (!this.bucket) throw ApiException.internal('File storage is not configured');
    const res = await this.s3().send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(storedName),
      }),
    );
    return {
      body: res.Body as Readable,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      contentDisposition: isInlineRenderableStoredName(storedName)
        ? 'inline'
        : undefined,
    };
  }
}
