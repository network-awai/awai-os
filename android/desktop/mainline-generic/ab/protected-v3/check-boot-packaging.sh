#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "Usage: $0 PINNED_BUILT_LINEAGE_SOURCE OUTPUT_DIRECTORY" >&2
    exit 2
fi

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_root=$(cd -- "$1" && pwd)
if [[ $(git -C "$source_root/system/tools/mkbootimg" rev-parse HEAD) != \
      4a27dd13adf9846e12d585d6fe99a375ebb58396 ]]; then
    echo "Use the pinned mkbootimg source checkout." >&2
    exit 1
fi
mkdir -p -- "$2"
output=$(cd -- "$2" && pwd)
fixture=$(mktemp -d "$output/generic-boot.XXXXXXXX")
cd -- "$fixture"

cat > fixture.mk <<'MAKE'
TARGET_DEVICE := Generic_x86_64
TARGET_COPY_OUT_VENDOR_RAMDISK := vendor_ramdisk
TARGET_COPY_OUT_VENDOR := vendor
TARGET_COPY_OUT_SYSTEM_EXT := system/system_ext
BOARD_BOOTIMAGE_PARTITION_SIZE := 1048576
BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := 1048576
BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD := erofs.ko ext4.ko
BOARD_KERNEL_CMDLINE := androidboot.verifiedbootstate=orange androidboot.selinux=permissive rdinit=/system/bin/generic_init androidboot.slot_suffix=_b firmware_class.path=/mnt/vendor/firmware/
BOARD_BOOTCONFIG := androidboot.fstab_suffix=legacy androidboot.awai_ab_handoff=stale androidboot.boot_part_uuid=stale androidboot.awai_ab_persist_part_uuid=stale androidboot.vbmeta.digest=stale
TARGET_PRODUCT_PROP := vendor/other/product.prop device/mainline/generic/configs/properties/product.prop
ifeq ($(CHECK_RELEASE_ADB),true)
BOARD_KERNEL_CMDLINE += androidboot.insecure_adb=true
BOARD_BOOTCONFIG += androidboot.first_stage_console=3
endif
ifneq ($(PRODUCT_ONLY),true)
include $(PACKAGING)/../boot-image-board.mk
endif
include $(PACKAGING)/boot-image-product.mk
.PHONY: check
check:
	@test '$(BOARD_BOOT_HEADER_VERSION):$(BOARD_KERNEL_PAGESIZE):$(BOARD_AVB_ENABLE)' = '4:4096:true'
	@test '$(PRODUCT_BUILD_BOOT_IMAGE):$(PRODUCT_BUILD_VENDOR_BOOT_IMAGE):$(PRODUCT_BUILD_INIT_BOOT_IMAGE)' = 'true:true:false'
	@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init firmware_class.path=/vendor/firmware'
	@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.fstab_suffix=generic_awai_ab'
	@test '$(BOARD_AVB_KEY_PATH)' = 'key.pem'
	@test '$(BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD)' = 'erofs.ko ext4.ko nvme.ko'
	@test '$(filter-out %/init_dev_config_override.rc,$(PRODUCT_COPY_FILES))' = 'device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor_ramdisk/system/etc/fstab.generic_awai_ab device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor/etc/fstab.generic_awai_ab device/mainline/generic/awai-ab/init.awai_ab_persist.rc:system/system_ext/etc/init/init.awai_ab_persist.rc'
	@test '$(filter %/init_dev_config_override.rc,$(PRODUCT_COPY_FILES))' = 'device/mainline/generic/awai-ab/init_dev_config_override.rc:system/system_ext/etc/init/init_dev_config_override.rc'
	@test '$(BOARD_VENDOR_SEPOLICY_DIRS)' = 'device/mainline/generic/awai-ab/sepolicy'
.PHONY: check-release-adb
check-release-adb:
	@test '$(TARGET_PRODUCT_PROP)' = 'vendor/other/product.prop'
	@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init firmware_class.path=/vendor/firmware'
	@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.fstab_suffix=generic_awai_ab'
.PHONY: check-development-adb
check-development-adb:
	@test '$(TARGET_PRODUCT_PROP)' = 'vendor/other/product.prop device/mainline/generic/configs/properties/product.prop'
	@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init androidboot.insecure_adb=true firmware_class.path=/vendor/firmware'
	@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.first_stage_console=3 androidboot.fstab_suffix=generic_awai_ab'
MAKE
if make --no-print-directory -f fixture.mk PACKAGING="$here" check > opt-in-negative.txt 2>&1; then
    echo "FAIL: candidate packaging must require opt-in" >&2
    exit 1
