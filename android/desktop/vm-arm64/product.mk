# AWAI-4098: Awai parts of lineage_virtio_arm64only. the vm-arm64 source patch profile includes this file from the product makefile.
# Awai Home and Launcher3 desktop parts come from the shared source patches; this file only selects packages.
AWAI_VM_ARM64 := device/virt/virtio_arm64only

# Upstream exports only the device/virt/virtio_arm64 namespace; the staged apps and overlays live in this one.
PRODUCT_SOONG_NAMESPACES += $(AWAI_VM_ARM64)

PRODUCT_PACKAGES += AwaiAgentAccess
include device/mainline/generic/awai-bootanimation/product.mk
include $(AWAI_VM_ARM64)/awai-framework-defaults-overlay/framework-defaults-overlay.mk
$(call inherit-product, $(AWAI_VM_ARM64)/awai-standard-apps/product.mk)
