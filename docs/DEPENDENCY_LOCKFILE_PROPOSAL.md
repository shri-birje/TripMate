# Dependency installation: why `npm ci` fails, and the smallest correction (PROPOSAL, nothing applied)

Status: **APPROVED and APPLIED to the working-tree `package-lock.json` (uncommitted).** No manifest changed, no dependency version changed, the pending root TypeScript change is preserved in the working tree and is NOT part of the commit candidate. Verified with clean `npm ci` (not `--ignore-scripts`) in isolated copies. Commit candidate: `docs/lockfile-commit-candidate.patch`.

## What fails

A clean `npm ci` (the install a fresh checkout or a deployment would run) stops with:

```
npm error code EUSAGE
npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.
npm error Missing: @emnapi/core@2.0.0-beta.2 from lock file
npm error Missing: @emnapi/runtime@2.0.0-beta.2 from lock file
```

The project's existing `node_modules` works, so this goes unnoticed locally. A working `node_modules` is not proof that a fresh install succeeds.

## Findings (all reproduced in isolated scratch directories with no links to the real project)

| Question | Answer |
|---|---|
| Is the **committed** lock file inconsistent with its manifests? | **Yes.** `npm ci` fails on the committed files exactly as above. |
| Do the earlier **pending TypeScript changes** contribute? | **No.** The committed state and the working-tree state (root `typescript` `^5.7.0` to `~6.0.3`, which aligns the root with what `apps/app` already used) fail identically. |
| What is the cause? | `vite` 8 uses `rolldown`, whose **optional** WebAssembly binding `@rolldown/binding-wasm32-wasi` requires `@emnapi/core` and `@emnapi/runtime` at exactly `2.0.0-beta.2` (and `@napi-rs/wasm-runtime` lists them as peers). The lock file records the binding and `@emnapi/wasi-threads` but **not** `@emnapi/core` or `@emnapi/runtime`. This is a known class of npm lock-file gap for optional, platform-specific packages (the lock was written on Windows, where that binding is not installed). |
| Does it matter on this machine? | Not for running, because the binding is optional and not used on Windows. It matters for `npm ci` on any machine, including CI and a deployment host. |

## Smallest correction

Let npm complete the lock file (`npm install --package-lock-only --ignore-scripts`). The result, checked in a scratch copy:

- **Adds exactly two entries:** `node_modules/@emnapi/core` and `node_modules/@emnapi/runtime`, both `2.0.0-beta.2`, `dev` and `optional`, with registry URLs and integrity hashes.
- **Flips a handful of `"peer": true` metadata flags** (about seven lines, no version changes).
- **Changes no manifest** and **no resolved version of any existing package.** Nothing is upgraded.
- About 53 changed lines in total.

Verification in isolation, for both the committed and the working-tree manifests: `npm ci --dry-run` passes, and a **real full `npm ci --ignore-scripts` succeeded** (582 packages), after which the core type-check passed and 789 of 790 core tests passed (the one failure reads the `supabase/migrations` folder, which the scratch copy did not contain).

The proposed lock files and patches are kept outside the project for review:
`C:\Users\shrib\AppData\Local\Temp\claude\3d5028af054f613e\7f93a113-6bc1-4edc-8aeb-83dac1e7d28c\scratchpad\lockfile-proposal\`
(`committed-lock.patch`, `working-tree-lock.patch`, and the two proposed `package-lock.json` files).

## Decision needed

1. Approve applying the lock-file completion (one commit, lock file only).
2. Separately decide the pending TypeScript change (`typescript ~6.0.3` at the root): it is coherent and removes a duplicate nested copy, but it is unrelated to this failure.

## Safety note

While investigating, no cleanup touched the project's real `node_modules`. The scratch directories contained four workspace links (junctions); each target was verified to be inside the scratch tree and each link was removed on its own before the directories were deleted.


## Verification results (clean installs in isolated folders)
| Baseline | Install | Type-check | Unit tests |
|---|---|---|---|
| Committed manifests + corrected lock (commit candidate) | normal `npm ci`: 583 packages, exit 0 | clean | core 732, app 459, API 17 (matches the committed code) |
| Working-tree manifests + corrected lock (what the owner has now) | normal `npm ci`: 582 packages, exit 0 | clean | core 790, app 470, API 17 |

Isolation: each copy was built from `git archive HEAD` or a file copy of the working tree (excluding `node_modules`), contains the full `supabase/migrations` folder, and was checked for links before any deletion. Four npm workspace links in each copy were verified to point inside the scratch folder, then removed one by one; the scratch folders were then deleted. The real project's `node_modules` was never touched.

## Exact lock-file change (commit candidate, from HEAD's lock)
- Adds `node_modules/@emnapi/core` 2.0.0-beta.2 and `node_modules/@emnapi/runtime` 2.0.0-beta.2 (dev, optional, with registry URLs and integrity hashes; core depends on `@emnapi/wasi-threads` 2.2.0, which the lock already had).
- Changes about 7 `"peer": true` flags that npm recomputes.
- No version, manifest or other dependency changes. Patch: `docs/lockfile-commit-candidate.patch` (53 changed lines).

## Working-tree lock (what is applied now)
The working-tree lock also keeps the owner's pending TypeScript change (`typescript ~6.0.3` at the root, and the nested `apps/app` copy removed). Its diff against the lock before this correction is 53 changed lines (the two new entries plus the `peer` flag changes); the backup is in the scratch `lockfile-proposal` folder.

## Deployment impact
A deployment or CI runner that runs `npm ci` against the committed lock fails today. After the commit candidate is committed, `npm ci` succeeds on a clean machine (verified above). No runtime code changes.

## Decision still open
The root `typescript ~6.0.3` change is separate. It is coherent with `apps/app` but is not needed for this fix. Keep it out of the commit unless you decide otherwise.
