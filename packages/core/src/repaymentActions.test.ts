import { describe, expect, it } from 'vitest';
import type { Repayment, RepaymentEvent, RepaymentReversal } from './repayment';
import {
  actionItems,
  overrideEvidence,
  participantsOf,
  payerOptions,
  pendingBetween,
  receiverOptions,
  repaymentActions,
  reversalActions,
  reversalRequestState,
  type ActionContext,
} from './repaymentActions';
import { countsInBalances, effectiveStatusNote, eventLines, repaymentStateLabel, reversalStateLabel } from './repaymentView';
import type { TripDetails, TripMember } from './tripDetails';

// Fictional trip: Asha (admin), Ravi, Priya (members), Gita (guest), Kabir and Dev (two more admins).
const ASHA = 'm-asha', RAVI = 'm-ravi', PRIYA = 'm-priya', GITA = 'm-gita', KABIR = 'm-kabir', DEV = 'm-dev';
const U = { asha: 'u-asha', ravi: 'u-ravi', priya: 'u-priya', kabir: 'u-kabir', dev: 'u-dev' };
const member = (id: string, name: string, userId: string | null, role: 'admin' | 'member' = 'member'): TripMember => ({ id, userId, displayName: name, role, status: 'active', joinedAt: '2026-11-01T00:00:00Z', isGuest: userId === null });
const MEMBERS = [member(ASHA, 'Asha', U.asha, 'admin'), member(RAVI, 'Ravi', U.ravi), member(PRIYA, 'Priya', U.priya), member(GITA, 'Gita', null), member(KABIR, 'Kabir', U.kabir, 'admin'), member(DEV, 'Dev', U.dev, 'admin')];
const details = (status: 'active' | 'archived' = 'active', members: TripMember[] = MEMBERS): TripDetails =>
  ({ trip: { status } as never, members, admins: members.filter((m) => m.role === 'admin'), formerMembers: [], creatorName: null, lengthDays: 3 }) as TripDetails;
const as = (userId: string | null, status: 'active' | 'archived' = 'active', members?: TripMember[]): ActionContext => ({ details: details(status, members), userId });

const NOW = Date.parse('2026-12-20T12:00:00Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const repayment = (over: Partial<Repayment> = {}): Repayment => ({
  id: 'r1', tripId: 't', fromMemberId: RAVI, toMemberId: PRIYA, amountMinor: 50000, method: 'cash', note: null, status: 'pending', createdBy: RAVI, createdAt: iso(NOW - DAY),
  decidedBy: null, decidedAt: null, decisionNote: null, confirmationBasis: 'counterparty', version: 1, ...over,
});
const confirmed = (over: Partial<Repayment> = {}) => repayment({ status: 'confirmed', decidedBy: PRIYA, decidedAt: iso(NOW - DAY / 2), version: 2, ...over });
const reversal = (over: Partial<RepaymentReversal> = {}): RepaymentReversal => ({
  id: 'v1', tripId: 't', repaymentId: 'r1', status: 'requested', requestedBy: PRIYA, requestedFor: PRIYA, requestedAt: iso(NOW - 15 * DAY), reason: 'Only part arrived',
  overrideProposedBy: null, overrideCategory: null, overrideReason: null, overrideProposedAt: null, decidedBy: null, decidedAt: null, decisionNote: null, isOverride: false, ownerApplied: false, version: 1, ...over,
});
const remind = (id: number, reversalId: string, at: number, by = PRIYA): RepaymentEvent => ({ id, repaymentId: 'r1', reversalId, action: 'reversal.remind', fromStatus: 'requested', toStatus: 'requested', actorMemberId: by, representedMemberId: by, reason: null, actedAt: iso(at) });

describe('recording', () => {
  it('an ordinary member can record only their own payment', () => {
    expect(payerOptions(as(U.ravi))).toEqual([{ memberId: RAVI, proxy: false }]);
  });
  it('an admin can also record for a guest (R1), but not for another signed-in member', () => {
    expect(payerOptions(as(U.asha))).toEqual([{ memberId: ASHA, proxy: false }, { memberId: GITA, proxy: true }]);
  });
  it('nobody can record on an archived trip, and a stranger has no options', () => {
    expect(payerOptions(as(U.asha, 'archived'))).toEqual([]);
    expect(payerOptions(as('u-stranger'))).toEqual([]);
    expect(payerOptions(as(null))).toEqual([]);
  });
  it('the receiver can be anyone else, but an admin recording for a guest cannot be the receiver (R1)', () => {
    expect(receiverOptions(as(U.ravi), RAVI).sort()).toEqual([ASHA, DEV, GITA, KABIR, PRIYA].sort());
    expect(receiverOptions(as(U.asha), GITA)).not.toContain(ASHA);
    expect(receiverOptions(as(U.asha), GITA)).not.toContain(GITA);
    expect(receiverOptions(as(U.asha), GITA)).toContain(RAVI);
  });
});

