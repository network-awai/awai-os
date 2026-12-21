# 7735HS Mainline Generic A/B migration

The current development install uses GPT partitions `EFI`, `awai_generic`,
`metadata` and `userdata`. The pinned Generic board configuration disables
A/B generation and skips OTA packaging. The existing PC A/B installer uses a
different boot stack and refuses the already-present partition labels.

## Plan preserved-disk placement

Read the target and a staged A/B disk image using the Linux host's GPT tools:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function plan-ab-migration \
  --param 'args=["/abs/generic-disk-or-clone.img","/abs/generic-ab-candidate.img"]' > ab-tail-plan.json
```

The planner reads the GPT only. It records the existing sector ranges and
partition GUIDs, assigns new ranges after the last existing partition, and
checks that the candidate geometry includes both AVB root slots. New
`awai_ab_metadata` and `awai_ab_userdata` keep the recovery boot and original
storage separate. Their initial contents and encryption handling belong to
the migration. Raw copies of Android encrypted data require the original
encryption metadata and compatible key handling.

## Plan the userdata label switch

On a staged clone, supply both userdata PARTUUIDs from the reviewed staging
record. Android's APEX and snapshot services use the conventional
`userdata` label. During the switch it moves to the new A/B partition, and
the old partition receives the `awai_legacy_userdata` label.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function plan-ab-migration \
  --param 'args=["/abs/staged-clone.img","--userdata-label-transition","LEGACY_USERDATA_GUID","AB_USERDATA_GUID"]'
```

The read-only command reports the two label edits with existing GUIDs and
sector ranges. When run against the active layout, it reports the reverse
edits for the legacy recovery path. The A/B boot and userdata mount must be
qualified separately before applying a label switch.

## Boot and retention requirements

1. Port the Android A/B partition list, fstab, Android boot images and boot
   control service to the pinned Mainline Generic hardware target. Make UEFI
   boot the selected slot and honor the retry count, successful boot and
   fallback recorded by boot control. Keep a route to the original ESP.
2. Sign the slot verification chain and both target-files builds with the
   approved 7735HS development keys. Verify the target-files identity and
   package metadata before supplying an OTA to the device. Run
   `updater-feed.py verify-target-files --device Generic_x86_64` with
   the dedicated Generic HTTPS feed and `--avb-public-key` from the signing
   record. The Generic check expects a single
   `super` with A/B logical partitions, matching boot and AVB images, and
   the GRUB BootControl APEX. It rejects OTA writes to the original
   development layout, the new userdata and metadata partitions, and the
   ESP. The signing and feed tools also bind the OTA to the Generic device
   identity and refuse a Generic/VirtIO incremental pair.
3. On a cloned disk, take a recoverable export of the existing user data,
   add the staged partitions and verify that the original four GPT entries
   and their contents remain intact. Boot the A/B image, import the data
   using an Android-supported export and restore route, and independently
   verify the data on the new image. Preserve the old boot until acceptance.
4. Use the [PC updater tooling](../pc-ab-device/README.md#updater-feed-in-the-release-build-awai-3064)
   to generate and verify an OTA for this target. Test a change to both the
   OS and at least one signed preinstalled app. Check slot selection, boot
   success, the new APK version and unchanged user data after applying the
   update. Exercise interruption and rollback from the same base.

The placement tool establishes space and separation. Its test data uses a
synthetic staged A/B image. Boot, data export and restore, and OTA on the
new target require their own verification. A target-files check confirms
the build inputs for this layout. Verify the running UEFI, AVB trust chain,
and boot control with both actual slots before migrating the physical disk.

- [Pinned Generic BoardConfig](https://github.com/LineageOS/android_device_mainline_generic/blob/3d402dc58aa2086a960abd076204836259387a79/BoardConfig.mk)
- [AOSP A/B bootloader interaction](https://source.android.com/docs/core/ota/ab#bootloader-interactions)
- [AOSP file-based encryption](https://source.android.com/docs/security/features/encryption/file-based)
