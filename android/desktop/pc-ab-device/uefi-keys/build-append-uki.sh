#!/usr/bin/env bash
# AWAI-4316: build the db/dbx append UKI on gad.
#   build-append-uki.sh OUT.efi VAR=NEEDLE:FILE.auth [VAR=NEEDLE:FILE.auth]     VAR is db or dbx; NEEDLE is CERT.pem or RAW.bin
# The UKI is the 6600H installer kernel (AWAI-4312) with an initrd whose /autorun.sh is append-autorun.sh,
# carrying VAR-append.auth and the certificate it adds (VAR-append.der) for the read-back check.
# It runs in User Mode, so it must be signed by a key already in db before a unit will start it.
set -euo pipefail
out=$(realpath -m "$1"); shift
here=$(dirname "$(realpath "$0")")
base=/home/gad/github/workspaces/claude/awai-4312-6600h
work=$(mktemp -d "$(dirname "$out")/append-initrd.XXXXXX")
trap 'sudo rm -rf --one-file-system "$work"' EXIT
gcc -static -Os -Wall -o "$work/efivar-write" "$here/efivar-write.c"
sudo cp -a "$base/initrd-probe" "$work/root"
sudo install -m 0755 "$here/append-autorun.sh" "$work/root/autorun.sh"
sudo install -m 0755 "$work/efivar-write" "$work/root/bin/efivar-write"
sudo mkdir -p "$work/root/uefi"
names=()
for spec in "$@"; do
    var=${spec%%=*}; rest=${spec#*=}; cert=${rest%%:*}; auth=${rest#*:}
    case $var in db|dbx) ;; *) echo "unknown VAR $var" >&2; exit 2 ;; esac
    case $cert in  # read-back needle: the certificate added (PEM), or raw bytes such as a revoked SHA-256 (.bin)
        *.bin) sudo install -m 0444 "$cert" "$work/root/uefi/$var-append.der" ;;
        *) openssl x509 -in "$cert" -outform DER | sudo tee "$work/root/uefi/$var-append.der" >/dev/null ;;
    esac
    sudo install -m 0444 "$auth" "$work/root/uefi/$var-append.auth"
    names+=("$var-append.auth" "$var-append.der")
done
(cd "$work/root/uefi" && sha256sum "${names[@]}" | sudo tee SHA256SUMS >/dev/null)
(cd "$work/root" && sudo find . -print0 | sudo cpio --null -o -H newc --quiet) | gzip -9 > "$work/initrd.cpio.gz"
uki=$base/uki-noinitrd.efi
if [ "${SERIAL:-}" = 1 ]; then  # VM check: the script's output on the serial port
    printf 'console=tty0 console=ttyS0,115200 rdinit=/init ro nomodeset loglevel=6\0' > "$work/cmdline"
    objcopy --update-section .cmdline="$work/cmdline" "$uki" "$work/uki.efi"
    uki=$work/uki.efi
fi
objcopy --add-section .initrd="$work/initrd.cpio.gz" --change-section-vma .initrd=0x14f000000 \
    --set-section-flags .initrd=data,readonly "$uki" "$out"
sha256sum "$out"
cat "$work/root/uefi/SHA256SUMS"