fi
grep -q 'Set AWAI_GENERIC_AB_BOOT_PACKAGING=true' opt-in-negative.txt
if make --no-print-directory -f fixture.mk PACKAGING="$here" PRODUCT_ONLY=true check > product-negative.txt 2>&1; then
    echo "FAIL: product fragment must require opt-in independently" >&2
    exit 1
fi
grep -q 'Set AWAI_GENERIC_AB_BOOT_PACKAGING=true' product-negative.txt
if make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
    BOARD_AVB_KEY_PATH=inherited-test-key.pem BOARD_AVB_ALGORITHM=SHA256_RSA2048 BOARD_AVB_ROLLBACK_INDEX=7 check > key-negative.txt 2>&1; then
    echo "FAIL: candidate packaging must require a key" >&2
    exit 1
fi
grep -q 'Supply the root AVB signing key' key-negative.txt
if make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
    AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem BOARD_AVB_KEY_PATH=inherited-test-key.pem \
    BOARD_AVB_ALGORITHM=SHA256_RSA2048 BOARD_AVB_ROLLBACK_INDEX=7 check > key-conflict.txt 2>&1; then
    echo "FAIL: conflicting root key was accepted" >&2
    exit 1
fi
grep -q 'Existing BOARD_AVB_KEY_PATH conflicts' key-conflict.txt
if make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
    AWAI_GENERIC_AB_AVB_KEY_PATH=external/avb/test/data/testkey_rsa4096.pem \
    BOARD_AVB_ALGORITHM=SHA256_RSA4096 BOARD_AVB_ROLLBACK_INDEX=7 check > stock-key.txt 2>&1; then
    echo "FAIL: a stock AOSP test key path was accepted" >&2
    exit 1
fi
grep -q 'Stock AVB test-key paths are unavailable' stock-key.txt
for outside in /outside/key.pem ../outside/key.pem; do
    if make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
        AWAI_GENERIC_AB_AVB_KEY_PATH="$outside" BOARD_AVB_ALGORITHM=SHA256_RSA2048 \
        BOARD_AVB_ROLLBACK_INDEX=7 check > outside-key.txt 2>&1; then
        echo "FAIL: key path outside the isolated source root was accepted" >&2
        exit 1
    fi
    grep -q 'Point AWAI_GENERIC_AB_AVB_KEY_PATH at a path inside' outside-key.txt
done
if make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
    AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem BOARD_AVB_ALGORITHM=NONE BOARD_AVB_ROLLBACK_INDEX=7 check > algorithm-negative.txt 2>&1; then
    echo "FAIL: candidate packaging must reject unsigned AVB" >&2
    exit 1
fi
grep -q 'Supply a SHA256 RSA root AVB signing algorithm' algorithm-negative.txt
make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
    AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem BOARD_AVB_ALGORITHM=SHA256_RSA2048 BOARD_AVB_ROLLBACK_INDEX=7 check
echo "PASS: isolated build settings select signed v4 boot, vendor_boot and no init_boot"
for variant in user userdebug; do
    goal=check-release-adb
    if [[ $variant == userdebug ]]; then goal=check-development-adb; fi
    make --no-print-directory -f fixture.mk PACKAGING="$here" AWAI_GENERIC_AB_BOOT_PACKAGING=true \
        AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem BOARD_AVB_ALGORITHM=SHA256_RSA2048 \
        BOARD_AVB_ROLLBACK_INDEX=7 TARGET_BUILD_VARIANT="$variant" CHECK_RELEASE_ADB=true "$goal"
done
echo "PASS: only the candidate user variant excludes Generic debug properties and launch arguments"
"$source_root/out/host/linux-x86/bin/host_init_verifier" "$here/init.awai_ab_persist.rc"
echo "PASS: Android init accepts the post-policy persist mount action"

verifier="$source_root/out/host/linux-x86/bin/host_init_verifier"
hardware_rc="$here/init_dev_config_override.rc"
mkdir -p init-layout/{system,system_ext,vendor}/etc/init
sed -n '/^service init_dev_config /,/^$/p' "$source_root/system/core/rootdir/init.rc" \
    > init-layout/system/etc/init/platform-service.rc
grep -q '^service init_dev_config ' init-layout/system/etc/init/platform-service.rc
cp -- "$hardware_rc" init-layout/vendor/etc/init/
if "$verifier" --out_system "$fixture/init-layout/system" \
    --out_vendor "$fixture/init-layout/vendor" > treble-negative.txt 2>&1; then
    echo "FAIL: Android init accepted a cross-Treble service override" >&2
    exit 1
fi
grep -q 'across the treble boundary' treble-negative.txt
mv -- init-layout/vendor/etc/init/init_dev_config_override.rc init-layout/system_ext/etc/init/
"$verifier" --out_system "$fixture/init-layout/system" --out_system_ext "$fixture/init-layout/system_ext"
echo "PASS: system_ext can override the platform hardware detector"

