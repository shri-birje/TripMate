# Permanent trip deletion

Archiving is the normal way to retire a trip. Permanent deletion exists for accidentally created, solo and test trips and is enforced entirely in the database (migration #30): `get_trip_deletion_eligibility(trip)` explains, `delete_trip(trip, confirm_name)` deletes. Both are `SECURITY DEFINER`, pinned `search_path`, `authenticated` only; nobody has a table-level DELETE right on `trips`.

## Who may delete, and when
All of these, re-checked inside the deleting transaction after taking the trip-row lock every writer takes first:

1. The caller **created** the trip, is an **active administrator**, and is the **only registered person the trip has ever had** (no collaboration marker, no other account in the member list in any status). Becoming sole administrator later never qualifies a collaborative trip.
2. The trip is **active** (an archived trip must be restored first).
3. Nothing is pending: no repayment awaiting a response, no open reversal or override, no join or claim request.
4. Every member balance is exactly zero (guests with settled repayments are fine; the settlement history is deleted with the trip).
5. A trip that contains data needs its exact name typed (checked on the server). 20 successful deletions per hour per account (the shared rate-limit counter; failed or refused attempts do not count).

Otherwise the app explains the reason and offers **Archive trip** where that is the right alternative.

## What happens
* One transaction deletes the trip and, by cascade, its members, invitations (and their Vault secrets), join requests, expenses with splits and history, repayments with events and reversals, budgets, and the plan (itinerary, packing, tasks, polls and votes). It rolls back completely on any failure.
* The append-only audit tables stay protected: their triggers allow deletion only as part of a whole-trip cascade.
* Six repayment-history foreign keys (`repayment_events_actor_fk`, `…_represented_fk`, `repayment_reversals_requested_by_fk`, `…_requested_for_fk`, `…_proposer_fk`, `…_decider_fk`) were made `DEFERRABLE INITIALLY IMMEDIATE`. Ordinary operations are checked exactly as before; only `delete_trip` defers those six by name and re-checks them before returning. `SET CONSTRAINTS ALL` is never used. The proposer and decider keys are only exercised by trips that used the two-administrator override flow and are covered by a manual check, not by the automated tests.
* **Cover photo:** Storage files cannot be removed from SQL, so `delete_trip` records the trip's exact cover paths for the deleting person; two narrow Storage policies let only that person remove exactly those paths; the app removes them after the commit and retries when Home opens. A record is cleared only once the file is gone, and pending records count toward the account's cover quota, so skipping the clean-up gains nothing.

## Not offered
No recycle bin, no scheduled deletion, no force-delete function. Test trips that are not eligible are archived, or removed only in an isolated development database.