describe('a pending repayment between two signed-in members (Ravi pays Priya)', () => {
  const r = repayment();
  it('only the receiver can confirm or reject', () => {
    expect(repaymentActions(as(U.priya), r).canDecide).toBe(true);
    for (const who of [U.ravi, U.asha, U.kabir]) expect(repaymentActions(as(who), r).canDecide).toBe(false);
  });
  it('nobody confirms their own outgoing payment', () => {
    expect(repaymentActions(as(U.ravi), r).canDecide).toBe(false);
  });
  it('the payer can cancel; an admin cannot cancel it (D5: no admin path between signed-in members)', () => {
    expect(repaymentActions(as(U.ravi), r).canCancel).toBe(true);
    expect(repaymentActions(as(U.asha), r).canCancel).toBe(false);
    expect(repaymentActions(as(U.kabir), r).canCancel).toBe(false);
  });
  it('the receiver cannot cancel (they reject)', () => {
    expect(repaymentActions(as(U.priya), r).canCancel).toBe(false);
  });
  it('an admin recorder cannot confirm their own payment on the receiver\'s behalf', () => {
    expect(repaymentActions(as(U.asha), repayment({ fromMemberId: RAVI, createdBy: ASHA })).canDecide).toBe(false);
  });
  it('confirmed, rejected and cancelled repayments offer no action', () => {
    for (const status of ['confirmed', 'rejected', 'cancelled'] as const) {
      const a = repaymentActions(as(U.priya), repayment({ status, decidedBy: PRIYA, decidedAt: iso(NOW) }));
      expect(a.canDecide || a.canCancel).toBe(false);
    }
  });
  it('someone who left cannot be acted on in the app', () => {
    const withoutPriya = MEMBERS.filter((m) => m.id !== PRIYA);
    expect(repaymentActions(as(U.asha, 'active', withoutPriya), r)).toEqual({ canDecide: false, decideForMemberId: null, canCancel: false, cancelForMemberId: null });
  });
});

describe('guest proxies (R1 to R3)', () => {
  it('R1: an admin who is not the receiver can cancel a pending repayment from a guest payer, acting for the guest', () => {
    const r = repayment({ fromMemberId: GITA, toMemberId: RAVI, createdBy: ASHA });
    const a = repaymentActions(as(U.kabir), r);
    expect(a.canCancel).toBe(true);
    expect(a.cancelForMemberId).toBe(GITA);
  });
  it('R1: the admin who is the receiver cannot cancel it', () => {
    const r = repayment({ fromMemberId: GITA, toMemberId: KABIR, createdBy: ASHA });
    expect(repaymentActions(as(U.kabir), r).canCancel).toBe(false);
  });
  it('R2: an admin who is neither payer nor recorder can confirm for a guest receiver, acting for the guest', () => {
    const r = repayment({ fromMemberId: RAVI, toMemberId: GITA, createdBy: RAVI });
    const a = repaymentActions(as(U.asha), r);
    expect(a.canDecide).toBe(true);
    expect(a.decideForMemberId).toBe(GITA);
  });
  it('R2: the recorder-admin cannot confirm their own recording, and an ordinary member cannot confirm for a guest', () => {
    expect(repaymentActions(as(U.asha), repayment({ fromMemberId: GITA, toMemberId: PRIYA, createdBy: ASHA })).canDecide).toBe(false);
    const r = repayment({ fromMemberId: RAVI, toMemberId: GITA, createdBy: ASHA });
    expect(repaymentActions(as(U.asha), r).canDecide).toBe(false); // Asha recorded it for Ravi
    expect(repaymentActions(as(U.priya), r).canDecide).toBe(false);
  });
  it('R2: the payer is never the one who confirms', () => {
    const r = repayment({ fromMemberId: ASHA, toMemberId: GITA, createdBy: ASHA });
    expect(repaymentActions(as(U.asha), r).canDecide).toBe(false);
    expect(repaymentActions(as(U.kabir), r).canDecide).toBe(true);
  });
});