mkbootimg="$source_root/system/tools/mkbootimg/mkbootimg.py"
unpack_bootimg="$source_root/system/tools/mkbootimg/unpack_bootimg.py"
mkbootfs="$source_root/out/host/linux-x86/bin/mkbootfs"
avbtool="$source_root/out/host/linux-x86/bin/avbtool"

# Pack small stand-ins for the candidate kernel and Android init binary.
mkdir -p generic/system/bin vendor/system/etc
printf 'kernel fixture\n' > kernel
printf 'generic_init fixture\n' > generic/system/bin/generic_init
chmod 0755 generic/system/bin/generic_init
cp -- "$here/fstab.generic_awai_ab" vendor/system/etc
"$mkbootfs" generic | gzip -n > generic_ramdisk.gz
"$mkbootfs" vendor | gzip -n > vendor_ramdisk.gz
printf 'androidboot.fstab_suffix = "generic_awai_ab"\n' > vendor_bootconfig.txt

python3 "$mkbootimg" --header_version 4 --kernel kernel --ramdisk generic_ramdisk.gz --output boot.img
python3 "$mkbootimg" --header_version 4 --pagesize 4096 --vendor_boot vendor_boot.img \
    --vendor_cmdline 'rdinit=/system/bin/generic_init' --vendor_bootconfig vendor_bootconfig.txt \
    --vendor_ramdisk vendor_ramdisk.gz

python3 "$unpack_bootimg" --boot_img boot.img --out unpacked/boot > boot-header.txt
python3 "$unpack_bootimg" --boot_img vendor_boot.img --out unpacked/vendor > vendor-boot-header.txt
cmp -- kernel unpacked/boot/kernel
cmp -- generic_ramdisk.gz unpacked/boot/ramdisk
cmp -- vendor_ramdisk.gz unpacked/vendor/vendor_ramdisk00
cmp -- vendor_bootconfig.txt unpacked/vendor/bootconfig
gzip -dc unpacked/vendor/vendor_ramdisk00 | cpio --quiet -i --to-stdout system/etc/fstab.generic_awai_ab > extracted-fstab
cmp -- "$here/fstab.generic_awai_ab" extracted-fstab
gzip -dc unpacked/boot/ramdisk | cpio --quiet -i --to-stdout system/bin/generic_init > extracted-init
cmp -- generic/system/bin/generic_init extracted-init
echo "PASS: v4 boot and vendor_boot embed the expected init and fstab separately"

# Ephemeral fixture keys and partitions. Runtime AVB boot metadata must come
# from the verified chain and must not be baked into vendor_boot.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out key.pem 2> key-generation.log
chmod 0600 key.pem
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out wrong-key.pem 2>> key-generation.log
chmod 0600 wrong-key.pem
"$avbtool" add_hash_footer --image boot.img --partition_name boot --partition_size 1048576
"$avbtool" add_hash_footer --image vendor_boot.img --partition_name vendor_boot --partition_size 1048576
"$avbtool" make_vbmeta_image --output vbmeta.img --key key.pem --algorithm SHA256_RSA2048 \
    --rollback_index 7 --include_descriptors_from_image boot.img \
    --include_descriptors_from_image vendor_boot.img
"$avbtool" verify_image --image vbmeta.img --key key.pem > avb-verify.txt
"$avbtool" info_image --image vbmeta.img > vbmeta-info.txt
grep -Eq '^Rollback Index:[[:space:]]+7$' vbmeta-info.txt
"$avbtool" calculate_vbmeta_digest --image vbmeta.img --hash_algorithm sha256 > vbmeta-digest.txt

if "$avbtool" verify_image --image vbmeta.img --key wrong-key.pem > wrong-key.txt 2>&1; then
    echo "FAIL: wrong root key was accepted" >&2
    exit 1
fi
grep -q 'does not match given key' wrong-key.txt

for part in boot vendor_boot; do
    mv -- "$part.img" "$part.valid.img"
    cp -- "$part.valid.img" "$part.img"
    # Mutate an authenticated byte past each image's header.
    printf 'X' | dd of="$part.img" bs=1 seek=4096 conv=notrunc status=none
    if "$avbtool" verify_image --image vbmeta.img --key key.pem > "$part.tamper.txt" 2>&1; then
        echo "FAIL: tampered $part image was accepted" >&2
        exit 1
    fi
    grep -q 'digest of .* does not match' "$part.tamper.txt"
    mv -- "$part.valid.img" "$part.img"
done
"$avbtool" verify_image --image vbmeta.img --key key.pem >> avb-verify.txt
echo "PASS: root key and both partition descriptors rejected negative controls"
echo "Fixture: $fixture"
