# source-build-overlay and the vbmeta signing question (item 1336, 2026-12-19)

This adds to [README.md](README.md). The journal lines for these runs are in
`build-ops-actions-source-build.jsonl`, and their approval reference is `orca:msg_fe4f6c78f7ad`.

## source-build-overlay on gad

This new Action (root, then gad) sets up the AWAI-4297 build arrangement in the unit's own mount namespace:
- the shared source `/home/gad/awai-desktop-e0b6e768/src`, bound read-only as the bottom layer;
- earlier builds' upper layers, read-only, above it;
- this run's upper and work directories on the scratch disk;
- an empty `vendor/motorola`;
- `.awai-qa-inputs` bound read-only;
- the pkgconf host-tool overlays.

After that, `envsetup` / `lunch` and Soong run as gad. Nothing outside the namespace changes. The build stops if
the scratch disk falls under 20 GiB free.

| run | result | receipt |
| --- | --- | --- |
| osdk-1336-source-build-1 | namespace, overlay and binds worked; Soong bootstrap failed because `KERNEL_BUILD_OUT_PREFIX` was undefined without `lunch` (fixed: envsetup and lunch, as AWAI-4297 did) | `4171644e…` |
| osdk-1336-source-build-2 | Kati finished; Soong could not rename a directory that comes from a lower layer (fixed: `redirect_dir=on`), and the earlier `out/` names AWAI-4297's absolute tree path (fixed: `mergedAt` mounts the tree at that path, in the namespace only) | `d8b8837e…` |
| osdk-1336-source-build-3 | Soong and ninja ran, but as a full rebuild (175235 actions): the earlier `out/` was built with `SOONG_NINJA=ninja` and without ccache. The unit was stopped at about 1500 actions, before it could fill the shared disk. Fixed: `soongNinja` and `ccache` switches | `4781e5bc…` |
| osdk-1336-source-build-4 | refused before any mount: another session (an AWAI-4297 `m Updater` build, started 09:29:58) writes to `layer/upper` as its upper layer. The Action now refuses such a lower layer | `1b909605…` |

No target-files zip came out of these runs. A further run can reuse AWAI-4297's `out/` once that session no
longer writes to its upper layer: pass `soongNinja=true`. A build from an empty upper layer needs more than the
91 GB that is free on the shared scratch disk.

## add-img vbmeta and the delegated signer: owner gate

The delegated `avb-release` key is the 7735HS production AVB key. Its ledger's newest signed build is
1796450141 (read with the `ledger-status` Function). The rehearsal tree is numbered 1796450901, and the
delegated rules refuse any build older than one already signed. So a delegated vbmeta signature for it would
make every real RC from 1796450142 to 1796450900 count as older and be refused, and the ledger is append-only.

Signing under a real RC number instead would label a rehearsal vbmeta as that release. A vbmeta signed with the
production key is also trusted by customer units, which gives this class c under `classifyGate`
(third-party impact). No canonical rule approves production-key signing of a non-release artifact.

The RC target-files name a throwaway QA key at build time (AWAI-4297 generated one), and the release signature
is applied later. A QA AVB key for rehearsals would be a new key role, which is an owner decision. This was not
worked around.
