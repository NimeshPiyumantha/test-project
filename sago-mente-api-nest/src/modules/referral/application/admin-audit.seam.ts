/**
 * DOCUMENTED SEAM — the `admin` module is not ported yet.
 *
 * The backend referral controller calls `admin.service.logAdminAction(data)`,
 * whose entire body is `AuditLog.create(data)` — an insert into the `auditlogs`
 * collection (model `AuditLog`, timestamps). This seam reproduces that insert via
 * the injected connection so the admin audit trail keeps working, without
 * pulling in (or racing to register) the AuditLog model that the admin module
 * will own once ported.
 *
 * REPLACE-ME: once the admin module lands, delete this and call
 * AdminService.logAdminAction.
 */
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

const AUDIT_LOGS_COLLECTION = 'auditlogs';

export interface LogAdminActionData {
  adminId: string;
  adminEmail: string;
  action: string;
  module: string;
  targetId?: string;
  targetType?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}

@Injectable()
export class AdminAuditSeamService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async logAdminAction(data: LogAdminActionData): Promise<void> {
    const db = this.connection.db;
    if (!db) return;
    const now = new Date();
    await db.collection(AUDIT_LOGS_COLLECTION).insertOne({
      ...data,
      createdAt: now,
      updatedAt: now,
    });
  }
}
