# `awai-device-ops` MCP Server & Agent Plugin (`AWAI-4581` / `AWAI-4143`)

Typed, zero-dependency Node 24 stdio MCP server (protocol `2025-11-25`) and portable Agent Plugin wrapping
`android/desktop/pc-ab-device/osdk/device-ops.mts` and `device-procedures.mts`.

## Guardrails

- **OSDK Only (`codex:device-ops-ontology`)**: zero raw `adb`/`ssh`/`kvm` shell wrappers.
- **Two-Phase (`VALIDATE_ONLY -> VALIDATE_AND_EXECUTE`)**: every state-changing tool rejects single-step execution, missing receipts, or mismatched digests.
- **Owner Gates**: `verify_agent_access_lease_window` and `enroll_controller` fail closed without explicit owner opt-in flags and `approvalRef`.
- **Green-Cross (`ADR-2608130100`) & Redaction (`ADR-0093`)**: zero plaintext secrets, private keys, `op://` URIs, or literal 6-digit pairing codes in responses; unauthenticated TCP `5555` stays disabled on `user/release-keys`.

## Discovery & Loading

| Client | Manifest / Path |
| --- | --- |
| Portable Agent Plugins 1.0 (`AWAI-4143`) | `plugin.json` + `mcp.json` + `tools-registry.json` + `skills/awai-device-ops/SKILL.md` |
| Claude Code / Orca | `.claude-plugin/plugin.json` (`--plugin-dir android/desktop/pc-ab-device/mcp`) |
| Itonami / Manimani Bots | Load `tools-registry.json` alongside `packages/itonami-mcp-app/apps.json`; bind stdio transport `node ${PLUGIN_ROOT}/server.mts` with `AWAI_FLEET_HISTORY` pointing at the operator journal |

Read-only resources exposed:
- `awai-device-ops://catalog/tools`
- `awai-device-ops://policy/decisions` (3 canonical `DesignDecision` digests under `design-default@2026-12-18.2`)
- `awai-device-ops://tools/<read_only_tool_name>`

## Shipping-Image Integration Wiring (RC `146+`)

Future RC builds (`146+`) bundle all three components without manual post-boot setup:

1. **`AwaiAgentAccess` v3 (`versionCode=3`, `versionName=1.2`)**:
   - Fixes `item:1328` `pairEndpointPresent=false` (`PairingSessionState.java` no longer wipes `mPairingPort` on duplicate or late `WIRELESS_STATUS_PAIRING_CODE`).
   - Adds dual-tier `EnrolledControllerPolicy.java` (`dango/caveat-wire-v1` metadata + fail-closed ephemeral revocation), `EscDoubleTapDetector.java`, `EscStopReceiver.java`, and hash-chained `LeaseAuditLedger.java`.
   - Applies both `frameworks-base-adb-ethernet.patch` and `frameworks-base-agent-access-overlay.patch` (promotes `OP_SYSTEM_ALERT_WINDOW` from `MODE_DEFAULT -> MODE_ALLOWED` only for privileged `system_ext` `network.awai.agentaccess`, respecting user revocation; zero new privileged permissions, `check-privapp` 0 violations).
   - Build and stage via OSDK `build-ops.mts`:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action apply-source-patches --param profile=agent-access --param srcRoot=<tree> --param checkOnly=1
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action source-build-overlay --param targets="AwaiAgentAccess privapp_allowlist_network.awai.agentaccess.xml hiddenapi_allowlist_network.awai.agentaccess.xml default-permissions_network.awai.agentaccess.xml"
```

2. **`network.itonami.app` (`AWAI-4477` + `AWAI-4581` `capabilities=137`)**:
   - Source: `apps/itonami/src-tauri/gen/android/app/src/main/java/network/itonami/app/ScreenNavigationService.kt` and `res/xml/screen_navigation.xml` (adds `flagRequestFilterKeyEvents` + `canRequestFilterKeyEvents="true"` to dispatch stop-only `Esc ×2` while passing single `Esc` untouched).
   - Replaces stale pre-4477 `v0.1.4` (`capabilities=0`) via publisher signing role `Awai Android Publisher — Murakumo IPC` and `android/desktop/mainline-standard-apps/stage-standard-apps.py` entry `"itonami"` (`PRODUCT/app/AwaiStandardItonami/AwaiStandardItonami.apk`), or `build-ops.mts` `stage-target-files` replacements.

3. **`role.HOME` migration check on upgraded devices**:
   - Fresh `/data` gets `network.awai.home` automatically (`launcher3-home-priority-fallback.patch`).
   - Upgraded units that retained `com.android.launcher3` in `roles.xml` are inspected and migrated via OSDK:

```sh
node android/desktop/pc-ab-device/osdk/device-procedures.mts function home-role --serial <host:port>
node android/desktop/pc-ab-device/osdk/device-procedures.mts validate --procedure migrate-home-role --serial <host:port> --device 7735hs-609cbf --issue AWAI-4581
```

## Verification

```sh
node android/desktop/pc-ab-device/osdk/device-ops.mts function enrolled-controllers --device 7735hs-609cbf
```

Run tests with `node --test server.test.mts` from this directory (also wired into `android/desktop/pc-ab-device/osdk/package.json` `pnpm test`).
