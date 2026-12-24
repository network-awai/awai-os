# AWAI-4593 / AWAI-4683: default AOSP 17 Credential Provider (Kagitaba) and browser (Burauza).
# AWAI-3563: Awai OS names and links in the system apps a person can open.

PRODUCT_PACKAGES += \
    AwaiFrameworkDefaultsOverlay \
    AwaiBrandOverlaySettings \
    AwaiBrandOverlayLineagePlatform \
    AwaiBrandOverlayLineageSettingsProvider \
    AwaiBrandOverlayLineageParts \
    AwaiBrandOverlayUpdater \
    AwaiBrandOverlayDialer

# AWAI-4345: no server hands out attestation keys. AOSP asks for keys only when a host name is set
# (RemoteKeyProvisioning Settings.getDefaultUrl), and some device trees set one of Google's. The empty value here says no.
# rkp_only=0 lets a key that is already in the device sign an attestation.
PRODUCT_PRODUCT_PROPERTIES += \
    remote_provisioning.hostname= \
    remote_provisioning.tee.rkp_only=0 \
    remote_provisioning.strongbox.rkp_only=0
