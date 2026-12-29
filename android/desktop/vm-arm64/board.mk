# AWAI-4098: AVB metadata for the arm64 VM, included before device/virt/virtio_arm64/BoardConfig.mk.
# The default is the public AOSP test key: a build is a development image until target-files are signed again.
# GRUB does not verify AVB, so this metadata alone does not make a verified boot (see README.md).
AWAI_PC_AVB_BUILD := true
AWAI_PC_AVB_KEY_PATH ?= external/avb/test/data/testkey_rsa4096.pem
AWAI_PC_AVB_ROLLBACK_INDEX ?= 1
