#!/usr/bin/env bash
# AWAI-4316: build the UEFI key enrollment UKI on gad.
#   build-enroll-uki.sh KEYDIR OUT.efi
# KEYDIR holds PK.auth, KEK.auth, db.auth and PK.esl, KEK.esl, db.esl. The UKI is the 6600H installer
# kernel (AWAI-4312) with an initrd whose /autorun.sh is enroll-autorun.sh. Unsigned: it runs only while
# the firmware is in Setup Mode, which is the only state in which the script writes anything.
set -euo pipefail
keys=$(realpath "$1"); out=$(realpath -m "$2")
here=$(dirname "$(realpath "$0")")
base=/home/gad/github/workspaces/claude/awai-4312-6600h
work=$(mktemp -d "$(dirname "$out")/enroll-initrd.XXXXXX")
trap 'sudo rm -rf --one-file-system "$work"' EXIT
gcc -static -Os -Wall -o "$work/efivar-write" "$here/efivar-write.c"
sudo cp -a "$base/initrd-probe" "$work/root"
sudo install -m 0755 "$here/enroll-autorun.sh" "$work/root/autorun.sh"
sudo install -m 0755 "$work/efivar-write" "$work/root/bin/efivar-write"
sudo mkdir -p "$work/root/uefi"
for name in PK.auth KEK.auth db.auth PK.esl KEK.esl db.esl; do
    sudo install -m 0444 "$keys/$name" "$work/root/uefi/$name"
done
(cd "$work/root/uefi" && sha256sum PK.auth KEK.auth db.auth PK.esl KEK.esl db.esl | sudo tee SHA256SUMS >/dev/null)
(cd "$work/root" && sudo find . -print0 | sudo cpio --null -o -H newc --quiet) | gzip -9 > "$work/initrd.cpio.gz"
uki=$base/uki-noinitrd.efi
if [ "${SERIAL:-}" = 1 ]; then  # VM check: the script's output on the serial port (/dev/console is the last console=)
    printf 'console=tty0 console=ttyS0,115200 rdinit=/init ro nomodeset loglevel=6\0' > "$work/cmdline"
    objcopy --update-section .cmdline="$work/cmdline" "$uki" "$work/uki.efi"
    uki=$work/uki.efi
fi
objcopy --add-section .initrd="$work/initrd.cpio.gz" --change-section-vma .initrd=0x14f000000 \
    --set-section-flags .initrd=data,readonly "$uki" "$out"
sha256sum "$out"
cat "$work/root/uefi/SHA256SUMS"
