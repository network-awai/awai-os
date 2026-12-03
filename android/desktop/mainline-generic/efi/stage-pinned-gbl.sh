#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "Usage: $0 ISOLATED_RETAINED_GBL_CHECKOUT" >&2
    exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd)
root=$(cd -- "$1" && pwd -P)
pin=f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5
test "$(git -C "$root" rev-parse HEAD)" = "$pin"
test "$(git -C "$root" rev-parse --show-toplevel)" = "$root"
git_status=$(git -C "$root" status --porcelain --untracked-files=normal)
if [[ -n "$git_status" ]]; then
    echo "The retained GBL checkout must be clean before staging" >&2
    exit 1
fi
provider="$root/gbl/efi/awai"
boot="$root/gbl/libgbl/src/android_boot"
test "$(cd -- "$provider" && pwd -P)" = "$provider"
test "$(cd -- "$boot" && pwd -P)" = "$boot"

files=(linked-backend.c linked-backend.h linked-backend-none.c release-avb-key.h secure-boot-efi.h tpm-nv-rollback.c tpm-nv-rollback.h tpm-nv-tcg2.c tpm-nv-tcg2.h boot-state-record.c boot-state-record.h boot-state-efi.c boot-state-efi.h)
for name in "${files[@]}"; do
    [[ ! -e "$provider/$name" && ! -L "$provider/$name" ]]
done
[[ ! -e "$boot/awai_generic.rs" && ! -L "$boot/awai_generic.rs" ]]
git -C "$root" apply --index --check "$here/verified-generic-handoff.patch"
git -C "$root" apply "$here/verified-generic-handoff.patch"
for name in "${files[@]}"; do
    install -m 0644 -- "$here/$name" "$provider/$name"
done
install -m 0644 -- "$here/awai_generic.rs" "$boot/awai_generic.rs"
