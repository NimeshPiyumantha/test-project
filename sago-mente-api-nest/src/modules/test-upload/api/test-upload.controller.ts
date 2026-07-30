/**
 * Ported from `sago-mente-backend/src/modules/test-upload/test-upload.routes.ts`.
 *
 * Route (frozen):
 *   POST /api/v1/test/upload   @Public — multipart field `file`
 *     order: TestUploadGuard → FileInterceptor('file') → ValidateUploadedFilesInterceptor → handler
 *     (mirrors Express: guardTestUpload → upload.single('file') → validateUploadedFiles → postUpload)
 *
 * S3 smoke-test: uploads the buffer to S3 and returns the stored metadata (same
 * shape as other uploads). PUBLIC — the route carries its own X-Test-Upload-Secret
 * guard outside development, so it sits outside the auth guards.
 */
import {
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Public } from '../../../common/decorators/public.decorator';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import { FileStorageService } from '../../files/file-storage.service';
import { TestUploadGuard } from './test-upload.guard';
import {
  testUploadMulterOptions,
  ValidateUploadedFilesInterceptor,
} from './test-upload.upload';

@Controller('test')
export class TestUploadController {
  constructor(private readonly files: FileStorageService) {}

  /** multipart field name: `file` — returns S3 metadata (same shape as other uploads). */
  @Public()
  @Post('upload')
  @UseGuards(TestUploadGuard)
  @UseInterceptors(
    FileInterceptor('file', testUploadMulterOptions),
    ValidateUploadedFilesInterceptor,
  )
  async postUpload(@UploadedFile() file: Express.Multer.File | undefined) {
    if (!file) {
      throw ApiException.badRequest('No file provided (use form field name: file)');
    }
    const stored = await this.files.storeFileFromMulter(file);
    return ApiResponse.success(stored, 'File uploaded to S3');
  }
}
