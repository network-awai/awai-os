#!/usr/bin/env bash
# Build a test-key Awai system image on a dedicated, pinned Linux source checkout.
set -eo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 2; }
[[ $# == 2 ]] || fail "Usage: build.sh <LineageOS source root> <new build output directory>"
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail "An x86_64 Linux build host is required."
src=$(cd "$1" && pwd -P)
[[ -d $src/.repo && -r $src/build/envsetup.sh ]] || fail "Sync the pinned LineageOS checkout first."
mkdir "$2" || fail "Use a new build output directory."
out=$(cd "$2" && pwd -P)
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
operator="$root/scripts/operator"
pc="$root/android/desktop/pc-ab-device/patches"
wizard_inputs="$operator/same-build/inputs"
product=lineage_sdk_awai_arm64

# Use the existing release kit's byte and certificate pin checks for local APKs.
RELEASE_TYPE=userdebug
source "$operator/virtio-dryrun/apk-inputs.sh"
[[ -z ${AWAI_APK_STAGE:-} && ${AWAI_WITHOUT_APPS:-0} != 1 && ${AWAI_ALLOW_UNVERIFIED_APKS:-0} != 1 ]] ||
    fail "This AVD requires both locally verified Awai APKs."
validate_apps_mode local
snapshot_local_apk "$AWAI_HOME_APK" "$out/AwaiHome.apk"
snapshot_local_apk "$AWAI_STORE_APK" "$out/AwaiStore.apk"
verify_apk "$out/AwaiHome.apk" "$AWAI_HOME_APK_SHA256" "$AWAI_HOME_EXPECTED_SIGNER_SHA256"
verify_apk "$out/AwaiStore.apk" "$AWAI_STORE_APK_SHA256" "$AWAI_STORE_EXPECTED_SIGNER_SHA256"

cd "$src"
repo manifest -r -o "$out/pinned-manifest.xml"
python3 "$operator/virtio-dryrun/check-manifest-revisions.py" \
    "$root/android/desktop/manifest/pinned-manifest.xml" "$out/pinned-manifest.xml"

wizard=packages/apps/SetupWizard
launcher=packages/apps/Launcher3
apps=device/virt/virtio-common
goldfish=device/generic/goldfish
target=device/awai/emulator
[[ ! -e $target && ! -L $target ]] || fail "The dedicated checkout already has $target."
for project in "$wizard" "$launcher" "$apps" "$goldfish"; do
    [[ -d "$project/.git" || -f "$project/.git" ]] ||
        fail "No checked-out Git project at $project."
    [[ -z $(git -C "$project" status --porcelain --untracked-files=normal) ]] ||
        fail "Use a clean dedicated checkout for $project."
done

# Reuse the PC welcome UI, default Home priority, and system app inputs.
git -C "$wizard" apply --check "$wizard_inputs/setupwizard-awai.patch"
git -C "$launcher" apply --check "$pc/launcher3-home-priority-fallback.patch"
git -C "$goldfish" apply --check "$here/goldfish-setupwizard.patch"
git -C "$apps" apply --check --include='awai-apps/*' "$pc/virtio-common-awai-apps.patch"
git -C "$wizard" apply "$wizard_inputs/setupwizard-awai.patch"
git -C "$launcher" apply "$pc/launcher3-home-priority-fallback.patch"
git -C "$goldfish" apply "$here/goldfish-setupwizard.patch"
git -C "$apps" apply --include='awai-apps/*' "$pc/virtio-common-awai-apps.patch"
# Awai Launcher left rail (AWAI-4244): the same Quickstep assets and patches
# as the Mainline Generic pilot. ItonamiTaskbar shows the rail on ARM64 only
# for this development product.
python3 "$root/android/desktop/mainline-generic/apply-itonami-launcher.py" "$src"
# Ranchu reserves the generic system partition for its shared base image.
sed -i '/^LOCAL_MODULE := Awai\(Home\|Store\)$/a LOCAL_PRODUCT_MODULE := true' \
    "$apps/awai-apps/Android.mk"
mkdir -p "$wizard/app/src/main/res/drawable-nodpi" "$target"
cp -R "$wizard_inputs/res/." "$wizard/app/src/main/res/"
cp "$wizard_inputs/setup-logo.png" "$wizard/app/src/main/res/drawable-nodpi/awai_welcome_logo.png"
cp "$out/AwaiHome.apk" "$out/AwaiStore.apk" "$apps/awai-apps/"
cp "$here/AndroidProducts.mk" "$here/$product.mk" "$here/source.properties" "$target/"

# Keep Ninja paths relative to the source root. A separate build volume can
# be mounted at this directory before the build starts.
export OUT_DIR=out_awai_vm ROOMSERVICE_DRYRUN=true
export SOONG_NINJA="${SOONG_NINJA:-ninja}"
source build/envsetup.sh
breakfast sdk_awai_arm64 userdebug
[[ $TARGET_PRODUCT == "$product" && $(build/soong/soong_ui.bash --dumpvar-mode TARGET_ARCH) == arm64 ]] ||
    fail "The build environment did not select the Awai ARM64 AVD."
m emu_img_zip 2>&1 | tee "$out/build.log"

image="$ANDROID_PRODUCT_OUT/sdk-repo-linux-system-images.zip"
[[ -s $image ]] || fail "The AVD system image archive is missing."
unzip -tq "$image"
cp "$image" "$out/awai-arm64-avd.zip"
git -C "$root" rev-parse HEAD > "$out/awai-source-revision.txt"
(cd "$out" && sha256sum awai-arm64-avd.zip pinned-manifest.xml awai-source-revision.txt \
    AwaiHome.apk AwaiStore.apk > SHA256SUMS)
