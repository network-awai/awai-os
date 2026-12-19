# Rehearsal build 1796450902: add-img through the rehearsal signer (item 1341, 2026-12-19)

This adds to [README.md](README.md) and [source-build-overlay.md](source-build-overlay.md). The owner decided on
2026-12-19 that rehearsal builds are signed with the production AVB key (delegated `avb-release`), in their own
build number range. The rules are in [PR #1279](https://github.com/network-awai/awai-os/pull/1279) and in
[the delegated signing README](../../../android/release-signing/delegated/README.md#rehearsal-builds-owner-decision-2026-12-19-item-1341).
This record covers the gad add-img that stopped at vbmeta in `osdk-1336-add-img-2`, run again from merged main
(`247e30f4`).

Every run was VALIDATE_ONLY first, then VALIDATE_AND_EXECUTE with its receipt. The approval reference is
`orca:task_7e5eca7edfe4`. The journal lines are in `build-ops-actions-rehearsal-1341.jsonl` (build-ops history,
unchanged). The sign-publish audit lines are in `sign-publish-audit-rehearsal-1341.jsonl` (the local home
directory is written as `~`, otherwise unchanged).

| run | Action | result | receipt |
| --- | --- | --- | --- |
| osdk-1341-stage-tf-902 | build-ops stage-target-files | done: 11894 entries, 9 stale images left out, incremental 1796450139 to 1796450902 | `c607b840…` |
| osdk-1341-add-img-902 | build-ops add-img-to-target-files, `vbmeta=rehearsal-placeholder`, `rollbackIndex=5` | done: images rebuilt, vbmeta zero-signed with the production public key, not packed | `2313b4b0…` |
| osdk-1341-sign-build-902 | sign-publish sign-build, `stream=rehearsal`, 1 slot | done: admitted | `11fd72ee…` |
| osdk-1341-delegated-sign-902 | sign-publish delegated-sign, `stream=rehearsal`, `avb-release` `vbmeta-image` | done: ledger line 96 | `5840f7cd…` |
| osdk-1341-pack-902 | build-ops pack-target-files | done: signed vbmeta in place, zip packed | `7c74e2fd…` |
| osdk-1341-publish-refusal-902 | sign-publish publish-index (withdraw, pilot) | refused at VALIDATE_ONLY: `rehearsal-build-never-published:1796450902` | none |

A fresh tree was staged as 1796450902. The tree of 1796450901 still holds the partial `IMAGES/` from
`osdk-1336-add-img-2`, and add_img_to_target_files refuses a tree that has them. Both numbers are in the
rehearsal range 1796450900 to 1796450999.

## The vbmeta

| | value |
| --- | --- |
| build-time AVB entries in `misc_info.txt` | `avb_vbmeta_key_path=…/awai-3612-rc-seinfo.ExafMG/qa-only-avb.pem` (missing), `avb_vbmeta_args=--padding_size 4096 --rollback_index 5`; restored after add-img |
| placeholder `vbmeta.img` SHA-256 | `caca2fb413dee24fec41979661f11328f52932f767d7205c0af1f91ba3d7468e` |
| AVB public key in the image (sha1, as avbtool prints it) | `401ba8350c86b6f735921af6ce7ca4146cec1a63`, the same as production RC 1796450139 |
| signed digest, SHA-256(header ‖ auxiliary block) | `3ef60100b4ad731bf41bc380e06d3b9fb123e52d7338ea601fa4b629c2362790` |
| rollback index, location | 5, 0 |
| reference | production vbmeta of RC 1796450139, digest `9de30e3e…`, ledger line 79, rollback index 5 |
| signed `vbmeta.img` SHA-256 | `f1e495e4a69dfd0726f5e70d7acaaf411509ecc03c386ffb076cfcef8177a517` |
| signature SHA-256 | `443d604f971af1724d4988d12444d527e645d6f29153509a70666b4a9fce21de` |
| `avbtool verify_image --key avb-release-v2-public.pem` | `Successfully verified SHA256_RSA4096 vbmeta struct` |
| target-files | `scratch/osdk-1336/target-files-1796450902-rehearsal.zip` on gad, 3468887992 bytes, SHA-256 `eb09f316ab0496d0ab2c40e86322a02864d631a906b4653beae4ed9be0b74f89` |

The key stayed in 1Password and was read only by `delegated-sign.py`. This record holds only the key role
(`avb-release`) and public-key fingerprints. Nothing was read or generated on gad: avbtool got the committed public
key and a helper that writes 512 zero bytes.

## Ledger after the run

Ledger line 96 is `"stream": "rehearsal"`, build 1796450902, `rollback_index` 5, `reference_digest` `9de30e3e…`.
`delegated-sign.py check` afterwards: 96 entries, chain ok. The production newest build stays 1796450142 for both
`avb-release` and `ota-release`, and the rehearsal newest build is 1796450902. Release 1796450142 was signed by
another worker in parallel (ledger lines 92 to 95, finished 09:42 UTC). This run started at 09:57 UTC, after those
lines, and changed none of them. Lines 1 to 95 are unchanged.

## Not done

The rehearsal target-files was not turned into an OTA, a disk image or a boot test. The production stream refuses
every OTA signature in the rehearsal range, and the rehearsal stream signs only a vbmeta image. No publish Action
accepts the build. The tree and zip stay on gad's scratch disk (3.5 GB zip plus the tree).
