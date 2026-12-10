#!/bin/sh
set -eu

src=${1:?usage: apply-setupwizard-welcome.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
wizard="$src/packages/apps/SetupWizard"
patches="setupwizard-awai-desktop-welcome setupwizard-close-factory-reset"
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

# Check every patch before one changes the sources. They touch different files.
missing=
for name in $patches; do
    patch="$here/patches/$name.patch"
    if ! git -C "$wizard" apply --reverse --check "$patch" 2>/dev/null; then
        git -C "$wizard" apply --check "$patch"
        missing="$missing $name"
    fi
done

if [ ! -f "$destination" ]; then
    install -m 0644 "$mark" "$destination"
fi
for name in $missing; do
    git -C "$wizard" apply "$here/patches/$name.patch"
done
