# Kiken-Saito real-device verification on Cuttlefish

codex:AWAI-4497 (Orca items 1289 and 1301). Every real-device verification run of the
Kiken-Saito gates checks the Cuttlefish preconditions first and stops when one
does not hold.

## Commands

Real-device run (the Cuttlefish on `gad`; adb serial `127.0.0.1:6520` there).
Name the precondition row of the instance; with more than one row the
preflight refuses to guess:

```
node scripts/ci/kiken-saito-delta-gate.mts --device 127.0.0.1:6520 --precondition cfv:awai-home-recovery-1273
node scripts/ci/kiken-saito-webview157-gate.mts --device 127.0.0.1:6520 --precondition cfv:awai-home-recovery-1273
node scripts/ci/sagi-bougyo-v2-gate.mts --device 127.0.0.1:6520 --precondition cfv:awai-home-recovery-1273
```

| Row | Instance |
| --- | --- |
| `cfv:awai-home-recovery-1273` | Cuttlefish instance 1, vsock CID 43 |
| `cfv:awai-home-fresh-1302` | Cuttlefish instance 2 on its own blank userdata, vsock CID 44 (item 1302) |

The preflight alone, printing its JSON result (exit 0 pass, 1 violation, 2 usage):

```
node scripts/ci/kiken-saito-device-preflight.mts --device 127.0.0.1:6520 --precondition cfv:awai-home-recovery-1273
```

Offline unit tests (CI, `.awai/ci.json`) pass `--offline`. A gate run without
`--device` or `--offline` is refused, so the preflight is never skipped
silently.

| Flag | Meaning |
| --- | --- |
| `--device <serial>` | adb serial of the Cuttlefish instance |
| `--apk-commit <sha>` | optional cross-check: must agree with the commit recorded in the installed APK; it never replaces that record |
| `--precondition <id>` | precondition row (needed once there is more than one) |
| `--package`, `--focus` | defaults `network.awai.home` and its `HomeActivity` |
| `--not-fresh-bootstrap` | the run does not verify a fresh-device bootstrap; the snapshot check is recorded as `waived`, not passed |

## What is checked

| Check | How | Required value from |
| --- | --- | --- |
| `adb-state` | `adb get-state` is `device`; otherwise every device check fails | — |
| `pin-configured` | `dumpsys lock_settings` user 0 `CredentialType` (`locksettings get-disabled` is recorded only; it prints `false` with no PIN) | `pinConfigured` |
| `user-zero-state` | `am get-started-user-state 0` | `userZeroState` |
| `adb-proxy-vsock-cid` | `getprop ro.boot.vsock_lights_cid` (crosvm `--vsock=cid=N`) | `adbProxyVsockCid` |
| `home-focused` | `dumpsys window` `mCurrentFocus` | — |
| `kiken-snapshot-absent` | `run-as <package> ls -d <path>`; unknown fails | `kikenSnapshotPath`, `kikenBootstrapRequiresAbsentSnapshot` |
| `kiken-apk-main-at-least` | the installed APK's `assets/build-identity.json` (`pm path`, `unzip -p`), then `git merge-base --is-ancestor <min> <commit>` | `kikenBootstrapRequiresApkMainAtLeast` |
| `kiken-reachable-host` | HTTPS `HEAD` from the host that runs the VM | `kikenBootstrapRequiresReachableHost` |
| `kiken-reachable-host-device` | `nc -z -w 10 <host> 443` inside the guest: DNS and a TCP connect from the device's own network, no data sent | `kikenBootstrapRequiresReachableHost` |

## The APK build record

`android/build.py` writes `assets/build-identity.json` into the Home APK
(item 1301): schema `awai.android.build-identity.v1`, the package, versionCode,
`sourceCommit` (`git rev-parse HEAD` of the checkout) and `sourceTreeClean`
(`git status --porcelain` is empty apart from the build's own output
directory). The preflight fails when the record is missing (an APK built before
item 1301), is for another package, or comes from a modified tree, because then
the commit does not describe the APK. Build the APK you verify from a clean
checkout of the commit you name.

All device commands are read-only. The preflight never flashes, wipes, unlocks,
enters a credential or deletes files, and its output holds no secrets, screen
content or personal data.

## Where the required values come from

The source of truth is the `CuttlefishVerificationPrecondition` rows in
`network-awai/network-awai-apex`
`ontology/domains/awai-vm-cuttlefish-verification.kotoba`. They are projected
into `docs/contracts/awai-vm-cuttlefish-verification-preconditions.json` with the
apex commit, the `.kotoba` SHA-256 and a digest of the rows. Do not edit the
projection by hand: the preflight refuses it when the digest does not match.

```
# regenerate from apex origin/main (reads a git ref; does not touch the apex working tree)
node scripts/ci/kiken-saito-device-preflight.mts --sync-precondition --apex <network-awai-apex checkout>
# compare the pinned projection with apex
node scripts/ci/kiken-saito-device-preflight.mts --check-precondition --apex <network-awai-apex checkout>
# the same comparison inside the unit tests
AWAI_APEX_DIR=<checkout> node --test android/tests/kiken-saito/kiken-saito-device-preflight.test.mts
```
