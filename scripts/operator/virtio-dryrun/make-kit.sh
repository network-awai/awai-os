#!/usr/bin/env bash
# AWAI-4089 (G2): build the Job kit tarball from a specific commit.
#
#   scripts/operator/virtio-dryrun/make-kit.sh <commit> [output.tar.gz]
#
# Uses `git archive <commit>` restricted to exactly what the Job needs,
# then re-roots `android/desktop/pc-ab-device` to `pc-ab-device` so the
# layout inside the tar is:
#   scripts/operator/virtio-dryrun/                  (Job scripts + docs)
#   android/desktop/manifest/pinned-manifest.xml     (pinned manifest)
#   pc-ab-device/patches/                            (ALL repo patches)
#   pc-ab-device/apply.py                            (Job apply tools)
#   products.json                                    (targets, read by apply.py)
#   pc-ab-device/apply-shipping-debug-lockdown.py
#   pc-ab-device/pc-firmware.py
#   pc-ab-device/updater-feed.py
#   pc-ab-device/make-tf-disk.py
#   scripts/operator/same-build/inputs/setupwizard-awai.patch
#   scripts/operator/same-build/inputs/res/          (Awai Welcome res)
#   scripts/operator/same-build/inputs/setup-logo.png
# Bundle is limited to Job needs: evidence/installer subdirectories
# and non-Job sources do not enter the kit; patch-file count is taken at
# run time from pc-ab-device/patches/*.patch plus the SetupWizard patch
# (no frozen head). The five tools stay the repo's own apply paths;
# #510/#511 update them and add patches, so no new tool list is needed
# when they land.
# Prints the tar's SHA-256 (the value the Job compares with KIT_SHA256).
set -euo pipefail
# Runs only inside its OSDK Action (host-ops.mts virtio-dryrun-*, item 1336): run-guard.mts checks the
# executing run's receipt, this file's SHA-256 and these arguments, and refuses (64) otherwise.
"${AWAI_OSDK_NODE:-node}" "$(dirname "$0")/../../../android/desktop/pc-ab-device/osdk/run-guard.mts" check \
  --program scripts/operator/virtio-dryrun/make-kit.sh --file "$0" -- "$@" || exit 64
umask 077
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
commit=${1:?usage: make-kit.sh <commit> [output.tar.gz]}
out=${2:-"$repo/kit.tar.gz"}

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
git -C "$repo" archive "$commit" -- \
  scripts/operator/virtio-dryrun \
  android/desktop/manifest/pinned-manifest.xml \
  android/desktop/products.json \
  android/desktop/pc-ab-device/patches \
  android/desktop/pc-ab-device/apply.py \
  android/desktop/pc-ab-device/apply-shipping-debug-lockdown.py \
  android/desktop/pc-ab-device/pc-firmware.py \
  android/desktop/pc-ab-device/updater-feed.py \
  android/desktop/pc-ab-device/make-tf-disk.py \
  scripts/operator/same-build/inputs/setupwizard-awai.patch \
  scripts/operator/same-build/inputs/res \
  scripts/operator/same-build/inputs/setup-logo.png | tar -x -C "$stage"
mv "$stage/android/desktop/pc-ab-device" "$stage/pc-ab-device"
mv "$stage/android/desktop/products.json" "$stage/products.json"
rmdir "$stage/android/desktop" 2>/dev/null || true
# Plain `tar -x` under umask 077 drops the executable bits git archive
# carries; the Job runs these tools from $KIT/pc-ab-device, so restore.
chmod +x "$stage/pc-ab-device/apply.py" \
  "$stage/pc-ab-device/apply-shipping-debug-lockdown.py" \
  "$stage/pc-ab-device/pc-firmware.py" \
  "$stage/pc-ab-device/updater-feed.py" \
  "$stage/pc-ab-device/make-tf-disk.py" \
  "$stage/scripts/operator/virtio-dryrun/build-inside.sh" \
  "$stage/scripts/operator/virtio-dryrun/make-kit.sh" \
  "$stage/scripts/operator/virtio-dryrun/virtio-job.sh"
tar -czf "$out" -C "$stage" .
shasum -a 256 "$out" | awk '{print $1}'
