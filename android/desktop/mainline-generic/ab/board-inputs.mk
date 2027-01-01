# The board inputs of an evaluation build (stage-build-candidate.md). The same for every target: slot and super sizes
# of the factory disk, and a throwaway root key that prepare-source-layer makes for this source layer only.
BOARD_BOOTIMAGE_PARTITION_SIZE := 134217728
BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := 134217728
AWAI_GENERIC_AB_AVB_KEY_PATH := .awai-qa-inputs/qa-avb.pem
BOARD_AVB_ALGORITHM := SHA256_RSA4096
# The PC loader refuses an image below its root floor, which is 5 (AWAI-4866); the release candidates carry 5 as well.
BOARD_AVB_ROLLBACK_INDEX := 5
AWAI_GENERIC_AB_SUPER_SIZE_BYTES := 12884901888
AWAI_GENERIC_AB_SLOT_GROUP_BYTES := 6438256640
# The version text of the kernel names a user and a machine: the same names on every host. A build at another path goes
# over an earlier output and keeps the kernel of that output, so its kernel flags stay as they were.
ifeq ($(abspath .),/srv/awai)
TARGET_KERNEL_ADDITIONAL_FLAGS += KBUILD_BUILD_USER=awai KBUILD_BUILD_HOST=build
endif
