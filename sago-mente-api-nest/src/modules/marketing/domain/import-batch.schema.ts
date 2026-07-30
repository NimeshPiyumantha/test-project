/**
 * Ported VERBATIM from `import-batch.model.ts`. Raw mongoose Schema.
 * Model name `ImportBatch` → collection `marketing_import_batches` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * One Excel/CSV contact import (spec §6.5).
 *
 * The row counters are incremented with atomic `$inc` as the import runs, NOT
 * recomputed at the end: this Mongo is a standalone server with no transactions,
 * so an import that dies halfway must still leave an accurate, non-lying report
 * of what actually landed.
 */

export enum ImportStatus {
  /** File parsed and validated; awaiting the operator's confirm. */
  PREVIEW = 'preview',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

export enum DuplicateStrategy {
  /** Keep the existing record untouched. */
  SKIP = 'skip',
  /** Overwrite existing fields with the imported values. */
  UPDATE = 'update',
}

/** A row rejected during validation, kept so the operator can fix and re-upload. */
export interface IImportRowError {
  row: number;
  email: string | null;
  reason: string;
}

export interface IImportBatch extends Document {
  fileName: string;
  status: ImportStatus;
  duplicateStrategy: DuplicateStrategy;

  totalRows: number;
  importedCount: number;
  updatedCount: number;
  duplicateCount: number;
  invalidCount: number;
  /** Rows skipped because the address is on the do-not-email list. */
  suppressedCount: number;
  failedCount: number;

  /**
   * Rejected rows. NOT named `errors` — Mongoose's Document base class already
   * has an `errors` property (ValidationError), and shadowing it breaks the type.
   */
  rowErrors: IImportRowError[];
  /** Parsed rows held between preview and confirm. Cleared once processed. */
  pendingRows: Record<string, unknown>[];

  createdBy: string;
  createdByName: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const importBatchSchema = new Schema<IImportBatch>(
  {
    fileName: { type: String, required: true },
    status: {
      type: String,
      enum: Object.values(ImportStatus),
      default: ImportStatus.PREVIEW,
      index: true,
    },
    duplicateStrategy: {
      type: String,
      enum: Object.values(DuplicateStrategy),
      default: DuplicateStrategy.SKIP,
    },

    totalRows: { type: Number, default: 0 },
    importedCount: { type: Number, default: 0 },
    updatedCount: { type: Number, default: 0 },
    duplicateCount: { type: Number, default: 0 },
    invalidCount: { type: Number, default: 0 },
    suppressedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },

    rowErrors: {
      type: [
        new Schema<IImportRowError>(
          {
            row: { type: Number, required: true },
            email: { type: String, default: null },
            reason: { type: String, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    pendingRows: { type: Schema.Types.Mixed, default: [] },

    createdBy: { type: String, required: true },
    createdByName: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'marketing_import_batches' },
);

export const IMPORT_BATCH_MODEL = 'ImportBatch';
export const ImportBatchSchema = importBatchSchema;
