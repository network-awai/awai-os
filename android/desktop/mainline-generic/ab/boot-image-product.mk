# SPDX-License-Identifier: Apache-2.0
# Inherit after device/mainline/generic/device.mk in the isolated candidate.
ifneq ($(AWAI_GENERIC_AB_BOOT_PACKAGING),true)
  $(error Set AWAI_GENERIC_AB_BOOT_PACKAGING=true in the isolated A/B candidate)
endif

PRODUCT_BUILD_BOOT_IMAGE := true
PRODUCT_BUILD_VENDOR_BOOT_IMAGE := true
PRODUCT_BUILD_INIT_BOOT_IMAGE := false
PRODUCT_BUILD_RAMDISK_IMAGE := true

# First-stage libfstab searches /system/etc, including in the vendor ramdisk.
PRODUCT_COPY_FILES += \
    device/mainline/generic/awai-ab/fstab.generic_awai_ab:$(TARGET_COPY_OUT_VENDOR_RAMDISK)/system/etc/fstab.generic_awai_ab \
    device/mainline/generic/awai-ab/fstab.generic_awai_ab:$(TARGET_COPY_OUT_VENDOR)/etc/fstab.generic_awai_ab \
    device/mainline/generic/awai-ab/init.awai_ab_persist.rc:$(TARGET_COPY_OUT_VENDOR)/etc/init/init.awai_ab_persist.rc

# The verified first-stage path skips the legacy system_ext init overlay.
# Keep the override in system_ext so init can replace the platform service
# within the same Treble subcontext before apexd-bootstrap.
PRODUCT_COPY_FILES += \
    device/mainline/generic/configs/init/init_dev_config_override.rc:$(TARGET_COPY_OUT_SYSTEM_EXT)/etc/init/init_dev_config_override.rc
