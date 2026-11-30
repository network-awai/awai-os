#!/usr/bin/env sh
set -eu

repo=$(git rev-parse --show-toplevel)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
path=app/src/main/java/org/lineageos/updater/controller/PcPackagePolicy.java
patch="$repo/android/desktop/pc-ab-device/patches/updater-pc-maintenance.patch"
test="$repo/deploy/ota-feed/test/PcPackagePolicyTest.java"

# Apply the same new source file that configure-release installs in Android.
cd "$fixture"
git init -q
git apply --include="$path" --unidiff-zero "$patch"
first_unit=app/src/main/java/org/lineageos/updater/controller/FirstUnitOta.java
entry=app/src/main/java/org/lineageos/updater/controller/FirstUnitEntry.java
git apply --unidiff-zero --include="$first_unit" --include="$entry" "$repo/android/desktop/pc-ab-device/patches/updater-first-unit-ota.patch"
javac -d classes "$path" "$first_unit" "$entry" "$test" "$repo/deploy/ota-feed/test/FirstUnitOtaTest.java"
java -cp classes org.lineageos.updater.controller.PcPackagePolicyTest
java -cp classes org.lineageos.updater.controller.FirstUnitOtaTest "$fixture/staged"
