#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: $0 PINNED_GBL_CHECKOUT RUSTC OUTPUT_DIRECTORY" >&2
    exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd)
gbl=$(cd -- "$1" && pwd)/gbl
rustc=$2
output=$3
test "$(git -C "$gbl" rev-parse HEAD)" = f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5
mkdir -p -- "$output"

"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -Wno-unused-function \
    -I "$gbl/efi/awai" -I "$gbl/libefi_types/include" \
    "$here/check-linked-backend.c" "$here/linked-backend.c" "$here/linked-backend-none.c" \
    "$here/locked-boot-policy.c" \
    "$gbl/efi/awai/avb-platform.c" "$gbl/efi/awai/gbl-registration.c" \
    "$gbl/efi/awai/gbl-efi-registration.c" "$gbl/efi/awai/gbl-efi-provider.c" \
    "$gbl/efi/awai/gbl-efi-tables.c" "$here/tpm-nv-rollback.c" "$here/tpm-nv-tcg2.c" \
    "$here/boot-state-efi.c" "$here/boot-state-record.c" -o "$output/check-linked-backend"
"$output/check-linked-backend"
"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -I "$gbl/efi/awai" \
    "$here/boot-state-record.c" "$here/check-boot-state-record.c" \
    "$gbl/efi/awai/avb-platform.c" -o "$output/check-boot-state-record"
"$output/check-boot-state-record"
"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -I "$gbl/efi/awai" -I "$gbl/libefi_types/include" \
    "$here/boot-state-efi.c" "$here/boot-state-record.c" "$here/check-boot-state-efi.c" \
    -o "$output/check-boot-state-efi"
"$output/check-boot-state-efi"
"$rustc" --edition 2024 --test "$here/awai_generic.rs" -o "$output/check-bootconfig"
"$output/check-bootconfig"
