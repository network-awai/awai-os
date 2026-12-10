#!/bin/sh
# AWAI-3612: let media.swcodec call sched_setaffinity. The gbm_mesa gralloc
# mapper (mapper/gm) loads Mesa into the codec process, and Mesa pins its
# worker threads. Without the rule minijail kills media.swcodec with SIGSYS.
set -eu

src=${1:?usage: apply-swcodec-seccomp.sh LINEAGE_SOURCE_ROOT}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
common="$src/device/mainline/common"
patch="$here/patches/mainline-common-swcodec-seccomp.patch"
expected_common=e237088ec3475c6b93e7148bdcc32218e36f782f

if [ "$(git -C "$common" rev-parse HEAD)" != "$expected_common" ]; then
    printf '%s\n' 'Expected the pinned LineageOS Mainline common device revision.' >&2
    exit 1
fi

if git -C "$common" apply --reverse --check "$patch" 2>/dev/null; then
    printf '%s\n' 'media.swcodec seccomp rule already applied.'
else
    git -C "$common" apply --check "$patch"
    git -C "$common" apply "$patch"
fi
