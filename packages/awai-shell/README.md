# Awai Shell common host API v1 (Otehon)

`awai.shell.host.v1` is the application-facing contract. Tauri v3 is the native carrier; Web uses the same UI and local-state adapter. It is separate from Kotoba/Amu Native and does not replace the canonical `kotoba.app.client-runtime.v1` broker.

- `initialize()` verifies native protocol identity; never silently downgrade a detected native host to Web.
- `info()` returns app ID, runtime and explicit capabilities. Unsupported notification/sync/install operations stay false. `peerSnapshots` is true only when the native host explicitly advertises `awai.shell.peer.v1`; this indicates availability, not consent or automatic synchronization.
- `read()` returns `{schema, revision, data}`. Revision zero means no state; invalid stored bytes are preserved and refused.
- Saving, resetting and deleting follow [CONTRACT.md](CONTRACT.md) (generated from `contract.mts`): use `createSaver` of `save.js`, and run `conformance.mts` from the app's tests.
- `write({expectedRevision,data})` is bounded to 128KiB UTF-8, app-scoped, and serialized through Web Locks. Mismatched revisions fail with `state-conflict`; absent locks refuse writes. Browser/WebView user-state remains local.
- `legacyAgenda()` reads the preserved old Android snapshot; the UI must validate it and obtain an explicit local import choice. No automatic reset or merge.
- `projectAgenda(events)` updates only the app-private Android projection exposed through a signature-protected provider. It grants no account, network or installer capability.
- Other operations fail with `unsupported-operation`.

Native adapters never accept arbitrary paths, commands or URLs. API availability is not user approval. External operations remain empty in Yotei; any future service calls must use the exact pinned canonical operation broker and fresh endpoint/operation-specific consent. Tauri ACL is an additional host boundary, never a replacement for that approval.

Persistence scope is application ID plus WebView/browser origin. Web and Android do not implicitly share state. Backups preserve event IDs; imports merge only after confirmation, keep current entries on ID collision, enforce 200 events, and never erase the source. A failed HOME projection is reported separately from successful app-state storage.

## Desktop Worktrees native read v0.1.1

`info().capabilities.worktreesRead` reports whether the trusted host registered the current mount. `readWorktrees()` takes zero arguments and resolves to the native `WorktreePage` projection. `perform()` continues to reject unsupported operations.

The trusted Desktop host creates a `createWorktreesHost({confirmEachOperation})` controller and supplies the returned `mount(...)` facade when constructing `createHost`. The host loader verifies the descriptor, runtime and adapter bytes before registration. Registration compares their SHA-256 digests to the pinned candidate tuple and requires the descriptor and runtime to declare the exact `WORKTREES_READ` triple:

| Field | Value |
| --- | --- |
| `schema` | `awai.shell.worktrees.read.v0.1.1` |
| `operation` | `worktrees.read` |
| `binding` | `yataverse.worktrees.loopback.8788.v1` |

The host supplies the fixed native adapter with the same binding and a zero-argument `readWorktrees()` closure for the existing trusted IPC path. The native implementation owns the fixed query, credential custody, WebView ACL and bounded response. The common host forwards the resulting projection and exposes a generic error if the native adapter fails.

The confirmation bridge receives the fixed disclosure and an abort signal. It must obtain a fresh answer from the existing trusted `each-operation` UX. Authorization stays inside the host, expires after 30 seconds, and applies to one request on its current mount. A replacement mount or `close()` invalidates that mount. Keep the controller, confirmation bridge and native adapter in trusted code.

The table describes the common Awai Shell registration shape. Kotoba review covers the Desktop shipping descriptor schema, how the verified candidate is bound at the host loader, the bridge to the canonical confirmation UI, and the common tests before Itonami Desktop item 525 connects the production path. The synthetic IPC and query counters exercise Awai Shell routing. The [pinned native test](https://github.com/cloud-itonami/itonami-agent/blob/d4e7901cc6e68bfc36702f237ef0d1fc55302733/app/src-tauri/src/yataverse_worktrees.rs) is the separate source reference for real WebView ACL and native transport fixtures. Resident and Keychain acceptance require the integrated Desktop candidate.
