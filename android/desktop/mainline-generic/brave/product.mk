ifneq ($(TARGET_BUILD_VARIANT),userdebug)
$(error AWAI-4094: Brave is staged for the 7735HS userdebug image only)
endif
ifeq ($(LINEAGE_BUILDTYPE),RELEASE)
$(error AWAI-4094: Brave development APK cannot be included in a LineageOS release build)
endif

awai_brave_sha256 := e26b7605b90fedf153ddbb5a72d80fc76817dcc81343aadc8ea26be38a3f2791
awai_brave_staged_sha256 := $(firstword $(shell sha256sum vendor/awai/brave-dev/Brave.apk))
ifneq ($(awai_brave_staged_sha256),$(awai_brave_sha256))
$(error AWAI-4094: staged Brave APK failed the SHA-256 check)
endif

PRODUCT_PACKAGES += AwaiBrave
