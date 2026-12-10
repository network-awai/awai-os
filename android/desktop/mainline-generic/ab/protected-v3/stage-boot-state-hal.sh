#!/bin/bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "Usage: $0 ISOLATED_HARDWARE_MAINLINE_COMMON PINNED_GBL_SHARED_PERSIST_HEADER" >&2
    exit 2
fi
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
hardware=$(cd -- "$1" && pwd -P)
header=$2
module=grub/libgrub_boot_control
service=interfaces/boot/grub/android.hardware.boot-service.grub.rc
test "$(git -C "$hardware" rev-parse HEAD)" = 2856c8d4c52007add6f79480dba29987ec68c6b0
# shared-persist.h from f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5
test "$(shasum -a 256 "$header" | cut -d' ' -f1)" = 67cabbb7b31d8b7c84f4dcf088fb882f464893b084775f5cb000105166162fc8
test -z "$(git -C "$hardware" status --porcelain -- "$module" "$service")"
test "$(cd "$hardware/$module" && pwd -P)" = "$hardware/$module"
for file in AwaiBootState.cpp AwaiBootState.h shared-persist.h boot-state-record.c     boot-state-record.h boot-state-android.c boot-state-android.h; do
    test ! -e "$hardware/$module/$file" && test ! -L "$hardware/$module/$file"
done

git -C "$hardware" apply --check "$here/mainline-grub-boot-state.patch"
git -C "$hardware" apply --check "$here/mainline-boot-control-kmsg.patch"
git -C "$hardware" apply "$here/mainline-grub-boot-state.patch"
git -C "$hardware" apply "$here/mainline-boot-control-kmsg.patch"
for file in AwaiBootState.cpp AwaiBootState.h; do
    install -m 0644 "$here/$file" "$hardware/$module/$file"
done
for file in boot-state-record.c boot-state-record.h boot-state-android.c boot-state-android.h; do
    install -m 0644 "$here/../../efi/$file" "$hardware/$module/$file"
done
install -m 0644 "$header" "$hardware/$module/shared-persist.h"
