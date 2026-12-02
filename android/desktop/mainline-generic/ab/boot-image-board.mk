# SPDX-License-Identifier: Apache-2.0
# Include after the Generic x86_64 BoardConfig and candidate partition sizes.
ifneq ($(TARGET_DEVICE),Generic_x86_64)
  $(error This boot packaging is specific to Generic_x86_64)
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
ifeq ($(strip $(BOARD_AVB_KEY_PATH)),)
  $(error Supply the root AVB signing key for the candidate)
endif
ifeq ($(filter SHA256_RSA2048 SHA256_RSA4096 SHA256_RSA8192,$(BOARD_AVB_ALGORITHM)),)
  $(error Supply a SHA256 RSA root AVB signing algorithm for the candidate)
endif
ifeq ($(strip $(BOARD_AVB_ROLLBACK_INDEX)),)
  $(error Supply the root AVB rollback index for the candidate)
endif

BOARD_BOOT_HEADER_VERSION := 4
BOARD_KERNEL_PAGESIZE := 4096
BOARD_MKBOOTIMG_ARGS += --header_version $(BOARD_BOOT_HEADER_VERSION)
BOARD_AVB_ENABLE := true

# The trusted loader must supply the selected slot and verified boot state.
BOARD_KERNEL_CMDLINE := $(filter-out androidboot.verifiedbootstate=% androidboot.fstab_suffix=%,$(BOARD_KERNEL_CMDLINE))
BOARD_BOOTCONFIG += androidboot.fstab_suffix=generic_awai_ab
