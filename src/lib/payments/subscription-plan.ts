/** Annual Pro price already includes GST; do not add tax at checkout. */
export const DEFAULT_YEARLY_PRICE_INR = 5999;

export function isRetiredCoupon(code: string): boolean {
  return code.trim().toUpperCase() === 'FREEVIP';
}

/** One calendar year, clamping leap day to the last day of February. */
export function yearlySubscriptionExpiry(start: Date): Date {
  const expiry = new Date(start);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
  if (expiry.getUTCMonth() !== start.getUTCMonth()) expiry.setUTCDate(0);
  return expiry;
}