describe('requesting a reversal', () => {
  it('either party of a confirmed repayment can ask, for themselves', () => {
    const r = confirmed();
    for (const who of [U.ravi, U.priya]) {
      const s = reversalRequestState(as(who), r, []);
      expect(s.can && s.options.map((o) => o.requestedFor)).toEqual([null]);
    }
  });
  it('third members and admins who are not parties of two signed-in members cannot', () => {
    const r = confirmed();
    expect(reversalRequestState(as(U.asha), r, [])).toEqual({ can: false, reason: 'not_a_party' });
    expect(reversalRequestState(as(U.kabir), r, [])).toEqual({ can: false, reason: 'not_a_party' });
  });
  it('R4a: an admin who took no part can ask on behalf of a guest party (the guest is the represented participant)', () => {
    const r = confirmed({ fromMemberId: GITA, toMemberId: RAVI, createdBy: ASHA, decidedBy: RAVI });
    const s = reversalRequestState(as(U.kabir), r, []);
    expect(s.can && s.options).toEqual([{ requestedFor: GITA, memberId: GITA }]);
  });
  it('R4a: the recorder admin cannot ask for the guest; the admin who confirmed for that SAME guest still can', () => {
    const r = confirmed({ fromMemberId: GITA, toMemberId: RAVI, createdBy: ASHA, decidedBy: RAVI });
    expect(reversalRequestState(as(U.asha), r, [])).toEqual({ can: false, reason: 'not_a_party' });
    const proxyConfirmed = confirmed({ fromMemberId: RAVI, toMemberId: GITA, createdBy: RAVI, decidedBy: KABIR });
    expect(reversalRequestState(as(U.kabir), proxyConfirmed, [])).toEqual({ can: true, options: [{ requestedFor: GITA, memberId: GITA }] });
  });
  it('migration #13: an admin who confirmed for the guest receiver cannot ask for the guest PAYER (no admin acts on both sides)', () => {
    const HARI = 'm-hari';
    const members = [...MEMBERS, member(HARI, 'Hari', null)];
    const r = confirmed({ fromMemberId: HARI, toMemberId: GITA, createdBy: DEV, decidedBy: KABIR });
    const s = reversalRequestState(as(U.kabir, 'active', members), r, []);
    expect(s.can && s.options).toEqual([{ requestedFor: GITA, memberId: GITA }]); // the side Kabir already represented, never Hari
    expect(reversalRequestState(as(U.dev, 'active', members), r, [])).toEqual({ can: false, reason: 'not_a_party' }); // the recorder
  });
  it('only a confirmed repayment, with no open or applied correction, on an active trip', () => {
    expect(reversalRequestState(as(U.ravi), repayment(), [])).toEqual({ can: false, reason: 'not_confirmed' });
    expect(reversalRequestState(as(U.ravi), confirmed(), [reversal({ status: 'requested' })])).toEqual({ can: false, reason: 'already_open' });
    expect(reversalRequestState(as(U.ravi), confirmed(), [reversal({ status: 'override_proposed' })])).toEqual({ can: false, reason: 'already_open' });
    expect(reversalRequestState(as(U.ravi), confirmed(), [reversal({ status: 'applied' })])).toEqual({ can: false, reason: 'already_applied' });
    expect(reversalRequestState(as(U.ravi, 'archived'), confirmed(), [])).toEqual({ can: false, reason: 'archived' });
  });
  it('a declined or withdrawn request does not block a new one', () => {
    for (const status of ['declined', 'withdrawn', 'override_refused'] as const) expect(reversalRequestState(as(U.ravi), confirmed(), [reversal({ status })]).can).toBe(true);
  });
});

