import type { StoredExpense } from './expense';
import type { Repayment } from './repayment';
import type { Trip } from './trip';
import type { TripMember } from './tripDetails';

/**
 * "Download my data" (M8.1): everything TripMate holds about the signed-in person that THEY are entitled to see, as one JSON document.
 *
 * What it contains: their account details (name, email), their agreements, each trip they belong to, their own member
 * record, the SHARED expenses of those trips (which every member already sees), THEIR OWN private expenses, THEIR OWN budget, and the
 * repayments they were a party to.
 * What it can NEVER contain, whatever it is given: another member's private expenses or personal budget, anyone's email address or account
 * identifier, other members' user ids, invitation tokens, or deleted expenses. Other people appear only by the display name the trip already
 * shows to its members. The filtering happens here, on top of the database's own access rules, so a bug upstream cannot widen the export.
 */
export const DATA_EXPORT_VERSION = 1;

export interface ExportTripInput {
  trip: Trip;
  /** The caller's own member row on this trip. */
  me: TripMember;
  members: readonly TripMember[];
  expenses: readonly StoredExpense[];
  repayments: readonly Repayment[];
  /** The caller's own personal budget for this trip (minor units), or null. */
  myBudgetMinor: number | null;
}

export interface DataExportInput {
  generatedAt: string;
  account: { email: string | null; displayName: string; upiId?: string | null; preferredCurrency?: string; hasProfilePhoto?: boolean };
  agreements: readonly { kind: string; version: string; acceptedAt: string }[];
  trips: readonly ExportTripInput[];
}

export function buildDataExport(input: DataExportInput) {
  return {
    format: 'tripmate-data-export',
    version: DATA_EXPORT_VERSION,
    generatedAt: input.generatedAt,
    note: 'Contains only data you are entitled to see. Other members’ private expenses and budgets are never included.',
    account: {
      email: input.account.email,
      displayName: input.account.displayName,
      upiId: input.account.upiId ?? null,
      preferredCurrency: input.account.preferredCurrency ?? null,
      hasProfilePhoto: input.account.hasProfilePhoto ?? false,
    },
    agreements: input.agreements.map((a) => ({ kind: a.kind, version: a.version, acceptedAt: a.acceptedAt })),
    trips: input.trips.map((t) => {
      const nameOf = new Map(t.members.map((m) => [m.id, m.displayName] as const));
      const name = (id: string) => nameOf.get(id) ?? 'Former member';
      const mine = (e: StoredExpense) => e.scope === 'personal' && e.createdBy === t.me.id;
      const visible = t.expenses.filter((e) => !e.deleted && (e.scope !== 'personal' || mine(e)));
      return {
        trip: {
          id: t.trip.id,
          name: t.trip.name,
          destination: t.trip.destination,
          startDate: t.trip.startDate,
          endDate: t.trip.endDate,
          currency: t.trip.currency,
          status: t.trip.status,
          budgetMinor: t.trip.budgetMinor,
        },
        myRole: t.me.role,
        myDisplayName: t.me.displayName,
        people: t.members.map((m) => ({ displayName: m.displayName, role: m.role, isGuest: m.isGuest })),
        myBudgetMinor: t.myBudgetMinor,
        sharedExpenses: visible
          .filter((e) => e.scope !== 'personal')
          .map((e) => ({
            title: e.title,
            amountMinor: e.amountMinor,
            spentOn: e.spentOn,
            categoryId: e.categoryId,
            notes: e.notes,
            paidBy: e.payers.map((p) => ({ name: name(p.memberId), paidMinor: p.paidMinor })),
            shares: e.shares.map((s) => ({ name: name(s.memberId), shareMinor: s.shareMinor })),
          })),
        myPrivateExpenses: visible
          .filter(mine)
          .map((e) => ({ title: e.title, amountMinor: e.amountMinor, spentOn: e.spentOn, categoryId: e.categoryId, notes: e.notes })),
        myRepayments: t.repayments
          .filter((r) => r.fromMemberId === t.me.id || r.toMemberId === t.me.id)
          .map((r) => ({ from: name(r.fromMemberId), to: name(r.toMemberId), amountMinor: r.amountMinor, method: r.method, note: r.note, status: r.status, recordedAt: r.createdAt, confirmationBasis: r.confirmationBasis })),
      };
    }),
  };
}

export type DataExport = ReturnType<typeof buildDataExport>;
