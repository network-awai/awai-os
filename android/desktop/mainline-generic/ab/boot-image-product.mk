# SPDX-License-Identifier: Apache-2.0
# Inherit after device/mainline/generic/device.mk in the isolated candidate.
ifneq ($(AWAI_GENERIC_AB_BOOT_PACKAGING),true)
  $(error Set AWAI_GENERIC_AB_BOOT_PACKAGING=true in the isolated A/B candidate)
endif

PRODUCT_BUILD_BOOT_IMAGE := true
PRODUCT_BUILD_VENDOR_BOOT_IMAGE := true
PRODUCT_BUILD_INIT_BOOT_IMAGE := false
PRODUCT_BUILD_RAMDISK_IMAGE := true

awai_ab_boot_packaging_dir := $(call my-dir)

# First-stage libfstab searches /system/etc, including in the vendor ramdisk.
PRODUCT_COPY_FILES += \
    $(awai_ab_boot_packaging_dir)/fstab.generic_awai_ab:$(TARGET_COPY_OUT_VENDOR_RAMDISK)/system/etc/fstab.generic_awai_ab
