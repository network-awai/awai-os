#!/usr/bin/env bash
# AWAI-4316: VM rehearsal of the whole recovery chain for unit 7735hs-609d34 (unit #2), before any product signature.
# One VM, one swtpm, one copy-on-write disk, in order:
#   1 v4-commission   NVMe boot of V4 (VM-key signed) on the factory disk: creates NV 24/25 bound to PCR4+7
#   2 inventory       USB inventory v3 (609d34 identity): reads the NV24/25 policy digest of this VM
#   -                 build a migration GBL whose source policy is that digest (same profile as v4mig-609d34 otherwise)
#   3 esp-before-dbx  USB ESP recovery: must refuse (234f9573 not in dbx), no write
#   4 dbx-append      USB append UKI with the real KEK-v1-signed production-dbx.auth (APPEND_WRITE)
#   5 v4-after-dbx    NVMe boot: V4 must be refused by the firmware
#   6 esp-recovery    USB ESP recovery, R pressed: writes the migration GBL to the ESP and reads it back
#   7 recovery-v13    USB Recovery v13 (VM-only wwid variant): writes Android RC 1796450117 (v2 AVB) and reads it back
#   8 migrate         NVMe boot of the migration GBL: expect migration 24/25 -> 28/29 and the kernel handoff
#   9 again           NVMe boot again: expect the enrolled path, kernel handoff
# Variable store: product PK v1, KEK v1, db v1, plus a VM-only db key that stands in for db v2 and signs every EFI here.
# Deviation from the unit: the unit commissioned V4 under db v1 only and appended db v2 later; here the VM key is in db from the start.
# Usage: only through its OSDK Action (sign-publish.mts validate --action script --spec vm-chain-609d34); run
# directly, the guard below exits 64 (run-guard.mts: receipt, journal, program SHA-256 and argv).
set -euo pipefail
"${AWAI_OSDK_NODE:-node}" "$(dirname "$0")/../osdk/run-guard.mts" check \
  --program android/desktop/pc-ab-device/uefi-keys/vm-chain-609d34.sh --file "$0" -- "$@" || exit 64
c=/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output
w=/home/gad/github/workspaces/claude/awai-4316-uefi-enroll
g=$w/gbl-v4p-v2key
keys=$w/dbv2/keys
rec=$w/rec-609d34
raw=$c/factory-full-v4-1796368467/Awai-7735HS-1796368467-Factory-V4.raw
espimg=$c/factory-full-v4-1796368467/product-esp.img
v4=$c/awai-3612-boot-console.fcHG9kae/v4-exact-readback.efi
inv=$w/inv-609d34/Awai-7735HS-TPM-Inventory-v3-609d34-unsigned.efi
dbxauth=$c/awai-3612-esp-recovery.LpbXqiAs/production-dbx.auth
llvm=$g/bazel-out-base/external/gbl++gbl_repositories_ext+llvm_linux_x86_64_prebuilts/bin
tools=$c/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools
export PATH="$tools/usr/bin:$PATH" LD_LIBRARY_PATH="$tools/usr/lib/x86_64-linux-gnu:$tools/usr/lib/x86_64-linux-gnu/swtpm"
enroll=$c/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool; export PYTHONPATH="$enroll/usr/lib/python3/dist-packages"
run=$(mktemp -d $w/vm-chain-609d34.XXXXXX); echo "RUN=$run"; cd "$run"
openssl req -new -x509 -newkey rsa:2048 -sha256 -nodes -days 2 -subj /CN=vm-only-db-v2-standin/ -keyout k.key -out k.crt >/dev/null 2>&1
sign() { sbsign --key k.key --cert k.crt --output "$2" "$1" >/dev/null; }
cp "$v4" v4u.efi; sbattach --remove v4u.efi; sign v4u.efi v4.efi
sign "$inv" inv.efi
sign "$rec/VM-ONLY-609d34-Recovery-v13-unsigned.efi" recovery.efi
o=be14fb36-7fbf-4c56-8b75-98bc1e7a0001
$enroll/usr/bin/virt-fw-vars --input /usr/share/OVMF/OVMF_VARS_4M.fd --output vars.fd \
    --set-pk $o "$keys/certs/7735hs-PK-v1.pem" --add-kek $o "$keys/certs/7735hs-KEK-v1.pem" \
    --add-db $o "$keys/certs/7735hs-db-v1.pem" --add-db $o k.crt --secure-boot >/dev/null 2>&1
# Device-sized disk (256060514304 bytes, as Recovery v13 checks), GPT backup header moved to the end; GUIDs unchanged.
cp --sparse=always "$raw" disk.raw; truncate -s 256060514304 disk.raw; sgdisk -e disk.raw >/dev/null
sgdisk -p disk.raw | grep -Fx "Disk identifier (GUID): DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"
qemu-img create -q -f qcow2 -F raw -b disk.raw disk.qcow2
cp --sparse=always "$espimg" esp.img; mkdir -p m; mount -o loop esp.img m
for x in BOOTX64.EFI AWAI-NVME-V4.EFI; do test -f m/EFI/BOOT/$x && cp v4.efi m/EFI/BOOT/$x; done; umount m
qemu-io -f qcow2 -c "write -q -s esp.img 1M 128M" disk.qcow2
mkdir -p tpm
port=$((18800 + RANDOM % 100))
python3 "$rec/serve-recovery.py" "$rec/assets" 127.0.0.1 $port 127.0.0.1 > serve.log 2>&1 & server=$!
trap 'kill $server 2>/dev/null || true' EXIT

