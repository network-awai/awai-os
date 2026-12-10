#!/bin/sh
# AWAI-4299: stop the gbm_mesa gralloc mapper from reopening stdout and stderr.
# In app processes the reopen fails and closes both, so the DRM device takes
# fd 1 and is lost when the app redirects its own standard streams.
set -eu

src=${1:?usage: apply-gralloc-keep-stdio.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
hardware="$src/hardware/mainline/common"
patch="$here/patches/mainline-hardware-gralloc-keep-stdio.patch"
expected_hardware=2856c8d4c52007add6f79480dba29987ec68c6b0

if [ "$(git -C "$hardware" rev-parse HEAD)" != "$expected_hardware" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline common hardware revision.' >&2
    exit 1
fi

if git -C "$hardware" apply --reverse --check "$patch" 2>/dev/null; then
    printf '%s\n' 'Gralloc standard stream change already applied.'
else
    git -C "$hardware" apply --check "$patch"
    git -C "$hardware" apply "$patch"
fi
