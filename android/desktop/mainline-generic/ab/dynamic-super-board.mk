# SPDX-License-Identifier: Apache-2.0
# Included by the staged Generic A/B candidate after its boot configuration.
ifneq ($(AWAI_GENERIC_AB_BOOT_PACKAGING),true)
  $(error Stage the Generic A/B candidate before configuring its super geometry)
endif

# Classic A/B needs two complete groups plus liblp metadata/alignment room.
awai_ab_valid_super := $(shell \
    super='$(AWAI_GENERIC_AB_SUPER_SIZE_BYTES)'; group='$(AWAI_GENERIC_AB_SLOT_GROUP_BYTES)'; \
    if printf '%s\n' "$$super" | grep -Eq '^[1-9][0-9]+$$' && \
       printf '%s\n' "$$group" | grep -Eq '^[1-9][0-9]+$$' && \
       [ "$$super" -gt 0 ] 2>/dev/null && [ "$$group" -gt 0 ] 2>/dev/null && \
       [ "$$((super % 1048576))" -eq 0 ] && [ "$$((group % 1048576))" -eq 0 ] && \
       [ "$$group" -le "$$((super / 2 - 4194304))" ]; then echo true; fi)
ifneq ($(awai_ab_valid_super),true)
  $(error Supply MiB-aligned AWAI_GENERIC_AB_SUPER_SIZE_BYTES and AWAI_GENERIC_AB_SLOT_GROUP_BYTES with at least 4 MiB free per half)
endif

BOARD_SUPER_PARTITION_SIZE := $(AWAI_GENERIC_AB_SUPER_SIZE_BYTES)
BOARD_SUPER_PARTITION_METADATA_DEVICE := super
BOARD_SUPER_PARTITION_BLOCK_DEVICES := super
BOARD_SUPER_PARTITION_SUPER_DEVICE_SIZE := $(BOARD_SUPER_PARTITION_SIZE)
BOARD_SUPER_PARTITION_GROUPS := awai_dynamic_partitions
BOARD_AWAI_DYNAMIC_PARTITIONS_SIZE := $(AWAI_GENERIC_AB_SLOT_GROUP_BYTES)
BOARD_AWAI_DYNAMIC_PARTITIONS_PARTITION_LIST := system vendor system_dlkm vendor_dlkm
BOARD_SUPER_PARTITION_PARTITION_LIST := $(BOARD_AWAI_DYNAMIC_PARTITIONS_PARTITION_LIST)

AB_OTA_UPDATER := true
AB_OTA_PARTITIONS := $(BOARD_AWAI_DYNAMIC_PARTITIONS_PARTITION_LIST) boot vendor_boot vbmeta
TARGET_SKIP_OTA_PACKAGE := false
