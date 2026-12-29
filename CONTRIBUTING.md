# Contributing to Awai OS

Thank you for contributing to `network-awai/awai-os`. Please follow these standards so changes remain safe, deterministic, and easy to review.

## 1. Execution Plane & Scope
- All VMs target **Android OS (`Awai OS` / Android 17 Cuttlefish with WebView 157)** (`awai-vm-android`).
- Do **not** run macOS GUI, Keychain, or TCC verification for Awai OS workloads.
- Do **not** add or commit changes targeting external orgs or non-owned repositories.
- Respect `AWAI-4546`: keep wellbecoming boundaries non-comparative and opt-in.

## 2. Issue Linkage & PR Template
- Link every pull request to a Kotoba Labs Linear issue (e.g., `AWAI-XXXX`, parent if applicable) and/or a GitHub issue.
- Complete every section in [`.github/pull_request_template.md`](.github/pull_request_template.md), including `## ELI5`, `## Before / After`, `## DesignDecision & OSDK Receipt`, `## Performance Contract`, and `## Risk & Rollback`.
- **Honest measurement (`AWAI-18`)**: leave unverified live hardware, Cuttlefish, or wall-clock metrics explicitly marked `"unmeasured"`. Never coerce `unmeasured` or `unknown` values to `0` or `"pass"`.

## 3. AI-Assisted Contribution Disclosure
- Disclose AI assistance in the PR description (tool/tier used and which sections were generated or reviewed).
- Clearly distinguish deterministic unit/contract test results from `"unmeasured"` live VM or physical device checks.
- Keep deterministic safety gates mandatory regardless of model tier.

## 4. Contributor Credit
- Preserve `Co-Authored-By:` trailers when collaborating with humans or automated tooling.
- Acknowledge issue reporters and reviewers accurately in PR descriptions without exposing private contact data.

## 5. Automation Language & 7 Static Ratchets
- **Zero new `.sh` and zero new `.mjs` scripts** in `scripts/`, `ci/`, or `ontology/scripts/`. Write automation, contracts, and tests in typed TypeScript (`.mts`/`.ts`) or Rust with `pnpm` / `node`.
- All PRs must pass the 7 monotonic static ratchets (`contracts/ratchet-baseline.json`):
  1. `ratchet-zero-sh-mjs`
  2. `ratchet-no-broad-find-grep-du` (`AWAI-4545`: use scoped `fd`/`rg` or `git ls-files`, never broad `find`/`du`/`grep`)
  3. `ratchet-adr-0093-secrets-pii` (hard-deny secrets; no local paths, private IPs, or personal emails)
  4. `ratchet-sync-io-and-polling`
  5. `ratchet-max-file-lines` (default cap: 800 lines for new source files)
  6. `ratchet-unapproved-runtime-dep` (hard-deny Hermes dependencies per `KOTOBA-262`)
  7. `ratchet-unmeasured-not-zero`

## 6. Device Operations Mandate (`device-ops-ontology`)
- Every device debug step, command, snapshot restore, or OTA operation **must** go through [`android/desktop/pc-ab-device/osdk/device-ops-ontology.mts`](android/desktop/pc-ab-device/osdk/device-ops-ontology.mts) Actions (`VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` with matching receipt digest) and read-only Functions.
- Ad-hoc `adb`, `ssh`, KVM, or shell commands against devices or VMs fail closed and are prohibited.
- Any action that would remove the last available `ControlPath` must fail closed unless another fresh control path survives or a `HumanStep` restores control.

## 7. Owner-Gated Operations (`requiresOwner: true`)
The following operations remain strictly isolated as `requiresOwner: true` and are never executed autonomously by contributors or agents:
- **Physical device OS flashing** (`adopt-p2-physical-device-ota-flash`) — requires verified rollback slot, confirmed target device, explicit `HumanStep`, and owner approval.
- **Customer OTA feed promotion** (`deploy-feed-worker --customer-change true`).
- **Owner-vault signing keys** in 1Password (`release-2026-12`, UEFI keys) and private key material creation or rotation.

## 8. Local Verification Commands
Run checks through the OSDK gate runner (`gates.mts`):

```sh
node android/desktop/pc-ab-device/osdk/gates.mts ci static-ratchets
node android/desktop/pc-ab-device/osdk/gates.mts ci cuttlefish-snapshot-ota-contract
node android/desktop/pc-ab-device/osdk/gates.mts ci perf-awai-os-ota-webview-ipc
node android/desktop/pc-ab-device/osdk/gates.mts ci golden-journeys-v1
node android/desktop/pc-ab-device/osdk/maturity.mts osdk-coverage --check android/desktop/pc-ab-device/osdk/osdk-coverage-baseline.json
```

## 9. Security & Privacy (`ADR-0093`)
- Never commit private keys, tokens, pairing codes, raw device serial numbers (use SHA-256 only), local filesystem paths, private IPs, or personal data.
- Never modify or bind loopback port `8788`.
- Report security issues privately to the maintainers instead of opening a public issue or PR.
