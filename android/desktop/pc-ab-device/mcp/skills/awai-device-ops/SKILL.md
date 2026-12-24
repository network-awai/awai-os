---
name: awai-device-ops
description: Operate shipping Awai OS devices (user/release-keys) strictly through OSDK Actions and Functions exposed by the awai-device-ops MCP server (AWAI-4581 / AWAI-4143). Enforces VALIDATE_ONLY -> VALIDATE_AND_EXECUTE, ADR-0093 redaction, dango enrolled-controller separation, and zero unauthenticated TCP 5555.
---

# Awai Device Ops Skill (`AWAI-4581` / `AWAI-4143`)

## Non-Negotiable Rules

1. **OSDK Only (`codex:device-ops-ontology`)**: Use only `awai-device-ops` MCP tools (which wrap `device-ops.mts` and `device-procedures.mts`). Never invoke ad-hoc `adb`, `ssh`, or `kvm` commands.
2. **Two-Phase Execution**: Every state-changing tool requires `mode: "validate"` (`VALIDATE_ONLY`) first, followed by `mode: "execute"` (`VALIDATE_AND_EXECUTE`) with the exact `runId`, 64-hex `receiptDigest`, and `approvalRef`.
3. **Owner Gates**: `verify_agent_access_lease_window` (`allowLeaseWindow: true`) and `enroll_controller` (`allowEnrollController: true`) require explicit owner approval reference on both validate and execute.
4. **Green-Cross (`ADR-2608130100`) & Redaction (`ADR-0093`)**:
   - Unauthenticated `adb tcpip 5555` stays disabled on `user/release-keys` shipping images.
   - Never log, persist, or echo literal 6-digit pairing codes, `op://` URIs, or private keys.
5. **Dual-Tier Controller Separation (`dango/caveat-wire-v1`)**:
   - Ephemeral 30-min `AgentLease` Stop / `Esc ×2` / expiry / reboot unpairs only non-enrolled keys when a valid enrolled controller remains paired, and fails closed to full wipe + `adb_wifi_enabled=0` when zero valid enrolled controllers remain.
   - Only `forget_enrolled_controller` or owner UI `Forget enrolled controllers` revokes enrolled controllers.

## Read-Only Diagnostic Tools

- `device_state`, `control_paths`, `adb_mdns`, `agent_access_state`, `screen_nav_state`, `platform_state`
- `updater_jobs`, `updater_diagnostics`, `updater_ui`, `boot_reports`, `audio_input_state`
- `ship_os_assess`, `home_role`, `enrolled_controllers`

## Two-Phase Action Tools

- Connectivity & readback: `adb_connect`, `readback_device`, `unlock_device`
- Updater: `install_updater_apk`, `uninstall_updater_update`, `updater_install`, `updater_reboot`
- Agent access & lease: `verify_agent_access_pairing`, `verify_agent_access_lease_window` (owner-gated), `grant_agent_access_overlay`
- Controller delegation: `enroll_controller` (owner-gated), `forget_enrolled_controller`
- Comet Q KVM: `comet_wake`, `comet_key`
- HOME role: `migrate_home_role`

## Example Two-Phase Call

```json
{
  "tool": "grant_agent_access_overlay",
  "arguments": { "mode": "validate", "serial": "<host:port>", "deviceId": "7735hs-609cbf", "issueKey": "AWAI-4581" }
}
```

Then pass the returned `runId` and `receipt` into `mode: "execute"` with `approvalRef`.
