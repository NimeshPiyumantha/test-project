/**
 * Ported verbatim from `sago-mente-backend/src/modules/complaint/complaint.constants.ts`.
 * Enums now come from `./complaint.schema` (the ported model) instead of
 * `./complaint.model`.
 */
import {
  ComplaintCaseType,
  ComplaintCategory,
  ComplaintPartyRole,
} from './complaint.schema';

export const CASE_TYPE_BY_ROLE: Record<
  ComplaintPartyRole.USER | ComplaintPartyRole.PROVIDER,
  Record<'party' | 'account' | 'technical', ComplaintCaseType>
> = {
  [ComplaintPartyRole.USER]: {
    party: ComplaintCaseType.ISSUE_WITH_PROVIDER,
    account: ComplaintCaseType.ACCOUNT_BILLING,
    technical: ComplaintCaseType.TECHNICAL_SYSTEM,
  },
  [ComplaintPartyRole.PROVIDER]: {
    party: ComplaintCaseType.ISSUE_WITH_USER,
    account: ComplaintCaseType.ACCOUNT_BILLING,
    technical: ComplaintCaseType.TECHNICAL_SYSTEM,
  },
};

export const CASE_CATEGORY_OPTIONS: Record<
  ComplaintPartyRole.USER | ComplaintPartyRole.PROVIDER,
  Record<ComplaintCaseType, ComplaintCategory[]>
> = {
  [ComplaintPartyRole.USER]: {
    [ComplaintCaseType.ISSUE_WITH_PROVIDER]: [
      ComplaintCategory.SERVICE_QUALITY,
      ComplaintCategory.PROVIDER_NO_SHOW,
      ComplaintCategory.CANCELLATION_RESCHEDULE,
      ComplaintCategory.SERVICE_DELIVERY_DISPUTE,
      ComplaintCategory.INAPPROPRIATE_BEHAVIOUR,
      ComplaintCategory.COMMUNICATION_ISSUE,
      ComplaintCategory.REVIEW_RATING_DISPUTE,
      ComplaintCategory.FRAUD_SUSPICIOUS_ACTIVITY,
      ComplaintCategory.OTHER,
    ],
    [ComplaintCaseType.ISSUE_WITH_USER]: [],
    [ComplaintCaseType.ACCOUNT_BILLING]: [
      ComplaintCategory.PAYMENT_FAILED,
      ComplaintCategory.CHARGED_BOOKING_NOT_CONFIRMED,
      ComplaintCategory.REFUND_NOT_RECEIVED,
      ComplaintCategory.INCORRECT_CHARGE,
      ComplaintCategory.INVOICE_ISSUE,
      ComplaintCategory.ACCOUNT_ISSUE,
      ComplaintCategory.OTHER,
    ],
    [ComplaintCaseType.TECHNICAL_SYSTEM]: [
      ComplaintCategory.LOGIN_ISSUE,
      ComplaintCategory.BOOKING_ERROR,
      ComplaintCategory.PAYMENT_PAGE_ERROR,
      ComplaintCategory.NOTIFICATION_ISSUE,
      ComplaintCategory.PROFILE_ISSUE,
      ComplaintCategory.PAGE_NOT_LOADING,
      ComplaintCategory.SYSTEM_BUG,
      ComplaintCategory.OTHER,
    ],
  },
  [ComplaintPartyRole.PROVIDER]: {
    [ComplaintCaseType.ISSUE_WITH_PROVIDER]: [],
    [ComplaintCaseType.ISSUE_WITH_USER]: [
      ComplaintCategory.USER_NO_SHOW,
      ComplaintCategory.CANCELLATION_RESCHEDULE,
      ComplaintCategory.SERVICE_DELIVERY_DISPUTE,
      ComplaintCategory.INAPPROPRIATE_BEHAVIOUR,
      ComplaintCategory.COMMUNICATION_ISSUE,
      ComplaintCategory.REVIEW_RATING_DISPUTE,
      ComplaintCategory.FRAUD_SUSPICIOUS_ACTIVITY,
      ComplaintCategory.OTHER,
    ],
    [ComplaintCaseType.ACCOUNT_BILLING]: [
      ComplaintCategory.PAYOUT_NOT_RECEIVED,
      ComplaintCategory.INCORRECT_PAYOUT,
      ComplaintCategory.REFUND_ISSUE,
      ComplaintCategory.INVOICE_ISSUE,
      ComplaintCategory.PAYMENT_STATUS_ISSUE,
      ComplaintCategory.ACCOUNT_VERIFICATION_ISSUE,
      ComplaintCategory.PAYMENT_DETAILS_ISSUE,
      ComplaintCategory.OTHER,
    ],
    [ComplaintCaseType.TECHNICAL_SYSTEM]: [
      ComplaintCategory.LOGIN_ISSUE,
      ComplaintCategory.BOOKING_ERROR,
      ComplaintCategory.CALENDAR_ISSUE,
      ComplaintCategory.NOTIFICATION_ISSUE,
      ComplaintCategory.PROFILE_ISSUE,
      ComplaintCategory.SERVICE_LISTING_ISSUE,
      ComplaintCategory.PAGE_NOT_LOADING,
      ComplaintCategory.SYSTEM_BUG,
      ComplaintCategory.OTHER,
    ],
  },
};

export function isCategoryAllowedForCase(
  role: ComplaintPartyRole,
  caseType: ComplaintCaseType,
  category: ComplaintCategory,
): boolean {
  if (role !== ComplaintPartyRole.USER && role !== ComplaintPartyRole.PROVIDER)
    return false;
  return CASE_CATEGORY_OPTIONS[role][caseType].includes(category);
}
