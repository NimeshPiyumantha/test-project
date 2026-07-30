/**
 * Ported from `billing-history.service.ts` — only `createRecord` is needed by the
 * seeding slice (the read/summary methods come with the subscription controller
 * in a later slice).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  BILLING_HISTORY_MODEL,
  type BillingAction,
  type BillingHistoryDocument,
  type BillingStatus,
} from '../domain/billing-history.schema';

@Injectable()
export class BillingHistoryService {
  private readonly logger = new Logger(BillingHistoryService.name);

  constructor(
    @InjectModel(BILLING_HISTORY_MODEL)
    private readonly model: Model<BillingHistoryDocument>,
  ) {}

  async createRecord(data: {
    userId: string;
    subscriptionId: string;
    planSlug: string;
    planName: string;
    action: BillingAction;
    details: string;
    amount: number;
    currency?: string;
    status: BillingStatus;
    paymentMethod?: string | null;
    transactionId?: string | null;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<BillingHistoryDocument> {
    const record = await this.model.create({
      ...data,
      subscriptionId: new Types.ObjectId(data.subscriptionId),
      billingDate: new Date(),
    });
    this.logger.log(
      {
        userId: data.userId,
        action: data.action,
        amount: data.amount,
        status: data.status,
      },
      'Billing record created',
    );
    return record;
  }
}
