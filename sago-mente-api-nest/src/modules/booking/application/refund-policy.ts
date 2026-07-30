const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Tiered cancellation refund percentage based on how far the service date is
 * from `now`: >=30 days -> 100%, 15-29 days -> 50%, <15 days -> 0%.
 */
export function computeRefundTier(serviceDate: Date, now: Date = new Date()): number {
  const days = Math.floor((serviceDate.getTime() - now.getTime()) / MS_PER_DAY);
  if (days >= 30) return 100;
  if (days >= 15) return 50;
  return 0;
}

export function isNoRefundCancellationWindow(serviceDate: Date, now: Date = new Date()): boolean {
  return computeRefundTier(serviceDate, now) <= 0;
}
