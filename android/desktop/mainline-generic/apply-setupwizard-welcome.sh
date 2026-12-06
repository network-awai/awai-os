#!/bin/sh
set -eu

src=${1:?usage: apply-setupwizard-welcome.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
wizard="$src/packages/apps/SetupWizard"
patch="$here/patches/setupwizard-awai-desktop-welcome.patch"
mark="$here/../../client/assets/awai-startup-mark.png"
drawables="$wizard/app/src/main/res/drawable-nodpi"
destination="$drawables/awai_desktop_welcome_mark.png"

expected_device=3d402dc58aa2086a960abd076204836259387a79
expected_wizard=1d158e23847b5d9f9523ce6cfc51df2b0c54f6cd
if [ "$(git -C "$src/device/mainline/generic" rev-parse HEAD)" != "$expected_device" ] ||
   [ "$(git -C "$wizard" rev-parse HEAD)" != "$expected_wizard" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline Generic and SetupWizard revisions.' >&2
    exit 1
fi

if [ -L "$drawables" ] || [ -L "$destination" ] ||
   { [ -e "$destination" ] && ! cmp -s "$mark" "$destination"; }; then
    printf '%s\n' 'Existing SetupWizard logo destination differs from the Awai input.' >&2
    exit 1
fi

if git -C "$wizard" apply --reverse --check "$patch" 2>/dev/null; then
    applied=true
else
    git -C "$wizard" apply --check "$patch"
    applied=false
fi

if [ ! -f "$destination" ]; then
    install -m 0644 "$mark" "$destination"
fi
if [ "$applied" = false ]; then
    git -C "$wizard" apply "$patch"
fi
