## ELI5
<!-- 2-3 plain-language sentences explaining what changes, why it matters, and who/what is affected. -->

## Problem & Linked Issue
- Problem:
- Linear Issue: `AWAI-XXXX` (parent: `AWAI-XXXX`)
- Bot Item: `#XXXX`

## Before / After
- Before:
- After:

## DesignDecision & OSDK Receipt
- `decisionId` / `inputsDigest` / selected option (if applicable):
- `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` receipt digest (`device-ops.mts` / `gates.mts`, if applicable):
- `dataEqualsAuthority: false` / `proposalOnly: true` / `grantsAuthority: false`

## Testing & Golden Journey
- Static ratchets (`node scripts/static-ratchets.mts --check`):
- Golden Journey v1 (`node tests/golden-journeys/awai-os-golden-journeys.mts --check`):
- Live Cuttlefish on `gad` (`awai-vm-android`): `unmeasured` (or run receipt / `ANDROID_SERIAL` summary)
- Awai VM CI status (`awai-vm/osdk-cicscd-toc`):
- Zero macOS GUI / Keychain / TCC verification used.

## Performance Contract
- N / 10N count deltas (OTA delta blocks/bytes ratio, WebView 157 IPC round-trips, boot probes, idle wake-ups):
- Unmeasured items (explicitly `unmeasured`; never coerce to `0` or `pass`):

## Risk & Rollback
- Expected failure modes and residual risks:
- Rollback plan (1 command or revert target PR):
- `requiresOwner`: `false` / `true` (reason; physical device OS flashing `adopt-p2-physical-device-ota-flash` is always `requiresOwner: true`)

## Handan Scope
- Linear: `AWAI-XXXX`
- Scope: `codex:AWAI-XXXX`
- Bot Item: `#XXXX`
