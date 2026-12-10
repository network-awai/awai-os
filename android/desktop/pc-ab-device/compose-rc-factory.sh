#!/usr/bin/env bash
# AWAI-4316: compose the 7735HS factory image for RC 1796450117 (owner decision 2026-12-07: the RC is the factory image).
#
# Starts from the factory V4 raw (same GPT, disk GUID DE8E770F-…) and writes into it what Recovery v12/v13 writes on a
# unit, at the same partition offsets: super, vendor_boot_a/b, vbmeta_a/b, a zeroed misc, the factory metadata and
# userdata, and the boot-state seed. The ESP gets the fresh-TPM GBL (V4 TPM profile, v2 AVB key) signed with db v2 as
# both BOOTX64.EFI and AWAI-NVME-V4.EFI. Every input is checked against a pinned SHA-256 before the first write.
#
#   compose-rc-factory.sh OUT_DIR SIGNED_GBL.efi SIGNED_GBL_SHA256
#
# Writes OUT_DIR/Awai-7735HS-1796450117-Factory-RC.raw, .raw.zst and their .sha256. Runs as root on gad (loop mount).
set -euo pipefail
out=$1 gbl=$2 gbl_sha=$3
build=1796450117
V4=${V4:-/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output/factory-full-v4-1796368467}
REC=${REC:-/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/recovery}
raw_in=$V4/Awai-7735HS-1796368467-Factory-V4.raw
esp_in=$V4/product-esp.img
assets=$REC/assets-$build
ram=$REC/ram-v12
name=Awai-7735HS-$build-Factory-RC

check() { printf '%s  %s\n' "$1" "$2" | sha256sum -c --quiet; }
check 51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22 "$raw_in"
check b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8 "$esp_in"
check 820d425eafab2aa26f4a7f880a0e6dd60dcf13200926e53689631d4a0dad9dd2 "$ram/recovery-manifest"
. "$ram/recovery-manifest"
test "$build" = 1796450117
check "$seed_hash" "$ram/bootstate.seed"
check "$vbmeta_hash" "$ram/product-vbmeta.img"
check "$vendor_boot_hash" "$assets/vendor_boot-$build.img"
check "$super_zst_hash" "$assets/super-$build.raw.zst"
check "$metadata_zst_hash" "$assets/metadata-factory.raw.zst"
check "$userdata_zst_hash" "$assets/userdata-factory.raw.zst"
check "$gbl_sha" "$gbl"

mkdir -p "$out"; cd "$out"
test ! -e "$name.raw"
cp --sparse=always "$raw_in" "$name.raw.part"
# dd into the image at a 512-byte sector offset. Not conv=sparse: that skips zero blocks and would leave the
# V4 bytes underneath them (the read-back below caught exactly that).
at() { dd of="$name.raw.part" bs=512 seek="$1" conv=notrunc,fsync status=none; }
zstd -q -dc "$assets/super-$build.raw.zst" | at 264192                     # p2 super
for s in 25825280 26087424; do at $s < "$assets/vendor_boot-$build.img"; done # p7/p8 vendor_boot_a/b
for s in 26873856 26875904; do at $s < "$ram/product-vbmeta.img"; done       # p11/p12 vbmeta_a/b
head -c 1048576 /dev/zero | at 25430016                                     # p3 misc
zstd -q -dc "$assets/metadata-factory.raw.zst" | at 25563136                # p5 awai_ab_metadata
zstd -q -dc "$assets/userdata-factory.raw.zst" | at 26877952                # p13 userdata
at 60432384 < "$ram/bootstate.seed"                                         # p14 awai_boot_state

esp=$(mktemp -d "$out/esp.XXXXXX")
cp --sparse=always "$esp_in" "$esp/esp.img"
mkdir "$esp/m"; mount -o loop "$esp/esp.img" "$esp/m"
for x in BOOTX64.EFI AWAI-NVME-V4.EFI; do
    test -f "$esp/m/EFI/BOOT/$x"
    cp "$gbl" "$esp/m/EFI/BOOT/$x"
done
sync; check "$gbl_sha" "$esp/m/EFI/BOOT/BOOTX64.EFI"; check "$gbl_sha" "$esp/m/EFI/BOOT/AWAI-NVME-V4.EFI"
umount "$esp/m"
at 2048 < "$esp/esp.img"                                                    # p1 EFI
rm "$esp/esp.img"; rmdir "$esp/m" "$esp"

# Read every written partition back from the image.
rd() { dd if="$name.raw.part" bs=512 skip="$1" count="$2" status=none; }
test "$(rd 264192 25165824 | sha256sum | cut -d' ' -f1)" = "$super_raw_hash"
for s in 25825280 26087424; do test "$(rd $s 262144 | sha256sum | cut -d' ' -f1)" = "$vendor_boot_hash"; done
for s in 26873856 26875904; do test "$(rd $s 16 | sha256sum | cut -d' ' -f1)" = "$vbmeta_hash"; done
test "$(rd 25563136 131072 | sha256sum | cut -d' ' -f1)" = "$metadata_raw_hash"
test "$(rd 26877952 33554432 | sha256sum | cut -d' ' -f1)" = "$userdata_raw_hash"
test "$(rd 60432384 2048 | sha256sum | cut -d' ' -f1)" = "$seed_hash"
sgdisk -p "$name.raw.part" | grep -Fx 'Disk identifier (GUID): DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D'

mv "$name.raw.part" "$name.raw"
sha256sum "$name.raw" > "$name.raw.sha256"
zstd -q -T0 -12 -o "$name.raw.zst" "$name.raw"
zstd -q -t "$name.raw.zst"
sha256sum "$name.raw.zst" > "$name.raw.zst.sha256"
stat -c '%s %n' "$name.raw"
cat "$name.raw.sha256" "$name.raw.zst.sha256"
echo RC_FACTORY_COMPOSED
