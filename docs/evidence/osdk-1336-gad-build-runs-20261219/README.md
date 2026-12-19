# Hosted build steps on gad through build-ops (item 1336, 2026-12-19)

The first real runs of the build-ops hosted Actions, each one VALIDATE_ONLY and then
VALIDATE_AND_EXECUTE with the receipt (approval reference `orca:msg_e36e2905f42e`). The
journal is `build-ops-actions.jsonl`, copied unchanged from the run's history directory.

Inputs were in `scratch/osdk-1336` on the 250 GB AWAI-4297 scratch on gad's Extreme disk. That
scratch was already mounted at `/home/gad/github/workspaces/claude/awai-4297-source-build/scratch`,
which the build-ops host path rule already accepts, so no mount or allowlist change was needed.
- target-files 1796450139 was copied from `/mnt/gad-extreme-ro/awai-4296-publish-137/`.
  The read-only source was not changed, and both copies have SHA-256 `6dd26fe3…ca40e6`.
- The Cuttlefish host package and images were copied from the AWAI-4413 directory. That session's
  files and its running instance (adb 6520) were only read.

The root disk stayed at 50 GB free, and nothing was left in `/dev/shm`.

| run | Action | result | receipt |
| --- | --- | --- | --- |
| osdk-1336-stage-tf | stage-target-files | refused at VALIDATE_ONLY: the `replacements` pattern rejected its own default `[]` (fixed) | none |
| osdk-1336-stage-tf-2 | stage-target-files | done: 11903 entries, incremental 1796450139 to 1796450900 | `29da0e71…` |
| osdk-1336-add-img-1 | add-img-to-target-files | failed: the tree still had the previous RC's `IMAGES/` (fixed: staging leaves them out) | `e6ab3b72…` |
| osdk-1336-stage-tf-3 | stage-target-files | done: 11894 entries, 9 stale images left out, incremental to 1796450901 | `56cbdf1b…` |
| osdk-1336-add-img-2 | add-img-to-target-files | failed closed at vbmeta (see below) | `ab904879…` |
| osdk-1336-cvd-1 | cuttlefish-boot-check | failed: the unit lacked the `cvdnetwork` group (fixed: the unit gets the groups) | `bdac483b…` |
| osdk-1336-cvd-2 | cuttlefish-boot-check | failed: `cvd` read the shared `/var/tmp/cvd` instance database (fixed: a private bind for the unit) | `a1662217…` |
| osdk-1336-cvd-3 | cuttlefish-boot-check | done: booted as instance 5 (adb 6524), stopped, runtime removed | `d3708176…` |

**add-img stops at vbmeta.** add-img rebuilt the partition images and then stopped at vbmeta.
RC 139's `META/misc_info.txt` names an AVB key file, `…/awai-3612-rc-seinfo.ExafMG/qa-only-avb.pem`,
which no longer exists. build-ops never reads or supplies key material (signing stays with the
delegated signer), so this run stopped at that boundary. It was not worked around.

**source-build was not run.** The x86_64 source for AWAI-4297 is a read-only shared tree outside
the host path rule. It was built inside a root mount namespace, with an overlay over that tree,
which the hosted step as gad does not set up. Running source-build against the shared tree would
write into it.
