# Kiken-Saito fresh bootstrap in strict mode on new userdata (item 1302)

codex:AWAI-4497, Orca item 1302. Recorded 2026-12-18. Evidence state: observed.

## Instance

- Cuttlefish on `gad`, instance 2 (`--base_instance_num=2`, `--vsock_guest_cid=44`),
  `--data_policy=always_create --blank_data_image_mb=8192`: a new 8 GiB userdata
  in the run's own instance directory. The system image directory was a set of
  symlinks to the shared images with no `userdata.img`, so the shared
  `userdata.img` was neither used nor written.
- Precondition row `cfv:awai-home-fresh-1302` (network-awai/network-awai-apex
  #500, merged as `ef271a1`). Same requirements as `cfv:awai-home-recovery-1273`
  except the vsock CID (44).
- The running `awai-home-recovery-1273` instance (CID 43) and another session's
  instance (CID 48) were left alone. Size and mtime of the shared images and of
  `/dev/shm/awai-recovery-1273` were identical before and after; only the
  recovery instance's own overlay mtime moved, because that VM is running.
- Launched with `assemble_cvd | run_cvd` directly. `cvd` refused because the
  host's instance database still names a group whose host tools directory is
  gone; that database is shared and was not edited.

## Steps and results

1. Installed `home-v1.apk` (sha256 `d61c40f77ac94b4f694667e8e5d80d5f57ef58248c876e968375efa621d66468`),
   built by `android/build.py --home-only` from a clean checkout of
   `aa6dd3fbecc0e8c58c8e16281d66a421f2ea6860` (PR #1229). Its build record, read
   on the device with `pm path` and `unzip -p`:
   `sourceCommit aa6dd3fb…`, `sourceTreeClean true`.
2. Before Home first ran: `run-as network.awai.home ls -d files/kiken-saito`
   reported `No such file or directory` (no `files` directory at all).
3. Held Home's network off in the guest
   (`cmd connectivity set-chain3-enabled true`,
   `set-package-networking-enabled false network.awai.home`), made Home the
   default home and brought it to the front. Home starts the Kiken-Saito pull
   as soon as it starts; this kept "Home focused" and "snapshot absent"
   observable together. The held pull logged
   `FETCH_FAILED:POINTER_FETCH_FAILED` and wrote nothing.
4. Strict preflight, no `--not-fresh-bootstrap`, no `--apk-commit`
   ([preflight-before-bootstrap.json](preflight-before-bootstrap.json)):
   `ok: true`, all 9 checks pass: adb-state, pin-configured (CredentialType
   NONE), user-zero-state RUNNING_UNLOCKED, adb-proxy-vsock-cid 44,
   home-focused, kiken-snapshot-absent, kiken-apk-main-at-least (commit from the
   APK's build record; `23ecad8f` is an ancestor), kiken-reachable-host (from
   the operator host) and kiken-reachable-host-device (DNS and TCP 443 from the
   guest). From `gad` itself `https://yataverse.com` also answered HTTP 200.
   The run used the row from the apex branch commit `98a2150`; its `.kotoba`
   SHA-256 and canonical CID equal those of the merged `ef271a1`.
5. Released the network (`set-package-networking-enabled true`,
   `set-chain3-enabled false`) and restarted Home. Within one pull:
   `kiken-saito pull APPLIED delta=delta-20261217-v1 active=8777556184f8 bootstrapped`.
6. Strict preflight again
   ([preflight-after-bootstrap.json](preflight-after-bootstrap.json)): fails
   only `kiken-snapshot-absent` (observed `present`), as it must after a
   bootstrap.

## Snapshot and CID readback

Pointer `https://yataverse.com/ontology/v2/kiken-saito/latest` at the time:
`deltaId delta-20261217-v1`, `publishedAt 2026-12-17T15:19:21.790Z`,
`storageBackend backblaze-b2`, `r2Used false`.

| Item | Pointer | On the device (`files/kiken-saito`) |
| --- | --- | --- |
| Base snapshot | `baseSnapshotSha256 f0aceab8b202b7a676643b0bf38b7d5f6f801f7183697a5bb37904046db0ddb0`, `baseSnapshotCid bafkreifgbtamd5nsuv3pqahz6mr3k7rs4xgimzow6e36quzhp5dolwwoxe` | `versions/f0aceab8….json`; file bytes sha256 `a60cc0c1f5b2a576f800f9f323b57e32e5cc8665d6f137e853277f46e5daceb9` = the CID's sha2-256 multihash |
| Delta | `deltaSha256 20107499679591a4515feb450f34352e36adbe44d2d3d1b188177cfce5af0fb0`, `deltaCid bafkreihnttvxbgizli3sasnchcq5dorwkuaa7kfufkyabjkx7q6tbzufpu` | `deltas/20107499….json`; file bytes sha256 `ed9ceb7099195a372049a238a1d1ba3655000fa8b42ab000a557fc3d30e6857d` = the CID's sha2-256 multihash |
| Target | `targetSnapshotSha256 8777556184f86d528ff0401635e8e664712020f99b6b29d82c1b4a0e6b611737` | `versions/8777556184f8….json` and `snapshot-v1.json`, byte-identical (file sha256 `cb2f86b245c0b501debb1f2859d60a538076a7371040d3b740fb50297ce09944`) |

The result matches the item 1280 observation on the recovery instance (base
`f0aceab8`, delta `20107499`, target `8777556184f8`), now from a userdata that
never held a snapshot.

## Not covered

- Rendering used the gfxstream Vulkan GPU as on the recovery instance; this
  record qualifies the bootstrap and preflight, not the UI.
- The image is AOSP 17 with the Awai apps installed, not Awai OS: no setup
  wizard, built-in Store, Secure Boot, OTA or real hardware.
