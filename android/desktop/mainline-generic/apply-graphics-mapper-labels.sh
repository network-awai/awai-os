#!/bin/sh
# AWAI-3612: label the fb and gbm_mesa gralloc mappers and their vendor-only
# dependencies as same-process HALs, and label their mapper/fb and mapper/gm
# service names, so surfaceflinger can look them up and load them.
set -eu

src=${1:?usage: apply-graphics-mapper-labels.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
common="$src/device/mainline/common"
patch="$here/patches/mainline-common-graphics-mapper-labels.patch"
expected_common=e237088ec3475c6b93e7148bdcc32218e36f782f

if [ "$(git -C "$common" rev-parse HEAD)" != "$expected_common" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline common device revision.' >&2
    exit 1
fi

if git -C "$common" apply --reverse --check "$patch" 2>/dev/null; then
    printf '%s\n' 'Graphics mapper labels already applied.'
else
    git -C "$common" apply --check "$patch"
    git -C "$common" apply "$patch"
fi
