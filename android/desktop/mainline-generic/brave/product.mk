ifneq ($(TARGET_BUILD_VARIANT),userdebug)
$(error AWAI-4094: Brave is staged for the 7735HS userdebug image only)
endif
ifeq ($(LINEAGE_BUILDTYPE),RELEASE)
$(error AWAI-4094: Brave development APK cannot be included in a LineageOS release build)
endif

PRODUCT_PACKAGES += AwaiBrave
