# tauri-plugin-awai-bridge (AWAI-4599)

Shared Tauri v3 plugin giving every Awai standard app one native journal store instead of thirteen copies. State lives in the app own app-local data dir as awai-bridge-state.json. On Android Tauri app_local_data_dir() resolves to ctx.filesDir, so the Rust store (app_local_data_dir/awai-bridge-state.json) and AwaiBridgeProvider (File(ctx.filesDir, "awai-bridge-state.json")) share exactly one canonical file; store.rs STATE_FILE is the same name, written atomically (.tmp plus rename) with monotonic revision CAS and a 128 KiB bound. Malformed JSON or a foreign schema is preserved byte-for-byte and writes are refused fail-closed.

## Commands

- bridge_read returns schema, revision and data (revision 0 when empty).
- bridge_write CAS-writes with expectedRevision and returns the new envelope, or a stable error code (state-conflict, data-too-large, unreadable-state).
- bridge_status advertises awai.bridge.v1 with egress off.

Commands accept no paths, URLs or shell arguments. No network egress, no secrets (ADR-0093).

## Android

AwaiBridgeProvider, authority appId + .bridge, exposes the same journal to same-signer callers. query returns the full journal plus revision and call(write) performs the CAS write. Access is guarded by signature-level manifest permissions and an explicit checkSignatures(callingUid, myUid) == SIGNATURE_MATCH check that throws SecurityException on any mismatch or shell caller. See docs/otehon/standard13-tauri-bridge-rollout-20261221.md for the 13-app checklist. Yotei AgendaProvider co-exists unchanged as a partial projection.

## JS side

packages/awai-shell/bridge.js createBridgeAdapter routes through these commands when the native host advertises awai.bridge.v1, falls back to pilot-local localStorage only on Web, and fails closed for a detected native host without the advertisement.
