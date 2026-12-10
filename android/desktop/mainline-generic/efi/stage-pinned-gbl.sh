#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 && $# != 3 ]]; then
    echo "Usage: $0 ISOLATED_RETAINED_GBL_CHECKOUT [PRODUCT_BACKEND_C PRODUCT_BACKEND_SHA256]" >&2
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

files=(linked-backend.c linked-backend.h locked-boot-policy.c locked-boot-policy.h factory-slot-state.h release-avb-key.h secure-boot-efi.h boot-pcr-evidence.h tpm-nv-rollback.c tpm-nv-rollback.h tpm-nv-tcg2.c tpm-nv-tcg2.h boot-state-record.c boot-state-record.h boot-state-efi.c boot-state-efi.h)
for name in "${files[@]}"; do
    [[ ! -e "$provider/$name" && ! -L "$provider/$name" ]]
done
[[ ! -e "$boot/awai_generic.rs" && ! -L "$boot/awai_generic.rs" ]]
profile="$provider/linked-backend-profile.c"
[[ ! -e "$profile" && ! -L "$profile" ]]
backend="$here/linked-backend-none.c"
mode=reference
if [[ $# == 3 ]]; then
    backend=$2
    mode=product
    if [[ ! -f "$backend" || ! "$3" =~ ^[0-9a-f]{64}$ ]] || cmp -s -- "$backend" "$here/linked-backend-none.c"; then
        echo "Product staging requires a separate backend C source and its SHA-256" >&2
        exit 1
    fi
fi
patches=("$here/verified-generic-handoff.patch" "$here/product-boot-console.patch")
git -C "$root" apply --index --check "${patches[@]}"
# Hash the staged copy so the compiled source is the one checked.
scratch=$(mktemp "$provider/.linked-backend.XXXXXXXX")
trap 'rm -f -- "$scratch"' EXIT
install -m 0644 -- "$backend" "$scratch"
digest=$(shasum -a 256 < "$scratch")
digest=${digest%% *}
if [[ "$mode" == product && "$digest" != "$3" ]]; then
    echo "Product backend SHA-256 does not match" >&2
    exit 1
fi
git -C "$root" apply "${patches[@]}"
mv -- "$scratch" "$profile"
for name in "${files[@]}"; do
    install -m 0644 -- "$here/$name" "$provider/$name"
done
install -m 0644 -- "$here/awai_generic.rs" "$boot/awai_generic.rs"
printf 'AWAI_GBL_BACKEND_MODE=%s\nAWAI_GBL_BACKEND_SHA256=%s\n' "$mode" "$digest"
