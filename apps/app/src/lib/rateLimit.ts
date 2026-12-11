/**
 * The server limits how fast one account can create things (migration #29: trips, invitations, join requests, expenses, repayments, polls, plan items,
 * photo uploads). A limit answers HTTP 429 (database code PT429, message "rate_limited"). The write did NOT happen, so trying again after a short wait is safe;
 * expenses and repayments are also idempotent by their id, so even a retry that raced cannot be recorded twice.
 */
export const RATE_LIMITED_MESSAGE = "You're doing that a lot. Please wait a minute and try again.";

export function isRateLimited(error: { code?: string | null; message?: string | null; status?: number | null } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'PT429' || error.status === 429 || /rate_limited/.test(error.message ?? '');
}
