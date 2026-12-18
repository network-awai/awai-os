awai_update_installer_verified := $(shell cd device/mainline/generic/awai-update-installer && sha256sum -c --status SHA256SUMS && echo verified)
ifneq ($(awai_update_installer_verified),verified)
  $(error AWAI-4094: staged installer inputs failed verification)
endif
PRODUCT_PACKAGES += AwaiUpdateInstaller
