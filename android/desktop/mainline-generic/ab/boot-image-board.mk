# SPDX-License-Identifier: Apache-2.0
# Include after the Generic x86_64 or arm64 BoardConfig and candidate partition sizes.
ifeq ($(filter Generic_x86_64 Generic_arm64,$(TARGET_DEVICE)),)
  $(error This boot packaging is specific to Generic_x86_64 and Generic_arm64)
endif
ifneq ($(AWAI_GENERIC_AB_BOOT_PACKAGING),true)
  $(error Set AWAI_GENERIC_AB_BOOT_PACKAGING=true in the isolated A/B candidate)
endif
ifeq ($(strip $(BOARD_BOOTIMAGE_PARTITION_SIZE)),)
  $(error Supply the candidate GPT boot partition size)
endif
ifeq ($(strip $(BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE)),)
  $(error Supply the candidate GPT vendor_boot partition size)
endif
ifeq ($(strip $(AWAI_GENERIC_AB_AVB_KEY_PATH)),)
  $(error Supply the root AVB signing key with AWAI_GENERIC_AB_AVB_KEY_PATH)
endif
ifneq ($(strip $(filter /%,$(AWAI_GENERIC_AB_AVB_KEY_PATH))$(findstring /../,/$(AWAI_GENERIC_AB_AVB_KEY_PATH)/)),)
  $(error Point AWAI_GENERIC_AB_AVB_KEY_PATH at a path inside the private build source root)
endif
ifneq ($(findstring external/avb/test/data/,$(AWAI_GENERIC_AB_AVB_KEY_PATH)),)
  $(error Stock AVB test-key paths are unavailable for the candidate)
endif
ifneq ($(filter-out $(AWAI_GENERIC_AB_AVB_KEY_PATH),$(BOARD_AVB_KEY_PATH)),)
  $(error Existing BOARD_AVB_KEY_PATH conflicts with the candidate key)
endif
BOARD_AVB_KEY_PATH := $(AWAI_GENERIC_AB_AVB_KEY_PATH)
ifeq ($(filter SHA256_RSA2048 SHA256_RSA4096 SHA256_RSA8192,$(BOARD_AVB_ALGORITHM)),)
  $(error Supply a SHA256 RSA root AVB signing algorithm for the candidate)
endif
ifeq ($(strip $(BOARD_AVB_ROLLBACK_INDEX)),)
  $(error Supply the root AVB rollback index for the candidate)
endif

ifneq ($(strip $(BOARD_BOOTCONFIG_FILE)),)
  $(error Use BOARD_BOOTCONFIG for the isolated candidate so the loader fields can be removed)
endif

BOARD_BOOT_HEADER_VERSION := 4
BOARD_KERNEL_PAGESIZE := 4096
BOARD_MKBOOTIMG_ARGS += --header_version $(BOARD_BOOT_HEADER_VERSION)
BOARD_AVB_ENABLE := true
BOARD_VENDOR_SEPOLICY_DIRS += device/mainline/generic/awai-ab/sepolicy

ifeq ($(AWAI_GENERIC_AB_VENDOR_BOOT_RECOVERY),true)
  BOARD_USES_RECOVERY_AS_BOOT :=
  BOARD_RECOVERYIMAGE_PARTITION_SIZE :=
  BOARD_MOVE_RECOVERY_RESOURCES_TO_VENDOR_BOOT := true
  BOARD_INCLUDE_RECOVERY_RAMDISK_IN_VENDOR_BOOT := true
endif

# First-stage init needs the NVMe disk before it can mount the A/B partitions.
# The Generic boot module collector already includes the NVMe driver and dependencies.
BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD := $(filter-out nvme.ko,$(BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD)) nvme.ko

# The trusted loader must supply the selected slot and verified boot state.
awai_ab_loader_settings := androidboot.awai_ab_handoff=% androidboot.boot_part_uuid=% \
    androidboot.awai_ab_persist_part_uuid=% \
    androidboot.slot_suffix=% androidboot.verifiedbootstate=% androidboot.veritymode=% \
    androidboot.vbmeta.% androidboot.fstab_suffix=% androidboot.selinux=%
ifeq ($(TARGET_BUILD_VARIANT),user)
    # The pinned Generic file imports legacy properties and sets adbd's TCP port to 5555.
    TARGET_PRODUCT_PROP := $(filter-out device/mainline/generic/configs/properties/product.prop,$(TARGET_PRODUCT_PROP))
    awai_ab_loader_settings += androidboot.insecure_adb=% androidboot.first_stage_console=%
endif
# The A/B product carries PC firmware in the AVB-verified vendor partition.
BOARD_KERNEL_CMDLINE := $(filter-out $(awai_ab_loader_settings) firmware_class.path=%,$(BOARD_KERNEL_CMDLINE)) firmware_class.path=/vendor/firmware
BOARD_BOOTCONFIG := $(filter-out $(awai_ab_loader_settings),$(BOARD_BOOTCONFIG))
BOARD_BOOTCONFIG += androidboot.fstab_suffix=generic_awai_ab
