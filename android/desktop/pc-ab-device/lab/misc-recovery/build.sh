#!/usr/bin/env bash
# Build the misc-only Recovery UKI and ISO for the lab 7735HS (AWAI-4308).
# Usage: build.sh BASE_RAM_DIR BASE_UNSIGNED.efi ESP_TEMPLATE.img OUT_DIR
#   BASE_RAM_DIR       the Recovery v12 initrd tree (busybox, sgdisk, NVMe modules, init)
#   BASE_UNSIGNED.efi  the unsigned Recovery v12 UKI; only its .initrd section is replaced
#   ESP_TEMPLATE.img   a FAT image with EFI/BOOT/, used as the El Torito UEFI image
# Needs cpio, gzip, python3, mtools and xorriso. Writes nothing outside OUT_DIR and signs nothing.
set -euo pipefail
ram_base=$1 base_efi=$2 esp_template=$3 out=$4
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"; cd "$out"
test ! -e ram
cp -a "$ram_base" ram
cp "$here/autorun.sh" ram/autorun.sh; cp "$here/clear-misc.sh" ram/clear-misc.sh
chmod 755 ram/autorun.sh ram/clear-misc.sh
rm -f ram/root-install-nvme.sh ram/product-vbmeta.img ram/bootstate.seed ram/recovery-manifest
sed -i.bak "s/AWAI OS MEIJI SIGNED RECOVERY STARTED/AWAI OS MEIJI MISC RECOVERY STARTED/" ram/init && rm -f ram/init.bak
grep -q "MISC RECOVERY STARTED" ram/init
(cd ram && find . | LC_ALL=C sort | cpio -o -H newc -R 0:0 --quiet | gzip -9n) > initrd-misc.gz
python3 "$here/rebuild-uki.py" "$base_efi" initrd-misc.gz Awai-7735HS-Misc-Recovery-unsigned.efi
mkdir -p tree; cp "$esp_template" tree/esp.img
mcopy -o -i tree/esp.img Awai-7735HS-Misc-Recovery-unsigned.efi ::/EFI/BOOT/BOOTX64.EFI
xorriso -as mkisofs -quiet -V AWAI_MISC_RECOVERY -e esp.img -no-emul-boot -o Awai-7735HS-Misc-Recovery.iso tree
sha256sum Awai-7735HS-Misc-Recovery-unsigned.efi Awai-7735HS-Misc-Recovery.iso 2>/dev/null || shasum -a 256 Awai-7735HS-Misc-Recovery-unsigned.efi Awai-7735HS-Misc-Recovery.iso
