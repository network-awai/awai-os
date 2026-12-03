#!/bin/sh
# Apply the Itonami Launcher pilot to an isolated 7735HS development checkout.
set -eu

src=${1:?usage: apply-itonami-launcher.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
launcher="$src/packages/apps/Launcher3"
assets="$here/itonami-launcher"
patch="$here/patches/launcher3-itonami-taskbar.patch"
expected_launcher=3e0e4f1955992788768547ae2c4115537bc957a6
expected_device=3d402dc58aa2086a960abd076204836259387a79

if [ "$(git -C "$src/device/mainline/generic" rev-parse HEAD)" != "$expected_device" ] ||
   [ "$(git -C "$launcher" rev-parse HEAD)" != "$expected_launcher" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline Generic and Launcher3 revisions.' >&2
    exit 1
fi

set -- "$assets/ItonamiTaskbar.java" \
    "$launcher/quickstep/src/com/android/launcher3/taskbar/ItonamiTaskbar.java" \
    "$assets/strings.xml" "$launcher/quickstep/res/values/strings_itonami.xml" \
    "$assets/strings-ja.xml" "$launcher/quickstep/res/values-ja/strings_itonami.xml"

check_assets() {
    while [ "$#" -gt 0 ]; do
        if [ -e "$2" ] && ! cmp -s "$1" "$2"; then
            printf 'Refusing to replace a modified Launcher3 file: %s\n' "$2" >&2
            exit 1
        fi
        shift 2
    done
}

check_assets "$@"
if ! git -C "$launcher" apply --reverse --check "$patch" 2>/dev/null; then
    git -C "$launcher" apply --check "$patch"
    git -C "$launcher" apply "$patch"
fi
while [ "$#" -gt 0 ]; do
    [ -f "$2" ] || install -m 0644 "$1" "$2"
    shift 2
done