describe('answering, withdrawing and reminding', () => {
  const r = confirmed(); // Ravi paid Priya; Priya asked for the correction
  const v = reversal();
  const act = (who: string | null, over: Partial<RepaymentReversal> = {}, events: RepaymentEvent[] = [], ctx = as(who)) => reversalActions(ctx, r, { ...v, ...over }, [{ ...v, ...over }], events, NOW);

  it('only the counterparty (Ravi) can acknowledge or decline; the requester cannot answer her own request', () => {
    expect(act(U.ravi).canRespond).toBe(true);
    expect(act(U.priya).canRespond).toBe(false);
    expect(act(U.asha).canRespond).toBe(false);
  });
  it('they can still answer while an override is proposed', () => {
    expect(act(U.ravi, { status: 'override_proposed', overrideProposedBy: KABIR }).canRespond).toBe(true);
  });
  it('only the requester can withdraw', () => {
    expect(act(U.priya).canWithdraw).toBe(true);
    expect(act(U.ravi).canWithdraw).toBe(false);
  });
  it('R4b: for a guest counterparty only an admin who is not a party, recorder or requester can answer, for the guest', () => {
    const guestRepayment = confirmed({ fromMemberId: GITA, toMemberId: PRIYA, createdBy: ASHA, decidedBy: PRIYA });
    const guestRequest = reversal({ requestedBy: PRIYA, requestedFor: PRIYA });
    const a = reversalActions(as(U.kabir), guestRepayment, guestRequest, [guestRequest], [], NOW);
    expect(a.canRespond).toBe(true);
    expect(a.respondForMemberId).toBe(GITA);
    expect(reversalActions(as(U.asha), guestRepayment, guestRequest, [guestRequest], [], NOW).canRespond).toBe(false); // the recorder
    expect(reversalActions(as(U.priya), guestRepayment, guestRequest, [guestRequest], [], NOW).canRespond).toBe(false); // the requester
    expect(reversalActions(as(U.ravi), guestRepayment, guestRequest, [guestRequest], [], NOW).canRespond).toBe(false); // an ordinary member
  });
  it('an admin acting for a guest requester is the authenticated actor, and the guest cannot answer their own request', () => {
    const gr = confirmed({ fromMemberId: GITA, toMemberId: RAVI, createdBy: ASHA, decidedBy: RAVI });
    const asked = reversal({ requestedBy: KABIR, requestedFor: GITA });
    expect(reversalActions(as(U.ravi), gr, asked, [asked], [], NOW).canRespond).toBe(true); // Ravi is the counterparty
    expect(reversalActions(as(U.kabir), gr, asked, [asked], [], NOW)).toMatchObject({ canRespond: false, canWithdraw: true, iAmRequester: true });
  });
  it('a reminder: only the requester, only while "requested", and not within 24 hours of the last one', () => {
    expect(act(U.priya).canRemind).toBe(true);
    expect(act(U.ravi).canRemind).toBe(false);
    expect(act(U.priya, { status: 'override_proposed', overrideProposedBy: KABIR }).canRemind).toBe(false);
    const recent = [remind(1, 'v1', NOW - 3_600_000)];
    const blocked = act(U.priya, {}, recent);
    expect(blocked.canRemind).toBe(false);
    expect(blocked.remindAgainAt).toBe(iso(NOW - 3_600_000 + DAY));
    expect(act(U.priya, {}, [remind(1, 'v1', NOW - DAY - 1000)]).canRemind).toBe(true);
  });
  it('no reminder on an archived trip', () => {
    expect(act(U.priya, {}, [], as(U.priya, 'archived')).canRemind).toBe(false);
  });
  it('a closed request offers nothing', () => {
    for (const status of ['applied', 'declined', 'withdrawn', 'override_refused'] as const) {
      const a = act(U.ravi, { status });
      expect(a.canRespond || a.canWithdraw || a.canRemind || a.canPropose || a.canDecideOverride).toBe(false);
    }
  });
});

