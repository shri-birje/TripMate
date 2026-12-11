# Key engineering decisions

| Decision | Why | Trade-off |
|---|---|---|
| One Expo / React Native Web codebase for Android, iOS and web | one design system and one set of business rules; no drift between platforms | web is not server-rendered; the public pages are a static single-page export |
| Business rules in Postgres, not in the client or a separate API | rules cannot be bypassed by a modified client; one transaction per change; row-level security as the safety net | logic lives in SQL and is tested on a real engine (PGlite) |
| Integer minor units everywhere; the same arithmetic in TypeScript and SQL, tested against shared vectors | exact sums, no rounding drift | currency list is enforced in the app and core, not by the database |
| Balances are derived from the ledger, never stored | edits, deletes and removals cannot leave a stale number | a read recomputes (bounded by per-trip limits and paging) |
| Per-trip row lock taken first by every writer | one serialisation order for joins, expenses, repayments, plan edits and deletion; no deadlocks between them | writes to one trip are sequential |
| Append-only history enforced by triggers (also for the table owner) | an audit trail that cannot be edited | a whole-trip delete needs a narrow cascade exemption |
| Idempotent writes by client-generated ids | a retried expense or repayment cannot be recorded twice | the client must generate ids |
| Invitations never add anyone; an administrator approves each request | a leaked link cannot expose a trip | one extra tap for the administrator |
| Repayments are recorded and confirmed, never executed | TripMate never holds or moves money | settling is outside the app |
| Polling every 30 s instead of Realtime | no always-on connection or extra service; changes appear within about 30 s | not instant |
| Private Storage buckets with short signed links; images re-encoded on the device | no public URLs; small files | the re-encoding is not a server guarantee (see [PHOTO_STORAGE_SECURITY.md](PHOTO_STORAGE_SECURITY.md)) |
| Rate limits as `BEFORE INSERT` triggers in the database | the app calls Supabase directly, so no API middleware could protect it; counts only committed work | fixed windows; signed-out calls cannot be keyed to an account |
| Destination search from a bundled GeoNames dataset first, then Open-Meteo | works offline for states, countries and large cities; fewer third-party requests | the dataset is a snapshot (CC BY 4.0, see [PLACES_DATA.md](PLACES_DATA.md)) |
| Permanent deletion limited to never-shared trips, with six foreign keys relaxed to deferrable-initially-immediate | financial history of shared trips is never destroyed; ordinary writes keep per-statement checks | shared trips can only be archived |
| Free-tier friendly: no Redis, no paid services, no always-on server | the product runs on free plans | no point-in-time recovery; email needs custom SMTP before real users |
