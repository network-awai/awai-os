# Murakumo closed-route synthetic preflight

These tests exercise explicit model selection and failure handling for an isolated inference route. They run independently of the Murakumo Android apps.

- `broker.test.mjs` uses the pinned Kotoba client runtime. A fake DOM drives the real consent broker and a mocked fetch handles one fixed HTTPS loopback route without opening a socket.
- `ipc.rs` uses Tauri 3.0.0-alpha.6's `MockRuntime` and `get_ipc_response` to dispatch to a Rust command. It checks the Tauri config's IPC-only CSP, native argument validation, host-owned mock authorization and consent, and the Rust response classification.
- Cargo exposes only a test target, with the fixture code gated on debug assertions. Both fixtures live outside the shipping app crates and assets.

Run from the repository root:

```sh
node --test --test-timeout=8000 tests/murakumo-closed-route/broker.test.mjs
CARGO_TARGET_DIR="$PWD/.agent-output/murakumo-closed-route-target" \
  cargo test --locked --offline --manifest-path tests/murakumo-closed-route/Cargo.toml
```

The model IDs, loopback URL, auth and consent verdicts, response bodies, and error codes are synthetic. The tests count dispatches to distinguish pre-connect failure, explicit capacity refusal before execution, and an unknown execution outcome. They check that neither refusal nor uncertainty triggers a fallback or replay. Matching the top-level response `model` verifies the returned identifier. Backend identity and availability, actual WebView and TLS behavior, scoped authentication, and staging require independent verification.
