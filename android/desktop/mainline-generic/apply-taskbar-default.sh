#!/bin/sh
# AWAI-3061: apply to an isolated Mainline Generic PC development checkout.
set -eu

src=${1:?usage: apply-taskbar-default.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
launcher="$src/packages/apps/Launcher3"
expected_launcher=3e0e4f1955992788768547ae2c4115537bc957a6
expected_device=3d402dc58aa2086a960abd076204836259387a79

if [ "$(git -C "$src/device/mainline/generic" rev-parse HEAD)" != "$expected_device" ] ||
   [ "$(git -C "$launcher" rev-parse HEAD)" != "$expected_launcher" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline Generic and Launcher3 revisions.' >&2
    exit 1
fi

set --
for name in launcher3-pin-taskbar-by-default launcher3-show-pinned-taskbar-on-home; do
    patch="$here/patches/$name.patch"
    if ! git -C "$launcher" apply --reverse --check "$patch" 2>/dev/null; then
        set -- "$@" "$patch"
    fi
done
if [ "$#" -eq 0 ]; then
    printf '%s\n' 'Launcher3 taskbar patches already applied.'
else
    git -C "$launcher" apply --check "$@"
    git -C "$launcher" apply "$@"
fi
