import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { TestUploadController } from './api/test-upload.controller';
import { TestUploadGuard } from './api/test-upload.guard';
import { ValidateUploadedFilesInterceptor } from './api/test-upload.upload';

/**
 * S3 smoke-test route: POST /api/v1/test/upload (multipart field `file`).
 * Imports FilesModule for FileStorageService (the S3 writer). The route guards
 * itself with TestUploadGuard (feature-flag + X-Test-Upload-Secret) so it stays
 * @Public. ValidateUploadedFilesInterceptor is provided so Nest can inject its
 * ConfigService dependency.
 */
@Module({
  imports: [FilesModule],
  controllers: [TestUploadController],
  providers: [TestUploadGuard, ValidateUploadedFilesInterceptor],
})
export class TestUploadModule {}
