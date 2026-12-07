#!/usr/bin/env bash
# AWAI-4316: OVMF check of the enrollment UKI on gad.
#   vm-enroll.sh ENROLL-SERIAL.efi [SIGNED.efi]
# Boot 1: Secure Boot capable OVMF with an empty variable store (Setup Mode) runs the unsigned UKI, which
#         enrolls db, KEK and PK and reboots. Boot 2: the same unsigned UKI must be refused (Access Denied).
# Boot 3 (when SIGNED.efi is given, signed with the enrolled db key): it must start.
set -euo pipefail
uki=$(realpath "$1"); signed=${2:+$(realpath "$2")}
run=$(mktemp -d "$(dirname "$uki")/vm-enroll.XXXXXX"); echo "RUN=$run"; cd "$run"
cp /usr/share/OVMF/OVMF_VARS_4M.fd vars.fd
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
    grep -aE "AWAI_UEFI|EFIVAR|Access Denied|BdsDxe: (failed|starting)|STOPPED|rror" "serial-$1.log" | cut -c1-160 | tail -20 || true
}
boot 1-enroll "$uki" 120
boot 2-unsigned-after "$uki" 40
if [ -n "$signed" ]; then boot 3-signed-after "$signed" 40; fi
