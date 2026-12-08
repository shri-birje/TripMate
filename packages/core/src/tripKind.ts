import type { TripDetails, TripMember } from './tripDetails';

/**
 * Which kind of trip this is, worked out from who is on it (never stored, never chosen):
 *   solo           exactly one member and no guests
 *   owner_managed  exactly one person with an account, plus at least one guest, and the trip has NEVER had a second account holder
 *   collaborative  a second account holder is or has ever been on the trip (the database keeps a permanent marker for "ever")
 * The experience follows the kind: solo trips hide settlement and repayments; owner-managed trips offer the owner's own settlement record;
 * collaborative trips keep the independently confirmed workflow exactly as it is.
 */
export type TripKind = 'solo' | 'owner_managed' | 'collaborative';

const hasAccount = (m: TripMember) => m.userId !== null && !m.isGuest;

export function tripKind(details: Pick<TripDetails, 'members'>, everCollaborative: boolean): TripKind {
  const accounts = details.members.filter(hasAccount).length;
  if (everCollaborative || accounts >= 2) return 'collaborative';
  return details.members.length <= 1 ? 'solo' : 'owner_managed';
}

export interface TripExperience {
  /** The Balances tab (who owes whom). */
  balances: boolean;
  /** The Repayments tab. */
  repayments: boolean;
}

export const tripExperience = (kind: TripKind): TripExperience => ({ balances: kind !== 'solo', repayments: kind !== 'solo' });

/**
 * A PREVIEW of who may record a settlement as the trip owner: the person is the only account holder, an admin, on an owner-managed trip that is
 * not archived. The database decides (migration #16); this only decides whether to offer the action.
 */
export function canOwnerAttest(details: Pick<TripDetails, 'members' | 'trip'>, userId: string | null, everCollaborative: boolean): boolean {
  if (userId === null || details.trip.status === 'archived') return false;
  if (tripKind(details, everCollaborative) !== 'owner_managed') return false;
  return details.members.some((m) => m.userId === userId && m.role === 'admin' && hasAccount(m));
}