describe('the admin override (14 days, two reminders, independence)', () => {
  const r = confirmed();
  const requestedAt = NOW - 15 * DAY;
  const v = reversal({ requestedAt: iso(requestedAt) });
  const goodReminders = [remind(1, 'v1', requestedAt + 8 * DAY), remind(2, 'v1', requestedAt + 9 * DAY + 1000)];
  const as2 = (who: string, over: Partial<RepaymentReversal> = {}, events: RepaymentEvent[] = goodReminders, nowMs = NOW) => reversalActions(as(who), r, { ...v, ...over }, [{ ...v, ...over }], events, nowMs);

  it('an independent admin can propose once 14 days and the reminders are met', () => {
    expect(as2(U.kabir)).toMatchObject({ canPropose: true, proposeBlocked: null });
  });
  it('before 14 days it is blocked as "wait"', () => {
    expect(as2(U.kabir, {}, goodReminders, requestedAt + 13 * DAY)).toMatchObject({ canPropose: false, proposeBlocked: 'wait' });
  });
  it('without two reminders it is blocked as "reminders"', () => {
    expect(as2(U.kabir, {}, [])).toMatchObject({ canPropose: false, proposeBlocked: 'reminders' });
    expect(as2(U.kabir, {}, [goodReminders[0]!])).toMatchObject({ proposeBlocked: 'reminders' });
  });
  it('a first reminder before day 7, or a second less than 24 hours later, does not count', () => {
    expect(as2(U.kabir, {}, [remind(1, 'v1', requestedAt + 6 * DAY), remind(2, 'v1', requestedAt + 9 * DAY)]).proposeBlocked).toBe('reminders');
    expect(as2(U.kabir, {}, [remind(1, 'v1', requestedAt + 8 * DAY), remind(2, 'v1', requestedAt + 8 * DAY + 3_600_000)]).proposeBlocked).toBe('reminders');
  });
  it('a participant admin cannot propose (the recorder, a party, the requester)', () => {
    // Asha recorded the payment, so she is a participant even though she is an admin
    const byAsha = reversalActions(as(U.asha), confirmed({ createdBy: ASHA }), v, [v], goodReminders, NOW);
    expect(byAsha.canPropose).toBe(false);
  });
  it('an override is not available for a guest counterparty (the proxy route applies instead)', () => {
    const gr = confirmed({ fromMemberId: GITA, toMemberId: PRIYA, createdBy: ASHA, decidedBy: PRIYA });
    const a = reversalActions(as(U.kabir), gr, v, [v], goodReminders, NOW);
    expect(a).toMatchObject({ canPropose: false, proposeBlocked: 'counterparty_guest' });
  });
  it('only a REQUESTED request can be proposed, and never on an archived trip', () => {
    expect(as2(U.kabir, { status: 'override_proposed', overrideProposedBy: DEV }).canPropose).toBe(false);
    expect(reversalActions(as(U.kabir, 'archived'), r, v, [v], goodReminders, NOW).canPropose).toBe(false);
  });
  it('the second independent admin can approve or refuse; the proposer and participants cannot', () => {
    const proposed = { status: 'override_proposed' as const, overrideProposedBy: KABIR, overrideCategory: 'counterparty_unresponsive' as const, overrideReason: 'Ravi has not answered in two weeks' };
    expect(as2(U.dev, proposed).canDecideOverride).toBe(true);
    expect(as2(U.kabir, proposed).canDecideOverride).toBe(false); // the proposer
    expect(as2(U.asha, { ...proposed, requestedBy: ASHA }).canDecideOverride).toBe(false); // took part as the requester
    expect(as2(U.ravi, proposed).canDecideOverride).toBe(false); // a party
  });
  it('approval is allowed on an archived trip (an already-open item can be resolved)', () => {
    const proposed = reversal({ requestedAt: iso(requestedAt), status: 'override_proposed', overrideProposedBy: KABIR });
    expect(reversalActions(as(U.dev, 'archived'), r, proposed, [proposed], goodReminders, NOW).canDecideOverride).toBe(true);
  });
  it('a single admin with nobody else independent: nobody can approve (the request simply stays open)', () => {
    const onlyKabir = MEMBERS.filter((m) => m.id !== DEV && m.id !== ASHA);
    const proposed = reversal({ requestedAt: iso(requestedAt), status: 'override_proposed', overrideProposedBy: KABIR });
    for (const who of [U.kabir, U.ravi, U.priya]) expect(reversalActions({ details: details('active', onlyKabir), userId: who }, r, proposed, [proposed], goodReminders, NOW).canDecideOverride).toBe(false);
  });
});

describe('override evidence', () => {
  const requestedAt = NOW - 20 * DAY;
  const v = reversal({ requestedAt: iso(requestedAt) });
  it('counts days and shows when each condition is met', () => {
    const ev = overrideEvidence(v, [remind(1, 'v1', requestedAt + 7 * DAY), remind(2, 'v1', requestedAt + 8 * DAY)], NOW);
    expect(ev).toMatchObject({ daysOpen: 20, waitMet: true, remindersMet: true, met: true });
    expect(ev.waitEndsAt).toBe(iso(requestedAt + 14 * DAY));
    expect(ev.firstReminderFrom).toBe(iso(requestedAt + 7 * DAY));
    expect(ev.nextReminderAt).toBe(iso(requestedAt + 9 * DAY));
  });
  it('only this request\'s reminders count', () => {
    expect(overrideEvidence(v, [remind(1, 'other', requestedAt + 7 * DAY), remind(2, 'other', requestedAt + 8 * DAY)], NOW).remindersMet).toBe(false);
  });
  it('an unreadable timestamp is never "met"', () => {
    expect(overrideEvidence(reversal({ requestedAt: 'nope' }), [], NOW).met).toBe(false);
  });
});

