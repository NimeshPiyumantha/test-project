/**
 * Ported from `sago-mente-backend/src/middlewares/upload.middleware.ts` — the
 * `upload` (multer memoryStorage) instance + `validateUploadedFiles` guard, the
 * two middlewares the `/admin/payout-requests/:id/complete` route chained before
 * the controller (`upload.single("transferReceipt")` → `validateUploadedFiles`).
 *
 * Split into:
 *   - `payoutReceiptUploadMulterOptions`: the multer config (memoryStorage,
 *     fileFilter, limits) — passed to Nest's `FileInterceptor('transferReceipt', …)`,
 *     mirroring `upload.single("transferReceipt")` on the Express route.
 *   - `ValidateUploadedFilesInterceptor`: the `validateUploadedFiles` body copied
 *     verbatim (per-file MIME size caps, magic-byte signature check, 150 MB total),
 *     wrapped as a Nest interceptor, registered AFTER FileInterceptor so it runs
 *     once multer has parsed the buffer but BEFORE the in-handler `validate` step
 *     — preserving the Express order (file errors surface before body-validation
 *     errors). NODE_ENV comes from ConfigService (never process.env).
 *
 * Kept module-local (a byte-for-byte copy of the shared upload middleware) so the
 * admin module has no cross-module coupling to another feature's upload port —
 * mirroring the proposal module's `proposal.upload.ts`.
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
// PDF plus Word (.doc/.docx) — the CV/document upload fields advertise these.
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

// ── multer options (the `upload` instance) ────────────────
// Keep multer's hard-stop aligned with the largest accepted file type.
export const payoutReceiptUploadMulterOptions: MulterOptions = {
  storage: memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (ALL_ALLOWED.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(ApiException.badRequest(`File type ${file.mimetype} is not allowed`));
    }
  },
  limits: {
    fileSize: 100 * MB,
    files: 15,
  },
};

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

function bufferMatchesMime(file: Express.Multer.File): boolean {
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
    // .doc — OLE2 compound-file magic.
    case MIME_DOC:
      return hasPrefix(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    // .docx — a ZIP container, so the ZIP local-file-header magic ("PK\x03\x04").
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

function collectUploadedFiles(req: Request): Express.Multer.File[] {
  if (req.file) {
    return [req.file];
  }

  if (Array.isArray(req.files)) {
    return req.files;
  }

  if (!req.files) {
    return [];
  }

  return Object.values(req.files).flat();
}

@Injectable()
export class ValidateUploadedFilesInterceptor implements NestInterceptor {
  private readonly enforceFileSignatures: boolean;

  constructor(config: ConfigService<Env, true>) {
    this.enforceFileSignatures = config.get('NODE_ENV', { infer: true }) !== 'test';
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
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

    return next.handle();
  }
}
