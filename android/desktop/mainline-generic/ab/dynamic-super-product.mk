# SPDX-License-Identifier: Apache-2.0
ifneq ($(AWAI_GENERIC_AB_BOOT_PACKAGING),true)
  $(error Stage the Generic A/B candidate before configuring its super geometry)
endif

PRODUCT_USE_DYNAMIC_PARTITIONS := true
PRODUCT_RETROFIT_DYNAMIC_PARTITIONS := false
PRODUCT_VIRTUAL_AB_OTA := false
PRODUCT_VIRTUAL_AB_OTA_RETROFIT := false
PRODUCT_BUILD_SUPER_EMPTY_IMAGE := true

TARGET_BOOT_HAL := grub
include device/mainline/common/optional/boot-hal_grub/product.mk
TARGET_USES_MAINLINE_COMMON_AB_DEFS := true
include device/mainline/common/optional/ab/product.mk
