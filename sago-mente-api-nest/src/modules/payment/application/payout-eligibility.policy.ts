/**
 * Ported VERBATIM from
 * `sago-mente-backend/src/modules/payment/policies/payout-eligibility.policy.ts`.
 * Pure policy class (no I/O) — the enum comparison targets come from the real
 * Payment schema.
 */
import {
  PaymentStatusEnum,
  PayoutStatus,
  RefundRequestStatus,
} from '../domain/payment.schema';

export enum EarningStatus {
  PENDING = 'pending',
  SETTLEMENT_HOLD = 'settlement_hold',
  DISPUTE_HOLD = 'dispute_hold',
  AVAILABLE = 'available',
  PROCESSING = 'processing',
  PAID = 'paid',
  HELD = 'held',
}

export enum IneligibilityReason {
  NOT_PAID_BY_CUSTOMER = 'NOT_PAID_BY_CUSTOMER',
  ACTIVE_DISPUTE = 'ACTIVE_DISPUTE',
  SETTLEMENT_PERIOD = 'SETTLEMENT_PERIOD',
  PAYOUT_ALREADY_REQUESTED = 'PAYOUT_ALREADY_REQUESTED',
  ALREADY_PAID = 'ALREADY_PAID',
  ALREADY_HELD = 'ALREADY_HELD',
  NOT_DELIVERED = 'NOT_DELIVERED',
}

export interface PayoutEvaluationContext {
  status: string;
  providerPayoutStatus: string;
  refundRequestStatus: string;
  settlementAvailableAt?: Date | null;
  payoutRequestId?: any;
}

export interface PayoutEvaluationResult {
  earningStatus: EarningStatus;
  eligible: boolean;
  reason?: IneligibilityReason;
}

export class PayoutEligibilityPolicy {
  /**
   * Temporary persistence adapter.
   * Exists solely to support MongoDB aggregation `$in` / `$nin` operators.
   * Future versions should replace this with a generic payout blocking mechanism
   * owned by the Case/Payment domain instead of checking refund status values.
   */
  static getActiveDisputeStatuses(): string[] {
    return [
      RefundRequestStatus.PENDING_PROVIDER,
      RefundRequestStatus.PENDING_ADMIN,
    ];
  }

  private static isDisputed(context: PayoutEvaluationContext): boolean {
    return this.getActiveDisputeStatuses().includes(context.refundRequestStatus);
  }

  /**
   * Central evaluation method deriving the full state (status, eligibility, reason).
   */
  static evaluate(
    context: PayoutEvaluationContext,
    now: Date,
  ): PayoutEvaluationResult {
    // Only PAID payments are considered
    if (context.status !== PaymentStatusEnum.PAID) {
      return {
        earningStatus: EarningStatus.HELD,
        eligible: false,
        reason: IneligibilityReason.NOT_PAID_BY_CUSTOMER,
      };
    }
    if (context.providerPayoutStatus === PayoutStatus.PAID) {
      return {
        earningStatus: EarningStatus.PAID,
        eligible: false,
        reason: IneligibilityReason.ALREADY_PAID,
      };
    }
    if (context.providerPayoutStatus === PayoutStatus.HELD) {
      return {
        earningStatus: EarningStatus.HELD,
        eligible: false,
        reason: IneligibilityReason.ALREADY_HELD,
      };
    }

    if (this.isDisputed(context)) {
      return {
        earningStatus: EarningStatus.DISPUTE_HOLD,
        eligible: false,
        reason: IneligibilityReason.ACTIVE_DISPUTE,
      };
    }

    if (!context.settlementAvailableAt) {
      return {
        earningStatus: EarningStatus.PENDING,
        eligible: false,
        reason: IneligibilityReason.NOT_DELIVERED,
      };
    }

    if (context.settlementAvailableAt > now) {
      return {
        earningStatus: EarningStatus.SETTLEMENT_HOLD,
        eligible: false,
        reason: IneligibilityReason.SETTLEMENT_PERIOD,
      };
    }

    if (context.payoutRequestId) {
      return {
        earningStatus: EarningStatus.PROCESSING,
        eligible: false,
        reason: IneligibilityReason.PAYOUT_ALREADY_REQUESTED,
      };
    }

    return { earningStatus: EarningStatus.AVAILABLE, eligible: true };
  }

  static isEligibleForPayout(
    context: PayoutEvaluationContext,
    now: Date,
  ): boolean {
    return this.evaluate(context, now).eligible;
  }

  static getEarningStatus(
    context: PayoutEvaluationContext,
    now: Date,
  ): EarningStatus {
    return this.evaluate(context, now).earningStatus;
  }
}
