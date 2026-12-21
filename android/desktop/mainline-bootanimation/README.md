# Awai OS Meiji boot animation

The [7735HS design proposal](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=938-22)
reuses the original Welcome mark, Noto Sans JP and the Welcome palette. The
Awai mark and release name appear in the first Android animation frame. A
short blue indicator moves on a two-second loop without suggesting a progress
percentage. The platform stops it when Android reports boot completion.
UEFI, GRUB, the kernel display and Recovery each own their own graphics.

## Stage the Mainline Generic source build

From this checkout, run the following after syncing the
[pinned source manifest](../manifest/pinned-manifest.xml), before building
`lineage_Generic_x86_64`.

```bash
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action apply-source-patches --param profile=bootanimation --param srcRoot="$AOSP_ROOT"
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

`apply-bootanimation.py` is the implementation of that profile; it is not run directly.

The patch inherits an Awai product fragment in the Generic x86_64 product
only. Its Android Make input declares the archive as a product file, so the
build tracks edits to its bytes. The pinned Lineage Android loader consults
`ro.product.bootanim.file` when selecting the product animation, including
when `ro.boot.theme=1`. A bootanimation APEX, if added to a future product,
takes precedence. Verify the installed receipt in the source build's target
files:

```bash
node android/desktop/pc-ab-device/osdk/build-ops.mts function target-files-entry \
  --param targetFiles=/abs/target_files.zip \
  --param entry=PRODUCT/media/awai-bootanimation.zip
node android/desktop/pc-ab-device/osdk/build-ops.mts function target-files-entry \
  --param targetFiles=/abs/target_files.zip \
  --param entry=PRODUCT/etc/build.prop \
  --param prefix=ro.product.bootanim.file=
# expect the line ro.product.bootanim.file=awai-bootanimation.zip
```

The stock development image uses `/product/media/bootanimation.zip` with a
relative `bootanimation-dark.zip` symlink. When testing on a private,
derived RAM Live image, replace that regular archive in a separately staged
file tree and retain its mode, owner and SELinux xattrs. Keep the symlink and
repack the system image. This tests the artwork during boot with the pinned
loader. Source-build packaging and signed release remain separate checks.

## Regenerate the artwork

Use Python 3 and ImageMagick 7 with FreeType. The PNG and font come from this
repository, and the ZIP uses fixed member timestamps and the Android stored
format. The trimmed frame bounds keep the renderer's texture memory small.

```bash
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action build-bootanimation
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
node android/desktop/pc-ab-device/osdk/build-ops.mts function run-tests \
  --param suite=bootanimation
```
