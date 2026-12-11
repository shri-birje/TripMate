# Photo storage security (profile photos and trip covers)

Both buckets (`avatars`, `trip-covers`) are **private**: no public URL, no anonymous access. Pictures are shown through signed links that expire in **15 minutes** (reduced from one hour in this release).

## What is a server guarantee and what is not

| Control | Where it is enforced | Server guarantee? |
|---|---|---|
| Bucket private, JPEG only (`allowed_mime_types`), size limit (avatars 512 KB, covers 1 MB) | Supabase Storage bucket settings | **Yes.** The mime type is the `Content-Type` the client declares; Storage does not inspect the bytes. |
| Who may upload, read, delete (own folder; active administrators of an active trip; members read) | Storage row-level policies (the profile-photos migration for avatars, #27 for covers) | **Yes** |
| Path shape (`<owner>/<uuid>.jpg`), no nesting, no other extension | Storage insert policy + `trips_cover_image_path_own_folder` constraint | **Yes** |
| Per-trip cover files (4), avatar folder (8), cover files per account (24), 20 uploads/hour | Storage policies (#27, #29) with a per-account advisory lock so simultaneous uploads cannot both pass | **Yes** |
| Real image content, dimensions, re-encoding, EXIF/GPS stripping | **The app**: the chosen photo is decoded, cropped and re-encoded to a fixed-size JPEG (256 px avatar, 1280×720 cover) with `expo-image-manipulator`, which drops EXIF/GPS and the original resolution | **No.** A modified client can upload any bytes up to the size limit. This is client-side validation, not a server guarantee. |
| Real content, dimensions, GPS data | The **validate-upload** Edge Function (`supabase/functions/validate-upload`, set up as in DEPLOYMENT.md step 7) reads each stored file after upload. It checks the JPEG structure (complete chain of segments, one 8-bit frame with 1 or 3 components, a scan, the end marker), dimensions, file size, and GPS in Exif and XMP. Anything else is removed and its pointer cleared, and the handler's own tests cover valid, invalid, repeated, replaced and failing cases. **Not** a block before Storage accepts the file; **does not** re-encode or strip other metadata | **Partly, once deployed.** Asynchronous: a short window exists between upload and removal, during which only a person who may already see that photo can fetch it. Pixel-level validity is not proven (no decoder) |
| Malformed images / decompression abuse | Phones decode only the re-encoded file; a hostile file uploaded by a modified client is stored but only ever *shown* to people who can already see that trip/profile, by their own image decoder | **Residual risk** (below) |

## Free-tier approach assessed

* **Server-side image validation** (checking the JPEG magic bytes, dimensions, stripping EXIF in the cloud) needs an Edge Function or a Storage webhook. Edge Functions are within the free tier (500k invocations/month) but add a processing step, a second upload path and a place where failures hide; ImageMagick-class decoding in a function is itself an attack surface. **Not implemented**: documented as the public-launch correction.
* **Signed-URL lifetime**: 15 minutes (900 s). A former member who already holds a link keeps access to that one picture for at most 15 minutes; they cannot mint new links (policies check active membership at signing time). Links are cached 12 minutes in memory (avatar links are also shared between components and cleared on sign-out). Re-signing cost is one request per picture per 12 minutes.
* **Former members**: read policies require an *active* membership at the moment a link is signed, so removal stops new links at once.
* **Archived trips**: members can still read the cover; uploads and deletes are refused (read-only).
* **Orphans and failed replacements**: a replacement uploads the new file, points the record at it, then deletes the old one. If the record update fails the new file is removed; if deleting the old file fails, an orphan remains. The client now sweeps leftovers in that folder after every successful change (`lib/storagePrune.ts`), and the server caps how many files a folder can hold (so orphans cannot grow without bound).
* **Concurrent uploads**: serialised per account by an advisory lock inside the policy check; the 4-per-trip cover rule is enforced the same way (#27 helper) so two administrators uploading at once cannot exceed it by more than the transaction window (tested by the sequential-order simulation in `trip-cover-photos.test.ts`; true simultaneity cannot be run in the single-connection test engine).
* **Account-wide storage ceiling**: avatars 8 × 512 KB = 4 MB; covers 24 × 1 MB = 24 MB; per account. Free tier Storage is 1 GB total.

## Residual risk and the public-launch correction

1. A modified client can store a non-JPEG or oversize-dimension file (up to 512 KB / 1 MB) in its own avatar folder or a trip it administers. Only people who may already see that picture will fetch it. Mitigation today: private buckets, size and mime limits, quotas, 15-minute links. **Before public launch:** add server-side validation (Edge Function on upload that reads the first bytes, checks dimensions, re-encodes and deletes anything else) or move the upload through an Edge Function that re-encodes.
2. Orphaned files remain if the app is killed between upload and cleanup and never opens that screen again; they are bounded by the quotas above. A periodic server-side sweep (scheduled function) is a launch task.
3. EXIF stripping depends on the official app. A hand-made client could upload a photo with GPS data into its own folder; it is visible only to people entitled to see it.
