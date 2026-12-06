# Goldfish/emu64a device and SDK image packaging from the pinned LineageOS tree.
$(call inherit-product, vendor/lineage/build/target/product/lineage_sdk_phone_arm64.mk)

PRODUCT_NAME := lineage_sdk_awai_arm64
PRODUCT_BRAND := Awai
PRODUCT_MANUFACTURER := Awai
PRODUCT_MODEL := Awai OS Meiji
PRODUCT_CHARACTERISTICS := tablet,nosdcard
PRODUCT_SDK_ADDON_NAME := awai
PRODUCT_SDK_ADDON_SYS_IMG_SOURCE_PROP := device/awai/emulator/source.properties

# The inherited Lineage SDK board file sets a 2 GiB dynamic partition group with :=, and inherited
# files are read after this one. system, system_ext and product with the Awai apps need about
# 2.3 GiB, so lpmake fails on super.img. Use 4 GiB (+8 MiB metadata); override keeps the value.
override BOARD_EMULATOR_DYNAMIC_PARTITIONS_SIZE := 4294967296
override BOARD_SUPER_PARTITION_SIZE := 4303355904

# Share the signed system app modules with the PC product. Apply the same
# prebuilt and Launcher3 input patches before lunch (see build.sh).
PRODUCT_PACKAGES += AwaiHome AwaiStore
PRODUCT_ALLOWED_ANDROIDMK_FILES += device/virt/virtio-common/awai-apps/Android.mk

# The pinned checkout includes Motorola vendor trees for other products.
# Ranchu has no matching Motorola device or MediaTek namespaces.
PRODUCT_SOURCE_ROOT_DIRS += -vendor/motorola