describe('participants', () => {
  it('include the payer, receiver, recorder, decider, requester, requested-for, responder and proposer', () => {
    const r = confirmed({ createdBy: ASHA, decidedBy: KABIR });
    const v = reversal({ requestedBy: DEV, requestedFor: GITA, decidedBy: RAVI, overrideProposedBy: DEV });
    expect([...participantsOf(r, [v])].sort()).toEqual([ASHA, DEV, GITA, KABIR, PRIYA, RAVI].sort());
  });
  it('also include everyone in the event history', () => {
    const e = remind(1, 'v1', NOW, KABIR);
    expect(participantsOf(confirmed(), [], [e]).has(KABIR)).toBe(true);
  });
});

describe('payments to confirm (the badge)', () => {
  const repayments = [
    repayment({ id: 'a', fromMemberId: RAVI, toMemberId: PRIYA, createdBy: RAVI, createdAt: iso(NOW - 3 * DAY) }), // Priya must decide
    repayment({ id: 'b', fromMemberId: PRIYA, toMemberId: RAVI, createdBy: PRIYA, createdAt: iso(NOW - 2 * DAY) }), // Priya waits for Ravi
    repayment({ id: 'c', fromMemberId: RAVI, toMemberId: KABIR, createdBy: RAVI }), // unrelated to Priya
    confirmed({ id: 'd', fromMemberId: RAVI, toMemberId: PRIYA }),
  ];
  it('counts only what the signed-in person can decide', () => {
    const items = actionItems(as(U.priya), repayments, []);
    expect(items.count).toBe(1);
    expect(items.toAnswer.map((i) => i.repaymentId)).toEqual(['a']);
  });
  it('lists the person\'s own pending payment as waiting for others, and does not count it', () => {
    const items = actionItems(as(U.priya), repayments, []);
    expect(items.waitingForOthers.map((i) => i.repaymentId)).toEqual(['b']);
  });
  it('does not count other people\'s pending payments', () => {
    expect(actionItems(as(U.asha), repayments, []).count).toBe(0);
    expect(actionItems(as(U.ravi), repayments, []).toAnswer.map((i) => i.repaymentId)).toEqual(['b']);
  });
  it('an admin sees a guest receiver\'s pending payment as theirs to decide only when eligible', () => {
    const forGuest = [repayment({ id: 'g', fromMemberId: RAVI, toMemberId: GITA, createdBy: RAVI })];
    expect(actionItems(as(U.asha), forGuest, []).count).toBe(1);
    expect(actionItems(as(U.asha), forGuest, []).toAnswer[0]!.forMemberId).toBe(GITA);
    expect(actionItems(as(U.priya), forGuest, []).count).toBe(0);
    expect(actionItems(as(U.ravi), forGuest, []).count).toBe(0);
  });
  it('counts an open correction waiting for the counterparty, and an override waiting for an independent admin', () => {
    const paid = [confirmed({ id: 'r1' })];
    const asked = [reversal({ status: 'requested' })];
    expect(actionItems(as(U.ravi), paid, asked).toAnswer.map((i) => i.kind)).toEqual(['answer_correction']);
    expect(actionItems(as(U.priya), paid, asked).count).toBe(0);
    expect(actionItems(as(U.priya), paid, asked).waitingForOthers.map((i) => i.kind)).toEqual(['my_correction_pending']);
    const proposed = [reversal({ status: 'override_proposed', overrideProposedBy: KABIR })];
    expect(actionItems(as(U.dev), paid, proposed).toAnswer.map((i) => i.kind)).toEqual(['decide_override']);
    expect(actionItems(as(U.kabir), paid, proposed).count).toBe(0);
  });
  it('closed items are never counted, and a signed-out or unknown person has none', () => {
    expect(actionItems(as(U.ravi), [confirmed()], [reversal({ status: 'declined' })]).count).toBe(0);
    expect(actionItems(as(null), repayments, []).count).toBe(0);
    expect(actionItems(as('u-nobody'), repayments, []).count).toBe(0);
  });
  it('the count drops when an item is answered', () => {
    const before = actionItems(as(U.priya), repayments, []).count;
    const answered = repayments.map((r) => (r.id === 'a' ? { ...r, status: 'confirmed' as const, decidedBy: PRIYA, decidedAt: iso(NOW) } : r));
    expect(before).toBe(1);
    expect(actionItems(as(U.priya), answered, []).count).toBe(0);
  });
});

