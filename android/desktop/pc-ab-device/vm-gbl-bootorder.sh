#!/usr/bin/env bash
# AWAI-4327: does a firmware boot-order change after commissioning break the next boot?
#
#   vm-gbl-bootorder.sh FACTORY.raw DB_CERT.pem [LABEL] [SEQUENCE]
#
# Same VM as vm-rc-factory.sh (OVMF with Secure Boot enforced, VM-only PK/KEK, the given product db certificate,
# a fresh swtpm), booted once per word of SEQUENCE (default "disk disk pxe disk"):
#   disk  the NVMe is the only boot option.
#   pxe   a virtio-net PXE option comes first (bootindex 0) on a restricted user network with no boot file, so the
#         firmware tries and gives up on PXE and then starts the NVMe. This is what the 7735HS does with its shipped
#         order "PXE IPv4, PXE IPv6, UEFI OS", and it changes what PCR4 records before the GBL starts.
#   swap  no boot: replace EFI/BOOT/BOOTX64.EFI and AWAI-NVME-V4.EFI on the disk copy's ESP with $SWAP_EFI (another
#         signed GBL, for example one with a different PCR 13 policy epoch, AWAI-4329). Needs root for losetup.
# For each boot it prints the GBL markers, AVB, the kernel handoff, any refusal or panic, and how often the GBL
# started (more than once means firmware restarted it).
set -euo pipefail
raw=$(readlink -f "$1") db=$(readlink -f "$2") label=${3:-bootorder} sequence=${4:-disk disk pxe disk}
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
n=0
for kind in $sequence; do
  n=$((n + 1)); name=$n-$kind
  case $kind in
    disk) net=() ;;
    pxe) net=(-netdev user,id=n0,restrict=on -device virtio-net-pci,netdev=n0,bootindex=0) ;;
    swap)
      loop=$(losetup -P --show -f disk.raw); mkdir -p esp; mount "${loop}p1" esp
      cp "$(readlink -f "$SWAP_EFI")" esp/EFI/BOOT/BOOTX64.EFI; cp esp/EFI/BOOT/BOOTX64.EFI esp/EFI/BOOT/AWAI-NVME-V4.EFI
      sha256sum esp/EFI/BOOT/BOOTX64.EFI esp/EFI/BOOT/AWAI-NVME-V4.EFI; umount esp; losetup -d "$loop"
      echo "== $name"; continue ;;
    *) echo "unknown boot kind $kind" >&2; exit 2 ;;
  esac
  swtpm socket --tpm2 --tpmstate dir=tpm --ctrl type=unixio,path=tpm.sock --pid file=tpm.pid --daemon
  timeout --kill-after=4 "${SECS:-120}" qemu-system-x86_64 -nodefaults -machine q35,accel=kvm,smm=on -cpu host -smp 4 -m 6144 \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
    -drive if=pflash,format=raw,unit=1,file=vars.fd \
    -smbios type=1,uuid=E17C4588-8669-66FC-1CAF-0C47A9609CBF \
    -drive if=none,id=disk,format=raw,file=disk.raw \
    -device nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1 -device nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf \
    "${net[@]}" \
    -object rng-random,id=rnd,filename=/dev/urandom -device virtio-rng-pci,rng=rnd -device virtio-vga \
    -chardev socket,id=ctpm,path=tpm.sock -tpmdev emulator,id=tpm0,chardev=ctpm -device tpm-tis,tpmdev=tpm0 \
    -display none -no-reboot -serial "file:serial-$name.log" \
    > "qemu-$name.log" 2>&1 || true
  swtpm_ioctl --unix tpm.sock -s >/dev/null 2>&1 || true
  echo "== $name"
  tr -d '\r' < "serial-$name.log" \
    | grep -aE 'AWAI_EFI_|AVB verification|Booting kernel|Fatal|REFUSED|panicked|Resetting|Access Denied|PXE|BdsDxe: failed' | cut -c1-150 || true
  echo "GBL_STARTS=$(grep -ac 'Generic Bootloader (GBL)' "serial-$name.log" || true)"
done
rm -f disk.raw
