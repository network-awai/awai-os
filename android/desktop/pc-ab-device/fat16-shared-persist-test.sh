#!/usr/bin/env bash
# Host-only: builds and runs the synthetic FAT16 shared persist controls.
# Touches only a fresh temporary directory, which is removed on exit.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
parent="${TMPDIR:-/tmp}"
work="$(mktemp -d "${parent%/}/awai-fat16-persist.XXXXXX")"
cleanup() { rm -rf "$work"; [ ! -e "$work" ] && echo "cleanup: removed $work"; }
trap cleanup EXIT

for tool in mformat mcopy mtype mdir cc c++; do
  command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

# Same geometry as the opt-in AVB persist.img: 16 MiB, FAT16, 4 sectors/cluster.
image="$work/template.img"
mformat -i "$image" -C -T 32768 -c 4 -v persist ::
python3 -I - "$work/grubenv" <<'PY'
import sys
lines = ["# GRUB Environment Block", "abootctrl_global_active_slot=a", "abootctrl_global_current_slot=a",
         "abootctrl_global_no_auto_slot_switch=false", "abootctrl_global_snapshot_merge_status=none",
         "abootctrl_slot_a_is_bootable=true", "abootctrl_slot_a_is_successful=true",
         "abootctrl_slot_a_retry_count=", "abootctrl_slot_b_is_bootable=true",
         "abootctrl_slot_b_is_successful=false", "abootctrl_slot_b_retry_count=XX",
         "vendor_extension=unchanged"]
open(sys.argv[1], "wb").write(("\n".join(lines) + "\n").encode().ljust(1024, b"#"))
PY
head -c 2048 /dev/zero > "$work/record"
mcopy -i "$image" "$work/grubenv" ::grubenv_abootctrl
mcopy -i "$image" "$work/record" ::AWAIST0.REC
mcopy -i "$image" "$work/record" ::AWAIST1.REC
fat_bits="$(python3 -I -c 'import sys;b=open(sys.argv[1],"rb").read(512);print(b[54:62].decode().strip())' "$image")"
[ "$fat_bits" = "FAT16" ] || { echo "template is $fat_bits, not FAT16" >&2; exit 1; }
echo "template: $(shasum -a 256 "$image" | cut -c1-64) $fat_bits"

flags=(-Wall -Wextra -Werror -g -fsanitize=address,undefined -fno-sanitize-recover=all)
cc -std=c11 "${flags[@]}" -I"$here" -c "$here/fat16-shared-persist.c" -o "$work/backend.o"
c++ -std=c++17 "${flags[@]}" -I"$here" "$here/fat16-shared-persist-test.cpp" "$work/backend.o" -o "$work/test"

"$work/test" "$image" "$work/work.img" "$here/patches"

# The filesystem is still readable after the final recovery run.
mdir -i "$work/work.img" :: | grep -E 'GRUBEN|grubenv|AWAIST' >/dev/null
mtype -i "$work/work.img" ::grubenv_abootctrl | cmp -s - "$work/grubenv" && echo "post: grubenv_abootctrl read back unchanged via mtools"
if command -v fsck_msdos >/dev/null; then
  fsck_msdos -n "$work/work.img" >/dev/null 2>&1 && echo "post: fsck_msdos -n clean" || { echo "post: fsck_msdos reported problems" >&2; exit 1; }
fi
