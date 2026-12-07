#!/usr/bin/env bash
# AWAI-4316: OVMF check of the RC factory image from compose-rc-factory.sh on a fresh swtpm, Secure Boot enforced.
# The VM variable store holds a VM-only PK/KEK and, as db, the product db certificate given (certs/7735hs-db-v2.pem
# for the positive run, certs/7735hs-db-v1.pem as the negative control, which must refuse the db-v2-signed GBL).
#
#   vm-rc-factory.sh FACTORY.raw DB_CERT.pem [LABEL]
#
# Boots twice from a copy of the image and prints the GBL and kernel markers of each boot.
set -euo pipefail
raw=$(readlink -f "$1") db=$(readlink -f "$2") label=${3:-rc}
c=/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output
tools=$c/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools
export PATH="$tools/usr/bin:$PATH" LD_LIBRARY_PATH="$tools/usr/lib/x86_64-linux-gnu:$tools/usr/lib/x86_64-linux-gnu/swtpm"
enroll=$c/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool; export PYTHONPATH="$enroll/usr/lib/python3/dist-packages"
run=$(mktemp -d "$(dirname "$raw")/vm-$label.XXXXXX"); echo "RUN=$run"; cd "$run"
openssl req -new -x509 -newkey rsa:2048 -sha256 -nodes -days 2 -subj /CN=vm-only-pk/ -keyout k.key -out k.crt >/dev/null 2>&1
g=1cb716c7-5bd2-4c57-893e-90c1432038ec
"$enroll/usr/bin/virt-fw-vars" --input /usr/share/OVMF/OVMF_VARS_4M.fd --output vars.fd \
    --set-pk $g k.crt --add-kek $g k.crt --add-db $g "$db" --secure-boot >/dev/null 2>&1
cp --sparse=always "$raw" disk.raw
mkdir -p tpm
boot() {
  swtpm socket --tpm2 --tpmstate dir=tpm --ctrl type=unixio,path=tpm.sock --pid file=tpm.pid --daemon
  timeout --kill-after=4 "${SECS:-90}" qemu-system-x86_64 -nodefaults -machine q35,accel=kvm,smm=on -cpu host -smp 4 -m 6144 \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
    -drive if=pflash,format=raw,unit=1,file=vars.fd \
    -smbios type=1,uuid=E17C4588-8669-66FC-1CAF-0C47A9609CBF \
    -drive if=none,id=disk,format=raw,file=disk.raw \
    -device nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1 -device nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf \
    -object rng-random,id=rnd,filename=/dev/urandom -device virtio-rng-pci,rng=rnd -device virtio-vga \
    -chardev socket,id=ctpm,path=tpm.sock -tpmdev emulator,id=tpm0,chardev=ctpm -device tpm-tis,tpmdev=tpm0 \
    -display none -no-reboot -serial "file:serial-$1.log" -debugcon file:ovmf-$1.log -global isa-debugcon.iobase=0x402 \
    > "qemu-$1.log" 2>&1 || true
  swtpm_ioctl --unix tpm.sock -s >/dev/null 2>&1 || true
  echo "== $1"
  grep -a -c 'Security Violation\|Access Denied' "ovmf-$1.log" | sed 's/^/ovmf-denied-lines: /' || true
  tr -d '\r' < "serial-$1.log" | grep -aE 'AWAI_EFI_|AVB verification|Booting kernel|Fatal|REFUSED|panicked|unlocked' | cut -c1-150 || true
}
boot 1-first
boot 2-second
rm -f disk.raw
