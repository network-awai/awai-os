#!/usr/bin/env bash
# AWAI-4308 VM check on gad, as run on 2026-12-06 (run4.CUVJKHUx). Paths are the gad workspaces of that day.
# Builds a product VM disk (factory 1796450117 set, grown to the device size), then: normal boot,
# BCB "boot-recovery" (GBL refuses), the misc-only Recovery, product boot again.
# MISC_RECOVERY_EFI must be a VM-only build: the product build refuses the QEMU NVMe id, as it should.
set -euo pipefail
ws=/home/gad/github/workspaces/claude/awai-4308-recovery-bcb
t=/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW
base=/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output
factory="$base/factory-full-v4-1796368467"
rcdir=/home/gad/github/workspaces/claude/awai-3612-rc-seinfo.ExafMG; rv=$t/recovery; tf=/home/gad/github/workspaces/claude/awai-4307-pilot-feed-123/tf-1796450123
src=$t/vm/run.FeuKhMyi/migrate
tpm_tools="$base/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools"
export PATH="$tpm_tools/usr/bin:$PATH"
export LD_LIBRARY_PATH="$tpm_tools/usr/lib/x86_64-linux-gnu:$tpm_tools/usr/lib/x86_64-linux-gnu/swtpm"
umask 077
test "$(df -B1 --output=avail "$ws" | tail -1)" -gt $((60 * 1024 * 1024 * 1024))
run=$(mktemp -d "$ws/run4.XXXXXXXX"); echo "CASE=$run"; cd "$run"
mkdir tpm; cp "$src/tpm/tpm2-00.permall" tpm/; cp "$src/vars.fd" vars.fd
qemu-img convert -O raw "$src/disk.qcow2" disk.raw
put() { dd if="$1" of=disk.raw bs=1M seek=$(( $2 / 2048 )) conv=notrunc,sparse status=none; }
# The factory 1796450117 set, as Recovery v12 writes it, plus the boot image on the device.
put "$rcdir/factory/super.raw" 264192
for s in 25825280 26087424; do put "$rcdir/factory/work/IMAGES/vendor_boot.img" $s; done
for s in 26349568 26611712; do put "$tf/IMAGES/boot.img" $s; done
for s in 26873856 26875904; do put "$rcdir/product-vbmeta-1796450117.img" $s; done
dd if=/dev/zero of=disk.raw bs=1M seek=$((25430016 / 2048)) count=1 conv=notrunc status=none
zstd -dc "$rv/assets-1796450117/metadata-factory.raw.zst" | dd of=disk.raw bs=1M seek=$((25563136 / 2048)) conv=notrunc,sparse status=none
zstd -dc "$rv/assets-1796450117/userdata-factory.raw.zst" | dd of=disk.raw bs=1M seek=$((26877952 / 2048)) conv=notrunc,sparse status=none
put "$rv/ram-v12/bootstate.seed" 60432384
truncate -s 256060514304 disk.raw
sgdisk -e disk.raw >/dev/null
sgdisk -p disk.raw | grep -E "Disk identifier|^Disk disk.raw"
boot() {  # name seconds
    swtpm socket --tpm2 --tpmstate dir=tpm --ctrl type=unixio,path=tpm.sock --pid file=tpm.pid --daemon
    timeout --kill-after=5 "$2" qemu-system-x86_64 -nodefaults -machine q35,accel=kvm,smm=on -cpu host -smp 4 -m 6144 \
        -global driver=cfi.pflash01,property=secure,value=on \
        -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
        -drive if=pflash,format=raw,unit=1,file=vars.fd \
        -drive if=none,id=disk,format=raw,file=disk.raw \
        -device nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1 \
        -device nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d611d54 \
        -object rng-random,id=rnd,filename=/dev/urandom -device virtio-rng-pci,rng=rnd \
        -device virtio-vga -chardev socket,id=ctpm,path=tpm.sock \
        -tpmdev emulator,id=tpm0,chardev=ctpm -device tpm-tis,tpmdev=tpm0 \
        -display none -no-reboot -serial "file:serial-$1.log" > "qemu-$1.log" 2>&1 && rc=0 || rc=$?
    swtpm_ioctl --unix tpm.sock -s >/dev/null 2>&1 || true; sleep 1
    echo "== $1: qemu exit $rc (124 = still running at the time limit)"
    grep -aE "Boot mode from BCB|AVB verification|Booting kernel|Fatal error|unwrap|Resetting" "serial-$1.log" | cut -c1-160 | tail -6 || true
}
misc=$((25430016 * 512))
bcb() { dd if=disk.raw bs=1 skip=$misc count=16 status=none | tr -d "\0"; echo; }
userdata() { dd if=disk.raw bs=1M skip=$((26877952 / 2048)) count=16384 status=none | sha256sum | cut -c1-16; }
recovery() {  # boot the misc-only Recovery from a USB stick, firmware without Secure Boot, as on the device
    rm -rf esp; mkdir -p esp/EFI/BOOT; cp "${MISC_RECOVERY_EFI:?VM-only misc Recovery UKI (its NVMe allow-list includes the QEMU id)}" esp/EFI/BOOT/BOOTX64.EFI
    cp /usr/share/OVMF/OVMF_VARS_4M.fd rvars.fd
    timeout --kill-after=5 120 qemu-system-x86_64 -nodefaults -machine q35,accel=kvm -cpu host -smp 4 -m 4096 \
        -uuid e17c4588-8669-66fc-1caf-0c47a9609d20 \
        -drive if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
        -drive if=pflash,format=raw,unit=1,file=rvars.fd \
        -drive if=none,id=disk,format=raw,file=disk.raw \
        -device nvme,id=awai,serial=LAB-PRODUCT,addr=0x6 -device nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d611d54 \
        -drive if=none,id=media,format=raw,file=fat:rw:esp -device usb-ehci -device usb-storage,drive=media,bootindex=1 \
        -display none -no-reboot -serial file:serial-misc-recovery.log > qemu-misc-recovery.log 2>&1 && rc=0 || rc=$?
    echo "== misc-recovery: qemu exit $rc"
    grep -aE "MISC RECOVERY|Misc recovery|BCB before|MISC_CLEARED|RECOVERY DONE|MISMATCH|FAILED|STOPPED|\+ test|\+ grep" serial-misc-recovery.log | tr -d "\r" | cut -c1-160 | tail -14 || true
}
boot 1-normal 90
printf "boot-recovery" | dd of=disk.raw bs=1 seek=$misc conv=notrunc status=none
printf "recovery\n--wipe_data\n" | dd of=disk.raw bs=1 seek=$((misc + 64)) conv=notrunc status=none
echo "BCB written: $(bcb)"
boot 2-recovery 45
echo "userdata before: $(userdata)"
recovery
echo "BCB after misc recovery: [$(bcb)]"
echo "userdata after: $(userdata)"
boot 3-after-misc-recovery 90
echo REPRO4_DONE