# boot NAME SECS [USB-EFI]   with USB-EFI the stick is first in boot order; without it only the NVMe is attached
boot() {
  local name=$1 secs=$2 efi=${3:-} usb=()
  if [ -n "$efi" ]; then
    rm -rf media; mkdir -p media/EFI/BOOT; cp "$efi" media/EFI/BOOT/BOOTX64.EFI
    usb=(-drive if=none,id=usb,format=raw,file=fat:rw:media -device usb-storage,drive=usb,bootindex=1)
  fi
  swtpm socket --tpm2 --tpmstate dir=tpm --ctrl type=unixio,path=tpm.sock --pid file=tpm.pid --daemon
  timeout --kill-after=5 "$secs" qemu-system-x86_64 -nodefaults -machine q35,accel=kvm,smm=on -cpu host -smp 4 -m 6144 \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
    -drive if=pflash,format=raw,unit=1,file=vars.fd \
    -smbios type=1,uuid=C918AE26-AFDD-61FE-9693-0C47A9609D34 \
    -device qemu-xhci -device usb-kbd "${usb[@]}" \
    -drive if=none,id=disk,format=qcow2,file=disk.qcow2 \
    -device nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=2 -device nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x30290e31c0611d54 \
    -netdev "user,id=n,net=10.10.10.0/24,host=10.10.10.2,restrict=on,guestfwd=tcp:10.10.10.22:8779-cmd:nc 127.0.0.1 $port" -device virtio-net-pci,netdev=n \
    -object rng-random,id=rnd,filename=/dev/urandom -device virtio-rng-pci,rng=rnd -device virtio-vga \
    -chardev socket,id=ctpm,path=tpm.sock -tpmdev emulator,id=tpm0,chardev=ctpm -device tpm-tis,tpmdev=tpm0 \
    -monitor unix:mon.sock,server,nowait \
    -display none -no-reboot -serial file:serial-$name.log > qemu-$name.log 2>&1 && rc=0 || rc=$?
  swtpm_ioctl --unix tpm.sock -s >/dev/null 2>&1 || true
  cp vars.fd "vars-after-$name.fd"
  echo "== $name (qemu exit $rc)"
  tr -d '\r' < serial-$name.log | grep -aE 'AWAI_|CHECK_|NV2|Security Violation|Access Denied|AVB verification|Booting kernel|Fatal|panicked|MISMATCH|WRITING|RESETTING|READBACK|RECOVERY (DONE|STOPPED)|NO_GAD|FAILED|EFIVAR' | cut -c1-150 | tail -30 || true
}
# key NAME WAIT-FOR-TEXT KEY   in the background: wait for text on the serial log, then press KEY through the monitor
key() {
  ( for i in $(seq 1 240); do
      if tr -d '\r' < "serial-$1.log" 2>/dev/null | grep -aq "$2"; then
        sleep 1; printf 'sendkey %s\n' "$3" | nc -q 1 -U mon.sock >/dev/null 2>&1; exit 0; fi
      sleep 0.5
    done ) &
}

boot 1-v4-commission 60
boot 2-inventory 30 inv.efi
digest=$(tr -d '\r' < serial-2-inventory.log | sed -n 's/^NV24 POLICY: \([0-9a-f]\{64\}\)$/\1/p' | head -1)
test "$(tr -d '\r' < serial-2-inventory.log | sed -n 's/^NV25 POLICY: //p' | head -1)" = "$digest"
echo "VM_SOURCE_POLICY=$digest"
bytes=$(echo "$digest" | sed 's/../0x&, /g; s/, $//')
sed "s/\.policy_digest = { [^}]* }/.policy_digest = { $bytes }/" "$g/v4mig-609d34-profile.c" > "$g/v4mig-chain-profile.c"
diff "$g/v4mig-609d34-profile.c" "$g/v4mig-chain-profile.c" || true
(cd "$g" && sudo -u gad env HOME=$w/githome bash build.sh v4mig-chain v4mig-chain-profile.c) > build-gbl.log 2>&1 || { tail -20 build-gbl.log; exit 1; }
tail -2 build-gbl.log
sign "$g/v4mig-chain-unsigned.efi" gbl.efi
python3 "$g/android/desktop/mainline-generic/efi/build-esp-recovery.py" --gbl "$g/gbl-v4mig-609d34/gbl" --llvm-bin "$llvm" \
    --product-efi gbl.efi --cert k.crt --eui 541d61c0310e2930 --esp-guid 622834EC-24EA-4836-8754-89340ED29701 \
    --predecessor 234f9573f7dae65fc54e4cad5b6647dfe390467d82940527205d6402c40d5e69 --output esp-recovery-unsigned.efi
sign esp-recovery-unsigned.efi esp-recovery.efi
printf '%s' 234f9573f7dae65fc54e4cad5b6647dfe390467d82940527205d6402c40d5e69 | xxd -r -p > v4-hash.bin
SERIAL=1 bash "$keys/build-append-uki.sh" dbx-append-unsigned.efi "dbx=v4-hash.bin:$dbxauth" > build-dbx.log 2>&1 || { cat build-dbx.log; exit 1; }
cat build-dbx.log
sign dbx-append-unsigned.efi dbx-append.efi

boot 3-esp-before-dbx 30 esp-recovery.efi
boot 4-dbx-append 120 dbx-append.efi
boot 5-v4-after-dbx 30
key 6-esp-recovery AWAI_ESP_RECOVERY_READY r
key 6-esp-recovery "press Enter to restart" ret
boot 6-esp-recovery 60 esp-recovery.efi
boot 7-recovery-v13 700 recovery.efi
boot 8-migrate 90
boot 9-again 90
sha256sum tpm/* gbl.efi esp-recovery*.efi dbx-append*.efi recovery.efi inv.efi v4.efi > SHA256SUMS
echo CHAIN_DONE
