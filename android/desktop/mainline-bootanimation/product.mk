# The pinned Android loader selects this filename for either ro.boot.theme.
PRODUCT_PRODUCT_PROPERTIES += ro.product.bootanim.file=awai-bootanimation.zip
PRODUCT_COPY_FILES += \
    device/mainline/generic/awai-bootanimation/bootanimation.zip:$(TARGET_COPY_OUT_PRODUCT)/media/awai-bootanimation.zip
