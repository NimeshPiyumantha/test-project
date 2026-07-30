import { Module } from '@nestjs/common';
import { FileStorageService } from './file-storage.service';
import { FilesController } from './api/files.controller';

/**
 * The files building block: the S3 storage service (write/read/delete) plus the
 * public streaming proxy. FileStorageService is exported so provider, user and
 * marketing modules inject it for uploads/deletes when they port.
 */
@Module({
  controllers: [FilesController],
  providers: [FileStorageService],
  exports: [FileStorageService],
})
export class FilesModule {}
