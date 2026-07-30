/**
 * Ported from files.controller.ts + files.routes.ts.
 * Route (frozen): GET /api/v1/files/*storedName — streams the object's bytes
 * (2xx) from the private S3 bucket so the frontend BFF proxy (which refuses to
 * follow upstream redirects) can serve private objects.
 *
 * PUBLIC — anonymous customers render service images while browsing; stored names
 * embed an unguessable UUID. `@Res()` is used so the raw bytes stream through
 * un-enveloped; a throw before the first write is still rendered by the global
 * exception filter (404 "File not found", 400 invalid name).
 */
import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator';
import { ApiException } from '../../../common/errors/api.exception';
import { FileStorageService } from '../file-storage.service';

@Controller('files')
export class FilesController {
  constructor(private readonly storage: FileStorageService) {}

  @Public()
  @Get('*storedName')
  async getFile(@Req() req: Request, @Res() res: Response): Promise<void> {
    // Express 5 wildcard params arrive as an array of decoded segments.
    const raw = (req.params as Record<string, unknown>).storedName;
    const storedName = Array.isArray(raw) ? raw.join('/') : String(raw ?? '');

    let stream;
    try {
      stream = await this.storage.getObjectStream(storedName);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      const code = (err as { Code?: string })?.Code;
      if (name === 'NoSuchKey' || name === 'NotFound' || code === 'NoSuchKey') {
        throw ApiException.notFound('File not found');
      }
      throw err;
    }

    const { body, contentType, contentLength, contentDisposition } = stream;
    if (contentType) res.setHeader('Content-Type', contentType);
    if (contentLength != null) {
      res.setHeader('Content-Length', String(contentLength));
    }
    if (contentDisposition) {
      res.setHeader('Content-Disposition', contentDisposition);
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    // These are deliberately embeddable assets — opt this one route out of the
    // helmet same-origin CORP default so <img> on the frontend origin can load them.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    body.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    body.pipe(res);
  }
}
