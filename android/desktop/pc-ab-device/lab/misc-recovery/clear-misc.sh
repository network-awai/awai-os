#!/bin/sh
# AWAI-4308: clear the bootloader control block (misc) of this approved 7735HS NVMe and nothing else.
# A "boot-recovery" command left in misc makes the product GBL refuse to boot. No network, no image.
set -eu
disk=/dev/nvme0n1
identity=$(tr "[:lower:]" "[:upper:]" </sys/class/dmi/id/product_uuid)
printf "Misc recovery, SMBIOS %s\n" "$identity"
test "$identity" = E17C4588-8669-66FC-1CAF-0C47A9609D20
test -b "$disk"
wwid=$(cat /sys/class/block/nvme0n1/wwid)
case "$wwid" in
    eui.541d614daac9849c|eui.9c84c9aa4d611d54) ;;
    *) printf "NVME_EUI_MISMATCH %s\n" "$wwid" >&2; exit 1 ;;
esac
test "$(blockdev --getsize64 "$disk")" = 256060514304
test "$(blockdev --getss "$disk")" = 512
sgdisk -p "$disk" | grep -Fx "Disk identifier (GUID): DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"
sys=/sys/class/block/nvme0n1p3
grep -Fx "PARTNAME=misc" "$sys/uevent"
test "$(cat "$sys/start")" = 25430016
test "$(cat "$sys/size")" = 2048
printf "BCB before: %s\n" "$(head -c 32 "${disk}p3" | tr -c "[:print:]" ".")"
dd if=/dev/zero of="${disk}p3" bs=1M count=1 conv=fsync
test "$(sha256sum <"${disk}p3" | cut -d" " -f1)" = 30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58
sync
printf "MISC_CLEARED_VERIFIED\n"
