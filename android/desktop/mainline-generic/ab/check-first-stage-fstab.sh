#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "Usage: $0 BUILT_LINEAGE_SOURCE OUTPUT_DIRECTORY" >&2
    exit 2
fi

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
mkdir -p -- "$2"
output=$(cd -- "$2" && pwd)
cd -- "$1"

# Use the same libc++ ABI and sanitizer as the pinned Linux host archive.
toolchain=$PWD/prebuilts/clang/host/linux-x86/clang-r596125
host_lib=$PWD/out/host/linux-x86/lib64
fstab_lib=out/soong/.intermediates/system/fs/fs_mgr/libfstab/libfstab/linux_glibc_x86_64_static/libfstab.a
boot_config_symbol=_Z22fs_mgr_get_boot_configRKNSt3__112basic_stringIcNS_11char_traitsIcEENS_9allocatorIcEEEEPS5_

"$toolchain/bin/clang++" -std=c++20 -stdlib=libc++ \
    -fsanitize=undefined -fsanitize-minimal-runtime \
    -I "$toolchain/include/c++/v1" -I system/fs/fs_mgr/libfstab/include \
    -I vendor/mainline/services/generic_init \
    "$here/check-first-stage-fstab.cpp" "$fstab_lib" \
    -L "$host_lib" -Wl,-rpath,"$host_lib" -Wl,--wrap="$boot_config_symbol" \
    -lbase -llog -o "$output/check-first-stage-fstab"
"$output/check-first-stage-fstab" "$here/fstab.generic_awai_ab"
