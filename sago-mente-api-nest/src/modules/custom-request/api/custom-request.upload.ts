/**
 * Multipart upload handling for the custom-request routes, ported from the
 * shared Express middlewares
 *   - `sago-mente-backend/src/middlewares/upload.middleware.ts` (memoryStorage,
 *     fileFilter, per-mime + total size limits, magic-byte signature check)
 *   - `sago-mente-backend/src/middlewares/parse-multipart-json.middleware.ts`
 *     (the `body=<json>` + `attachments=<file>` convention).
 *
 * SEAM: sago-api has no shared multipart infrastructure yet, so this is kept
 * module-local. When a second module needs uploads, promote `attachmentsMulterOptions`
 * and `CustomRequestUploadInterceptor` into a shared `common/upload` building block.
 *
 * Wiring: the controller applies `FilesInterceptor('attachments', 10, attachmentsMulterOptions)`
 * (which populates `req.files` + text fields on `req.body`) FOLLOWED BY
 * `CustomRequestUploadInterceptor` (which validates the files and normalises the
 * multipart JSON body BEFORE the `ZodBodyPipe` runs). Interceptors run before
 * param pipes, so the pipe sees the normalised `req.body`.
 */
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { memoryStorage } from 'multer';
import type { Options as MulterOptions } from 'multer';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';

const MB = 1024 * 1024;
const MAX_TOTAL_UPLOAD_BYTES = 150 * MB;

// ── Allowed MIME types ────────────────────────────────────
const ALLOWED_IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MIME_DOC = 'application/msword';
const MIME_DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ALLOWED_DOCS = ['application/pdf', MIME_DOC, MIME_DOCX];
const ALLOWED_VIDEO = ['video/mp4', 'video/webm', 'video/quicktime'];
const ALL_ALLOWED = [...ALLOWED_IMAGES, ...ALLOWED_DOCS, ...ALLOWED_VIDEO];

const MAX_BYTES_BY_MIME: Record<string, number> = {
  'image/jpeg': 10 * MB,
  'image/png': 10 * MB,
  'image/webp': 10 * MB,
  'image/gif': 10 * MB,
  'application/pdf': 15 * MB,
  [MIME_DOC]: 15 * MB,
  [MIME_DOCX]: 15 * MB,
  'video/mp4': 100 * MB,
  'video/webm': 100 * MB,
  'video/quicktime': 100 * MB,
};

const fileFilter: NonNullable<MulterOptions['fileFilter']> = (_req, file, cb) => {
  if (ALL_ALLOWED.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new ApiException(400, `File type ${file.mimetype} is not allowed`));
  }
};

// ── Multer instance options (memoryStorage — buffers uploaded to S3) ──
// Mirrors `upload = multer({ storage, fileFilter, limits })` in the backend;
// the per-field maxCount (10) is supplied by `FilesInterceptor('attachments', 10)`.
export const attachmentsMulterOptions: MulterOptions = {
  storage: memoryStorage(),
  fileFilter,
  limits: {
    fileSize: 100 * MB,
    files: 15,
  },
};

// ── Magic-byte signature checks ───────────────────────────
function hasPrefix(buffer: Buffer, signature: number[]): boolean {
  return signature.every((byte, index) => buffer[index] === byte);
}

function isPdf(buffer: Buffer): boolean {
  return hasPrefix(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
}

function isGif(buffer: Buffer): boolean {
  return (
    buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    buffer.subarray(0, 6).toString('ascii') === 'GIF89a'
  );
}

function isWebp(buffer: Buffer): boolean {
  return (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isMp4Like(buffer: Buffer): boolean {
  return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
}

function isWebm(buffer: Buffer): boolean {
  return hasPrefix(buffer, [0x1a, 0x45, 0xdf, 0xa3]);
}

interface UploadedFile {
  fieldname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

function bufferMatchesMime(file: UploadedFile): boolean {
  const { buffer, mimetype } = file;

  switch (mimetype) {
    case 'image/jpeg':
      return hasPrefix(buffer, [0xff, 0xd8, 0xff]);
    case 'image/png':
      return hasPrefix(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/gif':
      return isGif(buffer);
    case 'image/webp':
      return isWebp(buffer);
    case 'application/pdf':
      return isPdf(buffer);
    case MIME_DOC:
      return hasPrefix(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case MIME_DOCX:
      return hasPrefix(buffer, [0x50, 0x4b, 0x03, 0x04]);
    case 'video/mp4':
    case 'video/quicktime':
      return isMp4Like(buffer);
    case 'video/webm':
      return isWebm(buffer);
    default:
      return false;
  }
}

function collectUploadedFiles(req: Request): UploadedFile[] {
  const anyReq = req as unknown as {
    file?: UploadedFile;
    files?: UploadedFile[] | Record<string, UploadedFile[]>;
  };
  if (anyReq.file) return [anyReq.file];
  if (Array.isArray(anyReq.files)) return anyReq.files;
  if (!anyReq.files) return [];
  return Object.values(anyReq.files).flat();
}

@Injectable()
export class CustomRequestUploadInterceptor implements NestInterceptor {
  private readonly enforceFileSignatures: boolean;

  constructor(config: ConfigService<Env, true>) {
    this.enforceFileSignatures =
      config.get('NODE_ENV', { infer: true }) !== 'test';
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    this.validateUploadedFiles(req);
    this.parseMultipartJsonBody(req);
    return next.handle();
  }

  private validateUploadedFiles(req: Request): void {
    const files = collectUploadedFiles(req);

    let totalBytes = 0;
    for (const file of files) {
      totalBytes += file.size;

      const perFileLimit = MAX_BYTES_BY_MIME[file.mimetype];
      if (perFileLimit && file.size > perFileLimit) {
        throw new ApiException(
          413,
          `${file.fieldname} exceeds the ${Math.floor(perFileLimit / MB)} MB limit for ${file.mimetype}`,
        );
      }

      if (this.enforceFileSignatures && !bufferMatchesMime(file)) {
        throw new ApiException(
          400,
          `${file.fieldname} content does not match the declared file type`,
        );
      }
    }

    if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      throw new ApiException(
        413,
        'Combined upload size exceeds the 150 MB request limit',
      );
    }
  }

  private parseMultipartJsonBody(req: Request): void {
    const contentType = (req.headers['content-type'] ?? '') as string;
    if (!contentType.includes('multipart/form-data')) {
      return;
    }

    const raw = (req.body as { body?: unknown } | undefined)?.body;
    if (typeof raw !== 'string') {
      throw ApiException.badRequest(
        "Multipart request must include a 'body' field containing the JSON payload",
      );
    }

    try {
      req.body = JSON.parse(raw);
    } catch {
      throw ApiException.badRequest("'body' field is not valid JSON");
    }
  }
}