describe('pending information beside a suggestion', () => {
  it('adds up pending payments between the same two people and ignores every other state and direction', () => {
    const list = [repayment({ id: '1', amountMinor: 100 }), repayment({ id: '2', amountMinor: 250 }), confirmed({ id: '3', amountMinor: 999 }), repayment({ id: '4', fromMemberId: PRIYA, toMemberId: RAVI, amountMinor: 7 })];
    expect(pendingBetween(list, RAVI, PRIYA)).toBe(350);
    expect(pendingBetween(list, PRIYA, RAVI)).toBe(7);
    expect(pendingBetween(list, ASHA, RAVI)).toBe(0);
  });
});

describe('wording', () => {
  const names: Record<string, string> = { [ASHA]: 'Asha', [GITA]: 'Gita', [KABIR]: 'Kabir', [RAVI]: 'Ravi', [PRIYA]: 'Priya' };
  const name = (id: string) => names[id] ?? 'Someone';
  it('has a label for each of the four repayment states and every correction state', () => {
    expect(['pending', 'confirmed', 'rejected', 'cancelled'].map((s) => repaymentStateLabel(s as never))).toEqual(['Pending', 'Confirmed', 'Rejected', 'Cancelled']);
    expect(['requested', 'override_proposed', 'applied', 'declined', 'withdrawn', 'override_refused'].map((s) => reversalStateLabel(s as never)).every((l) => l.length > 3)).toBe(true);
  });
  it('history lines name the actor and, for a proxy, the represented guest, oldest first', () => {
    const events: RepaymentEvent[] = [
      { id: 2, repaymentId: 'r1', reversalId: null, action: 'repayment.confirm', fromStatus: 'pending', toStatus: 'confirmed', actorMemberId: KABIR, representedMemberId: GITA, reason: null, actedAt: iso(NOW) },
      { id: 1, repaymentId: 'r1', reversalId: null, action: 'repayment.create', fromStatus: null, toStatus: 'pending', actorMemberId: RAVI, representedMemberId: RAVI, reason: null, actedAt: iso(NOW - DAY) },
    ];
    const lines = eventLines(events, name);
    expect(lines.map((l) => l.text)).toEqual(['Ravi recorded the payment', 'Kabir confirmed the payment']);
    expect(lines.map((l) => l.onBehalfOf)).toEqual([null, 'Gita']);
  });
  it('invents nothing: a reversal apply has no actor sentence of its own', () => {
    const [line] = eventLines([{ id: 1, repaymentId: 'r1', reversalId: 'v1', action: 'reversal.apply', fromStatus: null, toStatus: 'applied', actorMemberId: RAVI, representedMemberId: RAVI, reason: null, actedAt: iso(NOW) }], name);
    expect(line!.text).toMatch(/^The correction was applied/);
    expect(line!.text).not.toMatch(/Ravi/);
  });
  it('a confirmed payment counts in the balances unless a correction was applied', () => {
    expect(countsInBalances(confirmed(), [])).toBe(true);
    expect(countsInBalances(confirmed(), [reversal({ status: 'requested' })])).toBe(true);
    expect(countsInBalances(confirmed(), [reversal({ status: 'applied' })])).toBe(false);
    for (const status of ['pending', 'rejected', 'cancelled'] as const) expect(countsInBalances(repayment({ status, decidedBy: PRIYA, decidedAt: iso(NOW) }), [])).toBe(false);
  });
  it('says plainly when a correction is open or applied', () => {
    expect(effectiveStatusNote(confirmed(), [reversal({ status: 'requested' })])).toMatch(/counts until/);
    expect(effectiveStatusNote(confirmed(), [reversal({ status: 'applied' })])).toMatch(/no longer counts/);
    expect(effectiveStatusNote(confirmed(), [])).toBeNull();
    expect(effectiveStatusNote(repayment(), [])).toBeNull();
  });
});
