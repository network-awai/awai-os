#!/usr/bin/env bash
# AWAI-4316: OVMF check of the db v2 append and the db v1 revocation, on gad.
#   vm-append.sh DB-APPEND-UKI.efi DBX-APPEND-UKI.efi V2-SIGNED.efi V1-SIGNED.efi
# The variable store holds the product PK, KEK and db v1 certificates (User Mode, Secure Boot on) plus a VM-only
# db certificate, which signs the two UKIs here (on a unit they must be signed by a db key it already trusts).
# The .auth files inside the UKIs are the real KEK-signed ones, so the firmware checks the real KEK signature.
# Order: v2-signed EFI refused, db append, v2-signed EFI starts, v1-signed EFI starts, dbx append,
# v1-signed EFI refused, v2-signed EFI still starts.
set -euo pipefail
here=$(dirname "$(realpath "$0")")
dbuki=$(realpath "$1"); dbxuki=$(realpath "$2"); v2=$(realpath "$3"); v1=$(realpath "$4")
c=/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output
enroll=$c/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool; export PYTHONPATH="$enroll/usr/lib/python3/dist-packages"
run=$(mktemp -d "$(dirname "$dbuki")/vm-append.XXXXXX"); echo "RUN=$run"; cd "$run"
openssl req -new -x509 -newkey rsa:2048 -sha256 -nodes -days 2 -subj /CN=vm-only-append/ -keyout k.key -out k.crt >/dev/null 2>&1
sbsign --key k.key --cert k.crt --output db-uki.efi "$dbuki" >/dev/null
sbsign --key k.key --cert k.crt --output dbx-uki.efi "$dbxuki" >/dev/null
o=be14fb36-7fbf-4c56-8b75-98bc1e7a0001
$enroll/usr/bin/virt-fw-vars --input /usr/share/OVMF/OVMF_VARS_4M.fd --output vars.fd \
    --set-pk $o "$here/certs/7735hs-PK-v1.pem" --add-kek $o "$here/certs/7735hs-KEK-v1.pem" \
    --add-db $o "$here/certs/7735hs-db-v1.pem" --add-db $o k.crt --secure-boot >/dev/null 2>&1
boot() {  # name efi seconds
    rm -rf esp; mkdir -p esp/EFI/BOOT; cp "$2" esp/EFI/BOOT/BOOTX64.EFI
    timeout --kill-after=5 "$3" qemu-system-x86_64 -nodefaults -machine q35,smm=on,accel=kvm -cpu host -smp 2 -m 2048 \
        -global driver=cfi.pflash01,property=secure,value=on \
        -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
        -drive if=pflash,format=raw,unit=1,file=vars.fd \
        -drive if=none,id=usb,format=raw,file=fat:rw:esp -device qemu-xhci -device usb-storage,drive=usb,bootindex=1 \
        -netdev user,id=lan,restrict=on -device virtio-net-pci,netdev=lan \
        -display none -no-reboot -serial "file:serial-$1.log" > "qemu-$1.log" 2>&1 && rc=0 || rc=$?
    echo "== $1: qemu exit $rc"
    grep -aE "AWAI_UEFI|EFIVAR|AWAI_TPM_INVENTORY|Access Denied|Security Violation|Fingerprint|Generic Bootloader|BdsDxe: (failed|starting)" "serial-$1.log" | cut -c1-140 | tail -12 || true
}
boot 1-v2-before "$v2" 25
boot 2-db-append db-uki.efi 120
boot 3-v2-after-db "$v2" 25
boot 4-v1-after-db "$v1" 25
boot 5-dbx-append dbx-uki.efi 120
boot 6-v1-after-dbx "$v1" 25
boot 7-v2-after-dbx "$v2" 25
$enroll/usr/bin/virt-fw-vars --input vars.fd --print 2>/dev/null | grep -iE "^ *(db|dbx)|CN=" | head -20 || true
