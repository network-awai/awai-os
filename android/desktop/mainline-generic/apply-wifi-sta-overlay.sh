#!/bin/sh
# AWAI-4283: install /vendor/etc/wifi/wpa_supplicant_overlay.conf with
# p2p_disabled=1. With P2P enabled on the station interface, the supplicant
# registers the first wlan0 it adds as a P2P object, the station lookup that
# follows fails, and Wi-Fi turns itself off on the first start.
set -eu

src=${1:?usage: apply-wifi-sta-overlay.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
common="$src/device/mainline/common"
patch="$here/patches/mainline-common-wifi-sta-p2p-disabled.patch"
expected_common=e237088ec3475c6b93e7148bdcc32218e36f782f

if [ "$(git -C "$common" rev-parse HEAD)" != "$expected_common" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline common device revision.' >&2
    exit 1
fi

if git -C "$common" apply --reverse --check "$patch" 2>/dev/null; then
    printf '%s\n' 'Wi-Fi station overlay already applied.'
else
    git -C "$common" apply --check "$patch"
    git -C "$common" apply "$patch"
fi
