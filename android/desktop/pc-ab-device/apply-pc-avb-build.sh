#!/bin/sh
# Apply the opt-in AOSP AVB build configuration to the dedicated PC checkout.
set -eu

src=${1:?usage: apply-pc-avb-build.sh <source tree root>}
here=$(cd "$(dirname "$0")" && pwd)
set -- \
    virtio_x86_64 virtio-x86-64-awai-avb-build.patch \
    virtio-common virtio-common-awai-pc-verified-fstab.patch

# Check both projects before modifying either one.
pending_board=false
pending_fstab=false
for kind in board fstab; do
    dir="$src/device/virt/$1"
    patch="$here/patches/$2"
    if ! git -C "$dir" apply --reverse --check "$patch" 2>/dev/null; then
        git -C "$dir" apply --check "$patch"
        case "$kind" in
            board) pending_board=true ;;
            fstab) pending_fstab=true ;;
        esac
    fi
    shift 2
done

if "$pending_board"; then
    git -C "$src/device/virt/virtio_x86_64" apply "$here/patches/virtio-x86-64-awai-avb-build.patch"
fi
if "$pending_fstab"; then
    git -C "$src/device/virt/virtio-common" apply "$here/patches/virtio-common-awai-pc-verified-fstab.patch"
fi
printf '%s\n' 'PC AVB build and verified fstab configuration present'
